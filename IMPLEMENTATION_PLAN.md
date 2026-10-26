# Implementation Plan: AI Insurance Verification Demo

Hand this file to Claude as the project brief. Build in the phase order below and stop at the end of each phase for a demo/check before continuing.

## 1. What we are building

A demo of US patient intake and insurance verification for a clinic:

1. A lead (test patient) is created.
2. **Agent 1** (Retell AI voice agent) talks to the patient and collects insurance details.
3. The call's extracted data is saved via Retell webhook.
4. The backend runs an **eligibility check** (270/271) against a mock API or the Stedi sandbox.
5. If benefits are incomplete, **Agent 2** (Retell AI) talks to an insurance rep and asks only the missing questions.
6. The lead is marked verified (or another final outcome) with a call reference number.
7. Clinic staff see results on a simple dashboard.

No real patient data. Everything runs with fake patients.

Calls run as **Retell web calls** in the browser by default: the developer starts each call from the dashboard and talks to the agent through the laptop microphone. Real phone calls are an optional add-on (section 15).

## 2. Test setup (already decided)

| Part | Demo setup (default) |
|---|---|
| Voice agents | Retell AI web calls (Create Web Call API + Retell browser SDK), started from the dashboard |
| Phone numbers | None. No Retell numbers and no Vyke number needed |
| "Patient" | The developer plays the patient in an Agent 1 web call |
| Eligibility | Our own mock eligibility API (default); Stedi sandbox as a second adapter |
| Insurer | The developer plays the insurance rep in an Agent 2 web call. The Mock Insurer agent (answering from our mock database via `lookup_member`) is tested on its own with a "Test mock insurer" web call |
| Webhooks in dev | ngrok (or similar) tunnel to the local backend. Still required: web calls send the same webhooks as phone calls, and `lookup_member` is called by Retell |

Optional later: buy a Retell number and call a Vyke number on the developer's phone, and let Agent 2 call the Mock Insurer agent on its own number (section 15).

The developer buys numbers and creates API keys manually. Do not purchase numbers or spend credits from code; ask first.

## 3. Tech stack

- Node.js 20+ with TypeScript (`tsx` for dev, `tsc` for build)
- Express (keep `express.raw()` on the webhook route so the raw body is available for signature verification)
- SQLite with Prisma (easy to swap to Postgres later by changing the datasource)
- `retell-sdk` (npm) on the server: Create Web Call (default) / Create Phone Call (optional) and `Retell.verify(...)` for webhook signatures
- `retell-client-js-sdk` (v3) in the browser to join web calls. Loaded as an ES module from a pinned CDN URL (jsDelivr `+esm`) so the dashboard needs no frontend build. Use `RetellClient.createWebCall()` with a custom `fetch` that sends the create request to our backend, which creates the call with the real API key, dynamic variables and metadata (the README pattern for keeping the key on the server). Do not use the deprecated `RetellWebClient.startCall({ accessToken })` (removed in SDK 4.0), and do not use the SDK's `baseURL` option for this (it also redirects the audio transport)
- Native `fetch` for the Stedi adapter
- `zod` for validating request bodies, webhook payloads and adapter responses
- Dashboard: server-rendered HTML (EJS) with a small vanilla JS module for the call widget and status polling, no separate frontend build (HTMX turned out unnecessary so far)
- Background work: a simple in-process job runner with `setTimeout`-based retries (no queue service for the demo)
- Config via `.env` (`dotenv`), validated with zod at startup
- Tests: Vitest + Supertest

**Before writing integration code, check the current Retell and Stedi docs** rather than relying on memory. API shapes change:
- Retell: https://docs.retellai.com (web calls, browser SDK, outbound calls, webhooks, post-call analysis, custom functions, dynamic variables)
- Stedi: https://www.stedi.com/docs (eligibility mock requests, test API keys; note Stedi has a legacy `.../2024-04-01/change/medicalnetwork/eligibility/v3` endpoint and a newer `.../eligibility-check` endpoint; prefer the newer one if the sandbox mock requests support it)

## 4. Repository layout

