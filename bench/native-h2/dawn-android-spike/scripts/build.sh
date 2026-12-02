#!/usr/bin/env bash
# Fetches the pinned Dawn and JavaScriptCore libraries, then builds the debug APK.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

bash "${ROOT}/scripts/fetch-deps.sh"
bash "${ROOT}/scripts/prepare-assets.sh"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
if [[ ! -f "${ROOT}/local.properties" ]]; then
  printf 'sdk.dir=%s\n' "$SDK" > "${ROOT}/local.properties"
fi

"${ROOT}/../android/gradlew" -p "$ROOT" :app:assembleDebug

echo "APK: ${ROOT}/app/build/outputs/apk/debug/app-debug.apk"
