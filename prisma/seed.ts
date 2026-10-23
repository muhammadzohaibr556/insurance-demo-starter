// Loads the mock insurer's members. Safe to run repeatedly (upserts).

import { prisma } from "../src/db.js";
import { MOCK_MEMBERS } from "./mockMembers.js";

async function main(): Promise<void> {
  for (const { phoneOnlyFields, ...member } of MOCK_MEMBERS) {
    const data = { ...member, phoneOnlyFields: JSON.stringify(phoneOnlyFields) };
    await prisma.mockMember.upsert({
      where: { memberId: member.memberId },
      create: data,
      update: data,
    });
  }
  const total = await prisma.mockMember.count();
  console.log(`Seeded ${MOCK_MEMBERS.length} mock members (${total} in database).`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
