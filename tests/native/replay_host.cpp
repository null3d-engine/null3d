// Runs a small draw list through the Rust replay loop and the C++ Dawn session on the headless
// host. It checks buffer and texture uploads, a render pass with a draw, a compute pass, copies,
// readbacks and timestamp queries.

#include "headless_platform.h"
#include "webgpu/webgpu_bridge.h"
#include "webgpu/replay_bridge.h"

#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

using null3d::host::HeadlessPlatform;
using null3d::host::HeadlessPlatformOptions;
using namespace null3d::host::webgpu;

constexpr uint32_t kOpCreateBuffer = 1;
constexpr uint32_t kOpWriteBuffer = 2;
constexpr uint32_t kOpCreateTexture = 4;
constexpr uint32_t kOpResizeCanvas = 6;
constexpr uint32_t kOpCreateBindGroup = 9;
constexpr uint32_t kOpWriteTexture = 11;
constexpr uint32_t kOpBeginRenderPass = 16;
constexpr uint32_t kOpSetPipeline = 17;
constexpr uint32_t kOpSetBindGroup = 18;
constexpr uint32_t kOpDraw = 21;
constexpr uint32_t kOpEndRenderPass = 25;
constexpr uint32_t kOpBeginComputePass = 40;
constexpr uint32_t kOpSetComputePipeline = 41;
constexpr uint32_t kOpDispatch = 42;
constexpr uint32_t kOpEndComputePass = 44;
constexpr uint32_t kOpCopyBufferToBuffer = 48;
constexpr uint32_t kOpCopyTextureToBuffer = 50;
constexpr uint32_t kOpReadBuffer = 53;
constexpr uint32_t kOpSubmit = 63;

constexpr uint32_t kNoTarget = 0xffffffffu;
constexpr uint32_t kBufferStorage = 0x80;
constexpr uint32_t kBufferCopySrc = 0x04;
constexpr uint32_t kBufferCopyDst = 0x08;
constexpr uint32_t kBufferMapRead = 0x01;
constexpr uint32_t kTextureCopySrc = 0x01;
constexpr uint32_t kTextureCopyDst = 0x02;
constexpr uint32_t kTextureRenderAttachment = 0x10;
constexpr uint32_t kFormatRgba8Unorm = 2;

uint32_t FloatBits(float value) {
	uint32_t bits = 0;
	std::memcpy(&bits, &value, sizeof(bits));
	return bits;
}

struct DrawList {
	std::vector<uint32_t> words;

	void Add(uint32_t op, std::initializer_list<uint32_t> operands) {
		const uint32_t length = static_cast<uint32_t>(operands.size()) + 1;
		words.push_back((length << 8) | (op & 0xffu));
		words.insert(words.end(), operands.begin(), operands.end());
	}
};

void SetWord(std::vector<uint8_t>& memory, size_t offset, uint32_t value) {
	std::memcpy(memory.data() + offset, &value, sizeof(value));
}

void SetBytes(std::vector<uint8_t>& memory, size_t offset, const uint8_t* bytes, size_t count) {
	std::memcpy(memory.data() + offset, bytes, count);
}

template <typename Predicate>
bool PumpUntil(Bridge& bridge, Predicate predicate, int timeout_ms) {
	const auto deadline =
		std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
	while (std::chrono::steady_clock::now() < deadline) {
		bridge.ProcessEvents();
		if (predicate()) return true;
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
	}
	bridge.ProcessEvents();
	return predicate();
}

