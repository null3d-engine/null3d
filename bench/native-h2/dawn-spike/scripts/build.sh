#!/usr/bin/env bash
# Builds the spike app bundle for the iOS simulator with the pinned Dawn
# archive. No Xcode project is involved.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DAWN_DIR="$(bash "$ROOT/scripts/fetch-dawn.sh")"
APP="$ROOT/build/H2DawnSpike.app"
MIN_IOS="16.0"
ARCH="$(uname -m)"

if [[ ! -f "$DAWN_DIR/libwebgpu_dawn.a" || ! -f "$DAWN_DIR/include/webgpu/webgpu.h" ]]; then
  echo "error: the Dawn cache at $DAWN_DIR is incomplete" >&2
  exit 1
fi

SDK_PATH="$(xcrun --sdk iphonesimulator --show-sdk-path)"
rm -rf "$APP"
mkdir -p "$APP"

cp "$ROOT/Info.plist" "$APP/Info.plist"
cp "$ROOT/src/triangle.js" "$APP/triangle.js"

xcrun --sdk iphonesimulator clang++ \
  -std=c++20 \
  -fobjc-arc \
  -O2 \
  -gline-tables-only \
  -isysroot "$SDK_PATH" \
  -target "${ARCH}-apple-ios${MIN_IOS}-simulator" \
  -I "$DAWN_DIR/include" \
  -Wl,-dead_strip \
  "$ROOT/src/main.mm" \
  "$ROOT/src/AppDelegate.mm" \
  "$ROOT/src/H2DawnRenderer.mm" \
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
  -o "$APP/H2DawnSpike"

codesign --force --sign - --timestamp=none "$APP"
echo "$APP"
