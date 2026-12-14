#!/usr/bin/env bash
# Builds the Android app with one or more records in its assets.
#
#   bench/native-h2/creek-frame/scripts/build-android.sh [record folder...]
#
# The app holds no reference picture: compare.mjs judges the picture that the app saves.
#
# Without arguments it packs the record "low" and its copy with a fixed order.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RECORDS="$(cd "$ROOT/../../.." && pwd)/target/native-h2/creek-frame"
MAIN="$ROOT/android/app/src/main"
source "$ROOT/scripts/dawn.sh"

HEADERS="$(dawn_headers)"
[[ -d "$HEADERS/include" ]] && HEADERS="$HEADERS/include"
LIBRARY="$(dawn_archive dawn-android-arm64-v8a.zip 9d6ba71daeb9b10b0209d542a0579bbb55dcf9be88af1792aaa5681b92860b94)"
mkdir -p "$MAIN/jniLibs/arm64-v8a" "$MAIN/cpp/include"
cp "$LIBRARY/arm64-v8a/libwebgpu_dawn.so" "$MAIN/jniLibs/arm64-v8a/"
cp -R "$HEADERS/dawn" "$HEADERS/webgpu" "$MAIN/cpp/include/"

rm -rf "$MAIN/assets"
[[ $# -gt 0 ]] || set -- "$RECORDS/low" "$RECORDS/low-pinned"
for record in "$@"; do
  to="$MAIN/assets/records/$(basename "$record")"
  mkdir -p "$to"
  node "$ROOT/web/passes.mjs" --record "$record"
  cp "$record"/{trace.jsonl,trace-passes.jsonl,blobs.bin,meta.json} "$to/"
done

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
printf 'sdk.dir=%s\n' "$SDK" > "$ROOT/android/local.properties"
APK="$ROOT/android/app/build/outputs/apk/debug/app-debug.apk"
# An update in place leaves gaps in the file, so each build writes a new one.
rm -f "$APK"
"$ROOT/../android/gradlew" -q -p "$ROOT/android" :app:assembleDebug
echo "$APK"
