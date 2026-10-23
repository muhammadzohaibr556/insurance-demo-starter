import type { MockEligibilityRequest } from "../mockInsurer/mock271.js";
import { normalize271, stcsFor } from "./x271.js";
import type { EligibilityAdapter, EligibilityRequest, NormalizedEligibility } from "./types.js";

export type MockEligibilityCheck = (request: MockEligibilityRequest) => Promise<unknown>;

// Checks eligibility against our mock insurer. Calls the mock API's check
// function in-process (the same function behind POST /mock-eligibility)
// rather than over HTTP.
export class MockAdapter implements EligibilityAdapter {
  readonly name = "mock";

  constructor(
    private readonly runCheck: MockEligibilityCheck,
    private readonly provider: { npi: string; organizationName: string },
  ) {}

  async check(request: EligibilityRequest): Promise<NormalizedEligibility> {
    const raw = await this.runCheck({
      provider: { npi: this.provider.npi, name: { organization: this.provider.organizationName } },
      subscriber: {
        memberId: request.memberId,
        dateOfBirth: request.dateOfBirth,
        name: { person: { firstName: request.firstName, lastName: request.lastName } },
      },
      encounter: { services: stcsFor(request.serviceType).slice(0, 1).map((value) => ({ system: "STC", value })) },
    });
    return normalize271(raw, { adapter: this.name, serviceType: request.serviceType });
  }
}
