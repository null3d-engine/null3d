#!/usr/bin/env bash
# Fetches and verifies the pinned prebuilt Dawn for the iOS simulator. The
# archive is the one react-native-webgpu publishes for its iOS builds.
set -euo pipefail

VERSION="158.1.0"
TAG="binaries-${VERSION}"
BASE_URL="${H2_DAWN_BASE_URL:-https://github.com/wcandillon/react-native-skia/releases/download}/${TAG}"
CACHE_ROOT="${H2_DAWN_CACHE:-$HOME/Library/Caches/h2-dawn}/${TAG}"
LIBRARY_ARCHIVE="dawn-apple-iphonesimulator.zip"
LIBRARY_SHA="6dbd06127709c7bc2f291f624943386642c86507a10c51f978ccacbacd8b2073"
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

EXTRACTED="$CACHE_ROOT/extracted"
MARKER="$EXTRACTED/.verified"
EXPECTED="${LIBRARY_SHA}:${HEADERS_SHA}"
if [[ ! -f "$MARKER" ]] || [[ "$(cat "$MARKER")" != "$EXPECTED" ]] ||
   [[ ! -f "$EXTRACTED/libwebgpu_dawn.a" ]] || [[ ! -f "$EXTRACTED/include/webgpu/webgpu.h" ]]; then
  rm -rf "$EXTRACTED"
  mkdir -p "$EXTRACTED"
  unzip -q "$CACHE_ROOT/$LIBRARY_ARCHIVE" -d "$EXTRACTED"
  unzip -q "$CACHE_ROOT/$HEADERS_ARCHIVE" -d "$EXTRACTED"
  printf '%s\n' "$EXPECTED" > "$MARKER"
fi

echo "$EXTRACTED"
