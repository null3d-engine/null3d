// Checks the rules for the one graphics surface of a window, with a system that stands in for
// Android and Dawn. The window takes one connection at a time, and a surface that a device drew to
// lets go of the window only when that device's later work ends. A new configuration frees the images
// of the previous one at once, as Android 11 and older do, or keeps them until the GPU is done.

#include "frame_request_gate.h"
#include "webgpu/bridge_bounds.h"
#include "webgpu/window_surface.h"
#include "window_gate.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

using null3d::host::FrameRequestGate;
using null3d::host::WindowGate;
using null3d::host::webgpu::DeviceCanTickNow;
using null3d::host::webgpu::DeviceReference;
using null3d::host::webgpu::HeldWindows;
using null3d::host::webgpu::PendingUploads;
using null3d::host::webgpu::PreviousRelease;
using null3d::host::webgpu::ReaperHold;
using null3d::host::webgpu::WindowSurface;
using null3d::host::webgpu::WindowSurfaceSystem;
using null3d::host::webgpu::WorkEnd;
using null3d::host::webgpu::WaitForWorkLoop;
using null3d::host::webgpu::WorkMark;
using std::chrono::milliseconds;

int g_failures = 0;

void Check(bool ok, const std::string& what) {
	if (ok) return;
	std::fprintf(stderr, "window: %s\n", what.c_str());
	++g_failures;
}

// A window system with one connection for each window, and a GPU that ends one submission during
// each wait.
class FakeSystem final : public WindowSurfaceSystem {
public:
	uint64_t generation = 1;
	uint64_t window_id = 1;
	int window = 1;
	int surfaces = 0;
	bool refused = false;
	int work_waits = 0;
	// True on a system that frees replaced images at once.
	bool frees_in_use = true;
	// The submissions so far, and those that the GPU has ended.
	int frames = 0;
	int frames_done = 0;
	// The last frame that drew to the images of the current configuration.
	int window_frame = 0;
	// True when a configuration freed images that the GPU still drew to.
	bool freed_in_use = false;
	// True while a surface from an earlier stop waits for the reaper to end its device.
	bool held_surface = false;
	uint64_t held_window = 1;
	bool never_releases = false;
	bool stopping = false;
	int previous_release_waits = 0;
	// A GPU whose marks reach but never clean, so a release wait runs to its limit.
	bool never_cleans = false;

	uint64_t WindowGeneration() const override { return generation; }
	uint64_t WindowId() const override { return window_id; }

	WGPUSurface CreateSurface() override {
		if (window == 0) return nullptr;
		++surfaces;
		auto surface = reinterpret_cast<WGPUSurface>(static_cast<uintptr_t>(surfaces));
		windows_[surface] = window;
		return surface;
	}

	// Connects the surface to its window, as the first configuration of a surface does.
	bool Connect(WGPUSurface surface) {
		const int target = windows_.at(surface);
		const auto held = connected_.find(target);
		if (held != connected_.end() && held->second != surface) {
			refused = true;
			return false;
		}
		connected_[target] = surface;
		return true;
	}

	void ReleaseSurface(WGPUSurface surface) override { dying_[surface] = frames + 1; }

	bool FreesImagesInUse() const override { return frees_in_use; }

	WorkMark MarkWork(const DeviceReference&) override {
		marks_.push_back({frames, std::make_shared<WorkEnd>()});
		marks_.back().mark->reached = frames <= frames_done;
		return marks_.back().mark;
	}

	WorkMark SubmitMark(const DeviceReference& device) override {
		++frames;
		return MarkWork(device);
	}

	bool WaitForWork(const DeviceReference&, const WorkMark& mark, milliseconds limit) override {
		++work_waits;
		// A GPU that hangs must not hold the script for long.
		Check(limit >= milliseconds(0) && limit <= milliseconds(2000), "a wait has no short limit");
		if (mark->reached) return true;
		if (never_cleans) {
			mark->reached = true;
			return true;
		}
		End(1, true);
		return mark->reached;
	}

	PreviousRelease WaitForPreviousRelease(uint64_t window) override {
		++previous_release_waits;
		if (!held_surface || held_window != window) return PreviousRelease::Released;
		if (stopping) return PreviousRelease::Stopped;
		if (never_releases) return PreviousRelease::Held;
		// The reaper ended the device and destroyed the released surface it held.
		held_surface = false;
		End(frames, true);
		return PreviousRelease::Released;
	}

