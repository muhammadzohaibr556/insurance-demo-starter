// Phase 3: the eligibility step between intake and Agent 2. Runs the
// configured adapter (mock or Stedi) on the insurance details Agent 1
// collected, stores the normalized result and moves the lead to its outcome.

import type { CallLauncher } from "./calls/types.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { isComplete } from "./eligibility/completeness.js";
import type { BenefitField, EligibilityAdapter, NormalizedEligibility } from "./eligibility/types.js";
import { HttpError } from "./httpError.js";
import { scheduleJob } from "./jobs.js";
import { advance, type EligibilityOutcomeStatus } from "./orchestrator.js";
import { startVerificationCall } from "./verification.js";

const FIELD_NAMES: Record<BenefitField, string> = {
  planType: "plan type",
  inNetwork: "network status",
  deductibleTotal: "deductible",
  deductibleMet: "deductible met",
  oopMaxTotal: "out-of-pocket max",
  oopMaxMet: "out-of-pocket met",
  copay: "copay",
  coinsurancePct: "coinsurance",
  priorAuthRequired: "prior authorization",
  referralRequired: "referral",
  visitLimit: "visit limit",
  visitsUsed: "visits used",
};

// Section 7: which status a normalized result leads to, with a short reason
// for the timeline.
export function eligibilityOutcome(result: NormalizedEligibility): { to: EligibilityOutcomeStatus; reason: string } {
  const source = `${result.adapter} 271`;
  switch (result.coverageStatus) {
    case "active":
      if (isComplete(result)) return { to: "VERIFIED", reason: `${source}: active, all required benefits present` };
      return {
        to: "VERIFY_PENDING",
        reason: `${source}: active, missing ${result.missingFields.map((f) => FIELD_NAMES[f]).join(", ")}`,
      };
    case "inactive":
      return { to: "INACTIVE", reason: `${source}: coverage inactive${result.termDate ? ` since ${result.termDate}` : ""}` };
    case "not_found":
      return { to: "MEMBER_NOT_FOUND", reason: `${source}: ${result.errors[0]?.description ?? "member not found"}` };
    default:
      return {
        to: "NEEDS_HUMAN",
        reason: `${source}: coverage unclear${result.errors[0] ? ` (${result.errors[0].code} ${result.errors[0].description})` : ""}`,
      };
  }
}

// Runs the check for a lead in INTAKE_DONE. Throws HttpError 409 if the lead
// is not waiting for one. A failure of the check itself (network, payer,
// missing details) puts the lead back to INTAKE_DONE with the reason, and is
// rethrown.
export async function runEligibilityCheck(
  leadId: string,
  adapter: EligibilityAdapter,
): Promise<{ status: EligibilityOutcomeStatus; resultId: string }> {
  const claimed = await advance(leadId, { type: "eligibility_check_started" });
  if (!claimed.applied) {
    if (claimed.status === null) throw new HttpError(404, "Lead not found");
    throw new HttpError(409, `Lead is ${claimed.status}; the eligibility check runs after intake is complete`);
  }

  try {
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { insuranceInfo: true } });
    const info = lead.insuranceInfo;
    if (!info?.memberId || !info.dob) {
      throw new HttpError(422, "The intake call did not collect a member ID and date of birth");
    }

    const result = await adapter.check({
      payerName: info.payerName ?? "",
      memberId: info.memberId,
      dateOfBirth: info.dob,
      firstName: lead.firstName,
      lastName: lead.lastName,
      groupNumber: info.groupNumber ?? undefined,
      serviceType: lead.serviceType,
    });

    const { rawResponse, missingFields, errors: _errors, ...fields } = result;
    const saved = await prisma.eligibilityResult.create({
      data: {
        ...fields,
        leadId,
        missingFields: JSON.stringify(missingFields),
        rawResponse: JSON.stringify(rawResponse ?? {}),
      },
    });

    const { to, reason } = eligibilityOutcome(result);
    await advance(leadId, { type: "eligibility_completed", to, resultId: saved.id, reason });
    return { status: to, resultId: saved.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await advance(leadId, { type: "eligibility_check_failed", reason: `Eligibility check failed: ${message}` });
    throw error instanceof HttpError ? error : new HttpError(502, `Eligibility check failed: ${message}`);
  }
}

// Started right after intake completes. Runs in the background so the Retell
// webhook that triggered it is answered within Retell's 10 s timeout (a
// Stedi check can take longer).
// In phone mode an insurer call that is needed is placed right away (to the
// Mock Insurer agent's number); in web mode the developer starts it.
export function scheduleEligibilityCheck(
  leadId: string,
  deps: { eligibilityAdapter: EligibilityAdapter; launcher: CallLauncher },
): void {
  scheduleJob(`eligibility:${leadId}`, 0, async () => {
    try {
      const { status } = await runEligibilityCheck(leadId, deps.eligibilityAdapter);
      if (status === "VERIFY_PENDING" && deps.launcher.mode === "phone" && config.MOCK_INSURER_NUMBER) {
        await startVerificationCall(leadId, deps.launcher);
      }
    } catch (error) {
      // Already recorded on the lead's timeline by the step that failed.
      if (!(error instanceof HttpError) || error.status >= 500) console.error(`Eligibility step for ${leadId} failed`, error);
    }
  });
}

// A check interrupted by a restart leaves the lead in ELIGIBILITY_CHECKED.
// Put such leads back to INTAKE_DONE so the check can be run again.
export async function recoverInterruptedChecks(): Promise<number> {
  const stuck = await prisma.lead.findMany({ where: { status: "ELIGIBILITY_CHECKED" }, select: { id: true } });
  for (const lead of stuck) {
    await advance(lead.id, { type: "eligibility_check_failed", reason: "The server restarted during the check" });
  }
  return stuck.length;
}
