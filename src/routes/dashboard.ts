import { Router } from "express";
import type { CallLauncher } from "../calls/types.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import { CALL_IN_PROGRESS, INTAKE_CALL_NEEDED, type LeadStatus } from "../orchestrator.js";
import * as display from "../statusDisplay.js";
import { LEAD_VIEWS, statusesForView, type LeadView } from "../statusDisplay.js";
import { getLeadDetail } from "./leads.js";

const isLeadView = (value: unknown): value is LeadView => typeof value === "string" && value in LEAD_VIEWS;

export function dashboardRouter(getLauncher: () => CallLauncher): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.locals.display = display;
    res.locals.clinicName = config.CLINIC_NAME;
    res.locals.callMode = getLauncher().mode;
    next();
  });

  router.get("/", async (req, res) => {
    const view: LeadView = isLeadView(req.query.view) ? req.query.view : "all";
    const statuses = statusesForView(view);

    const [leads, statusCounts] = await Promise.all([
      prisma.lead.findMany({
        where: statuses ? { status: { in: statuses } } : undefined,
        orderBy: { updatedAt: "desc" },
        take: 200,
        include: { calls: { orderBy: { createdAt: "desc" }, take: 1, select: { outcome: true } } },
      }),
      prisma.lead.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);

    const counts = Object.fromEntries(
      (Object.keys(LEAD_VIEWS) as LeadView[]).map((key) => {
        const inView = statusesForView(key);
        const total = statusCounts
          .filter((row) => !inView || inView.includes(row.status as LeadStatus))
          .reduce((sum, row) => sum + row._count._all, 0);
        return [key, total];
      }),
    ) as Record<LeadView, number>;

    res.render("index", { leads, view, counts, views: LEAD_VIEWS });
  });

  router.get("/dashboard/leads/:id", async (req, res) => {
    const lead = await getLeadDetail(req.params.id);
    const status = lead.status as LeadStatus;
    const lastCheckFailure = [...lead.events]
      .reverse()
      .find((event) => event.type === "transition" && event.message === "eligibility_check_failed");
    res.render("lead", {
      lead,
      agent1Id: config.AGENT1_ID,
      needsIntakeCall: INTAKE_CALL_NEEDED.includes(status),
      callInProgress: CALL_IN_PROGRESS.includes(status),
      hadInsurerCall: lead.calls.some((call) => call.agent === "agent2"),
      lastCheckFailure: lastCheckFailure?.data ? (JSON.parse(lastCheckFailure.data) as { reason?: string }).reason : undefined,
    });
  });

  return router;
}
