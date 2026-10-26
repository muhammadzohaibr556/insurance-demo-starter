import { sign } from "retell-sdk";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

const API_KEY = "key_test_lookup";
const app = createApp({ callLauncher: new FakeLauncher(), dashboardAuth: null, retellApiKey: API_KEY });

afterAll(async () => {
  await prisma.$disconnect();
});

// Retell's custom function request ("Payload: args only" off).
async function lookup(args: Record<string, unknown>, callId = "call_mock_1", key = API_KEY) {
  const body = JSON.stringify({ name: "lookup_member", args, call: { call_id: callId, call_type: "web_call" } });
  return request(app)
    .post("/tools/lookup_member")
    .set("Content-Type", "application/json")
    .set("x-retell-signature", await sign(body, key))
    .send(body);
}

describe("POST /tools/lookup_member", () => {
  it("returns every benefit, including phone-only ones, and a stored reference number", async () => {
    const response = await lookup({ member_id: "DHI100000002", dob: "1985-09-23" }, "call_lookup_a");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      found: true,
      member_name: "Taylor Nguyen",
      coverage_status: "active",
      plan_type: "HMO",
      copay: 25,
      prior_auth_required: true,
      visit_limit: 20,
      carve_out_name: null,
    });
    expect(response.body.call_reference).toMatch(/^REF-\d{8}$/);
    const stored = await prisma.mockCallReference.findUniqueOrThrow({ where: { reference: response.body.call_reference } });
    expect(stored).toMatchObject({ memberId: "DHI100000002", callId: "call_lookup_a" });
  });

  it("understands IDs and dates the way the agent hears them", async () => {
    const response = await lookup({ member_id: "dhi 1000-00002", dob: "September 23, 1985" });
    expect(response.body.found).toBe(true);
  });

  it("returns the carve-out company for the carve-out member", async () => {
    const response = await lookup({ member_id: "DHI100000004", dob: "1995-11-30" });
    expect(response.body).toMatchObject({
      found: true,
      carve_out_name: "Demo Behavioral Health Partners",
      carve_out_phone: "+15555550142",
    });
  });

  it("does not find a member with the wrong date of birth, and gives no reference", async () => {
    const response = await lookup({ member_id: "DHI100000002", dob: "1998-12-05" });
    expect(response.body).toEqual({ found: false, message: "The date of birth does not match the member on file." });
  });

  it("does not find an unknown member", async () => {
    const response = await lookup({ member_id: "DHI999999999", dob: "1990-04-12" });
    expect(response.body.found).toBe(false);
  });

  it("explains missing arguments instead of failing", async () => {
    const response = await lookup({ member_id: "DHI100000002" });
    expect(response.status).toBe(200);
    expect(response.body.found).toBe(false);
  });

  it("rejects a request not signed with our key", async () => {
    expect((await lookup({ member_id: "DHI100000002", dob: "1985-09-23" }, "c", "other_key")).status).toBe(401);
  });

  it("is reachable without the dashboard login", async () => {
    const secured = createApp({
      callLauncher: new FakeLauncher(),
      dashboardAuth: { user: "demo", password: "x" },
      retellApiKey: API_KEY,
    });
    const body = JSON.stringify({ name: "lookup_member", args: { member_id: "DHI100000001", dob: "1990-04-12" } });
    const response = await request(secured)
      .post("/tools/lookup_member")
      .set("Content-Type", "application/json")
      .set("x-retell-signature", await sign(body, API_KEY))
      .send(body);
    expect(response.status).toBe(200);
    expect(response.body.found).toBe(true);
  });
});
