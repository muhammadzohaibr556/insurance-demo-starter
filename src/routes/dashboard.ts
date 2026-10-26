import { Router } from "express";
import type { CallLauncher } from "../calls/types.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import { CALL_IN_PROGRESS, INTAKE_CALL_NEEDED, type LeadStatus } from "../orchestrator.js";
import * as display from "../statusDisplay.js";
import { LEAD_VIEWS, statusesForView, type LeadView } from "../statusDisplay.js";
import { getLeadDetail } from "./leads.js";
import { newCallReference } from "../mockInsurer/lookupMember.js";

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

    const recentLookups = await prisma.mockCallReference.findMany({ orderBy: { createdAt: "desc" }, take: 5 });

    res.render("index", {
      leads,
      view,
      counts,
      views: LEAD_VIEWS,
      recentLookups,
      mockInsurerAgentId: config.MOCK_INSURER_AGENT_ID,
    });
  });

  router.get("/dashboard/leads/:id", async (req, res) => {
    const lead = await getLeadDetail(req.params.id);
    const status = lead.status as LeadStatus;
    const lastFailure = (type: string) => {
      const event = [...lead.events].reverse().find((e) => e.type === "transition" && e.message === type);
      return event?.data ? (JSON.parse(event.data) as { reason?: string }).reason : undefined;
    };
    // Demo helper: when the developer plays the insurance rep, show what the
    // mock insurer knows about this member (including phone-only benefits).
    const repSheet =
      status === "VERIFY_PENDING" && lead.insuranceInfo?.memberId
        ? await prisma.mockMember.findUnique({ where: { memberId: lead.insuranceInfo.memberId } })
        : null;
    res.render("lead", {
      lead,
      agent1Id: config.AGENT1_ID,
      agent2Id: config.AGENT2_ID,
      needsIntakeCall: INTAKE_CALL_NEEDED.includes(status),
      callInProgress: CALL_IN_PROGRESS.includes(status),
      hadInsurerCall: lead.calls.some((call) => call.agent === "agent2"),
      verifyCall: lead.calls.find((call) => call.agent === "agent2") ?? null,
      lastCheckFailure: lastFailure("eligibility_check_failed"),
      lastVerifyFailure: status === "VERIFY_PENDING" ? lastFailure("verify_failed") : undefined,
      repSheet,
      suggestedReference: newCallReference(),
    });
  });

  return router;
}
