// LLM call #1: raw transcript + patient profile -> structured JSON.
//
// This is one of the two post-call LLM touchpoints described in
// ARCHITECTURE.md and CLAUDE.md rule #5 ("our own LLM calls", as distinct
// from the Vapi-managed in-call LLM). It runs server-side, post-call, with
// no time pressure. See PROMPT_CONTRACTS.md section 3 for the exact system
// prompt language and JSON schema this file implements — if you change
// either, keep them in sync per CLAUDE.md rule #4.
//
// Provider-agnostic via llm.ts / LLM_PROVIDER env var (see DESIGN_DECISIONS.md
// for why this is built on LangChain instead of a hand-rolled abstraction).

import { z } from "zod";
import { callStructured } from "./llm";
import type { ExtractedCallData, PatientProfile } from "./types";

// Some providers/models occasionally return "true"/"false" as strings
// instead of real booleans for boolean-ish fields, even under forced
// structured output (observed in practice with real call transcripts, not
// just theoretical). This coerces those string forms before validating,
// while still allowing the literal "unclear" sentinel value through.
const looseBooleanOrUnclear = z.preprocess((val) => {
  if (val === "true") return true;
  if (val === "false") return false;
  return val;
}, z.union([z.boolean(), z.literal("unclear")]));

const looseBoolean = z.preprocess((val) => {
  if (val === "true") return true;
  if (val === "false") return false;
  return val;
}, z.boolean());

// Zod schema for forced structured output. This mirrors the JSON schema
// documented in PROMPT_CONTRACTS.md section 3 EXACTLY — field names, types,
// and enums must match. Do not drift these apart.
const ExtractionSchema = z.object({
  medications_confirmed: z.array(
    z.object({
      name: z.string(),
      taken: looseBooleanOrUnclear,
    })
  ),
  pain_reported: z
    .object({
      location: z.string(),
      is_known_baseline: looseBoolean,
      severity: z.number().int().min(1).max(5),
      new_or_worsening: looseBoolean,
    })
    .nullable(),
  mood: z.enum(["good", "low", "distressed", "confused"]),
  sleep_quality: z.enum(["good", "poor", "unclear"]),
  mobility_issue_mentioned: looseBoolean,
  ate_meals: looseBooleanOrUnclear,
  anything_unusual: z.string(),
  call_completed: looseBoolean,
  updated_communication_notes: z.string(),
});

/** Builds the extraction prompt per PROMPT_CONTRACTS.md section 3. */
function buildExtractionPrompt(
  rawTranscript: string,
  patientProfile: PatientProfile
): string {
  // Only the fields the prompt actually calls out are needed as context —
  // medications, known_conditions, known_pain_baseline, communication_notes
  // — but we pass the whole profile object so the model has full context
  // for judging "known baseline" vs "new" per PROMPT_CONTRACTS.md.
  const patientProfileJson = JSON.stringify(
    {
      name: patientProfile.name,
      medications: patientProfile.medications,
      known_conditions: patientProfile.known_conditions,
      known_pain_baseline: patientProfile.known_pain_baseline,
      communication_notes: patientProfile.communication_notes,
    },
    null,
    2
  );

  return `You are processing the transcript of a phone check-in call with an elderly
patient, placed on behalf of their family. Your job is to extract structured
information from the transcript — you are not making any care decisions,
only recording what was said as accurately as possible.

Patient profile (for context — use this to judge what counts as "known
baseline" vs "new," and to write updated communication notes):
${patientProfileJson}

Raw transcript:
${rawTranscript}

Read the full transcript carefully. Extract the following into a single
JSON object, and output ONLY that JSON object, with no other text:

- medications_confirmed: for each medication in the patient's medications
  list, an object {name, taken}, where taken is true, false, or "unclear" if
  the transcript does not give a clear answer for that medication.
- pain_reported: if any pain was mentioned, an object
  {location, is_known_baseline, severity, new_or_worsening}, where
  is_known_baseline and new_or_worsening are booleans judged against the
  patient's known_pain_baseline in the profile, and severity is an integer
  1-5 inferred from how the patient described it. If no pain was mentioned
  at all, this field must be null.
- mood: one of "good", "low", "distressed", "confused" — your best single
  classification of the patient's overall emotional state this call.
- sleep_quality: one of "good", "poor", "unclear".
- mobility_issue_mentioned: boolean — did the patient mention any difficulty
  moving, walking, standing, or similar.
- ate_meals: true, false, or "unclear".
- anything_unusual: a short string describing anything out of the ordinary
  mentioned, or an empty string if nothing was mentioned.
- call_completed: boolean — did the call reach a natural end with the
  patient actually answering questions, as opposed to being cut short,
  unanswered, or abandoned.
- updated_communication_notes: a rewritten rolling summary that merges the
  patient's existing communication_notes with anything newly observed this
  call (vocabulary used, pace, mood patterns, recurring topics). This should
  be a coherent updated summary, not an appended log — keep it concise
  (a few sentences).

Only use information actually present in the transcript. Do not guess or
fabricate answers for questions that were never actually answered — use
"unclear" or null as specified above.`;
}

/**
 * Calls the configured LLM provider to extract structured data from a raw
 * check-in call transcript, using forced structured output matching the
 * extraction schema documented in PROMPT_CONTRACTS.md section 3.
 */
export async function extractCallData(
  rawTranscript: string,
  patientProfile: PatientProfile
): Promise<ExtractedCallData> {
  const prompt = buildExtractionPrompt(rawTranscript, patientProfile);
  const result = await callStructured(prompt, ExtractionSchema);
  return result as ExtractedCallData;
}
