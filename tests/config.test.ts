import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("applies demo defaults when optional values are empty", () => {
    const config = loadConfig({ RETELL_API_KEY: "", PUBLIC_BASE_URL: "" });

    expect(config.RETELL_API_KEY).toBeUndefined();
    expect(config.PUBLIC_BASE_URL).toBeUndefined();
    expect(config.ELIGIBILITY_ADAPTER).toBe("mock");
    expect(config.CLINIC_NPI).toBe("1999999984");
    expect(config.PORT).toBe(3000);
  });

  it("coerces PORT to a number", () => {
    expect(loadConfig({ PORT: "4123" }).PORT).toBe(4123);
  });

  it("rejects phone numbers that are not E.164", () => {
    expect(() => loadConfig({ RETELL_FROM_NUMBER: "555-0100" })).toThrow(/RETELL_FROM_NUMBER/);
  });

  it("requires a Stedi key when the stedi adapter is selected", () => {
    expect(() => loadConfig({ ELIGIBILITY_ADAPTER: "stedi" })).toThrow(/STEDI_TEST_API_KEY/);
    expect(loadConfig({ ELIGIBILITY_ADAPTER: "stedi", STEDI_TEST_API_KEY: "test_abc" }).ELIGIBILITY_ADAPTER).toBe(
      "stedi",
    );
  });

  it("rejects an unknown eligibility adapter", () => {
    expect(() => loadConfig({ ELIGIBILITY_ADAPTER: "availity" })).toThrow(/ELIGIBILITY_ADAPTER/);
  });
});