bool Run(std::string* failure) {
	std::ostringstream log;
	HeadlessPlatformOptions options;
	options.log_stream = &log;
	options.display_interval_ms = 1000.0;
	HeadlessPlatform platform(options);
	auto bridge = std::make_shared<Bridge>(platform);
	std::string error;
	if (!bridge->Initialize(&error)) {
		*failure = "bridge initialization: " + error;
		return false;
	}

	std::shared_ptr<Adapter> adapter;
	error.clear();
	bridge->RequestAdapter(
		AdapterOptions{},
		[&](std::shared_ptr<Adapter> result, std::string message) {
			adapter = std::move(result);
			error = std::move(message);
		});
	if (!PumpUntil(*bridge, [&] { return adapter != nullptr || !error.empty(); }, 10000)) {
		*failure = "adapter request timed out";
		return false;
	}
	if (!adapter) {
		*failure = "adapter request: " + error;
		return false;
	}
	if (!adapter->HasFeature(WGPUFeatureName_TimestampQuery)) {
		*failure = "the headless Dawn adapter does not offer timestamp-query";
		return false;
	}

	DeviceRequestOptions device_options;
	device_options.required_features.push_back(WGPUFeatureName_TimestampQuery);
	std::shared_ptr<Device> device;
	error.clear();
	adapter->RequestDevice(
		device_options, [&](std::shared_ptr<Device> result, std::string message) {
			device = std::move(result);
			error = std::move(message);
		});
	if (!PumpUntil(*bridge, [&] { return device != nullptr || !error.empty(); }, 10000)) {
		*failure = "device request timed out";
		return false;
	}
	if (!device) {
		*failure = "device request: " + error;
		return false;
	}
	std::string device_error;
	device->SetErrorHandler([&](WGPUErrorType, const std::string& message) {
		device_error = message;
	});

	auto render_module = device->CreateShaderModule(
		"replay render",
		R"(
@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
    let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
    let y = f32(index & 2u) * 2.0 - 1.0;
    return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4<f32> {
    return vec4<f32>(1.0, 0.0, 0.0, 1.0);
}
)",
		&error);
	if (!render_module) {
		*failure = "render shader module: " + error;
		return false;
	}
	RenderPipelineDesc render_desc;
	render_desc.label = "replay render pipeline";
	render_desc.auto_layout = true;
	render_desc.vertex_module = render_module;
	render_desc.vertex_entry = "vs_main";
	render_desc.fragment_module = render_module;
	render_desc.fragment_entry = "fs_main";
	ColorTarget render_target;
	render_target.format = WGPUTextureFormat_RGBA8Unorm;
	render_desc.targets.push_back(render_target);
	auto render_pipeline = device->CreateRenderPipeline(render_desc, &error);
	if (!render_pipeline) {
		*failure = "render pipeline: " + error;
		return false;
	}

	auto compute_module = device->CreateShaderModule(
		"replay compute",
		R"(
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(1, 1, 1)
fn main() {
    data[0] = data[0] + 1u;
}
)",
		&error);
	if (!compute_module) {
		*failure = "compute shader module: " + error;
		return false;
	}
	BindGroupLayoutDesc layout_desc;
	layout_desc.label = "replay storage layout";
	BindGroupLayoutEntryDesc layout_entry;
	layout_entry.binding = 0;
	layout_entry.visibility = WGPUShaderStage_Compute;
	layout_entry.has_buffer = true;
	layout_entry.buffer = WGPU_BUFFER_BINDING_LAYOUT_INIT;
	layout_entry.buffer.type = WGPUBufferBindingType_Storage;
	layout_desc.entries.push_back(layout_entry);
	auto layout = device->CreateBindGroupLayout(layout_desc, &error);
	if (!layout) {
		*failure = "bind group layout: " + error;
		return false;
	}
	PipelineLayoutDesc pipeline_layout_desc;
	pipeline_layout_desc.label = "replay pipeline layout";
	pipeline_layout_desc.layouts.push_back(layout);
	auto pipeline_layout = device->CreatePipelineLayout(pipeline_layout_desc, &error);
	if (!pipeline_layout) {
		*failure = "pipeline layout: " + error;
		return false;
	}
	ComputePipelineDesc compute_desc;
	compute_desc.label = "replay compute pipeline";
	compute_desc.layout = pipeline_layout;
	compute_desc.auto_layout = false;
	compute_desc.module = compute_module;
	compute_desc.entry_point = "main";
	auto compute_pipeline = device->CreateComputePipeline(compute_desc, &error);
	if (!compute_pipeline) {
		*failure = "compute pipeline: " + error;
		return false;
	}

	auto canvas = std::make_shared<CanvasContext>(bridge);
	ReplaySession session(device, canvas, WGPUTextureFormat_RGBA8Unorm);
	session.RegisterLayout(1, layout);
	session.SetComputePipelineSlot(2, compute_pipeline);
	session.SetRenderPipelineSlot(3, render_pipeline, false);

	if (!session.StartTimer(&error)) {
		*failure = "start timer: " + error;
		return false;
	}
	if (!session.BeginTimerFrame(&error)) {
		*failure = "begin timer frame: " + error;
		return false;
	}

	std::vector<uint8_t> memory(4096, 0);
	const uint32_t initial_value = 41;
	SetWord(memory, 0, initial_value);
	const std::array<uint8_t, 16> texture_pixels = {
		1, 2, 3, 4,
		5, 6, 7, 8,
		9, 10, 11, 12,
		13, 14, 15, 16,
	};
	SetBytes(memory, 32, texture_pixels.data(), texture_pixels.size());
	std::array<int32_t, 8> slots{};

	DrawList list;
	list.Add(kOpCreateBuffer, {1, 4, kBufferStorage | kBufferCopySrc | kBufferCopyDst});
	list.Add(kOpWriteBuffer, {1, 0, 0, 4});
	list.Add(kOpCreateBuffer, {2, 4, kBufferCopyDst | kBufferMapRead});
	list.Add(kOpCreateBuffer, {4, 512, kBufferCopyDst | kBufferMapRead});
	list.Add(kOpCreateBuffer, {6, 2048, kBufferCopyDst | kBufferMapRead});
	list.Add(
		kOpCreateTexture,
		{11, 2, 2, 1, kFormatRgba8Unorm, kTextureCopyDst | kTextureCopySrc, 1, 1, 0});
	list.Add(kOpWriteTexture, {11, 0, 0, 0, 0, 2, 2, 1, 32, 16});
	list.Add(
		kOpCreateTexture,
		{10, 8, 8, 1, kFormatRgba8Unorm,
		 kTextureRenderAttachment | kTextureCopySrc, 1, 1, 0});
	list.Add(kOpCreateBindGroup, {5, 1, 1, 0, 0, 1, 0, 0});
	list.Add(kOpResizeCanvas, {32, 24});
	list.Add(kOpBeginComputePass, {5, 2});
	list.Add(kOpSetComputePipeline, {2});
	list.Add(kOpSetBindGroup, {0, 5, 0});
	list.Add(kOpDispatch, {1, 1, 1});
	list.Add(kOpEndComputePass, {});
	list.Add(kOpCopyBufferToBuffer, {1, 0, 2, 0, 4});
	list.Add(kOpReadBuffer, {2, 0, 4, 16, 1});
	list.Add(
		kOpBeginRenderPass,
		{10, kNoTarget, kNoTarget, FloatBits(0.0f), FloatBits(1.0f), FloatBits(0.0f),
		 FloatBits(1.0f), FloatBits(1.0f), 5, 7, 3});
	list.Add(kOpSetPipeline, {3});
	list.Add(kOpDraw, {3, 1, 0, 0});
	list.Add(kOpEndRenderPass, {});
	list.Add(kOpCopyTextureToBuffer, {10, 0, 0, 0, 0, 6, 0, 256, 8, 8, 8});
	list.Add(kOpReadBuffer, {6, 0, 4, 1024, 3});
	list.Add(kOpCopyTextureToBuffer, {11, 0, 0, 0, 0, 4, 0, 256, 2, 2, 2});
	list.Add(kOpReadBuffer, {4, 0, 512, 256, 2});
	list.Add(kOpSubmit, {});

	N3dReplayState* state = null3d_replay_state_create();
	if (state == nullptr) {
		*failure = "replay state creation failed";
		return false;
	}
	N3dReplayStats stats{};
	const uint32_t result = null3d_replay_execute(
		state, &session, list.words.data(), static_cast<uint32_t>(list.words.size()), 0,
		static_cast<uint32_t>(list.words.size()), memory.data(), memory.size(), slots.data(), 1, 0,
		&stats);
	if (result != 0) {
		const char* replay_error = null3d_replay_last_error(state);
		const char* session_error = n3d_replay_session_error(&session);
		*failure = "replay failed with " + std::to_string(result) + " at word " +
			std::to_string(null3d_replay_last_error_word(state)) + " op " +
			std::to_string(null3d_replay_last_error_op(state)) + ": " +
			(replay_error != nullptr ? replay_error : "") + " / " +
			(session_error != nullptr ? session_error : "");
		null3d_replay_state_destroy(state);
		return false;
	}
	if (stats.draw_calls != 1 || stats.dispatches != 1 || stats.submits != 1) {
		*failure = "unexpected counters: draws " + std::to_string(stats.draw_calls) +
			", dispatches " + std::to_string(stats.dispatches) + ", submits " +
			std::to_string(stats.submits);
		null3d_replay_state_destroy(state);
		return false;
	}
	if (!canvas || canvas->width() != 32 || canvas->height() != 24) {
		*failure = "canvas resize did not reach the canvas context";
		null3d_replay_state_destroy(state);
		return false;
	}

	const bool completed = PumpUntil(
		*bridge,
		[&] {
			return slots[1] == 1 && slots[2] == 1 && slots[3] == 1 && session.TimerReady();
		},
		10000);
	if (!completed) {
		*failure = "readbacks or timer did not complete: slots " + std::to_string(slots[1]) +
			"," + std::to_string(slots[2]) + "," + std::to_string(slots[3]) +
			" timer " + (session.TimerReady() ? "ready" : "pending");
		null3d_replay_state_destroy(state);
		return false;
	}
	if (!device_error.empty()) {
		*failure = "device validation error: " + device_error;
		null3d_replay_state_destroy(state);
		return false;
	}

	uint32_t compute_value = 0;
	std::memcpy(&compute_value, memory.data() + 16, sizeof(compute_value));
	if (compute_value != initial_value + 1) {
		*failure = "compute readback gave " + std::to_string(compute_value) + ", expected " +
			std::to_string(initial_value + 1);
		null3d_replay_state_destroy(state);
		return false;
	}
	for (size_t row = 0; row < 2; row++) {
		if (std::memcmp(
				memory.data() + 256 + row * 256, texture_pixels.data() + row * 8, 8) != 0) {
			*failure = "texture upload readback differs in row " + std::to_string(row);
			null3d_replay_state_destroy(state);
			return false;
		}
	}
	if (memory[1024] != 255 || memory[1025] != 0 || memory[1026] != 0 || memory[1027] != 255) {
		*failure = "render pass readback is not red: " + std::to_string(memory[1024]) + "," +
			std::to_string(memory[1025]) + "," + std::to_string(memory[1026]) + "," +
			std::to_string(memory[1027]);
		null3d_replay_state_destroy(state);
		return false;
	}

	if (session.TimerPassCount() != 2 || session.TimerRenderMask() != 2) {
		*failure = "timer pass count or render mask differs: count " +
			std::to_string(session.TimerPassCount()) + " mask " +
			std::to_string(session.TimerRenderMask());
		null3d_replay_state_destroy(state);
		return false;
	}
	const auto& labels = session.TimerPassLabels();
	const auto& scopes = session.TimerPassScopes();
	if (labels.size() < 2 || labels[0] != 5 || labels[1] != 7 || scopes[0] != 2 ||
		scopes[1] != 3) {
		*failure = "timer pass labels or scopes differ";
		null3d_replay_state_destroy(state);
		return false;
	}
	const auto& times = session.TimerTimes();
	constexpr uint32_t kFirstPass = 2;
	const double compute_begin = times[kFirstPass];
	const double compute_end = times[kFirstPass + 1];
	const double render_begin = times[kFirstPass + 2];
	const double render_end = times[kFirstPass + 3];
	if (!std::isfinite(compute_begin) || !std::isfinite(compute_end) ||
		!std::isfinite(render_begin) || !std::isfinite(render_end) ||
		compute_end < compute_begin || render_end < render_begin) {
		*failure = "timer timestamps are missing or out of order";
		null3d_replay_state_destroy(state);
		return false;
	}

	DrawList missing_buffer;
	missing_buffer.Add(kOpCopyBufferToBuffer, {901, 0, 902, 0, 4});
	const uint32_t missing_status = null3d_replay_execute(
		state, &session, missing_buffer.words.data(),
		static_cast<uint32_t>(missing_buffer.words.size()), 0,
		static_cast<uint32_t>(missing_buffer.words.size()), memory.data(), memory.size(),
		slots.data(), 1, 0, &stats);
	if (missing_status == 0 || null3d_replay_last_error_word(state) != 0 ||
		null3d_replay_last_error_op(state) != kOpCopyBufferToBuffer) {
		*failure = "a bridge failure did not report the command's location";
		null3d_replay_state_destroy(state);
		return false;
	}
	const char* bridge_detail = null3d_replay_last_error(state);
	if (bridge_detail == nullptr ||
		std::string(bridge_detail).find("draw list names buffer 901") == std::string::npos) {
		*failure = "a bridge failure did not carry the session detail";
		null3d_replay_state_destroy(state);
		return false;
	}

	null3d_replay_state_destroy(state);
	bridge->Stop();
	return true;
}

} // namespace

int main() {
	std::string failure;
	if (!Run(&failure)) {
		std::fprintf(stderr, "%s\n", failure.c_str());
		return 1;
	}
	std::printf("replay host test passed\n");
	return 0;
}
