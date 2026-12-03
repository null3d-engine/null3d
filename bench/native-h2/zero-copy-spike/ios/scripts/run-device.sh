#!/usr/bin/env bash
# Installs and launches the signed proof on a connected iPad or iPhone, waits for the result file,
# and copies it and the app log to build/device-evidence. Set H2_DEVICE to choose the device.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${ROOT}/build/ZCSpike-device.app"
BUNDLE="${H2_BUNDLE_ID:-com.hiddentao.h2zerocopyspike}"
EVIDENCE="${ROOT}/build/device-evidence"
TIMEOUT="${H2_DEVICE_TIMEOUT:-120}"

if [[ ! -d "${APP}" ]]; then
	echo "error: the device app is missing; build it first:" >&2
	echo "  H2_PROVISIONING_PROFILE=<profile> bash ${ROOT}/scripts/build.sh --device" >&2
	exit 1
fi

DEVICE="${H2_DEVICE:-}"
if [[ -z "${DEVICE}" ]]; then
	DEVICE="$(xcrun devicectl list devices | awk '
		/iPad/ {
			for (i = 1; i <= NF; i++) {
				if ($i ~ /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/ || $i ~ /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$/ || $i ~ /^[0-9A-Fa-f]{16}$/) {
					print $i
					exit
				}
			}
		}')"
fi
if [[ -z "${DEVICE}" ]]; then
	echo "error: no paired iPad was found; set H2_DEVICE" >&2
	xcrun devicectl list devices >&2
	exit 1
fi

rm -rf "${EVIDENCE}"
mkdir -p "${EVIDENCE}"

echo "device: ${DEVICE}"
xcrun devicectl device install app --device "${DEVICE}" "${APP}"
xcrun devicectl device process launch --device "${DEVICE}" "${BUNDLE}"

COPIED=0
for _ in $(seq 1 "${TIMEOUT}"); do
	sleep 1
	if xcrun devicectl device copy from --device "${DEVICE}" \
		--domain-type appDataContainer --domain-identifier "${BUNDLE}" \
		--source "Documents/zero-copy-result.json" \
		--destination "${EVIDENCE}/result.json" >/dev/null 2>&1; then
		COPIED=1
		break
	fi
done

for file in zero-copy-log.txt; do
	xcrun devicectl device copy from --device "${DEVICE}" \
		--domain-type appDataContainer --domain-identifier "${BUNDLE}" \
		--source "Documents/${file}" --destination "${EVIDENCE}/app-log.txt" >/dev/null 2>&1 || true
done
xcrun devicectl device process terminate --device "${DEVICE}" "${BUNDLE}" >/dev/null 2>&1 || true

if [[ "${COPIED}" != "1" ]]; then
	echo "error: the app wrote no result file within ${TIMEOUT} seconds" >&2
	exit 1
fi

cat "${EVIDENCE}/app-log.txt" 2>/dev/null || true
echo
node "${ROOT}/../tools/check-result.mjs" "${EVIDENCE}/result.json"