	// The GPU ends submissions. The call that sees it destroys what they used, or leaves that to the
	// end of a later submission.
	void End(int count, bool cleans) {
		frames_done = std::min(frames_done + count, frames);
		for (const Mark& one : marks_) {
			if (one.mark->reached || one.frame > frames_done) continue;
			one.mark->reached = true;
			one.mark->cleaned = cleans;
		}
		if (!cleans) return;
		for (auto one = dying_.begin(); one != dying_.end();) {
			if (one->second > frames_done) {
				++one;
				continue;
			}
			Destroy(one->first);
			one = dying_.erase(one);
		}
	}

	void Configure() {
		if (window_frame > frames_done && frees_in_use) freed_in_use = true;
	}

private:
	void Destroy(WGPUSurface surface) {
		const int target = windows_.at(surface);
		const auto held = connected_.find(target);
		if (held != connected_.end() && held->second == surface) connected_.erase(held);
	}

	struct Mark {
		int frame;
		WorkMark mark;
	};

	std::vector<Mark> marks_;
	std::map<WGPUSurface, int> windows_;
	std::map<int, WGPUSurface> connected_;
	// The released surfaces, each with the submission whose end destroys it.
	std::map<WGPUSurface, int> dying_;
};

DeviceReference FakeDevice(int which = 0) {
	static int devices[2] = {};
	return DeviceReference(reinterpret_cast<WGPUDevice>(&devices[which]), [](WGPUDevice) {});
}

void Draw(FakeSystem& system, WindowSurface& window, const char* when, int device = 0) {
	const DeviceReference user = FakeDevice(device);
	WGPUSurface surface = window.Ensure(user.get());
	Check(surface != nullptr, std::string("no surface ") + when);
	if (surface == nullptr) return;
	Check(system.Connect(surface), std::string("the window refused a second connection ") + when);
	window.UseDevice(user);
}

void CheckSameWindow() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "at the start");
	WGPUSurface first = window.current();
	Draw(system, window, "in the next frame");
	Check(window.current() == first && system.surfaces == 1, "an unchanged window got a new surface");
	// The same window comes back under a new generation, with the old surface still connected.
	++system.generation;
	Draw(system, window, "after the same window came back");
	Check(window.current() != first, "a changed window kept its old surface");
	Check(window.generation() == system.generation, "the surface has the wrong generation");
	Check(!system.refused, "two surfaces were connected to one window");
}

void CheckSlowRelease() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "at the start");
	// Two frames for the old surface are on their way, and the release adds its own submission.
	system.frames = 2;
	++system.generation;
	for (int frame = 0; frame < 2; ++frame) {
		Check(window.Ensure() == nullptr, "a surface was made while the old one held the window");
		Check(window.releasing(), "the window does not say that a surface is still in use");
		// The frames that go off screen meanwhile need no wait, or a slow GPU would never end it.
		++system.frames;
	}
	Check(system.surfaces == 1, "a surface was made before the old one was destroyed");
	Draw(system, window, "after the slow release");
	Check(!window.releasing() && system.work_waits == 3, "the release waited for later frames");
}

void CheckReleaseSeenElsewhere() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "at the start");
	++system.generation;
	window.Release();
	// Another call sees the work end, which leaves the old surface connected.
	system.End(1, false);
	Draw(system, window, "after another call saw the work end");
	Check(!system.refused, "the end of the work passed for the end of the surface");
	// The submission of a frame off screen sees the end, and destroys the old surface.
	++system.generation;
	window.Release();
	++system.frames;
	system.End(2, true);
	const int submitted = system.frames;
	Draw(system, window, "after a frame saw the work end");
	Check(system.frames == submitted && !system.refused, "a destroyed surface got a new mark");
	// The event loop looks for the end between two frames.
	++system.generation;
	window.Release();
	window.Poll();
	Check(!window.releasing(), "the event loop did not see the end of the release");
}

