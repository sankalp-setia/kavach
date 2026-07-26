// Shared TypeScript types for the webhook_server extraction/escalation pipeline.
// Shapes here must stay in sync with supabase/schema.sql and PROMPT_CONTRACTS.md.
// If you change a field here, update both of those in the same change (see
// CLAUDE.md rule #4).

// ---------------------------------------------------------------------
// patient_profile (supabase/schema.sql: patient_profile table)
// ---------------------------------------------------------------------

export interface Medication {
  name: string;
  dosage?: string;
  frequency?: string;
  condition?: string;
  critical: boolean;
}

export interface PainBaseline {
  location: string;
  usual_severity?: number;
  note?: string;
}

export interface PatientProfile {
  id: string;
  name: string;
  age?: number;
  languages: string[]; // languages[0] is the primary/patient language
  known_conditions: string[];
  medications: Medication[];
  known_pain_baseline: PainBaseline[];
  consent_given: boolean;
  check_in_time?: string;
  check_in_days?: string[];
  phone_number?: string;
  communication_notes: string;
  communication_notes_updated_at?: string;
  voice_id?: string; // ElevenLabs voiceId, chosen manually per patient (see vapi/README.md)
}

// ---------------------------------------------------------------------
// Extraction output (PROMPT_CONTRACTS.md section 3 — exact JSON schema)
// Stored as `calls.extracted` (jsonb).
// ---------------------------------------------------------------------

export interface MedicationConfirmed {
  name: string;
  taken: boolean | "unclear";
}

export interface PainReported {
  location: string;
  is_known_baseline: boolean;
  severity: number; // integer 1-5
  new_or_worsening: boolean;
}

export type Mood = "good" | "low" | "distressed" | "confused";
export type SleepQuality = "good" | "poor" | "unclear";

export interface ExtractedCallData {
  medications_confirmed: MedicationConfirmed[];
  pain_reported: PainReported | null;
  mood: Mood;
  sleep_quality: SleepQuality;
  mobility_issue_mentioned: boolean;
  ate_meals: boolean | "unclear";
  anything_unusual: string;
  call_completed: boolean;
  updated_communication_notes: string;
}

// ---------------------------------------------------------------------
// Recent call history (supabase/schema.sql: calls table)
// Used by escalation.ts for streak checks (missed meds / missed calls).
// ---------------------------------------------------------------------

export interface CallRecord {
  id: string;
  patient_id: string;
  started_at: string;
  duration_sec?: number;
  call_completed: boolean;
  extracted: ExtractedCallData | null;
  tier: number | null;
  escalation_reasoning?: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------
// Escalation output (PROMPT_CONTRACTS.md section 4)
// ---------------------------------------------------------------------

export type EscalationTier = 0 | 1 | 2 | 3;

export interface EscalationResult {
  tier: EscalationTier;
  reasoning: string;
  suggested_action: string;
}