```
src/
  server.ts               # starts the HTTP server
  app.ts                  # Express app, routes mounted
  config.ts               # env loading + zod validation
  db.ts                   # Prisma client
  orchestrator.ts         # state machine: decides next step per lead
  retellClient.ts         # Retell SDK client, verify webhooks
  calls/
    types.ts              # CallLauncher interface + call request/result types
    webCallLauncher.ts    # default: Retell Create Web Call
    phoneCallLauncher.ts  # optional: Retell Create Phone Call (CALL_MODE=phone)
    index.ts              # picks the launcher from CALL_MODE
  jobs.ts                 # in-process job runner + retries
  routes/
    leads.ts              # create/list leads, start flow, create web calls
    webhooks.ts           # POST /webhooks/retell
    tools.ts              # Retell custom-function endpoints for the mock insurer
    dashboard.ts          # HTML pages
  eligibility/
    types.ts              # EligibilityAdapter interface + NormalizedEligibility type
    mockAdapter.ts        # calls our mock API (or in-process function)
    stediAdapter.ts       # calls Stedi sandbox, maps response to normalized model
  mockInsurer/
    api.ts                # POST /mock-eligibility (271-style JSON)
  views/                  # EJS dashboard templates (lead detail has the web call widget)
public/
  webCall.js              # browser: Start call / Hang up with retell-client-js-sdk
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
CALL_MODE=web                       # web (default, browser mic) | phone (optional, needs RETELL_FROM_NUMBER)
RETELL_FROM_NUMBER=                 # optional: +1... Retell number for outbound phone calls
AGENT1_ID=agent_28767841ab708b5c772e07a464   # Retell agent: patient intake
AGENT2_ID=agent_653dbea7d88703ed105463fbb9   # Retell agent: insurer verification
MOCK_INSURER_AGENT_ID=agent_0c5718591faf245d609d4af1ec
MOCK_INSURER_NUMBER=                # optional: +1... Retell number bound to mock insurer agent (inbound)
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

`CALL_MODE=phone` is refused at startup unless `RETELL_FROM_NUMBER` is set.

## 6. Data model

Define these as Prisma models in `prisma/schema.prisma`. Store JSON fields as `String` holding JSON (SQLite has no native JSON type in Prisma) and parse with zod on read.

**Lead**
- `id`, `created_at`, `first_name`, `last_name`, `phone` (E.164; only dialed in phone mode, the Vyke number in that setup), `reason_for_care`, `service_type` (e.g. `mental_health_outpatient`), `status` (see state machine), `notes`

**InsuranceInfo** (from Agent 1)
- `lead_id`, `payer_name`, `member_id`, `group_number`, `dob`, `subscriber_name`, `subscriber_dob`, `relationship_to_subscriber`, `has_secondary_insurance`, `consent_given` (bool), `source_call_id`

**EligibilityResult** (normalized, from any adapter)
- `lead_id`, `adapter` (`mock`/`stedi`), `coverage_status`, `plan_type`, `effective_date`, `term_date`, `in_network`, `deductible_total`, `deductible_met`, `oop_max_total`, `oop_max_met`, `copay`, `coinsurance_pct`, `prior_auth_required`, `referral_required`, `visit_limit`, `visits_used`, `missing_fields` (JSON list), `raw_response` (JSON)

**Call**
- `id` (Retell call_id), `lead_id`, `agent` (`agent1`/`agent2`), `call_type` (`web`/`phone`), `to_number` (null for web calls), `status`, `started_at`, `ended_at`, `transcript`, `recording_url`, `analysis` (JSON), `outcome`, `rep_name`, `call_reference`

**MockMember** (mock insurer database)
- `member_id`, `payer_name`, `first_name`, `last_name`, `dob`, `group_number`, `coverage_status`, `plan_type`, all benefit fields, `carve_out_name`, `carve_out_phone`, `scenario` (label)

## 7. Lead state machine (orchestrator)

```
NEW                       (needs the Agent 1 call)
 -> INTAKE_CALLING        (Agent 1 call started)
 -> INTAKE_DONE           (call_analyzed received, required fields present, consent=true)
 |  INTAKE_FAILED         (not joined / no answer / missing fields / no consent)
 -> ELIGIBILITY_CHECKED
     -> VERIFIED          (no missing fields; skip Agent 2)
     -> INACTIVE          (coverage not active)
     -> MEMBER_NOT_FOUND
     -> VERIFY_PENDING    (missing fields; needs the Agent 2 call)
         -> VERIFY_CALLING    (Agent 2 call started)
             -> VERIFIED      (missing fields filled + call_reference captured)
             -> REDIRECT      (carve-out found: store name/phone, mark for follow-up)
             -> NEEDS_HUMAN   (rep refused, unclear answers, retries exhausted)
