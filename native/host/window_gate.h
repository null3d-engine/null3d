#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <mutex>

namespace null3d::host {

// Guards the calls that use the platform's window against the window going away.
//
// The system may take a window back as soon as the platform's thread returns from the notice. The
// graphics calls that use the window run on another thread, so each one enters the gate with the
// window generation that it expects. A change first turns away later calls, then waits for a call
// that already runs. Only the calls that touch the window enter the gate. A script, a shader
// compile and the GPU's work run outside it, so the wait is as short as one window call.
class WindowGate {
public:
	using Entry = std::unique_lock<std::timed_mutex>;

	uint64_t generation() const { return generation_.load(); }

	// Enters for one window call. The entry is empty when the window changed since the generation.
	Entry Enter(uint64_t generation) {
		Entry entry(mutex_);
		if (generation_.load() != generation) return {};
		return entry;
	}

	// Starts a new generation and waits at most this long for a running window call. Returns false
	// when the call still runs after that.
	bool Change(std::chrono::milliseconds limit) {
		generation_.fetch_add(1);
		return Entry(mutex_, limit).owns_lock();
	}

private:
	std::timed_mutex mutex_;
	std::atomic<uint64_t> generation_{0};
};

} // namespace null3d::host