void CheckNewSize() {
	FakeSystem system;
	WindowSurface window(system);
	Check(window.FinishFrames() && system.work_waits == 0, "a window that nobody drew to had a wait");
	Draw(system, window, "at the start");
	WGPUSurface first = window.current();
	// Two frames for the window are on their way, so one wait is too short.
	system.frames = system.window_frame = 2;
	Check(!window.FinishFrames(), "a new size did not wait for a frame that still draws");
	// The frames that go off screen meanwhile need no wait, or a slow GPU would never end it.
	++system.frames;
	Check(window.FinishFrames(), "a new size waited for a frame that was drawn off screen");
	system.Configure();
	Check(!system.freed_in_use, "a new size freed images that the GPU still drew to");
	Check(window.current() == first, "a new size replaced the surface");
	Draw(system, window, "at the new size");
	system.frames = system.window_frame = 6;
	Check(!window.FinishFrames(), "a second new size did not wait for the frames before it");
	while (!window.FinishFrames()) {}
	// The setup fails after its wait, so the old images get another frame.
	window.NoteAccepted();
	system.frames = system.window_frame = 8;
	Check(!window.FinishFrames(), "a new size relied on the wait of a setup that failed");

	// A system that keeps the replaced images needs no wait.
	system.frees_in_use = false;
	system.work_waits = 0;
	Check(window.FinishFrames() && system.work_waits == 0, "a system that keeps its images had a wait");
}

void CheckNewDevice() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "for the first device");
	WGPUSurface first = window.current();
	Check(window.Ensure() == first, "an adapter request took the surface away");
	Draw(system, window, "for the next device", 1);
	Check(window.current() != first, "two devices shared one surface");
	Check(!system.refused, "two devices were connected to one window");
}

void CheckStaleSurface() {
	FakeSystem system;
	{
		WindowSurface window(system);
		Check(!window.IsStale() && window.Destroy(), "a window without a surface has work to do");
		Draw(system, window, "at the start");
		Check(!window.IsStale(), "a current surface is stale");
		++system.generation;
		Check(window.IsStale(), "the surface of a lost window is current");
		window.Release();
		Check(!window.IsStale() && window.releasing(), "a released surface is stale");
		Draw(system, window, "after an early release");
		Check(window.Destroy() && window.current() == nullptr, "the surface was not destroyed");
	}
	// A later owner, such as a fresh script context, draws to the same window.
	WindowSurface next(system);
	Draw(system, next, "for the next owner");
	Check(!system.refused, "two owners were connected to one window");
}

void CheckMissingWindow() {
	FakeSystem system;
	WindowSurface window(system);
	// A surface that no device drew to holds nothing, so its successor needs no wait.
	Check(window.Ensure() != nullptr, "no surface for the first window");
	++system.generation;
	system.window = 0;
	Check(window.Ensure() == nullptr && !window.releasing(), "a missing window gave a surface");
	Check(system.work_waits == 0, "an unused surface was waited for");
	++system.generation;
	system.window = 2;
	Draw(system, window, "for the next window");
}

void CheckRefusals() {
	FakeSystem system;
	WindowSurface window(system);
	const WindowSurface::Clock::time_point start{};
	Check(!window.RefusalIsLasting(start), "a fresh window refuses");
	for (int second = 0; second <= 4; ++second) window.NoteRefusal(start + std::chrono::seconds(second));
	Check(!window.RefusalIsLasting(start + std::chrono::seconds(4)), "a short refusal is a fault");
	Check(window.RefusalIsLasting(start + std::chrono::seconds(6)), "a lasting refusal is no fault");
	Check(window.NoteAccepted() == 5 && window.NoteAccepted() == 0, "the refused tries are wrong");
	window.NoteRefusal(start + std::chrono::seconds(60));
	Check(!window.RefusalIsLasting(start + std::chrono::seconds(61)), "a new refusal kept the old clock");
	// The player leaves during the refusals and comes back much later, to a new window or to this one.
	++system.generation;
	window.NoteRefusal(start + std::chrono::seconds(120));
	Check(!window.RefusalIsLasting(start + std::chrono::seconds(121)), "a new window kept the old clock");
	window.NotePause();
	window.NoteRefusal(start + std::chrono::seconds(180));
	Check(!window.RefusalIsLasting(start + std::chrono::seconds(181)), "a pause counted as a refusal");
	Check(window.RefusalIsLasting(start + std::chrono::seconds(186)), "a lasting refusal is no fault");
}

