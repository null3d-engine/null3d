#!/usr/bin/env bash
# Builds, installs and runs the integrated frame on the iOS simulator, then copies its result and
# log out of the app container. Exits non-zero when a check fails.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/build/H2IntegratedFrame.app"
EVIDENCE="$ROOT/build/evidence"
BUNDLE_ID="com.hiddentao.h2integratedframe"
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

sleep 12

rm -rf "$EVIDENCE"
mkdir -p "$EVIDENCE"
xcrun simctl io "$UDID" screenshot "$EVIDENCE/screen.png" >/dev/null
DATA_DIR="$(xcrun simctl get_app_container "$UDID" "$BUNDLE_ID" data)"
cp "$DATA_DIR/Documents/h2-integrated-frame.txt" "$EVIDENCE/app-log.txt" 2>/dev/null || true
cp "$DATA_DIR/Documents/h2-integrated-frame.json" "$EVIDENCE/h2-integrated-frame.json" 2>/dev/null || true
cp "$DATA_DIR/Documents/h2-integrated-native.json" "$EVIDENCE/h2-integrated-native.json" 2>/dev/null || true
if [[ -f "$EVIDENCE/h2-integrated-frame.json" ]]; then
  mkdir -p "$ROOT/build/runs"
  cp "$EVIDENCE/h2-integrated-frame.json" \
     "$ROOT/build/runs/h2-integrated-frame-$(date +%Y%m%d-%H%M%S).json"
fi
xcrun simctl terminate "$UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true

LOG="$EVIDENCE/app-log.txt"
RESULT="$EVIDENCE/result.txt"
FAILURES=0
record() { printf '%s\n' "$1" | tee -a "$RESULT"; }
fail_check() {
  record "FAIL: $1"
  FAILURES=$((FAILURES + 1))
}

: > "$RESULT"
record "device=$DEVICE_NAME ($UDID)"
record "app=$APP"

if [[ ! -f "$LOG" ]]; then
  fail_check "the app log is missing"
else
  grep -q 'H2INTEGRATED_READY' "$LOG" || fail_check "the host did not become ready"
  grep -q 'H2INTEGRATED_RESULT' "$LOG" || fail_check "the bundle did not return a result"
  grep -q 'H2INTEGRATED_SUMMARY: .*validationErrors=0 deviceLost=0' "$LOG" || fail_check "Dawn reported an error"
fi

if [[ ! -f "$EVIDENCE/h2-integrated-frame.json" ]]; then
  fail_check "the result JSON is missing"
else
  CHECK="$(node -e '
const fs = require("node:fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const n = r.native || {};
const problems = [];
if (!(r.frames >= 100)) problems.push(`measured ${r.frames} frames, expected at least 100`);
if (!r.checks || r.checks.complete !== true) problems.push("the loop did not complete");
if (Math.abs(r.engine.drawCallsPerFrame - 614) > 0.01) problems.push(`draws ${r.engine.drawCallsPerFrame}`);
if (Math.abs(r.engine.dispatchesPerFrame - 4) > 0.01) problems.push(`dispatches ${r.engine.dispatchesPerFrame}`);
if (Math.abs(n.drawsPerFrame - 614) > 0.01) problems.push(`native draws ${n.drawsPerFrame}`);
if (Math.abs(n.dispatchesPerFrame - 4) > 0.01) problems.push(`native dispatches ${n.dispatchesPerFrame}`);
if (n.validationErrors !== 0) problems.push(`validation errors ${n.validationErrors}`);
if (n.recordErrors !== 0) problems.push(`record errors ${n.recordErrors}`);
if (n.word0Errors !== 0 || n.payloadErrors !== 0 || n.unknownOps !== 0 || n.handleErrors !== 0)
  problems.push("decode contract errors");
const line = [
  `frames=${r.frames}`,
  `sceneMs=${r.phases.scene.median.toFixed(3)}/${r.phases.scene.p95.toFixed(3)}`,
  `replayMs=${r.phases.replay.median.toFixed(3)}/${r.phases.replay.p95.toFixed(3)}`,
  `decodeMs=${r.phases.decode.median.toFixed(3)}/${r.phases.decode.p95.toFixed(3)}`,
  `submitMs=${r.phases.submit.median.toFixed(3)}/${r.phases.submit.p95.toFixed(3)}`,
  `frameMs=${r.phases.frame.median.toFixed(3)}/${r.phases.frame.p95.toFixed(3)}`,
  `callsPerFrame=${r.bridge.callsPerFrame.toFixed(1)}`,
  `nativeDraws=${n.drawsPerFrame}`,
  `problems=${problems.length}`,
].join(" ");
console.log(problems.length === 0 ? `OK ${line}` : `PROBLEMS ${problems.join("; ")} ${line}`);
process.exit(problems.length === 0 ? 0 : 1);
' "$EVIDENCE/h2-integrated-frame.json" 2>&1)" || fail_check "the result JSON did not pass its checks"
  record "$CHECK"
fi

if [[ -f "$LOG" ]]; then
  grep -E 'H2INTEGRATED_(READY|RESULT|SUMMARY)' "$LOG" | sed 's/^/log: /' | tee -a "$RESULT" >/dev/null
fi

if [[ "$FAILURES" -ne 0 ]]; then
  record "result=FAILED ($FAILURES checks)"
  exit 1
fi
record "result=PASS"
echo "PASS: integrated frame recorded and submitted. Evidence in $EVIDENCE"
