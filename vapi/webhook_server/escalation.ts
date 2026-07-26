// LLM call #2 + deterministic rules -> final escalation tier.
//
// Per DESIGN_DECISIONS.md #2 and CLAUDE.md rule #2, escalation tiers are a
// rules + LLM hybrid, NOT pure LLM judgment:
//   - Deterministic rules (keyword safety-net, missed-medication streaks,
//     missed-call streaks) compute a "floor" tier first. This is plain,
//     auditable, testable code.
//   - The LLM is then asked only to (a) write human-readable reasoning for
//     the family, and (b) optionally suggest a HIGHER tier if it notices
//     something the deterministic rules missed (e.g. new/worsening pain
//     that isn't a literal keyword match).
//   - The LLM's suggested tier can never lower the floor. This is enforced
//     in code (see the `Math.max` call in `escalate`), not just in the
//     prompt — the prompt is a second layer of defense, not the only one.
//
// Provider-agnostic via llm.ts / LLM_PROVIDER env var — see
// DESIGN_DECISIONS.md for why this is built on LangChain instead of a
// hand-rolled abstraction.
//
// See PROMPT_CONTRACTS.md section 4 for the exact prompt language and JSON
// schema this file implements.

import { z } from "zod";
import { callStructured } from "./llm";
import { checkEmergencyKeywords } from "./keyword_safety_net";
import type {
  CallRecord,
  EscalationResult,
  EscalationTier,
  ExtractedCallData,
  PatientProfile,
} from "./types";

// ---------------------------------------------------------------------
// Deterministic floor computation — no LLM, fully testable in isolation.
// ---------------------------------------------------------------------

export interface DeterministicFloorResult {
  tier: EscalationTier;
  reasons: string[];
}

/**
 * Was the most recent call (before this one) also incomplete, with no
 * acknowledged alert raised for it since?
 *
 * `recentCalls` is expected most-recent-first (per ARCHITECTURE.md /
 * PROMPT_CONTRACTS.md "most recent first" convention for recent call
 * history). This looks only at the single prior call, since "2nd
 * consecutive" means this call + the one immediately before it.
 */
function isSecondConsecutiveIncompleteCall(
  currentCallCompleted: boolean,
  recentCalls: CallRecord[]
): boolean {
  if (currentCallCompleted) return false;
  const previousCall = recentCalls[0];
  if (!previousCall) return false;
  return previousCall.call_completed === false;
}

/**
 * Was a given medication missed (taken === false) on this call AND on the
 * immediately preceding call (2+ consecutive days)?
 */
function isMedicationMissed2ConsecutiveDays(
  medicationName: string,
  extracted: ExtractedCallData,
  recentCalls: CallRecord[]
): boolean {
  const missedToday = extracted.medications_confirmed.some(
    (m) => m.name === medicationName && m.taken === false
  );
  if (!missedToday) return false;

  const previousCall = recentCalls[0];
  if (!previousCall?.extracted) return false;

  return previousCall.extracted.medications_confirmed.some(
    (m) => m.name === medicationName && m.taken === false
  );
}

/**
 * Computes the deterministic escalation-tier floor from hard rules only:
 * keyword safety-net, missed-medication streaks, and missed-call streaks.
 * No LLM call — pure, synchronous, and unit-testable with fixed inputs.
 *
 * Exported separately from `escalate` (the LLM-calling wrapper) precisely
 * so it can be tested without hitting the API — see CLAUDE.md rule #2.
 */
