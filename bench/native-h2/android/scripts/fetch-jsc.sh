#!/usr/bin/env bash
# Fetches the JavaScriptCore Android build from the jsc-android npm package and places the
# arm64 engine library and the C headers beside the app sources.
set -euo pipefail

VERSION="294992.0.0"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${ROOT}/app/src/main"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

URL="https://registry.npmjs.org/jsc-android/-/jsc-android-${VERSION}.tgz"

echo "Downloading ${URL}"
curl -fsSL "${URL}" -o "${TMP}/jsc-android.tgz"
tar -xzf "${TMP}/jsc-android.tgz" -C "${TMP}"

if [ -d "${TMP}/package/dist/org/webkit/android-jsc" ]; then
    AAR="$(find "${TMP}/package/dist/org/webkit/android-jsc" -name 'android-jsc-r*.aar' | head -n 1)"
else
    AAR="$(find "${TMP}/package/dist/org/webkit/android-jsc-intl" -name 'android-jsc-intl-r*.aar' | head -n 1)"
fi
if [ -z "${AAR}" ]; then
    echo "No android-jsc AAR inside the package" >&2
    exit 1
fi

mkdir -p "${DEST}/jniLibs/arm64-v8a" "${DEST}/cpp/include/JavaScriptCore"
unzip -p "${AAR}" "jni/arm64-v8a/libjsc.so" > "${DEST}/jniLibs/arm64-v8a/libjsc.so"
cp "${TMP}"/package/dist/include/*.h "${DEST}/cpp/include/JavaScriptCore/"

echo "Wrote ${DEST}/jniLibs/arm64-v8a/libjsc.so"
echo "Wrote headers to ${DEST}/cpp/include/JavaScriptCore"
