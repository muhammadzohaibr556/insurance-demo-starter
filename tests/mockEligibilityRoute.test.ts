import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";

// Uses test.db, pushed and seeded by tests/globalSetup.ts. Basic auth is off
// regardless of DASHBOARD_USER/PASSWORD in .env.
const app = createApp({ dashboardAuth: null });

afterAll(async () => {
  await prisma.$disconnect();
});

const body = (memberId: string, dateOfBirth: string) => ({
  provider: { npi: "1999999984", name: { organization: "Lakeside Behavioral Health" } },
  subscriber: { memberId, dateOfBirth, name: { person: { firstName: "Jordan", lastName: "Rivera" } } },
  encounter: { services: [{ system: "STC", value: "MH" }] },
});

describe("POST /mock-eligibility", () => {
  it("returns a 271-style response for a seeded member", async () => {
    const response = await request(app).post("/mock-eligibility").send(body("DHI100000001", "1990-04-12"));

    expect(response.status).toBe(200);
    expect(response.body.errors).toEqual([]);
    expect(response.body.subscriber).toMatchObject({ memberId: "DHI100000001", dates: { plan: { start: "2026-01-01" } } });
    expect(response.body.plans[0].benefits.statuses[0]).toMatchObject({ status: "ACTIVE_COVERAGE" });
    expect(response.body.plans[0].benefits.coPayment[0]).toMatchObject({ amount: "30", service: { value: "MH" } });
  });

  it("leaves out phone-only benefits", async () => {
    const response = await request(app).post("/mock-eligibility").send(body("DHI100000002", "1985-09-23"));

    expect(response.status).toBe(200);
    expect(response.body.plans[0].benefits.coPayment).toEqual([]);
    expect(response.body.plans[0].benefits.coInsurance).toEqual([]);
  });

  it("returns AAA 75 for an unknown member", async () => {
    const response = await request(app).post("/mock-eligibility").send(body("DHI999999999", "1990-04-12"));

    expect(response.status).toBe(200);
    expect(response.body.plans).toEqual([]);
    expect(response.body.errors[0]).toMatchObject({ code: "75" });
  });

  it("rejects an invalid request with 400 and the problems", async () => {
    const response = await request(app)
      .post("/mock-eligibility")
      .send({ provider: { npi: "123" }, subscriber: { memberId: "", dateOfBirth: "04/12/1990" } });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe("Invalid eligibility request");
    expect(response.body.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining(["provider.npi", "subscriber.memberId", "subscriber.dateOfBirth"]),
    );
  });
});
