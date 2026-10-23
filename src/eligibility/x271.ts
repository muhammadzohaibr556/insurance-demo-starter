// 271 eligibility response in Stedi's `plans` JSON shape (Real-Time
// Eligibility Check, POST /2026-06-01/eligibility-check), and its mapping to
// NormalizedEligibility. Our mock eligibility API returns the same shape, so
// both adapters share this normalizer.
//
// Only the fields we read are validated; everything else passes through and
// is kept in rawResponse.
// Docs: https://www.stedi.com/docs/healthcare/eligibility-response-shapes

import { z } from "zod";
import { findMissingFields } from "./completeness.js";
import type { AdapterName, Benefits, CoverageStatus, NormalizedEligibility, PayerError } from "./types.js";

const dateRangeSchema = z.looseObject({ start: z.string().optional(), end: z.string().optional() });

const benefitEntrySchema = z.looseObject({
  amount: z.string().optional(),
  percent: z.string().optional(), // decimal, "0.2" = 20%
  coverageLevel: z.string().optional(),
  insuranceType: z.string().optional(),
  network: z.looseObject({ indicator: z.string().optional() }).optional(),
  service: z.looseObject({ system: z.string().optional(), value: z.string().optional() }).optional(),
  timePeriod: z.string().optional(),
  priorAuthIndicator: z.string().optional(),
  quantity: z.looseObject({ qualifier: z.string().optional(), value: z.string().optional() }).optional(),
  messages: z.array(z.string()).optional(),
});

const statusEntrySchema = benefitEntrySchema.extend({ status: z.string() });

const entries = <T extends z.ZodType>(schema: T) => z.array(schema).optional();

export const x271ResponseSchema = z.looseObject({
  id: z.string().optional(),
  subscriber: z.looseObject({ dates: z.record(z.string(), dateRangeSchema).optional() }).optional(),
  dependent: z.looseObject({ dates: z.record(z.string(), dateRangeSchema).optional() }).optional(),
  errors: z.array(z.looseObject({ code: z.string(), description: z.string() })).optional(),
  plans: z
    .array(
      z.looseObject({
        name: z.string().optional(),
        benefits: z.looseObject({
          statuses: entries(statusEntrySchema),
          deductible: entries(benefitEntrySchema),
          outOfPocket: entries(benefitEntrySchema),
          coPayment: entries(benefitEntrySchema),
          coInsurance: entries(benefitEntrySchema),
          limitations: entries(benefitEntrySchema),
          benefitDescription: entries(benefitEntrySchema),
        }),
      }),
    )
    .optional(),
});

export type X271Response = z.infer<typeof x271ResponseSchema>;
type BenefitEntry = z.infer<typeof benefitEntrySchema>;
type StatusEntry = z.infer<typeof statusEntrySchema>;

// STC 30 = Health Benefit Plan Coverage (plan-level benefits).
export const PLAN_LEVEL_STC = "30";

// Service type codes to request and to read benefits from, per service type.
// Payers return mental health benefits under MH, and sometimes CF, A4, A6 or
// A8 (Stedi: "Service type codes").
export const SERVICE_TYPE_STCS: Record<string, readonly string[]> = {
  mental_health_outpatient: ["MH", "CF", "A4", "A6", "A8"],
};

export function stcsFor(serviceType: string): readonly string[] {
  return SERVICE_TYPE_STCS[serviceType] ?? [PLAN_LEVEL_STC];
}

// AAA codes that mean the payer could not find this member: 71 (DOB does not
// match), 72 (invalid member ID), 73 (invalid name), 75 (not found).
const NOT_FOUND_AAA_CODES = new Set(["71", "72", "73", "75"]);

const PLAN_TYPE_BY_INSURANCE_TYPE: Record<string, string> = {
  PREFERRED_PROVIDER_ORGANIZATION_PPO: "PPO",
  PREFERRED_PROVIDER_ORGANIZATION: "PPO",
  HEALTH_MAINTENANCE_ORGANIZATION_HMO: "HMO",
  HEALTH_MAINTENANCE_ORGANIZATION_HMO_MEDICARE_RISK: "HMO",
  EXCLUSIVE_PROVIDER_ORGANIZATION: "EPO",
  POINT_OF_SERVICE_POS: "POS",
};

