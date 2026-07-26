// index.ts — Vapi end-of-call webhook receiver.
//
// ASSUMPTIONS ABOUT VAPI'S PAYLOAD SHAPE (undocumented at write time, verify
// against Vapi's actual docs before relying on this in production):
//
//   1. Vapi POSTs a JSON body shaped like { message: { type: "end-of-call-report", ... } }
//      on call end. We only act on message.type === "end-of-call-report" and
//      ignore all other message types (Vapi sends many other webhook events —
//      status-update, transcript (partial), hang, speech-update, etc — on the
//      same URL if you don't scope the webhook subscription).
//   2. The full transcript is available at message.transcript (a plain
//      string). Some Vapi accounts instead expose message.artifact.transcript
//      — we check both, preferring message.transcript.
//   3. Call metadata (duration, end reason) lives under message.call and/or
//      message.durationSeconds / message.endedReason at the top level of
//      `message` — we defensively check a couple of likely locations.
//   4. CRITICAL ASSUMPTION: patient_id is not a field Vapi knows about
//      natively. We assume that when the outbound call was originally
//      created (via POST /call to Vapi's API), our own trigger script passed
//      patient_id as part of `assistantOverrides.metadata` (or top-level
//      `metadata`), and that Vapi echoes that same metadata object back
//      verbatim on message.call.metadata (and/or message.assistantOverrides
//      .metadata) in the end-of-call webhook. If Vapi's real behavior differs
//      (e.g. metadata lives elsewhere, or under a different key), this
//      extraction logic (see `extractPatientId` below) is the one place to
//      fix it.
//
// Because of the above, this file intentionally does NOT hard-fail on
// unexpected shapes — it tries several plausible paths and logs clearly if
// none match, so this is easy to patch once real Vapi payloads are seen.

import express, { type Request, type Response } from "express";
import { createClient } from "@supabase/supabase-js";
import { extractCallData } from "./extraction";
import { escalate } from "./escalation";
import { notify } from "./notify";
import type { PatientProfile, CallRecord } from "./types";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "index.ts: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set"
  );
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const app = express();
app.use(express.json({ limit: "5mb" })); // transcripts can be long

const RECENT_CALLS_LIMIT = 5;

// ---------------------------------------------------------------------
// Payload extraction helpers (see assumptions block at top of file)
// ---------------------------------------------------------------------

function extractTranscript(message: any): string | null {
  if (typeof message?.transcript === "string" && message.transcript.trim()) {
    return message.transcript;
  }
  if (typeof message?.artifact?.transcript === "string") {
    return message.artifact.transcript;
  }
  return null;
}

function extractPatientId(message: any): string | null {
  // Try the most likely locations, in order of likelihood, per the
  // assumption documented above.
  const candidates = [
    message?.call?.metadata?.patient_id,
    message?.call?.metadata?.patientId,
    message?.assistantOverrides?.metadata?.patient_id,
    message?.metadata?.patient_id,
    message?.call?.assistantOverrides?.metadata?.patient_id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c;
  }

  // Real Vapi end-of-call-report payloads observed in testing do NOT carry
  // any metadata field at all (confirmed empty on manual UI-triggered test
  // calls, which don't support passing custom metadata anyway). Since this
  // is a single-patient demo, fall back to a default patient id rather than
  // dropping the call — this is a deliberate demo-scope simplification, not
  // a real multi-patient routing solution. Revisit if/when onboarding a
  // second patient (route by phone number or a Vapi-native call id lookup
  // table instead).
  if (process.env.DEFAULT_PATIENT_ID) {
    return process.env.DEFAULT_PATIENT_ID;
  }

  return null;
}

function extractDurationSec(message: any): number | null {
  const candidates = [
    message?.durationSeconds,
    message?.call?.durationSeconds,
    message?.artifact?.durationSeconds,
  ];
  for (const c of candidates) {
    if (typeof c === "number") return Math.round(c);
  }
  // Fall back to computing from startedAt/endedAt if present.
  const startedAt = message?.startedAt ?? message?.call?.startedAt;
  const endedAt = message?.endedAt ?? message?.call?.endedAt;
  if (startedAt && endedAt) {
    const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
    if (Number.isFinite(ms) && ms >= 0) return Math.round(ms / 1000);
  }
  return null;
}

function extractStartedAt(message: any): string | null {
  const startedAt = message?.startedAt ?? message?.call?.startedAt;
  if (typeof startedAt === "string") return startedAt;
  return null;
}

// ---------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok" });
});