void CheckHeldSurfaceWaits(bool preReleased) {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "before a stop");
	// A mark stays pending past the wait, so the surface still holds the window while the reaper owns it.
	system.frames = 5;
	if (preReleased) {
		++system.generation;
		window.Release();
	}
	Check(!window.Destroy(), preReleased ? "an early release was called destroyed while held"
										 : "an attached surface was called destroyed while held");
	system.held_surface = true;
	system.previous_release_waits = 0;
	WindowSurface next(system);
	Draw(system, next, preReleased ? "for the next owner after an early release"
								   : "for the next owner after an attached stop");
	Check(system.previous_release_waits == 1,
		"a new surface did not wait for the held surface's release");
	Check(!system.refused, "the old surface still held the window after the reaper let it go");
}

void CheckHeldSurfaceGuardFails() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "before a stop that stays held");
	system.frames = 5;
	Check(!window.Destroy(), "a held surface was called destroyed");
	system.held_surface = true;
	system.never_releases = true;
	system.previous_release_waits = 0;
	const int surfaces = system.surfaces;
	WindowSurface next(system);
	Check(next.Ensure(FakeDevice(0).get()) == nullptr,
		"a new surface was made on a window whose old surface stayed held");
	Check(next.previousReleaseTimedOut(), "the guard wait did not report its timeout");
	Check(system.surfaces == surfaces && !system.refused,
		"the held window was configured after the guard timed out");
	const int guard_waits = system.previous_release_waits;
	Check(next.Ensure(FakeDevice(0).get()) == nullptr &&
			system.previous_release_waits == guard_waits && next.previousReleaseTimedOut(),
		"the guard waited again in the same start after it ran out");
	const int held_surfaces = system.surfaces;
	system.window_id = 2;
	system.window = 2;
	WindowSurface other(system);
	Check(other.Ensure(FakeDevice(0).get()) != nullptr &&
			other.current() != nullptr && system.surfaces == held_surfaces + 1 &&
			!other.previousReleaseTimedOut(),
		"another window waited for or refused a held surface");
	system.window_id = 1;
	system.window = 1;
	system.stopping = true;
	WindowSurface stopped(system);
	Check(stopped.Ensure(FakeDevice(0).get()) == nullptr,
		"a new surface was made while the host was ending");
	Check(stopped.previousReleaseStopped() && !stopped.previousReleaseTimedOut(),
		"the guard wait did not report the host's end");
	system.stopping = false;
	system.never_releases = false;
	WindowSurface after(system);
	Check(after.Ensure(FakeDevice(0).get()) != nullptr,
		"a new surface did not start after the held surface was released");
	Check(!after.previousReleaseTimedOut() && !after.previousReleaseStopped(),
		"a clean release kept the guard state");
}

void CheckDestroyStaysBounded() {
	FakeSystem system;
	WindowSurface window(system);
	Draw(system, window, "before a bounded stop");
	// Queued work stays ahead of the release mark past the whole bound.
	system.never_cleans = true;
	const auto began = WindowSurface::Clock::now();
	Check(!window.Destroy(), "a surface still held after the bound was called destroyed");
	const auto took = std::chrono::duration_cast<milliseconds>(
		WindowSurface::Clock::now() - began)
						  .count();
	Check(took >= 1900 && took <= 2600,
		"the release wait was not bounded to 2 s: " + std::to_string(took) + " ms");
	system.never_cleans = false;
	system.held_surface = true;
	system.previous_release_waits = 0;
	WindowSurface next(system);
	Draw(system, next, "for the next owner after a bounded stop");
	Check(system.previous_release_waits == 1,
		"a new surface did not wait after a bounded stop");
	Check(!system.refused, "the held surface still held the window after its release");
}

