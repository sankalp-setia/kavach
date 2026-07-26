# Architecture

## System diagram

```
                          ┌─────────────────────────┐
                          │   Scheduler / trigger    │
                          │ (cron or manual script)  │
                          └────────────┬─────────────┘
                                       │ start outbound call
                                       v
                          ┌─────────────────────────┐
                          │          Vapi            │
                          │  (Deepgram STT + Vapi-   │
                          │   managed LLM + Eleven-  │
                          │   Labs TTS, live call)   │
                          └────────────┬─────────────┘
                                       │ end-of-call webhook (raw transcript,
                                       │ call metadata)
                                       v
                     ┌───────────────────────────────────┐
                     │        vapi/webhook_server          │
                     │           (TypeScript)              │
                     │                                     │
                     │  1. extraction.ts                   │
                     │     Claude API call #1:             │
                     │     raw_transcript + patient_profile │
                     │       -> structured JSON             │
                     │                                     │
                     │  2. escalation.ts                   │
                     │     deterministic rules (streaks,    │
                     │     keyword safety-net)              │
                     │       + Claude API call #2           │
                     │       (reasoning / tier suggestion)  │
                     │       -> final tier + reasoning       │
                     │                                     │
                     │  3. Supabase write                  │
                     │     - insert into calls              │
                     │     - insert into escalations        │
                     │     - update patient_profile         │
                     │       .communication_notes           │
                     │                                     │
                     │  4. notify.ts                       │
                     │     if tier >= 1: Twilio SMS to      │
                     │     family_member with reasoning     │
                     └────────────────┬────────────────────┘
                                      │ Supabase Realtime
                                      v
                          ┌─────────────────────────┐
                          │  dashboard (Lovable)      │
                          │  subscribes to calls /    │
                          │  escalations tables,       │
                          │  updates live, no refresh │
                          └─────────────────────────┘
```

## Data flow, step by step

1. A call is triggered (scheduled daily check-in, or an onboarding/consent
   call) via the Vapi API, using a system prompt template filled in with that
   patient's profile fields (name, language, check-in time, medications
   list, etc — see `PROMPT_CONTRACTS.md`).
2. Vapi runs the entire live conversation itself: speech-to-text (Deepgram),
   turn-by-turn LLM responses (Vapi-managed), text-to-speech (ElevenLabs).
   Our code is not in the loop during the call.
3. When the call ends, Vapi POSTs an end-of-call webhook to
   `WEBHOOK_PUBLIC_URL`, including the raw transcript and call metadata
   (duration, ended reason, etc).
4. `webhook_server` receives this and hands the transcript + the patient's
   profile to `extraction.ts`, which makes a Claude API call to turn free-form
   conversation into the structured JSON described in `PROMPT_CONTRACTS.md`
   (medications confirmed, pain, mood, sleep, meals, anything unusual, and an
   updated rolling communication-notes summary).
5. The structured object, the patient profile, and recent call history (for
   streak checks) go into `escalation.ts`. This runs the deterministic rules
   first (keyword safety-net, missed-medication streaks, missed-call
   streaks), then makes a second Claude API call for the tier
   *recommendation and reasoning text*, then reconciles the two: the
   deterministic floor always wins if it's higher than the LLM's suggestion.
6. Results are written to Supabase: a new row in `calls`, a new row in
   `escalations` if tier >= 1, and — critically — an update to
   `patient_profile.communication_notes` with the merged rolling summary.
7. If tier >= 1, `notify.ts` sends an SMS via Twilio to the registered family
   member with a short human-readable reason and suggested action.
8. The dashboard, built in Lovable, holds a Supabase Realtime subscription on
   `calls` and `escalations`. The new rows appear live with no polling and no
   manual refresh.

## Two-tier memory model

Kavach maintains memory about a patient at two different timescales, stored
in two different places:

- **Episodic memory — the `calls` table.** One row per call: raw transcript
  reference, extracted structured data, timestamp, completion status. This is
  the immutable historical record used for streak checks (e.g. "was
  medication X missed yesterday too?", "was the previous call also not
  completed?").

- **Long-term / evolving memory — `patient_profile.communication_notes`.** A
  single rolling free-text summary per patient, rewritten (not appended)
  after every call by the extraction step. It captures things like typical
  vocabulary, pace of speech, recurring topics, baseline complaints, and
  communication quirks (e.g. "tends to say 'thoda dard hai' for his usual
  knee ache; gets talkative about grandchildren; short one-word answers when
  tired").

**Why two tiers, and why this specific split:** the entire value proposition
of Kavach is comparing a patient against *their own* baseline, not a generic
population norm. A generic model would flag "reports knee pain" as
noteworthy every single day for a patient with chronic arthritis — that's
exactly the false-positive-fatigue failure mode that makes family members
stop trusting (and eventually ignore) the notifications. By keeping a
per-patient rolling summary that both the check-in call prompt and the
extraction/escalation prompts are given as context, the system can
distinguish "this is what normal looks like for this specific person" from
"this is new." Episodic memory (the `calls` table) supplies the precise,
queryable facts needed for deterministic streak logic; the evolving summary
supplies the fuzzy, LLM-legible context needed for nuanced judgment calls
(mood, phrasing, vocabulary-based confusion detection). Neither one alone is
enough — raw call history has no compressed "personality," and a summary
alone can't answer "was this missed 2 days in a row" reliably.

## Two separate LLM touchpoints

It is important to keep these conceptually and operationally distinct:

1. **Vapi-managed LLM (live, in-call).** Configured entirely through system
   prompt templates handed to Vapi (see `PROMPT_CONTRACTS.md` for the
   onboarding and daily check-in prompts). This LLM's only job is to hold a
   natural, warm, low-latency spoken conversation, ask about each named
   medication, probe on ambiguous answers, and adapt tone using
   `communication_notes`. It never writes to Supabase and never makes an
   escalation decision. It has no knowledge of "tiers" at all.

2. **Our own Claude API calls (post-call, server-side, in
   `webhook_server`).** Two distinct calls, run after the human has already
   hung up: `extraction.ts` (transcript -> structured JSON) and
   `escalation.ts` (structured data + rules -> tier + reasoning). These run
   with no time pressure, can use larger/more deliberate prompting, and are
   the only place actual escalation decisions are made.

This separation exists because live conversational quality (latency, warmth,
natural interruption handling) and careful structured judgment (auditability,
determinism, willingness to re-read context multiple times) are different
problems with different tolerances for latency and different tolerances for
error, and conflating them into one LLM call would compromise both.