app.post("/vapi-webhook", async (req: Request, res: Response) => {
  // Always ack Vapi with 200 quickly, even on internal failure, so Vapi
  // doesn't retry-storm us. All error handling below logs server-side and
  // still resolves with 200.
  try {
    const message = req.body?.message ?? req.body;

    const messageType = message?.type;
    if (messageType !== "end-of-call-report") {
      // Not the event we care about (status-update, transcript partials,
      // hang, etc). Ack and ignore.
      res.status(200).json({ received: true, ignored: true });
      return;
    }

    await handleEndOfCallReport(message);
    res.status(200).json({ received: true });
  } catch (err) {
    console.error("vapi-webhook: unhandled error processing webhook:", err);
    res.status(200).json({ received: true, error: "internal_error_logged" });
  }
});

async function handleEndOfCallReport(message: any): Promise<void> {
  const patientId = extractPatientId(message);
  if (!patientId) {
    console.error(
      "vapi-webhook: could not determine patient_id from end-of-call-report " +
        "payload. Raw message metadata locations checked were empty. " +
        "Dropping this call — see extractPatientId() assumptions in index.ts.",
      { messageKeys: message ? Object.keys(message) : null }
    );
    return;
  }

  const transcript = extractTranscript(message);
  if (!transcript) {
    console.error(
      `vapi-webhook: no transcript found in end-of-call-report for patient ${patientId}. ` +
        "Dropping this call."
    );
    return;
  }

  const durationSec = extractDurationSec(message);
  const startedAt = extractStartedAt(message);

  // 1. Look up patient profile.
  const { data: patientProfile, error: patientError } = await supabase
    .from("patient_profile")
    .select("*")
    .eq("id", patientId)
    .single();

  if (patientError || !patientProfile) {
    console.error(
      `vapi-webhook: failed to load patient_profile for patient_id=${patientId}:`,
      patientError
    );
    return;
  }

  const profile = patientProfile as PatientProfile;

  // 2. Fetch recent calls (last ~5) for streak checks.
  const { data: recentCallsRaw, error: recentCallsError } = await supabase
    .from("calls")
    .select("*")
    .eq("patient_id", patientId)
    .order("created_at", { ascending: false })
    .limit(RECENT_CALLS_LIMIT);

  if (recentCallsError) {
    console.error(
      `vapi-webhook: failed to fetch recent calls for patient_id=${patientId} ` +
        "(continuing with empty history):",
      recentCallsError
    );
  }
  const recentCalls = (recentCallsRaw ?? []) as CallRecord[];

  // 3. Extraction.
  let extracted;
  try {
    extracted = await extractCallData(transcript, profile);
  } catch (err) {
    console.error(
      `vapi-webhook: extractCallData failed for patient_id=${patientId}:`,
      err
    );
    return;
  }

  // 4. Escalation.
  let escalation;
  try {
    escalation = await escalate(extracted, profile, recentCalls, transcript);
  } catch (err) {
    console.error(
      `vapi-webhook: escalate failed for patient_id=${patientId}:`,
      err
    );
    return;
  }

  // 5. Write results to Supabase.
  const { data: insertedCall, error: insertCallError } = await supabase
    .from("calls")
    .insert({
      patient_id: patientId,
      started_at: startedAt,
      duration_sec: durationSec,
      call_completed: extracted.call_completed,
      raw_transcript: transcript,
      extracted,
      tier: escalation.tier,
      escalation_reasoning: escalation.reasoning,
    })
    .select()
    .single();

  if (insertCallError || !insertedCall) {
    console.error(
      `vapi-webhook: failed to insert calls row for patient_id=${patientId}:`,
      insertCallError
    );
    // Still try to update communication_notes below — better to preserve
    // memory than lose it entirely because of a transient insert failure.
  }

  const { error: updateProfileError } = await supabase
    .from("patient_profile")
    .update({
      communication_notes: extracted.updated_communication_notes,
      communication_notes_updated_at: new Date().toISOString(),
    })
    .eq("id", patientId);

  if (updateProfileError) {
    console.error(
      `vapi-webhook: failed to update communication_notes for patient_id=${patientId}:`,
      updateProfileError
    );
  }

  // 6. Alert + notify on tier >= 1.
  if (escalation.tier >= 1) {
    const { error: insertAlertError } = await supabase.from("alerts").insert({
      call_id: insertedCall?.id ?? null,
      patient_id: patientId,
      tier: escalation.tier,
      reasoning: escalation.reasoning,
    });

    if (insertAlertError) {
      console.error(
        `vapi-webhook: failed to insert alerts row for patient_id=${patientId}:`,
        insertAlertError
      );
    }

    try {
      await notify(patientId, escalation.tier, escalation.reasoning);
    } catch (err) {
      console.error(
        `vapi-webhook: notify() failed for patient_id=${patientId}:`,
        err
      );
    }
  }
}

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
app.listen(PORT, () => {
  console.log(`Kavach webhook_server listening on port ${PORT}`);
});

export default app;
