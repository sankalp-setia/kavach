# Kavach

**Kavach** ("shield" in Hindi/Sanskrit) is an AI voice-based senior-care check-in and
escalation agent. It calls an elderly patient on a schedule, has a natural spoken
conversation about medications, pain, mood, sleep, and meals, and — without any
human in the loop — decides whether the family needs to be notified now, notified
urgently, or alerted to a possible emergency.

This is a 3-day build, submitted as a YC application demo project.

## Why this exists

Elderly parents living alone (or with infrequent in-person check-ins) are a silent
failure mode: nothing looks wrong until it very much is. Adult children default to
a daily phone call, which is unreliable (missed calls, no structured signal, no
memory of yesterday's baseline) or they hire expensive human check-in services that
don't scale globally. Kavach is a voice agent that:

- Calls the patient at a consistent time, in their own language.
- Asks about each of their actual medications by name, not generically.
- Compares today's answers against *that patient's own baseline* (a knee that
  aches every day is not news; a new chest pain is).
- Escalates deterministically when it matters, and stays quiet when it doesn't.
- Notifies family via SMS with a human-readable reason, and surfaces everything
  on a live dashboard.

### RFS #7 — "AI for the Aging Population"

Kavach is a direct answer to YC's RFS #7. The aging-in-place problem is not a lack
of monitoring hardware (wearables, fall sensors already exist) — it's the absence
of a *conversational* layer that can notice what a sensor can't: confusion in
speech, a skipped medication mentioned offhandedly, a mood shift, a story that
doesn't add up compared to yesterday. Voice is the only interface most seniors
will actually use unprompted. Kavach's bet is that a phone call, done consistently
and compared against a rolling personal baseline, is a better early-warning system
than a dashboard nobody looks at.

## Architecture summary

```
Vapi scheduled/triggered call
   -> patient conversation (Vapi-managed LLM, live, low-latency)
   -> webhook_server receives end-of-call payload
       -> extraction.ts (Claude API call #1: transcript -> structured JSON)
       -> escalation.ts (Claude API call #2 + deterministic rules -> tier)
       -> Supabase write (calls row + patient_profile.communication_notes update)
       -> notify.ts (Twilio SMS to family if tier >= 1)
   -> dashboard (Lovable-generated, Supabase Realtime subscription)
```

See `ARCHITECTURE.md` for the full data-flow diagram and the two-tier memory
model. See `DESIGN_DECISIONS.md` for why things are built this way instead of
the alternatives we considered. See `PROMPT_CONTRACTS.md` for every system
prompt and JSON schema used by the two Claude touchpoints.

## Repo layout

```
kavach/
  README.md
  CLAUDE.md
  ARCHITECTURE.md
  DESIGN_DECISIONS.md
  PROMPT_CONTRACTS.md
  .env.example
  supabase/            # schema.sql, seed.sql, migrations
  vapi/
    webhook_server/    # TypeScript webhook receiver + extraction/escalation/notify
  dashboard/           # Lovable-generated. Do not hand-edit. See CLAUDE.md.
  scripts/             # one-off setup/seed/test-call scripts
```

## Setup

### 1. Environment variables

Copy `.env.example` to `.env` and fill in:

- `VAPI_API_KEY` — private Vapi API key (server-side only, never in client code)
- `VAPI_PHONE_NUMBER_ID` — the Vapi phone number used to place outbound calls
- `DEEPGRAM_API_KEY` — STT provider used by the Vapi assistant
- `ELEVENLABS_API_KEY` — TTS provider used by the Vapi assistant
- `ANTHROPIC_API_KEY` — used by `extraction.ts` and `escalation.ts`
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` — server-side Supabase access
- `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` — family SMS
- `WEBHOOK_PUBLIC_URL` — the public URL Vapi will POST end-of-call events to

### 2. Seed Supabase

1. Create a Supabase project.
2. Run `supabase/schema.sql` against it (patients, patient_profile, calls,
   escalations tables — see `ARCHITECTURE.md` for the two-tier memory model
   these map to).
3. Run `supabase/seed.sql` to insert at least one demo patient with a
   medications list, known conditions, and a pain baseline.
4. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env` from the
   project's API settings.

### 3. Run webhook_server locally with ngrok

```bash
cd vapi/webhook_server
npm install
npm run dev            # starts local server, default port 3000

# in a second terminal
ngrok http 3000
```

Take the `https://*.ngrok-free.app` URL ngrok prints, set it as
`WEBHOOK_PUBLIC_URL` in `.env`, and configure that same URL (plus `/webhook`
path, whatever the server exposes) as the Server URL on the Vapi assistant so
end-of-call payloads reach your local machine.

### 4. Place a test call

Use `scripts/` to trigger an outbound call via the Vapi API to your own phone
number, using the seeded demo patient's profile to fill the prompt template
placeholders (see `PROMPT_CONTRACTS.md`).

## Demo script

Record in this order (~3-4 minutes total):

1. **Cold open (10s)** — one sentence on the problem: elderly parent living
   alone, family finds out too late.
2. **Show the call happening (30-45s)** — either play a real/scripted call
   recording or show the phone ringing + a few seconds of conversation audio.
   Use the scripted-actor recording here, not the private validation call
   (see `DESIGN_DECISIONS.md` for why these are kept separate).
3. **Show the transcript -> extraction JSON** — cut to the terminal or a log
   view showing the raw transcript going into `extraction.ts` and the
   structured JSON coming out (medications_confirmed, pain_reported, mood,
   etc).
4. **Show the escalation decision** — show `escalation.ts` output: tier,
   reasoning, suggested_action. Pick a run that lands on Tier 2 or 3 so the
   demo has stakes.
5. **Show the family SMS** — a real phone receiving the Twilio notification
   with the human-readable reason.
6. **Show the dashboard updating in real time** — Supabase Realtime pushing
   the new call/escalation row into the Lovable dashboard live, no refresh.
7. **Close (10-15s)** — restate why this matters (baseline-relative, any
   language, deterministic safety net) and what you'd build next (more
   patients, more languages, wearable/sensor fusion).
