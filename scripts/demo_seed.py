#!/usr/bin/env python3
"""
demo_seed.py — reset the Kavach demo environment to a clean state before
recording a demo.

Default behavior (no flags):
    - Deletes all rows from `alerts`, then `calls` (FK-safe order: alerts
      references calls, so alerts must go first).
    - Leaves `patient_profile` and `family_members` untouched, INCLUDING
      `patient_profile.communication_notes`. This is intentional: the demo
      narrative depends on the pre-seeded communication_notes (see
      supabase/seed.sql) showing that "memory" is already working before you
      even place a call — wiping it would undercut the demo.

--full-reset:
    - Also deletes `family_members` and `patient_profile`, then re-runs the
      patient insert from `supabase/seed.sql` so communication_notes is back
      to its original pre-seeded baseline text. Use this if the demo patient
      record itself got mutated/corrupted during testing and you want a
      fully pristine environment, not just a cleared call history.

HTTP client choice:
    This script talks to Supabase's PostgREST API directly via Python's
    stdlib `urllib.request`, NOT the `supabase` Python package or
    `requests`. Neither is guaranteed to be installed in this environment
    (checked: neither `supabase` nor `requests` is present), and stdlib-only
    means this script runs with zero `pip install` friction on demo day.
    PostgREST is simple enough (REST + a service-role bearer token) that
    this adds no real complexity.

Usage:
    python3 scripts/demo_seed.py                 # clear calls/alerts only
    python3 scripts/demo_seed.py --full-reset     # also wipe + reseed patient

Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment
(e.g. `source .env` first, or export them directly).
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

DEMO_PATIENT_ID = "11111111-1111-1111-1111-111111111111"
DEMO_FAMILY_MEMBER_ID = "22222222-2222-2222-2222-222222222222"


def env_or_die(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        print(f"ERROR: {name} is not set. Did you `source .env`?", file=sys.stderr)
        sys.exit(1)
    return value


def rest_request(base_url: str, service_key: str, method: str, path: str,
                  body: dict | list | None = None, extra_headers: dict | None = None) -> None:
    """Minimal PostgREST request helper using only stdlib."""
    url = f"{base_url.rstrip('/')}/rest/v1/{path}"
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
    }
    if extra_headers:
        headers.update(extra_headers)

    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as resp:
            resp.read()
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        print(f"ERROR: {method} {path} -> HTTP {e.code}: {err_body}", file=sys.stderr)
        sys.exit(1)


def delete_all_rows(base_url: str, service_key: str, table: str) -> None:
    """Delete every row in `table`. PostgREST requires a filter on DELETE,
    so we filter on a condition that's always true for a uuid primary key."""
    rest_request(base_url, service_key, "DELETE", f"{table}?id=not.is.null")
    print(f"  - cleared table: {table}")


def reseed_patient(base_url: str, service_key: str) -> None:
    """Re-insert the demo patient + family member, matching
    supabase/seed.sql exactly, so communication_notes goes back to its
    original pre-seeded baseline."""
    patient = {
        "id": DEMO_PATIENT_ID,
        "name": "Kamla Devi",
        "age": 78,
        "languages": ["hi"],
        "known_conditions": ["diabetes", "hypertension", "arthritis in knees"],
        "medications": [
            {
                "name": "Metformin",
                "dosage": "500mg",
                "frequency": "twice daily, after meals",
                "condition": "diabetes",
                "critical": True,
            },
            {
                "name": "Amlodipine",
                "dosage": "5mg",
                "frequency": "once daily, morning",
                "condition": "hypertension",
                "critical": True,
            },
        ],
        "known_pain_baseline": [
            {
                "location": "knees",
                "usual_severity": 2,
                "note": (
                    "chronic mild arthritis pain, present most days, stable "
                    "and expected — not a new complaint"
                ),
            }
        ],
        "consent_given": True,
        "check_in_time": "18:00",
        "check_in_days": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        "phone_number": "+919800000001",
        "communication_notes": (
            'Kamla Devi calls her usual knee pain "ghutna dard" — this is her normal '
            "baseline (chronic, mild) and does not need to be treated as new each "
            'call. She tends to say "theek hoon" (I\'m fine) reflexively, even when '
            "gently probed further, so a single \"theek hoon\" should not be taken as "
            "a fully reliable all-clear — ask a simple, specific follow-up rather "
            "than accepting it at face value. She speaks slowly, with noticeable "
            "pauses between sentences; this is her normal pace, not a sign of "
            "confusion or distress. She responded warmly and completed the call "
            "fully on the first check-in."
        ),
    }
    rest_request(
        base_url, service_key, "POST", "patient_profile",
        body=patient,
        extra_headers={"Prefer": "return=minimal,resolution=merge-duplicates"},
    )
    print("  - reseeded patient_profile (Kamla Devi, baseline communication_notes restored)")

    family_member = {
        "id": DEMO_FAMILY_MEMBER_ID,
        "patient_id": DEMO_PATIENT_ID,
        "name": "Rohan Sharma",
        "phone": "+919800000002",
        "email": "rohan.sharma@example.com",
        "is_primary": True,
    }
    rest_request(
        base_url, service_key, "POST", "family_members",
        body=family_member,
        extra_headers={"Prefer": "return=minimal,resolution=merge-duplicates"},
    )
    print("  - reseeded family_members (Rohan Sharma)")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Reset the Kavach demo environment to a clean state."
    )
    parser.add_argument(
        "--full-reset",
        action="store_true",
        help=(
            "Also wipe patient_profile and family_members, then re-run the "
            "supabase/seed.sql patient insert so communication_notes is back "
            "to its pristine baseline. Default (no flag) leaves the patient "
            "profile and its evolved communication_notes intact."
        ),
    )
    args = parser.parse_args()

    base_url = env_or_die("SUPABASE_URL")
    service_key = env_or_die("SUPABASE_SERVICE_ROLE_KEY")

    print("Kavach demo reset")
    print(f"  target: {base_url}")
    print(f"  mode:   {'full reset (wipe + reseed patient)' if args.full_reset else 'calls/alerts only'}")
    print()

    print("Clearing call/alert history (FK-safe order: alerts before calls)...")
    delete_all_rows(base_url, service_key, "alerts")
    delete_all_rows(base_url, service_key, "calls")

    if args.full_reset:
        print()
        print("Full reset requested — wiping patient_profile and family_members...")
        delete_all_rows(base_url, service_key, "family_members")
        delete_all_rows(base_url, service_key, "patient_profile")
        print()
        print("Reseeding demo patient from supabase/seed.sql contents...")
        reseed_patient(base_url, service_key)
        print()
        print("Full reset complete: calls/alerts cleared, patient_profile and "
              "family_members wiped and reseeded to pristine baseline.")
    else:
        print()
        print("Reset complete: calls/alerts cleared. patient_profile and "
              "family_members left untouched (communication_notes preserved "
              "so the 'memory' demo narrative still works).")


if __name__ == "__main__":
    main()
