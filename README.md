# AI Insurance Verification Demo

A demo of US patient intake and insurance verification for a clinic. A Retell AI voice agent calls a (fake) patient to collect insurance details, the backend runs an eligibility check against a mock 270/271 API (or the Stedi sandbox), and if benefits are incomplete a second agent calls a mock insurer to ask only the missing questions.

No real patient data. Everything runs with fake patients. See [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for the full brief and build phases.

## Status

| Phase | Scope | State |
|---|---|---|
| 0 | Scaffold: TypeScript, Express, Prisma/SQLite, config, schema, seed | Done |
| 1 | Mock eligibility API + adapters | Next |
| 2 | Agent 1 end to end | |
| 3 | Eligibility step in the flow | |
| 4 | Mock insurer + Agent 2 | |
| 5 | Dashboard polish + demo script | |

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

## Environment

All variables are in [.env.example](.env.example) and validated with zod at startup ([src/config.ts](src/config.ts)). Retell keys, numbers and `PUBLIC_BASE_URL` may be empty until you need live calls. `STEDI_TEST_API_KEY` is required only when `ELIGIBILITY_ADAPTER=stedi`. Phone numbers must be E.164 (`+15555550100`).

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

## Retell setup (manual, by the developer)

The three agents already exist in the Retell workspace "RipeSeed" (IDs are the defaults in `.env.example`); their prompts are in [prompts/](prompts/). Still to do:

1. Complete Retell identity verification, then buy 2 US numbers:
   - one for outbound calls (`RETELL_FROM_NUMBER`), used by Agent 1 and Agent 2;
   - one bound to the Mock Insurer agent as its inbound agent (`MOCK_INSURER_NUMBER`).
2. Copy the Retell API key into `.env` as `RETELL_API_KEY`.
3. Start a tunnel to the local server (below) and set `PUBLIC_BASE_URL`.
4. In the Mock Insurer agent, replace the placeholder URL of the `lookup_member` function with `{PUBLIC_BASE_URL}/tools/lookup_member`.
5. Set the webhook URL to `{PUBLIC_BASE_URL}/webhooks/retell` (account level, or on each agent).
6. Publish each agent after testing.

Do not buy numbers or spend credits from code.

## Tunnel for webhooks (ngrok)

```bash
ngrok http 3000
```

Copy the `https://….ngrok-free.app` URL into `PUBLIC_BASE_URL` and the Retell settings above. The URL changes each time a free ngrok tunnel restarts.

## Project layout

```
src/
  server.ts        # starts the HTTP server
  app.ts           # Express app (routes are mounted here)
  config.ts        # env loading + zod validation
  db.ts            # Prisma client (SQLite via better-sqlite3 adapter)
  generated/       # Prisma client output (git-ignored, from `prisma generate`)
prisma/
  schema.prisma    # Lead, InsuranceInfo, EligibilityResult, Call, LeadEvent, MockMember, MockCallReference
  mockMembers.ts   # seed data for the mock insurer
  seed.ts
prisma.config.ts   # Prisma 7 config (datasource URL, seed command)
prompts/           # Retell agent prompts
tests/
```

To move to Postgres later: change the provider in `schema.prisma`, `DATABASE_URL`, and the driver adapter in `src/db.ts`.
