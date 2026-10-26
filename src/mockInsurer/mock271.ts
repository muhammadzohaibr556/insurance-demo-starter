// Builds the mock insurer's 271 response from a MockMember row, in the same
// JSON shape as Stedi's Real-Time Eligibility Check (`plans`), so the mock
// and Stedi adapters share one normalizer (src/eligibility/x271.ts).
//
// Fields listed in the member's phoneOnlyFields are left out, which is what
// sends the lead to Agent 2.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BenefitField } from "../eligibility/types.js";
import type { MockMember } from "../generated/prisma/client.js";

// The request accepted by POST /mock-eligibility: the subset of Stedi's
// eligibility-check request body the mock reads.
export const mockEligibilityRequestSchema = z.object({
  payerId: z.string().optional(),
  provider: z.object({
    npi: z.string().regex(/^\d{10}$/, "must be 10 digits"),
    name: z.object({ organization: z.string() }).optional(),
  }),
  subscriber: z.object({
    memberId: z.string().min(1),
    dateOfBirth: z.iso.date(),
    name: z.object({ person: z.object({ firstName: z.string(), lastName: z.string() }) }).optional(),
  }),
  encounter: z
    .object({ services: z.array(z.object({ system: z.string(), value: z.string() })) })
    .optional(),
});

export type MockEligibilityRequest = z.infer<typeof mockEligibilityRequestSchema>;

export const MOCK_PAYER_ID = "DEMO1";

// Mental health benefits are returned under this service type code.
const MENTAL_HEALTH_STC = { system: "STC", value: "MH", definition: "Mental Health" };
const PLAN_STC = { system: "STC", value: "30", definition: "Health Benefit Plan Coverage" };
const IN_NETWORK = { indicator: "IN_NETWORK" };

const INSURANCE_TYPE_BY_PLAN_TYPE: Record<string, string> = {
  PPO: "PREFERRED_PROVIDER_ORGANIZATION_PPO",
  HMO: "HEALTH_MAINTENANCE_ORGANIZATION_HMO",
  EPO: "EXCLUSIVE_PROVIDER_ORGANIZATION",
  POS: "POINT_OF_SERVICE_POS",
};

