import { describe, expect, it } from "vitest";
import { isComplete } from "../src/eligibility/completeness.js";
import { MockAdapter } from "../src/eligibility/mockAdapter.js";
import type { EligibilityRequest } from "../src/eligibility/types.js";
import { buildMock271, type MockEligibilityRequest } from "../src/mockInsurer/mock271.js";
import { MOCK_MEMBERS, NOT_FOUND_MEMBER_ID } from "../prisma/mockMembers.js";
import { allMockMemberRecords } from "./helpers/mockMembers.js";

const members = allMockMemberRecords();
const requests: MockEligibilityRequest[] = [];

const adapter = new MockAdapter(
  async (request) => {
    requests.push(request);
    return buildMock271(members.get(request.subscriber.memberId) ?? null, request);
  },
  { npi: "1999999984", organizationName: "Lakeside Behavioral Health" },
);

function requestFor(scenario: string): EligibilityRequest {
  const member = MOCK_MEMBERS.find((m) => m.scenario === scenario)!;
  return {
    payerName: member.payerName,
    memberId: member.memberId,
    dateOfBirth: member.dob,
    firstName: member.firstName,
    lastName: member.lastName,
    serviceType: "mental_health_outpatient",
  };
}

describe("MockAdapter + mock 271, per scenario", () => {
  it("fully covered: every benefit comes back and nothing is missing", async () => {
    const result = await adapter.check(requestFor("fully_covered"));

    expect(result).toMatchObject({
      adapter: "mock",
      coverageStatus: "active",
      planType: "PPO",
      effectiveDate: "2026-01-01",
      termDate: null,
      inNetwork: true,
      deductibleTotal: 1500,
      deductibleMet: 400,
      oopMaxTotal: 6000,
      oopMaxMet: 900,
      copay: 30,
      coinsurancePct: 20,
      priorAuthRequired: false,
      referralRequired: false,
      visitLimit: 30,
      visitsUsed: 4,
      errors: [],
      missingFields: [],
    });
    expect(isComplete(result)).toBe(true);
  });

  it("missing mental health benefits: phone-only fields are null and listed as missing", async () => {
    const result = await adapter.check(requestFor("missing_mental_health_benefits"));

    expect(result).toMatchObject({
      coverageStatus: "active",
      planType: "HMO",
      inNetwork: true,
      deductibleTotal: 1000,
      deductibleMet: 1000,
      oopMaxTotal: 4500,
      oopMaxMet: 1250,
      copay: null,
      coinsurancePct: null,
      priorAuthRequired: null,
      referralRequired: true,
      visitLimit: null,
      visitsUsed: null,
    });
    expect(result.missingFields).toEqual(["copay", "coinsurancePct", "priorAuthRequired"]);
    expect(isComplete(result)).toBe(false);
  });

  it("inactive: coverage ended, no benefits and nothing to ask", async () => {
    const result = await adapter.check(requestFor("inactive"));

    expect(result).toMatchObject({
      coverageStatus: "inactive",
      planType: "EPO",
      effectiveDate: "2024-01-01",
      termDate: "2026-06-30",
      deductibleTotal: null,
      copay: null,
      missingFields: [],
    });
  });

  it("carve-out: the 271 has no mental health benefits, so they are missing", async () => {
    const result = await adapter.check(requestFor("carve_out"));

    expect(result).toMatchObject({
      coverageStatus: "active",
      planType: "PPO",
      inNetwork: true,
      deductibleTotal: 2000,
      deductibleMet: 150,
      copay: null,
      coinsurancePct: null,
      priorAuthRequired: null,
      referralRequired: null,
    });
    expect(result.missingFields).toEqual(["copay", "coinsurancePct", "priorAuthRequired"]);
  });

  it("dependent covered: complete without visit limits", async () => {
    const result = await adapter.check(requestFor("dependent_covered"));

    expect(result).toMatchObject({
      coverageStatus: "active",
      deductibleTotal: 3000,
      deductibleMet: 3000,
      copay: 40,
      coinsurancePct: 10,
      priorAuthRequired: false,
      visitLimit: null,
      visitsUsed: null,
      missingFields: [],
    });
  });

  it("not found: unknown member ID gives AAA 75", async () => {
    const result = await adapter.check({ ...requestFor("fully_covered"), memberId: NOT_FOUND_MEMBER_ID });

    expect(result.coverageStatus).toBe("not_found");
    expect(result.errors).toEqual([{ code: "75", description: "Subscriber/Insured Not Found" }]);
    expect(result.missingFields).toEqual([]);
  });

  it("not found: a known member ID with the wrong date of birth", async () => {
    const result = await adapter.check({ ...requestFor("fully_covered"), dateOfBirth: "1991-01-01" });
    expect(result.coverageStatus).toBe("not_found");
    expect(result.errors).toEqual([
      { code: "71", description: "Patient Birth Date Does Not Match That for the Patient on the Database" },
    ]);
  });

  it("sends the clinic as provider and asks for mental health benefits", async () => {
    requests.length = 0;
    await adapter.check(requestFor("fully_covered"));

    expect(requests[0]).toEqual({
      provider: { npi: "1999999984", name: { organization: "Lakeside Behavioral Health" } },
      subscriber: {
        memberId: "DHI100000001",
        dateOfBirth: "1990-04-12",
        name: { person: { firstName: "Jordan", lastName: "Rivera" } },
      },
      encounter: { services: [{ system: "STC", value: "MH" }] },
    });
  });

  it("keeps the raw 271 response", async () => {
    const result = await adapter.check(requestFor("fully_covered"));
    expect(result.rawResponse).toMatchObject({ payerId: "DEMO1", plans: [expect.objectContaining({ name: "Demo Health Insurance PPO" })] });
  });
});