export function normalize271(
  raw: unknown,
  options: { adapter: AdapterName; serviceType: string },
): NormalizedEligibility {
  const response = x271ResponseSchema.parse(raw);
  const errors: PayerError[] = (response.errors ?? []).map(({ code, description }) => ({ code, description }));
  const plan = response.plans?.[0];
  const benefits = plan?.benefits;
  const dates = response.dependent?.dates ?? response.subscriber?.dates;
  const coverageDates = dates?.plan ?? dates?.eligibility;
  const serviceStcs = stcsFor(options.serviceType);

  const statuses = benefits?.statuses ?? [];
  const planStatus = statuses.find((s) => serviceCode(s) === PLAN_LEVEL_STC) ?? statuses[0];
  const coverageStatus = toCoverageStatus(planStatus, errors);

  const empty: Benefits = {
    planType: null,
    inNetwork: null,
    deductibleTotal: null,
    deductibleMet: null,
    oopMaxTotal: null,
    oopMaxMet: null,
    copay: null,
    coinsurancePct: null,
    priorAuthRequired: null,
    referralRequired: null,
    visitLimit: null,
    visitsUsed: null,
  };

  const result: Benefits =
    coverageStatus === "active" && benefits
      ? readBenefits(benefits, planStatus, plan?.name, serviceStcs)
      : { ...empty, planType: planTypeOf(planStatus, plan?.name) };

  return {
    adapter: options.adapter,
    coverageStatus,
    effectiveDate: coverageDates?.start ?? null,
    termDate: coverageDates?.end ?? null,
    ...result,
    errors,
    missingFields: coverageStatus === "active" ? findMissingFields(result, options.serviceType) : [],
    rawResponse: raw,
  };
}

function toCoverageStatus(planStatus: StatusEntry | undefined, errors: PayerError[]): CoverageStatus {
  if (errors.some((e) => NOT_FOUND_AAA_CODES.has(e.code))) return "not_found";
  if (!planStatus) return "unknown";
  if (planStatus.status.startsWith("ACTIVE")) return "active";
  if (planStatus.status === "INACTIVE") return "inactive";
  return "unknown";
}

type PlanBenefits = NonNullable<NonNullable<X271Response["plans"]>[number]["benefits"]>;

function readBenefits(
  benefits: PlanBenefits,
  planStatus: StatusEntry | undefined,
  planName: string | undefined,
  serviceStcs: readonly string[],
): Benefits {
  const forService = (list: BenefitEntry[] | undefined) =>
    inNetworkIndividual(list).filter((e) => serviceStcs.includes(serviceCode(e) ?? ""));
  // Deductible and out-of-pocket usually sit at plan level (STC 30); a
  // service-specific entry wins when the payer sends one.
  const forServiceOrPlan = (list: BenefitEntry[] | undefined) => {
    const service = forService(list);
    return service.length > 0 ? service : inNetworkIndividual(list).filter((e) => serviceCode(e) === PLAN_LEVEL_STC);
  };

  const deductible = accumulator(forServiceOrPlan(benefits.deductible), (e) => money(e.amount));
  const outOfPocket = accumulator(forServiceOrPlan(benefits.outOfPocket), (e) => money(e.amount));
  const visits = accumulator(
    forService(benefits.limitations).filter((e) => e.quantity?.qualifier === "VISITS"),
    (e) => count(e.quantity?.value),
  );

  const serviceEntries = [
    ...(benefits.statuses ?? []),
    ...(benefits.coPayment ?? []),
    ...(benefits.coInsurance ?? []),
    ...(benefits.limitations ?? []),
    ...(benefits.benefitDescription ?? []),
  ].filter((e) => serviceStcs.includes(serviceCode(e) ?? ""));

  return {
    planType: planTypeOf(planStatus, planName),
    inNetwork: providerNetworkStatus(planStatus),
    deductibleTotal: deductible.total,
    deductibleMet: deductible.met,
    oopMaxTotal: outOfPocket.total,
    oopMaxMet: outOfPocket.met,
    copay: firstNumber(forService(benefits.coPayment), (e) => money(e.amount)),
    coinsurancePct: firstNumber(forService(benefits.coInsurance), (e) => percent(e.percent)),
    priorAuthRequired: priorAuth(serviceEntries),
    referralRequired: referral(serviceEntries),
    visitLimit: visits.total,
    visitsUsed: visits.met,
  };
}

