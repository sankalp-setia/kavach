// notify.ts — sends family notifications for tier >= 1 escalations.
//
// Tier 1 (non-urgent): the dashboard already reflects this live via the
// Supabase Realtime write done in index.ts (calls/alerts tables). We don't
// need a separate push for tier 1. Email is a nice-to-have for tier 1 but
// no email provider is wired up for this 3-day demo — stubbed as a
// console.log/TODO below rather than building a full email integration.
//
// Tier 2/3 (urgent / emergency): SMS via Twilio to the patient's primary
// family_member (falls back to the first family member found if none is
// marked primary).
//
// Kept intentionally simple per CLAUDE.md conventions for this build: no
// retry queues, no delivery-status tracking, no templating engine.

import { createClient } from "@supabase/supabase-js";
import twilio from "twilio";
import type { PatientProfile } from "./types";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "notify.ts: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set"
  );
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// Minimal local shape matching the `family_members` table in
// supabase/schema.sql. Not imported from ./types.ts because that file
// (owned by a sibling agent) does not currently export it.
interface FamilyMember {
  id: string;
  patient_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  is_primary: boolean;
}

function tierLabel(tier: number): string {
  if (tier >= 3) return "possible emergency";
  if (tier === 2) return "needs attention";
  return "non-urgent note";
}

async function getPrimaryFamilyMember(
  patientId: string
): Promise<FamilyMember | null> {
  const { data, error } = await supabase
    .from("family_members")
    .select("*")
    .eq("patient_id", patientId)
    .order("is_primary", { ascending: false });

  if (error) {
    console.error(
      `notify.ts: failed to look up family_members for patient ${patientId}:`,
      error
    );
    return null;
  }

  if (!data || data.length === 0) {
    console.error(
      `notify.ts: no family_members found for patient ${patientId}`
    );
    return null;
  }

  // Rows are ordered primary-first; data[0] is the best contact we have.
  return data[0] as FamilyMember;
}

async function getPatientName(patientId: string): Promise<string> {
  const { data, error } = await supabase
    .from("patient_profile")
    .select("name")
    .eq("id", patientId)
    .single();

  if (error || !data) {
    console.error(
      `notify.ts: failed to look up patient name for ${patientId}:`,
      error
    );
    return "your family member";
  }
  return (data as Pick<PatientProfile, "name">).name;
}

function buildSmsClient() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    console.error(
      "notify.ts: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM_NUMBER " +
        "not fully configured — cannot send SMS."
    );
    return null;
  }

  return { client: twilio(accountSid, authToken), fromNumber };
}

async function sendSms(toNumber: string, body: string): Promise<void> {
  const sms = buildSmsClient();
  if (!sms) return;

  try {
    await sms.client.messages.create({
      to: toNumber,
      from: sms.fromNumber,
      body,
    });
  } catch (err) {
    console.error(`notify.ts: Twilio SMS send failed to ${toNumber}:`, err);
  }
}

/**
 * Notify the patient's family of an escalation.
 *
 * Tier 0 should never reach this function (callers should only invoke it
 * for tier >= 1), but it's a no-op here defensively either way.
 */
export async function notify(
  patientId: string,
  tier: number,
  reasoning: string
): Promise<void> {
  if (tier <= 0) return;

  const familyMember = await getPrimaryFamilyMember(patientId);
  if (!familyMember) {
    console.error(
      `notify.ts: cannot notify for patient ${patientId} — no family member on file.`
    );
    return;
  }

  if (tier === 1) {
    // Non-urgent: dashboard flag is already handled by the Supabase write
    // in index.ts (Realtime picks it up automatically). Email is future
    // work — no provider (e.g. Resend/SendGrid/SES) is configured for this
    // demo, so we just log what would have been sent.
    // TODO(future work): wire up a real email provider and send a
    // low-priority digest-style email here using familyMember.email.
    console.log(
      `[notify] Tier 1 (non-urgent) for patient ${patientId}: ` +
        `would email ${familyMember.email ?? "(no email on file)"} — ` +
        `reasoning: ${reasoning}`
    );
    return;
  }

  // Tier 2 / Tier 3: SMS.
  if (!familyMember.phone) {
    console.error(
      `notify.ts: family member ${familyMember.id} for patient ${patientId} ` +
        `has no phone number on file — cannot send SMS for tier ${tier}.`
    );
    return;
  }

  const patientName = await getPatientName(patientId);
  const label = tierLabel(tier);
  const message = `Kavach: ${label} for ${patientName}. Please check on her.`;

  await sendSms(familyMember.phone, message);
}
