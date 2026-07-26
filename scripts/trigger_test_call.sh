#!/usr/bin/env bash
#
# trigger_test_call.sh — manually trigger an outbound Vapi call for testing,
# without waiting for a schedule.
#
# Prerequisites (must be installed and on PATH):
#   - curl
#   - jq
#
# Required env vars (source .env first, or export directly):
#   VAPI_API_KEY            - private Vapi API key
#   VAPI_PHONE_NUMBER_ID    - the Vapi phone number to call FROM
#
# Optional env vars (assistant-by-ID path, see NOTE below):
#   VAPI_ONBOARDING_ASSISTANT_ID     - Vapi assistant ID for onboarding calls
#   VAPI_DAILY_CHECKIN_ASSISTANT_ID  - Vapi assistant ID for daily check-in calls
#
# NOTE on assistant reference (two possible approaches, and why we default
# to the ID-based one):
#   Vapi assistants are normally created once (via dashboard or the Vapi
#   Assistants API) and then referenced by `assistantId` on each call. It is
#   also possible to pass a full assistant config inline as `assistant: {...}`
#   in the create-call request body, which is what `--inline-config` does
#   here by loading vapi/assistant_config.json directly. The ID-based path is
#   the primary/default approach because (a) it matches Vapi's documented
#   call-creation flow, (b) it avoids re-uploading STT/TTS/model config on
#   every test call, and (c) it lets you tweak the assistant in the Vapi
#   dashboard without touching this script. Use --inline-config only if you
#   haven't created the assistants in Vapi yet and want to test against the
#   local JSON config directly.
#
# ASSUMPTION / VERIFY BEFORE DEMO: this script POSTs to
# `https://api.vapi.ai/call` with a body shaped like:
#   {
#     "assistantId": "<id>",            // or "assistant": {...} inline
#     "phoneNumberId": "<VAPI_PHONE_NUMBER_ID>",
#     "customer": { "number": "<E.164 phone>" }
#   }
# This is a best-guess based on common Vapi REST conventions as of when this
# script was written. Verify the endpoint path, auth header, and exact field
# names (assistantId vs assistant_id, customer vs phoneNumber, etc) against
# Vapi's live API docs (https://docs.vapi.ai) before relying on this for the
# actual demo — this repo does not have live access to those docs.
#
# Usage:
#   ./scripts/trigger_test_call.sh <phone_number> <onboarding|daily_checkin> [--inline-config]
#
# Examples:
#   ./scripts/trigger_test_call.sh +919800000001 daily_checkin
#   ./scripts/trigger_test_call.sh +919800000001 onboarding --inline-config

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSISTANT_CONFIG_PATH="${SCRIPT_DIR}/../vapi/assistant_config.json"
VAPI_CALL_ENDPOINT="https://api.vapi.ai/call"

usage() {
  cat <<'EOF'
Usage: trigger_test_call.sh <phone_number> <onboarding|daily_checkin> [--inline-config]

Manually trigger an outbound Vapi call for testing (bypasses the schedule).

Arguments:
  phone_number        Patient phone number in E.164 format (e.g. +919800000001)
  assistant_type       "onboarding" or "daily_checkin"

Options:
  --inline-config      Upload vapi/assistant_config.json inline in the request
                        body instead of referencing a pre-created assistant ID.
                        Use this if you have not yet created assistants in the
                        Vapi dashboard/API.
  -h, --help           Show this help message and exit.

Required environment variables:
  VAPI_API_KEY               Private Vapi API key (Bearer auth)
  VAPI_PHONE_NUMBER_ID       Vapi phone number ID to call from

Environment variables used with the default (non-inline) mode:
  VAPI_ONBOARDING_ASSISTANT_ID       Vapi assistant ID for onboarding calls
  VAPI_DAILY_CHECKIN_ASSISTANT_ID    Vapi assistant ID for daily check-in calls

Examples:
  ./scripts/trigger_test_call.sh +919800000001 daily_checkin
  ./scripts/trigger_test_call.sh +919800000001 onboarding --inline-config
EOF
}

# --- arg parsing ---------------------------------------------------------

INLINE_CONFIG=false
POSITIONAL=()

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      usage
      exit 0
      ;;
    --inline-config)
      INLINE_CONFIG=true
      ;;
    *)
      POSITIONAL+=("$arg")
      ;;
  esac
done

if [[ "${#POSITIONAL[@]}" -ne 2 ]]; then
  echo "ERROR: expected exactly 2 positional args, got ${#POSITIONAL[@]}" >&2
  echo >&2
  usage >&2
  exit 1
fi

PHONE_NUMBER="${POSITIONAL[0]}"
ASSISTANT_TYPE="${POSITIONAL[1]}"

