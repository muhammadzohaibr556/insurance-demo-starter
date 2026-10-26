import { sign } from "retell-sdk";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { runEligibilityCheck } from "../src/eligibilityStep.js";
import { createEligibilityAdapter } from "../src/eligibility/index.js";
import { loadConfig } from "../src/config.js";
import { runMockEligibilityCheck } from "../src/mockInsurer/api.js";
import { buildQuestions, mergeAnswers, parseVerificationAnalysis, verificationOutcome } from "../src/verification.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

const API_KEY = "key_test_verification";
const mockAdapter = createEligibilityAdapter(loadConfig({}), runMockEligibilityCheck);

let launcher: FakeLauncher;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  launcher = new FakeLauncher("web");
  app = createApp({ callLauncher: launcher, dashboardAuth: null, retellApiKey: API_KEY });
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A lead the mock 271 sent to VERIFY_PENDING (missing benefits or carve-out).
async function leadNeedingInsurerCall(memberId = "DHI100000002", dob = "1985-09-23") {
  const lead = await prisma.lead.create({
    data: {
      firstName: "Taylor",
      lastName: "Nguyen",
      reasonForCare: "Anxiety",
      status: "INTAKE_DONE",
      insuranceInfo: { create: { payerName: "Demo Health Insurance", memberId, dob, groupNumber: "GRP-1002", consentGiven: true } },
    },
  });
  const { status } = await runEligibilityCheck(lead.id, mockAdapter);
  expect(status).toBe("VERIFY_PENDING");
  return lead;
}

async function startAgent2(leadId: string) {
  const response = await request(app).post(`/leads/${leadId}/web-call`).send({});
  expect(response.status).toBe(201);
  return response.body.call_id as string;
}

async function sendWebhook(event: string, callId: string, extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({
    event,
    call: {
      call_id: callId,
      call_type: "web_call",
      call_status: "ended",
      start_timestamp: 1_790_000_000_000,
      end_timestamp: 1_790_000_240_000,
      disconnection_reason: "agent_hangup",
      transcript: "User: Demo Health Insurance, this is Maria.\nAgent: Hi Maria, this is Alex.",
      ...extra,
    },
  });
  return request(app)
    .post("/webhooks/retell")
    .set("Content-Type", "application/json")
    .set("x-retell-signature", await sign(body, API_KEY))
    .send(body);
}

const lead = (id: string) => prisma.lead.findUniqueOrThrow({ where: { id }, include: { calls: true } });
const latestResult = (leadId: string) =>
  prisma.eligibilityResult.findFirstOrThrow({ where: { leadId }, orderBy: { createdAt: "desc" } });

describe("starting the Agent 2 call", () => {
  it("creates a web call with the missing questions and moves the lead to VERIFY_CALLING", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    expect(launcher.launches).toHaveLength(1);
    const launch = launcher.launches[0]!;
    expect(launch).toMatchObject({ agentId: "agent_653dbea7d88703ed105463fbb9", agent: "agent2", leadId: pending.id });
    expect(launch.dynamicVariables).toMatchObject({
      clinic_name: "Lakeside Behavioral Health",
      clinic_npi: "1999999984",
      patient_name: "Taylor Nguyen",
      patient_dob: "1985-09-23",
      member_id: "DHI100000002",
      group_number: "GRP-1002",
      service_type: "outpatient mental health (psychotherapy)",
    });
    expect(launch.dynamicVariables.questions_to_ask).toBe(
      [
        "1. What is the copay per visit for outpatient mental health?",
        "2. Is there coinsurance for outpatient mental health, and what percentage?",
        "3. Is prior authorization required for outpatient mental health visits?",
      ].join("\n"),
    );
    const updated = await lead(pending.id);
    expect(updated.status).toBe("VERIFY_CALLING");
    expect(updated.calls.find((c) => c.id === callId)).toMatchObject({ agent: "agent2", callType: "web" });
  });

  it("refuses a second insurer call while one is in progress", async () => {
    const pending = await leadNeedingInsurerCall();
    await startAgent2(pending.id);
    expect((await request(app).post(`/leads/${pending.id}/web-call`).send({})).status).toBe(409);
  });
});

