#pragma once

#include "window_surface.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <thread>
#include <utility>

namespace null3d::host::webgpu {

// A device that is destroyed, ending or lost may enter the library's disconnect path, so no wait
// ticks it.
inline bool DeviceCanTickNow(bool destroyed, bool destroy_pending, bool lost) {
	return !destroyed && !destroy_pending && !lost;
}

// Waits for a mark behind submitted work. The deadline is checked before every tick, and a device
// that cannot be ticked is never ticked. A limit of zero looks once without waiting.
template <typename Now, typename Reached, typename MustEnd, typename CanTick, typename Tick>
bool WaitForWorkLoop(
	std::chrono::milliseconds limit, std::chrono::microseconds poll, Now now, Reached reached,
	MustEnd must_end, CanTick can_tick, Tick tick) {
	if (limit <= std::chrono::milliseconds::zero()) {
		if (!reached() && can_tick()) tick();
		return reached();
	}
	const auto deadline = now() + limit;
	while (!reached()) {
		if (must_end()) return false;
		if (now() >= deadline) return false;
		if (can_tick()) {
			tick();
			if (reached()) break;
		}
		std::this_thread::sleep_for(poll);
	}
	return true;
}

// The upload work that one device keeps in flight. A write waits on the oldest unreached mark when
// it would pass the byte or write-call bound; a large write waits for its own mark before the
// script posts more. A single write larger than the byte bound still passes when the queue is
// empty. During a drawn frame the byte bound and a 1024-write bound apply instead of the 64-write
// bound, so a steady frame's upload batch does not wait on the previous frame's GPU work; load-only
// frames and script writes keep the 64-write bound. The 256 KB large-write wait applies in every
// frame.
class PendingUploads {
public:
	static constexpr size_t kMaxPendingBatchBytes = 1 * 1024 * 1024;
	static constexpr size_t kMaxPendingWrites = 64;
	static constexpr size_t kMaxDrawnFrameWrites = 1024;
	static constexpr size_t kLargeWriteBytes = 256 * 1024;

	// Marks the uploads that follow as those of a drawn frame.
	void SetDrawnFrame(bool enabled) { drawn_frame_ = enabled; }

	template <typename Allowed, typename EndRequested, typename Wait>
	bool Reserve(
		size_t bytes, bool submit, Allowed allowed, EndRequested end_requested, Wait wait) {
		if (!allowed()) return false;
		if (end_requested()) {
			Clear();
			return true;
		}
		if (submit) return true;
		const size_t write_limit = drawn_frame_ ? kMaxDrawnFrameWrites : kMaxPendingWrites;
		while (!pending_.empty() &&
			   (bytes_ + bytes > kMaxPendingBatchBytes || writes_ >= write_limit)) {
			const WorkMark oldest = pending_.front().mark;
			bytes_ -= pending_.front().bytes;
			pending_.pop_front();
			--writes_;
			const bool reached = wait(oldest);
			if (!reached) {
				Clear();
				return allowed() && !end_requested();
			}
			if (!allowed()) return false;
		}
		return true;
	}

	template <typename Mark>
	WorkMark Note(
		size_t bytes, bool submit, bool allowed, bool end_requested, Mark make) {
		if (submit || !allowed || end_requested) return nullptr;
		WorkMark mark = make();
		pending_.push_back({mark, bytes});
		bytes_ += bytes;
		++writes_;
		return mark;
	}

	template <typename Wait>
	bool WaitAfterLarge(const WorkMark& mark, size_t bytes, bool allowed, Wait wait) {
		if (bytes < kLargeWriteBytes || !mark || !allowed) return false;
		if (!wait(mark)) return false;
		Clear();
		return true;
	}

	void Clear() {
		pending_.clear();
		bytes_ = 0;
		writes_ = 0;
	}

	size_t bytes() const { return bytes_; }
	size_t writes() const { return writes_; }

private:
	struct Pending {
		WorkMark mark;
		size_t bytes = 0;
	};
	std::deque<Pending> pending_;
	size_t bytes_ = 0;
	size_t writes_ = 0;
	bool drawn_frame_ = false;
};

// The surfaces that earlier stops could not destroy, by the window that each holds. A wait for one
// window does not wait for another window's surface.
class HeldWindows {
public:
	using Clock = std::chrono::steady_clock;

	void Hold(uint64_t window) {
		std::lock_guard<std::mutex> lock(mutex_);
		++counts_[window];
	}

	void Release(uint64_t window) {
		std::lock_guard<std::mutex> lock(mutex_);
		const auto entry = counts_.find(window);
		if (entry == counts_.end()) return;
		if (--entry->second == 0) {
			counts_.erase(entry);
			cv_.notify_all();
		}
	}

	PreviousRelease Wait(
		uint64_t window, std::chrono::milliseconds limit, std::chrono::milliseconds poll,
		const std::function<bool()>& stopped) {
		if (window == 0) return PreviousRelease::Released;
		const auto deadline = Clock::now() + limit;
		std::unique_lock<std::mutex> lock(mutex_);
		while (HeldLocked(window) != 0) {
			if (stopped()) return PreviousRelease::Stopped;
			const auto now = Clock::now();
			if (now >= deadline) return PreviousRelease::Held;
			const auto slice = std::min(deadline, now + poll);
			if (cv_.wait_until(lock, slice, [&] { return HeldLocked(window) == 0; }))
				return PreviousRelease::Released;
		}
		return PreviousRelease::Released;
	}

	int Count(uint64_t window) const {
		std::lock_guard<std::mutex> lock(mutex_);
		return HeldLocked(window);
	}

private:
	size_t HeldLocked(uint64_t window) const {
		const auto entry = counts_.find(window);
		return entry == counts_.end() ? 0 : static_cast<size_t>(entry->second);
	}

	mutable std::mutex mutex_;
	std::condition_variable cv_;
	std::map<uint64_t, int> counts_;
};

// One bridge's held surface and the reaper jobs that carry the bridge. The surface is released once,
// after the last job of the bridge has ended its devices and the library.
class ReaperHold {
public:
	void JobQueued() { jobs_.fetch_add(1, std::memory_order_acq_rel); }

	bool Hold(uint64_t window) {
		if (window == 0) return false;
		std::lock_guard<std::mutex> lock(mutex_);
		if (held_) return false;
		held_ = true;
		window_ = window;
		return true;
	}

	uint64_t JobDone() {
		const int before = jobs_.fetch_sub(1, std::memory_order_acq_rel);
		if (before <= 0) {
			jobs_.store(0, std::memory_order_release);
			return 0;
		}
		if (before > 1) return 0;
		std::lock_guard<std::mutex> lock(mutex_);
		if (jobs_.load(std::memory_order_acquire) != 0 || !held_) return 0;
		held_ = false;
		return std::exchange(window_, 0);
	}

	bool held() const {
		std::lock_guard<std::mutex> lock(mutex_);
		return held_;
	}

	int jobs() const { return jobs_.load(std::memory_order_acquire); }

private:
	std::atomic<int> jobs_{0};
	mutable std::mutex mutex_;
	bool held_ = false;
	uint64_t window_ = 0;
};

} // namespace null3d::host::webgpu
