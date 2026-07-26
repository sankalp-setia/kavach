-- Kavach demo seed data
-- One demo patient modeling the target user: an elderly Hindi-speaking
-- grandmother with chronic, stable conditions (diabetes, hypertension,
-- knee arthritis). communication_notes is pre-seeded to simulate the
-- rolling summary extraction.ts would have produced after one prior call,
-- so a second demo call can visibly reference this existing memory
-- (see ARCHITECTURE.md "Two-tier memory model" and PROMPT_CONTRACTS.md
-- section 3, `updated_communication_notes`).

insert into patient_profile (
  id,
  name,
  age,
  languages,
  known_conditions,
  medications,
  known_pain_baseline,
  consent_given,
  check_in_time,
  check_in_days,
  phone_number,
  communication_notes,
  communication_notes_updated_at
) values (
  '11111111-1111-1111-1111-111111111111',
  'Kamla Devi',
  78,
  array['hi'],
  array['diabetes', 'hypertension', 'arthritis in knees'],
  '[
    {
      "name": "Metformin",
      "dosage": "500mg",
      "frequency": "twice daily, after meals",
      "condition": "diabetes",
      "critical": true
    },
    {
      "name": "Amlodipine",
      "dosage": "5mg",
      "frequency": "once daily, morning",
      "condition": "hypertension",
      "critical": true
    }
  ]'::jsonb,
  '[
    {
      "location": "knees",
      "usual_severity": 2,
      "note": "chronic mild arthritis pain, present most days, stable and expected — not a new complaint"
    }
  ]'::jsonb,
  true,
  '18:00',
  array['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  '+919928634454',
  'Kamla Devi calls her usual knee pain "ghutna dard" — this is her normal '
  || 'baseline (chronic, mild) and does not need to be treated as new each '
  || 'call. She tends to say "theek hoon" (I''m fine) reflexively, even when '
  || 'gently probed further, so a single "theek hoon" should not be taken as '
  || 'a fully reliable all-clear — ask a simple, specific follow-up rather '
  || 'than accepting it at face value. She speaks slowly, with noticeable '
  || 'pauses between sentences; this is her normal pace, not a sign of '
  || 'confusion or distress. She responded warmly and completed the call '
  || 'fully on the first check-in.',
  now()
)
on conflict (id) do nothing;

insert into family_members (
  id,
  patient_id,
  name,
  phone,
  email,
  is_primary
) values (
  '22222222-2222-2222-2222-222222222222',
  '11111111-1111-1111-1111-111111111111',
  'Rohan Sharma',
  '+919928634454',
  'setiasankalp@gmail.com',
  true
)
on conflict (id) do nothing;
