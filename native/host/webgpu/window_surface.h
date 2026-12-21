#pragma once

#include <webgpu/webgpu.h>

#include <chrono>
#include <cstdint>
#include <memory>
#include <utility>

namespace null3d::host::webgpu {

// A Dawn device that stays alive as long as the reference.
using DeviceReference = std::shared_ptr<WGPUDeviceImpl>;

// What is known about a mark behind the work that a device submitted.
struct WorkEnd {
	// The GPU has ended the work before the mark.
	bool reached = false;
	// The device had also destroyed what was released before the mark when it reported the end.
	bool cleaned = false;
};
using WorkMark = std::shared_ptr<WorkEnd>;

// What came of waiting for a surface that an earlier stop could not destroy.
enum class PreviousRelease { Released, Held, Stopped };

// What the window surface needs from the platform and from Dawn.
class WindowSurfaceSystem {
public:
	virtual ~WindowSurfaceSystem() = default;

	// Changes each time the platform attaches, replaces or releases its window.
	virtual uint64_t WindowGeneration() const = 0;
	// Identifies the platform's current window, or zero when there is none.
	virtual uint64_t WindowId() const { return 0; }
	// Makes a surface for the current window, or returns null when there is none.
	virtual WGPUSurface CreateSurface() = 0;
	// Gives up a surface. A device that used it destroys it later, behind work that follows.
	virtual void ReleaseSurface(WGPUSurface surface) = 0;
	// True when the system frees a window's replaced images while the GPU can still draw to them.
	virtual bool FreesImagesInUse() const = 0;
	// Marks the end of the work that the device has submitted so far.
	virtual WorkMark MarkWork(const DeviceReference& device) = 0;
	// Submits empty work and marks its end, so that the device can destroy what was released.
	virtual WorkMark SubmitMark(const DeviceReference& device) = 0;
	// True once the GPU has reached the device's mark, waiting at most this long.
	virtual bool WaitForWork(
		const DeviceReference& device, const WorkMark& mark, std::chrono::milliseconds limit) = 0;
	// Waits until a surface that an earlier stop could not destroy has let go of this window. Reports
	// a wait that ran out, or one that the host's end stopped.
	virtual PreviousRelease WaitForPreviousRelease(uint64_t /*window*/) {
		return PreviousRelease::Released;
	}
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
	// The window that the last surface belonged to.
	uint64_t windowId() const { return window_id_; }
	// True while a released surface still holds its window.
	bool releasing() const { return released_end_ != nullptr; }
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
	// True when the last attempt to make a surface found an earlier stop's surface still held.
	bool previousReleaseTimedOut() const {
		return previous_release_ == PreviousRelease::Held;
	}
	// True when the host ended while the last attempt waited for an earlier stop's surface.
	bool previousReleaseStopped() const {
		return previous_release_ == PreviousRelease::Stopped;
	}
	// Gives up the surface, so that the next Ensure makes a new one.
	void Release();
	// Looks, without a wait, whether the released surface is destroyed.
	void Poll();
	// Gives up the surface for good and waits until it is destroyed. Returns false when the wait ran
	// out.
	bool Destroy();

	// Counts a try that the window refused. The first one of a run starts its clock, and a new window
	// starts it again. A frame can try more than once.
	void NoteRefusal(Clock::time_point now);
	// Ends a run of refusals and returns its length. The window's images get a new frame, so the next
	// configuration waits for that one too.
	uint32_t NoteAccepted();
	// Ends a run of refusals for an app that pauses, because no frame tries the window meanwhile.
	void NotePause() { refusals_ = 0; }
	// True when the window has refused every try for longer than a system transition takes.
	bool RefusalIsLasting(Clock::time_point now) const;
	uint32_t refusals() const { return refusals_; }

private:
	bool WaitUntilDestroyed(std::chrono::milliseconds limit);
	void ForgetReleased();

	WindowSurfaceSystem& system_;
	WGPUSurface surface_ = nullptr;
	DeviceReference device_;
	// The end of the frames that drew to the surface, while a new configuration waits for them.
	WorkMark frames_end_;
	// The device of the released surface, and the work behind which it destroys that surface.
	DeviceReference released_device_;
	WorkMark released_end_;
	uint64_t generation_ = 0;
	uint64_t window_id_ = 0;
	uint32_t refusals_ = 0;
	PreviousRelease previous_release_ = PreviousRelease::Released;
	Clock::time_point refused_since_{};
	// The window that refused last.
	uint64_t refused_generation_ = 0;
};

} // namespace null3d::host::webgpu