describe("Agent 2 webhooks", () => {
  it("verified with a reference: merges the answers and ends VERIFIED", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    await sendWebhook("call_ended", callId);
    expect((await lead(pending.id)).status).toBe("VERIFY_CALLING");

    await sendWebhook("call_analyzed", callId, {
      call_analysis: {
        custom_analysis_data: {
          outcome: "verified",
          rep_name: "Maria",
          call_reference: "REF-12345678",
          copay: "$25",
          coinsurance_pct: null,
          prior_auth_required: "yes",
          // Already in the 271: the electronic value is kept.
          deductible_total: 9999,
        },
      },
    });

    const done = await lead(pending.id);
    expect(done.status).toBe("VERIFIED");
    expect(done.calls[0]).toMatchObject({ outcome: "verified", repName: "Maria", callReference: "REF-12345678" });
    const result = await latestResult(pending.id);
    expect(result).toMatchObject({ adapter: "agent2", coverageStatus: "active", copay: 25, priorAuthRequired: true, deductibleTotal: 1000 });
    expect(JSON.parse(result.missingFields)).toEqual([]);
    expect(JSON.parse(result.rawResponse).filledByCall).toEqual(["copay", "priorAuthRequired"]);
    const event = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: pending.id, toStatus: "VERIFIED" } });
    expect(JSON.parse(event.data ?? "{}").reason).toBe("Confirmed by Maria, reference REF-12345678");
  });

  it("carve-out: stores the company and ends REDIRECT", async () => {
    const pending = await leadNeedingInsurerCall("DHI100000004", "1995-11-30");
    const callId = await startAgent2(pending.id);

    await sendWebhook("call_analyzed", callId, {
      call_analysis: {
        custom_analysis_data: {
          outcome: "redirect",
          rep_name: "Maria",
          call_reference: "REF-87654321",
          carve_out_name: "Demo Behavioral Health Partners",
          carve_out_phone: "+1 555 555 0142",
        },
      },
    });

    expect((await lead(pending.id)).status).toBe("REDIRECT");
    expect(await latestResult(pending.id)).toMatchObject({
      carveOutName: "Demo Behavioral Health Partners",
      carveOutPhone: "+1 555 555 0142",
    });
  });

  it("no reference number: needs staff review", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    await sendWebhook("call_analyzed", callId, {
      call_analysis: { custom_analysis_data: { outcome: "verified", copay: 25, prior_auth_required: true } },
    });

    expect((await lead(pending.id)).status).toBe("NEEDS_HUMAN");
    const event = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: pending.id, toStatus: "NEEDS_HUMAN" } });
    expect(JSON.parse(event.data ?? "{}").reason).toBe("No reference number was given on the call");
  });

  it("answers still missing: needs staff review", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    await sendWebhook("call_analyzed", callId, {
      call_analysis: { custom_analysis_data: { outcome: "partial", call_reference: "REF-1", copay: 25 } },
    });

    expect((await lead(pending.id)).status).toBe("NEEDS_HUMAN");
  });

  it("handles a repeated call_analyzed once", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);
    const analysis = {
      call_analysis: { custom_analysis_data: { outcome: "verified", call_reference: "REF-2", copay: 25, prior_auth_required: false } },
    };

    await sendWebhook("call_analyzed", callId, analysis);
    await sendWebhook("call_analyzed", callId, analysis);

    expect(await prisma.eligibilityResult.count({ where: { leadId: pending.id, adapter: "agent2" } })).toBe(1);
  });

  it("a call nobody joined goes back to VERIFY_PENDING", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    await sendWebhook("call_ended", callId, { call_status: "not_connected", disconnection_reason: "error_user_not_joined" });

    expect((await lead(pending.id)).status).toBe("VERIFY_PENDING");
    expect((await request(app).post(`/leads/${pending.id}/web-call`).send({})).status).toBe(201);
  });

  it("the browser can abandon an Agent 2 call it could not join", async () => {
    const pending = await leadNeedingInsurerCall();
    const callId = await startAgent2(pending.id);

    const response = await request(app).post(`/leads/${pending.id}/calls/${callId}/abandon`).send({ reason: "Microphone blocked" });

    expect(response.status).toBe(204);
    expect((await lead(pending.id)).status).toBe("VERIFY_PENDING");
  });
});

