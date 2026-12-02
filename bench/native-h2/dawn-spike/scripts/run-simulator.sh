#!/usr/bin/env bash
# Builds, installs and launches the spike, then collects a screenshot, the
# in-app readback and the evidence log. Exits non-zero when the proof fails.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/build/H2DawnSpike.app"
EVIDENCE="$ROOT/build/evidence"
BUNDLE_ID="com.hiddentao.h2dawnspike"
DEVICE_NAME="${H2_SIM_DEVICE:-iPhone 17}"

if [[ "${1:-}" == "--build" || ! -d "$APP" ]]; then
  bash "$ROOT/scripts/build.sh" >/dev/null
fi

UDID="${H2_SIM_UDID:-}"
if [[ -z "$UDID" ]]; then
  UDID="$(xcrun simctl list devices available -j | python3 -I -c '
import json
import sys

name = sys.argv[1]
devices = json.load(sys.stdin)["devices"]
for runtime in devices.values():
    for device in runtime:
        if device.get("name") == name:
            print(device["udid"])
            raise SystemExit
' "$DEVICE_NAME")"
fi
if [[ -z "$UDID" ]]; then
  echo "error: no simulator named $DEVICE_NAME" >&2
  exit 1
fi

xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl uninstall "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl install "$UDID" "$APP"
xcrun simctl launch "$UDID" "$BUNDLE_ID" >/dev/null

sleep 5

rm -rf "$EVIDENCE"
mkdir -p "$EVIDENCE"
xcrun simctl io "$UDID" screenshot "$EVIDENCE/triangle.png" >/dev/null

DATA_DIR="$(xcrun simctl get_app_container "$UDID" "$BUNDLE_ID" data)"
cp "$DATA_DIR/Documents/h2-dawn-spike.txt" "$EVIDENCE/app-log.txt"
if [[ -f "$DATA_DIR/Documents/readback.ppm" ]]; then
  cp "$DATA_DIR/Documents/readback.ppm" "$EVIDENCE/readback.ppm"
fi
xcrun simctl terminate "$UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true

xcrun simctl spawn "$UDID" log show --last 60s --style compact \
  --predicate 'eventMessage CONTAINS "H2SPIKE"' 2>/dev/null | tail -40 \
  > "$EVIDENCE/system-log.txt" || true

LOG="$EVIDENCE/app-log.txt"
RESULT="$EVIDENCE/result.txt"
FAILURES=0

record() {
  printf '%s\n' "$1" | tee -a "$RESULT"
}

fail_check() {
  record "FAIL: $1"
  FAILURES=$((FAILURES + 1))
}

: > "$RESULT"
record "app=$APP"
record "device=$DEVICE_NAME ($UDID)"
record "screenshot=$EVIDENCE/triangle.png"

grep -q 'H2SPIKE_SETUP: ok' "$LOG" || fail_check "setup did not report success"
grep -Eq 'H2SPIKE_SETUP_ERROR|H2SPIKE_ERROR|H2SPIKE_DEVICE_LOST' "$LOG" && fail_check "Dawn reported an error"
grep -q 'H2SPIKE_READBACK: .*ok=1' "$LOG" || fail_check "the readback did not find both triangle colours"
grep -q 'H2SPIKE_SUMMARY: .*validationErrors=0' "$LOG" || fail_check "validation errors were reported"
grep -q 'H2SPIKE_SUMMARY: .*lastResult=3' "$LOG" || fail_check "the last JavaScript frame did not return a successful draw"
grep -q 'H2SPIKE_SUMMARY: .*readback=ok' "$LOG" || fail_check "the summary does not report a successful readback"
grep -q 'H2SPIKE_SUMMARY: frames=120 ' "$LOG" || fail_check "the app did not draw all 120 frames"

SUMMARY="$(grep 'H2SPIKE_SUMMARY' "$LOG" | tail -1 || true)"
READBACK="$(grep 'H2SPIKE_READBACK' "$LOG" | tail -1 || true)"
record "${SUMMARY:-missing summary}"
record "${READBACK:-missing readback}"

if [[ -f "$EVIDENCE/triangle.png" ]]; then
  if ! CHECK="$(swift "$ROOT/scripts/check-screenshot.swift" "$EVIDENCE/triangle.png" 2>&1)"; then
    record "$CHECK"
    fail_check "the screenshot does not show both triangle colours"
  else
    record "$CHECK"
  fi
else
  fail_check "no screenshot was written"
fi

if [[ "$FAILURES" -ne 0 ]]; then
  record "result=FAILED ($FAILURES checks)"
  exit 1
fi

record "result=PASS"
echo "PASS: triangle presented and read back. Evidence in $EVIDENCE"