export function computeDeterministicFloor(
  extracted: ExtractedCallData,
  patientProfile: PatientProfile,
  recentCalls: CallRecord[],
  rawTranscript: string
): DeterministicFloorResult {
  const reasons: string[] = [];

  // --- Tier 3 checks -----------------------------------------------------

  const primaryLanguage = patientProfile.languages?.[0] ?? "english";
  const keywordHit = checkEmergencyKeywords(rawTranscript, primaryLanguage);
  if (keywordHit) {
    reasons.push(
      "Deterministic keyword safety-net matched an emergency phrase in the raw transcript."
    );
  }

  const secondConsecutiveMiss = isSecondConsecutiveIncompleteCall(
    extracted.call_completed,
    recentCalls
  );
  if (secondConsecutiveMiss) {
    reasons.push(
      "This is the 2nd consecutive call with call_completed: false, with no acknowledged alert since."
    );
  }

  if (keywordHit || secondConsecutiveMiss) {
    return { tier: 3, reasons };
  }

  // --- Tier 2 checks -------------------------------------------------------

  const criticalMedByName = new Map<string, boolean>();
  for (const med of patientProfile.medications ?? []) {
    criticalMedByName.set(med.name, med.critical);
  }

  const missedCriticalMed = extracted.medications_confirmed.find(
    (m) => m.taken === false && criticalMedByName.get(m.name) === true
  );
  if (missedCriticalMed) {
    reasons.push(
      `Critical medication "${missedCriticalMed.name}" marked as not taken.`
    );
  }

  const medicationMissed2Days = extracted.medications_confirmed.find((m) =>
    isMedicationMissed2ConsecutiveDays(m.name, extracted, recentCalls)
  );
  if (medicationMissed2Days) {
    reasons.push(
      `Medication "${medicationMissed2Days.name}" missed 2+ consecutive days.`
    );
  }

  const painSevere =
    extracted.pain_reported !== null && extracted.pain_reported.severity >= 4;
  if (painSevere) {
    reasons.push(
      `Reported pain severity ${extracted.pain_reported!.severity}/5 (>= 4).`
    );
  }

  const painNewOrWorsening =
    extracted.pain_reported !== null &&
    extracted.pain_reported.new_or_worsening === true;
  if (painNewOrWorsening) {
    reasons.push("Reported pain is new or worsening relative to baseline.");
  }

  const moodDistressed = extracted.mood === "distressed";
  if (moodDistressed) {
    reasons.push('Mood classified as "distressed".');
  }

  // Single (first) missed/incomplete call, non-critical case. The 2nd
  // consecutive case is already folded into the Tier 3 branch above, so by
  // construction we only reach here for a first miss.
  const callNotCompleted = extracted.call_completed === false;
  if (callNotCompleted) {
    reasons.push("Call was not completed (single miss).");
  }

  if (
    missedCriticalMed ||
    medicationMissed2Days ||
    painSevere ||
    painNewOrWorsening ||
    moodDistressed ||
    callNotCompleted
  ) {
    return { tier: 2, reasons };
  }

  // --- Tier 1 checks -------------------------------------------------------

  const painMatchesBaselineNotWorsening =
    extracted.pain_reported !== null &&
    extracted.pain_reported.is_known_baseline === true &&
    extracted.pain_reported.new_or_worsening === false;
  if (painMatchesBaselineNotWorsening) {
    reasons.push("Reported pain matches known baseline and is not worsening.");
  }

  const moodLowOrConfused =
    extracted.mood === "low" || extracted.mood === "confused";
  if (moodLowOrConfused) {
    reasons.push(`Mood classified as "${extracted.mood}".`);
  }

  const nonCriticalMedMissed = extracted.medications_confirmed.find(
    (m) => m.taken === false && criticalMedByName.get(m.name) !== true
  );
  if (nonCriticalMedMissed) {
    reasons.push(
      `Non-critical medication "${nonCriticalMedMissed.name}" marked as not taken (single miss).`
    );
  }

  const mobilityIssue = extracted.mobility_issue_mentioned === true;
  if (mobilityIssue) {
    reasons.push("Mobility issue mentioned.");
  }

  if (
    painMatchesBaselineNotWorsening ||
    moodLowOrConfused ||
    nonCriticalMedMissed ||
    mobilityIssue
  ) {
    return { tier: 1, reasons };
  }

  // --- Tier 0 ----------------------------------------------------------

  return { tier: 0, reasons: ["No deterministic rule triggered."] };
}

// ---------------------------------------------------------------------
// LLM-calling wrapper — computes floor, calls Claude for reasoning +
// optional tier suggestion, and reconciles the two.
// ---------------------------------------------------------------------

const EscalationSchema = z.object({
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  reasoning: z.string(),
  suggested_action: z.string(),
});

