import { describe, expect, it } from "vitest";
import { findMissingFields, isComplete } from "../src/eligibility/completeness.js";
import type { Benefits } from "../src/eligibility/types.js";

const complete: Benefits = {
  planType: "PPO",
  inNetwork: true,
  deductibleTotal: 1500,
  deductibleMet: 0,
  oopMaxTotal: null,
  oopMaxMet: null,
  copay: 30,
  coinsurancePct: null,
  priorAuthRequired: false,
  referralRequired: null,
  visitLimit: null,
  visitsUsed: null,
};

describe("findMissingFields", () => {
  it("finds nothing missing when every required field is set (optional fields may be null)", () => {
    expect(findMissingFields(complete, "mental_health_outpatient")).toEqual([]);
  });

  it("treats zero and false as known values", () => {
    expect(findMissingFields({ ...complete, deductibleMet: 0, inNetwork: false }, "mental_health_outpatient")).toEqual([]);
  });

  it("accepts coinsurance instead of a copay", () => {
    expect(findMissingFields({ ...complete, copay: null, coinsurancePct: 20 }, "mental_health_outpatient")).toEqual([]);
  });

  it("lists both copay and coinsurance when neither is known", () => {
    expect(findMissingFields({ ...complete, copay: null }, "mental_health_outpatient")).toEqual([
      "copay",
      "coinsurancePct",
    ]);
  });

  it("lists missing fields in requirement order", () => {
    const benefits = { ...complete, inNetwork: null, priorAuthRequired: null, deductibleMet: null };
    expect(findMissingFields(benefits, "mental_health_outpatient")).toEqual([
      "inNetwork",
      "deductibleMet",
      "priorAuthRequired",
    ]);
  });

  it("uses the default requirements for an unknown service type", () => {
    expect(findMissingFields({ ...complete, planType: null }, "something_else")).toEqual(["planType"]);
  });
});

describe("isComplete", () => {
  it("needs active coverage and no missing fields", () => {
    expect(isComplete({ coverageStatus: "active", missingFields: [] })).toBe(true);
    expect(isComplete({ coverageStatus: "active", missingFields: ["copay"] })).toBe(false);
    expect(isComplete({ coverageStatus: "inactive", missingFields: [] })).toBe(false);
    expect(isComplete({ coverageStatus: "not_found", missingFields: [] })).toBe(false);
  });
});