describe("Agent 2 helpers", () => {
  it("builds one question per missing field", () => {
    expect(buildQuestions(["inNetwork", "visitLimit", "bogus"])).toEqual([
      "Is our clinic in network for this member's plan?",
      "Is there a visit limit per year for outpatient mental health?",
    ]);
  });

  it("parses spoken answers leniently", () => {
    expect(parseVerificationAnalysis({ copay: "30 dollars", deductible_total: "1,500", coinsurance_pct: "20%", in_network: "In network", outcome: "nope" })).toMatchObject({
      copay: 30,
      deductible_total: 1500,
      coinsurance_pct: 20,
      in_network: true,
      outcome: undefined,
    });
  });

  it("only fills fields the 271 left empty", () => {
    const previous = {
      planType: "PPO", inNetwork: null, deductibleTotal: 1000, deductibleMet: null, oopMaxTotal: null, oopMaxMet: null,
      copay: null, coinsurancePct: null, priorAuthRequired: null, referralRequired: null, visitLimit: null, visitsUsed: null,
    };
    const { benefits, filled } = mergeAnswers(previous, parseVerificationAnalysis({ plan_type: "HMO", in_network: true, visit_limit: "20.4" }));
    expect(benefits).toMatchObject({ planType: "PPO", inNetwork: true, visitLimit: 20 });
    expect(filled).toEqual(["inNetwork", "visitLimit"]);
  });

  it("maps the rep's outcome", () => {
    expect(verificationOutcome(parseVerificationAnalysis({ outcome: "inactive" }), []).to).toBe("INACTIVE");
    expect(verificationOutcome(parseVerificationAnalysis({ outcome: "member_not_found" }), []).to).toBe("MEMBER_NOT_FOUND");
    expect(verificationOutcome(parseVerificationAnalysis({ carve_out_name: "X Health" }), []).to).toBe("REDIRECT");
  });
});

describe("pages", () => {
  it("shows the Agent 2 call widget and the rep sheet for VERIFY_PENDING", async () => {
    const pending = await leadNeedingInsurerCall();
    const page = await request(app).get(`/dashboard/leads/${pending.id}`);

    expect(page.text).toContain("Agent 2 · insurer verification");
    expect(page.text).toContain('data-wait-status="VERIFY_CALLING"');
    expect(page.text).toContain("Rep sheet");
    expect(page.text).toContain("$25");
    expect(page.text).toMatch(/REF-\d{8}/);
  });

  it("shows the carve-out company on a REDIRECT lead", async () => {
    const pending = await leadNeedingInsurerCall("DHI100000004", "1995-11-30");
    const before = await request(app).get(`/dashboard/leads/${pending.id}`);
    expect(before.text).toContain("Carve-out scenario");

    const callId = await startAgent2(pending.id);
    await sendWebhook("call_analyzed", callId, {
      call_analysis: { custom_analysis_data: { outcome: "redirect", carve_out_name: "Demo Behavioral Health Partners", carve_out_phone: "+15555550142" } },
    });

    const page = await request(app).get(`/dashboard/leads/${pending.id}`);
    expect(page.text).toContain("Benefits handled by another company");
    expect(page.text).toContain("Demo Behavioral Health Partners");
  });

  it("shows the mock insurer test call on the leads page", async () => {
    const page = await request(app).get("/");
    expect(page.text).toContain('data-create-url="/mock-insurer/web-call"');
    expect(page.text).toContain("Recent lookups");
  });

  it("creates the mock insurer test call without a lead", async () => {
    const response = await request(app).post("/mock-insurer/web-call").send({});
    expect(response.status).toBe(201);
    const launch = launcher.launches.at(-1);
    expect(launch).toMatchObject({ agentId: "agent_0c5718591faf245d609d4af1ec", agent: "mock_insurer" });
    expect(launch?.leadId).toBeUndefined();
  });
});