```

All transitions live in `orchestrator.ts`. Webhooks and user actions only call `orchestrator.advance(lead_id, event)`. Every transition is logged.

**Who starts a call** (states NEW, INTAKE_FAILED, VERIFY_PENDING):
- `CALL_MODE=web` (default): nobody automatically. The lead detail page shows a "Start call" button; clicking it creates the web call (the lead moves to INTAKE_CALLING / VERIFY_CALLING when the call is created). No automatic retries: after INTAKE_FAILED the button is shown again. A web call that is created but never joined ends with `error_user_not_joined` and counts as failed.
- `CALL_MODE=phone` (optional): the orchestrator places the phone call itself (`POST /leads/{id}/start` for Agent 1, right after VERIFY_PENDING for Agent 2) and retries INTAKE_FAILED up to 3x, 30 min apart.

**Eligibility step (built in Phase 3):** when intake completes, the check runs in the background (the Retell webhook is answered first). INTAKE_DONE -> ELIGIBILITY_CHECKED claims the lead while the adapter runs, so a check never runs twice; the outcome moves it on to VERIFIED / VERIFY_PENDING / INACTIVE / MEMBER_NOT_FOUND, or NEEDS_HUMAN when the 271 leaves coverage unclear. If the check itself fails (network, payer error, no member ID), the lead goes back to INTAKE_DONE with the reason, and `POST /leads/{id}/eligibility` (the "Run eligibility check" button) runs it again. A check interrupted by a restart is reset to INTAKE_DONE at startup.

**Insurer verification (built in Phase 4):** in VERIFY_PENDING the lead page starts the Agent 2 web call (`POST /leads/{id}/web-call` picks the agent from the status) with `questions_to_ask` built from the latest result's `missing_fields`; VERIFY_PENDING -> VERIFY_CALLING. A call nobody joined goes back to VERIFY_PENDING. On `call_analyzed` the rep's answers fill only the fields the 271 left empty (a new EligibilityResult with `adapter = agent2`), and the lead ends VERIFIED (nothing missing and a reference number), REDIRECT (carve-out), INACTIVE / MEMBER_NOT_FOUND (rep said so), or NEEDS_HUMAN (answers or reference missing). In phone mode with `MOCK_INSURER_NUMBER` set, the insurer call is placed automatically after the eligibility check.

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
- Copy the Retell API key into `.env`. No phone numbers are needed for web calls (buying numbers is the optional section 15).
- Once ngrok is running: replace the placeholder URL in the Mock Insurer's `lookup_member` function (`https://replace-with-your-ngrok-url.ngrok-free.app/tools/lookup_member`) with `{PUBLIC_BASE_URL}/tools/lookup_member`, and set the webhook URL `{PUBLIC_BASE_URL}/webhooks/retell` (account-level webhook, or each agent's Webhook settings).
- Publish each agent after testing.

**`lookup_member` request shape:** "Payload: args only" is OFF, so Retell POSTs `{ "name": "lookup_member", "args": { "member_id": "...", "dob": "YYYY-MM-DD" }, "call": { ...call object... } }`. Verify the `x-retell-signature` header the same way as webhooks. Return JSON with: `found`, `coverage_status`, `effective_date`, `term_date`, `plan_type`, `in_network`, all benefit fields, `carve_out_name`, `carve_out_phone`, and a freshly generated `call_reference` (store it against the call). Timeout is 15 s.

**Agent 1 opener:** "User speaks first" (patient says hello). **Agent 2:** "User speaks first" (the IVR answers). In a web call the developer speaks first in both: says hello as the patient, or answers as the insurer ("Demo Health Insurance, provider services").

