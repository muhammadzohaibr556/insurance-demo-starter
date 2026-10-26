// POST /webhooks/retell: call_started, call_ended and call_analyzed for web
// and phone calls alike. Verified with the x-retell-signature header over the
// raw body. Retell retries a webhook that gets no 2xx within 10 s, so the
// handler is idempotent: repeated events update the same Call row, and lead
// transitions only apply from the expected status.

import express, { Router } from "express";
import { z } from "zod";
import type { CallLauncher } from "../calls/types.js";
import type { EligibilityAdapter } from "../eligibility/types.js";
import { prisma } from "../db.js";
import { handleIntakeAnalyzed, handleIntakeEnded } from "../intake.js";
import { handleVerificationAnalyzed, handleVerificationEnded } from "../verification.js";
import { logLeadEvent } from "../orchestrator.js";

const webhookSchema = z.object({
  event: z.string(),
  call: z.looseObject({
    call_id: z.string(),
    call_type: z.string().optional(), // web_call | phone_call
    call_status: z.string().optional(),
    start_timestamp: z.number().optional(),
    end_timestamp: z.number().optional(),
    disconnection_reason: z.string().optional(),
    transcript: z.string().optional(),
    recording_url: z.string().optional(),
    call_analysis: z.looseObject({ custom_analysis_data: z.unknown().optional() }).optional(),
  }),
});

type RetellCall = z.infer<typeof webhookSchema>["call"];

export interface WebhookDeps {
  getLauncher: () => CallLauncher;
  getEligibilityAdapter: () => EligibilityAdapter;
  // Returns the API key that verifies signatures (the one with Retell's
  // webhook badge), or undefined when none is configured.
  getApiKey: () => string | undefined;
  verify: (rawBody: string, signature: string, apiKey: string) => Promise<boolean>;
}

export function webhooksRouter(deps: WebhookDeps): Router {
  const router = Router();

  // Raw body: the signature is over the exact bytes Retell sent.
  router.post("/webhooks/retell", express.raw({ type: "*/*", limit: "5mb" }), async (req, res) => {
    const apiKey = deps.getApiKey();
    if (!apiKey) {
      res.status(503).json({ message: "RETELL_API_KEY is not set; cannot verify webhooks" });
      return;
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    const signature = req.headers["x-retell-signature"];
    if (typeof signature !== "string" || !(await deps.verify(rawBody, signature, apiKey))) {
      res.status(401).json({ message: "Invalid signature" });
      return;
    }

    let payload: z.infer<typeof webhookSchema>;
    try {
      payload = webhookSchema.parse(JSON.parse(rawBody));
    } catch {
      res.status(400).json({ message: "Invalid webhook payload" });
      return;
    }

    await handleEvent(payload.event, payload.call, deps);
    res.status(204).end();
  });

  return router;
}

async function handleEvent(event: string, retellCall: RetellCall, deps: WebhookDeps): Promise<void> {
  const launcher = deps.getLauncher();
  // Only calls we created have a Call row. Others (dashboard test calls,
  // the mock insurer test call) are acknowledged and ignored.
  const call = await prisma.call.findUnique({ where: { id: retellCall.call_id } });
  if (!call) return;

  switch (event) {
    case "call_started":
      await prisma.call.update({
        where: { id: call.id },
        data: {
          status: retellCall.call_status ?? "ongoing",
          startedAt: timestamp(retellCall.start_timestamp) ?? new Date(),
        },
      });
      await logLeadEvent(call.leadId, "call_started", { message: `${callName(call.agent)} connected`, data: { callId: call.id } });
      return;

    case "call_ended":
      await prisma.call.update({ where: { id: call.id }, data: endedFields(retellCall) });
      await logLeadEvent(call.leadId, "call_ended", {
        message: `${callName(call.agent)} ended (${disconnectionText(retellCall.disconnection_reason)})`,
        data: { callId: call.id },
      });
      if (call.agent === "agent1") await handleIntakeEnded(call, retellCall.disconnection_reason, launcher);
      if (call.agent === "agent2") await handleVerificationEnded(call, retellCall.disconnection_reason);
      return;

    case "call_analyzed": {
      // Analysis is handled once; a retried call_analyzed is a no-op.
      if (call.analysis !== null) return;
      const analysis = retellCall.call_analysis ?? {};
      await prisma.call.update({
        where: { id: call.id },
        data: { ...endedFields(retellCall), analysis: JSON.stringify(analysis) },
      });
      await logLeadEvent(call.leadId, "call_analyzed", { message: `${callName(call.agent)} analyzed`, data: { callId: call.id } });
      if (call.agent === "agent1") {
        await handleIntakeAnalyzed(call, analysis.custom_analysis_data, {
          launcher,
          eligibilityAdapter: deps.getEligibilityAdapter(),
        });
      }
      if (call.agent === "agent2") await handleVerificationAnalyzed(call, analysis.custom_analysis_data);
      return;
    }

    default:
      return;
  }
}

const CALL_NAMES: Record<string, string> = { agent1: "Intake call", agent2: "Insurer call" };

function callName(agent: string): string {
  return CALL_NAMES[agent] ?? `${agent} call`;
}

const DISCONNECTION_WORDS: Record<string, string> = {
  agent_hangup: "Alex hung up",
  user_hangup: "caller hung up",
  error_user_not_joined: "nobody joined",
  inactivity: "no one spoke",
  max_duration_reached: "time limit reached",
};

function disconnectionText(reason: string | undefined): string {
  if (!reason) return "unknown reason";
  return DISCONNECTION_WORDS[reason] ?? reason.replace(/_/g, " ");
}

function endedFields(retellCall: RetellCall) {
  return {
    status: retellCall.call_status ?? "ended",
    endedAt: timestamp(retellCall.end_timestamp),
    startedAt: timestamp(retellCall.start_timestamp),
    disconnectionReason: retellCall.disconnection_reason,
    transcript: retellCall.transcript,
    recordingUrl: retellCall.recording_url,
  };
}

function timestamp(ms: number | undefined): Date | undefined {
  return ms === undefined ? undefined : new Date(ms);
}
