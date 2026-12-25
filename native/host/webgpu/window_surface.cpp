#include "window_surface.h"

#include <utility>

namespace null3d::host::webgpu {

namespace {

// The longest wait for the GPU work that uses the window's old surface or its old images. It covers
// the frames of a slow GPU. Only the JavaScript thread waits. When the wait runs out, the frame draws
// off screen, and the next try goes on with the same wait.
constexpr std::chrono::milliseconds kWorkWait{2000};

// The time after which a window that refuses every frame is a fault that the engine reports.
constexpr std::chrono::seconds kRefusalLimit{5};

} // namespace

WGPUSurface WindowSurface::Ensure(WGPUDevice device) {
	// The generation is read before the surface is made, so a window that changes in between leaves
	// this surface out of date, never wrongly current.
	const uint64_t generation = system_.WindowGeneration();
	const uint64_t window = system_.WindowId();
	const bool other_device = device != nullptr && device_ != nullptr && device_.get() != device;
	if (generation != generation_ || other_device) Release();
	if (surface_ != nullptr) return surface_;
	// A wait that ran out or met the host's end keeps this start from trying the held window again.
	if (previous_release_ != PreviousRelease::Released) return nullptr;
	if (!WaitUntilDestroyed(kWorkWait)) return nullptr;
	previous_release_ = system_.WaitForPreviousRelease(window);
	if (previous_release_ != PreviousRelease::Released) return nullptr;
	surface_ = system_.CreateSurface();
	generation_ = generation;
	window_id_ = window;
	return surface_;
}

void WindowSurface::Release() {
	WGPUSurface released = std::exchange(surface_, nullptr);
	DeviceReference device = std::exchange(device_, nullptr);
	frames_end_.reset();
	if (released == nullptr) return;
	system_.ReleaseSurface(released);
	if (device == nullptr) return;
	// The mark stands directly behind the frames for the window. The frames that go off screen during
	// the wait come after it, so a slow GPU cannot lengthen the wait with them.
	released_end_ = system_.SubmitMark(device);
	released_device_ = std::move(device);
}

void WindowSurface::Poll() { WaitUntilDestroyed(std::chrono::milliseconds::zero()); }

bool WindowSurface::FinishFrames() {
	if (device_ == nullptr || !system_.FreesImagesInUse()) return true;
	if (frames_end_ == nullptr) frames_end_ = system_.MarkWork(device_);
	return system_.WaitForWork(device_, frames_end_, kWorkWait);
}

bool WindowSurface::IsStale() const {
	return surface_ != nullptr && system_.WindowGeneration() != generation_;
}

bool WindowSurface::Destroy() {
	Release();
	const bool destroyed = WaitUntilDestroyed(kWorkWait);
	ForgetReleased();
	return destroyed;
}

bool WindowSurface::WaitUntilDestroyed(std::chrono::milliseconds limit) {
	const auto deadline = Clock::now() + limit;
	const bool probe = limit <= std::chrono::milliseconds::zero();
	while (released_end_ != nullptr) {
		if (released_end_->reached) {
			if (released_end_->cleaned) {
				ForgetReleased();
				continue;
			}
			if (probe || Clock::now() >= deadline) return false;
			// Another call saw the end of the work first. The device then destroys the surface only when
			// later work ends.
			released_end_ = system_.SubmitMark(released_device_);
			continue;
		}
		const auto now = Clock::now();
		if (!probe && now >= deadline) return false;
		const auto remaining = probe ? std::chrono::milliseconds::zero()
									 : std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
		if (!system_.WaitForWork(released_device_, released_end_, remaining)) return false;
	}
	return true;
}

void WindowSurface::ForgetReleased() {
	released_end_.reset();
	released_device_.reset();
}

void WindowSurface::NoteRefusal(Clock::time_point now) {
	const uint64_t generation = system_.WindowGeneration();
	if (refusals_ == 0 || generation != refused_generation_) refused_since_ = now;
	refused_generation_ = generation;
	++refusals_;
}

uint32_t WindowSurface::NoteAccepted() {
	frames_end_.reset();
	return std::exchange(refusals_, 0);
}

bool WindowSurface::RefusalIsLasting(Clock::time_point now) const {
	return refusals_ > 0 && now - refused_since_ > kRefusalLimit;
}

} // namespace null3d::host::webgpu
