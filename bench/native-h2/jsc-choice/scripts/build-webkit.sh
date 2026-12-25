#!/usr/bin/env bash
# Builds libjsc.so for 64-bit Android from WebKit's own stable release and puts it in
# engines/webkit2545. One patch adds a source file that WebKit's build files leave out on Android.
# ICU, the Unicode library that JavaScriptCore needs, is built from its own release and linked in,
# with English locale data only. The build writes a manifest and the licence notices beside the
# libraries.
#
#   scripts/build-webkit.sh [abi ...]     default: arm64-v8a x86_64
#
# It needs the NDK and the SDK's CMake, the host's perl, python3, ruby and gperf, and Bun for the
# manifest and notices. Set JOBS to limit the compile jobs.
set -Eeuo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

ENGINE=webkit2545
# The oldest Android version that the library runs on.
API_LEVEL=29
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN)}"
CMAKE_TOOLS="${SDK}/cmake/3.22.1/bin"

WEBKIT_URL="https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz"
WEBKIT_SHA256="006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1"
WEBKIT_VERSION="2.54.5"
ICU_URL="https://github.com/unicode-org/icu/releases/download/release-79.1"
ICU_VERSION="79.1"
ICU_SOURCE_SHA256="06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99"
ICU_DATA_SHA256="b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224"
API_MAP="${ROOT}/scripts/jsc-api.map"
ICU_DATA_FILTER="${ROOT}/scripts/icu-data-filter.json"
WEBKIT_PATCH="${ROOT}/scripts/webkit-android.patch"

WORK="${DOWNLOADS}/${ENGINE}"
WEBKIT="${WORK}/webkitgtk-2.54.5"
ICU="${WORK}/icu/source"
MARKER="${WORK}/.source-inputs"
trap 'echo "error: the build stopped. Its logs are in ${WORK}" >&2' ERR

