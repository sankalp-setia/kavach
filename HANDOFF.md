# Kavach — Handoff (Claude Code session ran out of tokens)

Read `README.md`, `ARCHITECTURE.md`, `DESIGN_DECISIONS.md`, `PROMPT_CONTRACTS.md`,
`CLAUDE.md` first — those are the spec. This file is just "what's actually
done, what's broken right now, what's left" as of this handoff.

## TL;DR status

Core pipeline (voice call → transcript → extraction → escalation → Supabase
write → SMS notify) is **built and has been confirmed working end-to-end on
a real Hindi test call**. Dashboard was just finished in Lovable (separate
tool, not in this repo's build). Immediate blocker: **the Anthropic API key
currently in `.env` has hit its spend cap and is dead** — see "Active
blocker" below, fix that first before anything else.

## Active blocker (fix this first)

`ANTHROPIC_AUTH_TOKEN` in `.env` points at an InMobi internal LLM gateway
(`ANTHROPIC_BASE_URL=https://exchange-aigateway.tools.inmobi.com/anthropic`).
That key just hit its $20 budget cap and now hard-fails every extraction/
escalation call with:

```
Model-level budget exceeded (virtual key scope): ... budget exceeded: 20.2768 >= 20.0000 dollars
```

This key was flagged earlier in the build as risky to use for a personal
side project (mixing employer infra credentials into a YC application repo)
— that risk has now materialized as a hard outage, not just a policy
concern. **Do not keep using this key.**

Two ways forward, pick one:

1. **Get a personal Anthropic API key** (console.anthropic.com) and put it
   in `ANTHROPIC_AUTH_TOKEN`, and clear `ANTHROPIC_BASE_URL` (leave blank —
   that base URL is InMobi-specific, a personal key talks to
   `api.anthropic.com` directly, which is the LangChain Anthropic client's
   default when `anthropicApiUrl` is unset).
2. **Switch to Gemini**, which is already fully wired (see below) — set
   `LLM_PROVIDER=gemini` in `.env`. `GEMINI_API_KEY` is already present in
   `.env`, but was hitting a **0-quota free-tier issue** earlier in this
   build (separate from the Anthropic issue) — see "Known issues" below,
   that needs a fresh key from aistudio.google.com/apikey before this path
   works.

Either way: after changing `.env`, restart the webhook server (`cd
vapi/webhook_server && npm run dev`, or `npm run start` for a non-watch
run) — env vars are loaded via `tsx --env-file=../../.env`, not `dotenv`,
so a plain code edit won't pick up `.env` changes, only a process restart
will.

## What's built and confirmed working

- **Repo scaffold + docs** — README, CLAUDE.md, ARCHITECTURE.md,
  DESIGN_DECISIONS.md, PROMPT_CONTRACTS.md all written and were kept in
  sync with code changes throughout the build (per CLAUDE.md rule #4 —
  keep following that rule if you change escalation logic or prompts).
- **Supabase schema + seed** — `supabase/schema.sql` (4 tables:
  patient_profile, family_members, calls, alerts, with indexes + Realtime
  enabled on calls/alerts) and `supabase/seed.sql` (one demo patient,
  "Kamla Devi", Hindi-speaking, diabetes+hypertension+chronic knee pain,
  with a pre-seeded `communication_notes` baseline) — both have been RUN
  against the live Supabase project already (not just written to disk).
- **Vapi daily check-in assistant** — created directly in Vapi's dashboard
  (not via the templated `vapi/assistant_config.json`, which remains a
  reference template with `{{placeholders}}` — the actual assistant in
  Vapi's dashboard has the interpolated prompt pasted in by hand). Voice
  calls in Hindi have been placed and completed successfully.
- **Onboarding/consent assistant** — NOT created in Vapi's dashboard yet.
  Only daily_checkin was set up. The prompt for it exists in
  `PROMPT_CONTRACTS.md` section 1 (template) — needs the same manual
  interpolate-and-paste treatment as daily_checkin got. Not blocking demo
  if narrative just says "consent already obtained" (patient_profile row
  already has `consent_given: true` seeded), but worth doing for
  completeness if time allows.
- **webhook_server** (`vapi/webhook_server/`) — Express server, receives
  Vapi's end-of-call webhook, runs extraction → escalation → Supabase
  writes → notify. Confirmed working end-to-end on a real call (see
  "Confirmed real call result" below).
  - `extraction.ts` / `escalation.ts` — refactored mid-build from raw
    `@anthropic-ai/sdk` tool-use calls to **LangChain** (`llm.ts` is the
    shared provider-agnostic entry point, using Zod schemas +
    `withStructuredOutput`). This was a deliberate choice (see
    DESIGN_DECISIONS.md) so provider swaps are an env var change
    (`LLM_PROVIDER=anthropic|gemini`), not a code change.
  - `keyword_safety_net.ts` — deterministic emergency-keyword regex match,
    independent of any LLM call, feeds into escalation's Tier-3 floor.
  - `escalation.ts`'s core invariant: `finalTier =
    Math.max(deterministicFloor, llmSuggestedTier)` — the LLM can raise a
    tier, never lower one already set by hard rules. This is enforced in
    code, not just prompted.
  - `notify.ts` — sends Twilio SMS on tier >= 2 (tier 1 is currently just a
    console.log stub, no email integration built).
  - **Bug fixed mid-build**: Zod schema originally rejected `"true"`/`"false"`
    string values that the LLM occasionally returns instead of real
    booleans for boolean-typed fields (`ate_meals`, `mobility_issue_mentioned`,
    etc). Fixed via `z.preprocess` coercion in `extraction.ts` — look at
    `looseBoolean` / `looseBooleanOrUnclear` there if you see a similar
    Zod validation crash on a NEW field, same fix pattern applies.
  - **Bug fixed mid-build**: `patient_id` extraction from Vapi's webhook
    payload. Original assumption (that Vapi echoes back custom
    `metadata.patient_id` set at call-creation time) does NOT hold for
    calls triggered manually via Vapi's dashboard UI — the payload simply
    has no metadata field. Fixed with a `DEFAULT_PATIENT_ID` env var
    fallback in `index.ts`'s `extractPatientId()` (see the code comment
    there — this is a deliberate single-patient-demo simplification, not a
    real multi-patient solution; if you ever add a second patient, you'll
    need real metadata round-tripping or phone-number-based lookup
    instead).
- **Dashboard** — built in Lovable (separate tool, outside this repo's
  build pipeline per CLAUDE.md rule #1). The exact prompt used to generate
  it is preserved below in case it needs regenerating or extending:

  <details>
  <summary>Lovable dashboard prompt used</summary>

  ```
  Build a web dashboard called "Kavach — Family View" for monitoring an elderly
  parent's daily AI wellness check-in calls. Connect directly to Supabase
  (I'll provide URL + anon key) using the Supabase JS client with a realtime
  subscription so the dashboard updates live without refresh.

  Tables (read-only from this dashboard, except one write — see below):

  - patient_profile: id, name, age, known_conditions (text[]), medications (jsonb
    array of {name, dosage, frequency, critical}), communication_notes (text)
  - calls: id, patient_id, started_at, duration_sec, call_completed (bool),
    extracted (jsonb — structured call summary), tier (int 0-3),
    escalation_reasoning (text), created_at
  - alerts: id, call_id, patient_id, tier (int), reasoning (text), created_at,
    acknowledged (bool), acknowledged_by (text), acknowledged_at

  Build these views:

  1. Header: patient name + a big status badge showing their current state —
     green if latest call tier is 0, yellow if 1-2, red if 3. Pull from the
     most recent row in `calls` ordered by created_at desc.

  2. Active alerts panel: list all rows from `alerts` where acknowledged =
     false, most recent first. Each alert shows: tier (as a colored badge,
     same green/yellow/red scheme), the reasoning text, and a timestamp. Each
     has an "Acknowledge" button — clicking it should UPDATE that alert row:
     set acknowledged = true, acknowledged_by = a simple text input or fixed
     name, acknowledged_at = now(). This is the one write operation in this
     dashboard.

  3. Call history timeline: list all rows from `calls`, most recent first.
     Each entry shows: date/time, duration, a one-line summary (use
     extracted.anything_unusual if present, else "Routine check-in"), the
     tier badge, and an expandable section showing the full extracted JSON
     fields in readable form (mood, sleep, medications taken/missed, pain) —
     not raw JSON, format it as labeled rows.

  4. A collapsed "Full transcript" toggle per call entry if I add a
     raw_transcript field later — leave a placeholder for now, don't worry
     about it if the field isn't in your data yet.

  Keep the design warm and simple — this is for a non-technical family member
  checking on a parent, not a technical ops dashboard. Clean, calm colors, not
  alarming even for the red state. No auth needed for now, single hardcoded
  patient view (no multi-patient switching). No dark mode needed. Use
  Supabase's realtime subscription on the `calls` and `alerts` tables so new
  rows appear without a manual refresh.
  ```
  </details>

  NOT YET VERIFIED from this session: whether the Lovable dashboard was
  actually wired to the real Supabase project (URL + correct key — anon
  key, not service_role, per the earlier discussion in this build about
  which key type is safe for client-side use), and whether it visually
  renders the real seeded data / the real call that already ran. Check this
  first thing.

## Confirmed real call result (for reference / regression checking)

One real Hindi test call was placed against the daily_checkin assistant and
produced a fully correct pipeline result:
- Patient reported: missed Amlodipine (critical med), worse-than-baseline
  knee pain, low mood, poor sleep, no meals eaten, and notably did NOT give
  her usual reflexive "theek hoon" (I'm fine) — extraction correctly caught
  this deviation from her `communication_notes` baseline.
- Escalation correctly computed **Tier 2** (critical med missed = floor of
  2), with clear human-readable reasoning.
- `calls` and `alerts` rows written correctly to Supabase.
- `communication_notes` correctly evolved (rolling summary, not appended
  log) to reflect this call's observations.
- SMS notify failed on THIS call because the family member's phone number
  was still the seed placeholder (`+919800000002`, a Twilio-trial
  unverified number) — this has since been fixed, number is now
  `+919928634454` (confirmed in DB), but a full retest with SMS actually
  arriving has NOT been done yet as of this handoff (the Anthropic budget
  blocker hit before that retest could happen).

## Known issues / not yet done

1. **Anthropic key dead** (see "Active blocker" above) — fix before
   anything else.
2. **Gemini free-tier key showed 0 quota** earlier in the build
   (`gemini-2.0-flash` and `gemini-2.5-flash` both returned
   `429 quota exceeded, limit: 0` even though `gemini-2.5-flash` appears
   in the account's available-models list). This looked like a Google
   Cloud project / billing-linkage issue, not a code issue — the LangChain
   Gemini wrapper itself was confirmed working correctly (request reached
   Google, got a real quota-based rejection, not a wiring error). If
   switching to Gemini as the fix for blocker #1, get a **fresh key from
   aistudio.google.com/apikey** (not a manually-created Cloud Console key)
   and retest with a simple structured-output call before trusting it in
   the full pipeline — see the git history / prior session transcript for
   the exact test snippet used (`npx tsx --env-file=../../.env -e "..."`
   calling `callStructured` from `llm.ts` with a trivial Zod schema).
3. **Onboarding/consent Vapi assistant** not created (see above).
4. **Tier 3 / emergency path never tested** — only Tier 2 has been
   exercised on a real call. Need a test call where the patient says
   something matching the keyword safety-net (`keyword_safety_net.ts` has
   the word list — e.g. "seene mein dard" / chest pain in Hindi) and
   confirm (a) Tier 3 fires, (b) it cannot be downgraded by the LLM call
   (should be structurally impossible per the `Math.max` invariant in
   `escalation.ts`, but worth seeing in a real log once).
5. **Multi-call streak logic untested** — missed-medication-2-days-running
   and missed-call-2-consecutive-times logic in `escalation.ts`
   (`isMedicationMissed2ConsecutiveDays`, `isSecondConsecutiveIncompleteCall`)
   have only ever seen a single call's worth of real history in the DB.
   Need at least 2 consecutive real (or manually-inserted) `calls` rows to
   verify these actually trigger correctly.
6. **SMS end-to-end retest** — number is fixed in DB, but no call has been
   placed since the fix + the Anthropic budget block, so SMS delivery
   itself is unconfirmed (Twilio credentials were confirmed valid earlier,
   just blocked by the unverified-number restriction, which should now be
   resolved).
7. **Dashboard-to-Supabase wiring** — unverified this session, check first.
8. **Demo recording** — per earlier design decision, the submitted demo
   video should use a scripted actor (family member reading a natural
   Hindi script), NOT a raw improvised test call, kept separate from a
   private real-grandmother validation call. Neither has been recorded
   yet.
9. **YC application text** — not written. RFS #7 ("AI for the Aging
   Population") framing and the "profile-relative escalation, not generic
   wellness bot" differentiator (see DESIGN_DECISIONS.md) are the core
   pitch angles already agreed on in this build's planning phase.

## Environment / running state as of handoff

- Webhook server was running locally on port 3000 (`tsx watch`, PID visible
  via `pgrep -f "tsx watch"` — may or may not still be alive depending on
  when this is read).
- ngrok tunnel was live at `https://unvarying-shone-oblivion.ngrok-free.dev`
  (free ngrok URLs change on tunnel restart — if it's down, restart with
  `ngrok http 3000` and update the Vapi assistant's `serverUrl` +
  `WEBHOOK_PUBLIC_URL` in `.env` to the new URL).
- `.env` has real secrets filled in (Vapi, Supabase, Twilio, Anthropic
  [dead, see blocker], Gemini [quota issue, see known issues]) — this file
  is gitignored, do not commit it. `.env.example` is the safe-to-commit
  template, keep it in sync with any new env vars you add (there's a
  `DEFAULT_PATIENT_ID` var added mid-build that's in both files already).

## Suggested next steps, in order

1. Fix the Anthropic/Gemini key issue (blocker).
2. Verify dashboard is actually wired to real Supabase data.
3. Place one full test call, confirm SMS arrives this time.
4. Test Tier 3 (emergency keyword) path.
5. Test streak logic with 2 consecutive calls.
6. Build the onboarding/consent assistant in Vapi (optional but nice for
   the pitch narrative).
7. Record scripted demo video + do private real-grandmother validation
   call.
8. Write YC application text.
