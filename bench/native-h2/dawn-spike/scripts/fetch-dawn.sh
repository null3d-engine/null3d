#!/usr/bin/env bash
# Fetches and verifies the pinned prebuilt Dawn for the iOS simulator or a
# connected Apple device. The archives are the ones react-native-webgpu
# publishes for its iOS builds.
#
#   bash fetch-dawn.sh [simulator|device]
set -euo pipefail

TARGET="${1:-${H2_DAWN_TARGET:-simulator}}"
VERSION="158.1.0"
TAG="binaries-${VERSION}"
BASE_URL="${H2_DAWN_BASE_URL:-https://github.com/wcandillon/react-native-skia/releases/download}/${TAG}"
CACHE_ROOT="${H2_DAWN_CACHE:-$HOME/Library/Caches/h2-dawn}/${TAG}"
HEADERS_ARCHIVE="dawn-headers.zip"
HEADERS_SHA="52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6"
case "$TARGET" in
  simulator)
    LIBRARY_ARCHIVE="dawn-apple-iphonesimulator.zip"
    LIBRARY_SHA="6dbd06127709c7bc2f291f624943386642c86507a10c51f978ccacbacd8b2073"
    EXTRACTED="$CACHE_ROOT/extracted"
    ;;
  device)
    LIBRARY_ARCHIVE="dawn-apple-iphoneos.zip"
    LIBRARY_SHA="02447594afe473f138e8af0bca7797da5065cb47fd386e9b865e8979b8f56323"
    EXTRACTED="$CACHE_ROOT/extracted-device"
    ;;
  *)
    echo "error: unknown Dawn target '$TARGET' (use simulator or device)" >&2
    exit 1
    ;;
esac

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