function serviceCode(entry: BenefitEntry): string | undefined {
  return entry.service?.system === undefined || entry.service.system === "STC" ? entry.service?.value : undefined;
}

// Benefits that apply to an in-network provider, for one person.
function inNetworkIndividual(list: BenefitEntry[] | undefined): BenefitEntry[] {
  return (list ?? []).filter(
    (e) =>
      (e.network?.indicator === undefined || e.network.indicator === "IN_NETWORK" || e.network.indicator === "IN_AND_OUT_OF_NETWORK") &&
      (e.coverageLevel === undefined || e.coverageLevel === "INDIVIDUAL" || e.coverageLevel === "EMPLOYEE_ONLY"),
  );
}

// A yearly total plus how much is used. Payers send the used part directly
// (YEAR_TO_DATE) or as what is left (REMAINING).
function accumulator(list: BenefitEntry[], read: (e: BenefitEntry) => number | null): { total: number | null; met: number | null } {
  const byPeriod = (...periods: string[]) => firstNumber(list.filter((e) => periods.includes(e.timePeriod ?? "")), read);
  const total = byPeriod("CALENDAR_YEAR", "CONTRACT") ?? firstNumber(list.filter((e) => e.timePeriod === undefined), read);
  const yearToDate = byPeriod("YEAR_TO_DATE");
  const remaining = byPeriod("REMAINING");
  const met = yearToDate ?? (total !== null && remaining !== null ? round2(total - remaining) : null);
  return { total, met };
}

function firstNumber(list: BenefitEntry[], read: (e: BenefitEntry) => number | null): number | null {
  for (const entry of list) {
    const value = read(entry);
    if (value !== null) return value;
  }
  return null;
}

function planTypeOf(planStatus: StatusEntry | undefined, planName: string | undefined): string | null {
  const insuranceType = planStatus?.insuranceType;
  if (insuranceType) return PLAN_TYPE_BY_INSURANCE_TYPE[insuranceType] ?? insuranceType;
  return planName ?? null;
}

// A 271 has no standard field for whether the requesting provider is in
// network (the network indicator describes the benefit, not the provider).
// Some payers say it in a free-form message on the STC 30 status entry, e.g.
// "PROVIDER IS OUT NETWORK FOR MEMBER"; otherwise it stays unknown.
function providerNetworkStatus(planStatus: StatusEntry | undefined): boolean | null {
  for (const message of planStatus?.messages ?? []) {
    const text = message.toUpperCase();
    if (/PROVIDER IS (OUT OF|OUT) NETWORK|NON-AFFILIATED PROVIDER/.test(text)) return false;
    if (/PROVIDER IS IN NETWORK|PROVIDER IS IN-NETWORK/.test(text)) return true;
  }
  return null;
}

// REQUIRED / NOT_REQUIRED on any service entry. When the payer sent service
// entries without the indicator, Stedi's guidance is to assume "not
// required"; with no service entries at all it stays unknown.
function priorAuth(serviceEntries: BenefitEntry[]): boolean | null {
  const indicators = serviceEntries.map((e) => e.priorAuthIndicator).filter((v) => v !== undefined);
  if (indicators.includes("REQUIRED")) return true;
  if (indicators.includes("NOT_REQUIRED")) return false;
  if (indicators.length > 0 || serviceEntries.length === 0) return null; // only "U" (unknown), or nothing
  return false;
}

// Payers only report referrals in free-form messages.
function referral(serviceEntries: BenefitEntry[]): boolean | null {
  for (const message of serviceEntries.flatMap((e) => e.messages ?? [])) {
    const text = message.toUpperCase();
    if (/NO REFERRAL REQUIRED|REFERRAL NOT REQUIRED/.test(text)) return false;
    if (/REFERRAL REQUIRED/.test(text)) return true;
  }
  return null;
}

function money(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? round2(parsed) : null;
}

function percent(value: string | undefined): number | null {
  const decimal = money(value);
  return decimal === null ? null : round2(decimal * 100);
}

function count(value: string | undefined): number | null {
  const parsed = money(value);
  return parsed === null ? null : Math.round(parsed);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
