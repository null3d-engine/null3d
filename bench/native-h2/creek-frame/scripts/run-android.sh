#!/usr/bin/env bash
# Installs the app on one device, runs it, and copies its pictures, its log and a screenshot out.
#
#   SERIAL=<adb serial> bench/native-h2/creek-frame/scripts/run-android.sh <output folder> [extra am arguments]
#
# With REFERENCE=<file.png> it also judges the run, and its exit code is the verdict. CHANGES is the
# number of shaders that the app may change, which is 1 on an emulator that uses a Mac's GPU.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$1"
shift
PACKAGE="dev.null3d.creekframe"
FILES="/sdcard/Android/data/$PACKAGE/files"
ADB=("${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb" -s "${SERIAL:?name the device}")

mkdir -p "$OUT"
"${ADB[@]}" install -r "$ROOT/android/app/build/outputs/apk/debug/app-debug.apk" > /dev/null
"${ADB[@]}" shell "rm -rf $FILES"
# A slow replay would push its first lines out of a log of the usual size.
"${ADB[@]}" logcat -G 16M
"${ADB[@]}" logcat -c
# A new emulator covers the first full-screen app with a message on how to leave it.
[[ "$SERIAL" == emulator-* ]] &&
  "${ADB[@]}" shell settings put secure immersive_mode_confirmations confirmed
"${ADB[@]}" shell input keyevent KEYCODE_WAKEUP
"${ADB[@]}" shell wm dismiss-keyguard
"${ADB[@]}" shell am start -W -n "$PACKAGE/.MainActivity" "$@" > /dev/null
for _ in $(seq 1 "${WAIT:-300}"); do
  sleep 1
  LOG="$("${ADB[@]}" logcat -d -s CREEK DEBUG AndroidRuntime libc)"
  grep -qE "CREEK_DONE|CREEK_ERROR:|Fatal signal|FATAL EXCEPTION" <<< "$LOG" && break
done
sleep 1
"${ADB[@]}" exec-out screencap -p > "$OUT/screen.png"
"${ADB[@]}" logcat -d -s CREEK DEBUG AndroidRuntime libc > "$OUT/log.txt"
"${ADB[@]}" pull "$FILES/." "$OUT" > /dev/null || true
"${ADB[@]}" shell am force-stop "$PACKAGE"
grep -E "CREEK_(ADAPTER|NEED|LOST|REPAIR|ERROR|RESULT|PICTURE|DONE)|Fatal|FATAL" "$OUT/log.txt" | cut -c32-
if [[ -n "${REFERENCE:-}" ]]; then
  node "$ROOT/../runner/run.mjs" --frame --check-result "$OUT/log.txt" --reference "$REFERENCE" \
    --allow-shader-changes "${CHANGES:-0}"
fi
