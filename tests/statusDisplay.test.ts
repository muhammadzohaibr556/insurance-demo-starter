import { describe, expect, it } from "vitest";
import { LEAD_STATUSES } from "../src/orchestrator.js";
import {
  formatDuration,
  groupMemberId,
  initials,
  journeySteps,
  relativeTime,
  STATUS_DISPLAY,
  statusesForView,
  transcriptTurns,
} from "../src/statusDisplay.js";

describe("status display", () => {
  it("has a label for every lead status", () => {
    expect(Object.keys(STATUS_DISPLAY).sort()).toEqual([...LEAD_STATUSES].sort());
  });

  it("marks steps done, current and upcoming", () => {
    expect(journeySteps("NEW").map((s) => s.state)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(journeySteps("VERIFY_PENDING").map((s) => s.state)).toEqual(["done", "done", "current", "upcoming"]);
    expect(journeySteps("VERIFIED", true).map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
  });

  it("shows the insurer call as skipped when the lead finished without one", () => {
    expect(journeySteps("VERIFIED").map((s) => s.state)).toEqual(["done", "done", "skipped", "done"]);
    expect(journeySteps("MEMBER_NOT_FOUND").map((s) => s.state)).toEqual(["done", "done", "skipped", "done"]);
    expect(journeySteps("VERIFY_PENDING").map((s) => s.state)).toEqual(["done", "done", "current", "upcoming"]);
  });

  it("puts every status in exactly one filter besides all", () => {
    const views = ["active", "attention", "verified"] as const;
    for (const status of LEAD_STATUSES) {
      expect(views.filter((view) => statusesForView(view)?.includes(status))).toHaveLength(1);
    }
    expect(statusesForView("all")).toBeNull();
  });
});

describe("formatting helpers", () => {
  it("groups a member ID for reading aloud", () => {
    expect(groupMemberId("DHI100000001")).toBe("DHI 100 000 001");
    expect(groupMemberId("AETNA-12345")).toBe("AETNA-12345");
  });

  it("makes initials", () => {
    expect(initials("jordan", "Rivera")).toBe("JR");
    expect(initials(" ", "")).toBe("?");
  });

  it("formats relative times and durations", () => {
    const now = new Date("2026-10-26T12:00:00Z");
    expect(relativeTime(new Date("2026-10-26T11:59:50Z"), now)).toBe("just now");
    expect(relativeTime(new Date("2026-10-26T11:55:00Z"), now)).toBe("5 min ago");
    expect(relativeTime(new Date("2026-10-26T09:00:00Z"), now)).toBe("3 h ago");
    expect(formatDuration(new Date(0), new Date(134_000))).toBe("2:14");
    expect(formatDuration(null, new Date())).toBeNull();
  });

  it("splits a Retell transcript into turns", () => {
    expect(transcriptTurns("Agent: Hi, is this Jordan?\nUser: Yes.\nit's me\nAgent: Great.")).toEqual([
      { speaker: "agent", text: "Hi, is this Jordan?" },
      { speaker: "user", text: "Yes. it's me" },
      { speaker: "agent", text: "Great." },
    ]);
  });
});
