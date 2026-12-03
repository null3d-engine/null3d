#!/usr/bin/env bash
# Builds the app for the simulator, installs it, launches it and prints the
# result line from the log. Simulator JavaScriptCore uses the host JIT, so
# this is a smoke test, not the iPhone measurement.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

DEVICE_NAME="${H2_SIM_DEVICE:-iPhone 17}"

xcodebuild \
    -project H2Bench.xcodeproj \
    -scheme H2Bench \
    -configuration Release \
    -sdk iphonesimulator \
    -destination "platform=iOS Simulator,name=$DEVICE_NAME" \
    -derivedDataPath build/sim \
    CODE_SIGNING_ALLOWED=NO \
    build

UDID=$(xcrun simctl list devices available -j | python3 -I -c '
import json
import sys

name = sys.argv[1]
devices = json.load(sys.stdin)["devices"]
for runtime in devices.values():
    for device in runtime:
        if device.get("name") == name:
            print(device["udid"])
            raise SystemExit
' "$DEVICE_NAME")

if [[ -z "$UDID" ]]; then
    echo "simulator not found: $DEVICE_NAME" >&2
    exit 1
fi

xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
# A running app keeps its old bundle, so remove the old install first.
xcrun simctl terminate "$UDID" com.hiddentao.h2bench 2>/dev/null || true
xcrun simctl uninstall "$UDID" com.hiddentao.h2bench 2>/dev/null || true
xcrun simctl install "$UDID" build/sim/Build/Products/Release-iphonesimulator/H2Bench.app
xcrun simctl launch "$UDID" com.hiddentao.h2bench >/dev/null
sleep 5
xcrun simctl spawn "$UDID" log show --last 30s --style compact \
    --predicate 'eventMessage CONTAINS "H2RESULT"' | tail -1
