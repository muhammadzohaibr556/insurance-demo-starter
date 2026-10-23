import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { HttpError } from "../src/httpError.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

afterAll(async () => {
  await prisma.$disconnect();
});

const leadBody = { firstName: "Jordan", lastName: "Rivera", reasonForCare: "Anxiety, outpatient therapy" };

function setup(mode: "web" | "phone" = "web") {
  const launcher = new FakeLauncher(mode);
  const app = createApp({ callLauncher: launcher, dashboardAuth: null, retellApiKey: "test_key" });
  return { app, launcher };
}

describe("POST /leads", () => {
  it("creates a lead from JSON without a phone number in web mode", async () => {
    const { app } = setup();
    const response = await request(app).post("/leads").send(leadBody);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ ...leadBody, phone: null, status: "NEW", serviceType: "mental_health_outpatient" });
  });

  it("redirects a form post to the lead page", async () => {
    const { app } = setup();
    const response = await request(app).post("/leads").type("form").send({ ...leadBody, phone: "" });

    expect(response.status).toBe(303);
    expect(response.headers.location).toMatch(/^\/dashboard\/leads\/\w+$/);
  });

  it("validates the body", async () => {
    const { app } = setup();
    const response = await request(app).post("/leads").send({ firstName: "", phone: "555-0100" });

    expect(response.status).toBe(400);
    expect(response.body.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining(["firstName", "lastName", "phone", "reasonForCare"]),
    );
  });

  it("requires a phone number in phone mode", async () => {
    const { app } = setup("phone");
    const response = await request(app).post("/leads").send(leadBody);

    expect(response.status).toBe(400);
    expect(response.body.issues).toEqual([{ path: "phone", message: "is required when CALL_MODE=phone" }]);
  });
});

describe("POST /leads/:id/web-call", () => {
  it("creates the Agent 1 web call, stores it and moves the lead to INTAKE_CALLING", async () => {
    const { app, launcher } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;

    const response = await request(app).post(`/leads/${lead.id}/web-call`).send({ agent_id: "ignored" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ access_token: "token_1", transport: "gateway" });
    expect(launcher.launches).toEqual([
      {
        agentId: "agent_28767841ab708b5c772e07a464",
        agent: "agent1",
        leadId: lead.id,
        dynamicVariables: {
          patient_first_name: "Jordan",
          clinic_name: "Lakeside Behavioral Health",
          reason_for_care: "Anxiety, outpatient therapy",
        },
        toNumber: undefined,
      },
    ]);
    const detail = (await request(app).get(`/leads/${lead.id}`)).body;
    expect(detail.status).toBe("INTAKE_CALLING");
    expect(detail.calls).toEqual([
      expect.objectContaining({ id: response.body.call_id, agent: "agent1", callType: "web", toNumber: null, status: "registered" }),
    ]);
  });

  it("refuses a second call while one is in progress", async () => {
    const { app, launcher } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    await request(app).post(`/leads/${lead.id}/web-call`);

    const response = await request(app).post(`/leads/${lead.id}/web-call`);

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/INTAKE_CALLING/);
    expect(launcher.launches).toHaveLength(1);
  });

  it("moves the lead to INTAKE_FAILED when Retell cannot create the call", async () => {
    const { app, launcher } = setup();
    launcher.failWith = new Error("402 Payment Required");
    const lead = (await request(app).post("/leads").send(leadBody)).body;

    const response = await request(app).post(`/leads/${lead.id}/web-call`);

    expect(response.status).toBe(502);
    expect(response.body.message).toMatch(/402 Payment Required/);
    expect((await request(app).get(`/leads/${lead.id}`)).body.status).toBe("INTAKE_FAILED");
  });

  it("passes through a configuration error such as a missing API key", async () => {
    const { app, launcher } = setup();
    launcher.failWith = new HttpError(503, "RETELL_API_KEY is not set; add it to .env to make Retell calls");
    const lead = (await request(app).post("/leads").send(leadBody)).body;

    const response = await request(app).post(`/leads/${lead.id}/web-call`);

    expect(response.status).toBe(503);
    expect(response.body.message).toMatch(/RETELL_API_KEY/);
  });

  it("allows a new call after INTAKE_FAILED", async () => {
    const { app, launcher } = setup();
    launcher.failWith = new Error("temporary");
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    await request(app).post(`/leads/${lead.id}/web-call`);
    launcher.failWith = null;

    expect((await request(app).post(`/leads/${lead.id}/web-call`)).status).toBe(201);
  });

  it("is not available in phone mode", async () => {
    const { app } = setup("phone");
    const lead = (await request(app).post("/leads").send({ ...leadBody, phone: "+15555550100" })).body;
    expect((await request(app).post(`/leads/${lead.id}/web-call`)).status).toBe(409);
  });

  it("404s for an unknown lead", async () => {
    const { app } = setup();
    expect((await request(app).post("/leads/nope/web-call")).status).toBe(404);
  });
});

