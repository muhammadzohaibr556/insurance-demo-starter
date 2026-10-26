// Phase 4: Agent 2 (insurer verification). Asks the insurer only the
// questions the 271 left open, merges the answers into a new
// EligibilityResult, and moves the lead to its final status.

import { z } from "zod";
import type { CallLauncher, LaunchedCall } from "./calls/types.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { findMissingFields } from "./eligibility/completeness.js";
import { BENEFIT_FIELDS, type BenefitField, type Benefits } from "./eligibility/types.js";
import { HttpError } from "./httpError.js";
import { advance, logLeadEvent, type VerificationOutcomeStatus } from "./orchestrator.js";

// What Agent 2 asks for each missing field, one question per line in the
// questions_to_ask dynamic variable.
const QUESTIONS: Record<BenefitField, string> = {
  planType: "What type of plan is this (HMO, PPO, EPO, POS)?",
  inNetwork: "Is our clinic in network for this member's plan?",
  deductibleTotal: "What is the member's deductible for outpatient mental health?",
  deductibleMet: "How much of the deductible has been met so far this year?",
  oopMaxTotal: "What is the out-of-pocket maximum?",
  oopMaxMet: "How much of the out-of-pocket maximum has been met?",
  copay: "What is the copay per visit for outpatient mental health?",
  coinsurancePct: "Is there coinsurance for outpatient mental health, and what percentage?",
  priorAuthRequired: "Is prior authorization required for outpatient mental health visits?",
  referralRequired: "Is a referral required?",
  visitLimit: "Is there a visit limit per year for outpatient mental health?",
  visitsUsed: "How many of those visits have been used this year?",
};

export function buildQuestions(missingFields: readonly string[]): string[] {
  return missingFields
    .filter((field): field is BenefitField => field in QUESTIONS)
    .map((field) => QUESTIONS[field]);
}

const SERVICE_NAMES: Record<string, string> = {
  mental_health_outpatient: "outpatient mental health (psychotherapy)",
};

async function latestResult(leadId: string) {
  return prisma.eligibilityResult.findFirst({ where: { leadId }, orderBy: { createdAt: "desc" } });
}

export function verificationDynamicVariables(
  lead: { firstName: string; lastName: string; serviceType: string },
  info: { memberId: string | null; dob: string | null; groupNumber: string | null },
  missingFields: readonly string[],
): Record<string, string> {
  const questions = buildQuestions(missingFields);
  return {
    clinic_name: config.CLINIC_NAME,
    clinic_npi: config.CLINIC_NPI,
    clinic_tin: config.CLINIC_TIN,
    clinic_callback: config.CLINIC_CALLBACK ?? "not available",
    patient_name: `${lead.firstName} ${lead.lastName}`,
    patient_dob: info.dob ?? "unknown",
    member_id: info.memberId ?? "unknown",
    group_number: info.groupNumber ?? "not on file",
    service_type: SERVICE_NAMES[lead.serviceType] ?? lead.serviceType.replace(/_/g, " "),
    questions_to_ask: questions.map((question, index) => `${index + 1}. ${question}`).join("\n"),
  };
}

// Creates the Agent 2 call for a lead in VERIFY_PENDING. In web mode the
// developer plays the insurance rep; in phone mode Retell dials the Mock
// Insurer agent's number.
export async function startVerificationCall(leadId: string, launcher: CallLauncher): Promise<LaunchedCall> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { insuranceInfo: true } });
  if (!lead) throw new HttpError(404, "Lead not found");
  const result = await latestResult(leadId);
  if (!lead.insuranceInfo || !result) throw new HttpError(409, "The lead has no eligibility result to verify");
  if (launcher.mode === "phone" && !config.MOCK_INSURER_NUMBER) {
    throw new HttpError(422, "CALL_MODE=phone needs MOCK_INSURER_NUMBER to call the insurer");
  }

  const claimed = await advance(leadId, { type: "verify_call_started" });
  if (!claimed.applied) {
    throw new HttpError(409, `Lead is ${claimed.status}; it does not need an insurer call`);
  }

  let launched: LaunchedCall;
  try {
    launched = await launcher.launch({
      agentId: config.AGENT2_ID,
      agent: "agent2",
      leadId,
      dynamicVariables: verificationDynamicVariables(lead, lead.insuranceInfo, JSON.parse(result.missingFields) as string[]),
      toNumber: config.MOCK_INSURER_NUMBER,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await advance(leadId, { type: "verify_failed", reason: `Could not create the call: ${message}` });
    throw error instanceof HttpError ? error : new HttpError(502, `Retell could not create the call: ${message}`);
  }

  await prisma.call.create({
    data: {
      id: launched.callId,
      leadId,
      agent: "agent2",
      callType: launched.callType,
      toNumber: launched.callType === "phone" ? (config.MOCK_INSURER_NUMBER ?? null) : null,
      status: "registered",
    },
  });
  await logLeadEvent(leadId, "call_created", {
    message: `Insurer ${launched.callType} call created`,
    data: { callId: launched.callId },
  });
  return launched;
}

// Agent 2's post-call extraction fields (section 8). Lenient like Agent 1's:
// a missing or malformed value is dropped, never fatal.
const optionalText = z
  .preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : typeof v === "number" ? String(v) : undefined), z.string().optional())
  .catch(undefined);
