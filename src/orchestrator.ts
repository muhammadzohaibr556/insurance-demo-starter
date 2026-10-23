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

export type LeadEventInput =
  | { type: "intake_call_started"; callId?: string }
  | { type: "intake_completed"; callId: string }
  | { type: "intake_failed"; callId?: string; reason: string };

const TRANSITIONS: { [K in LeadEventInput["type"]]: { from: readonly LeadStatus[]; to: LeadStatus } } = {
  intake_call_started: { from: INTAKE_CALL_NEEDED, to: "INTAKE_CALLING" },
  intake_completed: { from: ["INTAKE_CALLING"], to: "INTAKE_DONE" },
  intake_failed: { from: ["INTAKE_CALLING"], to: "INTAKE_FAILED" },
};

export function nextStatus(current: string, event: LeadEventInput): LeadStatus | null {
  const transition = TRANSITIONS[event.type];
  return (transition.from as readonly string[]).includes(current) ? transition.to : null;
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
