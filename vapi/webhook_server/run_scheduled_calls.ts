// run_scheduled_calls.ts — cron entry point that triggers daily check-in
// calls for every patient whose check_in_time falls in the current hour.
//
// Intended to run once per hour (see .github/workflows/daily-calls.yml).
// Each run:
//   1. Queries patient_profile for consented patients whose check_in_time
//      hour matches the current UTC hour and whose check_in_days includes
//      today.
//   2. Interpolates vapi/assistant_config.json's daily_checkin_assistant
//      template ({{placeholder}} -> patient_profile / family_members
//      values, per vapi/README.md's placeholder contract).
//   3. POSTs an outbound call to Vapi's create-call API with the
//      interpolated assistant inline, tagging metadata.patient_id so
//      index.ts's extractPatientId() can attribute the end-of-call webhook
//      back to this patient (see index.ts's documented assumption).
//
// This is the "interpolation step" vapi/README.md describes as owned by
// whoever wires up the call-trigger path — this file is that piece.

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { join } from "path";
import type { PatientProfile, Medication, PainBaseline } from "./types";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const VAPI_API_KEY = process.env.VAPI_API_KEY;
const VAPI_PHONE_NUMBER_ID = process.env.VAPI_PHONE_NUMBER_ID;
const WEBHOOK_PUBLIC_URL = process.env.WEBHOOK_PUBLIC_URL;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "run_scheduled_calls.ts: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set"
  );
}
if (!VAPI_API_KEY || !VAPI_PHONE_NUMBER_ID) {
  throw new Error(
    "run_scheduled_calls.ts: VAPI_API_KEY and VAPI_PHONE_NUMBER_ID must be set"
  );
}
if (!WEBHOOK_PUBLIC_URL) {
  throw new Error(
    "run_scheduled_calls.ts: WEBHOOK_PUBLIC_URL must be set (Vapi needs a " +
      "reachable URL to POST the end-of-call webhook to)"
  );
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// ISO-639-1 -> human-readable name, for {{language_name}}. Extend as new
// languages are onboarded (see CLAUDE.md rule #3 — this is data, not a new
// code path per language).
const LANGUAGE_NAMES: Record<string, string> = {
  hi: "Hindi",
  en: "English",
  ta: "Tamil",
  te: "Telugu",
  mr: "Marathi",
  bn: "Bengali",
  kn: "Kannada",
  gu: "Gujarati",
  ml: "Malayalam",
  pa: "Punjabi",
};

const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function medicationsToNaturalList(medications: Medication[]): string {
  return medications.map((m) => m.name).join(", ");
}

function painBaselineToText(baseline: PainBaseline[]): string {
  if (!baseline.length) return "no known baseline pain";
  return baseline
    .map((b) => `${b.location}: usually ${b.usual_severity ?? "unknown"}/5${b.note ? ` (${b.note})` : ""}`)
    .join("; ");
}

interface FamilyMember {
  id: string;
  patient_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  is_primary: boolean;
}

async function getPrimaryFamilyMember(patientId: string): Promise<FamilyMember | null> {
  const { data, error } = await supabase
    .from("family_members")
    .select("*")
    .eq("patient_id", patientId)
    .order("is_primary", { ascending: false });

  if (error || !data || data.length === 0) return null;
  return data[0] as FamilyMember;
}

// Substitutes {{placeholder}} into a raw JSON string. Values are JSON-string-
// escaped first (minus the surrounding quotes) so a value containing quotes,
// backslashes, or newlines (e.g. communication_notes) can't break the
// surrounding JSON syntax.
function interpolate(template: string, values: Record<string, string>): string {
  let result = template;
  for (const [key, value] of Object.entries(values)) {
    const escaped = JSON.stringify(value).slice(1, -1);
    result = result.split(`{{${key}}}`).join(escaped);
  }
  return result;
}

// Deep-clones the daily_checkin_assistant config and replaces every
// {{placeholder}} string in it (systemPrompt, firstMessage, voice.voiceId,
// transcriber.language, serverUrl) with real per-patient values.
function buildInterpolatedAssistant(
  assistantConfig: any,
  values: Record<string, string>
): any {
  const raw = JSON.stringify(assistantConfig);
  return JSON.parse(interpolate(raw, values));
}

const DRY_RUN = process.argv.includes("--dry-run");

// For manual testing only: override which UTC hour is treated as "now" so
// you can dry-run against a patient's actual check_in_time without waiting
// for the real hour to arrive. e.g. --hour=18
function parseHourOverride(): number | null {
  const arg = process.argv.find((a) => a.startsWith("--hour="));
  if (!arg) return null;
  const hour = Number(arg.split("=")[1]);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

async function main() {
  const now = new Date();
  const currentHour = parseHourOverride() ?? now.getUTCHours();
  const currentWeekday = WEEKDAY_ABBR[now.getUTCDay()];

  const { data: patients, error } = await supabase
    .from("patient_profile")
    .select("*")
    .eq("consent_given", true);

  if (error) {
    throw new Error(`run_scheduled_calls.ts: failed to fetch patients: ${error.message}`);
  }
  if (!patients || patients.length === 0) {
    console.log("run_scheduled_calls.ts: no consented patients found.");
    return;
  }

  const assistantConfigPath = join(__dirname, "..", "assistant_config.json");
  const assistantConfig = JSON.parse(readFileSync(assistantConfigPath, "utf-8"));

  for (const patient of patients as PatientProfile[]) {
    if (!patient.check_in_time) continue;
    if (patient.check_in_days && !patient.check_in_days.includes(currentWeekday)) continue;

    const checkInHour = Number(patient.check_in_time.split(":")[0]);
    if (checkInHour !== currentHour) continue;

    if (!patient.phone_number) {
      console.error(`run_scheduled_calls.ts: patient ${patient.id} has no phone_number, skipping.`);
      continue;
    }

    const familyMember = await getPrimaryFamilyMember(patient.id);
    if (!familyMember) {
      console.error(`run_scheduled_calls.ts: patient ${patient.id} has no family_members on file, skipping.`);
      continue;
    }

    const languageCode = patient.languages?.[0] || "en";
    const languageName = LANGUAGE_NAMES[languageCode] || languageCode;
    const voiceId = patient.voice_id || process.env.DEFAULT_VOICE_ID || "";

    const values: Record<string, string> = {
      family_member_name: familyMember.name,
      patient_name: patient.name,
      language_name: languageName,
      language: languageCode,
      check_in_time: patient.check_in_time,
      medications_list: medicationsToNaturalList(patient.medications || []),
      known_conditions: (patient.known_conditions || []).join(", "),
      known_pain_baseline: painBaselineToText(patient.known_pain_baseline || []),
      communication_notes: patient.communication_notes || "",
      VOICE_ID: voiceId,
      WEBHOOK_PUBLIC_URL: WEBHOOK_PUBLIC_URL as string,
    };

    const interpolatedAssistant = buildInterpolatedAssistant(
      assistantConfig.daily_checkin_assistant,
      values
    );
    // Strip the human-readable _comment/_usage_comment/*Comment keys before
    // sending to Vapi — they're documentation for this repo, not part of
    // Vapi's actual assistant schema.
    for (const key of Object.keys(interpolatedAssistant)) {
      if (key.startsWith("_") || key.toLowerCase().endsWith("comment")) {
        delete interpolatedAssistant[key];
      }
    }

    const requestBody = {
      phoneNumberId: VAPI_PHONE_NUMBER_ID,
      customer: { number: patient.phone_number },
      assistant: interpolatedAssistant,
      metadata: { patient_id: patient.id },
    };

    if (DRY_RUN) {
      console.log(
        `run_scheduled_calls.ts: [dry run] would call ${patient.name} (${patient.id}) at ${patient.phone_number}, ` +
          `language=${languageName}, voiceId=${voiceId || "(none)"}`
      );
      continue;
    }

    console.log(`run_scheduled_calls.ts: triggering daily check-in call for ${patient.name} (${patient.id})...`);

    const response = await fetch("https://api.vapi.ai/call", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VAPI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const body = await response.text();
      console.error(`run_scheduled_calls.ts: Vapi call failed for patient ${patient.id} (HTTP ${response.status}): ${body}`);
      continue;
    }

    const result = await response.json();
    console.log(`run_scheduled_calls.ts: call triggered for ${patient.name}, call id: ${(result as any).id ?? "unknown"}`);
  }
}

main().catch((err) => {
  console.error("run_scheduled_calls.ts: fatal error:", err);
  process.exit(1);
});
