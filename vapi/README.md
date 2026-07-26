# vapi/ — assistant configs

This directory holds the Vapi assistant definitions for Kavach's two call
types. See `../PROMPT_CONTRACTS.md` for the exact prompt specs, `../ARCHITECTURE.md`
for the end-to-end call flow, and `../DESIGN_DECISIONS.md` for why the live
LLM and Claude are kept strictly separate.

## The two assistants

`assistant_config.json` defines both:

- **`onboarding_assistant`** — used exactly once per patient: the first-ever
  call, to explain the service in plain language and get explicit verbal
  consent. Stop using this assistant for a patient the moment
  `patient_profile.consent_given` becomes `true`.
- **`daily_checkin_assistant`** — used for every call after that. Asks about
  each medication by name, pain vs. known baseline, mood, sleep, meals, and
  anything unusual, adapting tone using `communication_notes`.

Both assistants use Vapi's own routed/managed LLM for the live conversation
(placeholder model config, intentionally **not** Anthropic/Claude — Claude is
reserved for post-call `extraction.ts` / `escalation.ts` only, per
`CLAUDE.md` rule #5 and `DESIGN_DECISIONS.md`), Deepgram for STT, and
ElevenLabs for TTS.

## This file is a template, not a payload

Vapi's real API expects concrete values, not Handlebars-style placeholders.
`assistant_config.json` is deliberately written with `{{placeholder}}`
markers so a small interpolation step (owned by whoever wires up the
call-trigger path in `webhook_server` / `scripts/`) can fill them in from
`patient_profile` immediately before POSTing to Vapi's create-assistant or
create-call API. That interpolation script is **not** included here — this
file only defines the contract it must satisfy.

### Placeholder -> `patient_profile` mapping (see `supabase/schema.sql`)

| Placeholder | Source |
|---|---|
| `{{patient_name}}` | `patient_profile.name` |
| `{{family_member_name}}` | `family_members.name` where `is_primary = true`, for that patient |
| `{{language_name}}` | Human-readable form of `patient_profile.languages[0]` (e.g. `"Hindi"`) |
| `{{language}}` | ISO-639-1 code for that same language (e.g. `"hi"`), for `transcriber.language` |
| `{{check_in_time}}` | `patient_profile.check_in_time` |
| `{{medications_list}}` | `patient_profile.medications`, names rendered as a natural list |
| `{{known_conditions}}` | `patient_profile.known_conditions` |
| `{{known_pain_baseline}}` | `patient_profile.known_pain_baseline` |
| `{{communication_notes}}` | `patient_profile.communication_notes` |
| `{{VOICE_ID}}` | ElevenLabs voice ID, chosen manually per patient (see below) |
| `{{WEBHOOK_PUBLIC_URL}}` | `process.env.WEBHOOK_PUBLIC_URL` (`.env`) |

The `systemPrompt` fields are copied **verbatim** from `PROMPT_CONTRACTS.md`
(sections 1 and 2) — do not edit the prompt text in this JSON directly. If a
prompt needs to change, edit `PROMPT_CONTRACTS.md` first (per `CLAUDE.md`
rule #4), then re-copy it here.

## `serverUrl` / webhook wiring

Both assistants point `serverUrl` at `{{WEBHOOK_PUBLIC_URL}}/vapi-webhook` so
Vapi's end-of-call payload (raw transcript + call metadata) reaches
`vapi/webhook_server` — see `ARCHITECTURE.md` step 3. Locally this is your
ngrok URL; in production it's wherever `webhook_server` is deployed.

## Before the first real call: manual provider setup required

Neither Deepgram Hindi STT support nor an ElevenLabs Hindi-capable voice is
guaranteed by default — both must be **manually verified in each provider's
dashboard** before onboarding any patient in a non-English language:

1. **Deepgram** — confirm the STT model you're using supports
   `{{language}}` (e.g. `hi` for Hindi) in the Deepgram dashboard/docs.
   Not every Deepgram model/tier supports every language equally well.
2. **ElevenLabs** — select or clone a voice that speaks the target language
   naturally (a Hindi-capable voice for Hindi patients) in the ElevenLabs
   dashboard, and use that voice's ID as `{{VOICE_ID}}`. Do not assume a
   default/English voice will produce acceptable Hindi speech.

Per `DESIGN_DECISIONS.md` #3, language is configurable per patient and never
hardcoded — but that flexibility only works in practice if STT/TTS support
for each new language is checked before that patient's first call, not
discovered live on the call.

Also remember: per `PROMPT_CONTRACTS.md` section 5, a patient must never be
onboarded in a language whose keyword safety-net phrases haven't been added
to that list yet — verify both the safety-net word list *and* the STT/TTS
provider support together before adding a new language.