void CheckBridgeBounds() {
	HeldWindows windows;
	windows.Hold(7);
	Check(windows.Count(7) == 1 && windows.Count(8) == 0, "a held window was not counted alone");
	Check(windows.Wait(8, milliseconds(20), milliseconds(1), [] { return false; }) ==
			PreviousRelease::Released,
		"a wait on another window waited for a held surface");
	Check(windows.Wait(7, milliseconds(20), milliseconds(1), [] { return false; }) ==
			PreviousRelease::Held,
		"the held window's wait did not run out");
	Check(windows.Wait(7, milliseconds(20), milliseconds(1), [] { return true; }) ==
			PreviousRelease::Stopped,
		"the held window's wait did not notice the host's end");
	std::atomic<bool> returned{false};
	PreviousRelease result = PreviousRelease::Held;
	std::thread waiter([&] {
		result = windows.Wait(7, milliseconds(2000), milliseconds(1), [] { return false; });
		returned.store(true);
	});
	std::this_thread::sleep_for(milliseconds(20));
	Check(!returned.load(), "the wait returned before the surface was released");
	windows.Release(7);
	waiter.join();
	Check(result == PreviousRelease::Released && windows.Count(7) == 0,
		"the wait did not wake when the surface was released");
	windows.Release(7);
	Check(windows.Count(7) == 0, "a second release underflowed the held count");

	ReaperHold hold;
	Check(!hold.Hold(0), "a held surface was kept without a window");
	Check(hold.Hold(11) && !hold.Hold(11), "one hold was taken twice");
	hold.JobQueued();
	hold.JobQueued();
	Check(hold.JobDone() == 0 && hold.held(), "the first of two jobs released the hold");
	Check(hold.JobDone() == 11 && !hold.held(), "the last job did not release the hold");
	Check(hold.JobDone() == 0 && hold.jobs() == 0, "the job count underflowed");

	HeldWindows reaper_windows;
	ReaperHold reaper;
	Check(reaper.Hold(21), "the reaper hold failed");
	reaper_windows.Hold(21);
	reaper.JobQueued();
	reaper.JobQueued();
	std::atomic<bool> woken{false};
	PreviousRelease woken_with = PreviousRelease::Held;
	std::thread release_waiter([&] {
		woken_with = reaper_windows.Wait(21, milliseconds(2000), milliseconds(1), [] { return false; });
		woken.store(true);
	});
	std::this_thread::sleep_for(milliseconds(20));
	uint64_t released = reaper.JobDone();
	if (released != 0) reaper_windows.Release(released);
	Check(released == 0 && !woken.load(),
		"the surface was released before every reaper job of the bridge ended");
	released = reaper.JobDone();
	if (released != 0) reaper_windows.Release(released);
	release_waiter.join();
	Check(released == 21 && woken.load() && woken_with == PreviousRelease::Released &&
			reaper_windows.Count(21) == 0,
		"the last reaper job did not wake the waiter once");

	int ticks = 0;
	int calls = 0;
	const auto fake_now = [&] {
		return WindowSurface::Clock::time_point{} + milliseconds(calls++ == 0 ? 0 : 25);
	};
	Check(!WaitForWorkLoop(milliseconds(20), std::chrono::microseconds(1), fake_now,
			  [] { return false; }, [] { return false; }, [] { return true; },
			  [&] { ++ticks; }) &&
			ticks == 0,
		"the wait ticked after its deadline had passed");
	int spinning = 0;
	auto missed_now = [&] {
		return WindowSurface::Clock::time_point{} +
			milliseconds(spinning++);
	};
	Check(!WaitForWorkLoop(milliseconds(3), std::chrono::microseconds(100), missed_now,
			  [] { return false; }, [] { return false; }, [] { return false; },
			  [&] { ++ticks; }) &&
			ticks == 0,
		"the wait ticked a device that cannot tick");
	Check(!WaitForWorkLoop(milliseconds(20), std::chrono::microseconds(1), fake_now,
			  [] { return false; }, [] { return true; }, [] { return true; },
			  [&] { ++ticks; }) &&
			ticks == 0,
		"the wait ticked after the host's end");
	bool reached = false;
	Check(WaitForWorkLoop(milliseconds(20), std::chrono::microseconds(1),
			  [] { return WindowSurface::Clock::time_point{}; }, [&] { return reached; },
			  [] { return false; }, [] { return true; }, [&] { reached = true; }),
		"the wait did not finish when the mark was reached");
	Check(WaitForWorkLoop(milliseconds(0), std::chrono::microseconds(1),
			  [] { return WindowSurface::Clock::time_point{}; }, [] { return false; },
			  [] { return false; }, [] { return false; }, [&] { ++ticks; }) == false &&
			ticks == 0,
		"the zero-limit probe ticked a device that cannot tick");
	Check(DeviceCanTickNow(false, false, false) && !DeviceCanTickNow(true, false, false) &&
			!DeviceCanTickNow(false, true, false) && !DeviceCanTickNow(false, false, true),
		"a destroyed, ending or lost device was tickable");
	FrameRequestGate gate;
	Check(gate.Request(), "a request outside a frame delivery was held");
	gate.BeginDelivery();
	Check(!gate.Request() && !gate.Request(), "a request during a frame delivery passed at once");
	Check(gate.EndDelivery(true), "the deferred frame request did not pass after delivery");
	gate.BeginDelivery();
	Check(!gate.Request() && !gate.EndDelivery(false),
		"a cancelled frame callback still requested a platform frame");
	Check(!gate.EndDelivery(true), "a stale deferred request survived a delivery");
	Check(PendingUploads::kMaxPendingBatchBytes == 1024 * 1024 &&
			PendingUploads::kMaxPendingWrites == 64 &&
			PendingUploads::kLargeWriteBytes == 256 * 1024,
		"the upload bound values changed");
	PendingUploads uploads;
	auto make_mark = [] { return std::make_shared<WorkEnd>(); };
	const WorkMark first = uploads.Note(600 * 1024, false, true, false, make_mark);
	const WorkMark second = uploads.Note(400 * 1024, false, true, false, make_mark);
	Check(first && second && uploads.bytes() == 1000 * 1024 && uploads.writes() == 2,
		"two writes under the bound were not kept");
	WorkMark waited;
	Check(uploads.Reserve(
			  100 * 1024, false, [] { return true; }, [] { return false; },
			  [&](const WorkMark& mark) {
				  waited = mark;
				  return true;
			  }) &&
			waited == first && uploads.bytes() == 400 * 1024 && uploads.writes() == 1,
		"a write past the byte bound did not wait on the oldest mark");
	Check(!uploads.Note(1, false, true, true, make_mark) &&
			!uploads.Note(1, true, true, false, make_mark) &&
			!uploads.Note(1, false, false, false, make_mark),
		"a write was noted when it could not go");
	PendingUploads many;
	std::vector<WorkMark> marks;
	for (size_t i = 0; i < PendingUploads::kMaxPendingWrites; ++i)
		marks.push_back(many.Note(1, false, true, false, make_mark));
	WorkMark oldest;
	Check(many.writes() == PendingUploads::kMaxPendingWrites &&
			many.Reserve(
				1, false, [] { return true; }, [] { return false; },
				[&](const WorkMark& mark) {
					oldest = mark;
					return true;
				}) &&
			oldest == marks.front() &&
			many.writes() == PendingUploads::kMaxPendingWrites - 1 &&
			many.bytes() == PendingUploads::kMaxPendingWrites - 1,
		"a write past the write-call bound did not wait on the oldest mark");
	bool extra_waited = false;
	Check(many.Reserve(
			  0, true, [] { return true; }, [] { return false; },
			  [&](const WorkMark&) {
				  extra_waited = true;
				  return true;
			  }) &&
			!extra_waited,
		"a frame submission waited on the upload cap");
	Check(many.Reserve(100, false, [] { return true; }, [] { return true; },
			  [](const WorkMark&) { return false; }) &&
			many.writes() == 0 && many.bytes() == 0,
		"a save's write after the close was heard took the cap");
	PendingUploads stopped;
	auto allowed = true;
	stopped.Note(700 * 1024, false, true, false, make_mark);
	stopped.Note(700 * 1024, false, true, false, make_mark);
	Check(!stopped.Reserve(
			  1, false, [&] { return allowed; }, [] { return false; },
			  [&](const WorkMark&) {
				  allowed = false;
				  return false;
			  }) &&
			stopped.writes() == 0,
		"a stopped write kept its queue or was allowed");
	PendingUploads timed_out;
	timed_out.Note(700 * 1024, false, true, false, make_mark);
	timed_out.Note(700 * 1024, false, true, false, make_mark);
	Check(timed_out.Reserve(1, false, [] { return true; }, [] { return false; },
			  [](const WorkMark&) { return false; }) &&
			timed_out.writes() == 0,
		"a timed-out batch wait did not fall back to uncapped work");
	PendingUploads large;
	const WorkMark small_mark = large.Note(1, false, true, false, make_mark);
	bool small_waited = false;
	Check(!large.WaitAfterLarge(
			  small_mark, PendingUploads::kLargeWriteBytes - 1, true,
			  [&](const WorkMark&) {
				  small_waited = true;
				  return true;
			  }) &&
			!small_waited,
		"a small write waited after itself");
	const WorkMark large_mark = large.Note(PendingUploads::kLargeWriteBytes, false, true, false, make_mark);
	bool large_waited = false;
	Check(large.WaitAfterLarge(
			  large_mark, PendingUploads::kLargeWriteBytes, true,
			  [&](const WorkMark& mark) {
				  large_waited = mark == large_mark;
				  return true;
			  }) &&
			large_waited && large.writes() == 0 && large.bytes() == 0,
		"a large write was not waited for or did not drain the queue");
	PendingUploads large_timeout;
	const WorkMark lost_mark =
		large_timeout.Note(PendingUploads::kLargeWriteBytes, false, true, false, make_mark);
	Check(!large_timeout.WaitAfterLarge(
			  lost_mark, PendingUploads::kLargeWriteBytes, true,
			  [](const WorkMark&) { return false; }) &&
			large_timeout.writes() == 1,
		"a timed-out large-write wait changed the queue");
	PendingUploads lone;
	Check(lone.Reserve(8 * 1024 * 1024, false, [] { return true; }, [] { return false; },
			  [](const WorkMark&) { return false; }) &&
			lone.writes() == 0,
		"a lone write larger than the cap was refused");
	PendingUploads drawn;
	drawn.SetDrawnFrame(true);
	for (size_t i = 0; i < PendingUploads::kMaxPendingWrites; ++i)
		drawn.Note(1, false, true, false, make_mark);
	bool drawn_waited = false;
	Check(drawn.Reserve(
			  1, false, [] { return true; }, [] { return false; },
			  [&](const WorkMark&) {
				  drawn_waited = true;
				  return true;
			  }) &&
			!drawn_waited && drawn.writes() == PendingUploads::kMaxPendingWrites,
		"a drawn frame waited on the write-call cap");
	while (drawn.writes() < PendingUploads::kMaxDrawnFrameWrites)
		drawn.Note(1, false, true, false, make_mark);
	Check(drawn.Reserve(
			  1, false, [] { return true; }, [] { return false; },
			  [&](const WorkMark&) {
				  drawn_waited = true;
				  return true;
			  }) &&
			drawn_waited && drawn.writes() == PendingUploads::kMaxDrawnFrameWrites - 1,
		"a drawn frame did not keep its write-call bound");
	drawn_waited = false;
	const WorkMark drawn_large =
		drawn.Note(PendingUploads::kLargeWriteBytes, false, true, false, make_mark);
	Check(drawn.WaitAfterLarge(
			  drawn_large, PendingUploads::kLargeWriteBytes, true,
			  [&](const WorkMark&) {
				  drawn_waited = true;
				  return true;
			  }) &&
			drawn_waited,
		"a drawn frame did not wait after a large write");
	PendingUploads drawn_bytes;
	drawn_bytes.SetDrawnFrame(true);
	const WorkMark drawn_oldest = drawn_bytes.Note(700 * 1024, false, true, false, make_mark);
	Check(drawn_bytes.Reserve(
			  400 * 1024, false, [] { return true; }, [] { return false; },
			  [&](const WorkMark& mark) { return mark == drawn_oldest; }) &&
			drawn_bytes.writes() == 0 && drawn_bytes.bytes() == 0,
		"a drawn frame did not keep the byte cap");
	drawn.SetDrawnFrame(false);
	for (size_t i = 0; i < PendingUploads::kMaxPendingWrites; ++i)
		drawn.Note(1, false, true, false, make_mark);
	Check(drawn.Reserve(
			  1, false, [] { return true; }, [] { return false; },
			  [&](const WorkMark&) {
				  drawn_waited = true;
				  return true;
			  }) &&
			drawn_waited && drawn.writes() == PendingUploads::kMaxPendingWrites - 1,
		"clearing the drawn frame did not restore the strict write-call bound");
}