### Calls: `CallLauncher`

All calls go through one interface so the orchestrator does not care how a call is placed:

```ts
interface CallLauncher {
  readonly mode: "web" | "phone";
  launch(request: {
    agentId: string;
    agent: "agent1" | "agent2" | "mock_insurer";
    leadId?: string;                       // absent for the "Test mock insurer" call
    dynamicVariables: Record<string, string>;
    toNumber?: string;                     // phone mode only
  }): Promise<LaunchedCall>;
}
// web:   { callType: "web", callId, accessToken, webCall: <Create Web Call response> }
// phone: { callType: "phone", callId }
```

- **`WebCallLauncher`** (default): Retell Create Web Call (`POST /v3/create-web-call`) with `agent_id`, `retell_llm_dynamic_variables` and `metadata` `{ lead_id, agent }`. Returns `call_id` and `access_token` (plus the rest of the response: `transport`, `ice_servers`, `expires_at`, which the browser SDK needs to connect).
- **`PhoneCallLauncher`** (optional): Retell Create Phone Call with `from_number = RETELL_FROM_NUMBER`, `to_number`, `override_agent_id`, the same dynamic variables and metadata. Used only when `CALL_MODE=phone`.
- Tests use a fake Retell client, so they never create real calls.

### Web calls in the dashboard

When a lead is in a state that needs a call (NEW / INTAKE_FAILED for Agent 1, VERIFY_PENDING for Agent 2), the lead detail page shows a call widget:

- "Start call" (the click is what allows the microphone prompt). The page runs `RetellClient.createWebCall({ agent_id, hooks })` from `retell-client-js-sdk`, with a custom `fetch` that turns the SDK's create request into `POST /leads/{id}/web-call` on our backend. The backend ignores the browser's body, picks the agent and dynamic variables from the lead's state, calls `WebCallLauncher`, stores the Call row, advances the lead, and returns Retell's Create Web Call response unchanged so the SDK can connect.
- Status shown from the SDK's `status` events: connecting, live, ended (plus errors such as a denied microphone).
- "Hang up" calls `call.end()`.
- After the call ends, Retell sends `call_ended` and then `call_analyzed`; the page polls `GET /leads/{id}` until the status changes, then reloads.
- If the browser cannot join a call it created (microphone denied, tab closed), the page calls `POST /leads/{id}/calls/{callId}/abandon` and the lead goes back to INTAKE_FAILED without waiting for a webhook. Only allowed while Retell has not reported the call as started. A lead stuck waiting on such a call shows a "Mark as not joined" button.
- Agent 1 web call: the developer plays the patient. Agent 2 web call: the developer plays the insurance rep (Agent 2 asks only the missing questions).
- "Test mock insurer" button (dashboard home): opens a web call with the Mock Insurer agent through `POST /mock-insurer/web-call` (no lead, no state change), so `lookup_member` can be tested on its own with a seeded member ID and DOB. The developer plays the clinic caller.

Web calls send the same webhooks (`call_started`, `call_ended`, `call_analyzed`) as phone calls, with the same `metadata` and `call_analysis.custom_analysis_data`, so one webhook handler serves both (`call_type` is `web_call` or `phone_call`).

### Field reference

### Agent 1: patient intake (web call by default, outbound phone call optionally)
- Dynamic variables passed per call: `patient_first_name`, `clinic_name`, `reason_for_care`
- Opening: identifies as an AI assistant calling from `{{clinic_name}}` about the patient's request, states the call may be recorded, asks for consent to collect insurance info.
- Collects: insurer name, member ID, group number, DOB, whether they are the policyholder (if not: subscriber name, DOB, relationship), any secondary insurance.
- Reads back member ID character by character for confirmation.
- Ends politely; handles "call me later" and voicemail (leave a short message, no PHI).
- **Post-call analysis custom fields** (these arrive in `call_analysis.custom_analysis_data` on the `call_analyzed` webhook): `consent_given` (boolean), `payer_name`, `member_id`, `group_number`, `dob`, `is_subscriber` (boolean), `subscriber_name`, `subscriber_dob`, `relationship`, `has_secondary_insurance` (boolean), `callback_requested` (boolean).

