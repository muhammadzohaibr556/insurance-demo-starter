import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import type { EligibilityAdapter, NormalizedEligibility } from "../src/eligibility/types.js";
import { eligibilityOutcome, recoverInterruptedChecks, runEligibilityCheck } from "../src/eligibilityStep.js";
import { createEligibilityAdapter } from "../src/eligibility/index.js";
import { loadConfig } from "../src/config.js";
import { HttpError } from "../src/httpError.js";
import { runMockEligibilityCheck } from "../src/mockInsurer/api.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

afterAll(async () => {
  await prisma.$disconnect();
});

// The real mock adapter against the seeded test.db.
const mockAdapter = createEligibilityAdapter(loadConfig({}), runMockEligibilityCheck);

// A lead that finished intake with these insurance details.
async function leadAfterIntake(memberId: string | null, dob: string | null) {
  return prisma.lead.create({
    data: {
      firstName: "Test",
      lastName: "Patient",
      reasonForCare: "Anxiety",
      status: "INTAKE_DONE",
      insuranceInfo: { create: { payerName: "Demo Health Insurance", memberId, dob, consentGiven: true } },
    },
  });
}

const statusOf = async (id: string) => (await prisma.lead.findUniqueOrThrow({ where: { id } })).status;

const failingAdapter = (error: Error): EligibilityAdapter => ({
  name: "stedi",
  check: async () => {
    throw error;
  },
});

describe("runEligibilityCheck with the mock insurer, per demo scenario", () => {
  it.each([
    ["fully covered", "DHI100000001", "1990-04-12", "VERIFIED"],
    ["missing mental health benefits", "DHI100000002", "1985-09-23", "VERIFY_PENDING"],
    ["inactive", "DHI100000003", "1978-02-05", "INACTIVE"],
    ["carve-out", "DHI100000004", "1995-11-30", "VERIFY_PENDING"],
    ["dependent covered", "DHI100000005", "2009-06-18", "VERIFIED"],
    ["not found", "DHI999999999", "1990-04-12", "MEMBER_NOT_FOUND"],
    ["wrong date of birth", "DHI100000001", "1991-01-01", "MEMBER_NOT_FOUND"],
  ])("%s -> %s", async (_name, memberId, dob, expected) => {
    const lead = await leadAfterIntake(memberId, dob);

    const outcome = await runEligibilityCheck(lead.id, mockAdapter);

    expect(outcome.status).toBe(expected);
    expect(await statusOf(lead.id)).toBe(expected);
    const saved = await prisma.eligibilityResult.findUniqueOrThrow({ where: { id: outcome.resultId } });
    expect(saved).toMatchObject({ leadId: lead.id, adapter: "mock" });
    expect(JSON.parse(saved.rawResponse)).toHaveProperty("plans");
  });

  it("stores the missing fields that Agent 2 will ask about", async () => {
    const lead = await leadAfterIntake("DHI100000002", "1985-09-23");
    const { resultId } = await runEligibilityCheck(lead.id, mockAdapter);

    const saved = await prisma.eligibilityResult.findUniqueOrThrow({ where: { id: resultId } });
    expect(JSON.parse(saved.missingFields)).toEqual(["copay", "coinsurancePct", "priorAuthRequired"]);
    expect(saved).toMatchObject({ coverageStatus: "active", planType: "HMO", deductibleTotal: 1000, copay: null });
    const event = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: lead.id, toStatus: "VERIFY_PENDING" } });
    expect(JSON.parse(event.data ?? "{}").reason).toBe("mock 271: active, missing copay, coinsurance, prior authorization");
  });

  it("logs the claim and the outcome as two transitions", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");
    await runEligibilityCheck(lead.id, mockAdapter);

    const transitions = await prisma.leadEvent.findMany({ where: { leadId: lead.id, type: "transition" }, orderBy: { createdAt: "asc" } });
    expect(transitions.map((t) => [t.fromStatus, t.toStatus])).toEqual([
      ["INTAKE_DONE", "ELIGIBILITY_CHECKED"],
      ["ELIGIBILITY_CHECKED", "VERIFIED"],
    ]);
  });
});

