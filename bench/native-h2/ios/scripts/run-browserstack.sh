#!/usr/bin/env bash
# Uploads the app and its XCUITest suite to BrowserStack App Automate, runs
# the suite on one iPhone, and prints the H2RESULT line from the device log.
#
# Credentials come from the environment and are never printed.
#   BROWSERSTACK_USERNAME
#   BROWSERSTACK_ACCESS_KEY
#
# Optional:
#   H2_APP_IPA      app to upload (default build/export/H2Bench.ipa)
#   H2_BS_DEVICE    "Device-OS" pair (default "iPhone 17 Pro-26")
#   H2_SKIP_BUILD   set to 1 to reuse the existing test-suite zip
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

API="https://api-cloud.browserstack.com/app-automate/xcuitest/v2"
: "${BROWSERSTACK_USERNAME:?BROWSERSTACK_USERNAME is not set}"
: "${BROWSERSTACK_ACCESS_KEY:?BROWSERSTACK_ACCESS_KEY is not set}"

TEAM="${H2_DEVELOPMENT_TEAM:-7YJQA645M2}"
APP="${H2_APP_IPA:-$PWD/build/export/H2Bench.ipa}"
DEVICE="${H2_BS_DEVICE:-iPhone 17 Pro-26}"
BUILD_DIR="${H2_BUILD_DIR:-build}"
SUITE_ZIP="$BUILD_DIR/H2BenchUITests.zip"

if [[ ! -f "$APP" ]]; then
    echo "missing app: $APP (run scripts/build-ipa.sh first)" >&2
    exit 1
fi

if [[ "${H2_SKIP_BUILD:-0}" != "1" ]]; then
    xcodebuild \
        -project H2Bench.xcodeproj \
        -scheme H2Bench \
        -configuration Release \
        -sdk iphoneos \
        -destination 'generic/platform=iOS' \
        -derivedDataPath "$BUILD_DIR/device" \
        -allowProvisioningUpdates \
        DEVELOPMENT_TEAM="$TEAM" \
        build-for-testing

    PRODUCTS="$BUILD_DIR/device/Build/Products"
    XCTESTRUN=$(find "$PRODUCTS" -maxdepth 1 -name 'H2Bench_iphoneos*.xctestrun' | head -1)
    RUNNER="$PRODUCTS/Release-iphoneos/H2BenchUITests-Runner.app"
    if [[ -z "$XCTESTRUN" || ! -d "$RUNNER" ]]; then
        echo "test build products not found under $PRODUCTS" >&2
        exit 1
    fi
    # BrowserStack expects the runner app at the root of the suite zip.
    SUITE_ZIP_ABS="$PWD/$SUITE_ZIP"
    rm -f "$SUITE_ZIP"
    (cd "$PRODUCTS/Release-iphoneos" && zip --symlinks -qry "$SUITE_ZIP_ABS" "H2BenchUITests-Runner.app" -x '*.DS_Store')
fi

json_field() {
    python3 -I -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1], ""))' "$1"
}

echo "uploading app $(basename "$APP")"
APP_RESPONSE=$(curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" \
    -X POST "$API/app" -F "file=@$APP")
APP_URL=$(printf '%s' "$APP_RESPONSE" | json_field app_url)
if [[ -z "$APP_URL" ]]; then
    echo "app upload failed: $APP_RESPONSE" >&2
    exit 1
fi

echo "uploading test suite $(basename "$SUITE_ZIP")"
SUITE_RESPONSE=$(curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" \
    -X POST "$API/test-suite" -F "file=@$SUITE_ZIP")
SUITE_URL=$(printf '%s' "$SUITE_RESPONSE" | json_field test_suite_url)
if [[ -z "$SUITE_URL" ]]; then
    echo "test-suite upload failed: $SUITE_RESPONSE" >&2
    exit 1
fi

BODY=$(python3 -I - "$APP_URL" "$SUITE_URL" "$DEVICE" <<'PY'
import json
import sys

app, suite, device = sys.argv[1:4]
print(json.dumps({
    "app": app,
    "testSuite": suite,
    "devices": [device],
    "project": "null3d",
    "build": "H2 native replay iOS",
    "deviceLogs": True,
    "networkLogs": False,
    "video": False,
    "debugscreenshots": False,
    "idleTimeout": 900,
}))
PY
)

echo "starting build on $DEVICE"
BUILD_RESPONSE=$(curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" \
    -X POST "$API/build" -H "Content-Type: application/json" -d "$BODY")
BUILD_ID=$(printf '%s' "$BUILD_RESPONSE" | json_field build_id)
if [[ -z "$BUILD_ID" ]]; then
    echo "build start failed: $BUILD_RESPONSE" >&2
    exit 1
fi
echo "build id: $BUILD_ID"

BUILD_JSON="$BUILD_DIR/browserstack-build.json"
while :; do
    curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" \
        "$API/builds/$BUILD_ID" -o "$BUILD_JSON"
    STATUS=$(json_field status < "$BUILD_JSON")
    echo "status: $STATUS"
    case "$STATUS" in
        passed|failed|error|timedout|timeout|completed) break ;;
    esac
    sleep 15
done

SESSION_ID=$(python3 -I - "$BUILD_JSON" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
for device in data.get("devices", []):
    for session in device.get("sessions", []):
        print(session.get("id", ""))
        break
    break
PY
)
if [[ -z "$SESSION_ID" ]]; then
    echo "no session id in build status" >&2
    exit 1
fi

SESSION_JSON="$BUILD_DIR/browserstack-session.json"
curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" \
    "$API/builds/$BUILD_ID/sessions/$SESSION_ID" -o "$SESSION_JSON"

# The test prints the result to its standard output, which lands in the
# instrumentation log. Device logs from the app are a fallback.
LOG_URL=$(python3 -I - "$SESSION_JSON" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
urls = []
for group in data.get("testcases", {}).get("data", []):
    for case in group.get("testcases", []):
        for key in ("instrumentation_log", "device_log"):
            if case.get(key):
                urls.append(case[key])
urls.append(data.get("device_log") or data.get("deviceLogs") or "")
print("\n".join(url for url in urls if url))
PY
)

RESULT=""
while IFS= read -r url; do
    [[ -z "$url" ]] && continue
    line=$(curl -sS -u "$BROWSERSTACK_USERNAME:$BROWSERSTACK_ACCESS_KEY" "$url" \
        | grep -a 'H2RESULT:' | tail -1 | sed 's/^.*H2RESULT: *//')
    if [[ -n "$line" ]]; then
        RESULT="$line"
        break
    fi
done <<< "$LOG_URL"

if [[ -n "$RESULT" ]]; then
    echo "H2RESULT: $RESULT"
else
    echo "no H2RESULT line in the session logs" >&2
fi

echo "build status: $STATUS"
echo "build details: $BUILD_JSON"
echo "session details: $SESSION_JSON"