### Agent 2: insurer verification (web call by default, outbound phone call optionally)
- Dynamic variables: `clinic_name`, `clinic_npi`, `clinic_tin`, `clinic_callback`, `patient_name`, `patient_dob`, `member_id`, `group_number`, `service_type`, `questions_to_ask` (a newline list built from `missing_fields`)
- Stages: navigate IVR (DTMF if supported) -> hold -> introduce as the clinic's representative and give NPI/TIN -> identify member -> confirm eligibility -> ask only `questions_to_ask` one at a time, repeating each answer back -> recap -> ask for rep name and reference number -> close.
- Guardrails in prompt: never invent a benefit; unknown stays unknown; answer honestly if asked whether it is an AI.
- **Post-call analysis custom fields:** `outcome` (selector: verified, inactive, member_not_found, redirect, needs_human, partial), `rep_name`, `call_reference`, and one field per benefit (`plan_type`, `in_network`, `deductible_total`, `deductible_met`, `oop_max_total`, `oop_max_met`, `copay`, `coinsurance_pct`, `prior_auth_required`, `referral_required`, `visit_limit`, `visits_used`, `carve_out_name`, `carve_out_phone`).

### Mock insurer rep ("Test mock insurer" web call; inbound on `MOCK_INSURER_NUMBER` only in the optional phone setup)
- In the default web-call setup, Agent 2 does not talk to this agent (two agents can only talk to each other over a phone call). It is tested on its own from the dashboard, with the developer playing the clinic caller.
- Short spoken IVR ("For providers, press 1 or say provider"), optional hold line, then a rep persona.
- Must ask for NPI and member ID + DOB before sharing anything.
- Uses a **custom function** `lookup_member(member_id, dob)` that calls `POST {PUBLIC_BASE_URL}/tools/lookup_member` and answers only from the returned data.
- Gives a reference number from the tool response at the end (`REF-` + random digits generated by the backend and stored).
- Scenario behaviors come from the member's `scenario` (e.g. carve-out: says mental health is handled by another company and gives a name and number).

## 9. API endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/leads` | Create lead (form or JSON) |
| POST | `/leads/{id}/start` | Phone mode: start the flow (places the Agent 1 call). Web mode: 409, use the "Start call" button |
| POST | `/leads/{id}/web-call` | Web mode: create the web call the lead's current step needs (Agent 1 or Agent 2) and return Retell's Create Web Call response (`call_id`, `access_token`, `transport`, `ice_servers`, `expires_at`). 409 if the lead's state needs no call |
| POST | `/leads/{id}/calls/{callId}/abandon` | Web mode: the browser could not join a call it created; fails the intake step so it can be started again |
| POST | `/mock-insurer/web-call` | Web mode: create a "Test mock insurer" web call (no lead) |
| POST | `/leads/{id}/retry` | Manually retry current step |
| GET | `/leads/{id}` | Lead detail JSON |
| POST | `/webhooks/retell` | Retell events; verify `x-retell-signature` with the SDK using the raw body; handle `call_started`, `call_ended`, `call_analyzed`; must be idempotent |
| POST | `/tools/lookup_member` | Custom function for mock insurer agent; verify it comes from Retell |
| POST | `/mock-eligibility` | Mock 271-style eligibility API backed by `MockMember` |
| GET | `/` | Dashboard: leads table with status, outcome, last update |
| GET | `/dashboard/leads/{id}` | Detail: intake data, eligibility result, calls with transcripts/recording links, timeline |

Use `metadata` (`lead_id`, `agent`) on Create Web Call and Create Phone Call so webhooks map back to leads.

