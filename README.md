# AI Insurance Verification Demo

A demo of US patient intake and insurance verification for a clinic. A Retell AI voice agent talks to a (fake) patient to collect insurance details, the backend runs an eligibility check against a mock 270/271 API (or the Stedi sandbox), and if benefits are incomplete a second agent talks to the insurer to ask only the missing questions.

Calls are **Retell web calls** by default: you start each call from the dashboard and talk to the agent through your browser microphone, playing the patient (Agent 1) or the insurance rep (Agent 2). No phone numbers are needed. Real phone calls are an optional add-on (`CALL_MODE=phone`, see [Optional: real phone calls](#optional-real-phone-calls)).

No real patient data. Everything runs with fake patients. See [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for the full brief and build phases, and [DEMO.md](DEMO.md) for the step-by-step script to run all five scenarios live.

## Status

| Phase | Scope | State |
|---|---|---|
| 0 | Scaffold: TypeScript, Express, Prisma/SQLite, config, schema, seed | Done |
| 1 | Mock eligibility API + adapters | Done (live Stedi check waits for a test key) |
| 2 | Agent 1 end to end (web calls) | Done (tested live) |
| 3 | Eligibility step in the flow | Done |
| 4 | Mock insurer + Agent 2 | Done (tested live) |
| 5 | Dashboard polish + demo script | Done, see [DEMO.md](DEMO.md) |

## Requirements

- Node.js 20+ (tested on Node 25)
- npm

## Setup

```bash
npm install            # also runs `prisma generate`
cp .env.example .env   # then fill in values (see below)
npm run db:push        # create the SQLite tables
npm run db:seed        # load the 5 mock insurer members
npm run dev            # http://localhost:3000/health
```

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the server with `tsx watch` |
| `npm run build` | Compile to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Type-check `src`, `prisma` and `tests` |
| `npm test` | Run Vitest (uses `test.db`, not `demo.db`) |
| `npm run db:push` | Sync `prisma/schema.prisma` to the database |
| `npm run db:seed` | Upsert the mock members (safe to re-run) |
| `npm run db:generate` | Regenerate the Prisma client into `src/generated/prisma` |
| `npm run stedi:check` | Send one free Stedi mock eligibility request (needs `STEDI_TEST_API_KEY`) and print the normalized result |

## Environment

All variables are in [.env.example](.env.example) and validated with zod at startup ([src/config.ts](src/config.ts)).

- `CALL_MODE`: `web` (default) or `phone`. `phone` is refused at startup unless `RETELL_FROM_NUMBER` is set.
- `RETELL_API_KEY` and `PUBLIC_BASE_URL` may be empty until you make live calls. `RETELL_FROM_NUMBER` and `MOCK_INSURER_NUMBER` are only for phone mode.
- `STEDI_TEST_API_KEY` is required only when `ELIGIBILITY_ADAPTER=stedi`.
- `DASHBOARD_USER` / `DASHBOARD_PASSWORD`: optional basic auth for the dashboard and lead API (set both). Set them whenever ngrok is running, since ngrok makes the whole app public and starting calls spends Retell credits. The Retell webhook and `/health` stay open.
- Phone numbers must be E.164 (`+15555550100`).

## Mock insurer members

Seeded by `npm run db:seed` from [prisma/mockMembers.ts](prisma/mockMembers.ts). Payer: **Demo Health Insurance**.

| Scenario | Member ID | Name | DOB | Expected end status |
|---|---|---|---|---|
| Fully covered | `DHI100000001` | Jordan Rivera | 1990-04-12 | VERIFIED (Agent 2 skipped) |
| Missing mental health benefits | `DHI100000002` | Taylor Nguyen | 1985-09-23 | VERIFIED via Agent 2 |
| Inactive | `DHI100000003` | Morgan Patel | 1978-02-05 | INACTIVE |
| Carve-out | `DHI100000004` | Casey Johnson | 1995-11-30 | REDIRECT |
| Dependent on parent's plan | `DHI100000005` | Riley Chen | 2009-06-18 | VERIFIED (Agent 2 skipped) |
| Not found | `DHI999999999` (not seeded) | any | any | MEMBER_NOT_FOUND |

Fields listed in a member's `phoneOnlyFields` come back as `null` from the mock 271, which is what triggers Agent 2.

## Eligibility

`POST /mock-eligibility` is the mock insurer's 270/271. It takes the same request body as Stedi's eligibility check and answers in Stedi's `plans` JSON shape, built from the `MockMember` row:

```bash
curl -s -X POST localhost:3000/mock-eligibility -H 'Content-Type: application/json' \
  -d '{"provider":{"npi":"1999999984"},"subscriber":{"memberId":"DHI100000001","dateOfBirth":"1990-04-12"}}'
```

Both adapters (`ELIGIBILITY_ADAPTER=mock` or `stedi`) map that shape through one normalizer ([src/eligibility/x271.ts](src/eligibility/x271.ts)) into the `EligibilityResult` fields, and the completeness rule ([src/eligibility/completeness.ts](src/eligibility/completeness.ts)) lists the required fields that are still missing. Those missing fields are what Agent 2 asks about.

- Mental health benefits are read from STC `MH` (also `CF`, `A4`, `A6`, `A8`); the deductible and out-of-pocket maximum fall back to plan level (STC `30`).
- Whether the clinic is in network is taken from a payer message such as `PROVIDER IS IN NETWORK FOR MEMBER`. Most real 271s don't say, so with Stedi `inNetwork` is usually missing and left for the Agent 2 call.
- AAA errors 71, 72, 73 and 75 mean the member was not found.

### Stedi sandbox

Create a **test** API key in the Stedi portal (free; sandbox accounts can only create test keys), put it in `STEDI_TEST_API_KEY`, then run `npm run stedi:check`. A test key only accepts Stedi's predefined mock requests, so the Stedi adapter only works with those exact patients (for example the Aetna mock member `AETNA12345`, Jane Doe, 2004-04-04).

## Run an Agent 1 web call (Phase 2)

1. In `.env`: `RETELL_API_KEY` (use the key with the **webhook** badge in Retell's API Keys page; only that key can verify webhook signatures).
2. Start the server and a tunnel, in two terminals:

   ```bash
   npm run dev
   ```

   ```bash
   ngrok http 3000
   ```

3. Put the ngrok URL in `PUBLIC_BASE_URL` (and `DASHBOARD_USER`/`DASHBOARD_PASSWORD`), restart `npm run dev`, and set Retell's webhook URL to `{PUBLIC_BASE_URL}/webhooks/retell`.
4. Open **http://localhost:3000** (not the ngrok URL; browsers only allow the microphone on localhost or HTTPS), create a lead, open it and click **Start call**. Allow the microphone.
5. Play the patient: say hello first, agree to share your insurance details, and give a seeded member ID and DOB, e.g. `DHI100000001` and April 12, 1990.
6. Hang up. Retell sends `call_ended` and then `call_analyzed`; the lead moves to **Intake complete** (or **Intake needs retry**, with the reason in the timeline). Analysis usually takes a few seconds to a minute.
7. The eligibility check then runs on its own (Phase 3) and the page refreshes with the outcome: **Verified** for `DHI100000001`, **Insurer call needed** for `DHI100000002` and `DHI100000004`, **Coverage inactive** for `DHI100000003`, **Member not found** for an unknown ID or a wrong date of birth. If the check fails (for example a Stedi error), the lead goes back to Intake complete with the reason and a **Run eligibility check** button.

If the browser cannot join a call it created (microphone blocked, tab closed), the page marks the call as not joined and the lead goes back to INTAKE_FAILED, so you can start again. A lead left waiting on a call that never started has a **Mark as not joined** button.

## Run an Agent 2 web call (Phase 4)

A lead whose 271 left benefits out (members `DHI100000002` and `DHI100000004`) ends the eligibility check in **Insurer call needed**. Its page lists the questions Agent 2 will ask and a **rep sheet** with the answers the mock insurer has on file.

1. Click **Start call** on the lead page. You play the insurance rep: speak first ("Demo Health Insurance, provider services, this is Maria").
2. Alex gives the clinic's NPI and the member, then asks only the listed questions. Answer from the rep sheet. For the carve-out member, say behavioral health is managed by Demo Behavioral Health Partners and give their number.
3. When asked, give your name and a reference number (the page suggests one).
4. Hang up. After Retell's analysis the lead ends **Verified** (answers merged into the coverage checklist, marked "by phone", with your reference), **Carve-out follow-up** (company name and phone), or **Needs staff review** (answers or the reference number missing).

## Test the mock insurer

The **Test mock insurer** call on the leads page talks to the Mock Insurer agent (Maria) on its own. You play the clinic: say "provider", give an NPI, then a member ID and date of birth. Maria looks the member up through `POST /tools/lookup_member` and answers only from what it returns, including the benefits the 271 leaves out. Each successful lookup gets a reference number, listed under **Recent lookups**.

The `lookup_member` URL in the Mock Insurer agent must be `{PUBLIC_BASE_URL}/tools/lookup_member` (update it when the ngrok URL changes).

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/leads` | Create a lead (JSON, or the dashboard form) |
| GET | `/leads`, `/leads/{id}` | List leads / lead detail with insurance info, calls and timeline |
| POST | `/leads/{id}/web-call` | Web mode: create the call the lead's step needs (Agent 1, or Agent 2 in Insurer call needed); returns Retell's Create Web Call response (used by the browser SDK) |
| POST | `/leads/{id}/calls/{callId}/abandon` | Web mode: the browser could not join this call |
| POST | `/leads/{id}/eligibility` | Run the eligibility check by hand (it normally starts on its own after intake) |
| POST | `/leads/{id}/insurance` | Correct the member ID / date of birth (after "member not found") and re-run the check |
| POST | `/mock-insurer/web-call` | Web mode: "Test mock insurer" call (no lead) |
| POST | `/tools/lookup_member` | Mock Insurer agent's custom function (Retell signature checked) |
| POST | `/leads/{id}/start`, `/leads/{id}/retry` | Phone mode: place / retry the call for the current step |
| POST | `/webhooks/retell` | Retell webhooks (signature checked) |
| POST | `/mock-eligibility` | Mock insurer 270/271 |
| GET | `/`, `/dashboard/leads/{id}` | Dashboard |

## Retell setup (manual, by the developer)

The three agents already exist in the Retell workspace "RipeSeed" (IDs are the defaults in `.env.example`); their prompts are in [prompts/](prompts/). Still to do:

1. Copy the Retell API key into `.env` as `RETELL_API_KEY`. No phone numbers are needed for web calls.
2. Start a tunnel to the local server (below) and set `PUBLIC_BASE_URL`.
3. In the Mock Insurer agent, replace the placeholder URL of the `lookup_member` function with `{PUBLIC_BASE_URL}/tools/lookup_member`.
4. Set the webhook URL to `{PUBLIC_BASE_URL}/webhooks/retell` (account level, or on each agent).
5. Publish each agent after testing.

## Tunnel for webhooks (ngrok)

Web calls still need a public URL: Retell sends the same webhooks (`call_started`, `call_ended`, `call_analyzed`) for web calls as for phone calls, and calls `lookup_member` from its servers.

```bash
ngrok http 3000
```

Copy the `https://….ngrok-free.app` URL into `PUBLIC_BASE_URL` and the Retell settings above. The URL changes each time a free ngrok tunnel restarts.

Open the dashboard itself at `http://localhost:3000`, not the ngrok URL: browsers only allow the microphone on `localhost` or HTTPS, and the ngrok URL is public.

## Optional: real phone calls

Not needed for the demo. Do not buy numbers or spend credits from code.

1. Complete Retell identity verification and buy one US number in Retell. Bind Agent 1 and Agent 2 as its outbound agents (or rely on `override_agent_id` per call).
2. Put a Vyke US virtual number on your phone and use it as the lead's phone number.
3. Set `RETELL_FROM_NUMBER` and `CALL_MODE=phone`, then restart. Calls are then placed by phone instead of from the browser.
4. Optional: buy a second number, bind the Mock Insurer agent as its inbound agent, and set `MOCK_INSURER_NUMBER` so Agent 2 calls the Mock Insurer agent instead of you.

## Project layout

```
src/
  server.ts        # starts the HTTP server
  app.ts           # Express app (routes are mounted here)
  config.ts        # env loading + zod validation
  db.ts            # Prisma client (SQLite via better-sqlite3 adapter)
  retellClient.ts  # Retell SDK client (created on first use)
  orchestrator.ts  # lead state machine; every transition is logged as a LeadEvent
  intake.ts        # Agent 1: start the call, read its post-call analysis, phone-mode retries
  jobs.ts          # in-process delayed jobs (phone-mode retries)
  auth.ts          # optional basic auth
  routes/          # leads, webhooks, dashboard
  views/           # EJS dashboard pages
  calls/           # CallLauncher: WebCallLauncher (default), PhoneCallLauncher (CALL_MODE=phone)
  eligibility/     # EligibilityAdapter (mock, stedi), 271 normalizer, completeness rule
  mockInsurer/     # POST /mock-eligibility and its 271 builder
  generated/       # Prisma client output (git-ignored, from `prisma generate`)
prisma/
  schema.prisma    # Lead, InsuranceInfo, EligibilityResult, Call, LeadEvent, MockMember, MockCallReference
  mockMembers.ts   # seed data for the mock insurer
  seed.ts
prisma.config.ts   # Prisma 7 config (datasource URL, seed command)
public/            # webCall.js (browser call widget, Retell browser SDK), styles.css
prompts/           # Retell agent prompts
scripts/           # stedi-mock-check.ts
tests/
```

To move to Postgres later: change the provider in `schema.prisma`, `DATABASE_URL`, and the driver adapter in `src/db.ts`.