describe("POST /leads/:id/calls/:callId/abandon", () => {
  it("fails intake for a web call that never started, so it can be started again", async () => {
    const { app } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    const callId = (await request(app).post(`/leads/${lead.id}/web-call`)).body.call_id;

    const response = await request(app)
      .post(`/leads/${lead.id}/calls/${callId}/abandon`)
      .send({ reason: "Microphone access was blocked." });

    expect(response.status).toBe(204);
    const detail = (await request(app).get(`/leads/${lead.id}`)).body;
    expect(detail.status).toBe("INTAKE_FAILED");
    expect(detail.calls[0]).toMatchObject({ status: "abandoned", outcome: "not_connected" });
    const failed = detail.events.find((e: { toStatus: string }) => e.toStatus === "INTAKE_FAILED");
    expect(JSON.parse(failed.data).reason).toBe("Browser could not join the call: Microphone access was blocked.");
    expect((await request(app).post(`/leads/${lead.id}/web-call`)).status).toBe(201);
  });

  it("refuses a call Retell already reported as started", async () => {
    const { app } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    const callId = (await request(app).post(`/leads/${lead.id}/web-call`)).body.call_id;
    await prisma.call.update({ where: { id: callId }, data: { status: "ongoing" } });

    const response = await request(app).post(`/leads/${lead.id}/calls/${callId}/abandon`).send({ reason: "x" });

    expect(response.status).toBe(409);
    expect((await request(app).get(`/leads/${lead.id}`)).body.status).toBe("INTAKE_CALLING");
  });

  it("404s for a call of another lead", async () => {
    const { app } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    const other = (await request(app).post("/leads").send(leadBody)).body;
    const callId = (await request(app).post(`/leads/${lead.id}/web-call`)).body.call_id;

    expect((await request(app).post(`/leads/${other.id}/calls/${callId}/abandon`).send({})).status).toBe(404);
  });
});

describe("POST /leads/:id/start", () => {
  it("places the Agent 1 phone call in phone mode", async () => {
    const { app, launcher } = setup("phone");
    const lead = (await request(app).post("/leads").send({ ...leadBody, phone: "+15555550100" })).body;

    const response = await request(app).post(`/leads/${lead.id}/start`);

    expect(response.status).toBe(201);
    expect(response.body.callType).toBe("phone");
    expect(launcher.launches[0]?.toNumber).toBe("+15555550100");
    const detail = (await request(app).get(`/leads/${lead.id}`)).body;
    expect(detail.calls[0]).toMatchObject({ callType: "phone", toNumber: "+15555550100" });
  });

  it("answers 409 in web mode", async () => {
    const { app } = setup();
    const lead = (await request(app).post("/leads").send(leadBody)).body;
    expect((await request(app).post(`/leads/${lead.id}/start`)).status).toBe(409);
  });
});
