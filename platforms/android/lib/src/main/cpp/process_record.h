#pragma once

#include "webgpu/shader_store.h"

#include <cstdint>
#include <vector>

namespace null3d::host {

// What Android keeps about the end of one process of the app, in the numbers of its class
// ApplicationExitInfo.
struct ProcessRecord {
	int64_t process = 0;
	int64_t ended_ms = 0;
	int64_t reason = 0;
	int64_t status = 0;
};
static_assert(sizeof(ProcessRecord) == 4 * sizeof(int64_t), "Java writes four numbers for each process");

// How the process with this number ended, if it ended after this time. Android uses process numbers
// again, so an older record with the same number says nothing.
inline webgpu::ProcessEnd HowEnded(
	const std::vector<ProcessRecord>& records, int64_t process, int64_t after_ms) {
	enum Reason : int64_t {
		ExitSelf = 1,
		Signaled = 2,
		LowMemory = 3,
		CrashInJava = 4,
		InitializationFailure = 7,
		PackageUpdated = 16,
	};
	constexpr int64_t kKilled = 9;
	for (const ProcessRecord& record : records) {
		if (record.process != process || record.ended_ms < after_ms) continue;
		const int64_t reason = record.reason;
		const bool harmless = (reason == Signaled && record.status == kKilled) || reason == ExitSelf ||
			reason == LowMemory || reason == CrashInJava ||
			(reason >= InitializationFailure && reason <= PackageUpdated);
		return harmless ? webgpu::ProcessEnd::Harmless : webgpu::ProcessEnd::LikeADriverFault;
	}
	return webgpu::ProcessEnd::NotFound;
}

} // namespace null3d::host