ICU_BASE_FLAGS="-O2 -fPIC -ffunction-sections -fdata-sections"
WEBKIT_BASE_FLAGS="-g0"
WEBKIT_CXX_BASE_FLAGS="-g0 -DU_STATIC_IMPLEMENTATION=1"
# CMake and the compiler can spell a path under /private/tmp as /tmp. Map each spelling.
PREFIX_MAP_FLAGS=()
add_prefix_maps() {
	local source="$1" target="$2" alias
	local sources=("${source}")
	if [[ "${source}" == /private/* ]]; then
		sources+=("${source#/private}")
	fi
	case "${source}" in
		/tmp | /tmp/* | /var | /var/*) sources+=("/private${source}") ;;
	esac
	for alias in "${sources[@]}"; do
		PREFIX_MAP_FLAGS+=("-ffile-prefix-map=${alias}=${target}" "-fmacro-prefix-map=${alias}=${target}")
	done
}
add_prefix_maps "${WORK}" /webkit
add_prefix_maps "${NDK}" /ndk
add_prefix_maps "${ROOT}" /jsc-choice
PREFIX_MAP_LIST="${PREFIX_MAP_FLAGS[*]}"
LINKER_FLAGS="-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined -Wl,--version-script=${API_MAP}"
LINKER_FLAGS_DESC="-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined -Wl,--version-script=<root>/scripts/jsc-api.map"

inputs_hash() {
	{
		printf '%s\n' "${WEBKIT_URL}" "${WEBKIT_SHA256}" "${ICU_URL}" "${ICU_VERSION}" \
			"${ICU_SOURCE_SHA256}" "${ICU_DATA_SHA256}"
		for file in "${WEBKIT_PATCH}" "${ICU_DATA_FILTER}" "${API_MAP}"; do
			shasum -a 256 "${file}" | awk '{print $1}'
		done
	} | shasum -a 256 | awk '{print $1}'
}

INPUT_HASH="$(inputs_hash)"

unpack() {
	fetch "${WEBKIT_URL}" "${WEBKIT_SHA256}" "${DOWNLOADS}/webkitgtk-${WEBKIT_VERSION}.tar.xz"
	fetch "${ICU_URL}/icu4c-${ICU_VERSION}-sources.tgz" "${ICU_SOURCE_SHA256}" \
		"${DOWNLOADS}/icu4c-${ICU_VERSION}-sources.tgz"
	fetch "${ICU_URL}/icu4c-${ICU_VERSION}-data.zip" "${ICU_DATA_SHA256}" \
		"${DOWNLOADS}/icu4c-${ICU_VERSION}-data.zip"
	mkdir -p "${WORK}"
	if [[ -f "${MARKER}" && "$(cat "${MARKER}")" == "${INPUT_HASH}" && -d "${WEBKIT}" && -d "${ICU}" ]]; then
		return
	fi
	# A missing marker or a changed input rebuilds every source and build product from the pinned
	# inputs, so that no stale or partly patched tree can be reused.
	echo "Unpacking pinned sources and applying the patch"
	rm -rf "${WEBKIT}" "${WORK}/icu" "${WORK}/icu-host" "${WORK}/build-"* "${WORK}/icu-"*
	tar -xJf "${DOWNLOADS}/webkitgtk-${WEBKIT_VERSION}.tar.xz" -C "${WORK}"
	patch -s -d "${WEBKIT}" -p1 <"${WEBKIT_PATCH}"
	tar -xzf "${DOWNLOADS}/icu4c-${ICU_VERSION}-sources.tgz" -C "${WORK}"
	# The source archive holds packed data, which cannot be filtered. The data archive can.
	rm -rf "${ICU}/data"
	unzip -qo "${DOWNLOADS}/icu4c-${ICU_VERSION}-data.zip" -d "${ICU}"
	printf '%s\n' "${INPUT_HASH}" >"${MARKER}"
}

# ICU's build runs its own tools, so the host needs a build before any Android build can start.
build_host_icu() {
	[[ -f "${WORK}/icu-host/bin/icupkg" ]] && return
	mkdir -p "${WORK}/icu-host"
	(
		cd "${WORK}/icu-host"
		ICU_DATA_FILTER_FILE="${ICU_DATA_FILTER}" "${ICU}/configure" \
			--enable-static --disable-shared --disable-tests --disable-samples --disable-extras
		make -j"${JOBS}"
	) >"${WORK}/icu-host.log" 2>&1
}

build_icu() {
	local abi="$1" triple="$2" prefix="${WORK}/icu-$1"
	[[ -f "${prefix}/lib/libicudata.a" && -f "${prefix}/lib/libicui18n.a" && -f "${prefix}/lib/libicuuc.a" ]] && return
	mkdir -p "${prefix}-build"
	local flags="${ICU_BASE_FLAGS} ${PREFIX_MAP_LIST}"
	(
		cd "${prefix}-build"
		export CC="${NDK_TOOLS}/${triple}${API_LEVEL}-clang" CXX="${NDK_TOOLS}/${triple}${API_LEVEL}-clang++"
		export AR="${NDK_TOOLS}/llvm-ar" RANLIB="${NDK_TOOLS}/llvm-ranlib"
		export CFLAGS="${flags}" CXXFLAGS="${flags}"
		export ICU_DATA_FILTER_FILE="${ICU_DATA_FILTER}"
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
		-DCMAKE_C_FLAGS="${WEBKIT_BASE_FLAGS} ${PREFIX_MAP_LIST}" \
		-DCMAKE_CXX_FLAGS="${WEBKIT_CXX_BASE_FLAGS} ${PREFIX_MAP_LIST}" \
		-DCMAKE_SHARED_LINKER_FLAGS="${LINKER_FLAGS}" \
		-DCMAKE_CXX_STANDARD_LIBRARIES="-latomic -lm -llog -Wl,-soname,libjsc.so" >"${build}.log" 2>&1
	"${CMAKE_TOOLS}/ninja" -C "${build}" -j "${JOBS}" JavaScriptCore >>"${build}.log" 2>&1
	mkdir -p "${ENGINES}/${ENGINE}/jniLibs/${abi}"
	"${NDK_TOOLS}/llvm-strip" "${build}/lib/libJavaScriptCore.so" \
		-o "${ENGINES}/${ENGINE}/jniLibs/${abi}/libjsc.so"
}

unpack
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
	bun "${ROOT}/scripts/check-alignment.ts" "${ENGINES}/${ENGINE}/jniLibs/${abi}/libjsc.so"
	bun "${ROOT}/scripts/check-exports.ts" \
		--library="${ENGINES}/${ENGINE}/jniLibs/${abi}/libjsc.so" \
		--headers="${ENGINES}/${ENGINE}/include/JavaScriptCore" \
		--map-file="${API_MAP}" \
		--ndk-tools="${NDK_TOOLS}"
done
bun "${ROOT}/scripts/manifest.ts" \
	--root="${ROOT}" \
	--out="${ENGINES}/${ENGINE}/build-manifest.json" \
	--abis="$(IFS=,; echo "$*")" \
	--api-level="${API_LEVEL}" \
	--ndk="${NDK}" \
	--ndk-tools="${NDK_TOOLS}" \
	--cmake-tools="${CMAKE_TOOLS}" \
	--webkit-url="${WEBKIT_URL}" \
	--webkit-version="${WEBKIT_VERSION}" \
	--webkit-sha256="${WEBKIT_SHA256}" \
	--icu-url="${ICU_URL}" \
	--icu-version="${ICU_VERSION}" \
	--icu-source-sha256="${ICU_SOURCE_SHA256}" \
	--icu-data-sha256="${ICU_DATA_SHA256}" \
	--marker="${INPUT_HASH}" \
	--prefix-maps="<work>=/webkit <ndk>=/ndk <root>=/jsc-choice" \
	--c-flags="${WEBKIT_BASE_FLAGS} <prefix maps>" \
	--cxx-flags="${WEBKIT_CXX_BASE_FLAGS} <prefix maps>" \
	--icu-c-flags="${ICU_BASE_FLAGS} <prefix maps>" \
	--icu-cxx-flags="${ICU_BASE_FLAGS} <prefix maps>" \
	--linker-flags="${LINKER_FLAGS_DESC}"
bun "${ROOT}/scripts/notices.ts" --work="${WORK}" --out="${ENGINES}/${ENGINE}" --ndk="${NDK}"
shasum -a 256 "${ENGINES}/${ENGINE}"/jniLibs/*/libjsc.so