function buildEscalationPrompt(
  floor: DeterministicFloorResult,
  extracted: ExtractedCallData,
  patientProfile: PatientProfile,
  recentCalls: CallRecord[]
): string {
  const extractedJson = JSON.stringify(extracted, null, 2);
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
  const recentCallHistoryJson = JSON.stringify(
    recentCalls.map((c) => ({
      started_at: c.started_at,
      call_completed: c.call_completed,
      tier: c.tier,
      extracted: c.extracted,
    })),
    null,
    2
  );

  return `You are assisting with escalation-tier reasoning for an elderly care
check-in system. A deterministic rules layer has already run and computed a
minimum ("floor") escalation tier for this call, based on hard rules
(keyword safety-net matches, missed-medication streaks, missed-call
streaks). That floor tier is provided below and is NOT yours to change.

IMPORTANT — read carefully: your job is only to consider whether the
situation warrants escalating ABOVE the floor tier already set by the
deterministic rules, and to write clear, human-readable reasoning for the
family. You may suggest a tier equal to or higher than the floor tier. You
must NEVER suggest a tier lower than the floor tier. The floor tier reflects
hard safety rules (including a keyword safety-net for emergencies) that are
intentionally independent of your judgment and must never be reduced by you,
regardless of how the rest of the call reads. If you believe the floor tier
seems too high given the context, say so in your reasoning text, but your
"tier" field output must still be >= the floor tier.

Deterministic floor tier: ${floor.tier}
Deterministic floor reason(s): ${floor.reasons.join("; ")}

Extracted call data:
${extractedJson}

Patient profile:
${patientProfileJson}

Recent call history (most recent first, for streak/context judgment):
${recentCallHistoryJson}

Escalation tiers you may choose from (choose the single most appropriate
tier, subject to the floor constraint above):

- Tier 0: nothing flagged, log only.
- Tier 1 (notify, non-urgent): pain reported matching known baseline,
  mood low or confused, a single missed medication, or a mobility issue
  mentioned.
- Tier 2 (notify urgently): pain severity >= 4, or new/worsening pain not
  in the known baseline, or a medication missed 2+ consecutive days (a
  critical medication missed even once bumps to Tier 2), or mood
  distressed, or the call was not completed (especially if this is the 2nd
  consecutive incomplete/missed call).
- Tier 3 (emergency): the deterministic keyword safety-net was hit (this
  will already be reflected in the floor tier — you do not detect this
  yourself), or there have been 2 consecutive missed calls with no family
  acknowledgment.

Output ONLY a single JSON object with these fields:
- tier: integer, 0, 1, 2, or 3. Must be >= ${floor.tier}.
- reasoning: a short, clear, human-readable explanation suitable for showing
  directly to a family member on a dashboard. Plain language, no jargon.
- suggested_action: a short, concrete suggestion for what the family member
  should do next (e.g. "Call your father to check on the missed blood
  pressure medication" or "No action needed, just noting a normal day.").`;
}

/**
 * Runs the full escalation pipeline for a call: computes the deterministic
 * floor tier, asks Claude for reasoning and an optional upgrade suggestion,
 * and reconciles the two.
 *
 * INVARIANT (see PROMPT_CONTRACTS.md section 4 "Reconciliation rule" and
 * CLAUDE.md rule #2): the deterministic floor can never be lowered by the
 * LLM. This is enforced here in code via `Math.max(deterministicFloor,
 * llmSuggestedTier)` — the prompt instruction above is a second layer of
 * defense, not the only defense. Never trust the LLM output alone to
 * respect the floor.
 */
export async function escalate(
  extracted: ExtractedCallData,
  patientProfile: PatientProfile,
  recentCalls: CallRecord[],
  rawTranscript: string
): Promise<EscalationResult> {
  const floor = computeDeterministicFloor(
    extracted,
    patientProfile,
    recentCalls,
    rawTranscript
  );

  const prompt = buildEscalationPrompt(
    floor,
    extracted,
    patientProfile,
    recentCalls
  );

  const llmResult = await callStructured(prompt, EscalationSchema);

  // ---------------------------------------------------------------------
  // THE INVARIANT: deterministic floor can never be lowered by the LLM.
  // finalTier = max(deterministicFloor, llmSuggestedTier), enforced here in
  // code — never trust the LLM response alone to respect the floor.
  // ---------------------------------------------------------------------
  const finalTier = Math.max(floor.tier, llmResult.tier) as EscalationTier;

  return {
    tier: finalTier,
    reasoning: llmResult.reasoning,
    suggested_action: llmResult.suggested_action,
  };
}
