# Shared by the scripts that put an engine in place. Source it; do not run it.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOWNLOADS="${ROOT}/downloads"
ENGINES="${ROOT}/engines"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
NDK="${ANDROID_NDK_HOME:-${SDK}/ndk/28.2.13676358}"
NDK_TOOLS="${NDK}/toolchains/llvm/prebuilt/darwin-x86_64/bin"
[[ -d "${NDK_TOOLS}" ]] || NDK_TOOLS="${NDK}/toolchains/llvm/prebuilt/linux-x86_64/bin"

# The headers of the C API. A package ships many private headers beside them, and the test apps
# must compile against the public ones alone.
API_HEADERS=(JavaScript.h JSBase.h JSContextRef.h JSObjectRef.h JSStringRef.h JSTypedArray.h
	JSValueRef.h WebKitAvailability.h)

# Downloads a file once and refuses it unless its SHA-256 is the pinned one.
fetch() {
	local url="$1" sha="$2" file="$3"
	if [[ ! -f "${file}" ]]; then
		echo "Downloading ${url}"
		curl -fsSL "${url}" -o "${file}.part"
		mv "${file}.part" "${file}"
	fi
	if ! echo "${sha}  ${file}" | shasum -a 256 -c - >/dev/null; then
		echo "error: ${file} does not have the pinned SHA-256" >&2
		exit 1
	fi
}

copy_headers() {
	local source="$1" engine="$2"
	mkdir -p "${ENGINES}/${engine}/include/JavaScriptCore"
	for header in "${API_HEADERS[@]}"; do
		cp "${source}/${header}" "${ENGINES}/${engine}/include/JavaScriptCore/${header}"
	done
}

mkdir -p "${DOWNLOADS}" "${ENGINES}"
