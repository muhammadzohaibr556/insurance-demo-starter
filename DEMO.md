# Demo script

How to run the AI insurance verification demo live: five patients, five outcomes, all from the dashboard with web calls. You play the patient (Agent 1 calls) and the insurance rep (Agent 2 calls) through your browser microphone.

Fake patients only. Everything below uses the seeded mock insurer, "Demo Health Insurance".

## Before the demo (10 minutes)

1. **Start the app and a tunnel** in two terminals:

   ```bash
   npm run dev
   ```

   ```bash
   ngrok http 3000
   ```

2. **`.env`** has `RETELL_API_KEY` (the key with the webhook badge), `PUBLIC_BASE_URL` set to the ngrok URL, and `DASHBOARD_USER` / `DASHBOARD_PASSWORD`. Restart `npm run dev` after changing it.
3. **Retell dashboard** (only when the ngrok URL changed):
   - Settings → Webhooks: `{PUBLIC_BASE_URL}/webhooks/retell`
   - Mock Insurer Rep agent → Functions → `lookup_member`: `{PUBLIC_BASE_URL}/tools/lookup_member`
4. **Open `http://localhost:3000`** in Chrome (not the ngrok URL: the microphone only works on localhost or HTTPS) and log in. Use headphones so the agent doesn't hear itself.
5. **Warm-up**: run the "Test mock insurer" call on the leads page once. If Maria finds `DHI100000002` and gives a reference number, Retell, the tunnel and `lookup_member` all work.

## The five scenarios

| # | Patient (create this lead) | Say on the intake call | Expected end |
|---|---|---|---|
| 1 | Jordan Rivera | Demo Health Insurance, `DHI100000001`, April 12, 1990 | **Verified**, no insurer call |
| 2 | Taylor Nguyen | Demo Health Insurance, `DHI100000002`, September 23, 1985 | **Insurer call needed** → Agent 2 → **Verified** |
| 3 | Morgan Patel | Demo Health Insurance, `DHI100000003`, February 5, 1978 | **Coverage inactive** |
| 4 | Sam Lee | Demo Health Insurance, `DHI999999999`, any date | **Member not found** |
| 5 | Casey Johnson | Demo Health Insurance, `DHI100000004`, November 30, 1995 | **Insurer call needed** → Agent 2 → **Carve-out follow-up** |

The lead page shows the same table under **Demo members** next to the intake call. Member ID and date of birth must belong together: the right ID with the wrong date of birth ends in "Date of birth doesn't match".

### Every intake call (Agent 1)

1. On the leads page, **New lead**: first and last name, reason for care (e.g. "Anxiety, outpatient therapy"). No phone number needed.
2. Open the lead, click the round **call button**, allow the microphone.
3. Say **"Hello?"** first. Alex introduces itself, says the call may be recorded and asks for consent: say **yes**.
4. Answer one at a time:
   - Insurance company: **"Demo Health Insurance"** (say the company first, before any numbers)
   - Member ID: spell it slowly, **"D H I, one zero zero, zero zero zero, zero zero one"**, and confirm when Alex reads it back
   - Group number: "I don't have one" is fine
   - Date of birth: **"April twelfth, nineteen ninety"**
   - Policyholder: "It's in my name"
   - Other insurance: "No"
5. Confirm the recap and hang up when Alex says goodbye.
6. Within about a minute: **Intake complete**, then the eligibility check runs on its own and the lead moves to its outcome. The page refreshes by itself.

### Scenario 1: fully covered

Intake as above with `DHI100000001`. The lead goes straight to **Verified**: the stepper shows "Insurer call · not needed", and the verified card summarizes what the patient pays ($30 copay, $1,100 deductible left, no prior authorization).

Talking point: most patients never need a phone call; the electronic 271 answers everything.

### Scenario 2: missing benefits → Agent 2

