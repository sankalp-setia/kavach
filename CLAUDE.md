# CLAUDE.md — instructions for AI agents / developers working in this repo

This file governs anyone (human or AI) making changes inside `kavach/`. Read
this before touching code. It overrides generic defaults.

## Stack

- **Vapi** — hosts the live phone call. Vapi's own managed LLM handles the
  real-time conversation (STT via Deepgram, LLM turn-taking, TTS via
  ElevenLabs). We do not run our own real-time conversational LLM loop.
- **Claude (Anthropic API)** — used only for *post-call* processing: structured
  extraction from the transcript, and escalation-tier reasoning. Never used
  for the live call itself.
- **Supabase** — Postgres + Realtime. Source of truth for patients, profiles,
  call history, and escalations. Also the mechanism that pushes live updates
  to the dashboard (via Realtime subscriptions, not polling).
- **Lovable** — used only to generate `dashboard/`. It is not part of this
  repo's build pipeline.
- **TypeScript** — `vapi/webhook_server/` is TypeScript, run with Node.
- **Plain SQL** — `supabase/` schema and seed files are plain `.sql`. No ORM,
  no query builder, no migration framework abstraction on top of it.

## Conventions

- `vapi/webhook_server/` is TypeScript. No mixing in JS files.
- Database schema and seed data are hand-written SQL in `supabase/`. Do not
  introduce Prisma, Drizzle, Kysely, or any ORM — the schema is small and
  stable enough that plain SQL + the Supabase JS client's raw query interface
  is the right amount of tooling for a 3-day build.
- Keep `extraction.ts`, `escalation.ts`, and `notify.ts` as separate modules
  with a single clear responsibility each (see `ARCHITECTURE.md` for the data
  flow). Don't collapse them into one file, and don't let `escalation.ts`
  reach back into raw transcripts — it only ever sees the already-extracted
  structured object plus profile/history.

## Hard rules

1. **Don't touch `dashboard/`.** It is Lovable-generated and lives outside
   this repo's normal build/lint/test process. If the dashboard needs to
   change, make the change in Lovable and re-export, or hand-edit only as a
   last resort with a comment explaining why — but default to leaving it
   alone. Do not add it to any TypeScript build config, linter, or CI step
   that assumes it follows this repo's conventions.

2. **Escalation tier logic must stay deterministic where specified.** The
   keyword safety-net for Tier 3 and the streak-counting logic for missed
   medications/missed calls are plain, auditable, testable code — not LLM
   judgment calls. The Claude escalation call may only ever raise a tier
   above what deterministic rules already set; it must never lower it below
   a deterministically-triggered tier. See `DESIGN_DECISIONS.md` for the full
   reasoning and `PROMPT_CONTRACTS.md` for the exact prompt language that
   enforces this. If you change escalation logic, keep this invariant and
   update both docs.

3. **Language is configurable per patient. Never hardcode Hindi (or any
   language) strings in code.** All spoken content lives in prompt templates
   keyed by `{{language_name}}` and patient-level config, not in
   conditionals like `if (language === 'hindi') { ... }` inside application
   code. The keyword safety-net word list is the one exception that needs
   per-language entries (see `PROMPT_CONTRACTS.md`) — those are data, added
   as new languages are onboarded, not new code paths.

4. Any change to escalation tier thresholds, the keyword list, or a prompt
   template must be reflected in `PROMPT_CONTRACTS.md` (and
   `DESIGN_DECISIONS.md` if the reasoning changes) in the same change. These
   docs are the spec; the code is the implementation of the spec, not the
   other way around.

5. Keep the two LLM touchpoints conceptually separate in code and in naming:
   the Vapi-managed in-call LLM (configured via prompt templates handed to
   Vapi) versus our own Claude API calls in `extraction.ts` /
   `escalation.ts`. Don't introduce a third ad hoc LLM call without adding it
   to `ARCHITECTURE.md` and `PROMPT_CONTRACTS.md`.
