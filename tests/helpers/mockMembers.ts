import type { MockMember } from "../../src/generated/prisma/client.js";
import { MOCK_MEMBERS } from "../../prisma/mockMembers.js";

// The seed members as database rows, without a database.
export function mockMemberRecord(scenario: string): MockMember {
  const seed = MOCK_MEMBERS.find((m) => m.scenario === scenario);
  if (!seed) throw new Error(`No seeded member for scenario ${scenario}`);
  const record = {
    groupNumber: null,
    planType: null,
    effectiveDate: null,
    termDate: null,
    carveOutName: null,
    carveOutPhone: null,
    ...seed,
    phoneOnlyFields: JSON.stringify(seed.phoneOnlyFields),
  };
  return record as MockMember;
}

export function allMockMemberRecords(): Map<string, MockMember> {
  return new Map(MOCK_MEMBERS.map((m) => [m.memberId, mockMemberRecord(m.scenario)]));
}
