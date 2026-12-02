#!/usr/bin/env bash
# Installs and runs the signed integrated-frame app on the attached iPad, in several short
# sessions, and pools their measured frames. The iPad driver retains about 21 MB for every submitted
# frame, so a single long run is killed by the system; each session starts a fresh app process.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/build/H2IntegratedFrame-device.app"
DEVICE="${H2_DEVICE:-${H2_DEVICE_UDID:-00008027-000639021E07002E}}"
BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2integratedframe}"
EVIDENCE="$ROOT/build/device-evidence"
FRAMES="${H2_FRAMES:-40}"
WARMUP="${H2_WARMUP:-10}"
DECODE_FRAMES="${H2_DECODE_FRAMES:-10}"
SESSIONS="${H2_DEVICE_SESSIONS:-3}"
SESSION_SECONDS="${H2_SESSION_SECONDS:-60}"

if [[ "${1:-}" == "--build" || ! -d "$APP" ]]; then
  H2_FRAMES="$FRAMES" H2_WARMUP="$WARMUP" H2_DECODE_FRAMES="$DECODE_FRAMES" \
    bash "$ROOT/scripts/build.sh" --device >/dev/null
fi

if [[ ! -d "$APP" ]]; then
  echo "error: the device app is missing; build it with:" >&2
  echo "  H2_FRAMES=$FRAMES H2_WARMUP=$WARMUP H2_DECODE_FRAMES=$DECODE_FRAMES \\" >&2
  echo "    bash $ROOT/scripts/build.sh --device" >&2
  exit 1
fi

rm -rf "$EVIDENCE"
mkdir -p "$EVIDENCE"

xcrun devicectl device install app --device "$DEVICE" "$APP" >/dev/null

for ((session = 1; session <= SESSIONS; session++)); do
  echo "session $session of $SESSIONS" >&2
  xcrun devicectl device process launch --terminate-existing --device "$DEVICE" "$BUNDLE_ID" >/dev/null
  result="$EVIDENCE/session-$session.json"
  found=0
  for ((second = 0; second < SESSION_SECONDS; second++)); do
    if xcrun devicectl device copy from --device "$DEVICE" \
      --domain-type appDataContainer --domain-identifier "$BUNDLE_ID" \
      --source "Documents/h2-integrated-frame.json" --destination "$result" >/dev/null 2>&1; then
      found=1
      break
    fi
    sleep 1
  done
  if [[ "$found" != "1" ]]; then
    echo "error: session $session produced no result within $SESSION_SECONDS s" >&2
  fi
  if [[ "$session" == "$SESSIONS" ]]; then
    for file in h2-integrated-frame.txt h2-integrated-native.json; do
      xcrun devicectl device copy from --device "$DEVICE" \
        --domain-type appDataContainer --domain-identifier "$BUNDLE_ID" \
        --source "Documents/$file" --destination "$EVIDENCE/$file" >/dev/null 2>&1 || true
    done
  fi
  pid="$(xcrun devicectl device info processes --device "$DEVICE" 2>/dev/null |
    awk '/H2IntegratedFrame/ {print $1; exit}')"
  if [[ -n "$pid" ]]; then
    xcrun devicectl device process terminate --device "$DEVICE" --pid "$pid" >/dev/null 2>&1 || true
  fi
done

if ! compgen -G "$EVIDENCE/session-*.json" >/dev/null; then
  echo "error: no session results were copied from the device" >&2
  exit 1
fi
node "$ROOT/scripts/merge-sessions.mjs" "$EVIDENCE"/session-*.json \
  > "$EVIDENCE/h2-integrated-frame.json"

LOG="$EVIDENCE/h2-integrated-frame.txt"
RESULT="$EVIDENCE/result.txt"
FAILURES=0
record() { printf '%s\n' "$1" | tee -a "$RESULT"; }
fail_check() {
  record "FAIL: $1"
  FAILURES=$((FAILURES + 1))
}

: > "$RESULT"
record "device=$DEVICE"
record "app=$APP"
record "sessions=$SESSIONS framesPerSession=$FRAMES warmup=$WARMUP decodeFrames=$DECODE_FRAMES"

if [[ -f "$LOG" ]]; then
  grep -q 'H2INTEGRATED_READY' "$LOG" || fail_check "the host did not become ready"
  grep -q 'H2INTEGRATED_RESULT' "$LOG" || fail_check "the bundle did not return a result"
fi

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
const p = r.phases;
const line = [
  `sessions=${r.sessions}`,
  `frames=${r.frames}`,
  `sceneMs=${p.scene.median.toFixed(3)}/${p.scene.p95.toFixed(3)}`,
  `replayMs=${p.replayEngine.median.toFixed(3)}/${p.replayEngine.p95.toFixed(3)}`,
  `decodeMs=${p.decodeOnly.median.toFixed(3)}/${p.decodeOnly.p95.toFixed(3)}`,
  `recordMs=${p.record.median.toFixed(3)}/${p.record.p95.toFixed(3)}`,
  `submitMs=${p.submit.median.toFixed(3)}/${p.submit.p95.toFixed(3)}`,
  `frameMs=${p.frame.median.toFixed(3)}/${p.frame.p95.toFixed(3)}`,
  `gpuWaitFrameMs=${r.gpuWaitPerFrame.toFixed(3)}`,
  `callsPerFrame=${r.bridge.callsPerFrame.toFixed(1)}`,
  `problems=${problems.length}`,
].join(" ");
console.log(problems.length === 0 ? `OK ${line}` : `PROBLEMS ${problems.join("; ")} ${line}`);
process.exit(problems.length === 0 ? 0 : 1);
' "$EVIDENCE/h2-integrated-frame.json" 2>&1)" || fail_check "the merged result did not pass its checks"
record "$CHECK"

if [[ -f "$LOG" ]]; then
  grep -E 'H2INTEGRATED_(START|RESULT|SUMMARY)' "$LOG" | sed 's/^/log: /' | tee -a "$RESULT" >/dev/null
fi

if [[ "$FAILURES" -ne 0 ]]; then
  record "result=FAILED ($FAILURES checks)"
  exit 1
fi
record "result=PASS"
echo "PASS: device evidence in $EVIDENCE"
