import { describe, expect, it } from "vitest";
import { intakeOutcome, normalizeDate, normalizeMemberId, parseIntakeAnalysis } from "../src/intake.js";

describe("parseIntakeAnalysis", () => {
  it("reads Agent 1's post-call extraction fields", () => {
    expect(
      parseIntakeAnalysis({
        consent_given: true,
        payer_name: " Demo Health Insurance ",
        member_id: "DHI100000001",
        dob: "1990-04-12",
        is_subscriber: false,
        subscriber_name: "Alex Rivera",
        has_secondary_insurance: "no",
        callback_requested: "false",
      }),
    ).toMatchObject({
      consent_given: true,
      payer_name: "Demo Health Insurance",
      member_id: "DHI100000001",
      dob: "1990-04-12",
      is_subscriber: false,
      subscriber_name: "Alex Rivera",
      has_secondary_insurance: false,
      callback_requested: false,
    });
  });

  it("drops empty, null and malformed values instead of failing", () => {
    expect(parseIntakeAnalysis({ consent_given: "maybe", payer_name: "", member_id: null, group_number: { x: 1 } })).toEqual({
      consent_given: undefined,
      payer_name: undefined,
      member_id: undefined,
      group_number: undefined,
      dob: undefined,
      is_subscriber: undefined,
      subscriber_name: undefined,
      subscriber_dob: undefined,
      relationship: undefined,
      has_secondary_insurance: undefined,
      callback_requested: undefined,
    });
  });

  it("treats a missing payload as empty", () => {
    expect(parseIntakeAnalysis(undefined).consent_given).toBeUndefined();
  });
});

describe("intakeOutcome", () => {
  const complete = { consent_given: true, payer_name: "Demo", member_id: "DHI1", dob: "1990-04-12" };

  it("is done with consent, insurer, member ID and DOB", () => {
    expect(intakeOutcome(parseIntakeAnalysis(complete))).toEqual({ outcome: "intake_done" });
  });

  it("fails without consent", () => {
    expect(intakeOutcome(parseIntakeAnalysis({ ...complete, consent_given: false })).outcome).toBe("no_consent");
    expect(intakeOutcome(parseIntakeAnalysis({ ...complete, consent_given: undefined })).outcome).toBe("no_consent");
  });

  it("fails when the patient asks for a callback", () => {
    expect(intakeOutcome(parseIntakeAnalysis({ ...complete, callback_requested: true })).outcome).toBe("callback_requested");
  });

  it("names the missing fields", () => {
    expect(intakeOutcome(parseIntakeAnalysis({ consent_given: true, payer_name: "Demo" }))).toEqual({
      outcome: "missing_fields",
      reason: "Missing member_id, dob",
    });
  });
});

describe("normalizeDate", () => {
  it.each([
    ["1990-04-12", "1990-04-12"],
    ["04/12/1990", "1990-04-12"],
    ["4-2-1990", "1990-04-02"],
    ["April 12, 1990", "1990-04-12"],
    ["April 12th 1990", "1990-04-12"],
    ["12 April 1990", "1990-04-12"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeDate(input)).toBe(expected);
  });

  it("keeps values it cannot read", () => {
    expect(normalizeDate("sometime in spring")).toBe("sometime in spring");
    expect(normalizeDate("13/45/1990")).toBe("13/45/1990");
  });
});

describe("normalizeMemberId", () => {
  it("removes spaces from a spelled-out ID and uppercases it", () => {
    expect(normalizeMemberId("d h i 1000 00001")).toBe("DHI100000001");
  });
});
