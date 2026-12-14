#pragma once

#include "memory_bridge.h"

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace null3d::host {

// The platform services that the core and the host use. A callback may be called from any thread
// that runs the core, so it must be safe for concurrent calls. The report callback must not call
// the core.
struct HostCallbacks {
	// A clock in milliseconds that never goes back, or null for the host's monotonic clock.
	double (*now)(void* context) = nullptr;
	void* now_context = nullptr;
	// Receives a message for the developer, or null to write it to the standard error stream.
	void (*report)(void* context, const char* bytes, size_t length) = nullptr;
	void* report_context = nullptr;
};

// One JavaScriptCore context that runs the core's calls through the glue object and wraps the core's
// memory as the memory object's buffer. A process holds one core host at a time.
class Host {
public:
	explicit Host(HostCallbacks callbacks = {});
	~Host();

	Host(const Host&) = delete;
	Host& operator=(const Host&) = delete;

	// Creates the context, installs the host callbacks, the glue object and the memory object.
	bool Initialize(std::string* error);

	// Runs a classic JavaScript script in this host's context.
	bool RunScript(const std::string& source, const std::string& filename, std::string* error);

	// Checks that memory.buffer still wraps exactly the core's current base and usable length.
	bool CheckMemoryBridge(std::string* error);

	JSContextRef context() const { return context_; }
	JSObjectRef glue_object() const { return glue_object_; }
	JSObjectRef memory_object() const { return memory_object_; }
	size_t glue_function_count() const { return glue_function_count_; }
	size_t memory_wrap_count() const { return memory_ != nullptr ? memory_->wrap_count() : 0; }
	uint32_t peak_job_workers() const {
		return peak_job_workers_.load(std::memory_order_relaxed);
	}
	uint32_t worker_threads_started() const {
		return worker_threads_started_.load(std::memory_order_relaxed);
	}
	uint32_t worker_threads_exited() const {
		return worker_threads_exited_.load(std::memory_order_relaxed);
	}
	bool engine_active() const { return engine_active_; }

	// The active host for callback entries. Worker threads use the process-wide host; the sketch
	// thread uses its current script's host.
	static Host* Current();

	// The glue calls these around core calls that control the engine's workers and memory.
	void PrepareInitEngine();
	void AfterInitEngine(uint32_t requested_workers, bool started);
	void BeforeDestroyEngine();
	void AfterDestroyEngine();
	bool RefreshMemory(JSValueRef* exception);

	// The clock and report callbacks, and the job worker lifecycle.
	double Now() const;
	void Report(const char* bytes, size_t length) const;
	void StartJobWorkers();
	void StopJobWorkers();
	size_t job_threads() const;

private:
	void ReleaseContext();
	void WorkerLoop(uint32_t index);

	HostCallbacks callbacks_;
	JSGlobalContextRef context_ = nullptr;
	JSObjectRef glue_object_ = nullptr;
	JSObjectRef memory_object_ = nullptr;
	std::unique_ptr<MemoryBridge> memory_;
	size_t glue_function_count_ = 0;
	bool core_host_set_ = false;
	bool engine_active_ = false;
	uint32_t job_worker_count_ = 0;
	mutable std::mutex workers_mutex_;
	bool stopping_workers_ = false;
	std::vector<std::thread> workers_;
	std::atomic<uint32_t> peak_job_workers_{0};
	std::atomic<uint32_t> worker_threads_started_{0};
	std::atomic<uint32_t> worker_threads_exited_{0};
};

} // namespace null3d::host
