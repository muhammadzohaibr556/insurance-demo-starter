# Implementation Plan: AI Insurance Verification Demo

Hand this file to Claude as the project brief. Build in the phase order below and stop at the end of each phase for a demo/check before continuing.

## 1. What we are building

A demo of US patient intake and insurance verification for a clinic:

1. A lead (test patient) is created.
2. **Agent 1** (Retell AI voice agent) calls the patient and collects insurance details.
3. The call's extracted data is saved via Retell webhook.
4. The backend runs an **eligibility check** (270/271) against a mock API or the Stedi sandbox.
5. If benefits are incomplete, **Agent 2** (Retell AI) calls a **mock insurer agent** and asks only the missing questions.
6. The lead is marked verified (or another final outcome) with a call reference number.
7. Clinic staff see results on a simple dashboard.

No real patient data. Everything runs with fake patients.

## 2. Test setup (already decided)

| Part | Demo setup |
|---|---|
| Voice agents | Retell AI (outbound calls via Create Phone Call API) |
| Caller number | A US number purchased in Retell (Retell numbers can only call US / a few countries, not Pakistan) |
| "Patient" phone | A Vyke US virtual number on the developer's phone; the developer plays the patient |
| Eligibility | Our own mock eligibility API (default); Stedi sandbox as a second adapter |
| Insurer | A second Retell agent on its own Retell number (inbound), answering from our mock database |
| Webhooks in dev | ngrok (or similar) tunnel to the local backend |

The developer buys numbers and creates API keys manually. Do not purchase numbers or spend credits from code; ask first.

## 3. Tech stack

- Node.js 20+ with TypeScript (`tsx` for dev, `tsc` for build)
- Express (keep `express.raw()` on the webhook route so the raw body is available for signature verification)
- SQLite with Prisma (easy to swap to Postgres later by changing the datasource)
- `retell-sdk` (npm) for calls and `Retell.verify(...)` for webhook signatures
- Native `fetch` for the Stedi adapter
- `zod` for validating request bodies, webhook payloads and adapter responses
- Dashboard: server-rendered HTML (EJS + HTMX), no separate frontend build
- Background work: a simple in-process job runner with `setTimeout`-based retries (no queue service for the demo)
- Config via `.env` (`dotenv`), validated with zod at startup
- Tests: Vitest + Supertest

**Before writing integration code, check the current Retell and Stedi docs** rather than relying on memory. API shapes change:
- Retell: https://docs.retellai.com (outbound calls, webhooks, post-call analysis, custom functions, dynamic variables)
- Stedi: https://www.stedi.com/docs (eligibility mock requests, test API keys; note Stedi has a legacy `.../2024-04-01/change/medicalnetwork/eligibility/v3` endpoint and a newer `.../eligibility-check` endpoint; prefer the newer one if the sandbox mock requests support it)

## 4. Repository layout

```
src/
  server.ts               # Express app, routes mounted
  config.ts               # env loading + zod validation
  db.ts                   # Prisma client
  orchestrator.ts         # state machine: decides next step per lead
  retellClient.ts         # start calls, verify webhooks
  jobs.ts                 # in-process job runner + retries
  routes/
    leads.ts              # create/list leads, start flow
    webhooks.ts           # POST /webhooks/retell
    tools.ts              # Retell custom-function endpoints for the mock insurer
    dashboard.ts          # HTML pages
  eligibility/
    types.ts              # EligibilityAdapter interface + NormalizedEligibility type
    mockAdapter.ts        # calls our mock API (or in-process function)
    stediAdapter.ts       # calls Stedi sandbox, maps response to normalized model
  mockInsurer/
    api.ts                # POST /mock-eligibility (271-style JSON)
  views/                  # EJS dashboard templates
prisma/
  schema.prisma           # tables from section 6
  seed.ts                 # seed mock members + scenarios
prompts/
  agent1_patient_intake.md
  agent2_insurer_verification.md
  mock_insurer_rep.md
tests/
.env.example
package.json
tsconfig.json
README.md
```

## 5. Environment variables (`.env.example`)

