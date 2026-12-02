#!/usr/bin/env bash
# Builds the zero-copy proof as an iOS app: an ad-hoc signed simulator bundle by default, or a
# device bundle signed with a development profile.
#
#   bash build.sh [--simulator|--device]
#
# Device signing uses H2_DEVELOPMENT_TEAM (default 7YJQA645M2), H2_SIGN_IDENTITY,
# H2_PROVISIONING_PROFILE and H2_BUNDLE_ID.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="$(cd "${ROOT}/.." && pwd)"
TARGET="${H2_TARGET:-simulator}"
for argument in "$@"; do
	case "$argument" in
		--device) TARGET=device ;;
		--simulator) TARGET=simulator ;;
		*) echo "error: unknown argument '${argument}'" >&2; exit 1 ;;
	esac
done

MIN_IOS="16.0"
if [[ "${TARGET}" == "device" ]]; then
	OUT="${ROOT}/build/ZCSpike-device.app"
	SDK="iphoneos"
	TRIPLE="arm64-apple-ios${MIN_IOS}"
else
	OUT="${ROOT}/build/ZCSpike.app"
	SDK="iphonesimulator"
	TRIPLE="${H2_SIM_ARCH:-arm64}-apple-ios${MIN_IOS}-simulator"
fi

bun "${SPIKE}/tools/build-harness.ts"

rm -rf "${OUT}"
mkdir -p "${OUT}"

xcrun --sdk "${SDK}" clang++ \
	-target "${TRIPLE}" \
	-fobjc-arc \
	-std=c++17 \
	-O2 \
	-isysroot "$(xcrun --sdk "${SDK}" --show-sdk-path)" \
	-I "${SPIKE}/shared" \
	-framework UIKit \
	-framework JavaScriptCore \
	"${ROOT}/src/main.mm" \
	"${ROOT}/src/AppDelegate.mm" \
	"${SPIKE}/shared/zc_bridge.cpp" \
	-o "${OUT}/ZCSpike"

cp "${ROOT}/Info.plist" "${OUT}/Info.plist"
cp "${SPIKE}/js/harness.js" "${OUT}/harness.js"

if [[ "${TARGET}" == "device" ]]; then
	TEAM="${H2_DEVELOPMENT_TEAM:-7YJQA645M2}"
	BUNDLE_ID="${H2_BUNDLE_ID:-com.hiddentao.h2zerocopyspike}"
	PROFILE="${H2_PROVISIONING_PROFILE:-}"
	IDENTITY="${H2_SIGN_IDENTITY:-}"
	if [[ -z "${IDENTITY}" ]]; then
		IDENTITIES="$(security find-identity -v -p codesigning |
			awk -F'"' '/Apple Development/ {print $2}')"
		if [[ "${IDENTITIES}" == *$'\n'* ]]; then
			echo "error: several Apple Development identities exist; set H2_SIGN_IDENTITY to one hash:" >&2
			security find-identity -v -p codesigning | awk '/Apple Development/ {print}' >&2
			exit 1
		fi
		IDENTITY="${IDENTITIES}"
	fi
	if [[ -z "${PROFILE}" || ! -f "${PROFILE}" ]]; then
		echo "error: device signing needs H2_PROVISIONING_PROFILE" >&2
		echo "use a development profile for ${BUNDLE_ID} and team ${TEAM} that includes the iPad" >&2
		exit 1
	fi
	if [[ -z "${IDENTITY}" ]]; then
		echo "error: no Apple Development signing identity found; set H2_SIGN_IDENTITY" >&2
		exit 1
	fi
	plutil -replace CFBundleIdentifier -string "${BUNDLE_ID}" "${OUT}/Info.plist"
	cp "${PROFILE}" "${OUT}/embedded.mobileprovision"
	ENTITLEMENTS="${ROOT}/build/ZCSpike.entitlements"
	cat > "${ENTITLEMENTS}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>application-identifier</key>
	<string>${TEAM}.${BUNDLE_ID}</string>
	<key>com.apple.developer.team-identifier</key>
	<string>${TEAM}</string>
	<key>keychain-access-groups</key>
	<array>
		<string>${TEAM}.*</string>
	</array>
	<key>get-task-allow</key>
	<true/>
</dict>
</plist>
PLIST
	codesign --force --sign "${IDENTITY}" --timestamp=none \
		--entitlements "${ENTITLEMENTS}" "${OUT}"
	echo "team=${TEAM} bundle=${BUNDLE_ID} identity=${IDENTITY}" >&2
else
	codesign --force --sign - "${OUT}"
fi

echo "app: ${OUT}"
