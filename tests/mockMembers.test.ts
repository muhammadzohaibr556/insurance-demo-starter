import { describe, expect, it } from "vitest";
import { MOCK_MEMBERS, NOT_FOUND_MEMBER_ID } from "../prisma/mockMembers.js";

const BENEFIT_FIELDS = [
  "planType",
  "inNetwork",
  "deductibleTotal",
  "deductibleMet",
  "oopMaxTotal",
  "oopMaxMet",
  "copay",
  "coinsurancePct",
  "priorAuthRequired",
  "referralRequired",
  "visitLimit",
  "visitsUsed",
];

describe("mock member seed data", () => {
  it("has five members with unique IDs and scenarios", () => {
    expect(MOCK_MEMBERS).toHaveLength(5);
    expect(new Set(MOCK_MEMBERS.map((m) => m.memberId)).size).toBe(5);
    expect(new Set(MOCK_MEMBERS.map((m) => m.scenario)).size).toBe(5);
  });

  it("covers the demo scenarios that need a member row", () => {
    const scenarios = MOCK_MEMBERS.map((m) => m.scenario);
    expect(scenarios).toEqual(
      expect.arrayContaining(["fully_covered", "missing_mental_health_benefits", "inactive", "carve_out"]),
    );
  });

  it("leaves the not-found member ID unseeded", () => {
    expect(MOCK_MEMBERS.some((m) => m.memberId === NOT_FOUND_MEMBER_ID)).toBe(false);
  });

  it("only marks known benefit fields as phone-only", () => {
    for (const member of MOCK_MEMBERS) {
      for (const field of member.phoneOnlyFields) {
        expect(BENEFIT_FIELDS).toContain(field);
      }
    }
  });

  it("gives the carve-out member a carve-out company and phone", () => {
    const carveOut = MOCK_MEMBERS.find((m) => m.scenario === "carve_out");
    expect(carveOut?.carveOutName).toBeTruthy();
    expect(carveOut?.carveOutPhone).toMatch(/^\+1\d{10}$/);
  });
});
