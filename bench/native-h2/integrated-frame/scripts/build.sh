#!/usr/bin/env bash
# Builds the integrated-frame bundle and the app. It reuses the pinned Dawn archive and the earlier
# spike's decoder and handle table; only the bridge and host are new.
#
#   bash build.sh [--simulator|--device]
#
# The device target uses the same signing path as the Dawn spike: H2_DEVELOPMENT_TEAM,
# H2_SIGN_IDENTITY and H2_PROVISIONING_PROFILE, with H2_BUNDLE_ID for the app's identifier.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "$ROOT/.." && pwd)"
DAWN_SPIKE="$SPIKE/dawn-spike"
MIN_IOS="16.0"
TARGET="${H2_TARGET:-simulator}"
for argument in "$@"; do
  case "$argument" in
    --device) TARGET=device ;;
    --simulator) TARGET=simulator ;;
    *) echo "error: unknown argument '$argument'" >&2; exit 1 ;;
  esac
done
if [[ "$TARGET" != "simulator" && "$TARGET" != "device" ]]; then
  echo "error: unknown target '$TARGET'" >&2
  exit 1
fi

if [[ "$TARGET" == "device" ]]; then
  DAWN_DIR="$(bash "$DAWN_SPIKE/scripts/fetch-dawn.sh" device)"
  APP="$ROOT/build/H2IntegratedFrame-device.app"
  SDK="iphoneos"
  TRIPLE="arm64-apple-ios${MIN_IOS}"
else
  DAWN_DIR="$(bash "$DAWN_SPIKE/scripts/fetch-dawn.sh" simulator)"
  APP="$ROOT/build/H2IntegratedFrame.app"
  SDK="iphonesimulator"
  TRIPLE="$(uname -m)-apple-ios${MIN_IOS}-simulator"
fi

if [[ ! -f "$DAWN_DIR/libwebgpu_dawn.a" || ! -f "$DAWN_DIR/include/webgpu/webgpu.h" ]]; then
  echo "error: the Dawn cache at $DAWN_DIR is incomplete" >&2
  exit 1
fi

SDK_PATH="$(xcrun --sdk "$SDK" --show-sdk-path)"
rm -rf "$APP"
mkdir -p "$APP" "$ROOT/build"

bun "$SPIKE/tools/build-integrated-frame.ts" >/dev/null
node "$DAWN_SPIKE/tools/extract-shaders.cjs" --out "$ROOT/build/h2-shaders.json" >/dev/null

cp "$ROOT/integrated-frame.js" "$APP/integrated-frame.js"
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

if [[ "$TARGET" == "device" && "${H2_SKIP_SIGN:-0}" != "1" ]]; then
  TEAM="${H2_DEVELOPMENT_TEAM:-7YJQA645M2}"
  BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2integratedframe}"
  PROFILE="${H2_PROVISIONING_PROFILE:-}"
  if [[ -z "$PROFILE" && -f "$DAWN_SPIKE/build/H2DawnSpike-device.app/embedded.mobileprovision" ]]; then
    # The Dawn spike's signed device app carries the team wildcard profile. Reuse it for this app.
    PROFILE="$DAWN_SPIKE/build/H2DawnSpike-device.app/embedded.mobileprovision"
  fi
  IDENTITY="${H2_SIGN_IDENTITY:-$(security find-identity -v -p codesigning |
    awk -F'"' '/Apple Development/ {print $2; exit}')}"
  if [[ -z "$PROFILE" || ! -f "$PROFILE" ]]; then
    echo "error: device signing needs H2_PROVISIONING_PROFILE" >&2
    echo "use a development profile for $BUNDLE_ID and team $TEAM that includes the iPad" >&2
    exit 1
  fi
  if [[ -z "$IDENTITY" ]]; then
    echo "error: no Apple Development signing identity found; set H2_SIGN_IDENTITY" >&2
    exit 1
  fi
  plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$APP/Info.plist"
  # A device run is interpreted and slower, so it keeps at least 100 measured frames and a
  # shorter warm-up. The simulator keeps the plist's 300/30/30.
  plutil -replace H2Frames -integer "${H2_FRAMES:-40}" "$APP/Info.plist"
  plutil -replace H2Warmup -integer "${H2_WARMUP:-10}" "$APP/Info.plist"
  plutil -replace H2DecodeFrames -integer "${H2_DECODE_FRAMES:-10}" "$APP/Info.plist"
  # The device driver retains about 21 MB for each submitted frame, so each frame is drained.
  plutil -replace H2DrainEvery -integer "${H2_DRAIN_EVERY:-1}" "$APP/Info.plist"
  cp "$PROFILE" "$APP/embedded.mobileprovision"
  ENTITLEMENTS="$ROOT/build/H2IntegratedFrame.entitlements"
  cat > "$ENTITLEMENTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>application-identifier</key>
  <string>$TEAM.$BUNDLE_ID</string>
  <key>com.apple.developer.team-identifier</key>
  <string>$TEAM</string>
  <key>keychain-access-groups</key>
  <array>
    <string>$TEAM.*</string>
  </array>
  <key>get-task-allow</key>
  <true/>
</dict>
</plist>
PLIST
  codesign --force --sign "$IDENTITY" --timestamp=none \
    --entitlements "$ENTITLEMENTS" "$APP"
  echo "team=$TEAM bundle=$BUNDLE_ID identity=$IDENTITY" >&2
else
  codesign --force --sign - --timestamp=none "$APP"
fi
echo "$APP"
