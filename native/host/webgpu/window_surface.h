#pragma once

#include <webgpu/webgpu.h>

#include <chrono>
#include <cstdint>
#include <memory>
#include <utility>

namespace null3d::host::webgpu {

// A Dawn device that stays alive as long as the reference.
using DeviceReference = std::shared_ptr<WGPUDeviceImpl>;
// Turns true once the GPU has ended the work that a device submitted before the mark.
using WorkMark = std::shared_ptr<bool>;

// What the window surface needs from the platform and from Dawn.
class WindowSurfaceSystem {
public:
	virtual ~WindowSurfaceSystem() = default;

	// Changes each time the platform attaches, replaces or releases its window.
	virtual uint64_t WindowGeneration() const = 0;
	// Makes a surface for the current window, or returns null when there is none.
	virtual WGPUSurface CreateSurface() = 0;
	// Gives up a surface and starts its destruction, which ends later when the device used it.
	virtual void ReleaseSurface(WGPUSurface surface, const DeviceReference& device) = 0;
	// True once every released surface is destroyed, waiting for that at most this long.
	virtual bool WaitForReleasedSurfaces(std::chrono::milliseconds limit) = 0;
	// True when the system frees a window's replaced images while the GPU can still draw to them.
	virtual bool FreesImagesInUse() const = 0;
	// Marks the end of the work that the device has submitted so far.
	virtual WorkMark MarkWork(const DeviceReference& device) = 0;
	// True once the GPU has reached the device's mark, waiting at most this long.
	virtual bool WaitForWork(
		const DeviceReference& device, const WorkMark& mark, std::chrono::milliseconds limit) = 0;
};

// Owns the one graphics surface of the platform's window.
//
// A window takes one surface at a time. An app that pauses and resumes while its window stays gets a
// new window generation for the same window, and Dawn destroys a released surface only after later
// GPU work completes. So a new surface waits until the old one is destroyed. All calls run on the
// JavaScript thread.
class WindowSurface {
public:
	using Clock = std::chrono::steady_clock;

	explicit WindowSurface(WindowSurfaceSystem& system) : system_(system) {}
	~WindowSurface() { Release(); }

	WindowSurface(const WindowSurface&) = delete;
	WindowSurface& operator=(const WindowSurface&) = delete;

	// The surface of the current window, for this device or for any device. Dawn cannot hand a surface
	// from one device to another, so another device gets a new one. Null when there is no window, or
	// when the previous surface is not destroyed yet; releasing() tells the two apart.
	WGPUSurface Ensure(WGPUDevice device = nullptr);
	// The surface that Ensure last gave, which can belong to an earlier window.
	WGPUSurface current() const { return surface_; }
	// The window generation of the current surface.
	uint64_t generation() const { return generation_; }
	// True while a released surface still holds its window.
	bool releasing() const { return releasing_; }
	// Records the device that draws to the surface, whose GPU work its destruction waits for.
	void UseDevice(DeviceReference device) {
		device_ = std::move(device);
		frames_end_.reset();
	}
	// True when a device drew to the current surface.
	bool used() const { return device_ != nullptr; }
	// Makes the surface ready for a configuration that replaces its images. On a system that frees the
	// replaced images at once, it waits until the GPU has ended the frames that draw to them, because
	// some GPUs are lost otherwise. Returns false when the wait ran out. A later call waits for the
	// same frames, not for those that were drawn off screen meanwhile.
	bool FinishFrames();
	// True when the surface belongs to a window that was replaced or released.
	bool IsStale() const;
	// Gives up the surface, so that the next Ensure makes a new one.
	void Release();
	// Gives up the surface and waits until it is destroyed. Returns false when the wait ran out.
	bool Destroy();

	// Counts a frame that the window refused. The first frame of a run starts its clock.
	void NoteRefusal(Clock::time_point now);
	// Ends a run of refusals and returns its frames.
	uint32_t NoteAccepted();
	// True when the window has refused every frame for longer than a system transition takes.
	bool RefusalIsLasting(Clock::time_point now) const;
	uint32_t refused_frames() const { return refused_frames_; }

private:
	bool WaitUntilDestroyed();

	WindowSurfaceSystem& system_;
	WGPUSurface surface_ = nullptr;
	DeviceReference device_;
	// The end of the frames that drew to the surface, while a new configuration waits for them.
	WorkMark frames_end_;
	uint64_t generation_ = 0;
	bool releasing_ = false;
	uint32_t refused_frames_ = 0;
	Clock::time_point refused_since_{};
};

} // namespace null3d::host::webgpu
