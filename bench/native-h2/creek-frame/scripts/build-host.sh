#!/usr/bin/env bash
# Builds the replay as a Mac program, at target/native-h2/creek-frame/creek-frame.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/../../../target/native-h2/creek-frame"
source "$ROOT/scripts/dawn.sh"
HEADERS="$(dawn_headers)"
LIBRARY="$(dawn_archive dawn-apple-macos.zip 79f72607b6793e299fa6668c3c589f96f90f581b28a7782b6688239607facb9b)"
mkdir -p "$OUT"
[[ -d "$HEADERS/include" ]] && HEADERS="$HEADERS/include"

clang++ -std=c++20 -O2 -Wall -Wextra -I "$HEADERS" -I "$ROOT/native" \
  "$ROOT"/native/*.cpp "$ROOT"/native/host/main.cpp "$LIBRARY/libwebgpu_dawn.a" \
  -framework Metal -framework QuartzCore -framework IOSurface -framework IOKit \
  -framework Foundation -framework CoreGraphics -framework Cocoa \
  -o "$OUT/creek-frame"
echo "built $OUT/creek-frame"
