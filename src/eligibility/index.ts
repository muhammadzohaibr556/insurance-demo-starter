import type { Config } from "../config.js";
import { MockAdapter, type MockEligibilityCheck } from "./mockAdapter.js";
import { StediAdapter } from "./stediAdapter.js";
import type { EligibilityAdapter } from "./types.js";

export * from "./types.js";
export { findMissingFields, isComplete, REQUIRED_FIELDS } from "./completeness.js";
export { normalize271 } from "./x271.js";
export { MockAdapter } from "./mockAdapter.js";
export { StediAdapter } from "./stediAdapter.js";

export function createEligibilityAdapter(
  config: Pick<Config, "ELIGIBILITY_ADAPTER" | "STEDI_TEST_API_KEY" | "CLINIC_NPI" | "CLINIC_NAME">,
  runMockCheck: MockEligibilityCheck,
): EligibilityAdapter {
  const provider = { npi: config.CLINIC_NPI, organizationName: config.CLINIC_NAME };
  if (config.ELIGIBILITY_ADAPTER === "stedi") {
    // config.ts already refuses ELIGIBILITY_ADAPTER=stedi without a key.
    if (!config.STEDI_TEST_API_KEY) {
      throw new Error("ELIGIBILITY_ADAPTER=stedi requires STEDI_TEST_API_KEY");
    }
    return new StediAdapter(config.STEDI_TEST_API_KEY, provider);
  }
  return new MockAdapter(runMockCheck, provider);
}
