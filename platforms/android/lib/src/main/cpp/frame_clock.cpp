#include "frame_clock.h"

#include <android/choreographer.h>
#include <android/looper.h>
#include <sys/eventfd.h>
#include <unistd.h>

#include <thread>
#include <utility>

namespace null3d::host {

namespace {

// How often the thread looks for work when it cannot be woken, in milliseconds.
constexpr int kPollWithoutWakeMs = 16;

} // namespace

FrameClock& FrameClock::Shared() {
	static FrameClock* clock = new FrameClock();
	return *clock;
}

FrameClock::FrameClock() {
	wake_fd_ = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
	std::thread([this] { ThreadMain(); }).detach();
}

uint64_t FrameClock::Attach(
	std::function<bool()> wants_frame, std::function<void(int64_t)> on_frame) {
	std::lock_guard<std::mutex> lock(mutex_);
	clients_[++last_id_] = Client{std::move(wants_frame), std::move(on_frame)};
	return last_id_;
}

void FrameClock::Detach(uint64_t id) {
	std::lock_guard<std::mutex> lock(mutex_);
	clients_.erase(id);
}

void FrameClock::Wake() {
	if (wake_fd_ < 0) return;
	const uint64_t one = 1;
	ssize_t ignored = write(wake_fd_, &one, sizeof one);
	(void)ignored;
}

void FrameClock::ThreadMain() {
	ALooper* looper = ALooper_prepare(ALOOPER_PREPARE_ALLOW_NON_CALLBACKS);
	if (looper == nullptr) return;
	const bool can_wake = wake_fd_ >= 0 &&
		ALooper_addFd(looper, wake_fd_, 0, ALOOPER_EVENT_INPUT, nullptr, nullptr) != -1;
	AChoreographer* choreographer = AChoreographer_getInstance();
	if (choreographer == nullptr) return;
	for (;;) {
		{
			std::lock_guard<std::mutex> lock(mutex_);
			for (const auto& [id, client] : clients_) {
				if (!client.wants_frame()) continue;
				AChoreographer_postFrameCallback64(
					choreographer, &FrameClock::OnFrame, reinterpret_cast<void*>(id));
			}
		}
		int fd = -1;
		ALooper_pollOnce(can_wake ? -1 : kPollWithoutWakeMs, &fd, nullptr, nullptr);
		if (can_wake && fd == wake_fd_) {
			uint64_t drained = 0;
			while (read(wake_fd_, &drained, sizeof drained) == static_cast<ssize_t>(sizeof drained)) {
			}
		}
	}
}

void FrameClock::OnFrame(int64_t frame_time_nanos, void* id) {
	FrameClock& clock = Shared();
	std::lock_guard<std::mutex> lock(clock.mutex_);
	// A host can close while its frame is on the way.
	const auto client = clock.clients_.find(reinterpret_cast<uint64_t>(id));
	if (client != clock.clients_.end()) client->second.on_frame(frame_time_nanos);
}

} // namespace null3d::host
