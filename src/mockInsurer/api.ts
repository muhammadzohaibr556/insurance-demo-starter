import { Router } from "express";
import { prisma } from "../db.js";
import { buildMock271, mockEligibilityRequestSchema, type MockEligibilityRequest } from "./mock271.js";

// The mock insurer's eligibility check: what the MockAdapter calls in-process
// and what POST /mock-eligibility serves over HTTP.
export async function runMockEligibilityCheck(request: MockEligibilityRequest): Promise<Record<string, unknown>> {
  const member = await prisma.mockMember.findUnique({ where: { memberId: request.subscriber.memberId } });
  return buildMock271(member, request);
}

export const mockEligibilityRouter = Router();

mockEligibilityRouter.post("/mock-eligibility", async (req, res) => {
  const parsed = mockEligibilityRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      message: "Invalid eligibility request",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return;
  }
  res.json(await runMockEligibilityCheck(parsed.data));
});
