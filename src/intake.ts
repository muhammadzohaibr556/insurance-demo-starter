// Agent 1 (patient intake): starting the call, and turning its webhooks into
// InsuranceInfo and lead transitions.

import { z } from "zod";
import type { CallLauncher, LaunchedCall } from "./calls/types.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import type { EligibilityAdapter } from "./eligibility/types.js";
import { scheduleEligibilityCheck } from "./eligibilityStep.js";
import { abandonVerificationWebCall } from "./verification.js";
import { HttpError } from "./httpError.js";
import { scheduleJob } from "./jobs.js";
import { advance, logLeadEvent } from "./orchestrator.js";

export const MAX_INTAKE_RETRIES = 3;
export const INTAKE_RETRY_DELAY_MS = 30 * 60 * 1000;

// Disconnection reasons that mean nobody talked to Agent 1, so there will be
// nothing to extract. Failing on call_ended gives faster feedback than
// waiting for call_analyzed.
const NOT_CONNECTED_REASONS = new Set([
  "error_user_not_joined",
  "registered_call_timeout",
  "dial_busy",
  "dial_failed",
  "dial_no_answer",
  "invalid_destination",
  "user_declined",
  "voicemail_reached",
  "concurrency_limit_reached",
  "no_valid_payment",
  "credit_exhausted",
]);

export function intakeDynamicVariables(lead: { firstName: string; reasonForCare: string }): Record<string, string> {
  return {
    patient_first_name: lead.firstName,
    clinic_name: config.CLINIC_NAME,
    reason_for_care: lead.reasonForCare,
  };
}

// Creates the Agent 1 call (web or phone, depending on the launcher). The
// lead is claimed (NEW/INTAKE_FAILED -> INTAKE_CALLING) before the call is
// created, so a double click cannot create two calls.
export async function startIntakeCall(leadId: string, launcher: CallLauncher): Promise<LaunchedCall> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) throw new HttpError(404, "Lead not found");
  if (launcher.mode === "phone" && !lead.phone) {
    throw new HttpError(422, "Lead has no phone number to dial");
  }

  const claimed = await advance(leadId, { type: "intake_call_started" });
  if (!claimed.applied) {
    throw new HttpError(409, `Lead is ${claimed.status}; it does not need an intake call`);
  }

  let launched: LaunchedCall;
  try {
    launched = await launcher.launch({
      agentId: config.AGENT1_ID,
      agent: "agent1",
      leadId,
      dynamicVariables: intakeDynamicVariables(lead),
      toNumber: lead.phone ?? undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await advance(leadId, { type: "intake_failed", reason: `Could not create the call: ${message}` });
    throw error instanceof HttpError ? error : new HttpError(502, `Retell could not create the call: ${message}`);
  }

  await prisma.call.create({
    data: {
      id: launched.callId,
      leadId,
      agent: "agent1",
      callType: launched.callType,
      toNumber: launched.callType === "phone" ? lead.phone : null,
      status: "registered",
    },
  });
  await logLeadEvent(leadId, "call_created", {
    message: `Intake ${launched.callType} call created`,
    data: { callId: launched.callId },
  });
  return launched;
}

// Post-call extraction fields configured on Agent 1 in Retell. Values are
// optional (Retell leaves fields out when nothing was said) and lenient:
// a malformed value is dropped rather than failing the whole payload.
const optionalText = z
  .preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : typeof v === "number" ? String(v) : undefined), z.string().optional())
  .catch(undefined);
const optionalBool = z
  .preprocess((v) => {
    if (typeof v !== "string") return v ?? undefined;
    const word = v.trim().toLowerCase();
    return word === "true" || word === "yes" ? true : word === "false" || word === "no" ? false : undefined;
  }, z.boolean().optional())
  .catch(undefined);

export const intakeAnalysisSchema = z.object({
  consent_given: optionalBool,
  payer_name: optionalText,
  member_id: optionalText,
  group_number: optionalText,
  dob: optionalText,
  is_subscriber: optionalBool,
  subscriber_name: optionalText,
  subscriber_dob: optionalText,
  relationship: optionalText,
  has_secondary_insurance: optionalBool,
  callback_requested: optionalBool,
});

export type IntakeAnalysis = z.infer<typeof intakeAnalysisSchema>;

export function parseIntakeAnalysis(data: unknown): IntakeAnalysis {
  return intakeAnalysisSchema.parse(typeof data === "object" && data !== null ? data : {});
}

