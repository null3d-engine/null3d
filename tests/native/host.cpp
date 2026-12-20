// Runs a JavaScript script through the shared native host and checks the seam, the platform
// services and the job control words after it ends.
//
// Usage: null3d-host <script.js>
//        null3d-host --live <asset-dir>  Run the built live sketch and boot path headlessly.

#include "event_loop.h"
#include "headless_platform.h"
#include "host.h"
#include "image_decode.h"
#include "label_snapshot.h"
#include "platform.h"
#include "text.h"
#include "webgpu/webgpu_bridge.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <functional>
#include <iostream>
#include <iterator>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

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

int main(int argc, char** argv) {
	if (argc == 3 && std::string(argv[1]) == "--live") {
		return RunLiveHost(argv[2]) ? 0 : 1;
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
				request.headers != expected_headers) {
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
  id: 601, method: 'POST', url: 'https://example.test/', headers: []
}), 'GET and HEAD');
checkNetworkThrow(() => __null3dHost.network.networkFetch({
  id: 602, method: 'GET', url: 'https://example.test/', headers: [], body: 'x'
}), 'request body');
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
	host_holder.reset();
	return 0;
}
