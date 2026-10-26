// How lead statuses look in the dashboard: a plain-language label, a color
// tone, and where the lead is in the four-step journey.

import type { LeadStatus } from "./orchestrator.js";

export type StatusTone = "neutral" | "progress" | "success" | "attention" | "blocked";

export const JOURNEY_STEPS = ["Intake call", "Eligibility check", "Insurer call", "Result"] as const;

export interface StatusDisplay {
  label: string;
  tone: StatusTone;
  // Index into JOURNEY_STEPS of the step the lead is on. Steps before it are
  // done; for a final status every step is done.
  step: number;
  final: boolean;
}

export const STATUS_DISPLAY: Record<LeadStatus, StatusDisplay> = {
  NEW: { label: "Ready for intake", tone: "neutral", step: 0, final: false },
  INTAKE_CALLING: { label: "Intake call live", tone: "progress", step: 0, final: false },
  INTAKE_FAILED: { label: "Intake needs retry", tone: "attention", step: 0, final: false },
  INTAKE_DONE: { label: "Intake complete", tone: "progress", step: 1, final: false },
  ELIGIBILITY_CHECKED: { label: "Checking coverage", tone: "progress", step: 1, final: false },
  VERIFY_PENDING: { label: "Insurer call needed", tone: "progress", step: 2, final: false },
  VERIFY_CALLING: { label: "Insurer call live", tone: "progress", step: 2, final: false },
  VERIFIED: { label: "Verified", tone: "success", step: 3, final: true },
  INACTIVE: { label: "Coverage inactive", tone: "blocked", step: 3, final: true },
  MEMBER_NOT_FOUND: { label: "Member not found", tone: "blocked", step: 3, final: true },
  REDIRECT: { label: "Carve-out follow-up", tone: "attention", step: 3, final: true },
  NEEDS_HUMAN: { label: "Needs staff review", tone: "attention", step: 3, final: true },
};

export function statusDisplay(status: string): StatusDisplay {
  return STATUS_DISPLAY[status as LeadStatus] ?? { label: status, tone: "neutral", step: 0, final: false };
}

// Timeline wording for a transition into `status`: an event in the past, so
// "Intake call started" rather than the live "Intake call live".
const TRANSITION_TITLES: Partial<Record<LeadStatus, string>> = {
  INTAKE_CALLING: "Intake call started",
  ELIGIBILITY_CHECKED: "Eligibility check started",
  VERIFY_CALLING: "Insurer call started",
};

export function transitionTitle(status: string | null): string {
  if (!status) return "Status changed";
  return TRANSITION_TITLES[status as LeadStatus] ?? statusDisplay(status).label;
}

export type StepState = "done" | "current" | "upcoming" | "skipped";

const INSURER_CALL_STEP = 2;

// `hadInsurerCall`: whether an Agent 2 call happened. A lead that finished
// without one (verified from the 271 alone, inactive, not found) shows the
// insurer call as skipped rather than done.
export function journeySteps(status: string, hadInsurerCall = false): { label: string; state: StepState }[] {
  const { step, final } = statusDisplay(status);
  return JOURNEY_STEPS.map((label, index) => {
    if (index === INSURER_CALL_STEP && step > INSURER_CALL_STEP && !hadInsurerCall) return { label, state: "skipped" };
    return { label, state: final || index < step ? "done" : index === step ? "current" : "upcoming" };
  });
}

// Leads-page filters. "all" shows everything.
export const LEAD_VIEWS = {
  all: { label: "All", tones: null },
  active: { label: "In progress", tones: ["neutral", "progress"] },
  attention: { label: "Needs attention", tones: ["attention", "blocked"] },
  verified: { label: "Verified", tones: ["success"] },
} as const satisfies Record<string, { label: string; tones: readonly StatusTone[] | null }>;

export type LeadView = keyof typeof LEAD_VIEWS;

export function statusesForView(view: LeadView): LeadStatus[] | null {
  const tones = LEAD_VIEWS[view].tones as readonly StatusTone[] | null;
  if (!tones) return null;
  return (Object.keys(STATUS_DISPLAY) as LeadStatus[]).filter((status) => tones.includes(STATUS_DISPLAY[status].tone));
}

export function initials(firstName: string, lastName: string): string {
  return `${firstName.trim()[0] ?? ""}${lastName.trim()[0] ?? ""}`.toUpperCase() || "?";
}

export function relativeTime(date: Date, now: Date = new Date()): string {
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return date.toLocaleDateString();
}

export const BENEFIT_LABELS: Record<string, string> = {
  planType: "Plan type",
  inNetwork: "Clinic in network",
  deductibleTotal: "Deductible",
  deductibleMet: "Deductible met",
  oopMaxTotal: "Out-of-pocket max",
  oopMaxMet: "Out-of-pocket met",
  copay: "Copay per visit",
  coinsurancePct: "Coinsurance",
  priorAuthRequired: "Prior authorization",
  referralRequired: "Referral",
  visitLimit: "Visit limit",
  visitsUsed: "Visits used",
};

// "DHI100000001" -> "DHI 100 000 001": easier to read back over the phone.
export function groupMemberId(memberId: string): string {
  const match = /^([A-Z]+)(\d+)$/.exec(memberId);
  if (!match) return memberId;
  const [, letters, digits] = match as unknown as [string, string, string];
  return `${letters} ${digits.replace(/(\d{3})(?=\d)/g, "$1 ")}`;
}

export function formatDuration(start: Date | null, end: Date | null): string | null {
  if (!start || !end) return null;
  const total = Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Retell transcripts are "Agent: ...\nUser: ..." lines.
export function transcriptTurns(transcript: string): { speaker: "agent" | "user"; text: string }[] {
  const turns: { speaker: "agent" | "user"; text: string }[] = [];
  for (const line of transcript.split("\n")) {
    const match = /^(Agent|User):\s*(.*)$/.exec(line.trim());
    if (match) {
      turns.push({ speaker: match[1] === "Agent" ? "agent" : "user", text: match[2] ?? "" });
    } else if (line.trim() && turns.length > 0) {
      turns[turns.length - 1]!.text += ` ${line.trim()}`;
    }
  }
  return turns;
}
