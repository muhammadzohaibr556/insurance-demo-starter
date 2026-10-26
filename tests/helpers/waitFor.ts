import { prisma } from "../../src/db.js";

// Waits for background work (the eligibility check after intake) to move a
// lead to `status`. Fails with the last seen status after `timeoutMs`.
export async function waitForStatus(leadId: string, status: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let current: string | undefined;
  while (Date.now() < deadline) {
    current = (await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } }))?.status;
    if (current === status) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Lead ${leadId} stayed ${current}; expected ${status}`);
}
