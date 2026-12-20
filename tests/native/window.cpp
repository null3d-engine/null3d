// Checks the rules for the one graphics surface of a window, with a system that stands in for
// Android and Dawn. The window takes one connection at a time, and a surface that a device drew to
// lets go of the window only when that device's later work ends. A new configuration frees the images
// of the previous one at once, as Android 11 and older do, or keeps them until the GPU is done.

#include "webgpu/window_surface.h"
#include "window_gate.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <map>
#include <string>
#include <thread>
#include <vector>

namespace {

using null3d::host::WindowGate;
using null3d::host::webgpu::DeviceReference;
using null3d::host::webgpu::WindowSurface;
using null3d::host::webgpu::WindowSurfaceSystem;
using null3d::host::webgpu::WorkMark;
using std::chrono::milliseconds;

int g_failures = 0;

void Check(bool ok, const std::string& what) {
	if (ok) return;
	std::fprintf(stderr, "window: %s\n", what.c_str());
	++g_failures;
}

// A window system with one connection for each window, and a GPU whose work ends on request.
class FakeSystem final : public WindowSurfaceSystem {
public:
	uint64_t generation = 1;
	int window = 1;
	// The waits that end before the GPU's work does.
	int waits_before_done = 0;
	int surfaces = 0;
	int waits = 0;
	bool refused = false;
	int work_waits = 0;
	// True on a system that frees replaced images at once.
	bool frees_in_use = true;
	// The frames that were submitted, and those that the GPU has ended.
	int frames = 0;
	int frames_done = 0;
	// The last frame that drew to the images of the current configuration.
	int window_frame = 0;
	// True when a configuration freed images that the GPU still drew to.
	bool freed_in_use = false;

	uint64_t WindowGeneration() const override { return generation; }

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

	void ReleaseSurface(WGPUSurface surface, const DeviceReference& device) override {
		if (device) {
			dying_[surface] = true;
		} else {
			Destroy(surface);
		}
	}

	bool WaitForReleasedSurfaces(milliseconds) override {
		++waits;
		if (waits_before_done > 0) {
			--waits_before_done;
			return false;
		}
		for (const auto& [surface, dying] : dying_) Destroy(surface);
		dying_.clear();
		return true;
	}

	bool FreesImagesInUse() const override { return frees_in_use; }

	WorkMark MarkWork(const DeviceReference&) override {
		marks.push_back({frames, std::make_shared<bool>(frames <= frames_done)});
		return marks.back().mark;
	}

	bool WaitForWork(const DeviceReference&, const WorkMark& mark, milliseconds limit) override {
		++work_waits;
		// A GPU that hangs must not hold the script for long.
		Check(limit > milliseconds(0) && limit <= milliseconds(2000), "a wait has no short limit");
		// The GPU ends one frame during a wait.
		frames_done = std::min(frames_done + 1, frames);
		for (const Mark& one : marks) *one.mark = one.frame <= frames_done;
		return *mark;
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

	std::vector<Mark> marks;
	std::map<WGPUSurface, int> windows_;
	std::map<int, WGPUSurface> connected_;
	std::map<WGPUSurface, bool> dying_;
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
	++system.generation;
	system.waits_before_done = 2;
	for (int frame = 0; frame < 2; ++frame) {
		Check(window.Ensure() == nullptr, "a surface was made while the old one held the window");
		Check(window.releasing(), "the window does not say that a surface is still in use");
	}
	Check(system.surfaces == 1, "a surface was made before the old one was destroyed");
	Draw(system, window, "after the slow release");
	Check(!window.releasing() && system.waits == 3, "the release did not end with its wait");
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
	Check(system.waits == 0, "an unused surface was waited for");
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
	Check(window.NoteAccepted() == 5 && window.NoteAccepted() == 0, "the refused frames are wrong");
	window.NoteRefusal(start + std::chrono::seconds(60));
	Check(!window.RefusalIsLasting(start + std::chrono::seconds(61)), "a new refusal kept the old clock");
}

void CheckGate() {
	WindowGate gate;
	const uint64_t first = gate.generation();
	Check(gate.Enter(first).owns_lock(), "a call could not use the current window");
	std::atomic<bool> entered{false};
	std::atomic<bool> finished{false};
	std::thread call([&] {
		const WindowGate::Entry entry = gate.Enter(first);
		entered = entry.owns_lock();
		std::this_thread::sleep_for(milliseconds(50));
		finished = true;
	});
	while (!entered) std::this_thread::yield();
	Check(gate.Change(milliseconds(5000)) && finished, "a change did not wait for a running call");
	call.join();
	Check(!gate.Enter(first).owns_lock(), "a call used a window that went away");

	const uint64_t second = gate.generation();
	std::atomic<bool> leave{false};
	entered = false;
	std::thread stuck([&] {
		const WindowGate::Entry entry = gate.Enter(second);
		entered = entry.owns_lock();
		while (!leave) std::this_thread::sleep_for(milliseconds(1));
	});
	while (!entered) std::this_thread::yield();
	Check(!gate.Change(milliseconds(20)), "a change did not report a call that still runs");
	leave = true;
	stuck.join();
}

} // namespace

int main() {
	CheckSameWindow();
	CheckSlowRelease();
	CheckNewSize();
	CheckNewDevice();
	CheckStaleSurface();
	CheckMissingWindow();
	CheckRefusals();
	CheckGate();
	if (g_failures > 0) return 1;
	std::printf("the window keeps to one surface at a time\n");
	return 0;
}
