// Checks the native adapter policy: a Null backend, a Null backend name or a CPU adapter is
// rejected, and real hardware adapters and unknown vendors pass.

#include "webgpu/adapter_policy.h"

#include <cstdio>
#include <cstdlib>
#include <string>

namespace {

using null3d::host::webgpu::AdapterRejectionReason;

[[noreturn]] void Fail(const std::string& what) {
	std::fprintf(stderr, "adapter policy: %s\n", what.c_str());
	std::exit(1);
}

void ExpectRejected(
	WGPUBackendType backend, WGPUAdapterType type, const char* device, const char* what) {
	const std::string reason = AdapterRejectionReason(backend, type, device == nullptr ? "" : device);
	if (reason.empty()) Fail(std::string("accepted ") + what);
}

void ExpectUsable(
	WGPUBackendType backend, WGPUAdapterType type, const char* device, const char* what) {
	const std::string reason = AdapterRejectionReason(backend, type, device == nullptr ? "" : device);
	if (!reason.empty()) Fail(std::string("rejected ") + what + ": " + reason);
}

} // namespace

int main() {
	ExpectRejected(WGPUBackendType_Null, WGPUAdapterType_Unknown, "anything", "Null backend type");
	ExpectRejected(WGPUBackendType_Vulkan, WGPUAdapterType_Unknown, "Null backend", "Null name");
	ExpectRejected(WGPUBackendType_Vulkan, WGPUAdapterType_Unknown, "NULL BACKEND", "Null name upper");
	ExpectRejected(WGPUBackendType_Vulkan, WGPUAdapterType_Unknown, "  Null Backend  ", "Null name spaced");
	ExpectRejected(WGPUBackendType_Vulkan, WGPUAdapterType_CPU, "SwiftShader", "CPU adapter");
	ExpectRejected(WGPUBackendType_Null, WGPUAdapterType_Unknown, "", "Null backend type with empty name");

	ExpectUsable(WGPUBackendType_Vulkan, WGPUAdapterType_DiscreteGPU, "PowerVR Rogue GE8320", "Vulkan PowerVR");
	ExpectUsable(WGPUBackendType_Vulkan, WGPUAdapterType_IntegratedGPU, "Mali-G715", "Vulkan Mali");
	ExpectUsable(WGPUBackendType_Vulkan, WGPUAdapterType_Unknown, "Unknown Vendor GPU", "unknown vendor");
	ExpectUsable(WGPUBackendType_Metal, WGPUAdapterType_IntegratedGPU, "Apple M3", "Metal Apple");
	ExpectUsable(WGPUBackendType_OpenGL, WGPUAdapterType_DiscreteGPU, "Adreno (TM) 650", "OpenGL Adreno");
	ExpectUsable(WGPUBackendType_Vulkan, WGPUAdapterType_Unknown, "", "empty device name on a real backend");
	std::printf("adapter policy: all checks passed\n");
	return 0;
}
