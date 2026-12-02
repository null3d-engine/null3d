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

node -e '
const fs = require("fs");
const result = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
for (const entry of result.tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}`);
console.log(`device: ${result.platform}, all tests passed: ${result.conclusion.allTestsPassed}`);
process.exit(result.conclusion.allTestsPassed ? 0 : 1);
' "${EVIDENCE}/result.json"