const optionalBool = z
  .preprocess((v) => {
    if (typeof v !== "string") return v ?? undefined;
    const word = v.trim().toLowerCase();
    if (["true", "yes", "required", "in network", "in-network"].includes(word)) return true;
    if (["false", "no", "not required", "out of network", "out-of-network"].includes(word)) return false;
    return undefined;
  }, z.boolean().optional())
  .catch(undefined);
// "$30", "30 dollars", "1,500", "20%" -> numbers.
const optionalNumber = z
  .preprocess((v) => {
    if (typeof v === "number") return v;
    if (typeof v !== "string") return undefined;
    const match = /-?\d[\d,]*(\.\d+)?/.exec(v);
    return match ? Number(match[0].replace(/,/g, "")) : undefined;
  }, z.number().finite().optional())
  .catch(undefined);

export const verificationAnalysisSchema = z.object({
  outcome: z.enum(["verified", "inactive", "member_not_found", "redirect", "needs_human", "partial"]).optional().catch(undefined),
  rep_name: optionalText,
  call_reference: optionalText,
  plan_type: optionalText,
  in_network: optionalBool,
  deductible_total: optionalNumber,
  deductible_met: optionalNumber,
  oop_max_total: optionalNumber,
  oop_max_met: optionalNumber,
  copay: optionalNumber,
  coinsurance_pct: optionalNumber,
  prior_auth_required: optionalBool,
  referral_required: optionalBool,
  visit_limit: optionalNumber,
  visits_used: optionalNumber,
  carve_out_name: optionalText,
  carve_out_phone: optionalText,
});

export type VerificationAnalysis = z.infer<typeof verificationAnalysisSchema>;

export function parseVerificationAnalysis(data: unknown): VerificationAnalysis {
  return verificationAnalysisSchema.parse(typeof data === "object" && data !== null ? data : {});
}

const ANALYSIS_FIELDS: Record<BenefitField, keyof VerificationAnalysis> = {
  planType: "plan_type",
  inNetwork: "in_network",
  deductibleTotal: "deductible_total",
  deductibleMet: "deductible_met",
  oopMaxTotal: "oop_max_total",
  oopMaxMet: "oop_max_met",
  copay: "copay",
  coinsurancePct: "coinsurance_pct",
  priorAuthRequired: "prior_auth_required",
  referralRequired: "referral_required",
  visitLimit: "visit_limit",
  visitsUsed: "visits_used",
};

// The 271's benefits with the rep's answers filled in. Only fields the 271
// left empty are taken from the call: a value the payer sent electronically
// is not overwritten by what was heard on the phone.
export function mergeAnswers(previous: Benefits, analysis: VerificationAnalysis): { benefits: Benefits; filled: BenefitField[] } {
  // Only the benefit fields: `previous` may be a whole EligibilityResult row.
  const benefits = Object.fromEntries(BENEFIT_FIELDS.map((field) => [field, previous[field]])) as unknown as Benefits;
  const filled: BenefitField[] = [];
  for (const field of BENEFIT_FIELDS) {
    const answer = analysis[ANALYSIS_FIELDS[field]];
    if (previous[field] !== null || answer === undefined) continue;
    if (field === "visitLimit" || field === "visitsUsed") {
      (benefits[field] as number | null) = Math.round(answer as number);
    } else {
      (benefits as Record<BenefitField, unknown>)[field] = answer;
    }
    filled.push(field);
  }
  return { benefits, filled };
}

