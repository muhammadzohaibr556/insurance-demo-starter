import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { FakeLauncher } from "./helpers/fakeLauncher.js";

afterAll(async () => {
  await prisma.$disconnect();
});

const app = createApp({ callLauncher: new FakeLauncher("web"), dashboardAuth: null, retellApiKey: "k" });

describe("dashboard", () => {
  it("lists leads and shows the new lead form", async () => {
    await prisma.lead.create({ data: { firstName: "Taylor", lastName: "Nguyen", reasonForCare: "Depression" } });
    const response = await request(app).get("/");

    expect(response.status).toBe(200);
    expect(response.text).toContain("Taylor Nguyen");
    expect(response.text).toContain('action="/leads"');
  });

  it("shows plain-language statuses and filters leads by view", async () => {
    const verified = await prisma.lead.create({
      data: { firstName: "Vera", lastName: "Fied", reasonForCare: "Anxiety", status: "VERIFIED" },
    });
    const failed = await prisma.lead.create({
      data: { firstName: "Fay", lastName: "Led", reasonForCare: "Anxiety", status: "INTAKE_FAILED" },
    });

    const all = await request(app).get("/");
    expect(all.text).toContain("Intake needs retry");
    expect(all.text).toContain("Needs attention");

    const attention = await request(app).get("/?view=attention");
    expect(attention.text).toContain(`/dashboard/leads/${failed.id}`);
    expect(attention.text).not.toContain(`/dashboard/leads/${verified.id}`);

    const verifiedView = await request(app).get("/?view=verified");
    expect(verifiedView.text).toContain(`/dashboard/leads/${verified.id}`);
    expect(verifiedView.text).not.toContain(`/dashboard/leads/${failed.id}`);
  });

  it("ignores an unknown filter", async () => {
    expect((await request(app).get("/?view=bogus")).status).toBe(200);
  });

  it("shows the Start call widget for a NEW lead", async () => {
    const lead = await prisma.lead.create({ data: { firstName: "Casey", lastName: "Johnson", reasonForCare: "Anxiety" } });
    const response = await request(app).get(`/dashboard/leads/${lead.id}`);

    expect(response.status).toBe(200);
    expect(response.text).toContain("data-web-call");
    expect(response.text).toContain(`data-create-url="/leads/${lead.id}/web-call"`);
    expect(response.text).toContain("Start call");
    expect(response.text).toContain('src="/public/webCall.js"');
  });

  it("shows a waiting panel instead while the call is in progress", async () => {
    const lead = await prisma.lead.create({
      data: { firstName: "Morgan", lastName: "Patel", reasonForCare: "Anxiety", status: "INTAKE_CALLING" },
    });
    const response = await request(app).get(`/dashboard/leads/${lead.id}`);

    expect(response.text).not.toContain("data-web-call");
    expect(response.text).toContain("data-poll-status");
  });

  it("escapes lead data", async () => {
    const lead = await prisma.lead.create({
      data: { firstName: "<script>alert(1)</script>", lastName: "X", reasonForCare: "Anxiety" },
    });
    const response = await request(app).get(`/dashboard/leads/${lead.id}`);

    expect(response.text).not.toContain("<script>alert(1)</script>");
    expect(response.text).toContain("&lt;script&gt;");
  });

  it("serves the browser call script", async () => {
    const response = await request(app).get("/public/webCall.js");
    expect(response.status).toBe(200);
    expect(response.text).toContain("retell-client-js-sdk@3.0.3");
  });
});

describe("basic auth", () => {
  const secured = createApp({
    callLauncher: new FakeLauncher("web"),
    dashboardAuth: { user: "demo", password: "s3cret" },
    retellApiKey: "k",
  });

  it("protects the dashboard and lead API", async () => {
    expect((await request(secured).get("/")).status).toBe(401);
    expect((await request(secured).post("/leads").send({})).status).toBe(401);
    expect((await request(secured).get("/")).headers["www-authenticate"]).toMatch(/^Basic/);
  });

  it("lets the right credentials through", async () => {
    expect((await request(secured).get("/").auth("demo", "s3cret")).status).toBe(200);
    expect((await request(secured).get("/").auth("demo", "wrong")).status).toBe(401);
  });

  it("leaves the Retell webhook and health check open", async () => {
    // Reaches the signature check (401 "Invalid signature"), not basic auth.
    const webhook = await request(secured).post("/webhooks/retell").send({});
    expect(webhook.status).toBe(401);
    expect(webhook.body).toEqual({ message: "Invalid signature" });
    expect((await request(secured).get("/health")).status).toBe(200);
  });
});