```
RETELL_API_KEY=
RETELL_FROM_NUMBER=+1...            # Retell number used for outbound calls
AGENT1_ID=agent_28767841ab708b5c772e07a464   # Retell agent: patient intake
AGENT2_ID=agent_653dbea7d88703ed105463fbb9   # Retell agent: insurer verification
MOCK_INSURER_AGENT_ID=agent_0c5718591faf245d609d4af1ec
MOCK_INSURER_NUMBER=+1...           # Retell number bound to mock insurer agent (inbound)
PUBLIC_BASE_URL=https://xxxx.ngrok.app
ELIGIBILITY_ADAPTER=mock            # mock | stedi
STEDI_TEST_API_KEY=
CLINIC_NAME=Lakeside Behavioral Health
CLINIC_NPI=1999999984               # dummy NPI for demo
CLINIC_TIN=00-0000000
CLINIC_CALLBACK=+1...
DATABASE_URL=file:./demo.db
PORT=3000
```

## 6. Data model

Define these as Prisma models in `prisma/schema.prisma`. Store JSON fields as `String` holding JSON (SQLite has no native JSON type in Prisma) and parse with zod on read.

**Lead**
- `id`, `created_at`, `first_name`, `last_name`, `phone` (E.164, the Vyke number in tests), `reason_for_care`, `service_type` (e.g. `mental_health_outpatient`), `status` (see state machine), `notes`

**InsuranceInfo** (from Agent 1)
- `lead_id`, `payer_name`, `member_id`, `group_number`, `dob`, `subscriber_name`, `subscriber_dob`, `relationship_to_subscriber`, `has_secondary_insurance`, `consent_given` (bool), `source_call_id`

**EligibilityResult** (normalized, from any adapter)
- `lead_id`, `adapter` (`mock`/`stedi`), `coverage_status`, `plan_type`, `effective_date`, `term_date`, `in_network`, `deductible_total`, `deductible_met`, `oop_max_total`, `oop_max_met`, `copay`, `coinsurance_pct`, `prior_auth_required`, `referral_required`, `visit_limit`, `visits_used`, `missing_fields` (JSON list), `raw_response` (JSON)

**Call**
- `id` (Retell call_id), `lead_id`, `agent` (`agent1`/`agent2`), `to_number`, `status`, `started_at`, `ended_at`, `transcript`, `recording_url`, `analysis` (JSON), `outcome`, `rep_name`, `call_reference`

**MockMember** (mock insurer database)
- `member_id`, `payer_name`, `first_name`, `last_name`, `dob`, `group_number`, `coverage_status`, `plan_type`, all benefit fields, `carve_out_name`, `carve_out_phone`, `scenario` (label)

## 7. Lead state machine (orchestrator)

```
NEW
 -> INTAKE_CALLING        (Agent 1 call started)
 -> INTAKE_DONE           (call_analyzed received, required fields present, consent=true)
 |  INTAKE_FAILED         (no answer / missing fields / no consent; retry up to 3x, 30 min apart)
 -> ELIGIBILITY_CHECKED
     -> VERIFIED          (no missing fields; skip Agent 2)
     -> INACTIVE          (coverage not active)
     -> MEMBER_NOT_FOUND
     -> VERIFY_CALLING    (missing fields -> Agent 2 call started)
         -> VERIFIED      (missing fields filled + call_reference captured)
         -> REDIRECT      (carve-out found: store name/phone, mark for follow-up)
         -> NEEDS_HUMAN   (rep refused, unclear answers, retries exhausted)
```

All transitions live in `orchestrator.ts`. Webhooks and user actions only call `orchestrator.advance(lead_id, event)`. Every transition is logged.

**Completeness rule:** a result is complete when `coverage_status == active` and every field in `REQUIRED_FIELDS[service_type]` is non-null. Start with: `plan_type, in_network, deductible_total, deductible_met, copay or coinsurance_pct, prior_auth_required`.

## 8. Retell setup

### Already done in the Retell dashboard (workspace "RipeSeed")

| Agent | Agent ID | Status |
|---|---|---|
| Agent 1 - Patient Intake | `agent_28767841ab708b5c772e07a464` | Single-prompt agent, prompt + 11 post-call extraction fields added |
| Agent 2 - Insurer Verification | `agent_653dbea7d88703ed105463fbb9` | Single-prompt agent, prompt + 17 post-call extraction fields + built-in `press_digit` (IVR) function |
| Mock Insurer Rep (Demo) | `agent_0c5718591faf245d609d4af1ec` | Single-prompt agent, "AI speaks first", custom function `lookup_member` |

The exact prompts are in `prompts/` (copy them into the repo). The agents are saved as drafts, not yet published.

