#!/usr/bin/env bash
# Installs and launches the spike, waits for the readback, saves a screenshot, the app evidence,
# the readback pixels and the matching log, and fails when the triangle is not proven.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK="${ROOT}/app/build/outputs/apk/debug/app-debug.apk"
PACKAGE="dev.null3d.h2dawnspike"
EVIDENCE="${ROOT}/build/evidence"

if [[ ! -f "$APK" ]]; then
  bash "${ROOT}/scripts/build.sh"
fi

if [[ -n "${SERIAL:-}" ]]; then
  TARGET="$SERIAL"
elif adb devices | awk 'NR > 1 && $1 == "R3CX50GPLMR" && $2 == "device" { found = 1 } END { exit !found }'; then
  TARGET="R3CX50GPLMR"
else
  TARGET="$(adb devices | awk 'NR>1 && $2 == "device" {print $1; exit}')"
fi
if [[ -z "${TARGET:-}" ]]; then
  echo "error: no Android device or emulator is attached" >&2
  exit 1
fi

ADB=(adb -s "$TARGET")
mkdir -p "$EVIDENCE"

echo "device: $TARGET"
"${ADB[@]}" install -r "$APK" >/dev/null
"${ADB[@]}" logcat -c
"${ADB[@]}" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
"${ADB[@]}" shell wm dismiss-keyguard >/dev/null 2>&1 || true
START_ARGS=""
if [[ "${OPTIMIZE:-0}" == "1" ]]; then START_ARGS+=" --ez optimize true"; fi
if [[ "${ANALYSIS:-0}" == "1" ]]; then START_ARGS+=" --ez analysis true"; fi
if [[ "${BUNDLES:-0}" == "1" ]]; then START_ARGS+=" --ez bundles true"; fi
"${ADB[@]}" shell am start -W -n "${PACKAGE}/.MainActivity" $START_ARGS >/dev/null

for _ in $(seq 1 360); do
  sleep 0.5
  LOG="$("${ADB[@]}" logcat -d -s H2DAWN:I 2>/dev/null || true)"
  if grep -q "H2DAWN_READBACK:" <<<"$LOG" && grep -q "H2DECODE_SUMMARY:" <<<"$LOG"; then
    break
  fi
  if grep -q "H2DAWN_ERROR: setup failed" <<<"$LOG"; then
    break
  fi
done

sleep 1
"${ADB[@]}" exec-out screencap -p > "$EVIDENCE/triangle.png"
REMOTE="/sdcard/Android/data/${PACKAGE}/files"
"${ADB[@]}" pull "${REMOTE}/h2-dawn-android.txt" "$EVIDENCE/app-log.txt" >/dev/null 2>&1 || true
"${ADB[@]}" pull "${REMOTE}/readback.ppm" "$EVIDENCE/readback.ppm" >/dev/null 2>&1 || true

# Leave the activity cleanly so the renderer writes its summary.
"${ADB[@]}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 1
"${ADB[@]}" pull "${REMOTE}/h2-dawn-android.txt" "$EVIDENCE/app-log.txt" >/dev/null 2>&1 || true
"${ADB[@]}" logcat -d -s H2DAWN:I libc:F DEBUG:F AndroidRuntime:E scudo:E > "$EVIDENCE/logcat.txt" || true
"${ADB[@]}" shell am force-stop "$PACKAGE" >/dev/null 2>&1 || true

echo
grep -E "H2DAWN_(ADAPTER|SURFACE|SETUP|READBACK|SUMMARY|ERROR|FRAME_ERROR)|H2DECODE_(TRACE|SETUP|RESOURCES|CREATE|WARM|OPS|PHASES|ANALYSIS|RECORD|UPLOADS|READBACK|JS|SUMMARY|ERROR)" \
  "$EVIDENCE/logcat.txt" || true

triangle=0
grep -q "H2DAWN_READBACK:.* ok=1" "$EVIDENCE/logcat.txt" && triangle=1
decode=0
grep -q "H2DECODE_SUMMARY: ok=1" "$EVIDENCE/logcat.txt" && decode=1
crash=0
grep -qE "Fatal signal|Scudo ERROR" "$EVIDENCE/logcat.txt" && crash=1

if [[ "$triangle" == 1 && "$decode" == 1 && "$crash" == 0 ]]; then
  echo "PASS: the triangle and the recorded steady frame both read back"
  exit 0
fi
echo "FAIL: triangle=$triangle decode=$decode crash=$crash (see $EVIDENCE)" >&2
exit 1