export function verificationOutcome(
  analysis: VerificationAnalysis,
  missingAfter: readonly BenefitField[],
): { to: VerificationOutcomeStatus; reason: string } {
  if (analysis.carve_out_name || analysis.outcome === "redirect") {
    return {
      to: "REDIRECT",
      reason: `Benefits handled by ${analysis.carve_out_name ?? "another company"}${analysis.carve_out_phone ? ` (${analysis.carve_out_phone})` : ""}`,
    };
  }
  if (analysis.outcome === "inactive") return { to: "INACTIVE", reason: "Insurer said the policy is not active" };
  if (analysis.outcome === "member_not_found") return { to: "MEMBER_NOT_FOUND", reason: "Insurer could not find the member" };
  if (analysis.outcome === "needs_human") return { to: "NEEDS_HUMAN", reason: "The call needs staff follow-up" };
  if (missingAfter.length > 0) {
    return { to: "NEEDS_HUMAN", reason: `Still missing ${missingAfter.join(", ")} after the insurer call` };
  }
  if (!analysis.call_reference) return { to: "NEEDS_HUMAN", reason: "No reference number was given on the call" };
  return {
    to: "VERIFIED",
    reason: `Confirmed by ${analysis.rep_name ?? "the insurer"}, reference ${analysis.call_reference}`,
  };
}

// call_analyzed for an Agent 2 call.
export async function handleVerificationAnalyzed(call: { id: string; leadId: string }, customAnalysisData: unknown): Promise<void> {
  const analysis = parseVerificationAnalysis(customAnalysisData);
  await prisma.call.update({
    where: { id: call.id },
    data: { outcome: analysis.outcome ?? "unknown", repName: analysis.rep_name, callReference: analysis.call_reference },
  });

  const lead = await prisma.lead.findUnique({ where: { id: call.leadId }, select: { status: true, serviceType: true } });
  if (lead?.status !== "VERIFY_CALLING" || !(await isLatestVerificationCall(call))) {
    await logLeadEvent(call.leadId, "ignored", { message: `Analysis for insurer call ${call.id} arrived in status ${lead?.status}` });
    return;
  }

  const previous = await latestResult(call.leadId);
  if (!previous) {
    await advance(call.leadId, { type: "verify_completed", to: "NEEDS_HUMAN", callId: call.id, reason: "No eligibility result to merge into" });
    return;
  }

  const { benefits, filled } = mergeAnswers(previous, analysis);
  const coverageStatus =
    analysis.outcome === "inactive" ? "inactive" : analysis.outcome === "member_not_found" ? "not_found" : previous.coverageStatus;
  const missingAfter = coverageStatus === "active" ? findMissingFields(benefits, lead.serviceType) : [];

  const saved = await prisma.eligibilityResult.create({
    data: {
      leadId: call.leadId,
      adapter: "agent2",
      coverageStatus,
      effectiveDate: previous.effectiveDate,
      termDate: previous.termDate,
      ...benefits,
      carveOutName: analysis.carve_out_name ?? null,
      carveOutPhone: analysis.carve_out_phone ?? null,
      missingFields: JSON.stringify(missingAfter),
      rawResponse: JSON.stringify({ callId: call.id, filledByCall: filled, analysis: customAnalysisData ?? {} }),
    },
  });

  const { to, reason } = verificationOutcome(analysis, missingAfter);
  await advance(call.leadId, { type: "verify_completed", to, callId: call.id, resultId: saved.id, reason });
}

// Disconnection reasons that mean nobody talked to Agent 2.
const NOT_CONNECTED_REASONS = new Set([
  "error_user_not_joined",
  "registered_call_timeout",
  "dial_busy",
  "dial_failed",
  "dial_no_answer",
  "invalid_destination",
  "user_declined",
  "concurrency_limit_reached",
  "no_valid_payment",
  "credit_exhausted",
]);

// call_ended for an Agent 2 call: a call that never connected sends the lead
// back to VERIFY_PENDING so the insurer call can be started again.
export async function handleVerificationEnded(call: { id: string; leadId: string }, disconnectionReason: string | undefined): Promise<void> {
  if (!disconnectionReason || !NOT_CONNECTED_REASONS.has(disconnectionReason)) return;
  if (!(await isLatestVerificationCall(call))) return;
  await prisma.call.update({ where: { id: call.id }, data: { outcome: "not_connected" } });
  await advance(call.leadId, { type: "verify_failed", callId: call.id, reason: `Call not connected (${disconnectionReason})` });
}

// The browser could not join an Agent 2 web call it created.
export async function abandonVerificationWebCall(leadId: string, callId: string, reason: string): Promise<void> {
  await prisma.call.update({ where: { id: callId }, data: { status: "abandoned", outcome: "not_connected" } });
  await advance(leadId, { type: "verify_failed", callId, reason: `Browser could not join the call: ${reason}` });
}

async function isLatestVerificationCall(call: { id: string; leadId: string }): Promise<boolean> {
  const latest = await prisma.call.findFirst({
    where: { leadId: call.leadId, agent: "agent2" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return latest?.id === call.id;
}
