#include "window_surface.h"

#include <utility>

namespace null3d::host::webgpu {

namespace {

// The longest wait for the GPU work that uses the window's old surface or its old images. It covers
// the frames of a slow GPU. Only the JavaScript thread waits. A frame that waits longer draws off
// screen, and the next one waits again.
constexpr std::chrono::milliseconds kWorkWait{2000};

// The time after which a window that refuses every frame is a fault that the engine reports.
constexpr std::chrono::seconds kRefusalLimit{5};

} // namespace

WGPUSurface WindowSurface::Ensure(WGPUDevice device) {
	// The generation is read before the surface is made, so a window that changes in between leaves
	// this surface out of date, never wrongly current.
	const uint64_t generation = system_.WindowGeneration();
	const bool other_device = device != nullptr && device_ != nullptr && device_.get() != device;
	if (generation != generation_ || other_device) Release();
	if (surface_ != nullptr) return surface_;
	if (!WaitUntilDestroyed()) return nullptr;
	surface_ = system_.CreateSurface();
	generation_ = generation;
	return surface_;
}

void WindowSurface::Release() {
	WGPUSurface released = std::exchange(surface_, nullptr);
	const DeviceReference device = std::exchange(device_, nullptr);
	frames_end_.reset();
	if (released == nullptr) return;
	system_.ReleaseSurface(released, device);
	if (device != nullptr) releasing_ = true;
}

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
	return WaitUntilDestroyed();
}

bool WindowSurface::WaitUntilDestroyed() {
	if (releasing_ && system_.WaitForReleasedSurfaces(kWorkWait)) releasing_ = false;
	return !releasing_;
}

void WindowSurface::NoteRefusal(Clock::time_point now) {
	if (refused_frames_ == 0) refused_since_ = now;
	++refused_frames_;
}

uint32_t WindowSurface::NoteAccepted() { return std::exchange(refused_frames_, 0); }

bool WindowSurface::RefusalIsLasting(Clock::time_point now) const {
	return refused_frames_ > 0 && now - refused_since_ > kRefusalLimit;
}

} // namespace null3d::host::webgpu
