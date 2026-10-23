import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STEDI_ELIGIBILITY_URL, StediAdapter, StediError } from "../src/eligibility/stediAdapter.js";
import type { EligibilityRequest } from "../src/eligibility/types.js";

const activeFixture: unknown = JSON.parse(
  readFileSync(new URL("./fixtures/stedi-aetna-active.json", import.meta.url), "utf8"),
);

// Stedi's Aetna mock subscriber (exact values required with a test key).
const aetnaMockRequest: EligibilityRequest = {
  payerName: "Aetna",
  memberId: "AETNA12345",
  dateOfBirth: "2004-04-04",
  firstName: "Jane",
  lastName: "Doe",
  serviceType: "mental_health_outpatient",
};

const provider = { npi: "1999999984", organizationName: "Lakeside Behavioral Health" };

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("StediAdapter", () => {
  it("sends the mock request to the eligibility-check endpoint with the test key", async () => {
    const { calls, fetchImpl } = fakeFetch(200, activeFixture);
    await new StediAdapter("test_key_123", provider, fetchImpl).check(aetnaMockRequest);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(STEDI_ELIGIBILITY_URL);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: "Key test_key_123" });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      payerId: "60054",
      provider: { name: { organization: "Lakeside Behavioral Health" }, npi: "1999999984" },
      subscriber: {
        name: { person: { firstName: "Jane", lastName: "Doe" } },
        memberId: "AETNA12345",
        dateOfBirth: "2004-04-04",
      },
      encounter: { services: [{ system: "STC", value: "30" }] },
    });
  });

  it("maps a Stedi `plans` response into the normalized model", async () => {
    const { fetchImpl } = fakeFetch(200, activeFixture);
    const result = await new StediAdapter("test_key_123", provider, fetchImpl).check(aetnaMockRequest);

    expect(result).toMatchObject({
      adapter: "stedi",
      coverageStatus: "active",
      planType: "PPO",
      effectiveDate: "2026-01-01",
      termDate: "2026-12-31",
      // Out-of-network and family entries are ignored.
      deductibleTotal: 1000,
      deductibleMet: 500,
      oopMaxTotal: 6000,
      oopMaxMet: 250,
      // Mental health (STC CF) entries, not the hospital copay.
      copay: 35,
      coinsurancePct: 20,
      priorAuthRequired: false,
      referralRequired: null,
      visitLimit: null,
      visitsUsed: null,
      errors: [],
    });
    // A 271 rarely says whether the provider is in network; that is left
    // for the Agent 2 call.
    expect(result.inNetwork).toBeNull();
    expect(result.missingFields).toEqual(["inNetwork"]);
    expect(result.rawResponse).toEqual(activeFixture);
  });

  it("maps an AAA 75 rejection to not_found", async () => {
    const { fetchImpl } = fakeFetch(200, {
      id: "ec_1",
      payer: { name: { organization: "UNITEDHEALTHCARE" } },
      plans: [],
      errors: [
        {
          code: "75",
          description: "Subscriber/Insured Not Found",
          followupAction: "Please Correct and Resubmit",
          location: "SUBSCRIBER",
        },
      ],
    });
    const result = await new StediAdapter("k", provider, fetchImpl).check({ ...aetnaMockRequest, payerName: "UHC" });

    expect(result.coverageStatus).toBe("not_found");
    expect(result.errors).toEqual([{ code: "75", description: "Subscriber/Insured Not Found" }]);
  });

  it("reports other AAA errors as unknown coverage", async () => {
    const { fetchImpl } = fakeFetch(200, {
      plans: [],
      errors: [{ code: "42", description: "Unable to Respond at Current Time", followupAction: "Resubmit", location: "PAYER" }],
    });
    const result = await new StediAdapter("k", provider, fetchImpl).check(aetnaMockRequest);
    expect(result.coverageStatus).toBe("unknown");
  });

  it("throws a StediError with the status on HTTP errors", async () => {
    const { fetchImpl } = fakeFetch(401, { message: "Invalid API key" });
    const check = new StediAdapter("bad", provider, fetchImpl).check(aetnaMockRequest);

    await expect(check).rejects.toBeInstanceOf(StediError);
    await expect(check).rejects.toThrow(/401.*Invalid API key/);
  });

  it("refuses payers it has no Stedi payer ID for", async () => {
    const { calls, fetchImpl } = fakeFetch(200, activeFixture);
    await expect(
      new StediAdapter("k", provider, fetchImpl).check({ ...aetnaMockRequest, payerName: "Demo Health Insurance" }),
    ).rejects.toThrow(/No Stedi payer ID/);
    expect(calls).toHaveLength(0);
  });
});
