import { Router } from "express";
import type { CallLauncher } from "../calls/types.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import { CALL_IN_PROGRESS, INTAKE_CALL_NEEDED, type LeadStatus } from "../orchestrator.js";
import { getLeadDetail } from "./leads.js";

export function dashboardRouter(getLauncher: () => CallLauncher): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const leads = await prisma.lead.findMany({
      orderBy: { updatedAt: "desc" },
      take: 200,
      include: { calls: { orderBy: { createdAt: "desc" }, take: 1, select: { outcome: true } } },
    });
    res.render("index", { leads, callMode: getLauncher().mode, clinicName: config.CLINIC_NAME });
  });

  router.get("/dashboard/leads/:id", async (req, res) => {
    const lead = await getLeadDetail(req.params.id);
    const status = lead.status as LeadStatus;
    const callMode = getLauncher().mode;
    res.render("lead", {
      lead,
      callMode,
      clinicName: config.CLINIC_NAME,
      agent1Id: config.AGENT1_ID,
      needsIntakeCall: INTAKE_CALL_NEEDED.includes(status),
      callInProgress: CALL_IN_PROGRESS.includes(status),
    });
  });

  return router;
}
