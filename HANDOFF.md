# Kavach — Handoff (session ending, low on tokens)

Read `README.md`, `ARCHITECTURE.md`, `DESIGN_DECISIONS.md`, `PROMPT_CONTRACTS.md`,
`CLAUDE.md` first — those are the spec. This file is "what's actually done,
what's broken right now, what's left" as of this handoff. The previous
handoff (git history) is now stale — this replaces it.

## TL;DR status

Core pipeline (voice call → transcript → extraction → escalation → Supabase
write → SMS notify) is **built and confirmed working end-to-end today**,
including a real Tier 3 escalation and a delivered SMS. Repo is now on
GitHub (personal account) with real history. Immediate next step: **one
more real test call to your own number** to confirm today's two changes
(tightened prompt + shortened SMS) both work together in a live call,
before recording the actual demo with your grandmother.

## What's confirmed working (tested today)

- **Anthropic key** — was dead (spend cap), now fixed. Verified via direct
  `callStructured()` smoke test — extraction/escalation calls work.
- **Tier 3 / emergency escalation** — fired correctly on real calls today
  (both from the deterministic keyword/streak floor AND LLM-raised). Confirmed
  in Supabase `calls`/`alerts` tables, reasoning text is coherent and
  correctly explains why the tier was raised above the deterministic floor.
  This also incidentally validated the streak logic (3 consecutive
  incomplete calls in a row correctly compounded the tier).
- **SMS delivery** — was silently failing (Twilio error 30044, "Trial
  Message Length Exceeded" — messages exceeded the trial account's ~160 GSM-7
  char segment cap once the `Sent from your Twilio trial account -` prefix
  was added, and the `…` ellipsis character forced UCS-2 encoding, halving
  that cap to 70 chars). Fixed by shortening `notify.ts`'s SMS body to a
  fixed short message (`Kavach: {tier label} for {name}. Please check on
  her.`, no reasoning/action text — full detail stays on the dashboard).
  Confirmed delivered via direct `notify()` call.
