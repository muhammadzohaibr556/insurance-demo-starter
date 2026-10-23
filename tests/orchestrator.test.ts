import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { advance, nextStatus } from "../src/orchestrator.js";

afterAll(async () => {
  await prisma.$disconnect();
});

describe("nextStatus", () => {
  it("starts intake from NEW or INTAKE_FAILED only", () => {
    expect(nextStatus("NEW", { type: "intake_call_started" })).toBe("INTAKE_CALLING");
    expect(nextStatus("INTAKE_FAILED", { type: "intake_call_started" })).toBe("INTAKE_CALLING");
    expect(nextStatus("INTAKE_CALLING", { type: "intake_call_started" })).toBeNull();
    expect(nextStatus("INTAKE_DONE", { type: "intake_call_started" })).toBeNull();
  });

  it("ends intake only from INTAKE_CALLING", () => {
    expect(nextStatus("INTAKE_CALLING", { type: "intake_completed", callId: "c" })).toBe("INTAKE_DONE");
    expect(nextStatus("INTAKE_CALLING", { type: "intake_failed", reason: "x" })).toBe("INTAKE_FAILED");
    expect(nextStatus("NEW", { type: "intake_completed", callId: "c" })).toBeNull();
    expect(nextStatus("INTAKE_DONE", { type: "intake_failed", reason: "x" })).toBeNull();
  });
});

describe("advance", () => {
  const newLead = () =>
    prisma.lead.create({ data: { firstName: "Test", lastName: "Patient", reasonForCare: "Anxiety" } });

  it("applies a valid transition and logs it", async () => {
    const lead = await newLead();
    const result = await advance(lead.id, { type: "intake_call_started" });

    expect(result).toEqual({ applied: true, from: "NEW", to: "INTAKE_CALLING" });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("INTAKE_CALLING");
    const events = await prisma.leadEvent.findMany({ where: { leadId: lead.id } });
    expect(events).toEqual([
      expect.objectContaining({ type: "transition", fromStatus: "NEW", toStatus: "INTAKE_CALLING", message: "intake_call_started" }),
    ]);
  });

  it("ignores an event that does not fit the current status, and logs that", async () => {
    const lead = await newLead();
    const result = await advance(lead.id, { type: "intake_completed", callId: "c1" });

    expect(result).toEqual({ applied: false, status: "NEW" });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("NEW");
    expect(await prisma.leadEvent.findMany({ where: { leadId: lead.id } })).toEqual([
      expect.objectContaining({ type: "ignored" }),
    ]);
  });

  it("applies only one of two concurrent identical transitions", async () => {
    const lead = await newLead();
    const results = await Promise.all([
      advance(lead.id, { type: "intake_call_started" }),
      advance(lead.id, { type: "intake_call_started" }),
    ]);

    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(await prisma.leadEvent.count({ where: { leadId: lead.id, type: "transition" } })).toBe(1);
  });

  it("returns not applied for an unknown lead", async () => {
    expect(await advance("missing", { type: "intake_call_started" })).toEqual({ applied: false, status: null });
  });
});
