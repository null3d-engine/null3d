#!/usr/bin/env bash
# Installs and runs H2Bench on a connected iPad with devicectl. No BrowserStack.
# Usage: bash scripts/run-device.sh [binding|scene]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

: "${H2_DEVICE_UDID:?set H2_DEVICE_UDID to the connected iPad UDID}"
UDID="$H2_DEVICE_UDID"
BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2bench}"
IPA="${H2_DEVICE_IPA:-build/export/H2Bench.ipa}"
OUT_DIR="${H2_DEVICE_OUT:-artifacts}"
TIMEOUT="${H2_DEVICE_TIMEOUT:-900}"
MODE="${1:-binding}"

case "$MODE" in
    binding)
        REMOTE="h2-result-v2.json"
        LOCAL="ipadpro2018-device-binding-$(date +%Y-%m-%d).json"
        ;;
    scene)
        REMOTE="h2-scene-result.json"
        LOCAL="ipadpro2018-device-scene-$(date +%Y-%m-%d).json"
        ;;
    scene-creek)
        REMOTE="h2-scene-result.json"
        LOCAL="ipadpro2018-device-creek-$(date +%Y-%m-%d).json"
        ;;
    *)
        echo "usage: $0 [binding|scene|scene-creek]" >&2
        exit 2
        ;;
esac

STATE=$(xcrun devicectl list devices --json-output - 2>/dev/null | python3 -I -c '
import json
import sys

udid = sys.argv[1]
data = json.load(sys.stdin)
for device in data.get("result", {}).get("devices", []):
    hardware = device.get("hardwareProperties") or {}
    newer = (device.get("properties") or {}).get("hardware") or {}
    if hardware.get("udid") != udid and newer.get("udid") != udid:
        continue
    connection = (device.get("properties") or {}).get("connection") or {}
    state = connection.get("state")
    if state is None:
        state = (device.get("connectionProperties") or {}).get("tunnelState")
    paired = connection.get("pairingState") == "paired"
    transport = connection.get("transportType")
    if state == "connected" or (paired and transport):
        print("reachable")
    else:
        print(state or "unknown")
    raise SystemExit
print("missing")
' "$UDID")

if [ "$STATE" != "reachable" ]; then
    echo "iPad $UDID is $STATE."
    echo "Connect it, unlock it, and trust this computer, then run this command again." >&2
    exit 1
fi

if xcrun devicectl device info details --device "$UDID" 2>&1 | grep -q "still locked"; then
    echo "iPad $UDID is reachable but locked." >&2
    echo "Unlock it and keep it awake, then run this command again." >&2
    exit 1
fi

if [ "${H2_DEVICE_SKIP_BUILD:-0}" != "1" ]; then
    bash scripts/build-ipa.sh
fi

if [ ! -f "$IPA" ]; then
    echo "missing IPA: $IPA" >&2
    exit 1
fi

# A fresh install clears the result files, so a stale record cannot be copied. The optional
# keep-data path skips the uninstall, and skip-install reuses an app that is already installed.
if [ "${H2_DEVICE_SKIP_INSTALL:-0}" != "1" ]; then
    if [ "${H2_DEVICE_KEEP_DATA:-0}" != "1" ]; then
        xcrun devicectl device uninstall app --device "$UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
    fi
    xcrun devicectl device install app --device "$UDID" "$IPA"
fi

echo "launching $MODE on $UDID"
xcrun devicectl device process launch \
    --device "$UDID" \
    --terminate-existing \
    "$BUNDLE_ID" -- "--$MODE"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
deadline=$(( $(date +%s) + TIMEOUT ))
echo "waiting up to ${TIMEOUT}s for Documents/$REMOTE"
while [ "$(date +%s)" -lt "$deadline" ]; do
    if xcrun devicectl device copy from \
        --device "$UDID" \
        --domain-type appDataContainer \
        --domain-identifier "$BUNDLE_ID" \
        --source "Documents/$REMOTE" \
        --destination "$TMP/$REMOTE" >/dev/null 2>&1; then
        mkdir -p "$OUT_DIR"
        cp "$TMP/$REMOTE" "$OUT_DIR/$LOCAL"
        echo "saved $OUT_DIR/$LOCAL"
        python3 -I - "$MODE" "$OUT_DIR/$LOCAL" <<'PY'
import json
import sys

mode = sys.argv[1]
result = json.load(open(sys.argv[2]))
if mode == "binding":
    prints = ("medianMs", "p95Ms", "meanMs", "nativeCallsPerFrame", "nativeCallSink",
              "nativeBytesPerFrame", "nativeFieldCount", "commandCount",
              "drawCallsPerFrame", "skippedDrawsPerFrame")
    for name in ("js", "nativeHook", "nativeObjects", "nativePacked"):
        mode_result = result[name]
        figures = ", ".join(f"{key} {mode_result.get(key)}" for key in prints)
        print(f"{name}: {figures}")
    corpus = result.get("corpus", {})
    print("corpus:", json.dumps({
        "callsPerPass": corpus.get("callsPerPass"),
        "passes": corpus.get("passes"),
        "objectWarm": corpus.get("object", {}).get("warm"),
        "packedWarm": corpus.get("packed", {}).get("warm"),
    }))
else:
    print("label:", result.get("label"))
    for name, mode_result in result.get("modes", {}).items():
        print(name,
              "busy", mode_result["busy"]["median"], mode_result["busy"]["p95"],
              "update", mode_result["phases"]["update"]["median"],
              mode_result["phases"]["update"]["p95"],
              "motion", mode_result["motionChanged"],
              "frameToFrame", mode_result["frameToFrameChanged"],
              "checksum", mode_result["checksums"][0])
PY
        exit 0
    fi
    sleep 2
done

echo "timed out waiting for Documents/$REMOTE." >&2
echo "Check that the iPad is unlocked and the app is in the foreground." >&2
exit 1
