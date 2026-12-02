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
"${ADB[@]}" shell am start -W -n "${PACKAGE}/.MainActivity" >/dev/null

for _ in $(seq 1 60); do
  sleep 0.5
  LOG="$("${ADB[@]}" logcat -d -s H2DAWN:I 2>/dev/null || true)"
  if grep -q "H2DAWN_READBACK:" <<<"$LOG"; then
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
"${ADB[@]}" logcat -d -s H2DAWN:I > "$EVIDENCE/logcat.txt" || true

echo
grep -E "H2DAWN_(ADAPTER|SURFACE|SETUP|READBACK|SUMMARY|ERROR|FRAME_ERROR)" \
  "$EVIDENCE/logcat.txt" || true

if [[ -f "$EVIDENCE/readback.ppm" ]] && grep -q "H2DAWN_READBACK:.* ok=1" "$EVIDENCE/logcat.txt"; then
  echo "PASS: the readback shows the orange and cyan triangle corners"
else
  echo "FAIL: no readback proof (see $EVIDENCE)" >&2
  exit 1
fi
