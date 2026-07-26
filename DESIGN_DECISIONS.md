# Design decisions

A log of the significant choices made building Kavach, and why, so future
changes don't accidentally re-litigate settled tradeoffs without knowing the
original reasoning.

## 1. Why LangGraph (or any multi-agent graph framework) was rejected

Kavach's post-call logic is a simple two-step decision pipeline: extract
structured data, then decide an escalation tier from it. That's a two-node
directed pipeline, not a multi-agent graph with branching, retries, tool-use
loops, or agents negotiating with each other. LangGraph (or similar) is built
to manage state across many interacting agents/nodes with complex control
flow — bringing it in here would mean paying real setup and mental-overhead
cost (state schema, graph wiring, framework-specific debugging) for a problem
that is two sequential function calls. For a 3-day build, every hour spent
learning/configuring a framework is an hour not spent on the actual product
(prompt quality, escalation correctness, demo polish). Two plain TypeScript
functions calling the Claude API in sequence are easier to read, easier to
test, and easier to make deterministic where determinism matters (see #2).
If Kavach grows to have genuinely branching multi-agent behavior (e.g. an
agent that decides whether to also contact a doctor, or negotiates a
follow-up call time), revisit this.

## 2. Why a rules + LLM hybrid for escalation (not pure LLM)

Escalation tiers, the keyword safety-net, and streak-counting (consecutive
missed medications, consecutive missed calls) are implemented as plain
deterministic code, not left to LLM judgment. The LLM is used only for
structured extraction, mood classification, and generating human-readable
reasoning text.

This split exists because a false negative on a Tier 3 (emergency) signal is
unacceptable: if a patient says "seene mein dard" (chest pain) and the system
fails to escalate because an LLM call had an off day, that is a categorically
different kind of failure than a UI bug. Deterministic rules are:

- **Auditable** — you can point at the exact line of code and word list that
  fired, which matters for trust with family members and for debugging.
- **Testable** — you can write unit tests with fixed transcripts and assert
  the tier, with no flakiness from model sampling.
- **Fast and free** — no API call needed to check a transcript against a
  keyword list or a streak counter against call history.

The LLM escalation call still adds real value on top of the rules: it can
notice a *new or worsening* pain report that isn't a literal keyword match,
weigh mood/sleep/meals holistically, and write the reasoning text a family
member actually reads. But it operates strictly as an "upgrade-only" layer:
the deterministic floor (keyword hit = Tier 3, missed-call streak = Tier 3,
etc.) is computed first, and the LLM's suggested tier is combined with
`max(deterministic_tier, llm_suggested_tier)` — never allowed to pull the
tier down below what the deterministic rules already established. See
`PROMPT_CONTRACTS.md` for the exact prompt language enforcing this, and
`CLAUDE.md` rule #2 for the standing invariant.

## 3. Why language is configurable, not hardcoded to Hindi

Kavach was originally scoped around Hindi-speaking parents specifically
(the most natural starting point given the target users). But hardcoding
Hindi into the prompts and code would (a) make the pitch narrower than it
needs to be, and (b) actually be *more* work long-term, since every string
would need to be found and re-templated the first time a second language is
needed anyway. Instead, every spoken-content prompt is templated with
`{{language_name}}` and the assistant is instructed to speak only in that
language; the keyword safety-net list is stored as per-language word-list
data, not per-language code branches. The demo can still be shown entirely
in Hindi (the actual target user base), but the pitch becomes "this works in
any language a family needs" rather than "this is a Hindi app" — a
meaningfully stronger and more global claim for a YC application, and zero
additional build cost given the templating was going to be needed regardless.

## 4. Why appointment booking was scoped out

Booking doctor's appointments was considered as a feature but deliberately
cut from the 3-day build. Reasons:

- It dilutes the demo's focus: the differentiator of Kavach is the
  check-in/escalation loop, not calendar integration.
- It's a solved problem elsewhere (numerous scheduling APIs/products already
  do this well) — building it wouldn't demonstrate anything technically
  interesting or defensible.
- It adds a second, unrelated integration surface (calendar/clinic APIs) in
  a 3-day window better spent hardening the core voice + extraction +
  escalation pipeline, which is the actual technical bet being made.

If pursued later, it would plug in as a Tier 1/2 "suggested_action" follow-up
triggered from an escalation, not as a core call flow.

## 5. Why the medication/pain schema is profile-relative, not generic

`pain_reported` includes `is_known_baseline: bool` and `new_or_worsening:
bool`, and escalation logic explicitly treats "matches known baseline" as
Tier 1 (log/notify non-urgent) while "new or worsening, not in baseline" is
Tier 2+. This is deliberate: a generic pain-severity schema (e.g. "flag
anything >= 3/5") would cause chronic-condition patients — the majority of
the target demographic — to trigger near-constant non-urgent-but-annoying
notifications for pain that is their unchanging normal (e.g. "chronic mild
knee pain"). That trains families to ignore notifications, which defeats the
entire product. By comparing against each patient's documented baseline
(stored in `patient_profile`, referenced by both the check-in prompt and the
extraction prompt), the system can stay quiet about known, stable conditions
while still escalating hard on something new — e.g. new chest pain in a
patient with no cardiac history is a Tier 2/3 event precisely because it is
*not* in that patient's baseline, whereas the same reported symptom in a
patient with a known, monitored heart condition might already be expected
and documented differently. Baseline-relative design is what makes the
false-positive rate survivable for daily use.

## 6. Why a scripted-actor demo video, separate from the private real-grandmother validation call

Two distinct recordings exist and are never conflated:

- A **scripted-actor demo video** — used in the public YC application demo.
  Uses an actor reading a realistic but fictional check-in scenario, staged
  to clearly show the Tier 2/3 escalation path within a short clip. This is
  what gets shown in the recorded demo (see `README.md` demo script).
- A **private real-grandmother validation call** — a real check-in call
  placed to an actual family member, used only internally to validate that
  the system works on a real elderly speaker's voice, pace, and phrasing
  (which differ meaningfully from a scripted read). This recording is never
  published or included in the public demo.

These are kept strictly separate for consent and privacy reasons (a real
family member's health information and voice should not appear in a public
application video) and for demo-quality reasons (a scripted recording can be
staged to clearly hit the interesting escalation path in under a minute,
which a real call may not reliably do). Conflating the two — e.g. using
real-call audio for the public demo, or treating the scripted call as
sufficient technical validation — would be a mistake in both directions and
must not happen.