if [[ "$ASSISTANT_TYPE" != "onboarding" && "$ASSISTANT_TYPE" != "daily_checkin" ]]; then
  echo "ERROR: assistant_type must be 'onboarding' or 'daily_checkin', got '${ASSISTANT_TYPE}'" >&2
  exit 1
fi

if [[ ! "$PHONE_NUMBER" =~ ^\+[0-9]{8,15}$ ]]; then
  echo "ERROR: phone_number must be in E.164 format, e.g. +919800000001 (got '${PHONE_NUMBER}')" >&2
  exit 1
fi

# --- prerequisite checks --------------------------------------------------

command -v curl >/dev/null 2>&1 || { echo "ERROR: curl is required but not found on PATH." >&2; exit 1; }
command -v jq   >/dev/null 2>&1 || { echo "ERROR: jq is required but not found on PATH." >&2; exit 1; }

: "${VAPI_API_KEY:?ERROR: VAPI_API_KEY is not set. Did you source .env?}"
: "${VAPI_PHONE_NUMBER_ID:?ERROR: VAPI_PHONE_NUMBER_ID is not set. Did you source .env?}"

# --- build request body ---------------------------------------------------

if [[ "$INLINE_CONFIG" == true ]]; then
  if [[ ! -f "$ASSISTANT_CONFIG_PATH" ]]; then
    echo "ERROR: --inline-config given but ${ASSISTANT_CONFIG_PATH} does not exist." >&2
    exit 1
  fi
  echo "Using inline assistant config from ${ASSISTANT_CONFIG_PATH}" >&2
  # ASSUMPTION: assistant_config.json is structured with top-level keys per
  # assistant type (e.g. { "onboarding": {...}, "daily_checkin": {...} }).
  # Adjust the jq path below if the actual file (once created by the
  # vapi-assistant-config work) uses a different shape.
  ASSISTANT_JSON="$(jq -c --arg t "$ASSISTANT_TYPE" '.[$t] // .' "$ASSISTANT_CONFIG_PATH")"
  REQUEST_BODY="$(jq -n \
    --arg phoneNumberId "$VAPI_PHONE_NUMBER_ID" \
    --arg number "$PHONE_NUMBER" \
    --argjson assistant "$ASSISTANT_JSON" \
    '{phoneNumberId: $phoneNumberId, customer: {number: $number}, assistant: $assistant}')"
else
  if [[ "$ASSISTANT_TYPE" == "onboarding" ]]; then
    ASSISTANT_ID="${VAPI_ONBOARDING_ASSISTANT_ID:?ERROR: VAPI_ONBOARDING_ASSISTANT_ID is not set (required unless --inline-config is used).}"
  else
    ASSISTANT_ID="${VAPI_DAILY_CHECKIN_ASSISTANT_ID:?ERROR: VAPI_DAILY_CHECKIN_ASSISTANT_ID is not set (required unless --inline-config is used).}"
  fi
  echo "Using pre-created assistant ID: ${ASSISTANT_ID}" >&2
  REQUEST_BODY="$(jq -n \
    --arg assistantId "$ASSISTANT_ID" \
    --arg phoneNumberId "$VAPI_PHONE_NUMBER_ID" \
    --arg number "$PHONE_NUMBER" \
    '{assistantId: $assistantId, phoneNumberId: $phoneNumberId, customer: {number: $number}}')"
fi

echo "Triggering ${ASSISTANT_TYPE} call to ${PHONE_NUMBER}..." >&2

# --- fire the request ------------------------------------------------------

HTTP_STATUS=$(curl -sS -o /tmp/vapi_trigger_test_call_response.json -w "%{http_code}" \
  -X POST "$VAPI_CALL_ENDPOINT" \
  -H "Authorization: Bearer ${VAPI_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$REQUEST_BODY")

RESPONSE_BODY="$(cat /tmp/vapi_trigger_test_call_response.json)"
rm -f /tmp/vapi_trigger_test_call_response.json

if [[ "$HTTP_STATUS" -ge 200 && "$HTTP_STATUS" -lt 300 ]]; then
  CALL_ID="$(echo "$RESPONSE_BODY" | jq -r '.id // .callId // "unknown"')"
  echo
  echo "Call triggered successfully (HTTP ${HTTP_STATUS})"
  echo "  call id: ${CALL_ID}"
  echo
  echo "Full response:"
  echo "$RESPONSE_BODY" | jq '.'
else
  echo
  echo "ERROR: Vapi returned HTTP ${HTTP_STATUS}" >&2
  echo "$RESPONSE_BODY" | jq '.' >&2 2>/dev/null || echo "$RESPONSE_BODY" >&2
  exit 1
fi
