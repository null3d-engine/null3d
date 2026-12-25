#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <unordered_map>
#include <utility>
#include <vector>

namespace null3d::host {

// Guards the calls that use the platform's window against the window going away.
//
// The system may take a window back as soon as the platform's thread returns from the notice. The
// graphics calls that use the window run on another thread, so each one enters the gate with the
// window generation that it expects. A change turns away later calls at once and never waits: when a
// call still holds the gate, the old window's release runs when the last such call leaves. A script, a
// shader compile and the GPU's work run outside it.
class WindowGate {
public:
	// Runs when no graphics call holds the gate. It runs outside every lock of the gate.
	using Release = std::function<void()>;

	// One graphics call inside the gate. Leaving the gate runs the releases that waited for it.
	class Entry {
	public:
		Entry() = default;
		Entry(Entry&& other) noexcept : lock_(std::move(other.lock_)), gate_(other.gate_) {
			other.gate_ = nullptr;
		}
		Entry& operator=(Entry&& other) noexcept {
			if (this == &other) return *this;
			Leave();
			lock_ = std::move(other.lock_);
			gate_ = other.gate_;
			other.gate_ = nullptr;
			return *this;
		}
		Entry(const Entry&) = delete;
		Entry& operator=(const Entry&) = delete;
		~Entry() { Leave(); }

		bool owns_lock() const { return lock_.owns_lock(); }
		explicit operator bool() const { return owns_lock(); }

	private:
		friend class WindowGate;
		Entry(std::unique_lock<std::mutex> lock, WindowGate* gate)
			: lock_(std::move(lock)), gate_(gate) {}
		void Leave() {
			if (lock_.owns_lock()) lock_.unlock();
			WindowGate* gate = std::exchange(gate_, nullptr);
			if (gate != nullptr) gate->RunDue();
		}

		std::unique_lock<std::mutex> lock_;
		WindowGate* gate_ = nullptr;
	};

	uint64_t generation() const { return generation_.load(); }

	// Enters for one window call. The entry is empty when the window changed since the generation.
	Entry Enter(uint64_t generation) {
		std::unique_lock<std::mutex> lock(mutex_);
		if (generation_.load() != generation) return {};
		return Entry(std::move(lock), this);
	}

	// Starts a new generation at once and never waits. `release` runs now when no graphics call holds
	// the gate, else when the last one leaves. Releases queued before it run in order.
	void Change(Release release) {
		generation_.fetch_add(1);
		// A try of the gate that fails queues the release. A release that a runner did not see is
		// caught by its next pass, or by this thread's second try, so no wake-up is lost.
		if (std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock); lock.owns_lock()) {
			{
				std::lock_guard<std::mutex> queue(pending_mutex_);
				pending_.push_back(std::move(release));
			}
			lock.unlock();
			RunDue();
			return;
		}
		{
			std::lock_guard<std::mutex> lock(pending_mutex_);
			pending_.push_back(std::move(release));
		}
		if (std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock); lock.owns_lock()) {
			lock.unlock();
			RunDue();
		}
	}

private:
	// The caller has left the gate (or holds it without needing it). Runs the queued releases when it
	// can take the gate, and looks again after each pass because a change can queue one while this
	// thread held the gate. When it cannot take the gate, a later call or change runs them.
	void RunDue() {
		for (;;) {
			std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
			if (!lock.owns_lock()) return;
			std::vector<Release> due;
			{
				std::lock_guard<std::mutex> queue(pending_mutex_);
				due.swap(pending_);
			}
			lock.unlock();
			if (due.empty()) return;
			for (Release& release : due) {
				if (release) release();
			}
		}
	}

	std::mutex mutex_;
	std::atomic<uint64_t> generation_{0};
	std::mutex pending_mutex_;
	std::vector<Release> pending_;
};

} // namespace null3d::host