void CheckGate() {
	WindowGate gate;
	const uint64_t first = gate.generation();
	{
		const WindowGate::Entry entry = gate.Enter(first);
		Check(entry.owns_lock(), "a call could not use the current window");
	}
	Check(!gate.Enter(first + 1).owns_lock(), "a stale generation entered the gate");
	std::vector<int> ran;
	int releases = 0;
	const auto note = [&](int which) {
		ran.push_back(which);
		++releases;
	};

	// A change with no call inside runs its release at once.
	gate.Change([&] { note(0); });
	Check(ran.size() == 1 && ran[0] == 0, "a release on a free gate did not run at once");

	// A call inside the gate: the change returns at once, the old window is released when the call
	// leaves, and no later call enters the old window.
	const uint64_t busy = gate.generation();
	std::atomic<bool> entered{false};
	std::atomic<bool> leave{false};
	std::thread call([&] {
		const WindowGate::Entry entry = gate.Enter(busy);
		entered = entry.owns_lock();
		while (!leave) std::this_thread::sleep_for(milliseconds(1));
	});
	while (!entered) std::this_thread::yield();
	const auto before = std::chrono::steady_clock::now();
	gate.Change([&] { note(1); });
	const auto took = std::chrono::duration_cast<milliseconds>(
		std::chrono::steady_clock::now() - before)
						  .count();
	Check(took < 5, "a window change waited for a running call: " + std::to_string(took) + " ms");
	Check(releases == 1, "a window was released under a running call");
	leave = true;
	call.join();
	Check(releases == 2 && ran.back() == 1, "the release did not run when the call left");
	Check(!gate.Enter(busy).owns_lock(), "a call used a window that went away");

	// Two changes while a call runs queue both releases in order.
	const uint64_t again = gate.generation();
	entered = false;
	leave = false;
	std::thread inside([&] {
		const WindowGate::Entry entry = gate.Enter(again);
		entered = entry.owns_lock();
		while (!leave) std::this_thread::sleep_for(milliseconds(1));
	});
	while (!entered) std::this_thread::yield();
	gate.Change([&] { note(2); });
	gate.Change([&] { note(3); });
	Check(releases == 2, "a queued release ran under a call");
	leave = true;
	inside.join();
	Check(releases == 4 && ran.size() == 4 && ran[2] == 2 && ran[3] == 3,
		"two releases did not run in order");
	Check(!gate.Enter(again).owns_lock(), "a call used a window that went away");

	// A call and changes that race: every release runs once.
	constexpr int kMost = 200000;
	std::vector<std::atomic<int>> seen(kMost);
	for (std::atomic<int>& one : seen) one = 0;
	std::atomic<bool> stop{false};
	std::thread caller([&] {
		while (!stop) {
			const WindowGate::Entry entry = gate.Enter(gate.generation());
			if (entry.owns_lock()) std::this_thread::yield();
		}
	});
	int next = 0;
	const auto stressBegan = std::chrono::steady_clock::now();
	while (next < kMost && std::chrono::steady_clock::now() - stressBegan < milliseconds(300)) {
		const int which = next++;
		gate.Change([&, which] { seen[which].fetch_add(1); });
	}
	stop = true;
	caller.join();
	int ranTotal = 0;
	int ranTwice = 0;
	for (int i = 0; i < next; ++i) {
		const int times = seen[i].load();
		if (times > 0) ++ranTotal;
		if (times > 1) ++ranTwice;
	}
	Check(ranTotal == next && ranTwice == 0,
		"releases got lost or ran twice while a call raced with changes");
}

} // namespace

int main() {
	CheckSameWindow();
	CheckSlowRelease();
	CheckReleaseSeenElsewhere();
	CheckNewSize();
	CheckNewDevice();
	CheckStaleSurface();
	CheckMissingWindow();
	CheckRefusals();
	CheckHeldSurfaceWaits(false);
	CheckHeldSurfaceWaits(true);
	CheckHeldSurfaceGuardFails();
	CheckDestroyStaysBounded();
	CheckBridgeBounds();
	CheckGate();
	if (g_failures > 0) return 1;
	std::printf("the window keeps to one surface at a time\n");
	return 0;
}