**Still to do (manual, by the developer):**
- Complete Retell identity verification, then buy 2 US numbers: one for outbound calls (bind Agent 1 and Agent 2 as outbound agents, or pass `override_agent_id` per call), one bound to the Mock Insurer as its inbound agent.
- Copy the Retell API key into `.env`.
- Once ngrok is running: replace the placeholder URL in the Mock Insurer's `lookup_member` function (`https://replace-with-your-ngrok-url.ngrok-free.app/tools/lookup_member`) with `{PUBLIC_BASE_URL}/tools/lookup_member`, and set the webhook URL `{PUBLIC_BASE_URL}/webhooks/retell` (account-level webhook, or each agent's Webhook settings).
- Publish each agent after testing.

**`lookup_member` request shape:** "Payload: args only" is OFF, so Retell POSTs `{ "name": "lookup_member", "args": { "member_id": "...", "dob": "YYYY-MM-DD" }, "call": { ...call object... } }`. Verify the `x-retell-signature` header the same way as webhooks. Return JSON with: `found`, `coverage_status`, `effective_date`, `term_date`, `plan_type`, `in_network`, all benefit fields, `carve_out_name`, `carve_out_phone`, and a freshly generated `call_reference` (store it against the call). Timeout is 15 s.

**Agent 1 opener:** "User speaks first" (patient says hello). **Agent 2:** "User speaks first" (the IVR answers).

### Field reference

### Agent 1: patient intake (outbound)
- Dynamic variables passed per call: `patient_first_name`, `clinic_name`, `reason_for_care`
- Opening: identifies as an AI assistant calling from `{{clinic_name}}` about the patient's request, states the call may be recorded, asks for consent to collect insurance info.
- Collects: insurer name, member ID, group number, DOB, whether they are the policyholder (if not: subscriber name, DOB, relationship), any secondary insurance.
- Reads back member ID character by character for confirmation.
- Ends politely; handles "call me later" and voicemail (leave a short message, no PHI).
- **Post-call analysis custom fields** (these arrive in `call_analysis.custom_analysis_data` on the `call_analyzed` webhook): `consent_given` (boolean), `payer_name`, `member_id`, `group_number`, `dob`, `is_subscriber` (boolean), `subscriber_name`, `subscriber_dob`, `relationship`, `has_secondary_insurance` (boolean), `callback_requested` (boolean).

### Agent 2: insurer verification (outbound)
- Dynamic variables: `clinic_name`, `clinic_npi`, `clinic_tin`, `clinic_callback`, `patient_name`, `patient_dob`, `member_id`, `group_number`, `service_type`, `questions_to_ask` (a newline list built from `missing_fields`)
- Stages: navigate IVR (DTMF if supported) -> hold -> introduce as the clinic's representative and give NPI/TIN -> identify member -> confirm eligibility -> ask only `questions_to_ask` one at a time, repeating each answer back -> recap -> ask for rep name and reference number -> close.
- Guardrails in prompt: never invent a benefit; unknown stays unknown; answer honestly if asked whether it is an AI.
- **Post-call analysis custom fields:** `outcome` (selector: verified, inactive, member_not_found, redirect, needs_human, partial), `rep_name`, `call_reference`, and one field per benefit (`plan_type`, `in_network`, `deductible_total`, `deductible_met`, `oop_max_total`, `oop_max_met`, `copay`, `coinsurance_pct`, `prior_auth_required`, `referral_required`, `visit_limit`, `visits_used`, `carve_out_name`, `carve_out_phone`).

### Mock insurer rep (inbound, on `MOCK_INSURER_NUMBER`)
- Short spoken IVR ("For providers, press 1 or say provider"), optional hold line, then a rep persona.
- Must ask for NPI and member ID + DOB before sharing anything.
- Uses a **custom function** `lookup_member(member_id, dob)` that calls `POST {PUBLIC_BASE_URL}/tools/lookup_member` and answers only from the returned data.
- Gives a reference number from the tool response at the end (`REF-` + random digits generated by the backend and stored).
- Scenario behaviors come from the member's `scenario` (e.g. carve-out: says mental health is handled by another company and gives a name and number).

