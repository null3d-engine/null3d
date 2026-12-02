#!/usr/bin/env bash
# Builds the spike app bundle with the pinned Dawn archive: an unsigned
# simulator app by default, or a device app signed with the development team.
#
#   bash build.sh [--simulator|--device]
#
# Device signing uses H2_DEVELOPMENT_TEAM (default 7YJQA645M2),
# H2_SIGN_IDENTITY, H2_PROVISIONING_PROFILE and H2_BUNDLE_ID. Set
# H2_SKIP_SIGN=1 to compile and ad-hoc sign a device build for a link check.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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

DAWN_DIR="$(bash "$ROOT/scripts/fetch-dawn.sh" "$TARGET")"
MIN_IOS="16.0"
if [[ "$TARGET" == "device" ]]; then
  APP="$ROOT/build/H2DawnSpike-device.app"
  SDK="iphoneos"
  TRIPLE="arm64-apple-ios${MIN_IOS}"
else
  APP="$ROOT/build/H2DawnSpike.app"
  SDK="iphonesimulator"
  TRIPLE="$(uname -m)-apple-ios${MIN_IOS}-simulator"
fi

if [[ ! -f "$DAWN_DIR/libwebgpu_dawn.a" || ! -f "$DAWN_DIR/include/webgpu/webgpu.h" ]]; then
  echo "error: the Dawn cache at $DAWN_DIR is incomplete" >&2
  exit 1
fi

SDK_PATH="$(xcrun --sdk "$SDK" --show-sdk-path)"
rm -rf "$APP"
mkdir -p "$APP"

TRACE="$ROOT/build/trace/h2-steady-frame.trace"
BUNDLE="$ROOT/../replay/replay-bench.js"
if [[ -f "$BUNDLE" ]]; then
  node "$ROOT/tools/capture-trace.cjs" >/dev/null
elif [[ ! -f "$TRACE" ]]; then
  echo "error: neither the replay bundle nor a captured trace exists" >&2
  echo "build the bundle first: bun bench/native-h2/tools/build-replay.ts" >&2
  exit 1
fi
node "$ROOT/tools/extract-shaders.cjs" >/dev/null
cp "$TRACE" "$APP/h2-steady-frame.trace"
cp "$ROOT/build/trace/h2-shaders.json" "$APP/h2-shaders.json"

cp "$ROOT/Info.plist" "$APP/Info.plist"
cp "$ROOT/src/triangle.js" "$APP/triangle.js"

xcrun --sdk "$SDK" clang++ \
  -std=c++20 \
  -fobjc-arc \
  -O2 \
  -gline-tables-only \
  -isysroot "$SDK_PATH" \
  -target "$TRIPLE" \
  -I "$DAWN_DIR/include" \
  -Wl,-dead_strip \
  "$ROOT/src/main.mm" \
  "$ROOT/src/AppDelegate.mm" \
  "$ROOT/src/H2DawnRenderer.mm" \
  "$ROOT/src/H2HandleTable.mm" \
  "$ROOT/src/H2PackedDecoder.mm" \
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

if [[ "$TARGET" == "device" && "${H2_SKIP_SIGN:-0}" != "1" ]]; then
  TEAM="${H2_DEVELOPMENT_TEAM:-7YJQA645M2}"
  BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2dawnspike}"
  PROFILE="${H2_PROVISIONING_PROFILE:-}"
  IDENTITY="${H2_SIGN_IDENTITY:-$(security find-identity -v -p codesigning |
    awk -F'"' '/Apple Development/ {print $2; exit}')}"
  if [[ -z "$PROFILE" || ! -f "$PROFILE" ]]; then
    echo "error: device signing needs H2_PROVISIONING_PROFILE" >&2
    echo "use a development profile for $BUNDLE_ID and team $TEAM that includes the iPad" >&2
    echo "or set H2_SKIP_SIGN=1 to only compile and ad-hoc sign the device app" >&2
    exit 1
  fi
  if [[ -z "$IDENTITY" ]]; then
    echo "error: no Apple Development signing identity found; set H2_SIGN_IDENTITY" >&2
    exit 1
  fi
  plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$APP/Info.plist"
  cp "$PROFILE" "$APP/embedded.mobileprovision"
  ENTITLEMENTS="$ROOT/build/H2DawnSpike.entitlements"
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