- **Daily check-in prompt verbosity** — real calls showed the agent bundling
  multiple questions per turn and being too wordy. Fixed in
  `PROMPT_CONTRACTS.md` section 2 + `vapi/assistant_config.json` (added
  explicit "one question per turn, 1-2 sentences, don't restate answers"
  rules) and **pushed live to the actual Vapi assistant via PATCH
  `/assistant/{id}`** (the assistant referenced by
  `VAPI_ONBOARDING_ASSISTANT_ID` in `.env` — despite the name, this is
  actually the daily check-in assistant; it was the only one ever created,
  directly in Vapi's dashboard). **Not yet tested on a real call** — the
  prompt fix is live but unverified in practice.
- **Repo/git** — kavach was accidentally nested inside a home-directory-wide
  git repo (wrong remote, tracked unrelated files). Fixed: kavach is now its
  own repo (`git init`'d fresh, personal identity, `.gitignore` correct —
  `.env` excluded, `__pycache__` excluded), pushed to your personal GitHub.
  Two commits: initial import, then today's prompt/automation changes.

## What's built but NOT yet tested end-to-end

- **`run_scheduled_calls.ts`** (new, `vapi/webhook_server/`) — queries
  `patient_profile` for consented patients whose `check_in_time` matches the
  current UTC hour, interpolates the daily check-in assistant template with
  real patient/family values, and POSTs to Vapi's create-call API. Supports
  `--dry-run` and `--hour=N` for testing without spending on a real call or
  waiting for the real hour. **Only dry-run tested — has never actually
  triggered a real Vapi call.** Found and fixed a real bug during dry-run
  testing: naive string interpolation into JSON could break on any patient
  value containing a quote character (e.g. `communication_notes`) — fixed
  with proper JSON-string escaping in `interpolate()`.
- **`.github/workflows/daily-calls.yml`** — hourly GitHub Actions cron that
  runs the above script. **Not needed for the grandmother demo** (you're
  triggering manually via Vapi's dashboard) — this is for the later
  always-on/unattended case. Not yet wired with real GitHub secrets, not yet
  run in CI.
- **`patient_profile.voice_id` column** — added to `schema.sql`, applied to
  the live Supabase table by you. Currently `null` for the seeded patient —
  fine, because the actual Vapi assistant (dashboard-created) already has a
  hardcoded ElevenLabs voice ID baked in from when you built it manually;
  this column only matters once `run_scheduled_calls.ts`'s interpolation
  path is actually used for real (multi-patient) traffic.

## Known gaps / do this before recording with your grandmother

1. **`patient_profile.phone_number` is still the placeholder
   `+919800000001`**, not your own number, despite `scripts/demo_seed.py`
   having been edited to use `+919928634454`. The seed script edit was never
   re-run against the live DB (or the DB predates that edit). **Fix in
   Supabase directly** before your test call: set `phone_number` on the
   Kamla Devi row to your own number first, confirm the fixed prompt + SMS
   both work on a real call, THEN switch it to your grandmother's real
   number for the actual recording.
2. **Do one real test call** (via Vapi dashboard, as you've been doing) to
   your own number first. Confirm: (a) the agent now asks one question at a
   time and isn't verbose, (b) SMS still arrives correctly with the new
   short format, (c) extraction/escalation/dashboard all still update
   correctly with today's Anthropic key.
3. **`consent_given`** is already `true` for the seeded patient (never
   actually asked via a real onboarding call — onboarding/consent assistant
   was never built in Vapi, this was a deliberate scope cut). Fine for demo
   purposes; the pitch narrative can say consent was already obtained.
4. Onboarding a *new* patient (e.g. actually re-registering your grandmother
   rather than reusing the Kamla Devi row) can be done by hand-editing
   Supabase directly — no onboarding UI exists yet. See "Onboarding page"
   below for the plan if you want to build it before or after the demo.

## Onboarding page (planned, not built)

Decision made this session: build this as a new page inside the existing
Lovable dashboard project (not a separate app), writing directly to
`patient_profile` + `family_members` via Supabase, since the dashboard
already talks to the same Supabase instance. Full Lovable prompt for this
page (collects patient details, medications, pain baseline, check-in
schedule, and the onboarding user's own contact info as the primary family
member; sets `consent_given = false` since real consent still needs the
onboarding voice call) is in this session's conversation history — ask for
it again if starting a fresh session, or check chat history/notes. Flow
once built: sign in to dashboard → "Add a family member" → fills form →
Vapi onboarding call happens separately → dashboard then shows their
check-ins/alerts.

## Environment / running state as of this handoff

- `.env`: `ANTHROPIC_AUTH_TOKEN` fixed and working (still on InMobi gateway
  — `ANTHROPIC_BASE_URL=https://exchange-aigateway.tools.inmobi.com/anthropic`,
  same risk noted in prior handoff about mixing employer infra into a
  personal/YC repo still applies, just not an active outage right now).
  `VAPI_PHONE_NUMBER_ID` and `VAPI_ONBOARDING_ASSISTANT_ID` (misnamed —
  it's actually daily_checkin) both set and working. `TWILIO_*` confirmed
  working (trial account, hence the message-length constraint above).
- ngrok tunnel needed for `webhook_server` to receive Vapi's end-of-call
  webhook — check it's still running (`ngrok http 3000`) and that the
  Vapi assistant's `serverUrl` / `.env`'s `WEBHOOK_PUBLIC_URL` point at the
  current tunnel URL before any test call (free ngrok URLs change on
  restart).
- Webhook server: `cd vapi/webhook_server && npm run dev` (or `npm run
  start` for non-watch). Env is loaded via `tsx --env-file=../../.env`, not
  `dotenv` — a `.env` edit needs a process restart to take effect.
- Repo is on your personal GitHub now — remember to keep using the
  `github-personal` SSH remote / personal git identity for any future
  commits from this checkout (not the InMobi org identity your machine
  defaults to globally).

## Suggested next steps, in order

1. Fix `patient_profile.phone_number` to your own number in Supabase.
2. Place one real test call via Vapi dashboard, confirm prompt pacing + SMS
   both work correctly together.
3. Switch `phone_number` to your grandmother's real number.
4. Record the actual demo / do the real validation call.
5. (Not blocking) Build the onboarding page in Lovable.
6. (Not blocking) Test `run_scheduled_calls.ts` against a real Vapi call
   (currently dry-run only) and wire GitHub Actions secrets, once you want
   unattended scheduling instead of manual dashboard triggers.
7. Write YC application text.
