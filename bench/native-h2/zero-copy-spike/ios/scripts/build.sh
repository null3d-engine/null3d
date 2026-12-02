#!/usr/bin/env bash
# Builds the zero-copy proof as an iOS simulator app. It builds the JavaScript harness first, then
# compiles the app and the shared bridge, and signs the bundle ad hoc.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "${ROOT}/.." && pwd)"
SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
OUT="${ROOT}/build/ZCSpike.app"
ARCH="${H2_SIM_ARCH:-arm64}"

bun "${SPIKE}/tools/build-harness.ts"

rm -rf "${OUT}"
mkdir -p "${OUT}"

xcrun --sdk iphonesimulator clang++ \
	-arch "${ARCH}" \
	-mios-simulator-version-min=16.0 \
	-fobjc-arc \
	-std=c++17 \
	-O2 \
	-isysroot "${SDK}" \
	-I "${SPIKE}/shared" \
	-framework UIKit \
	-framework JavaScriptCore \
	"${ROOT}/src/main.mm" \
	"${ROOT}/src/AppDelegate.mm" \
	"${SPIKE}/shared/zc_bridge.cpp" \
	-o "${OUT}/ZCSpike"

cp "${ROOT}/Info.plist" "${OUT}/Info.plist"
cp "${SPIKE}/js/harness.js" "${OUT}/harness.js"
codesign --force --sign - "${OUT}"

echo "app: ${OUT}"
