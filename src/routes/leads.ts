import { Router } from "express";
import { z } from "zod";
import type { CallLauncher } from "../calls/types.js";
import { prisma } from "../db.js";
import type { EligibilityAdapter } from "../eligibility/types.js";
import { correctInsuranceAndRecheck, runEligibilityCheck } from "../eligibilityStep.js";
import { HttpError } from "../httpError.js";
import type { LaunchedCall } from "../calls/types.js";
import { abandonWebCall, normalizeDate, normalizeMemberId, startIntakeCall } from "../intake.js";
import { startVerificationCall } from "../verification.js";
import { INTAKE_CALL_NEEDED, type LeadStatus } from "../orchestrator.js";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const createLeadSchema = z.object({
  firstName: z.string().trim().min(1, "is required"),
  lastName: z.string().trim().min(1, "is required"),
  phone: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{6,14}$/, "must be an E.164 phone number, e.g. +15555550100")
      .optional(),
  ),
  reasonForCare: z.string().trim().min(1, "is required"),
  serviceType: z.preprocess(emptyToUndefined, z.string().trim().default("mental_health_outpatient")),
  notes: z.preprocess(emptyToUndefined, z.string().trim().optional()),
});

const abandonSchema = z.object({ reason: z.string().trim().min(1).max(200) });

// Staff-corrected insurance details. Dates as typed or from <input type=date>.
const correctionSchema = z.object({
  memberId: z
    .string()
    .trim()
    .min(1, "is required")
    .transform((value) => normalizeMemberId(value).replace(/-/g, "")),
  dob: z
    .string()
    .trim()
    .min(1, "is required")
    .transform((value) => normalizeDate(value))
    .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value), "must be a date such as 1985-09-23"),
});

const leadDetailInclude = {
  insuranceInfo: true,
  eligibilityResults: { orderBy: { createdAt: "desc" }, take: 1 },
  calls: { orderBy: { createdAt: "desc" } },
  events: { orderBy: { createdAt: "asc" } },
} as const;

export async function getLeadDetail(id: string) {
  const lead = await prisma.lead.findUnique({ where: { id }, include: leadDetailInclude });
  if (!lead) throw new HttpError(404, "Lead not found");
  return lead;
}

// HTML form posts get a redirect to the lead page; API clients get JSON.
const wantsHtml = (contentType: string | undefined) => contentType?.includes("application/x-www-form-urlencoded") ?? false;

export function leadsRouter(getLauncher: () => CallLauncher, getEligibilityAdapter: () => EligibilityAdapter): Router {
  const router = Router();

  router.post("/leads", async (req, res) => {
    const parsed = createLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "Invalid lead",
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
      return;
    }
    if (getLauncher().mode === "phone" && !parsed.data.phone) {
      res.status(400).json({ message: "Invalid lead", issues: [{ path: "phone", message: "is required when CALL_MODE=phone" }] });
      return;
    }
    const lead = await prisma.lead.create({ data: parsed.data });
    if (wantsHtml(req.headers["content-type"])) {
      res.redirect(303, `/dashboard/leads/${lead.id}`);
      return;
    }
    res.status(201).json(lead);
  });

  router.get("/leads", async (_req, res) => {
    res.json(await prisma.lead.findMany({ orderBy: { createdAt: "desc" }, take: 200 }));
  });

  router.get("/leads/:id", async (req, res) => {
    res.json(await getLeadDetail(req.params.id));
  });

  // Starts the call the lead's current step needs: Agent 1 for NEW and
  // INTAKE_FAILED, Agent 2 for VERIFY_PENDING.
  async function startCallForStep(leadId: string): Promise<LaunchedCall> {
    const lead = await getLeadDetail(leadId);
    const launcher = getLauncher();
    if (INTAKE_CALL_NEEDED.includes(lead.status as LeadStatus)) return startIntakeCall(lead.id, launcher);
    if (lead.status === "VERIFY_PENDING") return startVerificationCall(lead.id, launcher);
    throw new HttpError(409, `Lead is ${lead.status}; it does not need a call`);
  }

  // Phone mode: place the call for the current step. Web mode uses the
  // "Start call" button.
  router.post("/leads/:id/start", async (req, res) => {
    if (getLauncher().mode !== "phone") {
      throw new HttpError(409, "CALL_MODE=web: start the call from the lead page");
    }
    const launched = await startCallForStep(req.params.id);
    res.status(201).json({ callId: launched.callId, callType: launched.callType });
  });

  // Manual retry of the current step after a failed call (phone mode).
  router.post("/leads/:id/retry", async (req, res) => {
    const lead = await getLeadDetail(req.params.id);
    if (lead.status !== "INTAKE_FAILED" && lead.status !== "VERIFY_PENDING") {
      throw new HttpError(409, `Lead is ${lead.status}; nothing to retry`);
    }
    if (getLauncher().mode !== "phone") {
      throw new HttpError(409, "CALL_MODE=web: start the call again from the lead page");
    }
    const launched = await startCallForStep(lead.id);
    res.status(201).json({ callId: launched.callId, callType: launched.callType });
  });

  // Web mode: create the web call the lead's current step needs. The browser
  // SDK's create request is routed here; the response is Retell's Create Web
  // Call response, unchanged, so the SDK can connect with it.
  router.post("/leads/:id/web-call", async (req, res) => {
    const launcher = getLauncher();
    if (launcher.mode !== "web") {
      throw new HttpError(409, "CALL_MODE=phone: calls are placed by phone");
    }
    const launched = await startCallForStep(req.params.id);
    if (launched.callType !== "web") throw new HttpError(500, "Expected a web call");
    res.status(201).json(launched.webCall);
  });

  // Runs the eligibility check by hand: for a lead that finished intake
  // before Phase 3 existed, or after a failed check. It normally starts on
  // its own when intake completes.
  router.post("/leads/:id/eligibility", async (req, res) => {
    const outcome = await runEligibilityCheck(req.params.id, getEligibilityAdapter());
    if (wantsHtml(req.headers["content-type"])) {
      res.redirect(303, `/dashboard/leads/${req.params.id}`);
      return;
    }
    res.status(201).json(outcome);
  });

  // Corrects the member ID / date of birth and runs the check again.
  router.post("/leads/:id/insurance", async (req, res) => {
    const parsed = correctionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "Invalid insurance details",
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
      return;
    }
    const outcome = await correctInsuranceAndRecheck(req.params.id, parsed.data, getEligibilityAdapter());
    if (wantsHtml(req.headers["content-type"])) {
      res.redirect(303, `/dashboard/leads/${req.params.id}`);
      return;
    }
    res.status(201).json(outcome);
  });

  // The browser reports a web call it created but could not join.
  router.post("/leads/:id/calls/:callId/abandon", async (req, res) => {
    const reason = abandonSchema.safeParse(req.body).data?.reason ?? "unknown";
    await abandonWebCall(req.params.id, req.params.callId, reason);
    res.status(204).end();
  });

  return router;
}