1. Intake with `DHI100000002`, September 23, 1985. The lead ends in **Insurer call needed**, listing exactly what's missing: copay, coinsurance, prior authorization.
2. The **Rep sheet** below shows what the insurer knows. Click the call button on the Agent 2 panel: now you are the insurance rep.
3. Speak first: **"Demo Health Insurance, provider services, this is Maria. How can I help you?"**
4. Alex gives the clinic's NPI and the member. Confirm the member is active.
5. Answer only what Alex asks, from the rep sheet:
   - copay: **"Twenty-five dollars per visit"**
   - coinsurance: **"No coinsurance, it's a copay plan"**
   - prior authorization: **"Yes, prior authorization is required"**
6. When asked, give your name (**"Maria"**) and the reference number the page suggests, digit by digit.
7. Hang up. The lead ends **Verified**: "Confirmed by phone with Maria, reference …", and the phone answers are tagged **by phone** in the Coverage checklist.

Talking point: Agent 2 asks only the three questions the 271 couldn't answer, not a full benefits call.

### Scenario 3: inactive coverage

Intake with `DHI100000003`, February 5, 1978. The lead ends **Coverage inactive**, with the end date (June 30, 2026) and a prompt to ask about other insurance. No insurer call.

### Scenario 4: member not found, then fixed

1. Intake with `DHI999999999` and any date. The lead ends **Member not found**.
2. Show the fix: in the **Member not found** card, change the member ID to `DHI100000001` and the date of birth to `1990-04-12`, then **Update and re-check**. The timeline records the correction and the lead becomes **Verified**.

Talking point: staff correct a misheard ID without calling the patient back through the whole intake.

### Scenario 5: carve-out → redirect

1. Intake with `DHI100000004`, November 30, 1995. The lead ends **Insurer call needed**; the rep sheet says it's the carve-out scenario.
2. Start the Agent 2 call and answer as the rep: **"Mental health benefits for this member are managed by Demo Behavioral Health Partners. Their number is 555-555-0142."**
3. Give your name and a reference number, hang up.
4. The lead ends **Carve-out follow-up** with the company name and phone number.

### Bonus

- **Dependent on a parent's plan**: intake with `DHI100000005`, June 18, 2009, and say the insurance is under your parent's name. Ends **Verified**; the insurance card shows the policyholder.
- **Test mock insurer**: on the leads page, play the clinic calling Demo Health Insurance. Say "provider", give NPI `1999999984`, then a member ID and date of birth. Maria answers from `lookup_member` (including benefits the 271 leaves out) and gives a reference number, listed under **Recent lookups**.

## What to point out

- **Status at a glance**: summary tiles, filters and the progress bar on every lead row.
- **Timeline**: every step is logged, including the reason when something fails.
- **Transcripts and recordings** for every call, under Calls on the lead page.
- **Electronic first, phone only for gaps**: in production the same flow uses a real clearinghouse (Stedi) and Agent 2 calls the real insurer.

## Troubleshooting

| What you see | Likely cause | Fix |
|---|---|---|
| "Microphone access was blocked" | Browser blocked the mic | Allow it in the address bar's site settings; use `localhost`, not the ngrok URL |
| Stuck on "Waiting for Retell's call analysis" for more than 2 minutes | Webhook not arriving | Check ngrok is running and Retell's webhook URL matches `PUBLIC_BASE_URL`; restart `npm run dev` after changing `.env` |
| "Call didn't start" right after clicking | `RETELL_API_KEY` missing or wrong, or no Retell credit | Check `.env` and the Retell dashboard; the lead goes back so you can try again |
| Lead page says "Retell hasn't reported this call as started" | The page was closed before joining | Click **Mark as not joined** and start again |
| **Intake needs retry** · missing dob / member_id | Alex didn't catch an answer | Start the call again and speak slower; or use the correction form after the check |
| **Date of birth doesn't match** | Member ID and date of birth from different rows | Use the pair from the Demo members table, or correct it with **Update and re-check** |
| Maria says she can't find the member | `lookup_member` URL outdated, or ID/DOB mismatch | Update the function URL in Retell to the current ngrok URL |
| ngrok restarted | The free URL changed | Update `PUBLIC_BASE_URL`, the Retell webhook and the `lookup_member` URL |

## Between demos

Each run uses new leads, so there's nothing to reset. Old test leads stay in `demo.db`; filter the leads list or start from a clean database by deleting `demo.db` and running `npm run db:push && npm run db:seed` (this removes every lead).
