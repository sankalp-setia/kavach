-- Kavach schema (plain SQL, no ORM)
-- See ARCHITECTURE.md for the data flow this schema supports, and
-- PROMPT_CONTRACTS.md for the exact shape of the `extracted` JSON blob
-- stored on `calls` and the `communication_notes` free-text field.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- patient_profile
-- ---------------------------------------------------------------------

create table if not exists patient_profile (
  id uuid primary key default gen_random_uuid(),
  name text,
  age int,
  languages text[],
  known_conditions text[],
  medications jsonb,          -- [{name, dosage, frequency, condition, critical: bool}]
  known_pain_baseline jsonb,  -- [{location, usual_severity, note}]
  consent_given boolean default false,
  check_in_time time,
  check_in_days text[],
  phone_number text,
  communication_notes text,
  communication_notes_updated_at timestamptz,
  voice_id text,  -- ElevenLabs voiceId, chosen manually per patient (see vapi/README.md)
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------
-- family_members
-- ---------------------------------------------------------------------

create table if not exists family_members (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references patient_profile(id),
  name text,
  phone text,
  email text,
  is_primary boolean default false
);

create index if not exists idx_family_members_patient_id
  on family_members(patient_id);

-- ---------------------------------------------------------------------
-- calls
-- ---------------------------------------------------------------------

create table if not exists calls (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references patient_profile(id),
  started_at timestamptz,
  duration_sec int,
  call_completed boolean,
  raw_transcript text,
  extracted jsonb,             -- shape defined in PROMPT_CONTRACTS.md section 3
  tier int,
  escalation_reasoning text,
  created_at timestamptz default now()
);

-- patient_id lookups (recent-call-history / streak queries in escalation.ts)
create index if not exists idx_calls_patient_id
  on calls(patient_id);

-- ordering for streak/trend queries (most-recent-first per patient)
create index if not exists idx_calls_patient_id_created_at
  on calls(patient_id, created_at desc);

create index if not exists idx_calls_created_at
  on calls(created_at desc);

-- ---------------------------------------------------------------------
-- alerts
-- ---------------------------------------------------------------------

create table if not exists alerts (
  id uuid primary key default gen_random_uuid(),
  call_id uuid references calls(id),
  patient_id uuid references patient_profile(id),
  tier int,
  reasoning text,
  created_at timestamptz default now(),
  acknowledged boolean default false,
  acknowledged_by text,
  acknowledged_at timestamptz
);

create index if not exists idx_alerts_patient_id
  on alerts(patient_id);

create index if not exists idx_alerts_patient_id_created_at
  on alerts(patient_id, created_at desc);

create index if not exists idx_alerts_created_at
  on alerts(created_at desc);

-- unacknowledged alerts are what the dashboard highlights first
create index if not exists idx_alerts_unacknowledged
  on alerts(patient_id, created_at desc)
  where acknowledged = false;

-- ---------------------------------------------------------------------
-- Realtime: dashboard subscribes live to calls / alerts (ARCHITECTURE.md)
-- ---------------------------------------------------------------------

alter publication supabase_realtime add table calls;
alter publication supabase_realtime add table alerts;