## 9. API endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/leads` | Create lead (form or JSON) |
| POST | `/leads/{id}/start` | Start the flow (triggers Agent 1 call) |
| POST | `/leads/{id}/retry` | Manually retry current step |
| GET | `/leads/{id}` | Lead detail JSON |
| POST | `/webhooks/retell` | Retell events; verify `x-retell-signature` with the SDK using the raw body; handle `call_started`, `call_ended`, `call_analyzed`; must be idempotent |
| POST | `/tools/lookup_member` | Custom function for mock insurer agent; verify it comes from Retell |
| POST | `/mock-eligibility` | Mock 271-style eligibility API backed by `MockMember` |
| GET | `/` | Dashboard: leads table with status, outcome, last update |
| GET | `/dashboard/leads/{id}` | Detail: intake data, eligibility result, calls with transcripts/recording links, timeline |

Use `metadata` on Create Phone Call (`lead_id`, `agent`) so webhooks map back to leads.

## 10. Mock scenarios (seed data)

| Scenario | Member setup | Expected end status |
|---|---|---|
| Fully covered | All benefits in mock 271 response | VERIFIED (Agent 2 skipped) |
| Missing mental health benefits | 271 omits mental health fields; mock rep knows them | VERIFIED via Agent 2 |
| Inactive | Coverage terminated | INACTIVE |
| Not found | Member ID unknown | MEMBER_NOT_FOUND |
| Carve-out | Rep says behavioral health handled by another company | REDIRECT |

The mock eligibility API returns `null` for fields that the scenario marks as "phone only," which is what triggers Agent 2.

## 11. Build phases and acceptance criteria

**Phase 0: Scaffold**
- Project skeleton (`npm init`, TypeScript, Express, Prisma), config, schema, seed script, `README` with setup steps (Retell dashboard steps, ngrok, `.env`).
- Scripts: `npm run dev` (tsx watch), `npm run build`, `npm test`, `npm run db:push`, `npm run db:seed`.
- Done when: `npm run dev` starts the server, `npm run db:push` creates tables, and `npm run db:seed` loads 5 mock members.

**Phase 1: Mock eligibility + adapters**
- `/mock-eligibility`, `EligibilityAdapter` interface, `MockAdapter`, `StediAdapter` (sandbox, mock requests only), normalization, completeness rule.
- Done when: unit tests show each scenario normalizes correctly and `missing_fields` is right; one Stedi sandbox mock request maps into the normalized model.

**Phase 2: Agent 1 end to end**
- Lead creation, start call via Retell, webhook handler with signature verification, save `InsuranceInfo`, state transitions, retries.
- Agent 1 is already configured in Retell (see section 8); keep `prompts/agent1_patient_intake.md` in sync if the prompt changes.
- Done when: developer creates a lead with their Vyke number, answers the call, and the dashboard shows the extracted insurance data with status INTAKE_DONE.

**Phase 3: Eligibility step in the flow**
- On INTAKE_DONE, run the selected adapter automatically, store the result, move to VERIFIED / INACTIVE / MEMBER_NOT_FOUND / VERIFY_CALLING.
- For the demo, map the patient's spoken member ID to a seeded mock member (the developer will say a seeded ID on the call).
- Done when: the "fully covered" scenario ends VERIFIED without any second call.

**Phase 4: Mock insurer + Agent 2**
- `/tools/lookup_member` (agents and prompts already exist in Retell), build `questions_to_ask` from `missing_fields`, start Agent 2 call to `MOCK_INSURER_NUMBER`, merge results, capture reference number.
- Done when: the "missing mental health benefits" scenario ends VERIFIED with a reference number, and "carve-out" ends REDIRECT.

**Phase 5: Dashboard polish + demo script**
- Leads table with filters by status, detail page with timeline, transcript, recording link, final benefits summary.
- `DEMO.md`: step-by-step script to run all 5 scenarios live.
- Done when: all 5 scenarios run end to end from the dashboard.

## 12. Testing

- Unit tests: normalization per scenario, completeness rule, state machine transitions, webhook signature check (valid/invalid), idempotent webhook handling (same event twice).
- Vitest for unit tests, Supertest for route tests.
- A fake Retell client (injected via an interface) so tests make no real calls.
- Manual tests: one live call per scenario.

## 13. Out of scope for the demo

- Real patient data, HIPAA hardening, BAAs
- Production telephony (Twilio/Telnyx SIP), international calling
- Real clearinghouse production keys
- Authentication on the dashboard (add basic auth only if the demo is exposed publicly)
- Calling real insurers

## 14. Notes for production later (do not build now)

- Electronic check first, voice only for gaps (already the design).
- Consent capture and TCPA compliance for patient calls; AI disclosure.
- Encrypt transcripts and recordings; access logs.
- Human review queue with SLAs.