// Member IDs are read back character by character, so extraction can
// contain spaces ("D H I 1 0 0 ...").
export function normalizeMemberId(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

// Dates as spoken and extracted ("April 12, 1990", "04/12/1990") to
// YYYY-MM-DD. Anything unrecognized is kept as-is.
export function normalizeDate(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const us = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(trimmed);
  if (us) return isoDate(Number(us[3]), Number(us[1]), Number(us[2])) ?? trimmed;
  const parsed = new Date(trimmed.replace(/(\d+)(st|nd|rd|th)\b/i, "$1"));
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return isoDate(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()) ?? trimmed;
}

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type IntakeOutcome = "intake_done" | "no_consent" | "callback_requested" | "missing_fields";

export function intakeOutcome(analysis: IntakeAnalysis): { outcome: IntakeOutcome; reason?: string } {
  if (analysis.consent_given !== true) return { outcome: "no_consent", reason: "Patient did not consent" };
  if (analysis.callback_requested === true) {
    return { outcome: "callback_requested", reason: "Patient asked to be called back later" };
  }
  const missing = (["payer_name", "member_id", "dob"] as const).filter((field) => !analysis[field]);
  if (missing.length > 0) return { outcome: "missing_fields", reason: `Missing ${missing.join(", ")}` };
  return { outcome: "intake_done" };
}

// call_analyzed for an Agent 1 call. Saves the extracted insurance details
// (only with consent) and moves the lead to INTAKE_DONE (then starts the
// eligibility check) or INTAKE_FAILED.
export async function handleIntakeAnalyzed(
  call: { id: string; leadId: string },
  customAnalysisData: unknown,
  deps: { launcher: CallLauncher; eligibilityAdapter: EligibilityAdapter },
): Promise<void> {
  const analysis = parseIntakeAnalysis(customAnalysisData);
  const { outcome, reason } = intakeOutcome(analysis);
  await prisma.call.update({ where: { id: call.id }, data: { outcome } });

  if (!(await isLatestIntakeCall(call))) {
    await logLeadEvent(call.leadId, "ignored", { message: `Analysis for an older intake call ${call.id}` });
    return;
  }

  if (analysis.consent_given === true) {
    await saveInsuranceInfo(call, analysis);
  }

  if (outcome === "intake_done") {
    const result = await advance(call.leadId, { type: "intake_completed", callId: call.id });
    // Phase 3: the eligibility check follows on its own.
    if (result.applied) scheduleEligibilityCheck(call.leadId, deps);
    return;
  }
  const result = await advance(call.leadId, { type: "intake_failed", callId: call.id, reason: reason ?? outcome });
  if (result.applied && outcome !== "no_consent") {
    await scheduleIntakeRetry(call.leadId, deps.launcher);
  }
}

// The browser could not join a web call it created (microphone denied, tab
// closed, connection failed). Retell would eventually report
// error_user_not_joined, but only through the webhook, which may be delayed
// or not configured yet. Only applies while Retell has not reported the call
// as started, so a call that really connected is never failed this way.
export async function abandonWebCall(leadId: string, callId: string, reason: string): Promise<void> {
  const call = await prisma.call.findUnique({ where: { id: callId } });
  if (!call || call.leadId !== leadId || call.callType !== "web" || (call.agent !== "agent1" && call.agent !== "agent2")) {
    throw new HttpError(404, "Call not found for this lead");
  }
  if (call.status !== "registered") {
    throw new HttpError(409, `Call is ${call.status}; only a call that never started can be abandoned`);
  }
  if (call.agent === "agent2") {
    await abandonVerificationWebCall(leadId, callId, reason);
    return;
  }
  await prisma.call.update({ where: { id: callId }, data: { status: "abandoned", outcome: "not_connected" } });
  await advance(leadId, { type: "intake_failed", callId, reason: `Browser could not join the call: ${reason}` });
}

// call_ended for an Agent 1 call. Only acts when the call never connected;
// otherwise call_analyzed decides.
export async function handleIntakeEnded(
  call: { id: string; leadId: string },
  disconnectionReason: string | undefined,
  launcher: CallLauncher,
): Promise<void> {
  if (!disconnectionReason || !NOT_CONNECTED_REASONS.has(disconnectionReason)) return;
  if (!(await isLatestIntakeCall(call))) return;

  await prisma.call.update({ where: { id: call.id }, data: { outcome: "not_connected" } });
  const result = await advance(call.leadId, {
    type: "intake_failed",
    callId: call.id,
    reason: `Call not connected (${disconnectionReason})`,
  });
  if (result.applied) await scheduleIntakeRetry(call.leadId, launcher);
}

async function saveInsuranceInfo(call: { id: string; leadId: string }, analysis: IntakeAnalysis): Promise<void> {
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: call.leadId } });
  const dob = analysis.dob ? normalizeDate(analysis.dob) : null;
  const isSubscriber = analysis.is_subscriber !== false;
  const data = {
    payerName: analysis.payer_name ?? null,
    memberId: analysis.member_id ? normalizeMemberId(analysis.member_id) : null,
    groupNumber: analysis.group_number ? normalizeMemberId(analysis.group_number) : null,
    dob,
    subscriberName: isSubscriber ? `${lead.firstName} ${lead.lastName}` : (analysis.subscriber_name ?? null),
    subscriberDob: isSubscriber ? dob : analysis.subscriber_dob ? normalizeDate(analysis.subscriber_dob) : null,
    relationshipToSubscriber: isSubscriber ? "self" : (analysis.relationship ?? null),
    hasSecondaryInsurance: analysis.has_secondary_insurance ?? null,
    consentGiven: true,
    sourceCallId: call.id,
  };
  await prisma.insuranceInfo.upsert({ where: { leadId: call.leadId }, create: { leadId: call.leadId, ...data }, update: data });
}

async function isLatestIntakeCall(call: { id: string; leadId: string }): Promise<boolean> {
  const latest = await prisma.call.findFirst({
    where: { leadId: call.leadId, agent: "agent1" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return latest?.id === call.id;
}

// Phone mode only: try the intake call again later, up to MAX_INTAKE_RETRIES
// times. In web mode the developer clicks "Start call" again instead.
async function scheduleIntakeRetry(leadId: string, launcher: CallLauncher): Promise<void> {
  if (launcher.mode !== "phone") return;
  const attempts = await prisma.call.count({ where: { leadId, agent: "agent1" } });
  if (attempts > MAX_INTAKE_RETRIES) {
    await logLeadEvent(leadId, "retries_exhausted", { message: `No more intake retries after ${attempts} calls` });
    return;
  }
  scheduleJob(`intake-retry:${leadId}`, INTAKE_RETRY_DELAY_MS, async () => {
    await startIntakeCall(leadId, launcher);
  });
  await logLeadEvent(leadId, "retry_scheduled", {
    message: `Intake call retry ${attempts} of ${MAX_INTAKE_RETRIES} in ${INTAKE_RETRY_DELAY_MS / 60_000} minutes`,
  });
}
