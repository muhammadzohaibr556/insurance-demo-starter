import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

const app = createApp({ callLauncher: new FakeLauncher(), dashboardAuth: null, retellApiKey: "k" });

afterAll(async () => {
  await prisma.$disconnect();
});

async function leadAfterIntake(memberId: string | null, dob: string | null, firstName = "Jordan") {
  return prisma.lead.create({
    data: {
      firstName,
      lastName: "Rio",
      reasonForCare: "Anxiety",
      status: "INTAKE_DONE",
      insuranceInfo: {
        create: { payerName: "Demo Health Insurance", memberId, dob, consentGiven: true, relationshipToSubscriber: "self", subscriberDob: dob },
      },
    },
  });
}

const statusOf = async (id: string) => (await prisma.lead.findUniqueOrThrow({ where: { id } })).status;

describe("date of birth mismatch", () => {
  it("says the date of birth doesn't match, not just 'not found'", async () => {
    const lead = await leadAfterIntake("DHI100000002", "1998-12-05");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    expect(await statusOf(lead.id)).toBe("MEMBER_NOT_FOUND");
    const event = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: lead.id, toStatus: "MEMBER_NOT_FOUND" } });
    expect(JSON.parse(event.data ?? "{}").reason).toBe("mock 271: date of birth doesn't match the member's record (AAA 71)");

    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("Date of birth doesn't match");
    expect(page.text).toContain(`action="/leads/${lead.id}/insurance"`);
  });

  it("an unknown ID still says member not found", async () => {
    const lead = await leadAfterIntake("DHI999999999", "1990-04-12");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("Member not found");
  });
});

describe("POST /leads/:id/insurance", () => {
  it("corrects the date of birth and re-runs the check", async () => {
    const lead = await leadAfterIntake("DHI100000002", "1998-12-05");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    const response = await request(app)
      .post(`/leads/${lead.id}/insurance`)
      .type("form")
      .send({ memberId: "dhi 100000002", dob: "1985-09-23" });

    expect(response.status).toBe(303);
    expect(await statusOf(lead.id)).toBe("VERIFY_PENDING");
    const info = await prisma.insuranceInfo.findUniqueOrThrow({ where: { leadId: lead.id } });
    expect(info).toMatchObject({ memberId: "DHI100000002", dob: "1985-09-23", subscriberDob: "1985-09-23" });
    const corrected = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: lead.id, message: "insurance_corrected" } });
    expect(JSON.parse(corrected.data ?? "{}").reason).toBe("Corrected date of birth 1998-12-05 → 1985-09-23");
  });

  it("fills in details intake missed, from INTAKE_DONE", async () => {
    const lead = await leadAfterIntake(null, null);
    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("didn't collect both the member ID and date of birth");

    const response = await request(app).post(`/leads/${lead.id}/insurance`).send({ memberId: "DHI100000001", dob: "April 12, 1990" });

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("VERIFIED");
  });

  it("validates the details", async () => {
    const lead = await leadAfterIntake("DHI100000002", "1998-12-05");
    const response = await request(app).post(`/leads/${lead.id}/insurance`).send({ memberId: "", dob: "sometime" });

    expect(response.status).toBe(400);
    expect(response.body.issues.map((i: { path: string }) => i.path)).toEqual(["memberId", "dob"]);
  });

  it("refuses a lead in another status", async () => {
    const lead = await prisma.lead.create({ data: { firstName: "A", lastName: "B", reasonForCare: "x" } });
    expect((await request(app).post(`/leads/${lead.id}/insurance`).send({ memberId: "DHI100000001", dob: "1990-04-12" })).status).toBe(409);
  });
});

describe("dashboard polish", () => {
  it("shows the demo members next to the intake call", async () => {
    const lead = await prisma.lead.create({ data: { firstName: "New", lastName: "Lead", reasonForCare: "Anxiety" } });
    const page = await request(app).get(`/dashboard/leads/${lead.id}`);

    expect(page.text).toContain("Demo members");
    expect(page.text).toContain("DHI100000002");
    expect(page.text).toContain("September 23, 1985");
    expect(page.text).toContain("Insurer call needed, then Verified");
    expect(page.text).toContain("DHI999999999");
  });

  it("summarizes what a verified patient pays", async () => {
    const lead = await leadAfterIntake("DHI100000001", "1990-04-12");
    await request(app).post(`/leads/${lead.id}/eligibility`).send({});

    const page = await request(app).get(`/dashboard/leads/${lead.id}`);
    expect(page.text).toContain("$30 copay");
    expect(page.text).toContain("$1,100 deductible left");
    expect(page.text).toContain("$5,100 left before the out-of-pocket max");
    expect(page.text).toContain("26 of 30 visits left this year");
  });

  it("marks the insurer call done in the leads list once Agent 2 called", async () => {
    const lead = await prisma.lead.create({
      data: { firstName: "Phoned", lastName: "Verified", reasonForCare: "x", status: "VERIFIED" },
    });
    await prisma.call.create({ data: { id: `call_list_${Date.now()}`, leadId: lead.id, agent: "agent2", status: "ended" } });

    const list = await request(app).get("/?view=verified");
    const row = list.text.slice(list.text.indexOf(`/dashboard/leads/${lead.id}`));
    const steps = /<span class="mini-steps[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<span class="mini-label/.exec(row)?.[1] ?? "";
    expect(steps).not.toContain("skipped");
  });
});
