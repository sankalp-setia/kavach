// Deterministic keyword/regex safety net for Tier 3 (emergency) detection.
//
// This is the false-negative safety net described in DESIGN_DECISIONS.md #2:
// no LLM call, fully synchronous, fully auditable. If a patient says an
// emergency phrase and this function misses it, that is a bug in this file's
// data, not a model having "an off day."
//
// Per PROMPT_CONTRACTS.md section 5 and CLAUDE.md rule #3: the word list is
// DATA, not code branches. Add new languages by adding a new entry to
// KEYWORD_MAP, never by writing a new `if (language === ...)` branch. A
// patient must never be onboarded in a language whose safety-net phrases
// haven't been added here yet.

/**
 * Emergency keyword/phrase list, keyed by language code.
 *
 * Keys are lowercase language codes/names matching `patientProfile.languages`
 * entries (e.g. "english", "hindi"). Each value is a list of phrases; a
 * phrase is matched as a case-insensitive substring against the raw
 * transcript. Add new languages here — and to PROMPT_CONTRACTS.md section 5
 * — before onboarding a patient who speaks that language.
 */
export const KEYWORD_MAP: Record<string, string[]> = {
  english: [
    "chest pain",
    "can't breathe",
    "cannot breathe",
    "can not breathe",
    "i fell",
    "fell down",
    "can't get up",
    "cannot get up",
    "can not get up",
    "bleeding",
  ],
  hindi: [
    "seene mein dard", // chest pain
    "saans nahi aa rahi", // can't breathe
    "gir gaya", // fell (masculine)
    "gir gayi", // fell (feminine)
    "utha nahi ja raha", // can't get up
    "khoon aa raha hai", // bleeding
  ],
};

/** Normalizes a language string to the key format used in KEYWORD_MAP. */
function normalizeLanguageKey(language: string): string {
  return language.trim().toLowerCase();
}

/**
 * Checks the raw transcript for any deterministic emergency keyword/phrase
 * match, for the given language.
 *
 * - Case-insensitive, substring match (fast, no regex compilation cost per
 *   call beyond simple lowercasing).
 * - No LLM call. Must remain synchronous and side-effect free — this is
 *   called on every single call transcript and must never be the slow path.
 * - Always also checks the "english" list in addition to the given
 *   language, since transcripts may contain code-switched emergency phrases
 *   (e.g. a Hindi-speaking patient saying "chest pain" in English) and
 *   Vapi/Deepgram transcription may occasionally romanize or mis-tag
 *   language. This is a safety net — over-matching (false positive => a
 *   human reviews an alert) is the acceptable failure mode, not
 *   under-matching.
 * - If the given language has no entry in KEYWORD_MAP, only the "english"
 *   list is checked. This is intentional: CLAUDE.md rule #3 / the
 *   PROMPT_CONTRACTS.md note says a patient must never be onboarded in a
 *   language whose phrases haven't been added — this function does not
 *   silently invent coverage, it just doesn't crash.
 */
export function checkEmergencyKeywords(
  rawTranscript: string,
  language: string
): boolean {
  if (!rawTranscript) {
    return false;
  }

  const haystack = rawTranscript.toLowerCase();
  const languageKey = normalizeLanguageKey(language ?? "");

  const languagesToCheck = new Set<string>(["english"]);
  if (languageKey) {
    languagesToCheck.add(languageKey);
  }

  for (const lang of languagesToCheck) {
    const phrases = KEYWORD_MAP[lang];
    if (!phrases) continue;
    for (const phrase of phrases) {
      if (haystack.includes(phrase.toLowerCase())) {
        return true;
      }
    }
  }

  return false;
}
