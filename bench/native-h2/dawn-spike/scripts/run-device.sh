#!/usr/bin/env bash
# Installs and runs the signed device app on the connected iPad or iPhone,
# then copies its evidence. Do not run this until the device is connected and
# the app has been signed with H2_PROVISIONING_PROFILE.
#
#   H2_DEVICE=<udid-or-name> bash run-device.sh
#
# The app log, h2-decode.json and the triangle readback are copied to
# build/device-evidence/. The steady-frame figures are in the log:
# H2DECODE_WARM (decode), H2DECODE_RECORD (record, submit, GPU wait,
# readback) and H2DECODE_JS_READBACK (the JavaScriptCore map and checksum).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/build/H2DawnSpike-device.app"
DEVICE="${H2_DEVICE:-${H2_DEVICE_UDID:-}}"
BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2dawnspike}"
EVIDENCE="$ROOT/build/device-evidence"
RUN_SECONDS="${H2_DEVICE_RUN_SECONDS:-30}"

if [[ -z "$DEVICE" ]]; then
  echo "error: set H2_DEVICE to the connected iPad UDID or name" >&2
  xcrun devicectl list devices
  exit 1
fi

if [[ ! -d "$APP" ]]; then
  echo "error: the device app is missing; build it first:" >&2
  echo "  H2_PROVISIONING_PROFILE=<profile> bash $ROOT/scripts/build.sh --device" >&2
  exit 1
fi

rm -rf "$EVIDENCE"
mkdir -p "$EVIDENCE"

xcrun devicectl device install app --device "$DEVICE" "$APP"
xcrun devicectl device process launch --device "$DEVICE" "$BUNDLE_ID"
sleep "$RUN_SECONDS"
xcrun devicectl device process terminate --device "$DEVICE" "$BUNDLE_ID" || true

for file in h2-dawn-spike.txt h2-decode.json readback.ppm; do
  xcrun devicectl device copy from --device "$DEVICE" \
    --domain-type appDataContainer --domain-identifier "$BUNDLE_ID" \
    --source "Documents/$file" --destination "$EVIDENCE/$file" || true
done

LOG="$EVIDENCE/h2-dawn-spike.txt"
RESULT="$EVIDENCE/result.txt"
FAILURES=0
record() { printf '%s\n' "$1" | tee -a "$RESULT"; }
fail_check() { record "FAIL: $1"; FAILURES=$((FAILURES + 1)); }

if [[ ! -f "$LOG" ]]; then
  echo "error: the app log was not copied from the device" >&2
  exit 1
fi
grep -q 'H2SPIKE_SUMMARY: .*validationErrors=0' "$LOG" || fail_check "the triangle reported validation errors"
grep -q 'H2DECODE_CHECK: .*dataOk=1 .*ok=1' "$LOG" || fail_check "the decoder did not consume the frame exactly"
grep -q 'H2DECODE_RECORD: .*drawsPerFrame=614 .*dispatchesPerFrame=4 .*recordErrors=0 .*readbackOk=1' "$LOG" || fail_check "the recorded frame did not match the trace"
grep -q 'H2DECODE_JS_READBACK: .*ok=1' "$LOG" || fail_check "the JavaScript readback bridge failed"
grep -Eq 'H2SPIKE_ERROR|H2SPIKE_DEVICE_LOST' "$LOG" && fail_check "Dawn reported an error"

record "$(grep 'H2SPIKE_SUMMARY' "$LOG" | tail -1 || true)"
record "$(grep 'H2DECODE_WARM' "$LOG" | tail -1 || true)"
record "$(grep 'H2DECODE_RECORD:' "$LOG" | tail -1 || true)"
record "$(grep 'H2DECODE_JS_READBACK' "$LOG" | tail -1 || true)"
if [[ "$FAILURES" -ne 0 ]]; then
  record "result=FAILED ($FAILURES checks)"
  exit 1
fi
record "result=PASS"
echo "PASS: device evidence in $EVIDENCE"
