// Runs a JavaScript script through the shared native host and checks the seam, the platform
// services and the job control words after it ends.
//
// Usage: null3d-host <script.js>
//        null3d-host --closing <asset-dir>  Close the built closing game while the engine works.
//        null3d-host --live <asset-dir>  Run the built live sketch and boot path headlessly.

#include "close_log.h"
#include "event_loop.h"
#include "headless_platform.h"
#include "host.h"
#include "image_decode.h"
#include "label_snapshot.h"
#include "platform.h"
#include "save_files.h"
#include "text.h"
#include "webgpu/webgpu_bridge.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <filesystem>
#include <functional>
#include <future>
#include <iostream>
#include <iterator>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include <dlfcn.h>
#include <mach/mach.h>
#include <mach/thread_info.h>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef NULL3D_EXPECTED_CORE_CALLS
#error "build tools/native/build-host.ts so NULL3D_EXPECTED_CORE_CALLS comes from null3d.h"
#endif

namespace {

bool CheckLabelSnapshotFixture(const std::string& path) {
	std::ifstream stream(path, std::ios::binary);
	if (!stream) {
		std::fprintf(stderr, "cannot read label snapshot fixture %s\n", path.c_str());
		return false;
	}
	const std::vector<uint8_t> bytes(
		(std::istreambuf_iterator<char>(stream)), std::istreambuf_iterator<char>());
	null3d::host::LabelSnapshotHeader header;
	std::string error;
	if (!null3d::host::ValidateLabelSnapshotHeader(bytes.data(), bytes.size(), &header, &error)) {
		std::fprintf(stderr, "fixture header validation failed: %s\n", error.c_str());
		return false;
	}
	if (bytes.size() != 32 + 4 * 64 || header.view_token != 7 || header.binding_epoch != 42 ||
		header.presented_frame != 1234 || header.record_count != 4) {
		std::fprintf(stderr, "fixture header fields differ\n");
		return false;
	}
	null3d::host::LabelSnapshot snapshot;
	if (!null3d::host::ParseLabelSnapshot(bytes.data(), bytes.size(), &snapshot, &error)) {
		std::fprintf(stderr, "fixture parse failed: %s\n", error.c_str());
		return false;
	}
	if (snapshot.header.view_token != 7 || snapshot.records.size() != 4) {
		std::fprintf(stderr, "parsed fixture header differs\n");
		return false;
	}
	const auto& r0 = snapshot.records[0];
	const auto& r1 = snapshot.records[1];
	const auto& r2 = snapshot.records[2];
	const auto& r3 = snapshot.records[3];
	if (r0.handle != 256 || r0.kind != 0 || r0.flags != 0) {
		std::fprintf(stderr, "fixture hidden record differs\n");
		return false;
	}
	if (r1.handle != 257 || r1.kind != 1 || r1.flags != 1 || r1.x != 320.5f || r1.y != -12.25f) {
		std::fprintf(stderr, "fixture first screen record differs\n");
		return false;
	}
	if (r2.handle != 258 || r2.kind != 1 || r2.flags != 1 || r2.x != 0.125f || r2.y != 599.875f) {
		std::fprintf(stderr, "fixture second screen record differs\n");
		return false;
	}
	const float matrix[9] = {0.75f, -0.25f, 12.5f, 0.125f, 1.5f, -3.75f, 0.0625f, -0.125f, 1.0f};
	if (r3.handle != 259 || r3.kind != 2 || r3.flags != 3) {
		std::fprintf(stderr, "fixture 3D record differs\n");
		return false;
	}
	for (size_t i = 0; i < 9; ++i) {
		if (r3.matrix[i] != matrix[i]) {
			std::fprintf(stderr, "fixture 3D matrix entry %zu differs\n", i);
			return false;
		}
	}
	auto rejectsHeader = [&](std::vector<uint8_t> copy, const char* what) {
		std::string failure;
		if (null3d::host::ValidateLabelSnapshotHeader(copy.data(), copy.size(), nullptr, &failure)) {
			std::fprintf(stderr, "fixture header change %s was accepted\n", what);
			return false;
		}
		if (failure.empty()) {
			std::fprintf(stderr, "fixture header change %s gave no reason\n", what);
			return false;
		}
		return true;
	};
	auto bad = bytes;
	bad[0] = 'X';
	if (!rejectsHeader(bad, "magic")) return false;
	bad = bytes;
	bad[4] = 2;
	if (!rejectsHeader(bad, "version")) return false;
	bad = bytes;
	bad[6] = 1;
	if (!rejectsHeader(bad, "flags")) return false;
	bad = bytes;
	bad[24] = 32;
	if (!rejectsHeader(bad, "record size")) return false;
	bad = bytes;
	bad[28] = 1;
	if (!rejectsHeader(bad, "reserved")) return false;
	bad = bytes;
	bad[20] = 5;
	if (!rejectsHeader(bad, "count")) return false;
	bad = bytes;
	bad.resize(bytes.size() - 1);
	if (!rejectsHeader(bad, "length")) return false;
	auto rejectsParse = [&](std::vector<uint8_t> copy, const char* what) {
		null3d::host::LabelSnapshot parsed;
		std::string failure;
		if (null3d::host::ParseLabelSnapshot(copy.data(), copy.size(), &parsed, &failure)) {
			std::fprintf(stderr, "fixture record change %s was accepted\n", what);
			return false;
		}
		if (failure.empty()) {
			std::fprintf(stderr, "fixture record change %s gave no reason\n", what);
			return false;
		}
		return true;
	};
	bad = bytes;
	bad[32] = 0;
	bad[33] = 0;
	bad[34] = 0;
	bad[35] = 0;
	if (!rejectsParse(bad, "handle 0")) return false;
	bad = bytes;
	bad[32 + 64] = 0;
	bad[32 + 65] = 0;
	bad[32 + 66] = 0;
	bad[32 + 67] = 0;
	if (!rejectsParse(bad, "duplicate handle")) return false;
	bad = bytes;
	bad[32 + 64 + 4] = 3;
	if (!rejectsParse(bad, "unknown kind")) return false;
	bad = bytes;
	bad[32 + 64 + 5] = 3;
	if (!rejectsParse(bad, "screen matrix flag")) return false;
	bad = bytes;
	bad[32 + 64 + 8] = 0;
	bad[32 + 64 + 9] = 0;
	bad[32 + 64 + 10] = 0xc0;
	bad[32 + 64 + 11] = 0x7f;
	if (!rejectsParse(bad, "screen NaN")) return false;
	bad = bytes;
	bad[32 + 64 + 16] = 1;
	if (!rejectsParse(bad, "screen padding")) return false;
	bad = bytes;
	bad[32 + 3 * 64 + 5] = 1;
	if (!rejectsParse(bad, "3D matrix flag")) return false;
	bad = bytes;
	bad[32 + 3 * 64 + 44] = 1;
	if (!rejectsParse(bad, "3D padding")) return false;
	return true;
}

bool WaitUntil(const std::function<bool()>& predicate, int timeout_ms) {
	const auto deadline =
		std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
	while (std::chrono::steady_clock::now() < deadline) {
		if (predicate()) return true;
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
	}
	return predicate();
}

size_t CountText(const std::string& text, const std::string& needle) {
	size_t count = 0;
	for (size_t at = 0; (at = text.find(needle, at)) != std::string::npos; at += needle.size())
		++count;
	return count;
}

bool WaitForScript(
	null3d::host::Host& host, const std::string& script, int timeout_ms,
	std::string* last_error) {
	const auto deadline =
		std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
	std::string error;
	while (std::chrono::steady_clock::now() < deadline) {
		if (host.RunScript(script, "wait-check.js", &error)) return true;
		if (last_error != nullptr) *last_error = error;
		std::this_thread::sleep_for(std::chrono::milliseconds(2));
	}
	return false;
}

// Sends touches, focus changes and a resize while a script holds the JavaScript thread. Each call
// must come back at once, and the script must see the events in the order of the calls.
bool EventsKeepTheirOrder(null3d::host::HeadlessPlatform& platform, null3d::host::Host& host) {
	using null3d::host::InputEventType;
	using null3d::host::LifecycleEvent;
	platform.EmitLifecycle(LifecycleEvent::Shown);
	std::string error;
	if (!host.RunScript(
			R"JS(globalThis.__order = [];
const order = (name) => { __order.push(name); };
const offs = [
  __null3dHost.input.observeScene(1, (event) => order(event.kind + event.pointerId)),
  __null3dHost.lifecycle.observe(order),
  __null3dHost.view.observe(1, () => order('view')),
];
globalThis.__orderOff = () => { for (const off of offs) off(); };)JS",
			"event-order-setup.js", &error)) {
		std::fprintf(stderr, "the event order setup failed: %s\n", error.c_str());
		return false;
	}
	std::atomic<bool> script_ended{false};
	std::thread script([&] {
		host.RunScript(
			"globalThis.__busy = true; const end = Date.now() + 1000; while (Date.now() < end);",
			"busy.js", nullptr);
		script_ended.store(true);
	});
	std::this_thread::sleep_for(std::chrono::milliseconds(200));
	const auto touch = [&](InputEventType type, int32_t id) {
		null3d::host::InputEvent event;
		event.type = type;
		event.pointer_id = id;
		event.pointer.kind = null3d::host::PointerKind::Touch;
		platform.PushInput(event);
	};
	touch(InputEventType::PointerDown, 21);
	platform.EmitLifecycle(LifecycleEvent::FocusLost);
	touch(InputEventType::PointerUp, 21);
	null3d::host::ViewInfo view = platform.View();
	view.width += 10;
	view.serial += 1;
	platform.SetViewInfo(view);
	touch(InputEventType::PointerDown, 22);
	host.Pause();
	host.Resume();
	touch(InputEventType::PointerUp, 22);
	platform.EmitLifecycle(LifecycleEvent::FocusGained);
	touch(InputEventType::PointerDown, 23);
	const bool waited = script_ended.load();
	script.join();
	if (waited) {
		std::fprintf(stderr, "an event waited for a running script\n");
		return false;
	}
	if (!WaitForScript(
			host,
			"if (__order.join() !== 'view,pointerdown21,hidden,pointerup21,view,pointerdown22,"
			"shown,pointerup22,pointerdown23') throw new Error(__order.join());\n"
			"__orderOff();",
			2000, &error)) {
		std::fprintf(stderr, "the events lost their order: %s\n", error.c_str());
		return false;
	}
	return true;
}

// Pauses, resumes and pauses while a script holds the JavaScript thread, and resumes while the script
// still hears of the first resume. The last call must win.
bool LastResumeShows(null3d::host::HeadlessPlatform& platform, null3d::host::Host& host) {
	platform.EmitLifecycle(null3d::host::LifecycleEvent::Shown);
	std::string error;
	if (!host.RunScript(
			R"JS(globalThis.__lives = [];
globalThis.__livesOff = __null3dHost.lifecycle.observe((event) => {
  __lives.push(event);
  const end = Date.now() + 600;
  while (event === 'shown' && __lives.length === 2 && Date.now() < end);
});)JS",
			"last-resume-setup.js", &error)) {
		std::fprintf(stderr, "the last resume setup failed: %s\n", error.c_str());
		return false;
	}
	std::thread script([&] {
		host.RunScript("const end = Date.now() + 500; while (Date.now() < end);", "busy.js", nullptr);
	});
	std::this_thread::sleep_for(std::chrono::milliseconds(200));
	host.Pause();
	host.Resume();
	host.Pause();
	script.join();
	std::this_thread::sleep_for(std::chrono::milliseconds(300));
	host.Resume();
	if (!WaitForScript(
			host,
			"if (__lives.join() !== 'hidden,shown,hidden,shown' || __null3dHost.lifecycle.hidden())\n"
			"  throw new Error(__lives.join() + ' hidden ' + __null3dHost.lifecycle.hidden());\n"
			"__livesOff();",
			2000, &error)) {
		std::fprintf(stderr, "the last resume was lost: %s\n", error.c_str());
		return false;
	}
	return true;
}

// Restarts the script context while a script works in small steps, as a load does. The restart must
// break the script off, and the new context must work.
bool RestartBreaksOffAScript(null3d::host::Host& host) {
	using Clock = std::chrono::steady_clock;
	const auto script_time = std::chrono::seconds(30);
	for (const char* step : {"__null3dHost.now()", "glue.lastErrorCode()"}) {
		std::string error;
		if (!host.RunScript(
				std::string("__null3dHost.setTimeout(() => { const end = Date.now() + 30000;"
							" while (Date.now() < end) ") + step + "; }, 0);",
				"long-load.js", &error)) {
			std::fprintf(stderr, "the long load did not start: %s\n", error.c_str());
			return false;
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(200));
		const auto start = Clock::now();
		host.EndScripts();
		if (!host.RestartScriptContext(&error) || !host.RunScript("1;", "after.js", &error)) {
			std::fprintf(stderr, "the restart during a load failed: %s\n", error.c_str());
			return false;
		}
		if (Clock::now() - start > script_time / 3) {
			std::fprintf(stderr, "the restart waited for a script that calls %s\n", step);
			return false;
		}
	}
	return true;
}

// Begins a close in the moment in which the one before it ends. The end must not wait for the new one.
bool ACloseEndsBesideTheNext() {
	for (int round = 0; round < 200; ++round) {
		std::thread next;
		bool begun = false;
		null3d::host::CloseLog* address = nullptr;
		null3d::host::CloseLog log([&](const std::string& line) {
			if (begun || line.find("ended after") == std::string::npos) return;
			begun = true;
			next = std::thread([&] { address->Step("the next close"); });
			// The log is locked here, so the next close waits for the lock before the watcher does.
			std::this_thread::sleep_for(std::chrono::milliseconds(1));
		});
		address = &log;
		log.Step("the first close");
		std::atomic<bool> ended{false};
		std::thread end([&] {
			log.End();
			ended.store(true);
		});
		if (!WaitUntil([&] { return ended.load(); }, 5000)) {
			std::fprintf(stderr, "the end of a close waits for the next one, round %d\n", round);
			std::_Exit(1);
		}
		end.join();
		next.join();
		log.End();
	}
	return true;
}

// Closes a host and looks for each step of the close in its log, in order. A step that takes long
// must be named while it still runs.
bool CloseNamesItsSteps(null3d::host::HeadlessPlatform& platform) {
	std::mutex mutex;
	std::string lines;
	const auto all = [&] {
		std::lock_guard<std::mutex> lock(mutex);
		return lines;
	};
	const auto write = [&](const std::string& line) {
		std::lock_guard<std::mutex> lock(mutex);
		lines += line + "\n";
	};
	std::string error;
	size_t at = 0;
	{
		null3d::host::CloseLog log(write);
		null3d::host::Host host(platform, &log);
		if (!host.Initialize(&error)) {
			std::fprintf(stderr, "the host with a close log did not start: %s\n", error.c_str());
			return false;
		}
		// A restart after one that failed has no old script to end, and must still end the log.
		host.FailNextScriptStartForTest("no start");
		for (const bool starts : {false, true}) {
			host.EndScripts();
			const std::string before = all();
			if (host.RestartScriptContext(&error) != starts ||
				all().find("ended after", before.size()) == std::string::npos) {
				std::fprintf(stderr, "a restart left the log of the close open:\n%s", all().c_str());
				return false;
			}
		}
		at = all().size();
		host.EndScripts();
	}
	for (const char* step :
		 {"for the script that runs", "for the worker scripts", "for the GPU to give the window back",
		  "for the GPU device", "for the job threads", "for the memory of the engine",
		  "for the script context", "for the sound", "for the threads of the platform", "ended after"}) {
		at = all().find(step, at);
		if (at == std::string::npos) {
			std::fprintf(stderr, "the close did not name a step, %s:\n%s", step, all().c_str());
			return false;
		}
	}
	null3d::host::CloseLog log(write);
	log.Step("a long step");
	if (!WaitUntil(
			[&] { return all().find("more than 2000 ms for a long step") != std::string::npos; },
			5000)) {
		std::fprintf(stderr, "the close log did not name a long step\n");
		return false;
	}
	log.End();
	return true;
}

// Closes a host while its script is busy and a listener then saves for a while before it returns. The
// host must say that the script has heard of the close as soon as that listener runs, and must keep the
// close open until it returns.
bool AListenerCanSaveWhileItRuns(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::LifecycleEvent;
	using Clock = std::chrono::steady_clock;
	for (const char* saves_at : {"closing", "hidden"}) {
		platform.EmitLifecycle(LifecycleEvent::Shown);
		std::string error;
		null3d::host::Host host(platform);
		if (!host.Initialize(&error) ||
			!host.RunScript(
				std::string("const work = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };\n"
							"__null3dHost.lifecycle.observe((event) => { if (event === '") +
					saves_at +
					"') { work(400); globalThis.__saved = true; } });\n"
					"__null3dHost.setTimeout(() => work(1000), 0);",
				"busy-save.js", &error)) {
			std::fprintf(stderr, "the host with a busy script did not start: %s\n", error.c_str());
			return false;
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(50));
		platform.EmitLifecycle(LifecycleEvent::Hidden);
		platform.EmitLifecycle(LifecycleEvent::Closing);
		const bool early = host.close_heard();
		if (early || !WaitUntil([&] { return host.close_heard(); }, 5000)) {
			std::fprintf(stderr, "a busy script heard of the close %s\n", early ? "at once" : "never");
			return false;
		}
		const auto heard = Clock::now();
		const bool open = !host.saves_ended();
		const bool ended = WaitUntil([&] { return host.saves_ended(); }, 5000);
		const auto time = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - heard);
		if (!open || !ended || time < std::chrono::milliseconds(200) ||
			!host.RunScript("if (!globalThis.__saved) throw new Error('not saved');", "saved.js", &error)) {
			std::fprintf(
				stderr, "a save inside the listener for %s: open %d, ended %d, %lld ms after it began\n",
				saves_at, open, ended, static_cast<long long>(time.count()));
			return false;
		}
	}
	platform.EmitLifecycle(LifecycleEvent::Shown);
	return true;
}

// Closes the closing game (tests/native/closing) while the engine plans the levels of its meshes. The
// plans stop, so the task that packs the save gets its time in the same worker, and the save is complete.
// A restart of the script stops them the same way, and the new script's plan must give its levels.
bool ASaveOvertakesTheEnginesPlans(const std::string& game) {
	using null3d::host::LifecycleEvent;
	using Clock = std::chrono::steady_clock;
	constexpr int kPlans = 6;
	null3d::host::HeadlessPlatformOptions options;
	options.asset_root = game;
	null3d::host::HeadlessPlatform platform(options);
	null3d::host::Host host(platform);
	std::string error;
	const auto fail = [&](const char* what) {
		std::fprintf(stderr, "a save beside level plans: %s: %s\n", what, error.c_str());
		return false;
	};
	std::vector<uint8_t> sketch;
	if (!host.Initialize(&error) || !platform.ReadAsset("sketch.js", &sketch, &error)) {
		return fail("the host did not start");
	}
	const auto open = [&](int plans) {
		return host.RunScript(std::string(sketch.begin(), sketch.end()), "sketch.js", &error) &&
			host.RunScript("plan(" + std::to_string(plans) + ", 160);", "plan.js", &error) &&
			WaitForScript(
				   host,
				   "if (globalThis.planError) throw new Error(planError);\n"
				   "if (plansAnswered < 1) throw new Error('no plan has answered');",
				   60000, &error);
	};
	for (const bool closes : {false, true}) {
		platform.EmitLifecycle(LifecycleEvent::Shown);
		const auto begun = Clock::now();
		if (!open(kPlans)) return fail("the first plan did not answer");
		const auto plan = Clock::now() - begun;
		const auto left = Clock::now();
		host.Leave(closes);
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitUntil([&] { return host.close_heard() && host.saves_ended(); }, 60000)) {
			return fail("the save did not end");
		}
		const auto save = Clock::now() - left;
		const auto ms = [](Clock::duration time) {
			return static_cast<long long>(
				std::chrono::duration_cast<std::chrono::milliseconds>(time).count());
		};
		std::printf("a save beside level plans: %lld ms, one plan %lld ms\n", ms(save), ms(plan));
		if (!host.RunScript(
				"if (save !== '100000 numbers, checksum 2222728016')\n"
				"  throw new Error('the save is ' + globalThis.save);\n"
				"if (plansAnswered !== 1 || globalThis.planError)\n"
				"  throw new Error(plansAnswered + ' plans answered, ' + globalThis.planError);",
				"saved.js", &error)) {
			return fail("the save is not complete, or the plans went on");
		}
		host.EndScripts();
		if (host.RestartScriptContext(&error) == closes) return fail("the restart differs");
	}
	return true;
}

// Closes a host while its script is in a long step. During that step a frame, a timer and a message of a
// worker become due, the message first. The script must hear of the close before any of them, and no
// frame comes after it.
// Without a close the same three all arrive, so they did wait behind the step.
bool TheCloseOvertakesWhatWaits(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::LifecycleEvent;
	for (const bool closes : {false, true}) {
		platform.EmitLifecycle(LifecycleEvent::Shown);
		std::string error;
		null3d::host::Host host(platform);
		const auto fail = [&](const char* what) {
			std::fprintf(stderr, "the close beside waiting work, %s: %s: %s\n",
				closes ? "with a close" : "without a close", what, error.c_str());
			return false;
		};
		if (!host.Initialize(&error) ||
			!host.RunScript(
				R"JS(globalThis.order = [];
globalThis.unheard = [];
const host = __null3dHost;
host.lifecycle.observe((event) => {
  if (event !== 'closing') return;
  order.push(event);
  unheard.push(host.lifecycle.unheard());
});
globalThis.worker = host.startWorker('close-saver', (data) => void order.push(data.kind), () => {}, false);)JS",
				"waiting.js", &error) ||
			!WaitForScript(
				host, "if (order[0] !== 'ready') throw new Error('the worker is not ready');", 5000,
				&error)) {
			return fail("the host did not start");
		}
		if (!host.RunScript(
				R"JS(order.length = 0;
__null3dHost.setTimeout(() => {
  const began = Date.now();
  const end = began + 600;
  __null3dHost.postToWorker(worker, { kind: 'save', ms: 1 });
  while (Date.now() < began + 150);
  __null3dHost.requestFrame(() => void order.push('frame'));
  __null3dHost.setTimeout(() => void order.push('timer'), 1);
  unheard.push(__null3dHost.lifecycle.unheard());
  while (Date.now() < end);
  unheard.push(__null3dHost.lifecycle.unheard());
}, 0);)JS",
				"step.js", &error)) {
			return fail("the long step did not start");
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(300));
		if (closes) {
			host.Leave(true);
			platform.EmitLifecycle(LifecycleEvent::Hidden);
			platform.EmitLifecycle(LifecycleEvent::Closing);
		}
		const char* expected = closes
			? "if (order[0] !== 'closing' || !order.includes('timer') || !order.includes('saved'))\n"
			  "  throw new Error('the order is ' + order);"
			: "if (!order.includes('frame') || !order.includes('timer') || !order.includes('saved'))\n"
			  "  throw new Error('the order is ' + order);";
		if (!WaitForScript(host, expected, 5000, &error)) return fail("the order differs");
		// The step can ask and learns that the player has left. Inside the listener the script has heard.
		if (!host.RunScript(
				std::string("if (String(unheard) !== '") + (closes ? "false,true,false" : "false,false") +
					"') throw new Error('unheard is ' + unheard);",
				"unheard.js", &error)) {
			return fail("the script asks whether it has heard, and the answer is wrong");
		}
		if (closes &&
			!host.RunScript(
				"if (order.includes('frame')) throw new Error('a frame came: ' + order);", "frame.js",
				&error)) {
			return fail("a frame ran after the player had left");
		}
	}
	platform.EmitLifecycle(LifecycleEvent::Shown);
	return true;
}

// The ear filters come from a thread of its own, and a leave stops its making before the close.
bool ALeaveStopsTheEarMaker(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::Host;
	using Clock = std::chrono::steady_clock;
	constexpr long long kStopLimitMs = 250;
	for (int attempt = 0; attempt < 5; ++attempt) {
		platform.EmitLifecycle(null3d::host::LifecycleEvent::Shown);
		std::string error;
		Host host(platform);
		if (!host.Initialize(&error) ||
			!host.RunScript(
				"__null3dHost.audio.start();\n"
				"__null3dHost.audio.panning(true);\n",
				"ear-leave.js", &error)) {
			std::fprintf(stderr, "the ear maker test host did not start: %s\n", error.c_str());
			return false;
		}
		if (host.sound().EarMakerStateForTest() != 1) continue;
		const auto left = Clock::now();
		host.Leave(true);
		const bool ended =
			WaitUntil([&] { return host.sound().EarMakerStateForTest() != 1; }, 1000);
		const long long ms =
			std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - left).count();
		const int outcome = host.sound().EarMakerStateForTest();
		host.EndScripts();
		if (!ended || outcome != -1 || ms >= kStopLimitMs) {
			std::fprintf(
				stderr, "a leave did not stop the ear maker promptly: outcome %d after %lld ms\n",
				outcome, ms);
			return false;
		}
		return true;
	}
	std::fprintf(stderr, "the ear maker did not stay running for a leave test\n");
	return false;
}

