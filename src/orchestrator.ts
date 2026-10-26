// Lead state machine (IMPLEMENTATION_PLAN.md section 7). Every status change
// goes through advance(), which applies the transition only if the lead is
// still in the expected status (a conditional update, so concurrent or
// repeated webhooks cannot double-apply) and logs it as a LeadEvent.

import { prisma } from "./db.js";

export const LEAD_STATUSES = [
  "NEW",
  "INTAKE_CALLING",
  "INTAKE_DONE",
  "INTAKE_FAILED",
  "ELIGIBILITY_CHECKED",
  "VERIFIED",
  "INACTIVE",
  "MEMBER_NOT_FOUND",
  "VERIFY_PENDING",
  "VERIFY_CALLING",
  "REDIRECT",
  "NEEDS_HUMAN",
] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];

// Statuses waiting for a call to be started (by the "Start call" button in
// web mode, or by the orchestrator in phone mode).
export const INTAKE_CALL_NEEDED: readonly LeadStatus[] = ["NEW", "INTAKE_FAILED"];
export const CALL_IN_PROGRESS: readonly LeadStatus[] = ["INTAKE_CALLING", "VERIFY_CALLING"];

// Where an eligibility check can end (section 7: VERIFIED when nothing is
// missing, VERIFY_PENDING when Agent 2 has questions to ask). NEEDS_HUMAN
// when the payer answered but the coverage status is unknown.
export const ELIGIBILITY_OUTCOMES = ["VERIFIED", "VERIFY_PENDING", "INACTIVE", "MEMBER_NOT_FOUND", "NEEDS_HUMAN"] as const;
export type EligibilityOutcomeStatus = (typeof ELIGIBILITY_OUTCOMES)[number];

// Where an Agent 2 (insurer verification) call can end.
export const VERIFICATION_OUTCOMES = ["VERIFIED", "REDIRECT", "INACTIVE", "MEMBER_NOT_FOUND", "NEEDS_HUMAN"] as const;
export type VerificationOutcomeStatus = (typeof VERIFICATION_OUTCOMES)[number];

export type LeadEventInput =
  | { type: "intake_call_started"; callId?: string }
  | { type: "intake_completed"; callId: string }
  | { type: "intake_failed"; callId?: string; reason: string }
  // INTAKE_DONE -> ELIGIBILITY_CHECKED claims the lead while the check runs,
  // so it cannot run twice at once.
  | { type: "eligibility_check_started" }
  // The check itself failed (payer or network error): back to INTAKE_DONE so
  // it can be run again.
  | { type: "eligibility_check_failed"; reason: string }
  | { type: "eligibility_completed"; to: EligibilityOutcomeStatus; resultId: string; reason: string }
  // Staff corrected the member ID or date of birth after MEMBER_NOT_FOUND:
  // back to INTAKE_DONE so the check runs again.
  | { type: "insurance_corrected"; reason: string }
  | { type: "verify_call_started"; callId?: string }
  // The Agent 2 call never connected: back to VERIFY_PENDING to try again.
  | { type: "verify_failed"; callId?: string; reason: string }
  | { type: "verify_completed"; to: VerificationOutcomeStatus; callId: string; resultId?: string; reason: string };

const TRANSITIONS: { [K in LeadEventInput["type"]]: { from: readonly LeadStatus[]; to: LeadStatus | null } } = {
  intake_call_started: { from: INTAKE_CALL_NEEDED, to: "INTAKE_CALLING" },
  intake_completed: { from: ["INTAKE_CALLING"], to: "INTAKE_DONE" },
  intake_failed: { from: ["INTAKE_CALLING"], to: "INTAKE_FAILED" },
  eligibility_check_started: { from: ["INTAKE_DONE"], to: "ELIGIBILITY_CHECKED" },
  eligibility_check_failed: { from: ["ELIGIBILITY_CHECKED"], to: "INTAKE_DONE" },
  // The target comes from the event (one of ELIGIBILITY_OUTCOMES).
  eligibility_completed: { from: ["ELIGIBILITY_CHECKED"], to: null },
  insurance_corrected: { from: ["MEMBER_NOT_FOUND"], to: "INTAKE_DONE" },
  verify_call_started: { from: ["VERIFY_PENDING"], to: "VERIFY_CALLING" },
  verify_failed: { from: ["VERIFY_CALLING"], to: "VERIFY_PENDING" },
  // The target comes from the event (one of VERIFICATION_OUTCOMES).
  verify_completed: { from: ["VERIFY_CALLING"], to: null },
};

export function nextStatus(current: string, event: LeadEventInput): LeadStatus | null {
  const transition = TRANSITIONS[event.type];
  if (!(transition.from as readonly string[]).includes(current)) return null;
  if (event.type === "eligibility_completed") {
    return (ELIGIBILITY_OUTCOMES as readonly string[]).includes(event.to) ? event.to : null;
  }
  if (event.type === "verify_completed") {
    return (VERIFICATION_OUTCOMES as readonly string[]).includes(event.to) ? event.to : null;
  }
  return transition.to;
}

export type AdvanceResult = { applied: true; from: LeadStatus; to: LeadStatus } | { applied: false; status: string | null };

export async function advance(leadId: string, event: LeadEventInput): Promise<AdvanceResult> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
  if (!lead) return { applied: false, status: null };

  const to = nextStatus(lead.status, event);
  if (!to) {
    await logLeadEvent(leadId, "ignored", { message: `${event.type} ignored in status ${lead.status}`, data: event });
    return { applied: false, status: lead.status };
  }

  // Applies only if nobody changed the status since we read it.
  const updated = await prisma.lead.updateMany({ where: { id: leadId, status: lead.status }, data: { status: to } });
  if (updated.count === 0) {
    const current = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
    await logLeadEvent(leadId, "ignored", { message: `${event.type} lost a race`, data: event });
    return { applied: false, status: current?.status ?? null };
  }

  await prisma.leadEvent.create({
    data: {
      leadId,
      type: "transition",
      fromStatus: lead.status,
      toStatus: to,
      message: event.type,
      data: JSON.stringify(event),
    },
  });
  return { applied: true, from: lead.status as LeadStatus, to };
}

export async function logLeadEvent(
  leadId: string,
  type: string,
  details: { message?: string; data?: unknown } = {},
): Promise<void> {
  await prisma.leadEvent.create({
    data: {
      leadId,
      type,
      message: details.message,
      data: details.data === undefined ? undefined : JSON.stringify(details.data),
    },
  });
}