export function buildMock271(member: MockMember | null, request: MockEligibilityRequest): Record<string, unknown> {
  const envelope = {
    id: `ec_mock_${randomUUID()}`,
    payerId: request.payerId ?? MOCK_PAYER_ID,
    payer: { type: "PAYER", name: { organization: member?.payerName ?? "Demo Health Insurance" } },
    provider: { npi: request.provider.npi, name: request.provider.name },
  };

  // Like real payers: AAA 75 for an unknown member, AAA 71 when the member
  // exists but the date of birth does not match.
  if (!member || member.dob !== request.subscriber.dateOfBirth) {
    return {
      ...envelope,
      subscriber: { memberId: request.subscriber.memberId },
      plans: [],
      errors: [
        member
          ? {
              code: "71",
              description: "Patient Birth Date Does Not Match That for the Patient on the Database",
              followupAction: "Please Correct and Resubmit",
              location: "SUBSCRIBER",
            }
          : {
              code: "75",
              description: "Subscriber/Insured Not Found",
              followupAction: "Please Correct and Resubmit",
              location: "SUBSCRIBER",
            },
      ],
    };
  }

  const subscriber = {
    memberId: member.memberId,
    name: { person: { firstName: member.firstName, lastName: member.lastName } },
    dateOfBirth: member.dob,
    groupNumber: member.groupNumber ?? undefined,
    dates: {
      plan: {
        ...(member.effectiveDate ? { start: member.effectiveDate } : {}),
        ...(member.termDate ? { end: member.termDate } : {}),
      },
    },
  };
  const insuranceType = member.planType ? INSURANCE_TYPE_BY_PLAN_TYPE[member.planType] : undefined;
  const planName = member.planType ? `${member.payerName} ${member.planType}` : member.payerName;

  if (member.coverageStatus !== "active") {
    return {
      ...envelope,
      subscriber,
      plans: [
        {
          name: planName,
          benefits: {
            statuses: [{ status: "INACTIVE", coverageLevel: "INDIVIDUAL", insuranceType, service: PLAN_STC }],
          },
        },
      ],
      errors: [],
    };
  }

  const phoneOnly = new Set(parsePhoneOnlyFields(member.phoneOnlyFields));
  const known = <K extends BenefitField>(field: K) => (phoneOnly.has(field) ? null : member[field]);

  const planEntry = { coverageLevel: "INDIVIDUAL", network: IN_NETWORK, service: PLAN_STC };
  const mentalHealthEntry = { coverageLevel: "INDIVIDUAL", network: IN_NETWORK, service: MENTAL_HEALTH_STC };

  const inNetwork = known("inNetwork");
  const priorAuth = known("priorAuthRequired");
  const referral = known("referralRequired");
  const copay = known("copay");
  const coinsurance = known("coinsurancePct");
  const visitLimit = known("visitLimit");
  const visitsUsed = known("visitsUsed");
  const hasMentalHealthBenefits = [priorAuth, referral, copay, coinsurance, visitLimit].some((v) => v !== null);
  // Only "U" (unknown) when the payer sends mental health entries but not
  // the prior auth answer; see priorAuth() in x271.ts.
  const priorAuthIndicator = priorAuth === null ? "U" : priorAuth ? "REQUIRED" : "NOT_REQUIRED";
  const mhEntry = { ...mentalHealthEntry, priorAuthIndicator };

  const statuses: Record<string, unknown>[] = [
    {
      status: "ACTIVE_COVERAGE",
      coverageLevel: "INDIVIDUAL",
      insuranceType,
      network: { indicator: "IN_AND_OUT_OF_NETWORK" },
      service: PLAN_STC,
      ...(inNetwork === null
        ? {}
        : { messages: [inNetwork ? "PROVIDER IS IN NETWORK FOR MEMBER" : "PROVIDER IS OUT NETWORK FOR MEMBER"] }),
    },
  ];
  if (hasMentalHealthBenefits) {
    statuses.push({
      ...mhEntry,
      status: "ACTIVE_COVERAGE",
      insuranceType,
      ...(referral === null ? {} : { messages: [referral ? "REFERRAL REQUIRED" : "NO REFERRAL REQUIRED"] }),
    });
  }

  const accumulator = (total: number | null, met: number | null) => [
    ...(total === null ? [] : [{ ...planEntry, amount: String(total), timePeriod: "CALENDAR_YEAR" }]),
    ...(total === null || met === null ? [] : [{ ...planEntry, amount: String(total - met), timePeriod: "REMAINING" }]),
  ];

  return {
    ...envelope,
    subscriber,
    plans: [
      {
        name: planName,
        benefits: {
          statuses,
          deductible: accumulator(known("deductibleTotal"), known("deductibleMet")),
          outOfPocket: accumulator(known("oopMaxTotal"), known("oopMaxMet")),
          coPayment: copay === null ? [] : [{ ...mhEntry, amount: String(copay), timePeriod: "VISIT" }],
          coInsurance: coinsurance === null ? [] : [{ ...mhEntry, percent: String(coinsurance / 100) }],
          limitations: [
            ...(visitLimit === null
              ? []
              : [{ ...mhEntry, quantity: { qualifier: "VISITS", value: String(visitLimit) }, timePeriod: "CALENDAR_YEAR" }]),
            ...(visitLimit === null || visitsUsed === null
              ? []
              : [{ ...mhEntry, quantity: { qualifier: "VISITS", value: String(visitLimit - visitsUsed) }, timePeriod: "REMAINING" }]),
          ],
        },
      },
    ],
    errors: [],
  };
}

const phoneOnlyFieldsSchema = z.array(z.string());

export function parsePhoneOnlyFields(json: string): string[] {
  return phoneOnlyFieldsSchema.parse(JSON.parse(json));
}
