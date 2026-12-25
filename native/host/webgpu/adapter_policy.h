#pragma once

#include <webgpu/webgpu.h>

#include <cstddef>
#include <string>
#include <string_view>

namespace null3d::host::webgpu {

namespace detail {

inline bool IsAsciiSpace(char c) {
	return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

inline std::string_view TrimAscii(std::string_view text) {
	while (!text.empty() && IsAsciiSpace(text.front())) text.remove_prefix(1);
	while (!text.empty() && IsAsciiSpace(text.back())) text.remove_suffix(1);
	return text;
}

inline char AsciiLower(char c) {
	return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c;
}

inline bool EqualsIgnoreCaseAscii(std::string_view left, std::string_view right) {
	if (left.size() != right.size()) return false;
	for (size_t i = 0; i < left.size(); ++i) {
		if (AsciiLower(left[i]) != AsciiLower(right[i])) return false;
	}
	return true;
}

} // namespace detail

// The reason that a native adapter is not a usable hardware graphics device, or an empty string
// when it is usable. The native host rejects a software fallback adapter before any script sees it;
// real Vulkan, Metal and OpenGL adapters, and adapters with unknown vendor names, pass.
inline std::string AdapterRejectionReason(
	WGPUBackendType backend, WGPUAdapterType type, std::string_view device) {
	if (backend == WGPUBackendType_Null) {
		return "the WebGPU adapter uses the Null backend";
	}
	if (type == WGPUAdapterType_CPU) {
		return "the WebGPU adapter is a CPU software fallback";
	}
	const std::string_view name = detail::TrimAscii(device);
	if (detail::EqualsIgnoreCaseAscii(name, "Null backend")) {
		return "the WebGPU adapter reports the Null backend";
	}
	return {};
}

} // namespace null3d::host::webgpu
