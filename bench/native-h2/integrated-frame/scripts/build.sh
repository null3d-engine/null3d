#!/usr/bin/env bash
# Builds the integrated-frame bundle and the simulator app. It reuses the pinned Dawn archive and
# the earlier spike's decoder and handle table; only the bridge and host are new.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "$ROOT/.." && pwd)"
DAWN_SPIKE="$SPIKE/dawn-spike"
MIN_IOS="16.0"
APP="$ROOT/build/H2IntegratedFrame.app"
SDK="iphonesimulator"
TRIPLE="$(uname -m)-apple-ios${MIN_IOS}-simulator"

DAWN_DIR="$(bash "$DAWN_SPIKE/scripts/fetch-dawn.sh" simulator)"
if [[ ! -f "$DAWN_DIR/libwebgpu_dawn.a" || ! -f "$DAWN_DIR/include/webgpu/webgpu.h" ]]; then
  echo "error: the Dawn cache at $DAWN_DIR is incomplete" >&2
  exit 1
fi

SDK_PATH="$(xcrun --sdk "$SDK" --show-sdk-path)"
rm -rf "$APP"
mkdir -p "$APP" "$ROOT/build"

BUNDLE="$ROOT/integrated-frame.js"
bun "$SPIKE/tools/build-integrated-frame.ts"
node "$DAWN_SPIKE/tools/extract-shaders.cjs" --out "$ROOT/build/h2-shaders.json" >/dev/null

cp "$BUNDLE" "$APP/integrated-frame.js"
cp "$ROOT/build/h2-shaders.json" "$APP/h2-shaders.json"
cp "$ROOT/Info.plist" "$APP/Info.plist"

xcrun --sdk "$SDK" clang++ \
  -std=c++20 \
  -fobjc-arc \
  -O2 \
  -gline-tables-only \
  -isysroot "$SDK_PATH" \
  -target "$TRIPLE" \
  -I "$DAWN_DIR/include" \
  -I "$DAWN_SPIKE/src" \
  -Wl,-dead_strip \
  "$ROOT/native/main.mm" \
  "$ROOT/native/AppDelegate.mm" \
  "$ROOT/native/H2IntegratedHost.mm" \
  "$DAWN_SPIKE/src/H2HandleTable.mm" \
  "$DAWN_SPIKE/src/H2PackedDecoder.mm" \
  "$DAWN_DIR/libwebgpu_dawn.a" \
  -framework UIKit \
  -framework Foundation \
  -framework QuartzCore \
  -framework Metal \
  -framework JavaScriptCore \
  -framework CoreGraphics \
  -framework IOSurface \
  -framework CoreVideo \
  -lc++ \
  -o "$APP/H2IntegratedFrame"

codesign --force --sign - --timestamp=none "$APP"
echo "$APP"
