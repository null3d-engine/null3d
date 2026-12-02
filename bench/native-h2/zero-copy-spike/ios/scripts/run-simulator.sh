#!/usr/bin/env bash
# Installs and launches the proof on an iPhone simulator, waits for the result file, copies it and
# the app log to build/evidence, and fails when a check fails.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${ROOT}/build/ZCSpike.app"
BUNDLE="com.hiddentao.h2zerocopyspike"
EVIDENCE="${ROOT}/build/evidence/ios-simulator"

if [[ "${H2_SKIP_BUILD:-0}" != "1" ]]; then
	bash "${ROOT}/scripts/build.sh"
fi

UDID="${H2_SIM_UDID:-}"
if [[ -z "${UDID}" ]]; then
	UDID="$(xcrun simctl list devices available | awk -F '[()]' '/iPhone 17 \(/ {print $2; exit}')"
fi
if [[ -z "${UDID}" ]]; then
	echo "error: no iPhone 17 simulator is available" >&2
	exit 1
fi

STATE="$(xcrun simctl list devices | awk -v id="${UDID}" 'index($0, id) { print }')"
if ! grep -q "(Booted)" <<<"${STATE}"; then
	xcrun simctl boot "${UDID}" >/dev/null 2>&1 || true
	xcrun simctl bootstatus "${UDID}" -b >/dev/null
fi

mkdir -p "${EVIDENCE}"
xcrun simctl terminate "${UDID}" "${BUNDLE}" >/dev/null 2>&1 || true
xcrun simctl install "${UDID}" "${APP}"

CONTAINER="$(xcrun simctl get_app_container "${UDID}" "${BUNDLE}" data)"
RESULT="${CONTAINER}/Documents/zero-copy-result.json"
LOG="${CONTAINER}/Documents/zero-copy-log.txt"
rm -f "${RESULT}" "${LOG}"
xcrun simctl launch "${UDID}" "${BUNDLE}" >/dev/null

for _ in $(seq 1 240); do
	if [[ -f "${RESULT}" ]]; then break; fi
	sleep 0.25
done

if [[ ! -f "${RESULT}" ]]; then
	echo "error: the app wrote no result file" >&2
	xcrun simctl spawn "${UDID}" log show --last 2m --predicate 'process == "ZCSpike"' 2>/dev/null | tail -40 >&2 || true
	exit 1
fi

cp "${RESULT}" "${EVIDENCE}/result.json"
cp "${LOG}" "${EVIDENCE}/app-log.txt" 2>/dev/null || true
xcrun simctl terminate "${UDID}" "${BUNDLE}" >/dev/null 2>&1 || true

cat "${EVIDENCE}/app-log.txt" 2>/dev/null || true
echo
node -e '
const fs = require("fs");
const result = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const failed = result.tests.filter((entry) => !entry.ok);
for (const entry of result.tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}`);
console.log(`device: ${result.platform}, all tests passed: ${result.conclusion.allTestsPassed}`);
process.exit(result.conclusion.allTestsPassed ? 0 : 1);
' "${EVIDENCE}/result.json"
