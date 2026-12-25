// Checks the store of compiled shaders with the real graphics library: what one process compiled, the
// next one reads, and a piece with a changed byte is compiled again. Each start is a process of its own,
// because a process opens its store once.

#include "headless_platform.h"
#include "webgpu/webgpu_bridge.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include <unistd.h>

namespace {

using namespace null3d::host;
using namespace null3d::host::webgpu;
namespace fs = std::filesystem;

[[noreturn]] void Fail(const std::string& what) {
	std::fprintf(stderr, "shader store with Dawn: %s\n", what.c_str());
	std::exit(1);
}

void PumpUntil(Bridge& bridge, const std::function<bool()>& done, const char* what) {
	const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(20);
	while (!done()) {
		if (std::chrono::steady_clock::now() > end) Fail(std::string("no answer for ") + what);
		bridge.ProcessEvents();
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
	}
}

std::shared_ptr<Device> MakeDevice(const std::shared_ptr<Bridge>& bridge) {
	std::shared_ptr<Adapter> adapter;
	std::shared_ptr<Device> device;
	bool answered = false;
	bridge->RequestAdapter({}, [&](std::shared_ptr<Adapter> made, std::string) {
		adapter = std::move(made);
		answered = true;
	});
	PumpUntil(*bridge, [&] { return answered; }, "the adapter");
	if (!adapter) Fail("no adapter");
	answered = false;
	adapter->RequestDevice({}, [&](std::shared_ptr<Device> made, std::string) {
		device = std::move(made);
		answered = true;
	});
	PumpUntil(*bridge, [&] { return answered; }, "the device");
	if (!device) Fail("no device");
	return device;
}

// Builds one pipeline at once and one in the background, and returns their numbers.
std::vector<uint64_t> BuildPipelines(const std::shared_ptr<Bridge>& bridge, const std::shared_ptr<Device>& device) {
	std::vector<uint64_t> numbers;
	for (const char* factor : {"3u", "5u"}) {
		std::string error;
		ComputePipelineDesc description;
		description.module = device->CreateShaderModule(
			"kept", std::string("@group(0) @binding(0) var<storage, read_write> data: array<u32>;\n"
				"@compute @workgroup_size(1) fn main() { data[0] = data[1] * ") + factor + "; }", &error);
		description.entry_point = "main";
		if (!description.module) Fail("no shader module: " + error);
		numbers.push_back(PipelineNumber(description));
		if (std::string(factor) == "3u") {
			if (!device->CreateComputePipeline(description, &error)) Fail("no pipeline: " + error);
			continue;
		}
		bool answered = false, made = false;
		device->CreateComputePipelineAsync(
			description, [&](std::shared_ptr<ComputePipeline> pipeline, WGPUCreatePipelineAsyncStatus, std::string) {
				answered = true;
				made = pipeline != nullptr;
			});
		PumpUntil(*bridge, [&] { return answered; }, "the pipeline");
		if (!made) Fail("no pipeline from the background");
	}
	return numbers;
}

// Each part of a pipeline changes its number, but the label does not.
void CheckNumbers(const std::shared_ptr<Device>& device) {
	std::string error;
	const auto module = [&](const std::string& label, const std::string& colour) {
		return device->CreateShaderModule(label, "override strength: f32 = 1;\n"
			"@vertex fn vs(@location(0) at: vec4f) -> @builtin(position) vec4f { return at; }\n"
			"@fragment fn fs() -> @location(0) vec4f { return vec4f(" + colour + ", strength); }", &error);
	};
	RenderPipelineDesc plain;
	plain.label = "custom material 136";
	plain.vertex_module = plain.fragment_module = module("shader", "1, 0, 0");
	plain.vertex_entry = "vs";
	plain.fragment_entry = "fs";
	plain.vertex_buffers = {{WGPUVertexStepMode_Vertex, 16, {{WGPUVertexFormat_Float32x4, 0, 0}}}};
	plain.targets = {{WGPUTextureFormat_RGBA8Unorm, false, {}, WGPUColorWriteMask_All}};
	plain.has_depth_stencil = true;
	plain.depth_stencil.format = WGPUTextureFormat_Depth24Plus;
	const uint64_t number = PipelineNumber(plain);
	RenderPipelineDesc renamed = plain;
	renamed.label = "custom material 7";
	renamed.vertex_module = renamed.fragment_module = module("another label", "1, 0, 0");
	if (PipelineNumber(renamed) != number) Fail("a label changed the number of a pipeline");
	using Change = std::function<void(RenderPipelineDesc&)>;
	const std::vector<std::pair<const char*, Change>> changes = {
		{"vertex shader", [&](auto& p) { p.vertex_module = module("shader", "0, 1, 0"); }},
		{"fragment shader", [&](auto& p) { p.fragment_module = module("shader", "0, 1, 0"); }},
		{"entry", [](auto& p) { p.fragment_entry = "other"; }},
		{"constant", [](auto& p) { p.fragment_constants = {{"strength", 0.5}}; }},
		{"constant of the other stage", [](auto& p) { p.vertex_constants = {{"strength", 0.5}}; }},
		{"stride", [](auto& p) { p.vertex_buffers[0].array_stride = 32; }},
		{"step", [](auto& p) { p.vertex_buffers[0].step_mode = WGPUVertexStepMode_Instance; }},
		{"attribute", [](auto& p) { p.vertex_buffers[0].attributes[0].offset = 4; }},
		{"target", [](auto& p) { p.targets[0].format = WGPUTextureFormat_RGBA16Float; }},
		{"write mask", [](auto& p) { p.targets[0].write_mask = WGPUColorWriteMask_Red; }},
		{"blend", [](auto& p) { p.targets[0].has_blend = true; }},
		{"blend factor", [](auto& p) { p.targets[0].blend.alpha.dst_factor = WGPUBlendFactor_One; }},
		{"topology", [](auto& p) { p.topology = WGPUPrimitiveTopology_LineList; }},
		{"strip format", [](auto& p) { p.strip_index_format = WGPUIndexFormat_Uint16; }},
		{"front face", [](auto& p) { p.front_face = WGPUFrontFace_CW; }},
		{"cull mode", [](auto& p) { p.cull_mode = WGPUCullMode_Back; }},
		{"depth clip", [](auto& p) { p.unclipped_depth = true; }},
		{"no depth", [](auto& p) { p.has_depth_stencil = false; }},
		{"depth format", [](auto& p) { p.depth_stencil.format = WGPUTextureFormat_Depth32Float; }},
		{"depth write", [](auto& p) { p.depth_stencil.depth_write_enabled = WGPUOptionalBool_True; }},
		{"depth compare", [](auto& p) { p.depth_stencil.depth_compare = WGPUCompareFunction_Less; }},
		{"depth bias", [](auto& p) { p.depth_stencil.depth_bias = 1; }},
		{"slope bias", [](auto& p) { p.depth_stencil.depth_bias_slope_scale = 1; }},
		{"bias clamp", [](auto& p) { p.depth_stencil.depth_bias_clamp = 1; }},
		{"stencil front", [](auto& p) { p.depth_stencil.stencil_front.passOp = WGPUStencilOperation_Zero; }},
		{"stencil back", [](auto& p) { p.depth_stencil.stencil_back.passOp = WGPUStencilOperation_Zero; }},
		{"stencil read mask", [](auto& p) { p.depth_stencil.stencil_read_mask = 1; }},
		{"stencil write mask", [](auto& p) { p.depth_stencil.stencil_write_mask = 1; }},
		{"samples", [](auto& p) { p.sample_count = 4; }},
		{"sample mask", [](auto& p) { p.sample_mask = 1; }},
		{"alpha to coverage", [](auto& p) { p.alpha_to_coverage = true; }},
	};
	std::set<uint64_t> numbers = {number};
	for (const auto& [what, change] : changes) {
		RenderPipelineDesc changed = plain;
		change(changed);
		if (!numbers.insert(PipelineNumber(changed)).second) Fail(std::string("the number does not hold the ") + what);
	}
}

int Start(const std::string& stage, const std::string& folder) {
	HeadlessPlatformOptions options;
	std::string log;
	options.shader_storage.folder = folder;
	options.shader_storage.library = options.shader_storage.system = "test";
	options.shader_storage.log = [&log](const std::string& line) { log += line + "\n"; };
	HeadlessPlatform platform(options);
	auto bridge = std::make_shared<Bridge>(platform);
	std::string error;
	if (!bridge->Initialize(&error)) Fail(error);
	std::shared_ptr<Device> device = MakeDevice(bridge);
	ShaderStore& store = *bridge->shader_store();
	const std::vector<uint64_t> numbers = BuildPipelines(bridge, device);
	const ShaderStore::Work work = store.Done();
	const std::string done = stage + ": " + std::to_string(work.read) + " read, " + std::to_string(work.made) + " new";
	if (stage == "fill" && (work.read != 0 || work.made == 0)) Fail(done);
	if (stage == "fill") CheckNumbers(device);
	if (stage == "read" && (work.read == 0 || work.made != 0)) Fail(done);
	if (stage == "damaged" && (work.read == 0 || work.made < work.read)) Fail(done);
	for (size_t which = 0; which < numbers.size(); ++which) {
		if (stage != "refused-" + std::to_string(which)) continue;
		// The driver refuses the pipeline, and builds it on the next device, at once or in the background. The
		// build counts when the GPU has finished a later picture. One that is lost before says nothing.
		bool lost = false;
		device->SetLostHandler([&](WGPUDeviceLostReason, const std::string&, bool) { lost = true; });
		device->PipelineRefused(numbers[which]);
		PumpUntil(*bridge, [&] { return lost; }, "the end of the device");
		const std::string answer = "the driver built the refused pipeline without old pieces";
		for (const bool lives : {false, true}) {
			device = MakeDevice(bridge);
			lost = false;
			device->SetLostHandler([&](WGPUDeviceLostReason, const std::string&, bool) { lost = true; });
			BuildPipelines(bridge, device);
			std::this_thread::sleep_for(std::chrono::milliseconds(5));
			if (!lives) {
				const std::string reason = "a test takes the GPU away";
				wgpuDeviceForceLoss(device->handle(), WGPUDeviceLostReason_Unknown, {reason.data(), reason.size()});
				PumpUntil(*bridge, [&] { return lost; }, "the loss after the build");
				// On a lost GPU each build still ends without an error.
				BuildPipelines(bridge, device);
			}
			device->WatchPicture();
			if (!lives) for (int i = 0; i < 100; ++i) bridge->ProcessEvents();
			else PumpUntil(*bridge, [&] { return log.find(answer) != std::string::npos; }, "the answer of the build");
			if (!lives && log.find(answer) != std::string::npos) Fail("a build on a lost GPU proved something: " + log);
		}
		// The store is off after its answer, so it asks for no picture.
		std::puts(("shader store with Dawn, " + done).c_str());
		bridge->Stop();
		bridge->ScriptContextReleased();
		return 0;
	}
	if (stage == "lost") {
		if (work.read == 0) Fail(done);
		bool lost = false;
		bool read_old = false;
		device->SetLostHandler([&](WGPUDeviceLostReason, const std::string&, bool read) {
			lost = true;
			read_old = read;
		});
		const std::string reason = "a test takes the GPU away";
		wgpuDeviceForceLoss(device->handle(), WGPUDeviceLostReason_Unknown, {reason.data(), reason.size()});
		PumpUntil(*bridge, [&] { return lost; }, "the loss");
		if (!read_old) Fail("the loss did not carry that the device read old pieces");
		if (log.find("the GPU was lost after the device read old pieces") == std::string::npos) Fail("the store does not know of the loss: " + log);
		device = MakeDevice(bridge);
		BuildPipelines(bridge, device);
		if (store.Done().read != work.read) Fail("the next device read old pieces");
	}
	device->WatchPicture();
	PumpUntil(*bridge, [&] { return store.Done().picture; }, "the end of a picture");
	store.Paused();
	store.Stopped();
	store.Settle();
	std::puts(("shader store with Dawn, " + done).c_str());
	bridge->Stop();
	bridge->ScriptContextReleased();
	return 0;
}

} // namespace

