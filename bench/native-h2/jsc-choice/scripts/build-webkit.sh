#!/usr/bin/env bash
# Builds libjsc.so for 64-bit Android from WebKit's own stable release and puts it in
# engines/webkit2545. One patch adds a source file that WebKit's build files leave out on Android.
# ICU, the Unicode library that JavaScriptCore needs, is built from its own release and linked in,
# with English locale data only.
#
#   scripts/build-webkit.sh [abi ...]     default: arm64-v8a x86_64
#
# It needs the NDK and the SDK's CMake, and the host's perl, python3, ruby and gperf. Set JOBS to
# limit the compile jobs.
set -Eeuo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

ENGINE=webkit2545
# The oldest Android version that the library runs on.
API_LEVEL=29
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN)}"
CMAKE_TOOLS="${SDK}/cmake/3.22.1/bin"

WEBKIT_URL="https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz"
WEBKIT_SHA256="006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1"
ICU_URL="https://github.com/unicode-org/icu/releases/download/release-79.1"
ICU_SOURCE_SHA256="06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99"
ICU_DATA_SHA256="b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224"

WORK="${DOWNLOADS}/${ENGINE}"
WEBKIT="${WORK}/webkitgtk-2.54.5"
ICU="${WORK}/icu/source"
trap 'echo "error: the build stopped. Its logs are in ${WORK}" >&2' ERR

unpack() {
	fetch "${WEBKIT_URL}" "${WEBKIT_SHA256}" "${DOWNLOADS}/webkitgtk-2.54.5.tar.xz"
	fetch "${ICU_URL}/icu4c-79.1-sources.tgz" "${ICU_SOURCE_SHA256}" "${DOWNLOADS}/icu4c-79.1-sources.tgz"
	fetch "${ICU_URL}/icu4c-79.1-data.zip" "${ICU_DATA_SHA256}" "${DOWNLOADS}/icu4c-79.1-data.zip"
	mkdir -p "${WORK}"
	if [[ ! -d "${WEBKIT}" ]]; then
		tar -xJf "${DOWNLOADS}/webkitgtk-2.54.5.tar.xz" -C "${WORK}"
		patch -s -d "${WEBKIT}" -p1 <"${ROOT}/scripts/webkit-android.patch"
	fi
	if [[ ! -d "${ICU}" ]]; then
		tar -xzf "${DOWNLOADS}/icu4c-79.1-sources.tgz" -C "${WORK}"
		# The source archive holds packed data, which cannot be filtered. The data archive can.
		rm -rf "${ICU}/data"
		unzip -qo "${DOWNLOADS}/icu4c-79.1-data.zip" -d "${ICU}"
	fi
}

# ICU's build runs its own tools, so the host needs a build before any Android build can start.
build_host_icu() {
	[[ -f "${WORK}/icu-host/bin/icupkg" ]] && return
	mkdir -p "${WORK}/icu-host"
	(
		cd "${WORK}/icu-host"
		ICU_DATA_FILTER_FILE="${ROOT}/scripts/icu-data-filter.json" "${ICU}/configure" \
			--enable-static --disable-shared --disable-tests --disable-samples --disable-extras
		make -j"${JOBS}"
	) >"${WORK}/icu-host.log" 2>&1
}

build_icu() {
	local abi="$1" triple="$2" prefix="${WORK}/icu-$1"
	[[ -f "${prefix}/lib/libicudata.a" ]] && return
	mkdir -p "${prefix}-build"
	(
		cd "${prefix}-build"
		export CC="${NDK_TOOLS}/${triple}${API_LEVEL}-clang" CXX="${NDK_TOOLS}/${triple}${API_LEVEL}-clang++"
		export AR="${NDK_TOOLS}/llvm-ar" RANLIB="${NDK_TOOLS}/llvm-ranlib"
		export CFLAGS="-O2 -fPIC -ffunction-sections -fdata-sections" CXXFLAGS="-O2 -fPIC -ffunction-sections -fdata-sections"
		export ICU_DATA_FILTER_FILE="${ROOT}/scripts/icu-data-filter.json"
		"${ICU}/configure" --host="${triple}" --with-cross-build="${WORK}/icu-host" --prefix="${prefix}" \
			--enable-static --disable-shared --with-data-packaging=static \
			--disable-tests --disable-samples --disable-extras --disable-tools
		make -j"${JOBS}"
		make install
	) >"${WORK}/icu-${abi}.log" 2>&1
}

# The name that apps load the library by goes last on the link line, where it wins over CMake's own.
build_webkit() {
	local abi="$1" build="${WORK}/build-$1" icu="${WORK}/icu-$1"
	local icu_options=("-DICU_INCLUDE_DIR=${icu}/include")
	for part in DATA:data I18N:i18n UC:uc; do
		icu_options+=("-DICU_${part%%:*}_LIBRARY_RELEASE=${icu}/lib/libicu${part##*:}.a")
	done
	"${CMAKE_TOOLS}/cmake" -S "${WEBKIT}" -B "${build}" -G Ninja \
		-DCMAKE_MAKE_PROGRAM="${CMAKE_TOOLS}/ninja" \
		-DCMAKE_TOOLCHAIN_FILE="${NDK}/build/cmake/android.toolchain.cmake" \
		-DANDROID_ABI="${abi}" -DANDROID_PLATFORM="android-${API_LEVEL}" -DANDROID_STL=c++_static \
		-DPORT=JSCOnly -DCMAKE_BUILD_TYPE=Release -DENABLE_API_TESTS=OFF -DUSE_HEADER_MAPS=OFF \
		-DENABLE_FTL_JIT=ON "${icu_options[@]}" \
		-DCMAKE_C_FLAGS="-g0" -DCMAKE_CXX_FLAGS="-g0 -DU_STATIC_IMPLEMENTATION=1" \
		-DCMAKE_SHARED_LINKER_FLAGS="-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined \
-Wl,--version-script=${WORK}/api.map" \
		-DCMAKE_CXX_STANDARD_LIBRARIES="-latomic -lm -llog -Wl,-soname,libjsc.so" >"${build}.log" 2>&1
	"${CMAKE_TOOLS}/ninja" -C "${build}" -j "${JOBS}" JavaScriptCore >>"${build}.log" 2>&1
	mkdir -p "${ENGINES}/${ENGINE}/jniLibs/${abi}"
	"${NDK_TOOLS}/llvm-strip" "${build}/lib/libJavaScriptCore.so" \
		-o "${ENGINES}/${ENGINE}/jniLibs/${abi}/libjsc.so"
}

unpack
printf '{ global: JS*; kJS*; local: *; };\n' >"${WORK}/api.map"
copy_headers "${WEBKIT}/Source/JavaScriptCore/API" "${ENGINE}"
build_host_icu
if [[ $# -eq 0 ]]; then
	set -- arm64-v8a x86_64
fi
for abi in "$@"; do
	case "${abi}" in
		arm64-v8a) triple=aarch64-linux-android ;;
		x86_64) triple=x86_64-linux-android ;;
		*)
			echo "error: this script builds no library for ${abi}" >&2
			exit 1
			;;
	esac
	build_icu "${abi}" "${triple}"
	build_webkit "${abi}"
done
shasum -a 256 "${ENGINES}/${ENGINE}"/jniLibs/*/libjsc.so
