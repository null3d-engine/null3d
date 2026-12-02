#!/usr/bin/env bash
# Installs and launches the proof, waits for the result file, pulls it and the log, and fails when
# a check fails. Set JIT=0 for the no-JIT run; the default run leaves the JIT on.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK="${ROOT}/app/build/outputs/apk/debug/app-debug.apk"
PACKAGE="dev.null3d.h2zerocopyspike"
JIT="${JIT:-1}"
if [[ "${JIT}" == "1" ]]; then
	LABEL="${LABEL:-android-emulator-jit}"
else
	LABEL="${LABEL:-android-emulator-no-jit}"
fi
EVIDENCE="${ROOT}/build/evidence/${LABEL}"

if [[ "${H2_SKIP_BUILD:-0}" != "1" ]]; then
	bash "${ROOT}/scripts/build.sh"
fi

if [[ -n "${SERIAL:-}" ]]; then
	TARGET="${SERIAL}"
elif adb devices | awk 'NR > 1 && $1 == "R3CX50GPLMR" && $2 == "device" { found = 1 } END { exit !found }'; then
	TARGET="R3CX50GPLMR"
else
	TARGET="$(adb devices | awk 'NR>1 && $2 == "device" {print $1; exit}')"
fi
if [[ -z "${TARGET:-}" ]]; then
	echo "error: no Android device or emulator is attached" >&2
	exit 1
fi

ADB=(adb -s "${TARGET}")
mkdir -p "${EVIDENCE}"

echo "device: ${TARGET}, jit: ${JIT}"
"${ADB[@]}" install -r "${APK}" >/dev/null
"${ADB[@]}" shell pm clear "${PACKAGE}" >/dev/null
"${ADB[@]}" logcat -c
"${ADB[@]}" shell am start -W -n "${PACKAGE}/.MainActivity" --ez jit "$([[ "${JIT}" == "1" ]] && echo true || echo false)" >/dev/null

for _ in $(seq 1 240); do
	sleep 0.25
	if "${ADB[@]}" logcat -d -s ZCSPIKE:I 2>/dev/null | grep -q "ZC_ACTIVITY_DONE"; then
		break
	fi
done

REMOTE="/sdcard/Android/data/${PACKAGE}/files"
"${ADB[@]}" pull "${REMOTE}/zero-copy-result.json" "${EVIDENCE}/result.json" >/dev/null 2>&1 || true
"${ADB[@]}" logcat -d -s ZCSPIKE:I > "${EVIDENCE}/logcat.txt" || true
"${ADB[@]}" shell am force-stop "${PACKAGE}" >/dev/null 2>&1 || true

if [[ ! -f "${EVIDENCE}/result.json" ]]; then
	echo "error: the app wrote no result file" >&2
	exit 1
fi

grep "ZCSPIKE" "${EVIDENCE}/logcat.txt" || true
echo
node -e '
const fs = require("fs");
const result = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
for (const entry of result.tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}`);
console.log(`device: ${result.platform}, all tests passed: ${result.conclusion.allTestsPassed}`);
process.exit(result.conclusion.allTestsPassed ? 0 : 1);
' "${EVIDENCE}/result.json"
