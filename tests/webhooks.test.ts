import { sign } from "retell-sdk";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { cancelJob, pendingJobKeys } from "../src/jobs.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";
import { waitForStatus } from "./helpers/waitFor.js";

const API_KEY = "key_test_webhooks";

afterAll(async () => {
  await prisma.$disconnect();
});

let launcher: FakeLauncher;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  launcher = new FakeLauncher("web");
  app = createApp({ callLauncher: launcher, dashboardAuth: null, retellApiKey: API_KEY });
});

async function sendWebhook(payload: unknown, apiKey = API_KEY) {
  const body = JSON.stringify(payload);
  return request(app)
    .post("/webhooks/retell")
    .set("Content-Type", "application/json")
    .set("x-retell-signature", await sign(body, apiKey))
    .send(body);
}

// A lead with an Agent 1 call in progress, as after clicking "Start call".
async function leadWithIntakeCall() {
  const lead = (
    await request(app).post("/leads").send({ firstName: "Jordan", lastName: "Rivera", reasonForCare: "Anxiety" })
  ).body;
  const webCall = (await request(app).post(`/leads/${lead.id}/web-call`)).body;
  return { leadId: lead.id as string, callId: webCall.call_id as string };
}

const retellCall = (callId: string, extra: Record<string, unknown> = {}) => ({
  call_id: callId,
  call_type: "web_call",
  agent_id: "agent_28767841ab708b5c772e07a464",
  call_status: "ended",
  metadata: { agent: "agent1" },
  start_timestamp: 1_790_000_000_000,
  end_timestamp: 1_790_000_180_000,
  disconnection_reason: "user_hangup",
  transcript: "Agent: Hi, is this Jordan?\nUser: Yes.",
  ...extra,
});

const fullIntake = {
  consent_given: true,
  payer_name: "Demo Health Insurance",
  member_id: "d h i 100000001",
  group_number: "grp-1001",
  dob: "April 12, 1990",
  is_subscriber: true,
  has_secondary_insurance: false,
  callback_requested: false,
};

const getLead = (id: string) =>
  prisma.lead.findUniqueOrThrow({ where: { id }, include: { insuranceInfo: true, calls: true } });

describe("POST /webhooks/retell security", () => {
  it("rejects a bad signature", async () => {
    const response = await request(app)
      .post("/webhooks/retell")
      .set("Content-Type", "application/json")
      .set("x-retell-signature", "v=1,d=bad")
      .send(JSON.stringify({ event: "call_started", call: { call_id: "x" } }));
    expect(response.status).toBe(401);
  });

  it("rejects a body signed with another key", async () => {
    const response = await sendWebhook({ event: "call_started", call: { call_id: "x" } }, "some_other_key");
    expect(response.status).toBe(401);
  });

  it("rejects a missing signature", async () => {
    const response = await request(app).post("/webhooks/retell").send({ event: "call_started", call: { call_id: "x" } });
    expect(response.status).toBe(401);
  });

  it("acknowledges and ignores calls it did not create", async () => {
    const response = await sendWebhook({ event: "call_analyzed", call: retellCall("call_from_retell_dashboard") });
    expect(response.status).toBe(204);
  });

  it("answers 400 to a signed but malformed payload", async () => {
    const response = await sendWebhook({ event: "call_started" });
    expect(response.status).toBe(400);
  });
});

