#!/usr/bin/env bash
# Builds and runs the proof against the build machine's JavaScriptCore and writes its result to
# build/evidence/macos-host. This is a control run, not a phone or simulator figure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "${ROOT}/.." && pwd)"
OUT="${ROOT}/build"
EVIDENCE="${OUT}/evidence/macos-host"

bun "${SPIKE}/tools/build-harness.ts"
mkdir -p "${OUT}" "${EVIDENCE}"

clang++ -std=c++17 -O2 \
	-I "${SPIKE}/shared" \
	"${ROOT}/main.cpp" \
	"${SPIKE}/shared/zc_bridge.cpp" \
	-framework JavaScriptCore \
	-o "${OUT}/zc-host"

"${OUT}/zc-host" "${SPIKE}/js/harness.js" "${EVIDENCE}/result.json"

node "${SPIKE}/tools/check-result.mjs" "${EVIDENCE}/result.json"