// Breaks off a long step while the close waits behind it. The step is a timer first and then a listener
// of the leave itself. No listener of that script may start afterwards, also not one that calls nothing
// of the host and that the host could therefore not break off.
bool ABrokenScriptHearsNothing(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::LifecycleEvent;
	using Clock = std::chrono::steady_clock;
	const auto listener_time = std::chrono::seconds(8);
	for (const char* step : {"timer", "listener"}) {
		const bool in_listener = std::string(step) == "listener";
		platform.EmitLifecycle(LifecycleEvent::Shown);
		std::string error;
		bool heard = false;
		Clock::time_point ended;
		{
			null3d::host::Host host(platform);
			if (!host.Initialize(&error) ||
				!host.RunScript(
					std::string("globalThis.step = '") + step + R"JS(';
const host = __null3dHost;
const work = () => {
  const end = Date.now() + 30000;
  while (Date.now() < end) host.now();
};
if (step === 'timer') host.setTimeout(work, 0);
else host.lifecycle.observe((event) => void (event === 'hidden' && work()));
host.lifecycle.observe(() => {
  const end = Date.now() + 8000;
  while (Date.now() < end);
});)JS",
					"broken-step.js", &error)) {
				std::fprintf(
					stderr, "the long %s before a close did not start: %s\n", step, error.c_str());
				return false;
			}
			std::this_thread::sleep_for(std::chrono::milliseconds(200));
			host.Leave(true);
			platform.EmitLifecycle(LifecycleEvent::Hidden);
			platform.EmitLifecycle(LifecycleEvent::Closing);
			std::this_thread::sleep_for(std::chrono::milliseconds(300));
			if (host.close_heard() != in_listener) {
				std::fprintf(
					stderr, "the script heard of the close at the wrong time, %s\n", step);
				return false;
			}
			ended = Clock::now();
			host.EndScripts();
			std::this_thread::sleep_for(std::chrono::milliseconds(500));
			heard = host.close_heard();
		}
		const auto took = Clock::now() - ended;
		platform.EmitLifecycle(LifecycleEvent::Shown);
		if (heard != in_listener || took > listener_time * 3 / 4) {
			std::fprintf(
				stderr,
				"a listener ran in a script that was broken off in a %s: heard %d, closed after %lld ms\n",
				step, heard, static_cast<long long>(
					std::chrono::duration_cast<std::chrono::milliseconds>(took).count()));
			return false;
		}
	}
	return true;
}

// The library gets only as many builds as it works on, the rest keeps its order, and a lost device takes
// them all.
bool BuildsWaitForTheirTurn() {
	constexpr size_t kAtOnce = null3d::host::webgpu::BuildQueue::kAtOnce;
	null3d::host::webgpu::BuildQueue builds;
	std::vector<size_t> handed;
	const auto add = [&](size_t count) {
		for (size_t i = 0; i < count; ++i) {
			const size_t number = handed.size() + builds.waiting();
			builds.Add([&handed, number] { handed.push_back(number); });
		}
	};
	const auto expect = [&](const char* when, size_t given, size_t waiting) {
		bool ordered = handed.size() == given && builds.waiting() == waiting;
		for (size_t i = 0; ordered && i < handed.size(); ++i) ordered = handed[i] == i;
		if (!ordered) {
			std::fprintf(stderr, "%s, %zu builds were handed over and %zu wait\n", when,
				handed.size(), builds.waiting());
		}
		return ordered;
	};
	add(kAtOnce + 3);
	if (!expect("before a start", 0, kAtOnce + 3)) return false;
	builds.Start();
	builds.Start();
	if (!expect("with no answer", kAtOnce, 3)) return false;
	builds.Answered();
	builds.Start();
	if (!expect("after one answer", kAtOnce + 1, 2)) return false;
	builds.Lose();
	builds.Start();
	if (!expect("after a loss", kAtOnce + 3, 0)) return false;
	null3d::host::webgpu::BuildQueue ends;
	handed.clear();
	ends.Add([&] { handed.push_back(0); });
	ends.Drop();
	ends.Start();
	if (!handed.empty()) {
		std::fprintf(stderr, "a dropped build was handed over\n");
		return false;
	}
	return true;
}

