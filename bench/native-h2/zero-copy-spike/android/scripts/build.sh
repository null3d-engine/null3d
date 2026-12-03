#!/usr/bin/env bash
# Builds the harness, places the pinned JavaScriptCore library and headers, and builds the debug
# APK with the benchmark's Gradle wrapper.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "${ROOT}/.." && pwd)"
JSC_LIB="${ROOT}/app/src/main/jniLibs/arm64-v8a/libjsc.so"
JSC_HEADERS="${ROOT}/app/src/main/cpp/include/JavaScriptCore"

bun "${SPIKE}/tools/build-harness.ts"
mkdir -p "${ROOT}/app/src/main/assets"
cp "${SPIKE}/js/harness.js" "${ROOT}/app/src/main/assets/harness.js"

if [[ ! -f "${JSC_LIB}" || ! -d "${JSC_HEADERS}" ]]; then
	SIBLING="${ROOT}/../../android/app/src/main"
	if [[ -f "${SIBLING}/jniLibs/arm64-v8a/libjsc.so" && -d "${SIBLING}/cpp/include/JavaScriptCore" ]]; then
		mkdir -p "$(dirname "${JSC_LIB}")" "${JSC_HEADERS}"
		cp "${SIBLING}/jniLibs/arm64-v8a/libjsc.so" "${JSC_LIB}"
		cp "${SIBLING}"/cpp/include/JavaScriptCore/*.h "${JSC_HEADERS}/"
	else
		bash "${ROOT}/scripts/fetch-jsc.sh"
	fi
fi

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
if [[ ! -f "${ROOT}/local.properties" ]]; then
	printf 'sdk.dir=%s\n' "${SDK}" > "${ROOT}/local.properties"
fi

"${ROOT}/../../android/gradlew" -p "${ROOT}" :app:assembleDebug

echo "APK: ${ROOT}/app/build/outputs/apk/debug/app-debug.apk"
