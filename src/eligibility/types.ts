// Normalized eligibility model shared by every adapter. Field names match the
// EligibilityResult columns in prisma/schema.prisma.

export type AdapterName = "mock" | "stedi";

// active / inactive come from the payer's coverage status; not_found from an
// AAA "subscriber not found" style rejection; unknown when the response says
// neither (other AAA errors, or no status at all).
export type CoverageStatus = "active" | "inactive" | "not_found" | "unknown";

export const BENEFIT_FIELDS = [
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
] as const;

export type BenefitField = (typeof BENEFIT_FIELDS)[number];

export interface Benefits {
  planType: string | null;
  inNetwork: boolean | null;
  deductibleTotal: number | null;
  deductibleMet: number | null;
  oopMaxTotal: number | null;
  oopMaxMet: number | null;
  copay: number | null;
  // Patient's share as a percentage, e.g. 20 for 20%.
  coinsurancePct: number | null;
  priorAuthRequired: boolean | null;
  referralRequired: boolean | null;
  visitLimit: number | null;
  visitsUsed: number | null;
}

export interface PayerError {
  code: string;
  description: string;
}

export interface NormalizedEligibility extends Benefits {
  adapter: AdapterName;
  coverageStatus: CoverageStatus;
  effectiveDate: string | null; // YYYY-MM-DD
  termDate: string | null; // YYYY-MM-DD
  errors: PayerError[];
  // Required fields (see completeness.ts) the response left null. Empty when
  // coverage is not active.
  missingFields: BenefitField[];
  rawResponse: unknown;
}

// What we know about the patient after intake (Agent 1).
export interface EligibilityRequest {
  payerName: string;
  memberId: string;
  dateOfBirth: string; // YYYY-MM-DD
  firstName: string;
  lastName: string;
  groupNumber?: string;
  serviceType: string; // e.g. mental_health_outpatient
}

export interface EligibilityAdapter {
  readonly name: AdapterName;
  check(request: EligibilityRequest): Promise<NormalizedEligibility>;
}