// Asks for pipeline builds from a `device` in scope, and gives a promise for all of them. No cache knows
// the shaders, and each is long enough to keep a thread of the library busy. `length` is the number of
// random lines in each shader, which sets the time of a build.
constexpr const char* kBuilds = R"JS(const build = (count, length = 3000) => {
    const builds = [];
    for (let n = 0; n < count; n++) {
      let lines = '';
      for (let i = 0; i < length; i++) lines += `value = value * ${(Math.random() * 1e9) | 1}u + (value >> ${(i % 13) + 1}u);\n`;
      const built = device.createComputePipelineAsync({
        layout: 'auto',
        compute: {
          module: device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read_write> store: array<u32, 4>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  var value = id.x;
  ${lines}
  store[0] = value;
}` }),
          entryPoint: 'main',
        },
      });
      const end = globalThis.noteBuild?.();
      builds.push(built.then(() => { end?.(); globalThis.answered = (globalThis.answered ?? 0) + 1; }, () => {}));
    }
    return Promise.all(builds);
  };
)JS";

// Leaves a game while many pipeline builds wait. The library gets none of them while the script has not
// heard of it. Afterwards they go on, so a save that draws a picture ends whole.
bool BuildsFollowTheClose(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::LifecycleEvent;
	platform.EmitLifecycle(LifecycleEvent::Shown);
	std::string error;
	null3d::host::Host host(platform);
	const auto fail = [&](const char* what) {
		std::fprintf(stderr, "pipeline builds beside a close: %s: %s\n", what, error.c_str());
		return false;
	};
	const std::string source = std::string(R"JS(globalThis.state = 'the device is not here';
globalThis.answered = 0;
const gpu = __null3dHost.gpu;
const say = () => { const { running, waiting } = gpu.buildStats(); return running + ' and ' + waiting; };
// The times of each build. The line keeps its order, so its length tells which builds the library has.
const now = () => __null3dHost.now();
const times = [];
globalThis.noteBuild = () => {
  const one = { asked: now() };
  times.push(one);
  return () => { one.answered = now(); };
};
let handed = 0;
const look = () => {
  for (const { waiting } = gpu.buildStats(); handed < times.length - waiting; handed++) times[handed].handed = now();
  __null3dHost.setTimeout(look, 1);
};
look();
// Each build from `from` on as asked/handed over/answered, in ms after `zero`, then how long the line
// stood still between an answer and the next build.
globalThis.timesOf = (from, to, zero) => {
  const ms = (time) => (Number.isFinite(time) ? Math.round(time - zero) : '-');
  const some = times.slice(from, to);
  const still = some.slice(2).map(({ handed }) =>
    ms(zero + handed - Math.max(...some.map((one) => (one.answered <= handed ? one.answered : 0)))));
  const took = some.map(({ handed, answered }) => ms(zero + answered - handed));
  return some.map((one) => [one.asked, one.handed, one.answered].map(ms).join('/')).join(' ') +
    '; each took ' + took.join(' ') + '; the line stood still for ' + still.join(' ');
};
(async () => {
  const device = await (await gpu.requestAdapter()).requestDevice();
)JS") + kBuilds + R"JS(
  // A pipeline that nobody built before, behind others in the line, then a picture and its way back.
  // These builds are short, so that the time limit of a save tests the host and not the compiler.
  const inSave = 300;
  const picture = async () => {
    build(3, inSave);
    const module = device.createShaderModule({ code: `
@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i % 2u) * 4.0 - 1.0, f32(i / 2u) * 4.0 - 1.0, ${Math.random()}, 1.0);
}
@fragment fn green() -> @location(0) vec4f { return vec4f(0.0, 1.0, 0.0, 1.0); }` });
    const built = device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'corner' },
      fragment: { module, entryPoint: 'green', targets: [{ format: 'rgba8unorm' }] },
    });
    const end = noteBuild();
    const pipeline = await built;
    end();
    const texture = device.createTexture({
      size: [4, 4],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const pixels = device.createBuffer({
      size: 4 * 256,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: texture.createView(), clearValue: [1, 0, 0, 1], loadOp: 'clear', storeOp: 'store' },
      ],
    });
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture }, { buffer: pixels, bytesPerRow: 256 }, [4, 4]);
    device.queue.submit([encoder.finish()]);
    await pixels.mapAsync(GPUMapMode.READ);
    globalThis.pictureAt = now();
    return [...new Uint8Array(pixels.getMappedRange()).slice(0, 4)].join();
  };
  const { lifecycle } = __null3dHost;
  lifecycle.observe((event) => {
    if (event !== 'closing') return;
    globalThis.heardAt = now();
    lifecycle.beginSave();
    picture()
      .then((pixel) => { globalThis.saved = pixel; }, (error) => { globalThis.saved = 'failed: ' + error; })
      .then(() => lifecycle.endSave());
  });
  build(6);
  globalThis.first = say();
  // A step of the game that asks for a build after the player has left.
  globalThis.step = () => __null3dHost.setTimeout(() => {
    state = 'the step runs';
    while (!__null3dHost.lifecycle.unheard());
    build(1, inSave);
    globalThis.unheard = say();
  }, 0);
  state = 'the builds run';
})().catch((error) => { state = 'failed: ' + error; });)JS";
	if (!host.Initialize(&error) || !host.RunScript(source, "builds.js", &error) ||
		!WaitForScript(
			host, "if (answered !== 6) throw new Error(state + ', answered ' + answered);", 30'000,
			&error)) {
		return fail("the first builds did not end");
	}
	constexpr size_t kAtOnce = null3d::host::webgpu::BuildQueue::kAtOnce;
	if (!host.RunScript(
			"if (first !== '" + std::to_string(kAtOnce) + " and " + std::to_string(6 - kAtOnce) +
				"') throw new Error('running and waiting: ' + first);\nstep();",
			"limit.js", &error)) {
		return fail("the library got another number");
	}
	std::this_thread::sleep_for(std::chrono::milliseconds(50));
	const auto left = std::chrono::steady_clock::now();
	const auto since_left = [left] {
		return static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
			std::chrono::steady_clock::now() - left)
				.count());
	};
	host.Leave(true);
	platform.EmitLifecycle(LifecycleEvent::Hidden);
	platform.EmitLifecycle(LifecycleEvent::Closing);
	if (!WaitUntil([&] { return host.close_heard(); }, 4000)) return fail("the script did not hear");
	// The app gives a save one second from here, and ends it at the latest at a fixed time after the leave.
	const int heard_at = since_left();
	const int save_ends = std::min(heard_at + 1000, 4250);
	const bool saved = WaitUntil([&] { return host.saves_ended(); }, save_ends - heard_at);
	const int save_took = since_left() - heard_at;
	if (!host.RunScript(
			"if (globalThis.unheard !== '0 and 1')\n"
			"  throw new Error(state + ', running and waiting: ' + globalThis.unheard);",
			"unheard.js", &error)) {
		return fail("a build started before the script had heard");
	}
	double load = 0;
	getloadavg(&load, 1);
	std::printf("a save that draws a picture: heard after %d ms, %s after %d ms more, load %.1f\n",
		heard_at, saved ? "ended" : "still open", save_took, load);
	std::string missed;
	if (!saved) {
		// Tells a busy machine, where builds still run, from a host that starts none for a save.
		host.RunScript(
			"const { running, waiting } = __null3dHost.gpu.buildStats();\n"
			"throw new Error(running + ' builds run and ' + waiting + ' wait');",
			"missed.js", &missed);
		// The save has failed. The builds go on only for their times.
		WaitUntil([&] { return host.saves_ended(); }, 20'000);
	}
	for (const auto& [part, range] :
		{std::pair("before the leave", "0, 6, times[0].asked"), std::pair("in the save", "6, 11, heardAt")}) {
		std::string report;
		host.RunScript(
			std::string("throw new Error(timesOf(") + range + "));", "times.js", &report);
		std::printf("builds %s, asked/handed over/answered in ms: %s\n", part, report.c_str());
	}
	std::string picture;
	host.RunScript("throw new Error(globalThis.pictureAt === undefined ? 'no picture' :\n"
				   "  'back ' + Math.round(pictureAt - heardAt) + ' ms after the script heard');",
		"picture.js", &picture);
	std::printf("the picture of the save: %s\n", picture.c_str());
	std::fflush(stdout);
	if (!saved) {
		error = missed;
		return fail("the save did not end");
	}
	if (!host.RunScript(
			"if (saved !== '0,255,0,255') throw new Error('the picture holds ' + saved);", "saved.js",
			&error)) {
		return fail("the save is not whole");
	}
	host.EndScripts();
	platform.EmitLifecycle(LifecycleEvent::Shown);
	return true;
}

// Stops the GPU part while many builds wait. The library answers those that it holds, and gets no other.
bool TheEndDropsWaitingBuilds(null3d::host::HeadlessPlatform& platform) {
	namespace webgpu = null3d::host::webgpu;
	constexpr size_t kBuildCount = 8;
	constexpr size_t kAtOnce = webgpu::BuildQueue::kAtOnce;
	auto bridge = std::make_shared<webgpu::Bridge>(platform);
	std::string error;
	const auto fail = [&](const char* what) {
		std::fprintf(stderr, "waiting builds at the end: %s: %s\n", what, error.c_str());
		return false;
	};
	if (!bridge->Initialize(&error)) return fail("no library");
	std::shared_ptr<webgpu::Device> device;
	bridge->RequestAdapter({}, [&](std::shared_ptr<webgpu::Adapter> adapter, std::string message) {
		error = std::move(message);
		if (!adapter) return;
		adapter->RequestDevice({}, [&](std::shared_ptr<webgpu::Device> made, std::string reason) {
			error = std::move(reason);
			device = std::move(made);
		});
	});
	if (!WaitUntil(
			[&] {
				bridge->ProcessEvents();
				return device != nullptr || !error.empty();
			},
			10'000) ||
		!device) {
		return fail("no device");
	}
	size_t answered = 0;
	for (size_t i = 0; i < kBuildCount; ++i) {
		webgpu::ComputePipelineDesc build;
		build.module = device->CreateShaderModule(
			"", "@compute @workgroup_size(" + std::to_string(i + 1) + ") fn main() {}", &error);
		if (!build.module) return fail("no shader");
		build.entry_point = "main";
		device->CreateComputePipelineAsync(
			build, [&](std::shared_ptr<webgpu::ComputePipeline>, WGPUCreatePipelineAsyncStatus,
					   std::string) { ++answered; });
	}
	if (device->builds().running() != kAtOnce ||
		device->builds().waiting() != kBuildCount - kAtOnce) {
		return fail("the library did not get its first builds alone");
	}
	const std::weak_ptr<webgpu::Device> left = device;
	device.reset();
	bridge->Stop();
	bridge->ScriptContextReleased();
	const bool ended = WaitUntil([&] { return left.expired(); }, 15'000);
	// The silenced device tells no script: the answers of the builds it held are not delivered.
	(void)kAtOnce;
	if (answered != 0 || !ended) {
		std::fprintf(stderr, "waiting builds at the end: %zu of %zu answered, the device is %s\n",
			answered, kBuildCount, ended ? "gone" : "still there");
		return false;
	}
	return true;
}

// A device that ends while builds run must not hold the script: destroy returns at once, the builds
// settle as the library answers a lost device (success with an invalid pipeline), and the device ends
// after the last answer. A new device then works.
bool DestroyWithBuildsInWork() {
	using null3d::host::HeadlessPlatform;
	using null3d::host::Host;
	HeadlessPlatform platform;
	std::string error;
	Host host(platform);
	const std::string source = std::string(R"JS(globalThis.state = 'start';
globalThis.ok = 0; globalThis.failed = 0;
(async () => {
  const adapter = await __null3dHost.gpu.requestAdapter();
  const device = await adapter.requestDevice();
)JS") + kBuilds + R"JS(
  const track = (promise) => { promise.then(() => { ok++; }, () => { failed++; }); return promise; };
  globalThis.go = () => {
    const before = __null3dHost.now();
    device.destroy();
    globalThis.destroyMs = __null3dHost.now() - before;
  };
  globalThis.eight = () => {
    for (let n = 0; n < 8; n++) {
      let lines = '';
      for (let i = 0; i < 3000; i++) lines += `value = value * ${(Math.random() * 1e9) | 1}u + (value >> ${(i % 13) + 1}u);\n`;
      track(device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read_write> store: array<u32, 4>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  var value = id.x;
  ${lines}
  store[0] = value;
}` }), entryPoint: 'main' },
      }));
    }
  };
  globalThis.next = async () => {
    try {
      const nextAdapter = await __null3dHost.gpu.requestAdapter();
      const next = await nextAdapter.requestDevice();
      const module = next.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
      const pipeline = next.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
      if (!pipeline) throw new Error('no pipeline on the next device');
      globalThis.nextOk = true;
    } catch (error) {
      state = 'next failed: ' + (error && error.message ? error.message : error);
    }
  };
  state = 'ready';
})().catch((error) => { state = 'failed: ' + error; });)JS";
	const auto fail = [&](const char* what) {
		std::fprintf(stderr, "a destroy with builds in work: %s: %s\n", what, error.c_str());
		return false;
	};
	if (!host.Initialize(&error) || !host.RunScript(source, "destroy.js", &error) ||
		!WaitForScript(host, "if (state !== 'ready') throw new Error(state);", 20'000, &error)) {
		return fail("the script did not start");
	}
	if (!host.RunScript("eight();", "eight.js", &error)) return fail("no builds asked");
	std::string waiting;
	if (!WaitForScript(
			host,
			"if (__null3dHost.gpu.buildStats().running < 1) throw new Error('no build handed over'); go();",
			5000, &waiting)) {
		error = waiting;
		return fail("no build was handed over before the destroy");
	}
	if (!WaitForScript(
			host,
			"if (typeof destroyMs !== 'number') throw new Error('the destroy gave no time'); "
			"if (destroyMs > 100) throw new Error('destroy took ' + destroyMs + ' ms');",
			3000, &error)) {
		return fail("destroy waited for a build");
	}
	if (!WaitForScript(
			host,
			"if (ok + failed !== 8) throw new Error('settled ' + ok + ' ok, ' + failed + ' failed'); "
			"if (ok !== 8) throw new Error('answers ' + ok + ' ok, ' + failed + ' failed');",
			30'000, &error)) {
		return fail("the builds did not get the lost-device answer");
	}
	if (!host.RunScript("next();", "next.js", &error) ||
		!WaitForScript(
			host,
			"if (state !== 'ready') throw new Error(state); "
			"if (!globalThis.nextOk) throw new Error('no next device yet');",
			10'000, &error)) {
		return fail("the next device did not work");
	}
	host.EndScripts();
	return true;
}

// Whether a thread is an idle worker of the system dispatch pool. Such a thread is unnamed, waits
// for the system to give it work, and has done no work yet. The system adds and retires these
// workers as it sees fit, so they belong to no host or library.
bool IdleSystemWorker(thread_act_t thread) {
	char name[64] = {};
	pthread_t pthread = pthread_from_mach_thread_np(thread);
	if (pthread != nullptr && pthread_getname_np(pthread, name, sizeof(name)) == 0 &&
		name[0] != '\0') {
		return false;
	}
	thread_basic_info_data_t basic{};
	mach_msg_type_number_t basic_count = THREAD_BASIC_INFO_COUNT;
	if (thread_info(thread, THREAD_BASIC_INFO, reinterpret_cast<thread_info_t>(&basic),
			&basic_count) != KERN_SUCCESS) {
		return false;
	}
	if (basic.run_state != TH_STATE_WAITING) return false;
	uint64_t pc = 0;
#if defined(__arm64__)
	arm_thread_state64_t state{};
	mach_msg_type_number_t state_count = ARM_THREAD_STATE64_COUNT;
	if (thread_get_state(thread, ARM_THREAD_STATE64, reinterpret_cast<thread_state_t>(&state),
			&state_count) == KERN_SUCCESS) {
		pc = reinterpret_cast<uint64_t>(state.__pc) & 0x0000ffffffffffffULL;
	}
#elif defined(__x86_64__)
	x86_thread_state64_t state{};
	mach_msg_type_number_t state_count = x86_THREAD_STATE64_COUNT;
	if (thread_get_state(thread, x86_THREAD_STATE64, reinterpret_cast<thread_state_t>(&state),
			&state_count) == KERN_SUCCESS) {
		pc = state.__rip;
	}
#endif
	if (pc == 0) {
		return basic.user_time.seconds == 0 && basic.user_time.microseconds == 0 &&
			   basic.system_time.seconds == 0 && basic.system_time.microseconds == 0;
	}
	Dl_info info{};
	if (dladdr(reinterpret_cast<void*>(pc), &info) == 0 || info.dli_sname == nullptr) return false;
	return std::strcmp(info.dli_sname, "__workq_kernreturn") == 0;
}

size_t ProcessThreads() {
	thread_act_array_t threads = nullptr;
	mach_msg_type_number_t count = 0;
	if (task_threads(mach_task_self(), &threads, &count) != KERN_SUCCESS) return 0;
	size_t live = 0;
	for (mach_msg_type_number_t i = 0; i < count; ++i) {
		if (!IdleSystemWorker(threads[i])) ++live;
		mach_port_deallocate(mach_task_self(), threads[i]);
	}
	vm_deallocate(
		mach_task_self(), reinterpret_cast<vm_address_t>(threads), count * sizeof(thread_act_t));
	return live;
}

// A host closed with a long build in work, while its platform is destroyed at once: the reaper ends
// the device and the library without touching the platform object, and its threads go.
bool RetiredDeviceEndsAfterPlatformGone() {
	using null3d::host::HeadlessPlatform;
	using null3d::host::HeadlessPlatformOptions;
	using null3d::host::Host;
	const size_t baseline = ProcessThreads();
	auto* platform = new HeadlessPlatform(HeadlessPlatformOptions{});
	std::string error;
	bool ok = false;
	{
		Host host(*platform);
		const std::string source = std::string(R"JS(globalThis.ready = 'pending';
(async () => {
  const adapter = await __null3dHost.gpu.requestAdapter();
  const device = await adapter.requestDevice();
)JS") + kBuilds + R"JS(
  build(8);
  ready = 'ok';
})().catch((error) => { ready = 'failed: ' + error; });)JS";
		if (host.Initialize(&error) && host.RunScript(source, "retire.js", &error) &&
			WaitForScript(
				host,
				"if (ready !== 'ok') throw new Error(ready); "
				"if (__null3dHost.gpu.buildStats().running < 1) throw new Error('no build handed over');",
				20'000, &error)) {
			host.Leave(true);
			host.EndScripts();
			ok = true;
		} else {
			std::fprintf(stderr, "the host with a build at its close did not start: %s\n",
				error.c_str());
		}
	}
	delete platform;
	if (!ok) return false;
	if (!WaitUntil([&] { return ProcessThreads() <= baseline; }, 30'000)) {
		std::fprintf(stderr, "retired devices: %zu threads more after the platform was gone\n",
			ProcessThreads() - baseline);
		return false;
	}
	return true;
}

// The main loop tells its bridge once that the context is released, also when its setup fails. An
// inline worker loop never does.
bool ContextReleaseRunsOnceOnFailure(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::EventLoop;
	using null3d::host::Host;
	Host host(platform);
	for (const bool setup_ok : {false, true}) {
		auto loop = std::make_shared<EventLoop>(host, setup_ok ? "released" : "failed");
		int calls = 0;
		loop->SetContextReleased([&] { ++calls; });
		std::string error;
		const bool ok = loop->Start(
			[setup_ok](std::string* message) {
				if (!setup_ok && message != nullptr) *message = "planned setup failure";
				return setup_ok;
			},
			&error);
		if (ok != setup_ok) {
			std::fprintf(stderr, "a loop setup returned %s: %s\n", ok ? "true" : "false",
				error.c_str());
			return false;
		}
		if (setup_ok) {
			if (calls != 0) {
				std::fprintf(stderr, "the context release ran %d times before the stop\n", calls);
				return false;
			}
			loop->Stop();
		} else if (!WaitUntil([&] { return calls == 1; }, 5000)) {
			loop->Stop();
			std::fprintf(stderr, "the failed setup ran the context release %d times\n", calls);
			return false;
		} else {
			loop->Stop();
		}
		if (calls != 1) {
			std::fprintf(stderr, "the context release ran %d times (setup %s)\n", calls,
				setup_ok ? "ok" : "failed");
			return false;
		}
	}
	auto inline_loop = std::make_shared<EventLoop>(host, "inline");
	int inline_calls = 0;
	inline_loop->SetContextReleased([&] { ++inline_calls; });
	std::string error;
	if (!inline_loop->StartInline([](std::string*) { return true; }, &error)) {
		std::fprintf(stderr, "an inline loop did not start: %s\n", error.c_str());
		return false;
	}
	inline_loop->Stop();
	if (inline_calls != 0) {
		std::fprintf(stderr, "an inline loop ran the context release %d times\n", inline_calls);
		return false;
	}
	return true;
}

// Closes hosts whose script still has a request open at the GPU. Each host must reach the end of its
// device, and says so in the log when it does not. The threads of the library must go as well, also where
// no object of the host holds the device. The library starts them at the first build in the background, so
// each host lets one such build end first.
bool OpenRequestsLetTheDeviceGo(
	null3d::host::HeadlessPlatform& platform, std::ostringstream& log) {
	const struct {
		const char* name;
		const char* script;
	} cases[] = {
		{"no request", ""},
		{"a read-back",
		 R"JS(slow();
const target = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
const copy = device.createCommandEncoder();
copy.copyBufferToBuffer(store, 0, target, 0, 16);
device.queue.submit([copy.finish()]);
target.mapAsync(GPUMapMode.READ);)JS"},
		{"a question for the end of the work", "slow(); device.queue.onSubmittedWorkDone();"},
		{"one pipeline build", "build(1);"},
		{"many pipeline builds", "build(8);"},
		{"an error scope and a build in work", "device.pushErrorScope('validation');\n  build(8);"},
		{"an adapter request", "globalThis.pendingAdapter = __null3dHost.gpu.requestAdapter();"},
	};
	constexpr int kHosts = 10;
	bool gone = true;
	size_t threads_before = 0;
	for (const auto& request : cases) {
		std::string error;
		log.str("");
		for (int number = 0; number < kHosts; ++number) {
			null3d::host::Host host(platform);
			const std::string source = std::string(
				R"JS(globalThis.ready = 'pending';
(async () => {
  const adapter = await __null3dHost.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const store = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  // Work that runs long enough for the close to find it open.
  const spin = device.createComputePipeline({
    layout: 'auto',
    compute: {
      module: device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read_write> store: array<u32, 4>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  var value = id.x + 1u;
  for (var i = 0u; i < 4000000u; i++) { value = value * 1664525u + (value >> 3u) + i; }
  if (value == 7u) { store[0] = value; }
}` }),
      entryPoint: 'main',
    },
  });
  const group = device.createBindGroup({
    layout: spin.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: store } }],
  });
  const slow = () => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(spin);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(64);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
)JS") + kBuilds + "\n  await build(1);\n  " + request.script +
				"\n  ready = 'ok';\n})().catch((error) => { ready = 'failed: ' + error; });";
			if (!host.Initialize(&error) || !host.RunScript(source, "open-request.js", &error) ||
				!WaitForScript(
					host, "if (ready !== 'ok') throw new Error(ready);", 20'000, &error)) {
				std::fprintf(stderr, "a script with %s open did not start: %s\n", request.name,
					error.c_str());
				return false;
			}
			host.Leave(true);
			host.EndScripts();
		}
		if (log.str().find("[error]") != std::string::npos) {
			std::fprintf(stderr, "a close with %s open: %s\n", request.name, log.str().c_str());
			gone = false;
		}
		// The system ends its own idle threads only after some seconds.
		if (threads_before == 0) {
			std::this_thread::sleep_for(std::chrono::seconds(10));
			threads_before = ProcessThreads();
		} else if (!WaitUntil([&] { return ProcessThreads() <= threads_before; }, 60'000)) {
			// The reaper ends the ten hosts' devices one after another, and each waits for the builds in
			// work; a busy Mac stretches that queue. A thread that never goes still fails this wait.
			const size_t now = ProcessThreads();
			std::fprintf(stderr, "a close with %s open: %zu threads more after %d hosts\n", request.name,
				now - threads_before, kHosts);
			// The next case starts from what this one left.
			threads_before = now;
			gone = false;
		}
	}
	return gone;
}


// A setup failure after the bridge is made, and a main loop whose thread never starts, must not hold
// the one reaper thread: a later host with builds at its close still ends and its threads go.
bool FailedSetupsLeaveTheReaperFree(null3d::host::HeadlessPlatform& platform) {
	using null3d::host::HeadlessPlatform;
	using null3d::host::HeadlessPlatformOptions;
	using null3d::host::Host;
	{
		Host failing(platform);
		failing.FailSetupAfterBridgeForTest("planned failure after the bridge");
		std::string error;
		if (failing.Initialize(&error)) {
			std::fprintf(stderr, "a setup failure after the bridge reported success\n");
			return false;
		}
		if (error.find("planned failure after the bridge") == std::string::npos) {
			std::fprintf(stderr, "the setup failure error differs: %s\n", error.c_str());
			return false;
		}
	}
	{
		HeadlessPlatformOptions options;
		options.refuse_helper_threads = true;
		HeadlessPlatform refusing(options);
		Host failing(refusing);
		std::string error;
		if (failing.Initialize(&error)) {
			std::fprintf(stderr, "a main loop without a thread reported success\n");
			return false;
		}
		if (error.find("cannot start helper thread") == std::string::npos) {
			std::fprintf(stderr, "the thread failure error differs: %s\n", error.c_str());
			return false;
		}
	}
	const size_t baseline = ProcessThreads();
	{
		Host host(platform);
		const std::string source = std::string(R"JS(globalThis.ready = 'pending';
(async () => {
  const adapter = await __null3dHost.gpu.requestAdapter();
  const device = await adapter.requestDevice();
)JS") + kBuilds + R"JS(
  build(8);
  ready = 'ok';
})().catch((error) => { ready = 'failed: ' + error; });)JS";
		std::string error;
		if (!host.Initialize(&error) || !host.RunScript(source, "reaper-free.js", &error) ||
			!WaitForScript(
				host,
				"if (ready !== 'ok') throw new Error(ready); "
				"if (__null3dHost.gpu.buildStats().running < 1) throw new Error('no build handed over');",
				20'000, &error)) {
			std::fprintf(stderr, "the host after failed setups did not start: %s\n", error.c_str());
			return false;
		}
		host.Leave(true);
		host.EndScripts();
	}
	if (!WaitUntil([&] { return ProcessThreads() <= baseline; }, 60'000)) {
		std::fprintf(stderr, "the reaper stayed busy: %zu threads more after the later host closed\n",
			ProcessThreads() - baseline);
		return false;
	}
	return true;
}

// Opens hosts one after another in this process, each with an engine, job workers and sound. Two
// hosts may never be open at once.
bool LaterHostsWork(null3d::host::HeadlessPlatform& platform) {
	for (int opening = 0; opening < 5; ++opening) {
		std::string error;
		null3d::host::Host host(platform);
		if (!host.Initialize(&error)) {
			std::fprintf(stderr, "later host %d did not start: %s\n", opening, error.c_str());
			return false;
		}
		std::string refusal;
		if (null3d::host::Host second(platform); second.Initialize(&refusal)) {
			std::fprintf(stderr, "two hosts were open at once\n");
			return false;
		}
		if (refusal.find("another host is active") == std::string::npos) {
			std::fprintf(stderr, "the refusal of a second host differs: %s\n", refusal.c_str());
			return false;
		}
		if (!host.RunScript(
				R"JS(const code = glue.initEngine(2, 0, 64, 4096, 0, true, 8 | 65536, 4096, 10, true, 1,
  false, true, false, 0, 1, false, false, false, false, 16);
if (code !== 0) throw new Error('initEngine returned ' + code);
if (!(memory.buffer.byteLength > 0)) throw new Error('the core memory is empty');
__null3dHost.audio.start();
if (!__null3dHost.audio.stats().running) throw new Error('the sound did not start');
const origin = 'https://later.test';
for (let number = 1; number < 1000; number++) {
  if (__null3dHost.blobUrlRead('blob:' + origin + '/' + number) !== null)
    throw new Error('an object address outlived its host');
}
const left = __null3dHost.blobUrlCreate(new Uint8Array([1, 2, 3]).buffer, 'text/plain', origin);
if (__null3dHost.blobUrlRead(left)?.bytes.byteLength !== 3)
  throw new Error('a new object address does not read: ' + left);
)JS",
				"later-host.js", &error)) {
			std::fprintf(stderr, "later host %d failed: %s\n", opening, error.c_str());
			return false;
		}
		// The core asks for its workers through a callback, which must reach this host.
		if (host.peak_job_workers() != 2) {
			std::fprintf(
				stderr, "later host %d started %u job workers\n", opening, host.peak_job_workers());
			return false;
		}
	}
	return true;
}

bool RunLiveHost(const std::string& asset_dir) {
	null3d::host::HeadlessPlatformOptions options;
	options.asset_root = asset_dir;
	options.log_stream = &std::cout;
	options.device_info = {
		"null3D-live-host/1",
		8,
		false,
		0,
		1.0,
		960,
		540,
		"https://appassets.androidplatform.net/",
		true,
		false,
		false,
		"light",
	};
	null3d::host::HeadlessPlatform platform(options);
	null3d::host::Host host(platform);
	std::string error;
	if (!host.Initialize(&error)) {
		std::fprintf(stderr, "live host init failed: %s\n", error.c_str());
		return false;
	}
	if (!host.RunScript(
			"globalThis.__null3dSurface = { width: 960, height: 540 };\n"
			"globalThis.__null3dSteadyProbe = { enabled: true, inlineWorkers: false };",
			"live-setup.js", &error)) {
		std::fprintf(stderr, "live setup failed: %s\n", error.c_str());
		return false;
	}
	for (const char* asset : {"sketch.js", "boot.js"}) {
		std::vector<uint8_t> bytes;
		if (!platform.ReadAsset(asset, &bytes, &error)) {
			std::fprintf(stderr, "cannot read %s: %s\n", asset, error.c_str());
			return false;
		}
		const std::string source(bytes.begin(), bytes.end());
		if (!host.RunScript(source, asset, &error)) {
			std::fprintf(stderr, "%s failed: %s\n", asset, error.c_str());
			return false;
		}
	}
	const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(900);
	std::string last_error = "pending";
	while (std::chrono::steady_clock::now() < deadline) {
		if (host.RunScript(
				"if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
				"if (globalThis.__creekSteadyError) throw new Error('CREEKERRS: ' + globalThis.__creekSteadyError);\n"
				"if (globalThis.__creekSteadyDone !== true) throw new Error('PENDING');",
				"live-wait.js", &error)) {
			std::printf("NULL3D_LIVE_HOST_OK\n");
			return true;
		}
		last_error = error;
		if (last_error.find("CREEKERR") != std::string::npos) break;
		std::this_thread::sleep_for(std::chrono::milliseconds(100));
	}
	std::fprintf(stderr, "live host did not finish: %s\n", last_error.c_str());
	return false;
}

} // namespace

// Request bodies and keepalive take the close hold; a following save stays inside that chain and
// a bodyless request without keepalive takes no hold. Close-cut releases the hold without settling
// a dead promise. Covered for the main script and a worker.
bool NetworkHoldTests(const null3d::host::HeadlessPlatformOptions& base_options) {
	using namespace null3d::host;
	struct HoldCall {
		NetworkRequest request;
		NetworkCallback done;
	};
	auto fail = [](const char* message) {
		std::fprintf(stderr, "network hold test failed: %s\n", message);
		return false;
	};

	{
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		if (!host.RunScript(
				R"JS(__null3dHost.lifecycle.observe((event) => {
  if (event === 'closing') globalThis.__closing = true;
});
globalThis.__netSaved = false;
globalThis.__netError = null;
__null3dHost.network.networkFetch({
  id: 801, method: 'POST', url: 'https://example.test/hold', headers: [],
  body: new Uint8Array([3, 4, 5]).buffer
}).then(async (response) => {
  await __null3dHost.saves.set('net-hold', 'answer', 'stored-' + response.status);
  globalThis.__netSaved = true;
}, (caught) => { globalThis.__netError = String(caught && caught.message || caught); });
)JS",
				"network-hold-main.js", &error)) {
			return fail(error.c_str());
		}
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				3000))
			return fail("main body request did not reach the platform");
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (!calls[0].request.has_body ||
				calls[0].request.body != std::vector<uint8_t>({3, 4, 5}))
				return fail("main body request bytes differ");
		}
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail("main close was not heard");
		if (host.saves_ended()) return fail("main body request did not hold the close");
		{
			std::lock_guard<std::mutex> lock(mutex);
			NetworkCallback done = calls[0].done;
			NetworkResult result;
			result.ok = true;
			result.status = 201;
			result.status_text = "Created";
			result.final_url = "https://example.test/hold";
			result.body = {1};
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host, "if (!globalThis.__netSaved) throw new Error('pending');", 5000, &error))
			return fail(error.c_str());
		if (!WaitUntil([&] { return host.saves_ended(); }, 5000))
			return fail("main body request held the close after its save ended");
		auto saved = std::make_shared<std::promise<SaveAnswer>>();
		auto saved_future = saved->get_future();
		SaveFiles::App().Get(
			"net-hold", "answer",
			[saved](SaveAnswer answer) { saved->set_value(std::move(answer)); });
		if (saved_future.wait_for(std::chrono::seconds(5)) != std::future_status::ready)
			return fail("main save did not finish");
		const SaveAnswer answer = saved_future.get();
		if (answer.fault != SaveFault::kNone || !answer.value || !answer.value->text ||
			std::string(answer.value->bytes.begin(), answer.value->bytes.end()) != "stored-201")
			return fail("main saved answer differs");
		host.EndScripts();
	}

	{
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		if (!host.RunScript(
				R"JS(__null3dHost.lifecycle.observe((event) => {
  if (event === 'closing') globalThis.__closing = true;
});
globalThis.__netDone = false;
__null3dHost.network.networkFetch({
  id: 802, method: 'GET', url: 'https://example.test/bodyless', headers: []
}).then((response) => { globalThis.__netDone = true; }, () => { globalThis.__netDone = true; });
)JS",
				"network-hold-bodyless.js", &error)) {
			return fail(error.c_str());
		}
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				3000))
			return fail("bodyless request did not reach the platform");
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail("bodyless close was not heard");
		if (!host.saves_ended()) return fail("bodyless request took a close hold");
		{
			std::lock_guard<std::mutex> lock(mutex);
			NetworkCallback done = calls[0].done;
			NetworkResult result;
			result.ok = true;
			result.status = 200;
			result.final_url = "https://example.test/bodyless";
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host, "if (!globalThis.__netDone) throw new Error('pending');", 3000, &error))
			return fail(error.c_str());
		host.EndScripts();
	}

	{
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		if (!host.RunScript(
				R"JS(__null3dHost.lifecycle.observe((event) => {
  if (event === 'closing') globalThis.__closing = true;
});
globalThis.__netDone = false;
__null3dHost.network.networkFetch({
  id: 803, method: 'GET', url: 'https://example.test/keepalive', headers: [], keepalive: true
}).then(() => { globalThis.__netDone = true; }, () => { globalThis.__netDone = true; });
)JS",
				"network-hold-keepalive.js", &error)) {
			return fail(error.c_str());
		}
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				3000))
			return fail("keepalive request did not reach the platform");
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail("keepalive close was not heard");
		if (host.saves_ended()) return fail("keepalive request did not take a close hold");
		{
			std::lock_guard<std::mutex> lock(mutex);
			NetworkCallback done = calls[0].done;
			NetworkResult result;
			result.ok = true;
			result.status = 200;
			result.final_url = "https://example.test/keepalive";
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host, "if (!globalThis.__netDone) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.saves_ended(); }, 3000))
			return fail("keepalive request did not release its hold");
		host.EndScripts();
	}

	{
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		std::vector<uint64_t> cancelled;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		platform.SetNetworkCancelHandler([&](uint64_t id) {
			std::lock_guard<std::mutex> lock(mutex);
			cancelled.push_back(id);
		});
		if (!host.RunScript(
				R"JS(__null3dHost.lifecycle.observe((event) => {
  if (event === 'closing') globalThis.__closing = true;
});
__null3dHost.network.networkFetch({
  id: 804, method: 'POST', url: 'https://example.test/cut', headers: [],
  body: new Uint8Array([1]).buffer
}).then(() => { globalThis.__netDone = true; }, () => { globalThis.__netDone = true; });
)JS",
				"network-hold-cut.js", &error)) {
			return fail(error.c_str());
		}
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				3000))
			return fail("cut request did not reach the platform");
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail("cut close was not heard");
		if (host.saves_ended()) return fail("cut body request did not hold the close");
		host.EndScripts();
		if (!WaitUntil([&] { return host.saves_ended(); }, 3000))
			return fail("close cut did not release the network hold");
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (cancelled.size() != 1) return fail("close cut did not cancel the request");
		}
	}

	{
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		if (!host.RunScript(
				R"JS(__null3dHost.lifecycle.observe((event) => {
  if (event === 'closing') globalThis.__closing = true;
});
globalThis.__workerNetDone = false;
globalThis.__workerNetError = null;
const workerId = __null3dHost.startWorker('network-hold', (data) => {
  if (data.kind === 'ready') {
    __null3dHost.postToWorker(workerId, {
      kind: 'network-hold', id: 901, body: [8, 9], save: true
    });
  } else if (data.kind === 'network-done') {
    globalThis.__workerNetDone = true;
  } else if (data.kind === 'network-error') {
    globalThis.__workerNetError = data.message;
  }
}, (caught) => { globalThis.__workerNetError = String(caught); });
)JS",
				"network-hold-worker.js", &error)) {
			return fail(error.c_str());
		}
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				5000))
			return fail("worker body request did not reach the platform");
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (!calls[0].request.has_body ||
				calls[0].request.body != std::vector<uint8_t>({8, 9}))
				return fail("worker body request bytes differ");
		}
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail("worker close was not heard");
		if (host.saves_ended()) return fail("worker body request did not hold the close");
		{
			std::lock_guard<std::mutex> lock(mutex);
			NetworkCallback done = calls[0].done;
			NetworkResult result;
			result.ok = true;
			result.status = 202;
			result.final_url = "https://example.test/worker-hold";
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host,
				"if (!globalThis.__workerNetDone) throw new Error('pending');\n"
				"if (globalThis.__workerNetError) throw new Error(globalThis.__workerNetError);",
				5000, &error) ||
			!WaitUntil([&] { return host.saves_ended(); }, 5000))
			return fail("worker body request or following save did not end the hold");
		host.EndScripts();
	}

	auto worker_hold_case = [&](const char* label, bool keepalive, bool expect_hold, int request_id) {
		HeadlessPlatform platform(base_options);
		Host host(platform);
		std::string error;
		if (!host.Initialize(&error)) return fail(error.c_str());
		std::mutex mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		const std::string script =
			"__null3dHost.lifecycle.observe((event) => { if (event === 'closing') "
			"globalThis.__closing = true; });\n"
			"globalThis.__workerNetDone = false;\n"
			"globalThis.__workerNetError = null;\n"
			"const workerId = __null3dHost.startWorker('network-hold', (data) => {\n"
			"  if (data.kind === 'ready') __null3dHost.postToWorker(workerId, { kind: "
			"'network-hold', id: " +
			std::to_string(request_id) + ", keepalive: " + (keepalive ? "true" : "false") +
			" });\n"
			"  else if (data.kind === 'network-done') globalThis.__workerNetDone = true;\n"
			"  else if (data.kind === 'network-error') globalThis.__workerNetError = data.message;\n"
			"}, (caught) => { globalThis.__workerNetError = String(caught); });\n";
		if (!host.RunScript(script, "network-hold-worker-case.js", &error))
			return fail(error.c_str());
		if (!WaitUntil(
				[&] {
					std::lock_guard<std::mutex> lock(mutex);
					return calls.size() == 1;
				},
				5000))
			return fail((std::string(label) + " worker request did not reach the platform").c_str());
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (!globalThis.__closing) throw new Error('pending');", 3000, &error) ||
			!WaitUntil([&] { return host.close_heard(); }, 3000))
			return fail((std::string(label) + " worker close was not heard").c_str());
		if (host.saves_ended() == expect_hold)
			return fail((std::string(label) + " worker hold state differs").c_str());
		{
			std::lock_guard<std::mutex> lock(mutex);
			NetworkCallback done = calls[0].done;
			NetworkResult result;
			result.ok = true;
			result.status = 200;
			result.final_url = "https://example.test/worker-hold";
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host,
				"if (!globalThis.__workerNetDone) throw new Error('pending');\n"
				"if (globalThis.__workerNetError) throw new Error(globalThis.__workerNetError);",
				5000, &error) ||
			!WaitUntil([&] { return host.saves_ended(); }, 5000))
			return fail((std::string(label) + " worker request did not finish").c_str());
		host.EndScripts();
		return true;
	};
	if (!worker_hold_case("bodyless", false, false, 902)) return false;
	if (!worker_hold_case("keepalive", true, true, 903)) return false;
	return true;
}

int main(int argc, char** argv) {
	if (argc == 3 && std::string(argv[1]) == "--live") {
		return RunLiveHost(argv[2]) ? 0 : 1;
	}
	if (argc == 3 && std::string(argv[1]) == "--closing") {
		return ASaveOvertakesTheEnginesPlans(argv[2]) ? 0 : 1;
	}
	if (argc != 2) {
		std::fprintf(stderr, "usage: null3d-host <script.js>\n");
		return 2;
	}
	const std::string script_path = argv[1];
	std::ifstream file(script_path, std::ios::binary);
	if (!file) {
		std::fprintf(stderr, "cannot read %s\n", script_path.c_str());
		return 2;
	}
	const std::string source((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
	const size_t slash = script_path.find_last_of('/');
	const std::string asset_root =
		slash == std::string::npos ? std::string(".") : script_path.substr(0, slash);
	const std::string asset_name =
		slash == std::string::npos ? script_path : script_path.substr(slash + 1);
	{
		std::string utf8;
		const uint16_t lone[] = {0xd800};
		if (null3d::host::EncodeUtf16ToUtf8Strict(lone, 1, utf8)) {
			std::fprintf(stderr, "a lone surrogate was encoded as UTF-8\n");
			return 1;
		}
		const uint16_t pair[] = {0xd83d, 0xde00};
		if (!null3d::host::EncodeUtf16ToUtf8Strict(pair, 2, utf8) ||
			utf8 != "\xf0\x9f\x98\x80") {
			std::fprintf(stderr, "a surrogate pair did not encode as UTF-8\n");
			return 1;
		}
	}
	if (!CheckLabelSnapshotFixture(asset_root + "/fixtures/label-snapshot-v1.bin")) return 1;

	std::ostringstream captured_log;
	std::atomic<int> frame_count{0};
	std::mutex frame_mutex;
	double frame_time = -1;
	std::atomic<bool> helper_ran{false};
	std::atomic<uint32_t> job_call_mask{0};

	struct DecodeCapture {
		std::mutex mutex;
		bool seen = false;
		null3d::host::ImageDecodeOptions options;
		std::vector<uint8_t> bytes;
	};
	DecodeCapture decode_capture;
	std::vector<std::thread> decode_threads;

	null3d::host::HeadlessPlatform* image_platform = nullptr;
	null3d::host::HeadlessPlatformOptions options;
	options.asset_root = asset_root;
	const std::string storage_root = "/tmp/null3d-host-storage-" + std::to_string(getpid());
	mkdir(storage_root.c_str(), 0700);
	options.storage_folder = storage_root;
	options.save_values_folder = storage_root + "/save-values";
	options.save_scratch_folder = storage_root + "/save-scratch";
	options.log_stream = &captured_log;
	options.device_info = {
		"null3D-test/1",
		3,
		true,
		6,
		2.0,
		800,
		600,
		"https://appassets.androidplatform.net/",
		true,
		true,
		true,
		"dark",
	};
	options.silent_audio = true;
	options.decode_image = [&](std::vector<uint8_t> bytes,
							   null3d::host::ImageDecodeOptions decode_options,
							   null3d::host::ImageDecodeCallback done) {
		if (bytes.size() > 4) {
			image_platform->DecodeImageWithImageIO(
				std::move(bytes), decode_options, std::move(done));
			return;
		}
		{
			std::lock_guard<std::mutex> lock(decode_capture.mutex);
			if (!decode_capture.seen) {
				decode_capture.seen = true;
				decode_capture.options = decode_options;
				decode_capture.bytes = bytes;
			}
		}
		decode_threads.emplace_back(
			[bytes = std::move(bytes), done = std::move(done)]() mutable {
				null3d::host::DecodedImage image;
				if (bytes.size() == 4) {
					image.width = 8;
					image.height = 4;
					if (bytes[0] == 1) {
						image.format = null3d::host::DecodedImage::Format::Rgba8Unorm;
						image.pixels = {9, 8, 7, 6};
					} else if (bytes[0] == 5) {
						image.format =
							null3d::host::DecodedImage::Format::Rgba8UnormSrgb;
						image.pixels = {1, 2, 3, 4};
					} else if (bytes[0] == 9) {
						image.format = null3d::host::DecodedImage::Format::Bgra8Unorm;
						image.pixels = {5, 6, 7, 8};
					} else {
						done(false, {}, "decoder rejected the bytes");
						return;
					}
					done(true, std::move(image), "");
					return;
				}
				done(false, {}, "decoder rejected the bytes");
			});
	};
	null3d::host::HeadlessPlatform platform(options);
	image_platform = &platform;
	std::string error;

	{
		using null3d::host::webgpu::RepairShaderForMoltenVk;
		const std::string shader =
			"var<workgroup> piece_tally: atomic<u32>;\n"
			"var<private> other: atomic<u32>;\n"
			"fn read_tally() -> u32 { return atomicLoad(&piece_tally); }\n"
			"fn read_parenthesized() -> u32 { return atomicLoad((&piece_tally)); }\n"
			"fn read_other() -> u32 { return atomicLoad(&other); }\n";
		const std::string repaired = RepairShaderForMoltenVk("apple", shader);
		const std::string expected =
			"var<workgroup> piece_tally: atomic<u32>;\n"
			"var<private> other: atomic<u32>;\n"
			"fn read_tally() -> u32 { return atomicAdd(&piece_tally, 0u); }\n"
			"fn read_parenthesized() -> u32 { return atomicAdd(&piece_tally, 0u); }\n"
			"fn read_other() -> u32 { return atomicLoad(&other); }\n";
		if (repaired != expected) {
			std::fprintf(stderr, "MoltenVK shader repair changed unexpected text:\n%s\n", repaired.c_str());
			return 1;
		}
		const std::string varied =
			"// var<workgroup> ghost: atomic<u32>; atomicLoad(&ghost);\n"
			"/* var<workgroup> nested: atomic<i32>; /* atomicLoad(&nested); */ */\n"
			"var < workgroup >\n"
			"  counter : atomic < i32 > ;\n"
			"var<workgroup> exact: atomic<u32>;\n"
			"var<private> private_counter: atomic<u32>;\n"
			"fn f() -> i32 {\n"
			"  let p = & counter;\n"
			"  let a = atomicLoad( ( & counter ) );\n"
			"  let b = atomicLoad(p);\n"
			"  let c = atomicLoad(& exact);\n"
			"  let d = atomicLoad(& exact_more);\n"
			"  let e = atomicLoad(& private_counter);\n"
			"  let g = atomicLoad(& ghost);\n"
			"  let h = atomicLoad(((& counter)));\n"
			"  let i = atomicLoad(/* read */ & exact);\n"
			"  return a + b + c + d + e + g + h + i;\n"
			"}\n";
		const std::string varied_expected =
			"// var<workgroup> ghost: atomic<u32>; atomicLoad(&ghost);\n"
			"/* var<workgroup> nested: atomic<i32>; /* atomicLoad(&nested); */ */\n"
			"var < workgroup >\n"
			"  counter : atomic < i32 > ;\n"
			"var<workgroup> exact: atomic<u32>;\n"
			"var<private> private_counter: atomic<u32>;\n"
			"fn f() -> i32 {\n"
			"  let p = & counter;\n"
			"  let a = atomicAdd(&counter, 0i);\n"
			"  let b = atomicAdd(&counter, 0i);\n"
			"  let c = atomicAdd(&exact, 0u);\n"
			"  let d = atomicLoad(& exact_more);\n"
			"  let e = atomicLoad(& private_counter);\n"
			"  let g = atomicLoad(& ghost);\n"
			"  let h = atomicAdd(&counter, 0i);\n"
			"  let i = atomicAdd(&exact, 0u);\n"
			"  return a + b + c + d + e + g + h + i;\n"
			"}\n";
		const std::string varied_repaired = RepairShaderForMoltenVk("apple", varied);
		if (varied_repaired != varied_expected) {
			std::fprintf(
				stderr, "MoltenVK shader repair mishandled varied WGSL:\n%s\n",
				varied_repaired.c_str());
			return 1;
		}
		const std::string scoped =
			"var<workgroup> first_counter: atomic<u32>;\n"
			"var<workgroup> second_counter: atomic<u32>;\n"
			"fn one() -> u32 {\n"
			"  let p = & first_counter;\n"
			"  return atomicLoad(p);\n"
			"}\n"
			"fn two() -> u32 {\n"
			"  let p = & second_counter;\n"
			"  return atomicLoad(p);\n"
			"}\n";
		const std::string scoped_expected =
			"var<workgroup> first_counter: atomic<u32>;\n"
			"var<workgroup> second_counter: atomic<u32>;\n"
			"fn one() -> u32 {\n"
			"  let p = & first_counter;\n"
			"  return atomicAdd(&first_counter, 0u);\n"
			"}\n"
			"fn two() -> u32 {\n"
			"  let p = & second_counter;\n"
			"  return atomicAdd(&second_counter, 0u);\n"
			"}\n";
		const std::string scoped_repaired = RepairShaderForMoltenVk("apple", scoped);
		if (scoped_repaired != scoped_expected) {
			std::fprintf(
				stderr, "MoltenVK shader repair mixed pointer aliases across functions:\n%s\n",
				scoped_repaired.c_str());
			return 1;
		}
		for (const std::string& text : {shader, varied, scoped}) {
			for (const char* vendor : {"", "amd", "intel", "arm", "samsung", "google", "Apple"}) {
				if (RepairShaderForMoltenVk(vendor, text) != text) {
					std::fprintf(
						stderr, "MoltenVK shader repair changed a shader for vendor \"%s\"\n",
						vendor);
					return 1;
				}
			}
		}
	}

	platform.Log("hello", 5);
	if (captured_log.str() != "hello\n") {
		std::fprintf(stderr, "platform Log wrote \"%s\"\n", captured_log.str().c_str());
		return 1;
	}
	captured_log.str("");
	captured_log.clear();
	platform.LogFault("no picture");
	if (captured_log.str() != "[error] no picture\n") {
		std::fprintf(stderr, "platform LogFault wrote \"%s\"\n", captured_log.str().c_str());
		return 1;
	}
	captured_log.str("");
	captured_log.clear();
	{
		std::ostringstream default_log;
		std::streambuf* original = std::cerr.rdbuf(default_log.rdbuf());
		{
			null3d::host::HeadlessPlatform default_platform;
			default_platform.Log("default-line", 12);
		}
		std::cerr.rdbuf(original);
		if (default_log.str() != "default-line\n") {
			std::fprintf(
				stderr, "default platform Log wrote \"%s\"\n", default_log.str().c_str());
			return 1;
		}
	}
	{
		std::vector<std::thread> loggers;
		for (int index = 0; index < 4; ++index) {
			loggers.emplace_back([&platform] {
				for (int line = 0; line < 25; ++line) platform.Log("concurrent", 10);
			});
		}
		for (std::thread& logger : loggers) logger.join();
		const std::string lines = captured_log.str();
		if (lines.size() != 11 * 100 ||
			std::count(lines.begin(), lines.end(), '\n') != 100) {
			std::fprintf(stderr, "concurrent platform Log calls lost or split lines\n");
			return 1;
		}
		captured_log.str("");
		captured_log.clear();
	}
	{
		std::atomic<bool> clock_order_bad{false};
		std::vector<std::thread> clocks;
		for (int index = 0; index < 4; ++index) {
			clocks.emplace_back([&] {
				double previous = platform.NowMs();
				for (int sample = 0; sample < 2000; ++sample) {
					const double now = platform.NowMs();
					if (now < previous) clock_order_bad.store(true);
					previous = now;
				}
			});
		}
		for (std::thread& clock : clocks) clock.join();
		if (clock_order_bad.load()) {
			std::fprintf(stderr, "concurrent platform NowMs calls went backwards\n");
			return 1;
		}
	}
	const double clock_before = platform.NowMs();
	std::this_thread::sleep_for(std::chrono::milliseconds(1));
	if (platform.NowMs() < clock_before || platform.DisplayIntervalMs() <= 0 ||
		platform.Thermal() != null3d::host::ThermalState::Nominal) {
		std::fprintf(stderr, "platform clock or thermal state is invalid\n");
		return 1;
	}
	null3d::host::InputEvent input;
	if (platform.PollInput(&input)) {
		std::fprintf(stderr, "headless platform reported an input event\n");
		return 1;
	}

	null3d::host::SurfaceCapabilities offered;
	offered.formats = {
		null3d::host::SurfaceFormat::Rgba16Float,
		null3d::host::SurfaceFormat::Bgra8Unorm,
	};
	offered.supports_transparent = true;
	const auto transparent_choice = null3d::host::ChooseSurfaceConfiguration(offered, 800, 600, true);
	if (!transparent_choice.ok ||
		transparent_choice.configuration.format != null3d::host::SurfaceFormat::Rgba16Float ||
		transparent_choice.configuration.alpha_mode != null3d::host::AlphaMode::Premultiplied) {
		std::fprintf(stderr, "surface selection did not choose the offered format and alpha mode\n");
		return 1;
	}
	const auto opaque_choice = null3d::host::ChooseSurfaceConfiguration(offered, 800, 600, false);
	if (!opaque_choice.ok ||
		opaque_choice.configuration.alpha_mode != null3d::host::AlphaMode::Opaque) {
		std::fprintf(stderr, "surface selection did not choose opaque alpha\n");
		return 1;
	}
	if (null3d::host::ChooseSurfaceConfiguration(offered, 0, 600, false).ok) {
		std::fprintf(stderr, "surface selection accepted a zero size\n");
		return 1;
	}
	offered.supports_transparent = false;
	if (null3d::host::ChooseSurfaceConfiguration(offered, 800, 600, true).ok) {
		std::fprintf(stderr, "surface selection accepted transparency that was not offered\n");
		return 1;
	}
	offered.formats.clear();
	if (null3d::host::ChooseSurfaceConfiguration(offered, 800, 600, false).ok) {
		std::fprintf(stderr, "surface selection accepted an empty format list\n");
		return 1;
	}

	const auto headless_offers = platform.SurfaceOffers();
	const auto headless_choice =
		null3d::host::ChooseSurfaceConfiguration(headless_offers, 640, 360, false);
	if (!headless_choice.ok ||
		!platform.ConfigureSurface(headless_choice.configuration, &error)) {
		std::fprintf(stderr, "headless surface configure failed: %s\n", error.c_str());
		return 1;
	}
	null3d::host::SurfaceConfiguration current;
	if (!platform.CurrentSurface(&current) || current.width != 640 || current.height != 360) {
		std::fprintf(stderr, "headless surface did not keep its first configuration\n");
		return 1;
	}
	auto rotated = headless_choice.configuration;
	rotated.width = 360;
	rotated.height = 640;
	if (!platform.ConfigureSurface(rotated, &error) || !platform.CurrentSurface(&current) ||
		current.width != 360 || current.height != 640 || platform.surface_configure_count() != 2) {
		std::fprintf(stderr, "headless surface did not reconfigure: %s\n", error.c_str());
		return 1;
	}
	const uint64_t generation_before_release = platform.SurfaceGeneration();
	platform.ReleaseSurface();
	if (platform.CurrentSurface(&current)) {
		std::fprintf(stderr, "headless surface stayed configured after release\n");
		return 1;
	}
	if (platform.SurfaceGeneration() <= generation_before_release) {
		std::fprintf(stderr, "headless surface release did not advance the generation\n");
		return 1;
	}
	if (platform.ConfigureSurface(null3d::host::SurfaceConfiguration{}, &error) ||
		error.empty()) {
		std::fprintf(stderr, "headless surface accepted an invalid configuration\n");
		return 1;
	}

	std::vector<uint8_t> asset;
	if (!platform.ReadAsset(asset_name, &asset, &error) ||
		std::string(asset.begin(), asset.end()) != source) {
		std::fprintf(stderr, "asset read failed: %s\n", error.c_str());
		return 1;
	}
	const uint64_t range_offset = source.size() > 20 ? 5 : 0;
	const uint64_t range_length = source.size() > range_offset ? 20 : 0;
	std::vector<uint8_t> range;
	if (!platform.ReadAssetRange(asset_name, range_offset, range_length, &range, &error) ||
		range.size() != std::min<uint64_t>(range_length, source.size() - range_offset) ||
		std::string(range.begin(), range.end()) !=
			source.substr(range_offset, range.size())) {
		std::fprintf(stderr, "asset range read failed: %s\n", error.c_str());
		return 1;
	}
	if (platform.ReadAsset("missing-asset", &asset, &error) || platform.ReadAsset("../escape", &asset, &error) ||
		error.empty()) {
		std::fprintf(stderr, "asset reader accepted a missing or escaping path\n");
		return 1;
	}
	if (platform.ReadAssetRange(asset_name, source.size() + 1, 1, &range, &error) ||
		error.empty()) {
		std::fprintf(stderr, "asset range reader accepted an offset past the end\n");
		return 1;
	}
	if (!platform.ReadAssetRange(asset_name, source.size(), 8, &range, &error) ||
		!range.empty()) {
		std::fprintf(stderr, "asset range reader failed at the exact end: %s\n", error.c_str());
		return 1;
	}

	{
		std::mutex decode_mutex;
		std::condition_variable decode_done;
		bool decoded_called = false;
		bool decoded_ok = true;
		std::string decoded_error;
		null3d::host::HeadlessPlatform real_platform;
		real_platform.DecodeImage(
			std::vector<uint8_t>{1, 2, 3}, null3d::host::ImageDecodeOptions{},
			[&](bool ok, null3d::host::DecodedImage, std::string message) {
				std::lock_guard<std::mutex> lock(decode_mutex);
				decoded_called = true;
				decoded_ok = ok;
				decoded_error = std::move(message);
				decode_done.notify_all();
			});
		{
			std::unique_lock<std::mutex> lock(decode_mutex);
			if (!decode_done.wait_for(
					lock, std::chrono::milliseconds(2000), [&] { return decoded_called; })) {
				std::fprintf(stderr, "headless image decoder did not call back\n");
				return 1;
			}
		}
		if (decoded_ok || decoded_error.empty()) {
			std::fprintf(stderr, "headless image decoder accepted malformed bytes\n");
			return 1;
		}
	}
	{
		using namespace null3d::host;
		std::vector<uint8_t> pattern;
		if (!platform.ReadAsset("fixtures/images/pattern.png", &pattern, &error)) {
			std::fprintf(stderr, "cannot read the pattern fixture: %s\n", error.c_str());
			return 1;
		}
		null3d::host::HeadlessPlatformOptions pool_options;
		pool_options.image_decode_bytes = 130;
		null3d::host::HeadlessPlatform limited(pool_options);
		auto expect_busy = [&](std::vector<uint8_t> bytes, const char* label) {
			std::mutex busy_mutex;
			std::condition_variable busy_done;
			bool called = false;
			bool ok = true;
			std::string message;
			limited.DecodeImageWithImageIO(
				std::move(bytes), null3d::host::ImageDecodeOptions{},
				[&](bool result, null3d::host::DecodedImage, std::string error_text) {
					std::lock_guard<std::mutex> lock(busy_mutex);
					called = true;
					ok = result;
					message = std::move(error_text);
					busy_done.notify_all();
				});
			std::unique_lock<std::mutex> lock(busy_mutex);
			if (!busy_done.wait_for(
					lock, std::chrono::milliseconds(2000), [&] { return called; })) {
				std::fprintf(stderr, "the limited image pool did not report %s\n", label);
				return false;
			}
			if (ok || message != null3d::host::kImageDecodeBusyError) {
				std::fprintf(
					stderr, "the limited image pool reported %s as \"%s\"\n", label,
					message.c_str());
				return false;
			}
			return true;
		};
		if (!expect_busy(pattern, "a full decode reservation")) return 1;
		std::vector<uint8_t> oversized(131, 1);
		if (!expect_busy(std::move(oversized), "an oversized input")) return 1;
		null3d::host::HeadlessPlatformOptions resize_pool_options;
		resize_pool_options.image_decode_bytes = 300;
		null3d::host::HeadlessPlatform resize_limited(resize_pool_options);
		std::mutex resize_mutex;
		std::condition_variable resize_done;
		bool resize_called = false;
		bool resize_ok = true;
		std::string resize_message;
		null3d::host::ImageDecodeOptions resize_options;
		resize_options.resize_width = 8;
		resize_options.resize_height = 8;
		resize_limited.DecodeImageWithImageIO(
			pattern, resize_options,
			[&](bool result, null3d::host::DecodedImage, std::string message) {
				std::lock_guard<std::mutex> lock(resize_mutex);
				resize_called = true;
				resize_ok = result;
				resize_message = std::move(message);
				resize_done.notify_all();
			});
		{
			std::unique_lock<std::mutex> lock(resize_mutex);
			if (!resize_done.wait_for(
					lock, std::chrono::milliseconds(2000), [&] { return resize_called; })) {
				std::fprintf(stderr, "the resize-limited image pool did not call back\n");
				return 1;
			}
		}
		if (resize_ok || resize_message != null3d::host::kImageDecodeBusyError) {
			std::fprintf(
				stderr, "the image pool did not reserve the resized target: \"%s\"\n",
				resize_message.c_str());
			return 1;
		}
	}
	{
		using namespace null3d::host;
		const int expected[8][6] = {
			{0, 1, 2, 3, 4, 5}, {1, 0, 3, 2, 5, 4}, {5, 4, 3, 2, 1, 0},
			{4, 5, 2, 3, 0, 1}, {0, 2, 4, 1, 3, 5}, {4, 2, 0, 5, 3, 1},
			{5, 3, 1, 4, 2, 0}, {1, 3, 5, 0, 2, 4},
		};
		for (uint32_t tag = 1; tag <= 8; tag++) {
			std::vector<uint8_t> pixels(6 * 4);
			for (int i = 0; i < 6; i++) {
				pixels[i * 4] = static_cast<uint8_t>(10 + i);
				pixels[i * 4 + 1] = static_cast<uint8_t>(20 + i);
				pixels[i * 4 + 2] = static_cast<uint8_t>(30 + i);
				pixels[i * 4 + 3] = 255;
			}
			ImageDecodeOptions options;
			options.color_space_conversion = ColorSpaceConversion::None;
			DecodedImage image;
			std::string error;
			if (!ApplyImageDecodeOptions(2, 3, std::move(pixels), tag, options, &image, &error)) {
				std::fprintf(stderr, "orientation tag %u failed: %s\n", tag, error.c_str());
				return 1;
			}
			const uint32_t want_width = tag >= 5 ? 3 : 2;
			const uint32_t want_height = tag >= 5 ? 2 : 3;
			if (image.width != want_width || image.height != want_height ||
				image.format != DecodedImage::Format::Rgba8Unorm) {
				std::fprintf(stderr, "orientation tag %u returned a wrong shape\n", tag);
				return 1;
			}
			for (int i = 0; i < 6; i++) {
				const uint8_t red = image.pixels[i * 4];
				if (red != static_cast<uint8_t>(10 + expected[tag - 1][i])) {
					std::fprintf(
						stderr, "orientation tag %u pixel %d has red %u\n", tag, i, red);
					return 1;
				}
				if (image.pixels[i * 4 + 3] != 255) {
					std::fprintf(stderr, "orientation tag %u changed alpha\n", tag);
					return 1;
				}
			}
		}
		ImageDecodeOptions premultiply;
		premultiply.premultiply_alpha = PremultiplyAlpha::Premultiply;
		premultiply.color_space_conversion = ColorSpaceConversion::None;
		std::vector<uint8_t> alpha = {200, 100, 50, 0, 200, 100, 50, 128};
		DecodedImage premultiplied;
		std::string error;
		if (!ApplyImageDecodeOptions(2, 1, std::move(alpha), 1, premultiply, &premultiplied, &error)) {
			std::fprintf(stderr, "premultiply test failed: %s\n", error.c_str());
			return 1;
		}
		if (premultiplied.pixels[0] != 0 || premultiplied.pixels[1] != 0 ||
			premultiplied.pixels[2] != 0 || premultiplied.pixels[3] != 0 ||
			premultiplied.pixels[4] != 100 || premultiplied.pixels[5] != 50 ||
			premultiplied.pixels[6] != 25 || premultiplied.pixels[7] != 128) {
			std::fprintf(stderr, "premultiply of zero and mid alpha pixels differs\n");
			return 1;
		}
		std::string limit_error;
		if (ValidateImageInputSize(kMaxImageInputBytes + 1, &limit_error) ||
			ValidateImageDimensions(100000, 100000, &limit_error) ||
			ValidateImageDimensions(8192, 4096, &limit_error) == false) {
			std::fprintf(stderr, "image limit checks differ\n");
			return 1;
		}
		if (ValidateImagePreflightDimensions(20000, 20000, &limit_error) ||
			limit_error.find("header dimensions") == std::string::npos ||
			ValidateImagePreflightDimensions(8192, 4096, &limit_error) == false) {
			std::fprintf(stderr, "image preflight limit checks differ\n");
			return 1;
		}
		uint32_t dim_width = 0;
		uint32_t dim_height = 0;
		ImageDecodeOptions resize_one_side;
		resize_one_side.image_orientation = ImageOrientation::FromImage;
		resize_one_side.resize_width = 4;
		if (!ImageDecodeOutputDimensions(
				2, 3, 6, resize_one_side, &dim_width, &dim_height, &limit_error) ||
			dim_width != 4 || dim_height != 3) {
			std::fprintf(
				stderr, "oriented output dimensions differ: %ux%u %s\n", dim_width, dim_height,
				limit_error.c_str());
			return 1;
		}
		ImageDecodeOptions resize_oversized;
		resize_oversized.resize_width = 100000;
		resize_oversized.resize_height = 100000;
		if (ImageDecodeOutputDimensions(
				4, 4, 1, resize_oversized, &dim_width, &dim_height, &limit_error) ||
			limit_error.find("resized image is too large") == std::string::npos) {
			std::fprintf(stderr, "oversized resize dimensions were accepted\n");
			return 1;
		}
	}
	{
		using namespace null3d::host;
		ImageDecodePool pool(1, 100);
		std::mutex gate_mutex;
		std::condition_variable gate;
		bool first_started = false;
		bool first_release = false;
		std::vector<int> order;
		auto push_order = [&](int value) {
			std::lock_guard<std::mutex> lock(gate_mutex);
			order.push_back(value);
			gate.notify_all();
		};
		if (!pool.Submit(40, [&] {
				{
					std::lock_guard<std::mutex> lock(gate_mutex);
					first_started = true;
					gate.notify_all();
				}
				std::unique_lock<std::mutex> lock(gate_mutex);
				gate.wait(lock, [&] { return first_release; });
				order.push_back(1);
			})) {
			std::fprintf(stderr, "image pool rejected its first task\n");
			return 1;
		}
		{
			std::unique_lock<std::mutex> lock(gate_mutex);
			if (!gate.wait_for(
					lock, std::chrono::milliseconds(2000),
					[&] { return first_started; })) {
				std::fprintf(stderr, "image pool worker did not start\n");
				return 1;
			}
		}
		if (!pool.Submit(40, [&] { push_order(2); })) {
			std::fprintf(stderr, "image pool rejected its second task\n");
			return 1;
		}
		if (pool.Submit(30, [] {})) {
			std::fprintf(stderr, "image pool accepted work past its byte budget\n");
			return 1;
		}
		if (pool.TryReserve(30)) {
			std::fprintf(stderr, "image pool reserved past its byte budget\n");
			return 1;
		}
		if (!pool.TryReserve(20)) {
			std::fprintf(stderr, "image pool refused a reservation within its budget\n");
			return 1;
		}
		pool.Release(20);
		{
			std::lock_guard<std::mutex> lock(gate_mutex);
			first_release = true;
		}
		gate.notify_all();
		{
			std::unique_lock<std::mutex> lock(gate_mutex);
			if (!gate.wait_for(
					lock, std::chrono::milliseconds(2000),
					[&] { return order.size() == 2; })) {
				std::fprintf(stderr, "image pool queued task did not finish\n");
				return 1;
			}
			if (order[0] != 1 || order[1] != 2) {
				std::fprintf(stderr, "image pool did not run tasks in FIFO order\n");
				return 1;
			}
		}
		pool.Shutdown();
		if (pool.Submit(1, [] {})) {
			std::fprintf(stderr, "image pool accepted work after shutdown\n");
			return 1;
		}
	}
	{
		using namespace null3d::host;
		ImageDecodePool pool(1, 100);
		std::atomic<int> ran{0};
		for (int index = 0; index < 3; index++) {
			if (!pool.Submit(10, [&] { ran.fetch_add(1, std::memory_order_relaxed); })) {
				std::fprintf(stderr, "image pool rejected a queued shutdown task\n");
				return 1;
			}
		}
		pool.Shutdown();
		if (ran.load(std::memory_order_relaxed) != 3) {
			std::fprintf(
				stderr, "image pool shutdown ran %d of 3 queued tasks\n",
				ran.load(std::memory_order_relaxed));
			return 1;
		}
	}

	std::thread helper =
		platform.StartHelperThread([&] { helper_ran.store(true); }, &error);
	if (!helper.joinable()) {
		std::fprintf(stderr, "helper thread did not start: %s\n", error.c_str());
		return 1;
	}
	helper.join();
	if (!helper_ran.load()) {
		std::fprintf(stderr, "helper thread did not run its entry\n");
		return 1;
	}
	std::thread empty_helper = platform.StartHelperThread({}, &error);
	if (empty_helper.joinable() || error.empty()) {
		std::fprintf(stderr, "helper thread accepted an empty entry\n");
		return 1;
	}
	null3d::host::HeadlessPlatform no_audio;
	if (no_audio.StartAudio(
			null3d::host::AudioSpec{}, [](float*, size_t) { return true; }, &error) ||
		error.empty()) {
		std::fprintf(stderr, "headless audio stub did not report its limit\n");
		return 1;
	}
	no_audio.StopAudio();

	{
		std::unique_lock<std::mutex> lock(frame_mutex);
		platform.SetFrameCallback([&](double time_ms) {
			{
				std::lock_guard<std::mutex> guard(frame_mutex);
				frame_time = time_ms;
			}
			frame_count.fetch_add(1);
		});
	}
	platform.RequestFrame();
	if (!WaitUntil([&] { return frame_count.load() >= 1; }, 2000) || frame_time < 0) {
		std::fprintf(stderr, "headless frame clock did not deliver a frame\n");
		return 1;
	}
	const int before_pause = frame_count.load();
	platform.Pause();
	platform.RequestFrame();
	std::this_thread::sleep_for(std::chrono::milliseconds(30));
	if (frame_count.load() != before_pause) {
		std::fprintf(stderr, "headless frame clock delivered a frame while paused\n");
		return 1;
	}
	platform.Resume();
	platform.RequestFrame();
	if (!WaitUntil([&] { return frame_count.load() > before_pause; }, 2000)) {
		std::fprintf(stderr, "headless frame clock did not resume\n");
		return 1;
	}
	platform.SetFrameCallback(nullptr);

	null3d::host::InputEvent pre_start_input;
	pre_start_input.type = null3d::host::InputEventType::KeyDown;
	pre_start_input.key = "KeyPreStart";
	platform.PushInput(pre_start_input);
	platform.SetLifecycleOnListen(null3d::host::LifecycleEvent::Hidden);
	auto host_holder = std::make_unique<null3d::host::Host>(platform);
	null3d::host::Host& host = *host_holder;
	if (!host.Initialize(&error)) {
		std::fprintf(stderr, "host init failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			"if (__null3dHost.lifecycle.hidden() !== true) "
			"throw new Error('the setup-time hidden event did not update hidden');",
			"prestart-lifecycle-check.js", &error)) {
		std::fprintf(stderr, "pre-start lifecycle check failed: %s\n", error.c_str());
		return 1;
	}
	platform.EmitLifecycle(null3d::host::LifecycleEvent::Shown);
	if (!host.RunScript(
			"if (__null3dHost.lifecycle.hidden() !== false) "
			"throw new Error('the immediate shown event did not update hidden');",
			"immediate-lifecycle-check.js", &error)) {
		std::fprintf(stderr, "immediate lifecycle check failed: %s\n", error.c_str());
		return 1;
	}
	host.Report("host-report", 11);
	if (captured_log.str() != "host-report\n") {
		std::fprintf(
			stderr, "host Report wrote \"%s\" to the platform log\n", captured_log.str().c_str());
		return 1;
	}
	captured_log.str("");
	captured_log.clear();
	constexpr size_t kCoreCalls = NULL3D_EXPECTED_CORE_CALLS;
	if (!host.RunScript(
			"globalThis.expectedCoreCalls = " + std::to_string(kCoreCalls) +
				"; globalThis.__testAssetName = \"" + asset_name + "\";",
			"test-setup.js", &error)) {
		std::fprintf(stderr, "test setup failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(source, script_path, &error)) {
		std::fprintf(stderr, "script failed: %s\n", error.c_str());
		return 1;
	}

	if (!host.RunScript(
			"globalThis.__afterScriptMicro = 0;\n"
			"Promise.resolve().then(() => { globalThis.__afterScriptMicro = 1; });",
			"micro-script.js", &error) ||
		!host.RunScript(
			"if (globalThis.__afterScriptMicro !== 1) "
			"throw new Error('microtasks did not drain after a script');",
			"micro-check.js", &error)) {
		std::fprintf(stderr, "microtask drain after a script failed: %s\n", error.c_str());
		return 1;
	}
	if (host.glue_function_count() != kCoreCalls) {
		std::fprintf(
			stderr, "host installed %zu core calls, expected %zu\n",
			host.glue_function_count(), kCoreCalls);
		return 1;
	}
	if (host.engine_active()) {
		std::fprintf(stderr, "the script left an engine active\n");
		return 1;
	}
	if (host.job_threads() != 0) {
		std::fprintf(stderr, "the host left %zu job threads\n", host.job_threads());
		return 1;
	}
	if (host.worker_threads_started() != 7 || host.worker_threads_exited() != 7) {
		std::fprintf(
			stderr, "the script started %u and stopped %u job threads, expected 7 each\n",
			host.worker_threads_started(), host.worker_threads_exited());
		return 1;
	}
	if (host.worker_calls_completed() != 0 || host.worker_yields() != 0) {
		std::fprintf(stderr, "the script recorded unexpected worker callbacks\n");
		return 1;
	}
	if (host.peak_job_workers() != 3) {
		std::fprintf(
			stderr, "peak job workers was %u, expected 3\n", host.peak_job_workers());
		return 1;
	}
	if (host.memory_wrap_count() < 2) {
		std::fprintf(
			stderr, "the memory bridge wrapped %zu times, expected growth\n",
			host.memory_wrap_count());
		return 1;
	}
	if (!host.CheckMemoryBridge(&error)) {
		std::fprintf(stderr, "memory bridge check failed: %s\n", error.c_str());
		return 1;
	}

	host.SetJobWorkerCallHandler([&](uint32_t index) {
		job_call_mask.fetch_or(1u << index, std::memory_order_relaxed);
	});
	if (!host.RunScript(
			"if (initHostEngine(2, 0) !== 0) throw new Error('job control engine start failed');\n"
			"glue.callJobWorker(0);\nglue.callJobWorker(1);",
			"job-control-init.js", &error)) {
		std::fprintf(stderr, "job control init script failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.engine_active()) {
		std::fprintf(stderr, "job control engine did not become active\n");
		return 1;
	}
	if (host.worker_threads_started() != 9 || host.worker_threads_exited() != 7 ||
		host.job_threads() != 2) {
		std::fprintf(
			stderr, "job control start counted %u started and %u stopped threads\n",
			host.worker_threads_started(), host.worker_threads_exited());
		return 1;
	}
	if (!WaitUntil(
			[&] {
				return host.worker_calls_completed() == 2 &&
					job_call_mask.load(std::memory_order_relaxed) == 3;
			},
			2000)) {
		std::fprintf(stderr, "job worker callbacks did not run on both workers\n");
		return 1;
	}
	if (!host.RunScript(
			"if (glue.jobWorkerCalls(0) !== 0 || glue.jobWorkerCalls(1) !== 0) "
			"throw new Error('job worker calls were not ended');",
			"job-call-done.js", &error)) {
		std::fprintf(stderr, "job worker call completion failed: %s\n", error.c_str());
		return 1;
	}
	null3d::host::SurfaceConfiguration active_surface;
	if (!host.ConfigureSurface(640, 360, false, &active_surface, &error) ||
		active_surface.format != null3d::host::SurfaceFormat::Rgba8Unorm ||
		active_surface.alpha_mode != null3d::host::AlphaMode::Opaque) {
		std::fprintf(stderr, "host surface configure failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			"globalThis.__resumeOrder = [];\n"
			"__null3dHost.lifecycle.observe((event) => { __resumeOrder.push(event); });",
			"resume-order-setup.js", &error)) {
		std::fprintf(stderr, "cannot set up the resume order check: %s\n", error.c_str());
		return 1;
	}
	host.Pause();
	if (!host.paused() || !platform.paused() || !platform.frame_clock_paused() ||
		platform.CurrentSurface(&current)) {
		std::fprintf(stderr, "pause did not stop the clock and release the surface\n");
		return 1;
	}
	if (!host.RunScript(
			R"JS(globalThis.__pausedCanvas = 'pending';
(async () => {
  try {
    const hooks = __null3dHost;
    const adapter = await hooks.gpu.requestAdapter();
    if (!adapter) throw new Error('no adapter while paused');
    const device = await adapter.requestDevice();
    const canvas = hooks.createCanvasContext();
    canvas.resize(32, 16);
    canvas.configure({
      device,
      format: 'rgba8unorm',
      alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const texture = canvas.getCurrentTexture();
    if (!texture) throw new Error('no canvas texture while paused');
    if (canvas.getCurrentTexture() !== texture) {
      throw new Error('the paused canvas texture changed within a frame');
    }
    const readback = device.createBuffer({
      size: 16 * 256,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const before = hooks.gpu.presentStats();
    device.pushErrorScope('validation');
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: texture.createView(),
          clearValue: [0, 1, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.end();
    encoder.copyTextureToBuffer(
      { texture },
      { buffer: readback, bytesPerRow: 256, rowsPerImage: 16 },
      [32, 16],
    );
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) throw new Error('the paused canvas draw failed: ' + error.message);
    await device.queue.onSubmittedWorkDone();
    await readback.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readback.getMappedRange());
    const at = 8 * 256 + 8 * 4;
    if (bytes[at] !== 0 || bytes[at + 1] !== 255 || bytes[at + 2] !== 0 || bytes[at + 3] !== 255) {
      throw new Error('the paused canvas readback differs: ' + Array.from(bytes.slice(at, at + 4)));
    }
    readback.unmap();
    readback.destroy();
    await new Promise((resolve) => hooks.setTimeout(resolve, 10));
    const after = hooks.gpu.presentStats();
    if (after.frames !== before.frames + 1) {
      throw new Error('the paused canvas did not count as one frame: ' + JSON.stringify({ before, after }));
    }
    if (after.surfacePresents !== before.surfacePresents) {
      throw new Error('the paused canvas called the surface present: ' + JSON.stringify({ before, after }));
    }
    if (after.surfacePresentFailures !== 0) {
      throw new Error('the paused canvas had a surface present failure');
    }
    canvas.unconfigure();
    device.destroy();
    globalThis.__pausedCanvas = '';
  } catch (failure) {
    globalThis.__pausedCanvas = String(failure);
  }
})();)JS",
			"paused-canvas.js", &error)) {
		std::fprintf(stderr, "cannot start the paused canvas check: %s\n", error.c_str());
		return 1;
	}
	std::string paused_canvas_error;
	if (!WaitForScript(
			host,
			"if (globalThis.__pausedCanvas === 'pending') throw new Error('pending');\n"
			"if (globalThis.__pausedCanvas !== '') throw new Error(globalThis.__pausedCanvas);",
			2000, &paused_canvas_error)) {
		std::fprintf(
			stderr, "the canvas did not draw into its offscreen texture while paused: %s\n",
			paused_canvas_error.c_str());
		return 1;
	}
	if (!host.RunScript(
			"globalThis.__resumeFrameSeen = false;\n"
			"__null3dHost.requestFrame(() => {\n"
			"  globalThis.__resumeFrameSeen = true;\n"
			"  globalThis.__resumeOrder.push('frame');\n"
			"});",
			"resume-frame-request.js", &error)) {
		std::fprintf(stderr, "cannot request a frame while paused: %s\n", error.c_str());
		return 1;
	}
	if (!host.CheckMemoryBridge(&error) ||
		!host.RunScript(
			"if (glue.sceneCapacity() === 0) throw new Error('engine lost its memory after pause');",
			"pause-check.js", &error)) {
		std::fprintf(stderr, "pause did not keep the engine memory: %s\n", error.c_str());
		return 1;
	}
	host.Resume();
	std::string resume_frame_error;
	if (!WaitForScript(
			host,
			"if (!globalThis.__resumeFrameSeen) throw new Error('pending frame not seen');\n"
			"if (globalThis.__resumeOrder.join(',') !== 'hidden,shown,frame') "
			"throw new Error('resume order: ' + JSON.stringify(__resumeOrder));",
			2000, &resume_frame_error)) {
		std::fprintf(
			stderr, "a frame callback pending across pause did not run after resume: %s\n",
			resume_frame_error.c_str());
		return 1;
	}
	if (host.paused() || platform.paused() ||
		!host.ConfigureSurface(800, 600, true, &active_surface, &error) ||
		active_surface.alpha_mode != null3d::host::AlphaMode::Premultiplied ||
		!platform.CurrentSurface(&current) || current.width != 800 ||
		current.alpha_mode != null3d::host::AlphaMode::Premultiplied) {
		std::fprintf(
			stderr, "resume or surface reconfiguration failed: %s\n", error.c_str());
		return 1;
	}

	if (!host.RunScript(
			"const wakeBefore = new Uint32Array(memory.buffer, glue.jobsWakeAddress(), 1)[0];\n"
			"if (__null3dHost.wakeJobWorkers() !== undefined) "
			"throw new Error('wake hook did not return undefined');\n"
			"const wakeAfter = new Uint32Array(memory.buffer, glue.jobsWakeAddress(), 1)[0];\n"
			"if (wakeAfter !== ((wakeBefore + 1) >>> 0)) "
			"throw new Error('wake hook did not change the wake word');",
			"wake-hook.js", &error)) {
		std::fprintf(stderr, "wake hook check failed: %s\n", error.c_str());
		return 1;
	}
	// Let idle workers finish their spin and block before the yield write must wake them.
	std::this_thread::sleep_for(std::chrono::milliseconds(150));
	const uint32_t yields_before = host.worker_yields();
	if (!host.RunScript(
			"if (__null3dHost.setJobWorkersYielded(true) !== true) "
			"throw new Error('yield hook failed');\n"
			"if (new Uint32Array(memory.buffer, glue.jobsYieldAddress(), 1)[0] !== 1) "
			"throw new Error('yield word is not set');",
			"yield-set.js", &error) ||
		!WaitUntil([&] { return host.worker_yields() > yields_before; }, 2000)) {
		std::fprintf(stderr, "yield word did not wake and yield the job workers\n");
		return 1;
	}
	if (!host.RunScript(
			"if (__null3dHost.setJobWorkersYielded(false) !== true) "
			"throw new Error('yield clear hook failed');\n"
			"if (new Uint32Array(memory.buffer, glue.jobsYieldAddress(), 1)[0] !== 0) "
			"throw new Error('yield word is not cleared');",
			"yield-clear.js", &error)) {
		std::fprintf(stderr, "yield clear check failed: %s\n", error.c_str());
		return 1;
	}
	// Let the workers stop yielding and block again before the control-block stop must wake them.
	std::this_thread::sleep_for(std::chrono::milliseconds(150));

	const uint32_t started = host.worker_threads_started();
	if (started != 9) {
		std::fprintf(stderr, "job control started at %u threads, expected 9\n", started);
		return 1;
	}
	if (!host.RunScript(
			"if (__null3dHost.stopJobWorkersThroughControlBlock() !== true) "
			"throw new Error('stop hook failed');",
			"control-stop.js", &error) ||
		!WaitUntil([&] { return host.worker_threads_exited() == started; }, 2000)) {
		std::fprintf(stderr, "control-block stop did not end the job workers: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript("glue.destroyEngine();", "job-control-destroy.js", &error) ||
		host.engine_active() || host.job_threads() != 0 ||
		host.worker_threads_started() != 9 || host.worker_threads_exited() != 9) {
		std::fprintf(stderr, "job control cleanup failed: %s\n", error.c_str());
		return 1;
	}

	// Destroy an engine while its workers still run, so a missing stop before destroy fails here.
	if (!host.RunScript(
			"if (initHostEngine(2, 0) !== 0) throw new Error('live destroy engine start failed');",
			"live-destroy-init.js", &error)) {
		std::fprintf(stderr, "live destroy init failed: %s\n", error.c_str());
		return 1;
	}
	if (host.worker_threads_started() != 11 || host.worker_threads_exited() != 9 ||
		host.job_threads() != 2) {
		std::fprintf(stderr, "live destroy engine did not start two workers\n");
		return 1;
	}
	if (!host.RunScript("glue.destroyEngine();", "live-destroy.js", &error) ||
		host.engine_active() || host.job_threads() != 0 ||
		host.worker_threads_started() != 11 || host.worker_threads_exited() != 11) {
		std::fprintf(stderr, "destroy did not stop live job workers: %s\n", error.c_str());
		return 1;
	}

	// The core clamps a requested worker count to its MAX_WORKERS; the host must do the same.
	if (!host.RunScript(
			"if (initHostEngine(256, 0) !== 0) throw new Error('clamped engine start failed');",
			"clamp-init.js", &error)) {
		std::fprintf(stderr, "clamped engine init failed: %s\n", error.c_str());
		return 1;
	}
	const uint32_t clamped_started = 11 + null3d::host::kMaxJobWorkers;
	if (host.worker_threads_started() != clamped_started ||
		host.worker_threads_exited() != 11 ||
		host.job_threads() != null3d::host::kMaxJobWorkers ||
		host.peak_job_workers() != null3d::host::kMaxJobWorkers) {
		std::fprintf(
			stderr,
			"worker count clamp failed: %u started, %u stopped, %zu threads, %u peak\n",
			host.worker_threads_started(), host.worker_threads_exited(), host.job_threads(),
			host.peak_job_workers());
		return 1;
	}
	if (!host.RunScript("glue.destroyEngine();", "clamp-destroy.js", &error) ||
		host.engine_active() || host.job_threads() != 0 ||
		host.worker_threads_started() != clamped_started ||
		host.worker_threads_exited() != clamped_started ||
		host.peak_job_workers() != null3d::host::kMaxJobWorkers) {
		std::fprintf(stderr, "clamped engine cleanup failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.CheckMemoryBridge(&error)) {
		std::fprintf(stderr, "memory bridge check failed after job control: %s\n", error.c_str());
		return 1;
	}
	if (host.memory_wrap_count() < 2) {
		std::fprintf(stderr, "host memory wrap count fell after job control\n");
		return 1;
	}

	if (!host.RunScript(
			"if (typeof globalThis.__startHostHookTests !== 'function') "
			"throw new Error('host hook tests are missing');\n"
			"globalThis.__hostHookTestsDone = false;\n"
			"globalThis.__hostHookTestsError = '';\n"
			"globalThis.__startHostHookTests();",
			"host-hook-tests-start.js", &error)) {
		std::fprintf(stderr, "cannot start host hook tests: %s\n", error.c_str());
		return 1;
	}
	std::string hook_test_error;
	if (!WaitForScript(
			host,
			"if (!globalThis.__hostHookTestsDone) throw new Error('host hook tests still running');"
			"\nif (globalThis.__hostHookTestsError) throw new Error(globalThis.__hostHookTestsError);",
			15000, &hook_test_error)) {
		std::fprintf(stderr, "host hook tests failed: %s\n", hook_test_error.c_str());
		for (std::thread& thread : decode_threads) {
			if (thread.joinable()) thread.join();
		}
		return 1;
	}
	for (std::thread& thread : decode_threads) {
		if (thread.joinable()) thread.join();
	}
	{
		// A loop still plays, so the sound that comes back shows that the new output takes it.
		const auto play_until = [&](const char* name, const std::string& condition) {
			return WaitForScript(
				host,
				"{ __soundStep(); const stats = __null3dHost.audio.stats();\n"
				"if (!(" + condition + ")) throw new Error(JSON.stringify(stats)); }",
				2000, &error) ||
				(std::fprintf(stderr, "%s: %s\n", name, error.c_str()), false);
		};
		const uint32_t starts = platform.AudioStarts();
		platform.LoseAudio();
		if (!play_until("a lost sound output did not come back", "stats.peak > 0.3")) return 1;
		if (platform.AudioStarts() != starts + 1) {
			std::fprintf(stderr, "a lost sound output did not start once again\n");
			return 1;
		}
		host.sound().SetMuted(true);
		if (!play_until(
				"a muted app still plays",
				"stats.frames > 0 && stats.silentFrames === stats.frames"))
			return 1;
		host.sound().SetMuted(false);
		if (!play_until("an app stayed muted", "stats.peak > 0.3")) return 1;
		// The limiter lets the start of a sudden loud sound through, over full scale.
		if (!play_until("a loud sound stays under full scale", "__soundLevel(8), stats.peak > 1"))
			return 1;
		for (int i = 0; i < 100 && platform.AudioPeak() < 1.0f; i++)
			std::this_thread::sleep_for(std::chrono::milliseconds(5));
		if (platform.AudioPeak() != 1.0f) {
			std::fprintf(stderr, "the output took a sample of %f\n", platform.AudioPeak());
			return 1;
		}
	}
	if (host.active_workers() != 0) {
		std::fprintf(stderr, "host left %zu worker JavaScript threads\n", host.active_workers());
		return 1;
	}
	{
		std::lock_guard<std::mutex> lock(decode_capture.mutex);
		if (!decode_capture.seen) {
			std::fprintf(stderr, "the host image decode hook did not call the platform decoder\n");
			return 1;
		}
		if (decode_capture.options.premultiply_alpha !=
				null3d::host::PremultiplyAlpha::Premultiply ||
			decode_capture.options.color_space_conversion !=
				null3d::host::ColorSpaceConversion::None ||
			decode_capture.options.image_orientation !=
				null3d::host::ImageOrientation::FlipY ||
			decode_capture.options.resize_width != 2 ||
			decode_capture.options.resize_height != 1 ||
			decode_capture.options.resize_quality != null3d::host::ResizeQuality::High) {
			std::fprintf(stderr, "the host image decode hook passed wrong options\n");
			return 1;
		}
		if (decode_capture.bytes != std::vector<uint8_t>{1, 2, 3, 4}) {
			std::fprintf(stderr, "the host image decode hook passed wrong bytes\n");
			return 1;
		}
	}
	const std::string logs = captured_log.str();
	if (logs.find("[info] host hook log test") == std::string::npos) {
		std::fprintf(stderr, "the host log hook wrote no log line\n");
		return 1;
	}
	const struct {
		const char* text;
		size_t count;
	} expected_log_lines[] = {
		{"uncaught host log mapping test", 1},
		{"frame@src/remap-fixture.ts:5:6", 1},
		{"frame@remap-fixture.js:12:34", 0},
		{"uncaught missing log hook fallback test", 1},
		{"missing-log@remap-fixture.js:1:1", 1},
		{"uncaught non-callable hook fallback test", 1},
		{"noncallable@remap-fixture.js:2:2", 1},
		{"uncaught throwing hook fallback test", 1},
		{"throwing@remap-fixture.js:3:3", 1},
		{"uncaught missing host hook fallback test", 1},
		{"missing-host@remap-fixture.js:4:4", 1},
		{"uncaught logging then throwing hook test", 1},
		{"after@src/remap-fixture.ts:6:6", 1},
		{"after@remap-fixture.js:5:5", 0},
		{"uncaught worker log mapping test", 1},
		{"worker-uncaught@src/worker-fixture.ts:9:10", 1},
		{"worker-uncaught@remap-worker.js:7:8", 0},
	};
	for (const auto& entry : expected_log_lines) {
		if (CountText(logs, entry.text) != entry.count) {
			std::fprintf(
				stderr, "expected %zu lines with \"%s\", found %zu in the host log\n", entry.count,
				entry.text, CountText(logs, entry.text));
			return 1;
		}
		// A check of a run finds an uncaught error by its level, with a log hook or without one.
		if (std::string_view(entry.text).substr(0, 9) != "uncaught ") continue;
		const size_t start = logs.rfind('\n', logs.find(entry.text)) + 1;
		if (logs.compare(start, 8, "[error] ") != 0) {
			std::fprintf(
				stderr, "an uncaught error has no error level: %s\n",
				logs.substr(start, 160).c_str());
			return 1;
		}
	}

	{
		null3d::host::EventLoop stopped(host, "run-sync-stop");
		std::string stop_error;
		if (!stopped.Start([](std::string*) { return true; }, &stop_error)) {
			std::fprintf(stderr, "cannot start the RunSync stop test loop: %s\n", stop_error.c_str());
			return 1;
		}
		std::atomic<bool> blocker_started{false};
		std::atomic<bool> release_blocker{false};
		stopped.Post([&] {
			blocker_started.store(true);
			while (!release_blocker.load(std::memory_order_acquire)) {
				std::this_thread::sleep_for(std::chrono::milliseconds(1));
			}
		});
		if (!WaitUntil([&] { return blocker_started.load(); }, 2000)) {
			std::fprintf(stderr, "the RunSync stop test blocker did not start\n");
			stopped.Stop();
			return 1;
		}
		std::atomic<int> result{-1};
		std::thread waiter([&] {
			const bool ran = stopped.RunSync([] {});
			result.store(ran ? 1 : 0, std::memory_order_release);
		});
		std::this_thread::sleep_for(std::chrono::milliseconds(100));
		stopped.RequestStop();
		release_blocker.store(true, std::memory_order_release);
		const bool returned = WaitUntil(
			[&] { return result.load(std::memory_order_acquire) >= 0; }, 2000);
		if (!returned) {
			std::fprintf(stderr, "RunSync hung when the loop stopped before its task ran\n");
			waiter.detach();
			stopped.Stop();
			return 1;
		}
		waiter.join();
		stopped.Stop();
		if (result.load(std::memory_order_acquire) != 0) {
			std::fprintf(stderr, "RunSync reported that it ran after the loop stopped\n");
			return 1;
		}
	}

	{
		null3d::host::ViewInfo view;
		view.serial = 1;
		view.view_token = 5;
		view.width = 640;
		view.height = 360;
		view.pixel_ratio = 2;
		view.insets.top = 10;
		view.insets.right = 20;
		view.insets.bottom = 30;
		view.insets.left = 40;
		view.landscape = true;
		view.visible = true;
		view.focused = true;
		platform.SetViewInfo(view);
		if (!host.RunScript(
				R"JS(const hooks = __null3dHost;
if (typeof hooks.displayIntervalMs !== 'function' || typeof hooks.thermal !== 'function')
  throw new Error('display hooks are missing');
if (!(hooks.displayIntervalMs() > 0)) throw new Error('displayIntervalMs is invalid');
if (hooks.thermal() !== 'nominal') throw new Error('thermal hook is not nominal: ' + hooks.thermal());
const info = hooks.view.info();
if (info.serial !== 1 || info.viewToken !== 5 || info.width !== 640 || info.height !== 360 ||
    info.pixelRatio !== 2 || info.insets.top !== 10 || info.insets.right !== 20 ||
    info.insets.bottom !== 30 || info.insets.left !== 40 || info.orientation !== 'landscape' ||
    info.visible !== true || info.focused !== true)
  throw new Error('view.info fields differ: ' + JSON.stringify(info));
if (hooks.view.viewToken() !== 5) throw new Error('view.viewToken differs');
globalThis.__viewEvents = [];
globalThis.__viewOff = hooks.view.observe(1, (event) => { __viewEvents.push(event); });
if (__viewEvents.length !== 1) throw new Error('view observer lacks the immediate snapshot');
if (__viewEvents[0].width !== 640 || __viewEvents[0].insets.left !== 40)
  throw new Error('immediate view snapshot fields differ');
globalThis.__lifeEvents = [];
globalThis.__lifeOff = hooks.lifecycle.observe((event) => { __lifeEvents.push(event); });
if (hooks.lifecycle.hidden() !== false) throw new Error('lifecycle.hidden starts true');
)JS",
				"view-hooks-test.js", &error)) {
			std::fprintf(stderr, "view hook setup script failed: %s\n", error.c_str());
			return 1;
		}
		view.serial = 2;
		view.view_token = 6;
		view.width = 800;
		view.height = 400;
		view.landscape = false;
		view.visible = false;
		platform.SetViewInfo(view);
		if (!WaitForScript(
				host,
				"if (!globalThis.__viewEvents || globalThis.__viewEvents.length !== 2) "
				"throw new Error('pending');\n"
				"const last = globalThis.__viewEvents[1];\n"
				"if (last.serial !== 2 || last.viewToken !== 6 || last.width !== 800 || "
				"last.height !== 400 || last.orientation !== 'portrait' || last.visible !== false) "
				"throw new Error('view change fields differ: ' + JSON.stringify(last));",
				2000, &error)) {
			std::fprintf(stderr, "view change hook failed: %s\n", error.c_str());
			return 1;
		}
		if (!host.RunScript(
				"globalThis.__viewOff(); globalThis.__viewOff();",
				"view-unsubscribe-test.js", &error)) {
			std::fprintf(stderr, "view unsubscribe script failed: %s\n", error.c_str());
			return 1;
		}
		view.serial = 3;
		platform.SetViewInfo(view);
		std::this_thread::sleep_for(std::chrono::milliseconds(40));
		if (!host.RunScript(
				"if (globalThis.__viewEvents.length !== 2) "
				"throw new Error('view observer ran after unsubscribe');",
				"view-unsubscribe-check.js", &error)) {
			std::fprintf(stderr, "view unsubscribe check failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitLifecycle(null3d::host::LifecycleEvent::Hidden);
		if (!WaitForScript(
				host,
				"if (!globalThis.__lifeEvents || globalThis.__lifeEvents.length !== 1 || "
				"globalThis.__lifeEvents[0] !== 'hidden') throw new Error('pending');\n"
				"if (globalThis.__null3dHost.lifecycle.hidden() !== true) "
				"throw new Error('lifecycle.hidden did not become true');",
				2000, &error)) {
			std::fprintf(stderr, "lifecycle hidden hook failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitLifecycle(null3d::host::LifecycleEvent::SurfaceLost);
		if (!WaitForScript(
				host,
				"if (!globalThis.__lifeEvents || globalThis.__lifeEvents.length !== 2 || "
				"globalThis.__lifeEvents[1] !== 'surface-lost') throw new Error('pending');",
				2000, &error)) {
			std::fprintf(stderr, "lifecycle surface hook failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitLifecycle(null3d::host::LifecycleEvent::Shown);
		platform.EmitLifecycle(null3d::host::LifecycleEvent::MemoryWarning);
		if (!WaitForScript(
				host,
				"if (!globalThis.__lifeEvents || globalThis.__lifeEvents.length !== 4) "
				"throw new Error('pending');\n"
				"if (globalThis.__lifeEvents[2] !== 'shown' || globalThis.__lifeEvents[3] !== 'memory-warning') "
				"throw new Error('lifecycle event names differ');\n"
				"if (globalThis.__null3dHost.lifecycle.hidden() !== false) "
				"throw new Error('lifecycle.hidden did not become false');",
				2000, &error)) {
			std::fprintf(stderr, "lifecycle shown hook failed: %s\n", error.c_str());
			return 1;
		}
		if (!host.RunScript(
				"globalThis.__lifeOff();",
				"lifecycle-unsubscribe-test.js", &error)) {
			std::fprintf(stderr, "lifecycle unsubscribe script failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitLifecycle(null3d::host::LifecycleEvent::FocusLost);
		std::this_thread::sleep_for(std::chrono::milliseconds(40));
		if (!host.RunScript(
				"if (globalThis.__lifeEvents.length !== 4) "
				"throw new Error('lifecycle observer ran after unsubscribe');\n"
				"if (globalThis.__null3dHost.lifecycle.hidden() !== true) "
				"throw new Error('lifecycle.hidden did not update without observers');",
				"lifecycle-unsubscribe-check.js", &error)) {
			std::fprintf(stderr, "lifecycle unsubscribe check failed: %s\n", error.c_str());
			return 1;
		}
		// A close goes on once the script has heard of it and no save is open.
		using null3d::host::LifecycleEvent;
		if (!host.RunScript(
				"const life = globalThis.__null3dHost.lifecycle;\n"
				"globalThis.__saveOff = life.observe((event) => {\n"
				"  if (event === 'closing') { life.beginSave(); life.beginSave(); globalThis.__closing = true; }\n"
				"});\n"
				"life.endSave();",
				"save-observer.js", &error)) {
			std::fprintf(stderr, "the save observer failed: %s\n", error.c_str());
			return 1;
		}
		const bool early = host.saves_ended() || host.close_heard();
		platform.EmitLifecycle(LifecycleEvent::Closing);
		if (!WaitForScript(
				host, "if (globalThis.__closing !== true) throw new Error('pending');", 2000, &error)) {
			std::fprintf(stderr, "the script did not hear of the close: %s\n", error.c_str());
			return 1;
		}
		const bool both_open = host.saves_ended() || !host.close_heard();
		if (!host.RunScript("__null3dHost.lifecycle.endSave();", "save-one.js", &error)) return 1;
		const bool one_open = host.saves_ended();
		if (!host.RunScript(
				"__null3dHost.lifecycle.endSave(); __saveOff();", "save-two.js", &error)) return 1;
		// A write on another thread holds the close as well, and a hold outlives its host.
		std::shared_ptr<void> write = host.HoldForSave();
		const bool writing = host.saves_ended();
		std::thread([held = std::move(write)]() mutable { held.reset(); }).join();
		std::shared_ptr<void> late;
		{
			null3d::host::HeadlessPlatform other_platform;
			null3d::host::Host other(other_platform);
			late = other.HoldForSave();
		}
		late.reset();
		if (writing) {
			std::fprintf(stderr, "a write on another thread did not hold the close\n");
			return 1;
		}
		if (early || both_open || one_open || !host.saves_ended()) {
			std::fprintf(stderr, "the host counts the open saves wrongly: %d %d %d %d\n", early,
				both_open, one_open, host.saves_ended());
			return 1;
		}
		// A worker of the game packs what the script sends it at the close, or at the end of a save of
		// its own. The script returns at once, and its work on the worker's answer is part of the save.
		// The close waits for all of that, but not for a worker that never saves.
		enum class Sender { Close, Save, Helper };
		for (const Sender sender : {Sender::Close, Sender::Save, Sender::Helper}) {
			const std::string setup = "globalThis.__fromSave = " +
				std::string(sender == Sender::Save ? "true" : "false") + "; globalThis.__helper = " +
				std::string(sender == Sender::Helper ? "true" : "false") + ";";
			if (!host.RunScript(
					setup + R"JS(
{
  const host = globalThis.__null3dHost;
  const { lifecycle } = host;
  globalThis.__workerReady = false;
  globalThis.__workerSaved = false;
  globalThis.__closeSent = false;
  const id = host.startWorker('close-saver', (data) => {
    if (data.kind === 'ready') globalThis.__workerReady = true;
    if (data.kind !== 'saved') return;
    const until = Date.now() + 50;
    while (Date.now() < until);
    lifecycle.beginSave();
    host.setTimeout(() => { globalThis.__workerSaved = true; lifecycle.endSave(); }, 50);
  }, () => {}, globalThis.__helper);
  const send = () => { host.postToWorker(id, { kind: 'save', ms: 150 }); globalThis.__closeSent = true; };
  const off = lifecycle.observe((event) => {
    if (event !== 'closing') return;
    if (!globalThis.__fromSave) { send(); return; }
    lifecycle.beginSave();
    host.setTimeout(() => { send(); lifecycle.endSave(); }, 20);
  });
  globalThis.__saverOff = () => { off(); host.terminateWorker(id); };
})JS",
					"worker-save.js", &error) ||
				!WaitForScript(
					host, "if (!globalThis.__workerReady) throw new Error('the worker is not ready');",
					5000, &error)) {
				std::fprintf(stderr, "the saving worker did not start: %s\n", error.c_str());
				return 1;
			}
			platform.EmitLifecycle(LifecycleEvent::Closing);
			if (!WaitForScript(
					host, "if (!globalThis.__closeSent) throw new Error('nothing sent');", 2000, &error)) {
				std::fprintf(stderr, "the script sent its worker nothing: %s\n", error.c_str());
				return 1;
			}
			const auto limit = std::chrono::steady_clock::now() + std::chrono::seconds(5);
			while (!host.saves_ended() && std::chrono::steady_clock::now() < limit)
				std::this_thread::sleep_for(std::chrono::milliseconds(1));
			const bool ended = host.saves_ended();
			const char* expected = sender == Sender::Helper
				? "if (globalThis.__workerSaved) throw new Error('the close waited for a helper');\n"
				: "if (!globalThis.__workerSaved) throw new Error('the close did not wait');\n";
			if (!ended ||
				!host.RunScript(
					std::string(expected) + "globalThis.__saverOff();", "worker-saved.js", &error)) {
				std::fprintf(stderr, "a close with a worker, case %d, went wrong: %s\n",
					static_cast<int>(sender), error.c_str());
				return 1;
			}
		}
		platform.EmitLifecycle(LifecycleEvent::FocusLost);
	}

	{
		null3d::host::HeadlessPlatform input_platform;
		std::atomic<int> notify_count{0};
		input_platform.SetInputNotify([&notify_count] { notify_count.fetch_add(1); });
		auto push = [&input_platform](null3d::host::InputEvent event) {
			input_platform.PushInput(event);
		};
		using Type = null3d::host::InputEventType;
		null3d::host::InputEvent down;
		down.type = Type::PointerDown;
		down.x = 12;
		down.y = 34;
		down.pointer_id = 2;
		down.pointer.button = 1;
		down.pointer.buttons = 1;
		push(down);
		null3d::host::InputEvent key;
		key.type = Type::KeyDown;
		key.key = "KeyA";
		push(key);
		null3d::host::InputEvent up;
		up.type = Type::PointerUp;
		up.pointer_id = 2;
		push(up);
		null3d::host::InputEvent polled;
		if (!input_platform.PollInput(&polled) || polled.type != Type::PointerDown ||
			polled.sequence != 1 || polled.pointer_id != 2 || polled.pointer.button != 1 ||
			polled.x != 12 || polled.y != 34) {
			std::fprintf(stderr, "input queue lost the first ordered event\n");
			return 1;
		}
		if (!input_platform.PollInput(&polled) || polled.type != Type::KeyDown ||
			polled.sequence != 2 || polled.key != "KeyA") {
			std::fprintf(stderr, "input queue lost the second ordered event\n");
			return 1;
		}
		if (!input_platform.PollInput(&polled) || polled.type != Type::PointerUp ||
			polled.sequence != 3) {
			std::fprintf(stderr, "input queue lost the third ordered event\n");
			return 1;
		}
		if (input_platform.PollInput(&polled)) {
			std::fprintf(stderr, "input queue kept an event after polling it\n");
			return 1;
		}
		if (notify_count.load() != 3) {
			std::fprintf(stderr, "input notify count differs: %d\n", notify_count.load());
			return 1;
		}

		null3d::host::InputEvent move;
		move.type = Type::PointerMove;
		move.pointer_id = 7;
		move.x = 1;
		move.y = 2;
		push(move);
		move.x = 30;
		move.y = 40;
		push(move);
		null3d::host::InputEvent blocked;
		blocked.type = Type::KeyDown;
		blocked.key = "KeyB";
		push(blocked);
		move.x = 50;
		move.y = 60;
		push(move);
		if (!input_platform.PollInput(&polled) || polled.x != 30 || polled.y != 40 ||
			polled.sequence != 5) {
			std::fprintf(stderr, "input queue did not keep the latest coalesced move\n");
			return 1;
		}
		if (!input_platform.PollInput(&polled) || polled.type != Type::KeyDown ||
			polled.key != "KeyB") {
			std::fprintf(stderr, "input queue reordered a discrete event around a move\n");
			return 1;
		}
		if (!input_platform.PollInput(&polled) || polled.x != 50 || polled.y != 60 ||
			polled.sequence != 7) {
			std::fprintf(stderr, "input queue merged a move across a discrete event\n");
			return 1;
		}

		null3d::host::InputEvent locked;
		locked.type = Type::PointerMove;
		locked.pointer_id = 8;
		locked.locked = true;
		locked.pointer.movement_x = 3;
		locked.pointer.movement_y = 4;
		push(locked);
		locked.pointer.movement_x = 5;
		locked.pointer.movement_y = 6;
		push(locked);
		null3d::host::InputEvent wheel;
		wheel.type = Type::Wheel;
		wheel.wheel_x = 2;
		wheel.wheel_y = 3;
		push(wheel);
		wheel.wheel_x = 7;
		wheel.wheel_y = 11;
		push(wheel);
		null3d::host::InputEvent repeat;
		repeat.type = Type::KeyDown;
		repeat.key = "KeyC";
		repeat.key_repeat = true;
		push(repeat);
		repeat.key = "KeyC";
		push(repeat);
		if (!input_platform.PollInput(&polled) || polled.x != 0 ||
			polled.pointer.movement_x != 8 || polled.pointer.movement_y != 10) {
			std::fprintf(stderr, "locked pointer movements did not sum: type=%u x=%f mx=%f my=%f seq=%llu\n",
				static_cast<unsigned>(polled.type), polled.x, polled.pointer.movement_x,
				polled.pointer.movement_y, static_cast<unsigned long long>(polled.sequence));
			return 1;
		}
		if (!input_platform.PollInput(&polled) || polled.wheel_x != 9 || polled.wheel_y != 14) {
			std::fprintf(stderr, "wheel deltas did not sum\n");
			return 1;
		}
		if (!input_platform.PollInput(&polled) || !polled.key_repeat || polled.key != "KeyC") {
			std::fprintf(stderr, "key repeats did not collapse\n");
			return 1;
		}

		null3d::host::InputQueue full_queue;
		null3d::host::InputEvent coalescable_move;
		coalescable_move.type = Type::PointerMove;
		coalescable_move.pointer_id = 100;
		full_queue.Push(coalescable_move);
		for (int index = 0; index < 1023; index++) {
			null3d::host::InputEvent discrete;
			discrete.type = Type::GamepadButton;
			discrete.gamepad_slot = static_cast<uint32_t>(index / 17);
			discrete.gamepad_button = static_cast<uint32_t>(index % 17);
			discrete.gamepad_axis = 1;
			full_queue.Push(discrete);
		}
		null3d::host::InputEvent overflow;
		overflow.type = Type::GamepadButton;
		overflow.gamepad_axis = 1;
		full_queue.Push(overflow);
		auto stats = full_queue.stats();
		if (stats.dropped_coalescable != 1 || stats.dropped_discrete != 0 ||
			stats.queued != null3d::host::InputQueue::kCapacity) {
			std::fprintf(stderr, "input queue overflow did not drop the coalescable event first\n");
			return 1;
		}
		if (!full_queue.Poll(&polled) || polled.type != Type::GamepadButton) {
			std::fprintf(stderr, "input queue lost a discrete event after overflow\n");
			return 1;
		}

		null3d::host::InputQueue release_queue;
		null3d::host::InputEvent release;
		release.type = Type::KeyUp;
		release.key = "KeyRelease";
		release_queue.Push(release);
		null3d::host::InputEvent press;
		press.type = Type::GamepadButton;
		press.gamepad_axis = 1;
		release_queue.Push(press);
		for (int index = 0; index < 1022; index++) {
			null3d::host::InputEvent key_up;
			key_up.type = Type::KeyUp;
			key_up.key = "Key" + std::to_string(index);
			release_queue.Push(key_up);
		}
		null3d::host::InputEvent overflow_press;
		overflow_press.type = Type::GamepadButton;
		overflow_press.gamepad_axis = 1;
		release_queue.Push(overflow_press);
		if (!release_queue.Poll(&polled) || polled.type != Type::KeyUp ||
			polled.key != "KeyRelease") {
			std::fprintf(stderr, "input queue dropped a release while a non-release was queued\n");
			return 1;
		}

		null3d::host::InputQueue duplicate_releases;
		for (int index = 0; index < 1024; index++) {
			null3d::host::InputEvent up_event;
			up_event.type = Type::PointerUp;
			up_event.pointer_id = 9;
			duplicate_releases.Push(up_event);
		}
		null3d::host::InputEvent newest_up;
		newest_up.type = Type::PointerUp;
		newest_up.pointer_id = 9;
		duplicate_releases.Push(newest_up);
		auto duplicate_stats = duplicate_releases.stats();
		if (duplicate_stats.dropped_discrete != 1024 || duplicate_stats.queued != 1) {
			std::fprintf(stderr, "input queue did not coalesce duplicate releases on overflow\n");
			return 1;
		}
		if (!duplicate_releases.Poll(&polled) || polled.sequence != 1025 ||
			polled.type != Type::PointerUp || duplicate_releases.Poll(&polled)) {
			std::fprintf(stderr, "input queue kept an old duplicate release\n");
			return 1;
		}

		null3d::host::InputQueue axis_queue;
		null3d::host::InputEvent axis;
		axis.type = Type::GamepadAxis;
		axis.gamepad_slot = 1;
		axis.gamepad_button = 2;
		axis.gamepad_axis = 0.5f;
		axis_queue.Push(axis);
		null3d::host::InputEvent axis_release = axis;
		axis_release.gamepad_release = true;
		axis_release.gamepad_axis = 0.0f;
		axis_queue.Push(axis_release);
		if (!axis_queue.Poll(&polled) || polled.sequence != 1 || polled.gamepad_axis != 0.5f) {
			std::fprintf(stderr, "gamepad axis release coalesced with a value\n");
			return 1;
		}
		if (!axis_queue.Poll(&polled) || polled.sequence != 2 || !polled.gamepad_release) {
			std::fprintf(stderr, "gamepad axis release left the queue out of order\n");
			return 1;
		}
	}

	{
		using namespace null3d::host;
		struct FakeNetworkCall {
			NetworkRequest request;
			NetworkCallback done;
		};
		struct FakeNetworkState {
			std::mutex mutex;
			std::vector<FakeNetworkCall> calls;
			std::vector<uint64_t> cancelled;
		};
		auto fake = std::make_shared<FakeNetworkState>();
		platform.SetNetworkFetchHandler([fake](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(fake->mutex);
			fake->calls.push_back(FakeNetworkCall{std::move(request), std::move(done)});
		});
		platform.SetNetworkCancelHandler([fake](uint64_t id) {
			std::lock_guard<std::mutex> lock(fake->mutex);
			fake->cancelled.push_back(id);
		});
		auto call_count = [&]() {
			std::lock_guard<std::mutex> lock(fake->mutex);
			return fake->calls.size();
		};
		auto take_done = [&](size_t index) {
			std::lock_guard<std::mutex> lock(fake->mutex);
			return fake->calls[index].done;
		};
		if (!host.RunScript(
				R"JS(globalThis.__networkResult = null;
globalThis.__networkPromise = __null3dHost.network.networkFetch({
  id: 501, method: 'GET', url: 'https://example.test/data.bin',
  headers: [['range', 'bytes=1-2'], ['x-probe', 'ok']]
});
if (!globalThis.__networkPromise || typeof globalThis.__networkPromise.then !== 'function')
  throw new Error('networkFetch did not return a promise');
globalThis.__networkPromise.then((response) => {
  globalThis.__networkResult = {
    ok: true, status: response.status, statusText: response.statusText,
    finalUrl: response.finalUrl, redirected: response.redirected,
    headers: response.headers, cancelled: response.cancelled === true,
    bytes: Array.from(new Uint8Array(response.body))
  };
}, (error) => {
  globalThis.__networkResult = { ok: false, error: String(error && error.message || error) };
});
)JS",
				"network-hook-success-setup.js", &error)) {
			std::fprintf(stderr, "network hook success setup failed: %s\n", error.c_str());
			return 1;
		}
		if (call_count() != 1) {
			std::fprintf(stderr, "networkFetch did not reach the platform once\n");
			return 1;
		}
		uint64_t first_platform_id = 0;
		{
			std::lock_guard<std::mutex> lock(fake->mutex);
			const NetworkRequest& request = fake->calls[0].request;
			const std::vector<std::pair<std::string, std::string>> expected_headers = {
				{"range", "bytes=1-2"},
				{"x-probe", "ok"},
			};
			if (request.id == 0 || request.method != "GET" ||
				request.url != "https://example.test/data.bin" ||
				request.headers != expected_headers || request.has_body || !request.body.empty() ||
				!request.follow_redirects) {
				std::fprintf(stderr, "network request fields differ\n");
				return 1;
			}
			first_platform_id = request.id;
		}
		NetworkResult first_result;
		first_result.ok = true;
		first_result.status = 206;
		first_result.status_text = "Partial Content";
		first_result.final_url = "https://example.test/final.bin";
		first_result.redirected = true;
		first_result.headers = {
			{"content-type", "application/octet-stream"},
			{"content-range", "bytes 1-2/4"},
		};
		first_result.body = {1, 2, 3, 4};
		{
			NetworkCallback done = take_done(0);
			std::thread callback_thread([done = std::move(done), first_result]() mutable {
				done(first_result);
			});
			callback_thread.join();
		}
		if (!WaitForScript(
				host,
				R"JS((() => {
if (!globalThis.__networkResult) throw new Error('pending');
const r = globalThis.__networkResult;
if (!r.ok) throw new Error('rejected: ' + r.error);
if (r.status !== 206 || r.statusText !== 'Partial Content' ||
    r.finalUrl !== 'https://example.test/final.bin' || r.redirected !== true || r.cancelled)
  throw new Error('network response fields differ: ' + JSON.stringify(r));
if (!Array.isArray(r.headers) || r.headers.length !== 2 ||
    r.headers[0][0] !== 'content-type' || r.headers[0][1] !== 'application/octet-stream' ||
    r.headers[1][0] !== 'content-range' || r.headers[1][1] !== 'bytes 1-2/4')
  throw new Error('network response headers differ: ' + JSON.stringify(r.headers));
if (r.bytes.join(',') !== '1,2,3,4')
  throw new Error('network response body differs: ' + r.bytes.join(','));
})();
)JS",
				2000, &error)) {
			std::fprintf(stderr, "network hook success failed: %s\n", error.c_str());
			return 1;
		}

		if (!host.RunScript(
				R"JS(globalThis.__networkCancelResult = null;
__null3dHost.network.networkFetch({
  id: 502, method: 'HEAD', url: 'https://example.test/cancel', headers: []
}).then((response) => {
  globalThis.__networkCancelResult = {
    ok: true, cancelled: response.cancelled === true,
    status: response.status, bodyLength: response.body.byteLength
  };
}, (error) => {
  globalThis.__networkCancelResult = { ok: false, error: String(error && error.message || error) };
});
let duplicateRejected = false;
try {
  __null3dHost.network.networkFetch({
    id: 502, method: 'GET', url: 'https://example.test/other', headers: []
  });
} catch (duplicateError) {
  duplicateRejected = String(duplicateError).includes('already active');
}
if (!duplicateRejected) throw new Error('duplicate active request id was accepted');
)JS",
				"network-hook-cancel-setup.js", &error)) {
			std::fprintf(stderr, "network hook cancel setup failed: %s\n", error.c_str());
			return 1;
		}
		uint64_t second_platform_id = 0;
		{
			std::lock_guard<std::mutex> lock(fake->mutex);
			if (fake->calls.size() != 2 || fake->calls[1].request.id == 0 ||
				fake->calls[1].request.id == first_platform_id) {
				std::fprintf(stderr, "duplicate request or cancel setup reached the platform\n");
				return 1;
			}
			second_platform_id = fake->calls[1].request.id;
		}
		if (!host.RunScript(
				"__null3dHost.network.networkCancel(502);",
				"network-hook-cancel.js", &error)) {
			std::fprintf(stderr, "network cancel hook failed: %s\n", error.c_str());
			return 1;
		}
		{
			std::lock_guard<std::mutex> lock(fake->mutex);
			if (fake->cancelled.size() != 1 || fake->cancelled[0] != second_platform_id) {
				std::fprintf(stderr, "networkCancel did not reach the platform\n");
				return 1;
			}
		}
		NetworkResult cancelled_result;
		cancelled_result.cancelled = true;
		cancelled_result.error = "request was cancelled";
		{
			NetworkCallback done = take_done(1);
			std::thread callback_thread([done = std::move(done), cancelled_result]() mutable {
				done(cancelled_result);
			});
			callback_thread.join();
		}
		if (!WaitForScript(
				host,
				R"JS((() => {
if (!globalThis.__networkCancelResult) throw new Error('pending');
const r = globalThis.__networkCancelResult;
if (!r.ok || !r.cancelled || r.status !== 0 || r.bodyLength !== 0)
  throw new Error('cancelled response fields differ: ' + JSON.stringify(r));
})();
)JS",
				2000, &error)) {
			std::fprintf(stderr, "network hook cancellation failed: %s\n", error.c_str());
			return 1;
		}
		{
			NetworkCallback done = take_done(1);
			std::thread callback_thread([done = std::move(done), cancelled_result]() {
				done(cancelled_result);
			});
			callback_thread.join();
		}
		if (!host.RunScript(
				"__null3dHost.network.networkCancel(502);",
				"network-hook-late-cancel.js", &error)) {
			std::fprintf(stderr, "late network cancel hook failed: %s\n", error.c_str());
			return 1;
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(30));
		{
			std::lock_guard<std::mutex> lock(fake->mutex);
			if (fake->cancelled.size() != 1) {
				std::fprintf(stderr, "late network cancel reached the platform\n");
				return 1;
			}
		}
		if (!host.RunScript(
				"const r = globalThis.__networkCancelResult;\n"
				"if (!r || !r.ok || !r.cancelled) throw new Error('late completion changed the result');",
				"network-hook-late-check.js", &error)) {
			std::fprintf(stderr, "late network completion check failed: %s\n", error.c_str());
			return 1;
		}

		if (!host.RunScript(
				R"JS(globalThis.__networkErrorResult = null;
__null3dHost.network.networkFetch({
  id: 503, method: 'GET', url: 'https://example.test/tls', headers: []
}).then((response) => {
  globalThis.__networkErrorResult = { ok: true };
}, (error) => {
  globalThis.__networkErrorResult = {
    ok: false, error: String(error && error.message || error)
  };
});
)JS",
				"network-hook-error-setup.js", &error)) {
			std::fprintf(stderr, "network hook error setup failed: %s\n", error.c_str());
			return 1;
		}
		if (call_count() != 3) {
			std::fprintf(stderr, "network error request did not reach the platform\n");
			return 1;
		}
		{
			NetworkResult failed_result;
			failed_result.error = "TLS certificate rejected";
			NetworkCallback done = take_done(2);
			std::thread callback_thread([done = std::move(done), failed_result]() {
				done(failed_result);
			});
			callback_thread.join();
		}
		if (!WaitForScript(
				host,
				R"JS((() => {
if (!globalThis.__networkErrorResult) throw new Error('pending');
const r = globalThis.__networkErrorResult;
if (r.ok || !String(r.error).includes('TLS certificate rejected'))
  throw new Error('network error rejection differs: ' + JSON.stringify(r));
})();
)JS",
				2000, &error)) {
			std::fprintf(stderr, "network hook error rejection failed: %s\n", error.c_str());
			return 1;
		}

		if (!host.RunScript(
				R"JS(globalThis.__networkLimitResult = null;
__null3dHost.network.networkFetch({
  id: 504, method: 'GET', url: 'https://example.test/big', headers: []
}).then((response) => {
  globalThis.__networkLimitResult = { ok: true };
}, (error) => {
  globalThis.__networkLimitResult = {
    ok: false, error: String(error && error.message || error)
  };
});
)JS",
				"network-hook-limit-setup.js", &error)) {
			std::fprintf(stderr, "network hook limit setup failed: %s\n", error.c_str());
			return 1;
		}
		if (call_count() != 4) {
			std::fprintf(stderr, "network limit request did not reach the platform\n");
			return 1;
		}
		{
			NetworkResult oversized_result;
			oversized_result.ok = true;
			oversized_result.status = 200;
			oversized_result.final_url = "https://example.test/big";
			oversized_result.body.assign(kMaxNetworkBodyBytes + 1, 0);
			NetworkCallback done = take_done(3);
			std::thread callback_thread(
				[done = std::move(done), oversized_result = std::move(oversized_result)]() mutable {
					done(std::move(oversized_result));
				});
			callback_thread.join();
		}
		if (!WaitForScript(
				host,
				R"JS((() => {
if (!globalThis.__networkLimitResult) throw new Error('pending');
const r = globalThis.__networkLimitResult;
if (r.ok || !String(r.error).includes('exceeds') || !String(r.error).includes('limit'))
  throw new Error('oversized response rejection differs: ' + JSON.stringify(r));
})();
)JS",
				2000, &error)) {
			std::fprintf(stderr, "network hook size limit failed: %s\n", error.c_str());
			return 1;
		}

		if (!host.RunScript(
				R"JS(const checkNetworkThrow = (call, text) => {
  let threw = false;
  try { call(); } catch (error) { threw = String(error).includes(text); }
  if (!threw) throw new Error('expected network error containing ' + text);
};
checkNetworkThrow(() => __null3dHost.network.networkFetch(3), 'request object');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 601, method: 'TRACE', url: 'https://example.test/', headers: []
}), 'supported HTTP method');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 601, method: 'connect', url: 'https://example.test/', headers: []
}), 'supported HTTP method');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 601, method: 'Track', url: 'https://example.test/', headers: []
}), 'supported HTTP method');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 601, method: 'bad method', url: 'https://example.test/', headers: []
}), 'supported HTTP method');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'GET', url: 'https://example.test/', headers: [], body: new ArrayBuffer(1)
}), 'cannot have a body');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'HEAD', url: 'https://example.test/', headers: [], body: new ArrayBuffer(0)
}), 'cannot have a body');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'POST', url: 'https://example.test/', headers: [], body: 'x'
}), 'ArrayBuffer');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'POST', url: 'https://example.test/', headers: [],
  body: new ArrayBuffer(64 * 1024 * 1024 + 1)
}), 'exceeds');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'POST', url: 'https://example.test/', headers: [], keepalive: 'yes'
}), 'boolean');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'POST', url: 'https://example.test/', headers: [], redirect: 'manual'
}), 'follow or error');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 603, method: 'GET', url: 'ftp://example.test/', headers: []
}), 'http and https');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: -1, method: 'GET', url: 'https://example.test/', headers: []
}), 'non-negative');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 604, method: 'GET', url: 'https://example.test/', headers: [['bad\nname', 'x']]
}), 'control characters');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 605, method: 'GET', url: 'https://example.test/', headers: [['only-one']]
}), '[name, value]');
checkNetworkThrow(() => __null3dHost.network.networkCancel(-2), 'non-negative');
)JS",
				"network-hook-validation.js", &error)) {
			std::fprintf(stderr, "network hook validation failed: %s\n", error.c_str());
			return 1;
		}
		if (call_count() != 4) {
			std::fprintf(stderr, "an invalid network request reached the platform\n");
			return 1;
		}
		platform.SetNetworkFetchHandler({});
		platform.SetNetworkCancelHandler({});
	}

	{
		using namespace null3d::host;
		// Direct platform forwarding carries body presence, bytes and redirect mode.
		{
			std::mutex mutex;
			bool called = false;
			NetworkRequest seen;
			platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
				{
					std::lock_guard<std::mutex> lock(mutex);
					called = true;
					seen = std::move(request);
				}
				if (done) {
					NetworkResult result;
					result.ok = true;
					result.status = 204;
					done(std::move(result));
				}
			});
			NetworkRequest direct;
			direct.id = 9001;
			direct.method = "POST";
			direct.url = "https://example.test/direct";
			direct.has_body = true;
			direct.body = {4, 5, 6};
			direct.follow_redirects = false;
			bool completed = false;
			platform.Fetch(direct, [&](NetworkResult) { completed = true; });
			if (!called || !completed || !seen.has_body || seen.body != std::vector<uint8_t>({4, 5, 6}) ||
				seen.follow_redirects) {
				std::fprintf(stderr, "direct platform fetch did not carry body and redirect mode\n");
				return 1;
			}
			direct.has_body = true;
			direct.body.clear();
			direct.follow_redirects = true;
			called = false;
			platform.Fetch(direct, [&](NetworkResult) { completed = true; });
			if (!called || !seen.has_body || !seen.body.empty() || !seen.follow_redirects) {
				std::fprintf(stderr, "direct platform empty body was not kept distinct\n");
				return 1;
			}
			direct.has_body = false;
			direct.body.clear();
			called = false;
			platform.Fetch(direct, [&](NetworkResult) { completed = true; });
			if (!called || seen.has_body || !seen.body.empty()) {
				std::fprintf(stderr, "direct platform absent body carried bytes\n");
				return 1;
			}
			platform.SetNetworkFetchHandler({});
		}
		struct HoldCall {
			NetworkRequest request;
			NetworkCallback done;
		};
		std::mutex fake_mutex;
		std::vector<HoldCall> calls;
		platform.SetNetworkFetchHandler([&](NetworkRequest request, NetworkCallback done) {
			std::lock_guard<std::mutex> lock(fake_mutex);
			calls.push_back(HoldCall{std::move(request), std::move(done)});
		});
		std::string error;
		if (!host.RunScript(
				R"JS(globalThis.__netCases = {};
const start = (id, extra) => {
  __null3dHost.network.networkFetch(Object.assign({
    id, method: 'POST', url: 'https://example.test/' + id, headers: []
  }, extra || {})).then(
    (response) => { __netCases[id] = { ok: true, status: response.status }; },
    (error) => { __netCases[id] = { ok: false, error: String(error && error.message || error) }; });
};
const buffer = new Uint8Array([1, 2, 3]).buffer;
start(701, { body: buffer });
buffer[0] = 9;
start(702, { body: new ArrayBuffer(0) });
start(703, {});
start(704, { redirect: 'error' });
)JS",
				"network-hook-body-setup.js", &error)) {
			std::fprintf(stderr, "network hook body setup failed: %s\n", error.c_str());
			return 1;
		}
		{
			std::lock_guard<std::mutex> lock(fake_mutex);
			if (calls.size() != 4) {
				std::fprintf(stderr, "network hook body requests differ: %zu\n", calls.size());
				return 1;
			}
			if (!calls[0].request.has_body ||
				calls[0].request.body != std::vector<uint8_t>({1, 2, 3}) ||
				!calls[0].request.follow_redirects) {
				std::fprintf(stderr, "network hook copied body bytes differ\n");
				return 1;
			}
			if (!calls[1].request.has_body || !calls[1].request.body.empty()) {
				std::fprintf(stderr, "network hook empty body presence differs\n");
				return 1;
			}
			if (calls[2].request.has_body || !calls[2].request.body.empty()) {
				std::fprintf(stderr, "network hook absent body carried a body\n");
				return 1;
			}
			if (calls[3].request.has_body || calls[3].request.follow_redirects) {
				std::fprintf(stderr, "network hook redirect error mode did not reach platform\n");
				return 1;
			}
		}
		for (size_t index = 0; index < 4; index++) {
			NetworkResult result;
			result.ok = true;
			result.status = 200;
			result.status_text = "OK";
			result.final_url = calls[index].request.url;
			result.body = {1};
			NetworkCallback done = calls[index].done;
			std::thread([done = std::move(done), result]() mutable { done(result); }).join();
		}
		if (!WaitForScript(
				host,
				R"JS((() => {
if (Object.keys(globalThis.__netCases || {}).length !== 4) throw new Error('pending');
for (const id of ['701', '702', '703', '704']) {
  const r = globalThis.__netCases[id];
  if (!r || !r.ok || r.status !== 200) throw new Error('network body result differs: ' + JSON.stringify(r));
}
})();
)JS",
				5000, &error)) {
			std::fprintf(stderr, "network hook body completion failed: %s\n", error.c_str());
			return 1;
		}
		platform.SetNetworkFetchHandler({});
	}

	{
		null3d::host::GamepadReading pad0;
		pad0.slot = 0;
		pad0.connected = true;
		pad0.buttons[0] = 1.0f;
		pad0.axes[1] = -0.5f;
		null3d::host::GamepadReading pad2;
		pad2.slot = 2;
		pad2.connected = true;
		pad2.axes[0] = 0.75f;
		platform.SetGamepads({pad0, pad2});
		if (!host.RunScript(
				R"JS(const inputHooks = __null3dHost;
if (!inputHooks.input || typeof inputHooks.input !== 'object')
  throw new Error('input hooks are missing');
const pads = inputHooks.input.gamepads();
if (pads !== inputHooks.input.gamepads())
  throw new Error('gamepads() did not reuse its snapshot array');
if (!Array.isArray(pads) || pads.length !== 4)
  throw new Error('gamepads did not return four slots');
if (!pads[0].connected || pads[0].buttons.length !== 17 || pads[0].axes.length !== 4 ||
    pads[0].buttons[0] !== 1 || pads[0].axes[1] !== -0.5)
  throw new Error('slot 0 reading differs: ' + JSON.stringify(pads[0]));
if (pads[1].connected || pads[1].slot !== 1 || pads[1].buttons.length !== 17 ||
    pads[1].axes.length !== 4)
  throw new Error('slot 1 reading differs: ' + JSON.stringify(pads[1]));
if (!pads[2].connected || pads[2].axes[0] !== 0.75)
  throw new Error('slot 2 reading differs: ' + JSON.stringify(pads[2]));
if (pads[3].connected) throw new Error('slot 3 should be empty');
globalThis.__inputEvents = [];
globalThis.__inputOff = inputHooks.input.observeScene(1, (event) => { __inputEvents.push(event); });
globalThis.__padChanges = 0;
globalThis.__padOff = inputHooks.input.observeGamepads(1, () => { __padChanges++; });
globalThis.__lockEvents = [];
globalThis.__lockOff = inputHooks.input.observePointerLock(1, (locked) => { __lockEvents.push(locked); });
if (__lockEvents.length !== 1 || __lockEvents[0] !== false)
  throw new Error('pointer lock observer lacks the immediate false state');
if (inputHooks.input.pointerLocked(1) !== false)
  throw new Error('pointerLocked starts true');
const rejects = (call) => {
  try { call(); } catch { return true; }
  return false;
};
if (!rejects(() => inputHooks.input.observeScene(2, () => {})))
  throw new Error('observeScene accepted a non-scene canvas token');
if (!rejects(() => inputHooks.input.requestPointerLock(2, undefined, () => {}, () => {})))
  throw new Error('requestPointerLock accepted a non-scene canvas token');
if (!rejects(() => inputHooks.input.exitPointerLock(2)))
  throw new Error('exitPointerLock accepted a non-scene canvas token');
if (!rejects(() => inputHooks.input.pointerLocked(2)))
  throw new Error('pointerLocked accepted a non-scene canvas token');
if (!rejects(() => inputHooks.input.observePointerLock(2, () => {})))
  throw new Error('observePointerLock accepted a non-scene canvas token');
if (!rejects(() => inputHooks.input.observeGamepads(2, () => {})))
  throw new Error('observeGamepads accepted a non-scene canvas token');
if (!rejects(() => inputHooks.view.info(2)))
  throw new Error('view.info accepted a non-scene canvas token');
if (!rejects(() => inputHooks.view.viewToken(2)))
  throw new Error('view.viewToken accepted a non-scene canvas token');
if (!rejects(() => inputHooks.view.observe(2, () => {})))
  throw new Error('view.observe accepted a non-scene canvas token');
)JS",
				"input-hooks-setup.js", &error)) {
			std::fprintf(stderr, "input hook setup script failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitGamepadsChanged();
		if (!WaitForScript(
				host,
				"if (globalThis.__padChanges !== 1) throw new Error('pending');\n"
				"if (globalThis.__null3dHost.input.gamepads()[0].axes[1] !== -0.5) "
				"throw new Error('gamepad reading changed');",
				2000, &error)) {
			std::fprintf(stderr, "gamepad change hook failed: %s\n", error.c_str());
			return 1;
		}

		null3d::host::InputEvent pointer_down;
		pointer_down.type = null3d::host::InputEventType::PointerDown;
		pointer_down.x = 10;
		pointer_down.y = 20;
		pointer_down.pointer_id = 3;
		pointer_down.pointer.button = 0;
		pointer_down.pointer.buttons = 1;
		pointer_down.pointer.kind = null3d::host::PointerKind::Touch;
		pointer_down.pointer.primary = true;
		pointer_down.pointer.modifiers = 5;
		platform.PushInput(pointer_down);
		null3d::host::InputEvent key_down;
		key_down.type = null3d::host::InputEventType::KeyDown;
		key_down.key = "KeyA";
		key_down.pointer.modifiers = 1;
		platform.PushInput(key_down);
		null3d::host::InputEvent wheel;
		wheel.type = null3d::host::InputEventType::Wheel;
		wheel.wheel_x = 2;
		wheel.wheel_y = 3;
		platform.PushInput(wheel);
		null3d::host::InputEvent pointer_up;
		pointer_up.type = null3d::host::InputEventType::PointerUp;
		pointer_up.x = 15;
		pointer_up.y = 25;
		pointer_up.pointer_id = 3;
		pointer_up.pointer.kind = null3d::host::PointerKind::Touch;
		pointer_up.pointer.primary = true;
		platform.PushInput(pointer_up);
		if (!WaitForScript(
				host,
				"if (!globalThis.__inputEvents || globalThis.__inputEvents.length !== 4) "
				"throw new Error('pending');\n"
				"const e = globalThis.__inputEvents;\n"
				"if (e[0].kind !== 'pointerdown' || e[0].pointerId !== 3 || e[0].pointerType !== 'touch' || "
				"!e[0].primary || e[0].x !== 10 || e[0].y !== 20 || e[0].button !== 0 || e[0].buttons !== 1 || "
				"e[0].modifiers !== 5 || e[0].locked !== false) "
				"throw new Error('pointer down fields differ: ' + JSON.stringify(e[0]));\n"
				"if (e[1].kind !== 'keydown' || e[1].key !== 'KeyA' || e[1].repeat !== false || "
				"e[1].modifiers !== 1) throw new Error('key fields differ: ' + JSON.stringify(e[1]));\n"
				"if (e[2].kind !== 'wheel' || e[2].wheelDeltaX !== 2 || e[2].wheelDeltaY !== 3) "
				"throw new Error('wheel fields differ: ' + JSON.stringify(e[2]));\n"
				"if (e[3].kind !== 'pointerup' || e[3].x !== 15 || e[3].y !== 25 || e[3].pointerId !== 3) "
				"throw new Error('pointer up fields differ: ' + JSON.stringify(e[3]));",
				2000, &error)) {
			std::fprintf(stderr, "input event hook failed: %s\n", error.c_str());
			return 1;
		}
		null3d::host::InputEvent locked_move;
		locked_move.type = null3d::host::InputEventType::PointerMove;
		locked_move.pointer_id = 5;
		locked_move.locked = true;
		locked_move.pointer.kind = null3d::host::PointerKind::Mouse;
		locked_move.pointer.movement_x = 7;
		locked_move.pointer.movement_y = -3;
		platform.PushInput(locked_move);
		if (!WaitForScript(
				host,
				"if (!globalThis.__inputEvents || globalThis.__inputEvents.length !== 5) "
				"throw new Error('pending');\n"
				"const lockedEvent = globalThis.__inputEvents[4];\n"
				"if (lockedEvent.kind !== 'pointermove' || lockedEvent.locked !== true || "
				"lockedEvent.x !== 7 || lockedEvent.y !== -3 || lockedEvent.movementX !== 7 || "
				"lockedEvent.movementY !== -3) "
				"throw new Error('locked movement fields differ: ' + JSON.stringify(lockedEvent));",
				2000, &error)) {
			std::fprintf(stderr, "locked input event hook failed: %s\n", error.c_str());
			return 1;
		}

		std::atomic<bool> block_started{false};
		platform.SetLogLineHandler([&](const std::string& line) {
			if (line == "[info] block-start") block_started.store(true, std::memory_order_release);
		});
		if (!host.RunScript(
				R"JS(globalThis.__drainBlock = { started: false, frame: 40, events: [] };
__null3dHost.input.observeScene(1, (event) => {
  __drainBlock.events.push({ kind: event.kind, key: event.key, frame: __drainBlock.frame });
});
__null3dHost.setTimeout(() => {
  __drainBlock.started = true;
  __null3dHost.log('info', 'block-start');
  const deadline = Date.now() + 500;
  while (Date.now() < deadline) {}
  __drainBlock.frame = 41;
}, 0);
)JS",
				"blocked-js-drain-setup.js", &error)) {
			std::fprintf(stderr, "blocked JS drain setup failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitUntil([&] { return block_started.load(std::memory_order_acquire); }, 2000)) {
			std::fprintf(stderr, "the blocked JS timer did not start\n");
			return 1;
		}
		null3d::host::InputEvent blocked_down;
		blocked_down.type = null3d::host::InputEventType::KeyDown;
		blocked_down.key = "KeyBlocked";
		platform.PushInput(blocked_down);
		null3d::host::InputEvent blocked_up;
		blocked_up.type = null3d::host::InputEventType::KeyUp;
		blocked_up.key = "KeyBlocked";
		platform.PushInput(blocked_up);
		if (!WaitForScript(
				host,
				"if (!globalThis.__drainBlock.started) throw new Error('pending');\n"
				"if (globalThis.__drainBlock.events.length !== 2) throw new Error('pending');\n"
				"const events = globalThis.__drainBlock.events;\n"
				"if (__drainBlock.frame !== 41) throw new Error('blocked frame differs: ' + __drainBlock.frame);\n"
				"if (events[0].kind !== 'keydown' || events[0].key !== 'KeyBlocked' || events[0].frame !== 41 || "
				"events[1].kind !== 'keyup' || events[1].key !== 'KeyBlocked' || events[1].frame !== 41) "
				"throw new Error('blocked drain events differ: ' + JSON.stringify(events));",
				3000, &error)) {
			std::fprintf(stderr, "blocked JS input drain failed: %s\n", error.c_str());
			return 1;
		}
		platform.SetLogLineHandler({});
		if (!host.RunScript(
				R"JS(globalThis.__lockRejected = false;
globalThis.__lockResolved = false;
__null3dHost.input.requestPointerLock(
  1,
  undefined,
  () => { globalThis.__lockResolved = true; },
  (reason) => {
    if (typeof reason !== 'string' || !reason.includes('pointer lock is not supported'))
      globalThis.__lockRejected = 'wrong reason: ' + String(reason);
    else globalThis.__lockRejected = true;
  },
);
)JS",
				"pointer-lock-refuse.js", &error)) {
			std::fprintf(stderr, "pointer lock refusal script failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitForScript(
				host,
				"if (globalThis.__lockRejected === false) throw new Error('pending');\n"
				"if (globalThis.__lockRejected !== true) throw new Error(String(globalThis.__lockRejected));\n"
				"if (globalThis.__lockResolved) throw new Error('refused pointer lock resolved');\n"
				"if (__null3dHost.input.pointerLocked(1)) throw new Error('refused pointer lock set locked');",
				2000, &error)) {
			std::fprintf(stderr, "pointer lock refusal failed: %s\n", error.c_str());
			return 1;
		}
		platform.SetPointerLockAllowed(true);
		if (!host.RunScript(
				R"JS(globalThis.__lockResolved = false;
globalThis.__lockError = null;
__null3dHost.input.requestPointerLock(
  1,
  { unadjustedMovement: true },
  () => { globalThis.__lockResolved = true; },
  (reason) => { globalThis.__lockError = String(reason); },
);
)JS",
				"pointer-lock-grant.js", &error)) {
			std::fprintf(stderr, "pointer lock grant script failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitForScript(
				host,
				"if (globalThis.__lockError !== null) throw new Error(globalThis.__lockError);\n"
				"if (!globalThis.__lockResolved) throw new Error('pending');\n"
				"if (!__null3dHost.input.pointerLocked(1)) throw new Error('grant did not lock');\n"
				"if (globalThis.__lockEvents.length !== 2 || globalThis.__lockEvents[1] !== true) "
				"throw new Error('pointer lock observer did not see true');\n"
				"const lastGrant = globalThis.__inputEvents[globalThis.__inputEvents.length - 1];\n"
				"if (!lastGrant || lastGrant.kind !== 'pointerlock' || lastGrant.locked !== true) "
				"throw new Error('pointer lock event differs: ' + JSON.stringify(lastGrant));",
				2000, &error)) {
			std::fprintf(stderr, "pointer lock grant failed: %s\n", error.c_str());
			return 1;
		}
		if (!host.RunScript(
				"__null3dHost.input.exitPointerLock(1);",
				"pointer-lock-exit.js", &error)) {
			std::fprintf(stderr, "pointer lock exit script failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitForScript(
				host,
				"if (__null3dHost.input.pointerLocked(1)) throw new Error('pending');\n"
				"if (globalThis.__lockEvents.length !== 3 || globalThis.__lockEvents[2] !== false) "
				"throw new Error('pointer lock observer did not see false');\n"
				"const lastExit = globalThis.__inputEvents[globalThis.__inputEvents.length - 1];\n"
				"if (!lastExit || lastExit.kind !== 'pointerlock' || lastExit.locked !== false) "
				"throw new Error('pointer lock unlock event differs: ' + JSON.stringify(lastExit));",
				2000, &error)) {
			std::fprintf(stderr, "pointer lock exit failed: %s\n", error.c_str());
			return 1;
		}
		const size_t count_before_unsubscribe = 0;
		(void)count_before_unsubscribe;
		if (!host.RunScript(
				"globalThis.__inputOff(); globalThis.__inputOff(); globalThis.__lockOff(); "
				"globalThis.__padOff(); globalThis.__inputBefore = __inputEvents.length;",
				"input-unsubscribe.js", &error)) {
			std::fprintf(stderr, "input unsubscribe script failed: %s\n", error.c_str());
			return 1;
		}
		null3d::host::InputEvent after_unsubscribe;
		after_unsubscribe.type = null3d::host::InputEventType::KeyDown;
		after_unsubscribe.key = "KeyUnused";
		platform.PushInput(after_unsubscribe);
		platform.EmitGamepadsChanged();
		std::this_thread::sleep_for(std::chrono::milliseconds(40));
		if (!host.RunScript(
				"if (globalThis.__inputEvents.length !== globalThis.__inputBefore) "
				"throw new Error('input observer ran after unsubscribe');\n"
				"if (globalThis.__padChanges !== 1) "
				"throw new Error('gamepad observer ran after unsubscribe');",
				"input-unsubscribe-check.js", &error)) {
			std::fprintf(stderr, "input unsubscribe check failed: %s\n", error.c_str());
			return 1;
		}
		if (!EventsKeepTheirOrder(platform, host) || !LastResumeShows(platform, host)) return 1;
	}

	{
		if (!host.RunScript(
				R"JS(globalThis.__obsLog = [];
globalThis.__obsCount = 0;
globalThis.__obsOff = __null3dHost.view.observe(1, (event) => {
  __obsLog.push('first:' + event.serial);
  if (++__obsCount === 2) __obsOff();
});
globalThis.__obsOther = __null3dHost.view.observe(1, (event) => {
  __obsLog.push('second:' + event.serial);
});
globalThis.__obsThrow = __null3dHost.view.observe(1, () => { throw new Error('observer boom'); });
)JS",
				"observer-robustness-setup.js", &error)) {
			std::fprintf(stderr, "observer robustness setup failed: %s\n", error.c_str());
			return 1;
		}
		null3d::host::ViewInfo change;
		change.serial = 10;
		change.view_token = 6;
		change.width = 700;
		change.height = 300;
		change.pixel_ratio = 2;
		change.visible = true;
		change.focused = true;
		platform.SetViewInfo(change);
		if (!WaitForScript(
				host,
				"if (globalThis.__obsLog.length < 4) throw new Error('pending');\n"
				"if (!__obsLog.includes('first:10') || !__obsLog.includes('second:10')) "
				"throw new Error('multiple observers missed an update: ' + JSON.stringify(__obsLog));",
				2000, &error)) {
			std::fprintf(stderr, "multiple observer test failed: %s\n", error.c_str());
			return 1;
		}
		change.serial = 11;
		change.width = 710;
		platform.SetViewInfo(change);
		if (!WaitForScript(
				host,
				"if (!globalThis.__obsLog.includes('second:11')) throw new Error('pending');\n"
				"if (globalThis.__obsLog.includes('first:11')) "
				"throw new Error('observer ran after unsubscribing inside its callback');",
				2000, &error)) {
			std::fprintf(stderr, "unsubscribe inside callback test failed: %s\n", error.c_str());
			return 1;
		}
	}
	{
		std::atomic<bool> block_started{false};
		platform.SetLogLineHandler([&](const std::string& line) {
			if (line == "[info] ordering-block-start") {
				block_started.store(true, std::memory_order_release);
			}
		});
		if (!host.RunScript(
				R"JS(__null3dHost.setTimeout(() => {
  __null3dHost.log('info', 'ordering-block-start');
  const deadline = Date.now() + 250;
  while (Date.now() < deadline) {}
}, 0);
)JS",
				"ordering-block-setup.js", &error)) {
			std::fprintf(stderr, "ordering block setup failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitUntil([&] { return block_started.load(std::memory_order_acquire); }, 2000)) {
			std::fprintf(stderr, "the ordering block timer did not start\n");
			return 1;
		}
		null3d::host::ViewInfo next = platform.View();
		next.serial += 1;
		next.view_token = 8;
		platform.SetViewInfo(next);
		null3d::host::LabelBindCommand queued_bind;
		queued_bind.view_token = 8;
		queued_bind.handle = 40;
		queued_bind.binding_epoch = 2;
		queued_bind.op = null3d::host::LabelBindCommand::Op::Bind;
		queued_bind.id = "orderBind";
		if (!platform.EmitLabelBind(queued_bind)) {
			std::fprintf(stderr, "a bind for the newly set view token was rejected\n");
			return 1;
		}
		platform.EmitUiMessage(8, "orderMessage", "1");
		if (!host.RunScript(
				R"JS(globalThis.__orderBinds = [];
globalThis.__orderMessages = [];
globalThis.__orderBindOff = __null3dHost.ui.observeLabelBindings((change) => {
  __orderBinds.push(change);
});
globalThis.__orderMsgOff = __null3dHost.ui.onMessage((name, json) => {
  __orderMessages.push([name, json]);
});
)JS",
				"ordering-observer-setup.js", &error)) {
			std::fprintf(stderr, "ordering observer setup failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitForScript(
				host,
				"if (globalThis.__orderBinds.length !== 1 || globalThis.__orderMessages.length !== 1) "
				"throw new Error('pending');\n"
				"if (__orderBinds[0].id !== 'orderBind' || __orderBinds[0].viewToken !== 8) "
				"throw new Error('view change dropped the queued label bind: ' + JSON.stringify(__orderBinds));\n"
				"if (__orderMessages[0][0] !== 'orderMessage' || __orderMessages[0][1] !== '1') "
				"throw new Error('view change dropped the queued UI message: ' + JSON.stringify(__orderMessages));",
				2000, &error)) {
			std::fprintf(stderr, "ordering queue test failed: %s\n", error.c_str());
			return 1;
		}
		block_started.store(false, std::memory_order_release);
		if (!host.RunScript(
				R"JS(__orderBinds = [];
__null3dHost.setTimeout(() => {
  __null3dHost.log('info', 'ordering-block-start');
  const deadline = Date.now() + 250;
  while (Date.now() < deadline) {}
}, 0);
)JS",
				"detach-block-setup.js", &error)) {
			std::fprintf(stderr, "detach block setup failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitUntil([&] { return block_started.load(std::memory_order_acquire); }, 2000)) {
			std::fprintf(stderr, "the detach block timer did not start\n");
			return 1;
		}
		null3d::host::LabelBindCommand detach_now;
		detach_now.view_token = 8;
		detach_now.handle = 0;
		detach_now.binding_epoch = 3;
		detach_now.op = null3d::host::LabelBindCommand::Op::Detach;
		detach_now.id = "";
		if (!platform.EmitLabelBind(detach_now)) {
			std::fprintf(stderr, "an active-view detach for the ordering test was rejected\n");
			return 1;
		}
		null3d::host::ViewInfo detached_view = next;
		detached_view.serial += 1;
		detached_view.view_token = 0;
		platform.SetViewInfo(detached_view);
		if (!WaitForScript(
				host,
				"if (globalThis.__orderBinds.length !== 1) throw new Error('pending');\n"
				"if (__orderBinds[0].op !== 'detach' || __orderBinds[0].viewToken !== 8) "
				"throw new Error('detach after view metrics clear was dropped: ' + JSON.stringify(__orderBinds));",
				2000, &error)) {
			std::fprintf(stderr, "detach acceptance test failed: %s\n", error.c_str());
			return 1;
		}
		null3d::host::ViewInfo restored_view = next;
		restored_view.serial = detached_view.serial + 1;
		restored_view.view_token = 6;
		platform.SetViewInfo(restored_view);
		platform.SetLogLineHandler({});
		if (!WaitForScript(
				host,
				"if (__null3dHost.view.info().viewToken !== 6) throw new Error('pending');\n"
				"__orderBindOff(); __orderMsgOff();\n"
				"if (__orderBinds.length !== 1) throw new Error('detach count changed');",
				2000, &error)) {
			std::fprintf(stderr, "ordering cleanup failed: %s\n", error.c_str());
			return 1;
		}
	}
	{
		null3d::host::UiCounters counters;
		counters.label_crossing_hidden = 4;
		counters.label_stale_dropped = 2;
		platform.SetUiCounters(counters);
		platform.EmitUiMessage("zero", "{\"pre\":true}");
		null3d::host::LabelBindCommand earlyA;
		earlyA.view_token = 6;
		earlyA.handle = 1;
		earlyA.binding_epoch = 1;
		earlyA.op = null3d::host::LabelBindCommand::Op::Bind;
		earlyA.id = "earlyA";
		platform.EmitLabelBind(earlyA);
		null3d::host::LabelBindCommand earlyB = earlyA;
		earlyB.handle = 2;
		earlyB.id = "earlyB";
		platform.EmitLabelBind(earlyB);
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		if (!host.RunScript(
				R"JS(globalThis.__uiMessages = [];
globalThis.__uiBinds = [];
globalThis.__uiMsgOff = __null3dHost.ui.onMessage((name, json) => {
  __uiMessages.push([name, json]);
  if (name === 'two') __uiMsgOff();
});
globalThis.__uiBindOff = __null3dHost.ui.observeLabelBindings((change) => {
  __uiBinds.push(change);
});
let rejectedType = false;
try { __null3dHost.ui.sendMessage('score', '3'); } catch (_) { rejectedType = true; }
if (rejectedType) throw new Error('a string name and JSON text were rejected');
let rejectedName = false;
try { __null3dHost.ui.sendMessage('score', 3); } catch (error) {
  rejectedName = String(error).includes('string name and JSON text');
}
if (!rejectedName) throw new Error('a non-string UI payload was accepted');
const bytes = new Uint8Array(96);
bytes.set([78, 51, 76, 66], 0);
const view = new DataView(bytes.buffer);
view.setUint16(4, 1, true);
view.setUint32(8, 7, true);
view.setUint32(12, 42, true);
view.setUint32(16, 9, true);
view.setUint32(20, 1, true);
view.setUint32(24, 64, true);
view.setUint32(32, 5, true);
__null3dHost.ui.sendLabelFrame(bytes.buffer);
view.setUint32(16, 10, true);
__null3dHost.ui.sendLabelFrame(bytes.buffer);
let rejectedSnapshot = false;
try { __null3dHost.ui.sendLabelFrame(new ArrayBuffer(31)); } catch (error) {
  rejectedSnapshot = String(error).includes('invalid label snapshot');
}
if (!rejectedSnapshot) throw new Error('a malformed label snapshot was accepted');
__null3dHost.ui.clearLabels(7);
const stats = __null3dHost.ui.stats();
if (stats.labelMalformed !== 1) throw new Error('labelMalformed differs: ' + stats.labelMalformed);
if (stats.labelCrossingHidden !== 4) throw new Error('labelCrossingHidden differs');
if (stats.labelSnapshotsStale !== 2) throw new Error('labelSnapshotsStale differs');
if (stats.labelSnapshotsDropped !== 1) throw new Error('labelSnapshotsDropped differs: ' + stats.labelSnapshotsDropped);
)JS",
				"ui-hooks-setup.js", &error)) {
			std::fprintf(stderr, "UI hooks setup failed: %s\n", error.c_str());
			return 1;
		}
		if (!WaitForScript(
				host,
				"if (globalThis.__uiMessages.length !== 1) throw new Error('pre-observer message pending');\n"
				"if (__uiMessages[0][0] !== 'zero' || __uiMessages[0][1] !== '{\"pre\":true}') "
				"throw new Error('pre-observer message differs: ' + JSON.stringify(__uiMessages));\n"
				"if (globalThis.__uiBinds.length !== 2) throw new Error('pre-observer binds pending');\n"
				"if (__uiBinds[0].id !== 'earlyA' || __uiBinds[1].id !== 'earlyB' || "
				"__uiBinds[0].viewToken !== 6 || __uiBinds[1].handle !== 2) "
				"throw new Error('pre-observer binds differ: ' + JSON.stringify(__uiBinds));",
				2000, &error)) {
			std::fprintf(stderr, "UI pre-observer delivery failed: %s\n", error.c_str());
			return 1;
		}
		const auto posted_messages = platform.PostedUiMessages();
		if (posted_messages.size() != 1 || posted_messages[0].first != "score" ||
			posted_messages[0].second != "3") {
			std::fprintf(stderr, "UI message did not reach the platform\n");
			return 1;
		}
		if (!WaitUntil([&] { return platform.PostedLabelFrames().size() >= 1; }, 2000)) {
			std::fprintf(stderr, "coalesced label frame did not reach the platform\n");
			return 1;
		}
		const auto frames = platform.PostedLabelFrames();
		if (frames.size() != 1 || frames[0].view_token != 7 || frames[0].binding_epoch != 42 ||
			frames[0].presented_frame != 10 || frames[0].bytes.size() != 96) {
			std::fprintf(stderr, "label frame did not reach the platform\n");
			return 1;
		}
		const auto cleared = platform.ClearedUiBindings();
		if (cleared.size() != 1 || cleared[0] != 7) {
			std::fprintf(stderr, "clearLabels did not reach the platform\n");
			return 1;
		}
		platform.EmitUiMessage("one", "1");
		platform.EmitUiMessage("two", "{\"x\":2}");
		if (!WaitForScript(
				host,
				"if (globalThis.__uiMessages.length !== 3) throw new Error('pending');\n"
				"if (__uiMessages[1][0] !== 'one' || __uiMessages[1][1] !== '1' || "
				"__uiMessages[2][0] !== 'two' || __uiMessages[2][1] !== '{\"x\":2}') "
				"throw new Error('UI messages differ: ' + JSON.stringify(__uiMessages));",
				2000, &error)) {
			std::fprintf(stderr, "UI message observer failed: %s\n", error.c_str());
			return 1;
		}
		platform.EmitUiMessage("three", "3");
		null3d::host::LabelBindCommand bind;
		bind.view_token = 6;
		bind.handle = 5;
		bind.binding_epoch = 2;
		bind.op = null3d::host::LabelBindCommand::Op::Bind;
		bind.id = "score";
		platform.EmitLabelBind(bind);
		if (!WaitForScript(
				host,
				"if (globalThis.__uiBinds.length !== 3) throw new Error('pending');\n"
				"const change = __uiBinds[2];\n"
				"if (change.viewToken !== 6 || change.handle !== 5 || change.bindingEpoch !== 2 || "
				"change.op !== 'bind' || change.id !== 'score') "
				"throw new Error('label binding event differs: ' + JSON.stringify(change));\n"
				"if (__uiMessages.length !== 3) throw new Error('UI message after unsubscribe');\n"
				"__uiBindOff(); __uiBindOff(); __uiMsgOff();",
				2000, &error)) {
			std::fprintf(stderr, "UI observer events failed: %s\n", error.c_str());
			return 1;
		}
		null3d::host::LabelBindCommand unbind;
		unbind.view_token = 6;
		unbind.handle = 5;
		unbind.binding_epoch = 3;
		unbind.op = null3d::host::LabelBindCommand::Op::Unbind;
		unbind.id = "score";
		platform.EmitLabelBind(unbind);
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		if (!host.RunScript(
				"if (globalThis.__uiBinds.length !== 3) throw new Error('label binding after unsubscribe');",
				"ui-unsubscribe-check.js", &error)) {
			std::fprintf(stderr, "UI unsubscribe check failed: %s\n", error.c_str());
			return 1;
		}
	}
	{
		const null3d::host::ViewInfo saved_view = platform.View();
		platform.EmitUiMessage("stale", "{\"stale\":true}");
		// The early queue holds the unbind command from the unsubscribe check. An explicit
		// detach clears it and counts it as dropped.
		null3d::host::LabelBindCommand detachCommand;
		detachCommand.view_token = saved_view.view_token;
		detachCommand.handle = 0;
		detachCommand.binding_epoch = 4;
		detachCommand.op = null3d::host::LabelBindCommand::Op::Detach;
		detachCommand.id = "";
		if (!platform.EmitLabelBind(detachCommand)) {
			std::fprintf(stderr, "an active-view detach command was rejected\n");
			return 1;
		}
		// Filling the early queue beyond 4096 commands rejects the new bind and reports it.
		bool overflow_accepted = true;
		for (int i = 0; i < 4097; i++) {
			null3d::host::LabelBindCommand bulk;
			bulk.view_token = saved_view.view_token;
			bulk.handle = 100 + i;
			bulk.binding_epoch = 10 + i;
			bulk.op = null3d::host::LabelBindCommand::Op::Bind;
			bulk.id = "bulk";
			const bool accepted = platform.EmitLabelBind(bulk);
			if (i < 4096 && !accepted) {
				std::fprintf(stderr, "early label bind %d was rejected before the queue filled\n", i);
				return 1;
			}
			if (i == 4096) overflow_accepted = accepted;
		}
		if (overflow_accepted) {
			std::fprintf(stderr, "a bind past the 4096 early queue limit was accepted\n");
			return 1;
		}
		null3d::host::LabelBindCommand staleToken;
		staleToken.view_token = saved_view.view_token - 1;
		staleToken.handle = 9000;
		staleToken.binding_epoch = 5000;
		staleToken.op = null3d::host::LabelBindCommand::Op::Bind;
		staleToken.id = "staleToken";
		if (platform.EmitLabelBind(staleToken)) {
			std::fprintf(stderr, "a stale-token label bind was accepted\n");
			return 1;
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		null3d::host::ViewInfo detached = saved_view;
		detached.serial = saved_view.serial + 1;
		detached.view_token = 0;
		platform.SetViewInfo(detached);
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		platform.EmitUiMessage(saved_view.view_token, "lateAfterDetach", "1");
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		// A command arriving after detach must not requeue for the restored view.
		null3d::host::LabelBindCommand afterDetach = staleToken;
		afterDetach.view_token = saved_view.view_token;
		afterDetach.id = "afterDetach";
		if (platform.EmitLabelBind(afterDetach)) {
			std::fprintf(stderr, "a post-detach stale-token label bind was accepted\n");
			return 1;
		}
		platform.SetViewInfo(saved_view);
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
	}
	{
		if (!host.RunScript(
				"__null3dHost.reportStart(21, true, null);\n"
				"__null3dHost.reportStart(22, false, 'boom');\n"
				"let rejectedStart = false;\n"
				"try { __null3dHost.reportStart(-1, true, null); } catch (_) { rejectedStart = true; }\n"
				"if (!rejectedStart) throw new Error('a negative start token was accepted');",
				"report-start-hook.js", &error)) {
			std::fprintf(stderr, "reportStart hook test failed: %s\n", error.c_str());
			return 1;
		}
		const auto starts = platform.StartResults();
		if (starts.size() != 2 || starts[0].token != 21 || !starts[0].ok ||
			starts[1].token != 22 || starts[1].ok || starts[1].error != "boom") {
			std::fprintf(stderr, "reportStart results differ\n");
			return 1;
		}
		std::string start_error;
		if (!host.StartSketchAsync(
				31, "fixtures/native-start-entry.js", "?mood=Night", "low", true, "",
				&start_error)) {
			std::fprintf(stderr, "asynchronous sketch start was not posted: %s\n", start_error.c_str());
			return 1;
		}
		if (!WaitUntil([&] { return platform.StartResults().size() >= 3; }, 2000)) {
			std::fprintf(stderr, "asynchronous sketch start gave no result\n");
			return 1;
		}
		if (!host.RunScript(
				"if (globalThis.__nativeStartCalls.length !== 1) throw new Error('start count');\n"
				"const call = __nativeStartCalls[0];\n"
				"if (call[0] !== 31 || call[1] !== 'fixtures/native-start-entry.js' || "
				"call[2] !== 'low' || call[3] !== true || call[4] !== '?mood=Night' || "
				"!call[5] || call[5].width !== 1420 || call[5].height !== 600) "
				"throw new Error('start arguments differ: ' + JSON.stringify(call));",
				"report-start-args.js", &error)) {
			std::fprintf(stderr, "asynchronous sketch start arguments failed: %s\n", error.c_str());
			return 1;
		}
		const auto after_start = platform.StartResults();
		if (after_start.back().token != 31 || !after_start.back().ok) {
			std::fprintf(stderr, "asynchronous sketch start result differs\n");
			return 1;
		}
		if (!host.StartSketchAsync(
				32, "fixtures/missing-entry.js", "", "", false, "", &start_error)) {
			std::fprintf(stderr, "missing entry start was not posted: %s\n", start_error.c_str());
			return 1;
		}
		if (!WaitUntil([&] { return platform.StartResults().size() >= 4; }, 2000)) {
			std::fprintf(stderr, "missing entry start gave no result\n");
			return 1;
		}
		const auto missing = platform.StartResults().back();
		if (missing.token != 32 || missing.ok || missing.error.empty()) {
			std::fprintf(stderr, "missing entry start result differs\n");
			return 1;
		}
	}
	if (!host.RunScript(
			"globalThis.__oldContext = 7;"
			"globalThis.__oldTimer = 0;"
			"__null3dHost.setTimeout(() => { globalThis.__oldTimer = 1; }, 0);",
			"pre-restart-script.js", &error)) {
		std::fprintf(stderr, "pre-restart script failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RestartScriptContext(&error)) {
		std::fprintf(stderr, "script context restart failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			R"JS(const hooks = __null3dHost;
if (hooks.sceneCanvasToken() !== 2)
  throw new Error('restart scene token differs: ' + hooks.sceneCanvasToken());
if (typeof hooks.ui.sendMessage !== 'function' || typeof hooks.ui.stats !== 'function')
  throw new Error('the restarted context lacks UI hooks');
if (typeof globalThis.__oldContext !== 'undefined' || typeof globalThis.__oldTimer !== 'undefined')
  throw new Error('the restarted context kept old globals');
let rejected = false;
try { hooks.view.info(1); } catch { rejected = true; }
if (!rejected) throw new Error('the old scene token stayed accepted');
if (hooks.view.info(2).viewToken !== 6)
  throw new Error('the new scene token did not read the current view');
if (hooks.ui.stats().messageDroppedPreStart !== 3)
  throw new Error('detached view did not count its dropped messages: ' + hooks.ui.stats().messageDroppedPreStart);
if (hooks.ui.stats().labelBindingsEarlyDropped !== 4098)
  throw new Error('detached view did not drop its early label binds: ' + hooks.ui.stats().labelBindingsEarlyDropped);
if (hooks.ui.stats().labelBindingsStale !== 2)
  throw new Error('stale label binds were not counted: ' + hooks.ui.stats().labelBindingsStale);
globalThis.__restartUi = [];
globalThis.__restartBinds = [];
globalThis.__restartUiOff = hooks.ui.onMessage((name, json) => { globalThis.__restartUi.push([name, json]); });
globalThis.__restartBindOff = hooks.ui.observeLabelBindings((change) => { globalThis.__restartBinds.push(change); });
globalThis.__restartView = [];
hooks.view.observe(2, (event) => { globalThis.__restartView.push(event); });
if (globalThis.__restartView.length !== 1 || globalThis.__restartView[0].width !== 710)
  throw new Error('the restarted view observer lacked its snapshot');
)JS",
			"post-restart-script.js", &error)) {
		std::fprintf(stderr, "post-restart script failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			"if (globalThis.__restartUi.length !== 0) throw new Error('a detached view message replayed: ' + JSON.stringify(__restartUi));\n"
			"if (globalThis.__restartBinds.length !== 0) throw new Error('a detached view label bind replayed: ' + JSON.stringify(__restartBinds));\n"
			"globalThis.__restartUiOff(); globalThis.__restartBindOff();\n"
			"globalThis.__stopStats = __null3dHost.ui.stats();",
			"post-restart-ui-check.js", &error)) {
		std::fprintf(stderr, "post-restart UI check failed: %s\n", error.c_str());
		return 1;
	}
	{
		null3d::host::LabelBindCommand pending_bind;
		pending_bind.view_token = 6;
		pending_bind.handle = 77;
		pending_bind.binding_epoch = 5;
		pending_bind.op = null3d::host::LabelBindCommand::Op::Bind;
		pending_bind.id = "stopBind";
		if (!platform.EmitLabelBind(pending_bind)) {
			std::fprintf(stderr, "the stop hook early bind was rejected\n");
			return 1;
		}
		platform.EmitUiMessage(6, "beforeStop", "1");
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		const size_t frames_before = platform.PostedLabelFrames().size();
		if (!host.RunScript(
				R"JS(const bytes = new Uint8Array(96);
bytes.set([78, 51, 76, 66], 0);
const view = new DataView(bytes.buffer);
view.setUint16(4, 1, true);
view.setUint32(8, 6, true);
view.setUint32(12, 7, true);
view.setUint32(16, 1, true);
view.setUint32(20, 1, true);
view.setUint32(24, 64, true);
view.setUint32(32, 77, true);
__null3dHost.ui.sendLabelFrame(bytes.buffer);
__null3dHost.reportSketchStopped();
)JS",
				"stop-hook-script.js", &error)) {
			std::fprintf(stderr, "stop hook script failed: %s\n", error.c_str());
			return 1;
		}
		if (platform.SketchStoppedCount() != 1) {
			std::fprintf(stderr, "reportSketchStopped did not reach the platform\n");
			return 1;
		}
		if (!host.RunScript(
				R"JS(__null3dHost.reportSketchStopped('E1302: the GPU is lost', true);)JS",
				"stop-hook-failure-script.js", &error)) {
			std::fprintf(stderr, "stop hook failure script failed: %s\n", error.c_str());
			return 1;
		}
		const auto stopped = platform.StoppedReports();
		if (stopped.size() != 2 || stopped[0].failure != "" || stopped[0].tooHeavy ||
			stopped[1].failure != "E1302: the GPU is lost" || !stopped[1].tooHeavy) {
			std::fprintf(stderr, "reportSketchStopped did not pass the failure and its cause\n");
			return 1;
		}
		if (platform.PostedLabelFrames().size() != frames_before) {
			std::fprintf(stderr, "a label frame survived the stop hook\n");
			return 1;
		}
		if (!host.RunScript(
				R"JS(globalThis.__stopMessages = [];
globalThis.__stopMessageOff = __null3dHost.ui.onMessage((name) => {
  __stopMessages.push(name);
});
const before = globalThis.__stopStats;
const after = __null3dHost.ui.stats();
if (after.messageDroppedPreStart !== before.messageDroppedPreStart + 1)
  throw new Error('stop hook did not drop the pending UI message: ' + after.messageDroppedPreStart);
if (after.labelBindingsEarlyDropped !== before.labelBindingsEarlyDropped + 1)
  throw new Error('stop hook did not drop the early label bind: ' + after.labelBindingsEarlyDropped);
if (after.labelSnapshotsDropped !== before.labelSnapshotsDropped + 1)
  throw new Error('stop hook did not drop the pending label frame: ' + after.labelSnapshotsDropped);
)JS",
				"stop-hook-check.js", &error)) {
			std::fprintf(stderr, "stop hook check failed: %s\n", error.c_str());
			return 1;
		}
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		if (!host.RunScript(
				"if (globalThis.__stopMessages.length !== 0) "
				"throw new Error('a pending UI message replayed after stop');\n"
				"__null3dHost.ui.onMessage((name) => { globalThis.__stopMessages.push(name); });",
				"stop-hook-message-check.js", &error)) {
			std::fprintf(stderr, "stop hook message check failed: %s\n", error.c_str());
			return 1;
		}
	}
	if (!host.CheckMemoryBridge(&error)) {
		std::fprintf(stderr, "restarted memory bridge failed: %s\n", error.c_str());
		return 1;
	}
	host.FailNextScriptStartForTest("injected restart failure");
	std::string failed_restart;
	if (host.RestartScriptContext(&failed_restart)) {
		std::fprintf(stderr, "injected restart failure was not reported\n");
		return 1;
	}
	if (failed_restart.find("injected restart failure") == std::string::npos) {
		std::fprintf(stderr, "injected restart error differs: %s\n", failed_restart.c_str());
		return 1;
	}
	if (host.RunScript("1;", "no-loop.js", &error)) {
		std::fprintf(stderr, "a script ran after a failed restart\n");
		return 1;
	}
	if (!host.RestartScriptContext(&error)) {
		std::fprintf(stderr, "restart retry failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			R"JS(const hooks = __null3dHost;
if (hooks.sceneCanvasToken() !== 4)
  throw new Error('retry scene token differs: ' + hooks.sceneCanvasToken());
if (typeof globalThis.__oldContext !== 'undefined')
  throw new Error('the retry context kept old globals');
if (hooks.audio.stats().running) throw new Error('the sound of the old context still plays');
hooks.audio.start();
if (!hooks.audio.stats().running) throw new Error('the new context cannot open its sound');
)JS",
			"post-retry-script.js", &error)) {
		std::fprintf(stderr, "restart retry context failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(
			"__null3dHost.view.observe(__null3dHost.sceneCanvasToken(), () => {});"
			"__null3dHost.lifecycle.observe(() => {});"
			"__null3dHost.input.observeScene(__null3dHost.sceneCanvasToken(), () => {});"
			"__null3dHost.input.observePointerLock(__null3dHost.sceneCanvasToken(), () => {});"
			"__null3dHost.input.observeGamepads(__null3dHost.sceneCanvasToken(), () => {});",
			"destruction-observers.js", &error)) {
		std::fprintf(stderr, "destruction observer setup failed: %s\n", error.c_str());
		return 1;
	}
	std::printf(
		"host ok: %zu core calls, %zu memory wraps, %u peak job workers, "
		"%u worker threads started and stopped, %u yields, %u worker calls\n",
		host.glue_function_count(), host.memory_wrap_count(), host.peak_job_workers(),
		host.worker_threads_started(), host.worker_yields(), host.worker_calls_completed());
	if (!RestartBreaksOffAScript(host)) return 1;
	{
		// A queued save outlives the script context and still finishes whole in its writer.
		if (!host.RunScript(
				"for (let i = 0; i < 8; i++) "
				"__null3dHost.saves.set('outlive', 'v' + i, new ArrayBuffer(2 << 20));",
				"save-outlive.js", &error)) {
			std::fprintf(stderr, "outliving save setup failed: %s\n", error.c_str());
			return 1;
		}
		host.Leave(true);
		host.EndScripts();
		host_holder.reset();
		auto answer = std::make_shared<std::promise<null3d::host::SaveAnswer>>();
		null3d::host::SaveFiles::App().Get(
			"outlive", "v7",
			[answer](null3d::host::SaveAnswer given) { answer->set_value(std::move(given)); });
		auto saved = answer->get_future();
		if (saved.wait_for(std::chrono::seconds(10)) != std::future_status::ready) {
			std::fprintf(stderr, "a save queued before the close did not finish\n");
			return 1;
		}
		const auto result = saved.get();
		if (result.fault != null3d::host::SaveFault::kNone || !result.value ||
			result.value->bytes.size() != (2u << 20)) {
			std::fprintf(stderr, "the save that outlived its host is not whole\n");
			return 1;
		}
	}
	if (!NetworkHoldTests(options)) return 1;
	if (!ACloseEndsBesideTheNext() || !CloseNamesItsSteps(platform) ||
		!AListenerCanSaveWhileItRuns(platform) || !TheCloseOvertakesWhatWaits(platform) ||
		!ABrokenScriptHearsNothing(platform)) {
		return 1;
	}
	if (!ALeaveStopsTheEarMaker(platform)) return 1;
	// Each of these runs and reports, also when one before it fails.
	bool builds_end = OpenRequestsLetTheDeviceGo(platform, captured_log);
	builds_end = BuildsWaitForTheirTurn() && builds_end;
	builds_end = BuildsFollowTheClose(platform) && builds_end;
	builds_end = TheEndDropsWaitingBuilds(platform) && builds_end;
	if (!builds_end) return 1;
	if (!RetiredDeviceEndsAfterPlatformGone()) return 1;
	if (!DestroyWithBuildsInWork()) return 1;
	if (!ContextReleaseRunsOnceOnFailure(platform)) return 1;
	if (!FailedSetupsLeaveTheReaperFree(platform)) return 1;
	const bool later_ok = LaterHostsWork(platform);
	std::error_code cleanup_error;
	std::filesystem::remove_all(std::filesystem::path(storage_root), cleanup_error);
	return later_ok && !cleanup_error ? 0 : 1;
}
