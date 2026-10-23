// Stedi Real-Time Eligibility Check (JSON, `plans` shape).
// Docs: https://www.stedi.com/docs/healthcare/api-reference/post-eligibility-check
//
// For the demo this runs with a Stedi *test* API key, which only accepts
// Stedi's predefined mock requests (exact payer, member ID, name and DOB, STC
// 30 only): https://www.stedi.com/docs/healthcare/api-reference/mock-requests-eligibility-checks

import { normalize271, PLAN_LEVEL_STC } from "./x271.js";
import type { EligibilityAdapter, EligibilityRequest, NormalizedEligibility } from "./types.js";

export const STEDI_ELIGIBILITY_URL = "https://healthcare.us.stedi.com/2026-06-01/eligibility-check";

// Payer IDs for the payers Stedi's mock requests cover, looked up by the
// payer name the patient says on the intake call.
export const STEDI_PAYER_IDS: Record<string, string> = {
  aetna: "60054",
  cigna: "62308",
  unitedhealthcare: "87726",
  "united healthcare": "87726",
  uhc: "87726",
};

export class StediError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "StediError";
  }
}

export class StediAdapter implements EligibilityAdapter {
  readonly name = "stedi";

  constructor(
    private readonly apiKey: string,
    private readonly provider: { npi: string; organizationName: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async check(request: EligibilityRequest): Promise<NormalizedEligibility> {
    const payerId = STEDI_PAYER_IDS[request.payerName.trim().toLowerCase()];
    if (!payerId) {
      throw new Error(`No Stedi payer ID known for payer "${request.payerName}"`);
    }

    const response = await this.fetchImpl(STEDI_ELIGIBILITY_URL, {
      method: "POST",
      headers: { Authorization: `Key ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        payerId,
        provider: { name: { organization: this.provider.organizationName }, npi: this.provider.npi },
        subscriber: {
          name: { person: { firstName: request.firstName, lastName: request.lastName } },
          memberId: request.memberId,
          dateOfBirth: request.dateOfBirth,
        },
        // Mock requests only support STC 30; mental health benefits are then
        // read from whatever MH-type entries the payer includes.
        encounter: { services: [{ system: "STC", value: PLAN_LEVEL_STC }] },
      }),
      signal: AbortSignal.timeout(30_000),
    });

    const text = await response.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    if (!response.ok) {
      const message = typeof body === "object" && body !== null && "message" in body ? String(body.message) : text;
      throw new StediError(response.status, `Stedi eligibility check failed (${response.status}): ${message}`, body);
    }
    return normalize271(body, { adapter: this.name, serviceType: request.serviceType });
  }
}
