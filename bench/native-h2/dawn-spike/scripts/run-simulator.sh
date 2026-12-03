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

sleep 6

rm -rf "$EVIDENCE"
mkdir -p "$EVIDENCE"
xcrun simctl io "$UDID" screenshot "$EVIDENCE/triangle.png" >/dev/null

DATA_DIR="$(xcrun simctl get_app_container "$UDID" "$BUNDLE_ID" data)"
cp "$DATA_DIR/Documents/h2-dawn-spike.txt" "$EVIDENCE/app-log.txt"
if [[ -f "$DATA_DIR/Documents/readback.ppm" ]]; then
  cp "$DATA_DIR/Documents/readback.ppm" "$EVIDENCE/readback.ppm"
fi
if [[ -f "$DATA_DIR/Documents/h2-decode.json" ]]; then
  cp "$DATA_DIR/Documents/h2-decode.json" "$EVIDENCE/h2-decode.json"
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

grep -q 'H2DECODE_SETUP: ok=1' "$LOG" || fail_check "the decode setup did not succeed"
grep -q 'H2DECODE_CREATE: .*compareSkips=0' "$LOG" || fail_check "the comparison sampler was not created"
grep -q 'H2DECODE_CREATE: .*frameBindGroupFailures=0' "$LOG" || fail_check "a frame bind group did not create"
grep -q 'H2DECODE_CREATE: .*renderPipelines=7 .*renderStandIns=0 .*renderFailures=0' "$LOG" || fail_check "the seven render pipelines were not created for real"
grep -q 'H2DECODE_CHECK: .*dataOk=1 .*ok=1' "$LOG" || fail_check "the decoder did not consume the frame data exactly"
grep -q 'H2DECODE_RECORD: .*drawsPerFrame=614 .*dispatchesPerFrame=4 .*recordErrors=0 .*readbackOk=1' "$LOG" || fail_check "the recorded frame did not match the trace"
grep -q 'H2DECODE_RECORD_READBACK: .*ok=1' "$LOG" || fail_check "the recorded frame readback was empty"
grep -q 'H2DECODE_JS_READBACK: .*ok=1' "$LOG" || fail_check "the JavaScript readback bridge failed"
node -e 'const m = require(process.argv[1]); const d = m.trace && m.trace.indirectDraws; if (!Array.isArray(d) || d.length !== 8 || d.some((x) => x.indexCount === 0 || x.instanceCount === 0)) process.exit(1)' "$ROOT/build/trace/h2-steady-frame.trace.json" || fail_check "the eight indirect draws do not have defined counts"
grep -q 'H2DECODE_SUMMARY: ok=1' "$LOG" || fail_check "the decode benchmark did not pass its checks"
grep -q 'H2DECODE_HANDLE: .*ok=1' "$LOG" || fail_check "the handle probe from JavaScript failed"
grep -q 'H2DECODE_HANDLE_INVALID: .*ok=1' "$LOG" || fail_check "an invalid handle id was not rejected"
[[ -f "$EVIDENCE/h2-decode.json" ]] || fail_check "the decode result file is missing"

SUMMARY="$(grep 'H2SPIKE_SUMMARY' "$LOG" | tail -1 || true)"
READBACK="$(grep 'H2SPIKE_READBACK' "$LOG" | tail -1 || true)"
DECODE_SETUP="$(grep 'H2DECODE_SETUP' "$LOG" | tail -1 || true)"
DECODE_RESOURCES="$(grep 'H2DECODE_RESOURCES' "$LOG" | tail -1 || true)"
DECODE_COLD="$(grep 'H2DECODE_COLD' "$LOG" | tail -1 || true)"
DECODE_WARM="$(grep 'H2DECODE_WARM' "$LOG" | tail -1 || true)"
DECODE_CHECK="$(grep 'H2DECODE_CHECK' "$LOG" | tail -1 || true)"
DECODE_OPS="$(grep 'H2DECODE_OPS' "$LOG" | tail -1 || true)"
DECODE_RESOLVE="$(grep 'H2DECODE_RESOLVE' "$LOG" | tail -1 || true)"
DECODE_CREATE="$(grep 'H2DECODE_CREATE:' "$LOG" | tail -1 || true)"
DECODE_RECORD="$(grep 'H2DECODE_RECORD:' "$LOG" | tail -1 || true)"
DECODE_RECORD_READBACK="$(grep 'H2DECODE_RECORD_READBACK' "$LOG" | tail -1 || true)"
DECODE_SUMMARY="$(grep 'H2DECODE_SUMMARY' "$LOG" | tail -1 || true)"
record "${SUMMARY:-missing summary}"
record "${READBACK:-missing readback}"
record "${DECODE_SETUP:-missing decode setup}"
record "${DECODE_RESOURCES:-missing decode resources}"
record "${DECODE_COLD:-missing decode cold}"
record "${DECODE_WARM:-missing decode warm}"
record "${DECODE_CHECK:-missing decode check}"
record "${DECODE_OPS:-missing decode ops}"
record "${DECODE_RESOLVE:-missing decode resolve}"
record "${DECODE_CREATE:-missing decode create}"
record "${DECODE_RECORD:-missing decode record}"
record "${DECODE_RECORD_READBACK:-missing decode record readback}"
record "${DECODE_SUMMARY:-missing decode summary}"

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
