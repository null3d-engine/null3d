#!/usr/bin/env bash
# Fetches the three prebuilt JavaScriptCore builds that this comparison judges, checks each archive's
# SHA-256, and lays every engine out the same way. build-webkit.sh makes the fourth.
#
#   engines/<engine>/jniLibs/<abi>/libjsc.so
#   engines/<engine>/include/JavaScriptCore/*.h
#
# Two of them are shared libraries. The third, Bun's WebKit, is a set of static libraries,
# so this script links them into a shared library that exports the same C API and nothing else.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

R294992_URL="https://registry.npmjs.org/jsc-android/-/jsc-android-294992.0.0.tgz"
R294992_SHA256="2571ee361cd3700d86cc31686431b89cafac0540aa3fb320eb3015be1aa05dd2"

JSC2026004_URL="https://repo1.maven.org/maven2/io/github/react-native-community/jsc-android/2026004.0.1/jsc-android-2026004.0.1.aar"
JSC2026004_SHA256="349eea406904de65f68b03c3141592171415c9d11eb78ec6a9d8fd04e81daf82"

# The WebKit build that Bun 1.3.14 ships. It links with no symbol missing; later builds also need the
# mimalloc allocator, and the newest ones need parts of Bun itself.
BUN_TAG="autobuild-5488984d20e0dbfe4be2c3ba8fb18eb81a5e0e8b"
BUN_URL="https://github.com/oven-sh/WebKit/releases/download/${BUN_TAG}"
BUN_ARM64_SHA256="63c18a18c89dc3e1c0a93107f95290c27fbe310eb90e30dc197a7936804d034b"
BUN_X86_64_SHA256="c198efb68c17ae65ff66968f7d04bdab4845a5abaefb941b15e0e2b36aaab774"

copy_aar() {
	local aar="$1" engine="$2"
	for abi in arm64-v8a armeabi-v7a x86 x86_64; do
		mkdir -p "${ENGINES}/${engine}/jniLibs/${abi}"
		unzip -p "${aar}" "jni/${abi}/libjsc.so" > "${ENGINES}/${engine}/jniLibs/${abi}/libjsc.so"
	done
}

fetch_r294992() {
	local unpacked="${DOWNLOADS}/r294992"
	fetch "${R294992_URL}" "${R294992_SHA256}" "${DOWNLOADS}/jsc-android-294992.0.0.tgz"
	mkdir -p "${unpacked}"
	tar -xzf "${DOWNLOADS}/jsc-android-294992.0.0.tgz" -C "${unpacked}"
	copy_aar "${unpacked}/package/dist/org/webkit/android-jsc-intl/r294992/android-jsc-intl-r294992.aar" r294992
	copy_headers "${unpacked}/package/dist/include" r294992
}

fetch_jsc2026004() {
	local aar="${DOWNLOADS}/jsc-android-2026004.0.1.aar" unpacked="${DOWNLOADS}/jsc2026004"
	fetch "${JSC2026004_URL}" "${JSC2026004_SHA256}" "${aar}"
	mkdir -p "${unpacked}"
	unzip -qo "${aar}" 'prefab/modules/jsc/include/*' -d "${unpacked}"
	copy_aar "${aar}" jsc2026004
	copy_headers "${unpacked}/prefab/modules/jsc/include/JavaScriptCore" jsc2026004
}

link_bun() {
	local archive="$1" sha="$2" abi="$3" triple="$4"
	local file="${DOWNLOADS}/${archive}" unpacked="${DOWNLOADS}/bun-${abi}"
	fetch "${BUN_URL}/${archive}" "${sha}" "${file}"
	mkdir -p "${unpacked}" "${ENGINES}/bunwebkit/jniLibs/${abi}"
	tar -xzf "${file}" -C "${unpacked}"

	local lib="${unpacked}/bun-webkit/lib" linked="${unpacked}/libjsc.so"
	printf '{ global: JS*; local: *; };\n' > "${unpacked}/api.map"
	# The archive's members are only linked when something refers to them, so every unmangled C API
	# symbol becomes a root.
	"${NDK_TOOLS}/llvm-nm" --defined-only "${lib}/libJavaScriptCore.a" 2>/dev/null |
		awk '$2 == "T" && $3 ~ /^JS[A-Z]/ { print "-Wl,-u," $3 }' | sort -u > "${unpacked}/roots.rsp"
	"${NDK_TOOLS}/${triple}-clang++" -shared -static-libstdc++ -o "${linked}" \
		"@${unpacked}/roots.rsp" \
		"${lib}/libJavaScriptCore.a" "${lib}/libWTF.a" "${lib}/libbmalloc.a" \
		"${lib}/libicui18n.a" "${lib}/libicuuc.a" "${lib}/libicudata.a" \
		"-Wl,--version-script=${unpacked}/api.map" -Wl,-soname,libjsc.so -Wl,--gc-sections \
		-Wl,--icf=safe -Wl,-z,max-page-size=16384 -Wl,-z,noexecstack -Wl,--no-undefined \
		-llog -ldl -lm
	"${NDK_TOOLS}/llvm-strip" "${linked}" -o "${ENGINES}/bunwebkit/jniLibs/${abi}/libjsc.so"
	rm -f "${linked}"
	copy_headers "${unpacked}/bun-webkit/include/JavaScriptCore" bunwebkit
}

fetch_r294992
fetch_jsc2026004
link_bun bun-webkit-linux-arm64-android.tar.gz "${BUN_ARM64_SHA256}" arm64-v8a aarch64-linux-android28
link_bun bun-webkit-linux-amd64-android.tar.gz "${BUN_X86_64_SHA256}" x86_64 x86_64-linux-android28

find "${ENGINES}" -name libjsc.so -exec shasum -a 256 {} +