describe("Agent 1 webhooks", () => {
  it("call_started -> call_ended -> call_analyzed saves the details, then the eligibility check verifies the lead", async () => {
    const { leadId, callId } = await leadWithIntakeCall();

    expect((await sendWebhook({ event: "call_started", call: retellCall(callId, { call_status: "ongoing" }) })).status).toBe(204);
    expect((await getLead(leadId)).calls[0]).toMatchObject({ status: "ongoing" });

    expect((await sendWebhook({ event: "call_ended", call: retellCall(callId) })).status).toBe(204);
    let lead = await getLead(leadId);
    expect(lead.status).toBe("INTAKE_CALLING");
    expect(lead.calls[0]).toMatchObject({
      status: "ended",
      disconnectionReason: "user_hangup",
      transcript: expect.stringContaining("Jordan"),
    });

    const analyzed = retellCall(callId, {
      recording_url: "https://example.com/recording.wav",
      call_analysis: { call_summary: "Collected insurance.", call_successful: true, custom_analysis_data: fullIntake },
    });
    expect((await sendWebhook({ event: "call_analyzed", call: analyzed })).status).toBe(204);

    // Intake completes, then the mock eligibility check (DHI100000001 is the
    // fully covered member) runs in the background and verifies the lead.
    await waitForStatus(leadId, "VERIFIED");
    lead = await getLead(leadId);
    expect(lead.calls[0]).toMatchObject({ outcome: "intake_done", recordingUrl: "https://example.com/recording.wav" });
    const transitions = await prisma.leadEvent.findMany({ where: { leadId, type: "transition" }, orderBy: { createdAt: "asc" } });
    expect(transitions.map((t) => t.toStatus)).toEqual(["INTAKE_CALLING", "INTAKE_DONE", "ELIGIBILITY_CHECKED", "VERIFIED"]);
    expect(lead.insuranceInfo).toMatchObject({
      payerName: "Demo Health Insurance",
      memberId: "DHI100000001",
      groupNumber: "GRP-1001",
      dob: "1990-04-12",
      subscriberName: "Jordan Rivera",
      subscriberDob: "1990-04-12",
      relationshipToSubscriber: "self",
      hasSecondaryInsurance: false,
      consentGiven: true,
      sourceCallId: callId,
    });
  });

  it("handles a repeated call_analyzed once", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    const analyzed = { event: "call_analyzed", call: retellCall(callId, { call_analysis: { custom_analysis_data: fullIntake } }) };

    await sendWebhook(analyzed);
    await sendWebhook(analyzed);
    await waitForStatus(leadId, "VERIFIED");

    const transitions = await prisma.leadEvent.findMany({ where: { leadId, type: "transition" }, orderBy: { createdAt: "asc" } });
    expect(transitions.map((t) => t.toStatus)).toEqual(["INTAKE_CALLING", "INTAKE_DONE", "ELIGIBILITY_CHECKED", "VERIFIED"]);
    expect(await prisma.leadEvent.count({ where: { leadId, type: "call_analyzed" } })).toBe(1);
    expect(await prisma.eligibilityResult.count({ where: { leadId } })).toBe(1);
  });

  it("records a dependent's policyholder", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    await sendWebhook({
      event: "call_analyzed",
      call: retellCall(callId, {
        call_analysis: {
          custom_analysis_data: {
            ...fullIntake,
            is_subscriber: false,
            subscriber_name: "Sam Chen",
            subscriber_dob: "03/02/1975",
            relationship: "parent",
          },
        },
      }),
    });

    expect((await getLead(leadId)).insuranceInfo).toMatchObject({
      subscriberName: "Sam Chen",
      subscriberDob: "1975-03-02",
      relationshipToSubscriber: "parent",
    });
  });

  it("fails intake without consent and stores no insurance details", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    await sendWebhook({
      event: "call_analyzed",
      call: retellCall(callId, { call_analysis: { custom_analysis_data: { ...fullIntake, consent_given: false } } }),
    });

    const lead = await getLead(leadId);
    expect(lead.status).toBe("INTAKE_FAILED");
    expect(lead.insuranceInfo).toBeNull();
    expect(lead.calls[0]?.outcome).toBe("no_consent");
  });

  it("fails intake when required details are missing, keeping what was collected", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    await sendWebhook({
      event: "call_analyzed",
      call: retellCall(callId, { call_analysis: { custom_analysis_data: { consent_given: true, payer_name: "Demo Health Insurance" } } }),
    });

    const lead = await getLead(leadId);
    expect(lead.status).toBe("INTAKE_FAILED");
    expect(lead.insuranceInfo).toMatchObject({ payerName: "Demo Health Insurance", memberId: null });
    const failed = await prisma.leadEvent.findFirstOrThrow({ where: { leadId, toStatus: "INTAKE_FAILED" } });
    expect(JSON.parse(failed.data ?? "{}").reason).toBe("Missing member_id, dob");
  });

  it("fails intake right away when the web call was never joined", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    await sendWebhook({
      event: "call_ended",
      call: retellCall(callId, { call_status: "not_connected", disconnection_reason: "error_user_not_joined", start_timestamp: undefined }),
    });

    const lead = await getLead(leadId);
    expect(lead.status).toBe("INTAKE_FAILED");
    expect(lead.calls[0]).toMatchObject({ outcome: "not_connected", status: "not_connected" });

    // The analysis that follows changes nothing.
    await sendWebhook({ event: "call_analyzed", call: retellCall(callId, { call_analysis: {} }) });
    expect((await getLead(leadId)).status).toBe("INTAKE_FAILED");
  });

  it("ignores analysis of an older call once a newer intake call exists", async () => {
    const { leadId, callId: firstCall } = await leadWithIntakeCall();
    await sendWebhook({ event: "call_ended", call: retellCall(firstCall, { disconnection_reason: "error_user_not_joined" }) });
    const secondCall = (await request(app).post(`/leads/${leadId}/web-call`)).body.call_id as string;

    await sendWebhook({ event: "call_analyzed", call: retellCall(firstCall, { call_analysis: { custom_analysis_data: fullIntake } }) });
    expect((await getLead(leadId)).status).toBe("INTAKE_CALLING");

    await sendWebhook({ event: "call_analyzed", call: retellCall(secondCall, { call_analysis: { custom_analysis_data: fullIntake } }) });
    await waitForStatus(leadId, "VERIFIED");
  });

  it("handles phone_call payloads the same way", async () => {
    launcher = new FakeLauncher("phone");
    app = createApp({ callLauncher: launcher, dashboardAuth: null, retellApiKey: API_KEY });
    const lead = (
      await request(app)
        .post("/leads")
        .send({ firstName: "Jordan", lastName: "Rivera", reasonForCare: "Anxiety", phone: "+15555550100" })
    ).body;
    const callId = (await request(app).post(`/leads/${lead.id}/start`)).body.callId as string;

    await sendWebhook({
      event: "call_analyzed",
      call: retellCall(callId, {
        call_type: "phone_call",
        from_number: "+15555550199",
        to_number: "+15555550100",
        call_analysis: { custom_analysis_data: fullIntake },
      }),
    });

    await waitForStatus(lead.id, "VERIFIED");
  });

  it("schedules a retry in phone mode when the call does not connect", async () => {
    launcher = new FakeLauncher("phone");
    app = createApp({ callLauncher: launcher, dashboardAuth: null, retellApiKey: API_KEY });
    const lead = (
      await request(app)
        .post("/leads")
        .send({ firstName: "Jordan", lastName: "Rivera", reasonForCare: "Anxiety", phone: "+15555550100" })
    ).body;
    const callId = (await request(app).post(`/leads/${lead.id}/start`)).body.callId as string;

    await sendWebhook({ event: "call_ended", call: retellCall(callId, { call_type: "phone_call", disconnection_reason: "dial_no_answer" }) });

    expect(pendingJobKeys()).toContain(`intake-retry:${lead.id}`);
    expect(await prisma.leadEvent.count({ where: { leadId: lead.id, type: "retry_scheduled" } })).toBe(1);
    cancelJob(`intake-retry:${lead.id}`);
  });

  it("does not schedule retries in web mode", async () => {
    const { leadId, callId } = await leadWithIntakeCall();
    await sendWebhook({ event: "call_ended", call: retellCall(callId, { disconnection_reason: "error_user_not_joined" }) });
    expect(pendingJobKeys()).not.toContain(`intake-retry:${leadId}`);
  });
});

describe("webhook without a configured key", () => {
  it("answers 503", async () => {
    const noKeyApp = createApp({ callLauncher: new FakeLauncher(), dashboardAuth: null, retellApiKey: "" });
    const response = await request(noKeyApp)
      .post("/webhooks/retell")
      .set("x-retell-signature", "v=1,d=x")
      .send({ event: "call_started", call: { call_id: "x" } });
    expect(response.status).toBe(503);
  });
});
