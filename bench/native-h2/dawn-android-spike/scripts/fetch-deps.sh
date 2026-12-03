#!/usr/bin/env bash
# Fetches the pinned prebuilt Dawn for Android with the Vulkan backend, plus the JavaScriptCore
# engine already used by the H2 Android benchmark, and places both beside the app sources.
set -euo pipefail

VERSION="158.1.0"
TAG="binaries-${VERSION}"
BASE_URL="${H2_DAWN_BASE_URL:-https://github.com/wcandillon/react-native-skia/releases/download}/${TAG}"
CACHE_ROOT="${H2_DAWN_CACHE:-$HOME/Library/Caches/h2-dawn}/${TAG}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${ROOT}/app/src/main"
JNI_LIBS="${APP}/jniLibs/arm64-v8a"
INCLUDE_DIR="${APP}/cpp/include"

LIBRARY_ARCHIVE="dawn-android-arm64-v8a.zip"
LIBRARY_SHA="9d6ba71daeb9b10b0209d542a0579bbb55dcf9be88af1792aaa5681b92860b94"
HEADERS_ARCHIVE="dawn-headers.zip"
HEADERS_SHA="52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6"

mkdir -p "$CACHE_ROOT"

hash_of() {
  shasum -a 256 "$1" | cut -d ' ' -f 1
}

fetch_verified() {
  local name="$1" expected="$2" path="$CACHE_ROOT/$1"
  if [[ -f "$path" ]] && [[ "$(hash_of "$path")" == "$expected" ]]; then
    return
  fi
  echo "note: downloading $name ($VERSION)" >&2
  curl --fail --location --silent --show-error --retry 2 --max-time 300 \
    --output "$path.download" "$BASE_URL/$name"
  local actual
  actual="$(hash_of "$path.download")"
  if [[ "$actual" != "$expected" ]]; then
    rm -f "$path.download"
    echo "error: SHA-256 mismatch for $name: expected $expected, got $actual" >&2
    exit 1
  fi
  mv "$path.download" "$path"
}

fetch_verified "$LIBRARY_ARCHIVE" "$LIBRARY_SHA"
fetch_verified "$HEADERS_ARCHIVE" "$HEADERS_SHA"

EXTRACTED="$CACHE_ROOT/extracted-android"
MARKER="$EXTRACTED/.verified"
EXPECTED="${LIBRARY_SHA}:${HEADERS_SHA}"
if [[ ! -f "$MARKER" ]] || [[ "$(cat "$MARKER")" != "$EXPECTED" ]] ||
   [[ ! -f "$EXTRACTED/arm64-v8a/libwebgpu_dawn.so" ]] ||
   [[ ! -f "$EXTRACTED/include/dawn/webgpu.h" ]]; then
  rm -rf "$EXTRACTED"
  mkdir -p "$EXTRACTED"
  unzip -q "$CACHE_ROOT/$LIBRARY_ARCHIVE" -d "$EXTRACTED"
  unzip -q "$CACHE_ROOT/$HEADERS_ARCHIVE" -d "$EXTRACTED"
  printf '%s\n' "$EXPECTED" > "$MARKER"
fi

mkdir -p "$JNI_LIBS" "$INCLUDE_DIR"
cp "$EXTRACTED/arm64-v8a/libwebgpu_dawn.so" "$JNI_LIBS/libwebgpu_dawn.so"
cp -R "$EXTRACTED/include/dawn" "$EXTRACTED/include/webgpu" "$INCLUDE_DIR/"

echo "Dawn:"
echo "  archive  $LIBRARY_ARCHIVE sha256 $LIBRARY_SHA"
echo "  headers  $HEADERS_ARCHIVE sha256 $HEADERS_SHA"
echo "  library  sha256 $(hash_of "$JNI_LIBS/libwebgpu_dawn.so")"

# JavaScriptCore comes from the benchmark's pinned jsc-android package. Reuse it instead of
# fetching a second engine.
if [[ ! -f "${JNI_LIBS}/libjsc.so" ]] || [[ ! -d "${INCLUDE_DIR}/JavaScriptCore" ]]; then
  echo "note: fetching JavaScriptCore with the benchmark's script" >&2
  bash "${ROOT}/../android/scripts/fetch-jsc.sh"
  cp "${ROOT}/../android/app/src/main/jniLibs/arm64-v8a/libjsc.so" "${JNI_LIBS}/libjsc.so"
  rm -rf "${INCLUDE_DIR}/JavaScriptCore"
  cp -R "${ROOT}/../android/app/src/main/cpp/include/JavaScriptCore" \
    "${INCLUDE_DIR}/JavaScriptCore"
fi

echo "JavaScriptCore:"
echo "  library  sha256 $(hash_of "${JNI_LIBS}/libjsc.so")"