Open the dashboard at `http://localhost:3000` for web calls: browsers allow the microphone on `localhost` or HTTPS only. ngrok exposes the whole app publicly, and `/leads/{id}/web-call` spends Retell credits, so put basic auth (optional `DASHBOARD_USER` / `DASHBOARD_PASSWORD`) on the dashboard and the web-call routes in Phase 2. `/webhooks/retell` and `/tools/lookup_member` stay open and are protected by the Retell signature.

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
- Lead creation, `CallLauncher` (`WebCallLauncher` default, `PhoneCallLauncher` for `CALL_MODE=phone`), `POST /leads/{id}/web-call`, lead detail page with the web call widget (Start call / status / Hang up), webhook handler with signature verification (web and phone calls), save `InsuranceInfo`, state transitions, phone-mode retries, basic auth on dashboard routes.
- Agent 1 is already configured in Retell (see section 8); keep `prompts/agent1_patient_intake.md` in sync if the prompt changes.
- Done when: the developer creates a lead, clicks "Start call" on the lead page, talks to Agent 1 through the browser mic as the patient, and after hanging up the lead shows status INTAKE_DONE with the extracted insurance fields.

**Phase 3: Eligibility step in the flow**
- On INTAKE_DONE, run the selected adapter automatically, store the result, move to VERIFIED / INACTIVE / MEMBER_NOT_FOUND / VERIFY_PENDING.
- For the demo, map the patient's spoken member ID to a seeded mock member (the developer will say a seeded ID on the call).
- Done when: the "fully covered" scenario ends VERIFIED without any second call.

**Phase 4: Mock insurer + Agent 2**
- `/tools/lookup_member` (agents and prompts already exist in Retell), "Test mock insurer" web call, build `questions_to_ask` from `missing_fields`, Agent 2 web call from the lead page in VERIFY_PENDING, merge results, capture reference number.
- Done when:
  - the "Test mock insurer" web call looks up a seeded member through `lookup_member` and reads back a stored reference number;
  - for "missing mental health benefits", the developer clicks "Start call" in VERIFY_PENDING, plays the insurance rep in the Agent 2 web call (Agent 2 asks only the missing questions), gives a reference number, and the lead ends VERIFIED with that reference number;
  - "carve-out" ends REDIRECT the same way (the developer, as the rep, gives the carve-out company's name and number).

**Phase 5: Dashboard polish + demo script**
- Leads table with filters by status, detail page with timeline, transcript, recording link, final benefits summary.
- `DEMO.md`: step-by-step script to run all 5 scenarios live.
- Done when: all 5 scenarios run end to end from the dashboard with web calls.

## 12. Testing

- Unit tests: normalization per scenario, completeness rule, state machine transitions, webhook signature check (valid/invalid), idempotent webhook handling (same event twice), webhook handling for both `web_call` and `phone_call` payloads, launcher selection from `CALL_MODE`.
- Vitest for unit tests, Supertest for route tests.
- A fake Retell client (injected via an interface) so tests make no real calls.
- Manual tests: one live web call per scenario.

## 13. Out of scope for the demo

- Real patient data, HIPAA hardening, BAAs
- Production telephony (Twilio/Telnyx SIP), international calling
- Real clearinghouse production keys
- Authentication on the dashboard beyond optional basic auth (section 9)
- Calling real insurers

## 14. Notes for production later (do not build now)

- Electronic check first, voice only for gaps (already the design).
- Consent capture and TCPA compliance for patient calls; AI disclosure.
- Encrypt transcripts and recordings; access logs.
- Human review queue with SLAs.

## 15. Optional: real phone calls

Not needed for the demo. Do this only after the web-call flow works, and only when the developer decides to spend on numbers.

1. Complete Retell identity verification and buy **one** US number in Retell (Retell numbers can only call the US and a few other countries, not Pakistan). Bind Agent 1 and Agent 2 as its outbound agents, or rely on `override_agent_id` per call.
2. Put a **Vyke** US virtual number on the developer's phone; use it as the lead's `phone`.
3. Set `RETELL_FROM_NUMBER=<the Retell number>` and `CALL_MODE=phone`, then restart. `POST /leads/{id}/start` now places the Agent 1 phone call to the lead's number (the developer answers on Vyke as the patient), and the orchestrator places Agent 2 calls and retries by itself.
4. Optional, for a fully automated Agent 2: buy a second Retell number, bind the Mock Insurer agent as its inbound agent, and set `MOCK_INSURER_NUMBER`. Agent 2 phone calls then go to the Mock Insurer agent instead of the developer.

The webhook handler, orchestrator and eligibility code are the same in both modes.
