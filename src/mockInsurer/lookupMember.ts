// POST /tools/lookup_member: the Mock Insurer agent's custom function. Retell
// calls it mid-call with { name, args: { member_id, dob }, call } ("Payload:
// args only" is off), signed with x-retell-signature like webhooks. The rep
// answers only from what this returns.
//
// Unlike the 271, the rep knows every benefit, including the phone-only ones.
// Each successful lookup gets a fresh reference number, stored against the
// call, which the rep reads out at the end.

import { randomInt } from "node:crypto";
import express, { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { normalizeDate, normalizeMemberId } from "../intake.js";

const lookupRequestSchema = z.object({
  name: z.string().optional(),
  args: z.object({ member_id: z.string().min(1), dob: z.string().min(1) }),
  call: z.looseObject({ call_id: z.string().optional() }).optional(),
});

export interface LookupDeps {
  getApiKey: () => string | undefined;
  verify: (rawBody: string, signature: string, apiKey: string) => Promise<boolean>;
}

export function newCallReference(): string {
  return `REF-${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
}

export async function lookupMember(memberIdInput: string, dobInput: string, callId?: string): Promise<Record<string, unknown>> {
  const memberId = normalizeMemberId(memberIdInput).replace(/-/g, "");
  const dob = normalizeDate(dobInput);
  const member = await prisma.mockMember.findUnique({ where: { memberId } });

  if (!member || member.dob !== dob) {
    return {
      found: false,
      message: member
        ? "The date of birth does not match the member on file."
        : `No member with ID ${memberId} was found.`,
    };
  }

  const callReference = newCallReference();
  await prisma.mockCallReference.create({ data: { reference: callReference, memberId, callId } });

  return {
    found: true,
    member_name: `${member.firstName} ${member.lastName}`,
    payer_name: member.payerName,
    group_number: member.groupNumber,
    coverage_status: member.coverageStatus,
    plan_type: member.planType,
    effective_date: member.effectiveDate,
    term_date: member.termDate,
    in_network: member.inNetwork,
    deductible_total: member.deductibleTotal,
    deductible_met: member.deductibleMet,
    oop_max_total: member.oopMaxTotal,
    oop_max_met: member.oopMaxMet,
    copay: member.copay,
    coinsurance_pct: member.coinsurancePct,
    prior_auth_required: member.priorAuthRequired,
    referral_required: member.referralRequired,
    visit_limit: member.visitLimit,
    visits_used: member.visitsUsed,
    carve_out_name: member.carveOutName,
    carve_out_phone: member.carveOutPhone,
    call_reference: callReference,
  };
}

export function lookupMemberRouter(deps: LookupDeps): Router {
  const router = Router();

  router.post("/tools/lookup_member", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
    const apiKey = deps.getApiKey();
    if (!apiKey) {
      res.status(503).json({ message: "RETELL_API_KEY is not set; cannot verify Retell requests" });
      return;
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    const signature = req.headers["x-retell-signature"];
    if (typeof signature !== "string" || !(await deps.verify(rawBody, signature, apiKey))) {
      res.status(401).json({ message: "Invalid signature" });
      return;
    }

    let parsed: z.infer<typeof lookupRequestSchema>;
    try {
      parsed = lookupRequestSchema.parse(JSON.parse(rawBody));
    } catch {
      // The agent reads this, so say what is missing in plain words.
      res.json({ found: false, message: "A member ID and date of birth are both needed to look up a member." });
      return;
    }

    res.json(await lookupMember(parsed.args.member_id, parsed.args.dob, parsed.call?.call_id));
  });

  return router;
}
