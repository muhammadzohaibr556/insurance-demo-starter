// Sends one Stedi eligibility mock request (Aetna, subscriber only) with the
// test API key from .env and prints the normalized result. Free: mock
// requests with a test key are not billed.
//
//   npm run stedi:check
//   npm run stedi:check -- --raw   # also print Stedi's raw response

import { config } from "../src/config.js";
import { StediAdapter } from "../src/eligibility/stediAdapter.js";

async function main(): Promise<void> {
  if (!config.STEDI_TEST_API_KEY) {
    console.error("Set STEDI_TEST_API_KEY in .env (a Stedi *test* API key) first.");
    process.exitCode = 1;
    return;
  }

  const adapter = new StediAdapter(config.STEDI_TEST_API_KEY, {
    npi: config.CLINIC_NPI,
    organizationName: config.CLINIC_NAME,
  });
  // Exact values from Stedi's "Aetna - Mock request 1"; other values are
  // rejected with a test key.
  const { rawResponse, ...normalized } = await adapter.check({
    payerName: "Aetna",
    memberId: "AETNA12345",
    dateOfBirth: "2004-04-04",
    firstName: "Jane",
    lastName: "Doe",
    serviceType: "mental_health_outpatient",
  });

  console.log(JSON.stringify(normalized, null, 2));
  if (process.argv.includes("--raw")) {
    console.log(JSON.stringify(rawResponse, null, 2));
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