int main(int count, char** words) {
	if (count == 3) return Start(words[1], words[2]);
	const fs::path folder = fs::temp_directory_path() / ("null3d-shader-store-dawn-" + std::to_string(::getpid()));
	const auto start = [&](const std::string& stage) {
		const std::string command = "\"" + std::string(words[0]) + "\" " + stage + " \"" + folder.string() + "\"";
		if (std::system(command.c_str()) != 0) {
			fs::remove_all(folder);
			Fail("the start \"" + stage + "\" failed");
		}
	};
	start("fill");
	start("read");
	{
		// Each piece gets a changed byte in its middle. The store does not look at a piece's content, so
		// Dawn's own check must refuse it. That check is a switch of the library's build.
		const fs::path path = folder / "shaders.bin";
		std::ifstream in(path, std::ios::binary);
		std::string bytes{std::istreambuf_iterator<char>(in), {}};
		in.close();
		uint64_t pieces = 0;
		bytes.copy(reinterpret_cast<char*>(&pieces), sizeof pieces, 8);
		for (uint64_t piece = 0; piece < pieces; ++piece) {
			// An entry of the table: two words of hash, two half words of sizes and a place.
			uint32_t size = 0;
			uint64_t place = 0;
			bytes.copy(reinterpret_cast<char*>(&size), sizeof size, 56 + piece * 32 + 20);
			bytes.copy(reinterpret_cast<char*>(&place), sizeof place, 56 + piece * 32 + 24);
			char& byte = bytes[place + 16 + size / 2];
			byte = static_cast<char>(byte ^ 0x10);
		}
		std::ofstream(path, std::ios::binary) << bytes;
	}
	start("damaged");
	start("read");
	start("lost");
	for (const char* stage : {"refused-0", "refused-1"}) {
		fs::remove_all(folder);
		start("fill");
		start(stage);
	}
	fs::remove_all(folder);
	return 0;
}
