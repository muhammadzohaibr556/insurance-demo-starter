import { Router } from "express";
import { z } from "zod";
import type { CallLauncher } from "../calls/types.js";
import { prisma } from "../db.js";
import type { EligibilityAdapter } from "../eligibility/types.js";
import { runEligibilityCheck } from "../eligibilityStep.js";
import { HttpError } from "../httpError.js";
import { abandonIntakeWebCall, startIntakeCall } from "../intake.js";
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

  // Phone mode: place the Agent 1 call. Web mode uses the "Start call" button.
  router.post("/leads/:id/start", async (req, res) => {
    const launcher = getLauncher();
    if (launcher.mode !== "phone") {
      throw new HttpError(409, "CALL_MODE=web: start the call from the lead page");
    }
    const launched = await startIntakeCall(req.params.id, launcher);
    res.status(201).json({ callId: launched.callId, callType: launched.callType });
  });

  // Manual retry of the current step. Only the intake step exists so far.
  router.post("/leads/:id/retry", async (req, res) => {
    const launcher = getLauncher();
    const lead = await getLeadDetail(req.params.id);
    if (lead.status !== "INTAKE_FAILED") {
      throw new HttpError(409, `Lead is ${lead.status}; nothing to retry`);
    }
    if (launcher.mode !== "phone") {
      throw new HttpError(409, "CALL_MODE=web: start the call again from the lead page");
    }
    const launched = await startIntakeCall(lead.id, launcher);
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
    const lead = await getLeadDetail(req.params.id);
    if (!INTAKE_CALL_NEEDED.includes(lead.status as LeadStatus)) {
      throw new HttpError(409, `Lead is ${lead.status}; it does not need a call`);
    }
    const launched = await startIntakeCall(lead.id, launcher);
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

  // The browser reports a web call it created but could not join.
  router.post("/leads/:id/calls/:callId/abandon", async (req, res) => {
    const reason = abandonSchema.safeParse(req.body).data?.reason ?? "unknown";
    await abandonIntakeWebCall(req.params.id, req.params.callId, reason);
    res.status(204).end();
  });

  return router;
}
