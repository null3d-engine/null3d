#!/usr/bin/env bash
# Installs the debug APK on one device and runs the benchmark twice: without a JIT and
# with a JIT. Each run is a fresh process, so the JavaScriptCore option override is read
# again for each mode. Raw logcat is saved under results/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK="${1:-${ROOT}/app/build/outputs/apk/debug/app-debug.apk}"
SERIAL="${SERIAL:-emulator-5554}"
PACKAGE="dev.null3d.h2bench"
ACTIVITY="${PACKAGE}/.MainActivity"
RESULTS="${ROOT}/results"
TIMEOUT="${TIMEOUT:-180}"

if [ ! -f "${APK}" ]; then
    echo "APK not found: ${APK}" >&2
    exit 1
fi

ADB="${ADB:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb}"
mkdir -p "${RESULTS}"

echo "Waiting for ${SERIAL}"
"${ADB}" -s "${SERIAL}" wait-for-device
for _ in $(seq 1 "${TIMEOUT}"); do
    if [ "$("${ADB}" -s "${SERIAL}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
        break
    fi
    sleep 1
done
if [ "$("${ADB}" -s "${SERIAL}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" != "1" ]; then
    echo "Device did not finish booting in ${TIMEOUT}s" >&2
    exit 1
fi

"${ADB}" -s "${SERIAL}" install -r "${APK}" >/dev/null

run_mode() {
    local mode="$1"
    local extra="$2"
    local log="${RESULTS}/${SERIAL//\//_}-${mode}.log"

    "${ADB}" -s "${SERIAL}" shell am force-stop "${PACKAGE}"
    "${ADB}" -s "${SERIAL}" logcat -c
    # shellcheck disable=SC2086
    "${ADB}" -s "${SERIAL}" shell am start -W -n "${ACTIVITY}" ${extra} >/dev/null

    for _ in $(seq 1 "${TIMEOUT}"); do
        if "${ADB}" -s "${SERIAL}" logcat -d -s H2RESULT:I H2JS:I '*:S' | grep -qE 'H2RESULT: +(H2RESULT|H2ERROR):'; then
            break
        fi
        sleep 1
    done
    "${ADB}" -s "${SERIAL}" logcat -d -s H2RESULT:I H2JS:I '*:S' > "${log}"
    "${ADB}" -s "${SERIAL}" shell am force-stop "${PACKAGE}"

    echo "--- ${mode} (${log})"
    grep -E 'H2META:|H2RESULT:|H2PROBE:|H2ERROR:' "${log}" || true
}

run_mode "no-jit" ""
run_mode "jit" "--ez jit true"
