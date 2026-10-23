import type { BenefitField, Benefits, CoverageStatus } from "./types.js";

// A requirement is one field, or a group where any one non-null field is
// enough (e.g. a copay or a coinsurance percentage).
type Requirement = BenefitField | readonly BenefitField[];

const DEFAULT_REQUIRED_FIELDS: readonly Requirement[] = [
  "planType",
  "inNetwork",
  "deductibleTotal",
  "deductibleMet",
  ["copay", "coinsurancePct"],
  "priorAuthRequired",
];

export const REQUIRED_FIELDS: Record<string, readonly Requirement[]> = {
  mental_health_outpatient: DEFAULT_REQUIRED_FIELDS,
};

export function requiredFieldsFor(serviceType: string): readonly Requirement[] {
  return REQUIRED_FIELDS[serviceType] ?? DEFAULT_REQUIRED_FIELDS;
}

// Required fields that are still null. For an unmet "any of" group every
// field in the group is listed, so Agent 2 can ask about each.
export function findMissingFields(benefits: Benefits, serviceType: string): BenefitField[] {
  const missing: BenefitField[] = [];
  for (const requirement of requiredFieldsFor(serviceType)) {
    const group = typeof requirement === "string" ? [requirement] : requirement;
    if (group.every((field) => benefits[field] === null)) {
      missing.push(...group);
    }
  }
  return missing;
}

// The completeness rule: active coverage and nothing required is missing.
export function isComplete(result: { coverageStatus: CoverageStatus; missingFields: readonly BenefitField[] }): boolean {
  return result.coverageStatus === "active" && result.missingFields.length === 0;
}