describe("runEligibilityCheck failures", () => {
  it("refuses a lead that is not waiting for a check", async () => {
    const lead = await prisma.lead.create({ data: { firstName: "A", lastName: "B", reasonForCare: "x" } });
    await expect(runEligibilityCheck(lead.id, mockAdapter)).rejects.toMatchObject({ status: 409 });
    expect(await statusOf(lead.id)).toBe("NEW");
  });

  it("404s for an unknown lead", async () => {
    await expect(runEligibilityCheck("missing", mockAdapter)).rejects.toMatchObject({ status: 404 });
  });

  it("puts the lead back to INTAKE_DONE with the reason when the payer call fails", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");

    await expect(runEligibilityCheck(lead.id, failingAdapter(new Error("Stedi timed out")))).rejects.toMatchObject({
      status: 502,
    });

    expect(await statusOf(lead.id)).toBe("INTAKE_DONE");
    const failed = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: lead.id, message: "eligibility_check_failed" } });
    expect(JSON.parse(failed.data ?? "{}").reason).toBe("Eligibility check failed: Stedi timed out");
    expect(await prisma.eligibilityResult.count({ where: { leadId: lead.id } })).toBe(0);
  });

  it("does not call the payer without a member ID and date of birth", async () => {
    const lead = await leadAfterIntake(null, null);
    let called = false;
    const adapter: EligibilityAdapter = {
      name: "mock",
      check: async () => {
        called = true;
        throw new Error("should not be called");
      },
    };

    await expect(runEligibilityCheck(lead.id, adapter)).rejects.toMatchObject({ status: 422 });
    expect(called).toBe(false);
    expect(await statusOf(lead.id)).toBe("INTAKE_DONE");
  });

  it("can be run again after a failure", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");
    await runEligibilityCheck(lead.id, failingAdapter(new HttpError(503, "down"))).catch(() => undefined);

    expect((await runEligibilityCheck(lead.id, mockAdapter)).status).toBe("VERIFIED");
  });
});

describe("eligibilityOutcome", () => {
  const base: NormalizedEligibility = {
    adapter: "stedi",
    coverageStatus: "unknown",
    effectiveDate: null,
    termDate: null,
    planType: null,
    inNetwork: null,
    deductibleTotal: null,
    deductibleMet: null,
    oopMaxTotal: null,
    oopMaxMet: null,
    copay: null,
    coinsurancePct: null,
    priorAuthRequired: null,
    referralRequired: null,
    visitLimit: null,
    visitsUsed: null,
    errors: [{ code: "42", description: "Unable to Respond at Current Time" }],
    missingFields: [],
    rawResponse: {},
  };

  it("sends unclear coverage to staff review", () => {
    expect(eligibilityOutcome(base)).toEqual({
      to: "NEEDS_HUMAN",
      reason: "stedi 271: coverage unclear (42 Unable to Respond at Current Time)",
    });
  });

  it("names the end date of inactive coverage", () => {
    expect(eligibilityOutcome({ ...base, coverageStatus: "inactive", termDate: "2026-06-30", errors: [] }).reason).toBe(
      "stedi 271: coverage inactive since 2026-06-30",
    );
  });
});

describe("recoverInterruptedChecks", () => {
  it("puts leads left in ELIGIBILITY_CHECKED back to INTAKE_DONE", async () => {
    const lead = await prisma.lead.create({
      data: { firstName: "A", lastName: "B", reasonForCare: "x", status: "ELIGIBILITY_CHECKED" },
    });

    expect(await recoverInterruptedChecks()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(lead.id)).toBe("INTAKE_DONE");
  });
});

describe("POST /leads/:id/eligibility", () => {
  const app = createApp({ callLauncher: new FakeLauncher(), dashboardAuth: null, retellApiKey: "k" });

  it("runs the check and redirects a form post back to the lead page", async () => {
    const lead = await leadAfterIntake("DHI100000003", "1978-02-05");
    const response = await request(app).post(`/leads/${lead.id}/eligibility`).type("form").send({});

    expect(response.status).toBe(303);
    expect(response.headers.location).toBe(`/dashboard/leads/${lead.id}`);
    expect(await statusOf(lead.id)).toBe("INACTIVE");
  });

  it("answers JSON clients with the outcome", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");
    const response = await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ status: "VERIFIED", resultId: expect.any(String) });
  });

  it("answers 409 when the lead is not waiting for a check", async () => {
    const lead = await prisma.lead.create({ data: { firstName: "A", lastName: "B", reasonForCare: "x" } });
    expect((await request(app).post(`/leads/${lead.id}/eligibility`).send({})).status).toBe(409);
  });

  it("shows the outcome and the skipped insurer call on the lead page", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("Coverage verified");
    expect(page.text).toContain("not needed");
    expect(page.text).toContain("$30");
  });

  it("lists Agent 2's questions for a lead that needs the insurer call", async () => {
    const lead = await leadAfterIntake("DHI100000002", "1985-09-23");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("Insurer call needed");
    expect(page.text).toContain("Copay per visit");
    expect(page.text).toContain("Prior authorization");
    expect(page.text).toContain("Ask by phone");
  });
});
