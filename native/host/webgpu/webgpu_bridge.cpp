#include "webgpu_bridge.h"

#include "adapter_policy.h"

#include <chrono>
#include <cctype>
#include <cstring>
#include <deque>
#include <optional>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#if defined(__ANDROID__)
#include <malloc.h>
#include <sys/prctl.h>
#elif defined(__linux__)
#include <sys/prctl.h>
#elif defined(__APPLE__)
#include <pthread.h>
#endif

namespace null3d::host::webgpu {

namespace {

DeviceReference RetainDeviceReference(WGPUDevice device) {
	if (device == nullptr) return nullptr;
	wgpuDeviceAddRef(device);
	return DeviceReference(device, &wgpuDeviceRelease);
}

// A surface whose stop waited out its limit stays owned by the device until the reaper ends it.
// A new surface on that window waits here; a surface on another window does not.
HeldWindows& HeldSurfaceWindows() {
	static HeldWindows windows;
	return windows;
}

// The longest a new surface waits for the reaper to let go of an earlier stop's surface, and how
// often it looks for the host's end during that wait.
constexpr std::chrono::seconds kHeldSurfaceWait{10};
constexpr std::chrono::milliseconds kHeldSurfacePoll{10};

std::string HeldSurfaceMessage() {
	return "the window's previous surface is still held after " +
		std::to_string(kHeldSurfaceWait.count()) + " s";
}


struct ShaderToken {
	size_t begin = 0;
	size_t end = 0;
	std::string_view text;
};

bool IsShaderIdentifierStart(char c) {
	const unsigned char byte = static_cast<unsigned char>(c);
	return std::isalpha(byte) != 0 || c == '_';
}

bool IsShaderIdentifierPart(char c) {
	const unsigned char byte = static_cast<unsigned char>(c);
	return std::isalnum(byte) != 0 || c == '_';
}

bool IsShaderIdentifier(const ShaderToken& token) {
	return !token.text.empty() && IsShaderIdentifierStart(token.text.front());
}

/** Splits WGSL into tokens while skipping whitespace and nested block comments. */
std::vector<ShaderToken> TokenizeShader(const std::string& code) {
	std::vector<ShaderToken> tokens;
	size_t at = 0;
	while (at < code.size()) {
		const char c = code[at];
		if (std::isspace(static_cast<unsigned char>(c)) != 0) {
			++at;
			continue;
		}
		if (c == '/' && at + 1 < code.size() && code[at + 1] == '/') {
			at += 2;
			while (at < code.size() && code[at] != '\n') ++at;
			continue;
		}
		if (c == '/' && at + 1 < code.size() && code[at + 1] == '*') {
			at += 2;
			int depth = 1;
			while (at < code.size() && depth > 0) {
				if (code[at] == '/' && at + 1 < code.size() && code[at + 1] == '*') {
					++depth;
					at += 2;
				} else if (code[at] == '*' && at + 1 < code.size() && code[at + 1] == '/') {
					--depth;
					at += 2;
				} else {
					++at;
				}
			}
			continue;
		}
		if (IsShaderIdentifierStart(c)) {
			const size_t begin = at++;
			while (at < code.size() && IsShaderIdentifierPart(code[at])) ++at;
			tokens.push_back({begin, at, std::string_view(code).substr(begin, at - begin)});
			continue;
		}
		const size_t begin = at++;
		tokens.push_back({begin, at, std::string_view(code).substr(begin, 1)});
	}
	return tokens;
}

bool Matches(const ShaderToken& token, std::string_view word) {
	return token.text == word;
}

struct ShaderReplacement {
	size_t begin = 0;
	size_t end = 0;
	std::string text;
};

} // namespace

std::string RepairShaderForMoltenVk(const std::string& vendor, const std::string& code) {
	if (vendor != "apple") return code;
	const std::vector<ShaderToken> tokens = TokenizeShader(code);
	std::unordered_map<std::string, std::string> workgroup_atomics;
	for (size_t i = 0; i + 9 < tokens.size(); ++i) {
		if (!Matches(tokens[i], "var") || !Matches(tokens[i + 1], "<") ||
			!Matches(tokens[i + 2], "workgroup") || !Matches(tokens[i + 3], ">") ||
			!IsShaderIdentifier(tokens[i + 4]) || !Matches(tokens[i + 5], ":") ||
			!Matches(tokens[i + 6], "atomic") || !Matches(tokens[i + 7], "<") ||
			!Matches(tokens[i + 9], ">")) {
			continue;
		}
		if (Matches(tokens[i + 8], "u32")) {
			workgroup_atomics.emplace(std::string(tokens[i + 4].text), "0u");
		} else if (Matches(tokens[i + 8], "i32")) {
			workgroup_atomics.emplace(std::string(tokens[i + 4].text), "0i");
		}
	}
	if (workgroup_atomics.empty()) return code;

	std::vector<std::unordered_map<std::string, std::string>> scopes(1);
	auto find_alias = [&](const std::string& name) -> const std::string* {
		for (auto scope = scopes.rbegin(); scope != scopes.rend(); ++scope) {
			const auto found = scope->find(name);
			if (found != scope->end()) return &found->second;
		}
		return nullptr;
	};

	std::vector<ShaderReplacement> replacements;
	for (size_t i = 0; i < tokens.size(); ++i) {
		if (Matches(tokens[i], "{")) {
			scopes.emplace_back();
			continue;
		}
		if (Matches(tokens[i], "}")) {
			if (scopes.size() > 1) scopes.pop_back();
			continue;
		}
		if (Matches(tokens[i], "let") && i + 1 < tokens.size() &&
			IsShaderIdentifier(tokens[i + 1])) {
			size_t equal = i + 2;
			while (equal < tokens.size() && !Matches(tokens[equal], "=") &&
				   !Matches(tokens[equal], ";") && !Matches(tokens[equal], "{") &&
				   !Matches(tokens[equal], "}")) {
				++equal;
			}
			if (equal + 3 < tokens.size() && Matches(tokens[equal], "=") &&
				Matches(tokens[equal + 1], "&") && IsShaderIdentifier(tokens[equal + 2]) &&
				Matches(tokens[equal + 3], ";")) {
				const std::string target(tokens[equal + 2].text);
				if (workgroup_atomics.find(target) != workgroup_atomics.end()) {
					scopes.back()[std::string(tokens[i + 1].text)] = target;
				}
			}
		}
		if (!Matches(tokens[i], "atomicLoad") || i + 1 >= tokens.size() ||
			!Matches(tokens[i + 1], "(")) {
			continue;
		}
		size_t cursor = i + 2;
		size_t extra_parens = 0;
		while (cursor < tokens.size() && Matches(tokens[cursor], "(")) {
			++extra_parens;
			++cursor;
		}
		std::string target;
		if (cursor + 1 < tokens.size() && Matches(tokens[cursor], "&") &&
			IsShaderIdentifier(tokens[cursor + 1])) {
			target = std::string(tokens[cursor + 1].text);
			if (workgroup_atomics.find(target) == workgroup_atomics.end()) continue;
			cursor += 2;
		} else if (cursor < tokens.size() && IsShaderIdentifier(tokens[cursor])) {
			const std::string* alias = find_alias(std::string(tokens[cursor].text));
			if (alias == nullptr) continue;
			target = *alias;
			++cursor;
		} else {
			continue;
		}
		bool closed = true;
		for (size_t paren = 0; paren <= extra_parens; ++paren) {
			if (cursor >= tokens.size() || !Matches(tokens[cursor], ")")) {
				closed = false;
				break;
			}
			++cursor;
		}
		if (!closed) continue;
		const size_t end_token = cursor - 1;
		replacements.push_back(
			{tokens[i].begin, tokens[end_token].end,
			 "atomicAdd(&" + target + ", " + workgroup_atomics.at(target) + ")"});
		i = end_token;
	}
	if (replacements.empty()) return code;
	std::string repaired;
	repaired.reserve(code.size());
	size_t at = 0;
	for (const ShaderReplacement& replacement : replacements) {
		if (replacement.begin < at) continue;
		repaired.append(code, at, replacement.begin - at);
		repaired += replacement.text;
		at = replacement.end;
	}
	repaired.append(code, at, code.size() - at);
	return repaired;
}

struct PendingBufferMap {
	std::mutex mutex;
	std::function<void(WGPUMapAsyncStatus, std::string)> done;
	bool finished = false;

	void Finish(WGPUMapAsyncStatus status, std::string message) {
		std::function<void(WGPUMapAsyncStatus, std::string)> callback;
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (finished) return;
			finished = true;
			callback = std::move(done);
		}
		if (callback) callback(status, std::move(message));
	}
};

namespace {

std::string FromStringView(WGPUStringView view) {
	if (view.data == nullptr) return {};
	if (view.length == WGPU_STRLEN) return std::string(view.data);
	return std::string(view.data, view.length);
}

WGPUStringView ToStringView(const std::string& text) {
	return WGPUStringView{text.data(), text.size()};
}

template <typename Value>
bool FromName(
	const std::string& name, const std::vector<std::pair<const char*, Value>>& table, Value* out) {
	for (const auto& entry : table) {
		if (name == entry.first) {
			*out = entry.second;
			return true;
		}
	}
	return false;
}

const std::vector<std::pair<const char*, WGPUFeatureName>>& FeatureTable() {
	static const std::vector<std::pair<const char*, WGPUFeatureName>> table = {
		{"core-features-and-limits", WGPUFeatureName_CoreFeaturesAndLimits},
		{"depth-clip-control", WGPUFeatureName_DepthClipControl},
		{"depth32float-stencil8", WGPUFeatureName_Depth32FloatStencil8},
		{"texture-compression-bc", WGPUFeatureName_TextureCompressionBC},
		{"texture-compression-bc-sliced-3d", WGPUFeatureName_TextureCompressionBCSliced3D},
		{"texture-compression-etc2", WGPUFeatureName_TextureCompressionETC2},
		{"texture-compression-astc", WGPUFeatureName_TextureCompressionASTC},
		{"texture-compression-astc-sliced-3d", WGPUFeatureName_TextureCompressionASTCSliced3D},
		{"timestamp-query", WGPUFeatureName_TimestampQuery},
		{"indirect-first-instance", WGPUFeatureName_IndirectFirstInstance},
		{"shader-f16", WGPUFeatureName_ShaderF16},
		{"rg11b10ufloat-renderable", WGPUFeatureName_RG11B10UfloatRenderable},
		{"bgra8unorm-storage", WGPUFeatureName_BGRA8UnormStorage},
		{"float32-filterable", WGPUFeatureName_Float32Filterable},
		{"float32-blendable", WGPUFeatureName_Float32Blendable},
		{"clip-distances", WGPUFeatureName_ClipDistances},
		{"dual-source-blending", WGPUFeatureName_DualSourceBlending},
		{"subgroups", WGPUFeatureName_Subgroups},
		{"texture-formats-tier1", WGPUFeatureName_TextureFormatsTier1},
		{"texture-formats-tier2", WGPUFeatureName_TextureFormatsTier2},
		{"primitive-index", WGPUFeatureName_PrimitiveIndex},
		{"texture-component-swizzle", WGPUFeatureName_TextureComponentSwizzle},
		{"subgroup-size-control", WGPUFeatureName_SubgroupSizeControl},
		{"texture-compression-unaligned", WGPUFeatureName_TextureCompressionUnaligned},
		{"atomic-vec2u-min-max", WGPUFeatureName_AtomicVec2uMinMax},
	};
	return table;
}

const std::vector<std::pair<const char*, WGPUTextureFormat>>& TextureFormatTable() {
	static const std::vector<std::pair<const char*, WGPUTextureFormat>> table = {
		{"r8unorm", WGPUTextureFormat_R8Unorm},
		{"r8snorm", WGPUTextureFormat_R8Snorm},
		{"r8uint", WGPUTextureFormat_R8Uint},
		{"r8sint", WGPUTextureFormat_R8Sint},
		{"r16unorm", WGPUTextureFormat_R16Unorm},
		{"r16snorm", WGPUTextureFormat_R16Snorm},
		{"r16uint", WGPUTextureFormat_R16Uint},
		{"r16sint", WGPUTextureFormat_R16Sint},
		{"r16float", WGPUTextureFormat_R16Float},
		{"rg8unorm", WGPUTextureFormat_RG8Unorm},
		{"rg8snorm", WGPUTextureFormat_RG8Snorm},
		{"rg8uint", WGPUTextureFormat_RG8Uint},
		{"rg8sint", WGPUTextureFormat_RG8Sint},
		{"r32float", WGPUTextureFormat_R32Float},
		{"r32uint", WGPUTextureFormat_R32Uint},
		{"r32sint", WGPUTextureFormat_R32Sint},
		{"rg16unorm", WGPUTextureFormat_RG16Unorm},
		{"rg16snorm", WGPUTextureFormat_RG16Snorm},
		{"rg16uint", WGPUTextureFormat_RG16Uint},
		{"rg16sint", WGPUTextureFormat_RG16Sint},
		{"rg16float", WGPUTextureFormat_RG16Float},
		{"rgba8unorm", WGPUTextureFormat_RGBA8Unorm},
		{"rgba8unorm-srgb", WGPUTextureFormat_RGBA8UnormSrgb},
		{"rgba8snorm", WGPUTextureFormat_RGBA8Snorm},
		{"rgba8uint", WGPUTextureFormat_RGBA8Uint},
		{"rgba8sint", WGPUTextureFormat_RGBA8Sint},
		{"bgra8unorm", WGPUTextureFormat_BGRA8Unorm},
		{"bgra8unorm-srgb", WGPUTextureFormat_BGRA8UnormSrgb},
		{"rgb10a2uint", WGPUTextureFormat_RGB10A2Uint},
		{"rgb10a2unorm", WGPUTextureFormat_RGB10A2Unorm},
		{"rg11b10ufloat", WGPUTextureFormat_RG11B10Ufloat},
		{"rgb9e5ufloat", WGPUTextureFormat_RGB9E5Ufloat},
		{"rg32float", WGPUTextureFormat_RG32Float},
		{"rg32uint", WGPUTextureFormat_RG32Uint},
		{"rg32sint", WGPUTextureFormat_RG32Sint},
		{"rgba16unorm", WGPUTextureFormat_RGBA16Unorm},
		{"rgba16snorm", WGPUTextureFormat_RGBA16Snorm},
		{"rgba16uint", WGPUTextureFormat_RGBA16Uint},
		{"rgba16sint", WGPUTextureFormat_RGBA16Sint},
		{"rgba16float", WGPUTextureFormat_RGBA16Float},
		{"rgba32float", WGPUTextureFormat_RGBA32Float},
		{"rgba32uint", WGPUTextureFormat_RGBA32Uint},
		{"rgba32sint", WGPUTextureFormat_RGBA32Sint},
		{"stencil8", WGPUTextureFormat_Stencil8},
		{"depth16unorm", WGPUTextureFormat_Depth16Unorm},
		{"depth24plus", WGPUTextureFormat_Depth24Plus},
		{"depth24plus-stencil8", WGPUTextureFormat_Depth24PlusStencil8},
		{"depth32float", WGPUTextureFormat_Depth32Float},
		{"depth32float-stencil8", WGPUTextureFormat_Depth32FloatStencil8},
		{"bc1-rgba-unorm", WGPUTextureFormat_BC1RGBAUnorm},
		{"bc1-rgba-unorm-srgb", WGPUTextureFormat_BC1RGBAUnormSrgb},
		{"bc2-rgba-unorm", WGPUTextureFormat_BC2RGBAUnorm},
		{"bc2-rgba-unorm-srgb", WGPUTextureFormat_BC2RGBAUnormSrgb},
		{"bc3-rgba-unorm", WGPUTextureFormat_BC3RGBAUnorm},
		{"bc3-rgba-unorm-srgb", WGPUTextureFormat_BC3RGBAUnormSrgb},
		{"bc4-r-unorm", WGPUTextureFormat_BC4RUnorm},
		{"bc4-r-snorm", WGPUTextureFormat_BC4RSnorm},
		{"bc5-rg-unorm", WGPUTextureFormat_BC5RGUnorm},
		{"bc5-rg-snorm", WGPUTextureFormat_BC5RGSnorm},
		{"bc6h-rgb-ufloat", WGPUTextureFormat_BC6HRGBUfloat},
		{"bc6h-rgb-float", WGPUTextureFormat_BC6HRGBFloat},
		{"bc7-rgba-unorm", WGPUTextureFormat_BC7RGBAUnorm},
		{"bc7-rgba-unorm-srgb", WGPUTextureFormat_BC7RGBAUnormSrgb},
		{"etc2-rgb8unorm", WGPUTextureFormat_ETC2RGB8Unorm},
		{"etc2-rgb8unorm-srgb", WGPUTextureFormat_ETC2RGB8UnormSrgb},
		{"etc2-rgb8a1unorm", WGPUTextureFormat_ETC2RGB8A1Unorm},
		{"etc2-rgb8a1unorm-srgb", WGPUTextureFormat_ETC2RGB8A1UnormSrgb},
		{"etc2-rgba8unorm", WGPUTextureFormat_ETC2RGBA8Unorm},
		{"etc2-rgba8unorm-srgb", WGPUTextureFormat_ETC2RGBA8UnormSrgb},
		{"eac-r11unorm", WGPUTextureFormat_EACR11Unorm},
		{"eac-r11snorm", WGPUTextureFormat_EACR11Snorm},
		{"eac-rg11unorm", WGPUTextureFormat_EACRG11Unorm},
		{"eac-rg11snorm", WGPUTextureFormat_EACRG11Snorm},
		{"astc-4x4-unorm", WGPUTextureFormat_ASTC4x4Unorm},
		{"astc-4x4-unorm-srgb", WGPUTextureFormat_ASTC4x4UnormSrgb},
	};
	return table;
}

template <typename Enum>
const char* TableName(const std::vector<std::pair<const char*, Enum>>& table, Enum value) {
	for (const auto& entry : table) {
		if (entry.second == value) return entry.first;
	}
	return nullptr;
}

std::vector<WGPUFeatureName> AdapterFeatures(WGPUAdapter adapter) {
	WGPUSupportedFeatures supported = {};
	wgpuAdapterGetFeatures(adapter, &supported);
	std::vector<WGPUFeatureName> features;
	features.reserve(supported.featureCount);
	for (size_t i = 0; i < supported.featureCount; ++i) {
		const WGPUFeatureName name = supported.features[i];
		if (FeatureNameString(name) != nullptr) features.push_back(name);
	}
	wgpuSupportedFeaturesFreeMembers(supported);
	return features;
}

struct PipelineStorage {
	std::string label;
	std::string vertex_entry_text;
	std::string fragment_entry_text;
	std::shared_ptr<PipelineLayout> layout;
	std::shared_ptr<ShaderModule> vertex_module;
	std::shared_ptr<ShaderModule> fragment_module;
	WGPUStringView label_view{};
	WGPUStringView vertex_entry{};
	WGPUStringView fragment_entry{};
	std::vector<std::string> vertex_key_text;
	std::vector<std::string> fragment_key_text;
	std::vector<WGPUConstantEntry> vertex_constants;
	std::vector<WGPUConstantEntry> fragment_constants;
	std::vector<std::vector<WGPUVertexAttribute>> vertex_attributes;
	std::vector<WGPUVertexBufferLayout> vertex_buffers;
	std::vector<WGPUBlendState> blends;
	std::vector<WGPUColorTargetState> targets;
	WGPUVertexState vertex{};
	WGPUFragmentState fragment{};
	WGPUPrimitiveState primitive{};
	WGPUDepthStencilState depth = WGPU_DEPTH_STENCIL_STATE_INIT;
	WGPUMultisampleState multisample{};
	WGPURenderPipelineDescriptor descriptor{};
};

void FillConstants(
	const std::vector<ConstantEntryDesc>& input, std::vector<std::string>* keys,
	std::vector<WGPUConstantEntry>* constants) {
	keys->resize(input.size());
	constants->resize(input.size());
	for (size_t i = 0; i < input.size(); ++i) {
		(*keys)[i] = input[i].key;
		WGPUConstantEntry entry = WGPU_CONSTANT_ENTRY_INIT;
		entry.key = ToStringView((*keys)[i]);
		entry.value = input[i].value;
		(*constants)[i] = entry;
	}
}

void FillPipelineStorage(const RenderPipelineDesc& desc, PipelineStorage* storage) {
	storage->label = desc.label;
	storage->vertex_entry_text = desc.vertex_entry;
	storage->fragment_entry_text = desc.fragment_entry;
	storage->label_view = ToStringView(storage->label);
	storage->vertex_entry = ToStringView(storage->vertex_entry_text);
	storage->fragment_entry = ToStringView(storage->fragment_entry_text);
	storage->layout = desc.layout;
	storage->vertex_module = desc.vertex_module;
	storage->fragment_module = desc.fragment_module;
	FillConstants(desc.vertex_constants, &storage->vertex_key_text, &storage->vertex_constants);
	FillConstants(
		desc.fragment_constants, &storage->fragment_key_text, &storage->fragment_constants);
	storage->vertex_attributes.resize(desc.vertex_buffers.size());
	storage->vertex_buffers.resize(desc.vertex_buffers.size());
	for (size_t i = 0; i < desc.vertex_buffers.size(); ++i) {
		const VertexBufferLayoutDesc& source = desc.vertex_buffers[i];
		std::vector<WGPUVertexAttribute>& attributes = storage->vertex_attributes[i];
		attributes.resize(source.attributes.size());
		for (size_t j = 0; j < source.attributes.size(); ++j) {
			WGPUVertexAttribute attribute = WGPU_VERTEX_ATTRIBUTE_INIT;
			attribute.format = source.attributes[j].format;
			attribute.offset = source.attributes[j].offset;
			attribute.shaderLocation = source.attributes[j].shader_location;
			attributes[j] = attribute;
		}
		WGPUVertexBufferLayout buffer = WGPU_VERTEX_BUFFER_LAYOUT_INIT;
		buffer.stepMode = source.step_mode;
		buffer.arrayStride = source.array_stride;
		buffer.attributeCount = attributes.size();
		buffer.attributes = attributes.empty() ? nullptr : attributes.data();
		storage->vertex_buffers[i] = buffer;
	}
	storage->blends.resize(desc.targets.size());
	storage->targets.resize(desc.targets.size());
	for (size_t i = 0; i < desc.targets.size(); ++i) {
		const ColorTarget& target = desc.targets[i];
		if (target.has_blend) {
			WGPUBlendState blend = WGPU_BLEND_STATE_INIT;
			blend.color.operation = target.blend.color.operation;
			blend.color.srcFactor = target.blend.color.src_factor;
			blend.color.dstFactor = target.blend.color.dst_factor;
			blend.alpha.operation = target.blend.alpha.operation;
			blend.alpha.srcFactor = target.blend.alpha.src_factor;
			blend.alpha.dstFactor = target.blend.alpha.dst_factor;
			storage->blends[i] = blend;
		}
		WGPUColorTargetState state = WGPU_COLOR_TARGET_STATE_INIT;
		state.format = target.format;
		state.blend = target.has_blend ? &storage->blends[i] : nullptr;
		state.writeMask = target.write_mask;
		storage->targets[i] = state;
	}
	storage->vertex = WGPU_VERTEX_STATE_INIT;
	storage->vertex.module = desc.vertex_module ? desc.vertex_module->handle() : nullptr;
	storage->vertex.entryPoint = storage->vertex_entry;
	storage->vertex.constantCount = storage->vertex_constants.size();
	storage->vertex.constants =
		storage->vertex_constants.empty() ? nullptr : storage->vertex_constants.data();
	storage->vertex.bufferCount = storage->vertex_buffers.size();
	storage->vertex.buffers =
		storage->vertex_buffers.empty() ? nullptr : storage->vertex_buffers.data();
	storage->fragment = WGPU_FRAGMENT_STATE_INIT;
	if (desc.fragment_module) {
		storage->fragment.module = desc.fragment_module->handle();
		storage->fragment.entryPoint = storage->fragment_entry;
		storage->fragment.constantCount = storage->fragment_constants.size();
		storage->fragment.constants =
			storage->fragment_constants.empty() ? nullptr : storage->fragment_constants.data();
		storage->fragment.targetCount = storage->targets.size();
		storage->fragment.targets =
			storage->targets.empty() ? nullptr : storage->targets.data();
	}
	storage->primitive = WGPU_PRIMITIVE_STATE_INIT;
	storage->primitive.topology = desc.topology;
	storage->primitive.stripIndexFormat = desc.strip_index_format;
	storage->primitive.frontFace = desc.front_face;
	storage->primitive.cullMode = desc.cull_mode;
	storage->primitive.unclippedDepth = desc.unclipped_depth ? WGPU_TRUE : WGPU_FALSE;
	if (desc.has_depth_stencil) {
		const DepthStencilDesc& source = desc.depth_stencil;
		storage->depth = WGPU_DEPTH_STENCIL_STATE_INIT;
		storage->depth.format = source.format;
		storage->depth.depthWriteEnabled = source.depth_write_enabled;
		storage->depth.depthCompare = source.depth_compare;
		storage->depth.stencilFront = source.stencil_front;
		storage->depth.stencilBack = source.stencil_back;
		storage->depth.stencilReadMask = source.stencil_read_mask;
		storage->depth.stencilWriteMask = source.stencil_write_mask;
		storage->depth.depthBias = source.depth_bias;
		storage->depth.depthBiasSlopeScale = source.depth_bias_slope_scale;
		storage->depth.depthBiasClamp = source.depth_bias_clamp;
	}
	storage->multisample = WGPU_MULTISAMPLE_STATE_INIT;
	storage->multisample.count = desc.sample_count;
	storage->multisample.mask = desc.sample_mask;
	storage->multisample.alphaToCoverageEnabled = desc.alpha_to_coverage ? WGPU_TRUE : WGPU_FALSE;
	storage->descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
	storage->descriptor.label = storage->label_view;
	storage->descriptor.layout =
		!desc.auto_layout && desc.layout ? desc.layout->handle() : nullptr;
	storage->descriptor.vertex = storage->vertex;
	storage->descriptor.primitive = storage->primitive;
	storage->descriptor.depthStencil =
		desc.has_depth_stencil ? &storage->depth : nullptr;
	storage->descriptor.multisample = storage->multisample;
	storage->descriptor.fragment = desc.fragment_module ? &storage->fragment : nullptr;
}

struct ComputePipelineStorage {
	std::string label;
	std::string entry_text;
	std::shared_ptr<PipelineLayout> layout;
	std::shared_ptr<ShaderModule> module;
	WGPUStringView label_view{};
	WGPUStringView entry{};
	std::vector<std::string> key_text;
	std::vector<WGPUConstantEntry> constants;
	WGPUComputeState compute{};
	WGPUComputePipelineDescriptor descriptor{};
};

void FillComputePipelineStorage(
	const ComputePipelineDesc& desc, ComputePipelineStorage* storage) {
	storage->label = desc.label;
	storage->entry_text = desc.entry_point;
	storage->layout = desc.layout;
	storage->module = desc.module;
	storage->label_view = ToStringView(storage->label);
	storage->entry = ToStringView(storage->entry_text);
	FillConstants(desc.constants, &storage->key_text, &storage->constants);
	storage->compute = WGPU_COMPUTE_STATE_INIT;
	storage->compute.module = desc.module ? desc.module->handle() : nullptr;
	storage->compute.entryPoint = storage->entry;
	storage->compute.constantCount = storage->constants.size();
	storage->compute.constants =
		storage->constants.empty() ? nullptr : storage->constants.data();
	storage->descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
	storage->descriptor.label = storage->label_view;
	storage->descriptor.layout =
		!desc.auto_layout && desc.layout ? desc.layout->handle() : nullptr;
	storage->descriptor.compute = storage->compute;
}

struct DeviceCallbacks {
	std::mutex mutex;
	std::weak_ptr<Device> device;
	ShaderStore::Reader* reader = nullptr;
};

size_t LoadShaderPiece(
	size_t key_size, const uint8_t* key, size_t value_size, uint8_t* value, void* userdata1, void*) {
	auto* reader = static_cast<ShaderStore::Reader*>(userdata1);
	return reader->store->Load(reader, key, key_size, value, value_size);
}

void StoreShaderPiece(
	size_t key_size, const uint8_t* key, size_t value_size, const uint8_t* value, void* userdata1,
	void*) {
	static_cast<ShaderStore::Reader*>(userdata1)->store->Store(key, key_size, value, value_size);
}

void DeviceLostCallback(
	WGPUDevice const* device, WGPUDeviceLostReason reason, WGPUStringView message, void* userdata1,
	void* userdata2) {
	(void)device;
	(void)userdata2;
	auto* box = static_cast<DeviceCallbacks*>(userdata1);
	if (box == nullptr) return;
	if (box->reader != nullptr && reason == WGPUDeviceLostReason_Unknown)
		box->reader->store->DeviceLost(box->reader);
	std::shared_ptr<Device> owner;
	{
		std::lock_guard<std::mutex> lock(box->mutex);
		owner = box->device.lock();
	}
	if (owner) owner->NotifyLost(reason, FromStringView(message));
}

void UncapturedErrorCallback(
	WGPUDevice const* device, WGPUErrorType type, WGPUStringView message, void* userdata1,
	void* userdata2) {
	(void)device;
	(void)userdata2;
	auto* box = static_cast<DeviceCallbacks*>(userdata1);
	if (box == nullptr) return;
	std::shared_ptr<Device> owner;
	{
		std::lock_guard<std::mutex> lock(box->mutex);
		owner = box->device.lock();
	}
	if (owner) owner->NotifyError(type, FromStringView(message));
}

struct AdapterRequest {
	std::shared_ptr<Bridge> bridge;
	AdapterOptions options;
	std::function<void(std::shared_ptr<Adapter>, std::string)> done;
};

// The major version of a Vulkan driver for an Arm GPU that can draw a pass with the settings of an
// earlier one, or nothing for any other driver. Arm's own driver keeps what it worked out for a
// dynamic render pass under the handles of the pass's texture views, also after a view is destroyed
// and a new view takes its handle. The rule is Dawn's own for the toggle
// `vulkan_use_dynamic_rendering`, from a newer Dawn than the one in this host. Dawn leaves Mesa's
// driver for these GPUs out. This test does not tell the two apart, and fixed passes are right on
// both.
std::optional<uint32_t> DriverThatKeepsOldPassSettings(
	bool has_vulkan_properties, uint32_t vendor_id, uint32_t driver_version) {
	constexpr uint32_t kArmVendor = 0x13b5;
	constexpr uint32_t kFirstRightMajor = 52;
	if (!has_vulkan_properties) return std::nullopt;
	// Vulkan holds a driver's major version in the top ten bits.
	const uint32_t major = driver_version >> 22;
	if (vendor_id != kArmVendor || major >= kFirstRightMajor) return std::nullopt;
	return major;
}

void RequestAdapterCallback(
	WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void* userdata1,
	void* userdata2) {
	(void)userdata2;
	std::unique_ptr<AdapterRequest> request(static_cast<AdapterRequest*>(userdata1));
	if (!request) return;
	// After the close has handed the bridge to the reaper, no platform stands behind it and no script
	// reads an answer. Let the adapter go here, without a log, a new request or a script callback.
	if (request->bridge->handedOff()) {
		if (adapter != nullptr) wgpuAdapterRelease(adapter);
		return;
	}
	if (status != WGPURequestAdapterStatus_Success) {
		if (adapter != nullptr) wgpuAdapterRelease(adapter);
		if (request->done) {
			request->done(nullptr, FromStringView(message));
		}
		return;
	}
	if (adapter == nullptr) {
		if (request->done) request->done(nullptr, {});
		return;
	}
	// Read the adapter information once, for the policy, the Arm driver check and the adapter object.
	const bool has_vulkan_properties =
		wgpuAdapterHasFeature(adapter, WGPUFeatureName_AdapterPropertiesVk);
	WGPUAdapterPropertiesVk vulkan = WGPU_ADAPTER_PROPERTIES_VK_INIT;
	WGPUAdapterInfo raw_info = WGPU_ADAPTER_INFO_INIT;
	if (has_vulkan_properties) raw_info.nextInChain = &vulkan.chain;
	AdapterInfoData info;
	if (wgpuAdapterGetInfo(adapter, &raw_info) == WGPUStatus_Success) {
		info.vendor = FromStringView(raw_info.vendor);
		info.architecture = FromStringView(raw_info.architecture);
		info.device = FromStringView(raw_info.device);
		info.description = FromStringView(raw_info.description);
		info.backend = raw_info.backendType;
		info.type = raw_info.adapterType;
		info.vendor_id = raw_info.vendorID;
		info.device_id = raw_info.deviceID;
		wgpuAdapterInfoFreeMembers(raw_info);
	}
	const std::string rejection = AdapterRejectionReason(info.backend, info.type, info.device);
	if (!rejection.empty()) {
		wgpuAdapterRelease(adapter);
		const std::string reason = "no usable graphics device: " + rejection;
		const std::string line = "WebGPU: " + reason;
		request->bridge->platform().Log(line.data(), line.size());
		if (request->done) request->done(nullptr, reason);
		return;
	}
	// The driver's version is known only from an adapter, so the first one is asked, and given back
	// when its driver needs fixed passes.
	const std::optional<uint32_t> driver = request->options.fixed_passes
		? std::nullopt
		: DriverThatKeepsOldPassSettings(
			  has_vulkan_properties, info.vendor_id, vulkan.driverVersion);
	if (driver) {
		wgpuAdapterRelease(adapter);
		const std::string line = "WebGPU: the Arm driver r" + std::to_string(*driver) +
			" gets fixed render passes, because it can draw a dynamic one with old settings";
		request->bridge->platform().Log(line.data(), line.size());
		request->options.fixed_passes = true;
		request->bridge->RequestAdapter(request->options, std::move(request->done));
		return;
	}
	WGPULimits limits = WGPU_LIMITS_INIT;
	WGPUCompatibilityModeLimits compatibility = WGPU_COMPATIBILITY_MODE_LIMITS_INIT;
	limits.nextInChain = &compatibility.chain;
	if (wgpuAdapterGetLimits(adapter, &limits) != WGPUStatus_Success) {
		limits = WGPU_LIMITS_INIT;
		compatibility = WGPU_COMPATIBILITY_MODE_LIMITS_INIT;
	}
	limits.nextInChain = nullptr;
	CompatibilityLimits compatibility_limits{
		compatibility.maxStorageBuffersInVertexStage,
		compatibility.maxStorageTexturesInVertexStage,
		compatibility.maxStorageBuffersInFragmentStage,
		compatibility.maxStorageTexturesInFragmentStage};
	auto wrapped = std::make_shared<Adapter>(
		request->bridge, adapter, std::move(info), AdapterFeatures(adapter), limits,
		compatibility_limits, request->options.feature_level);
	if (request->done) request->done(std::move(wrapped), {});
}

struct DeviceRequest {
	std::shared_ptr<Adapter> adapter;
	std::shared_ptr<Bridge> bridge;
	std::shared_ptr<DeviceCallbacks> callbacks;
	std::vector<WGPUFeatureName> features;
	std::function<void(std::shared_ptr<Device>, std::string)> done;
};

void RequestDeviceCallback(
	WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void* userdata1,
	void* userdata2) {
	(void)userdata2;
	std::unique_ptr<DeviceRequest> request(static_cast<DeviceRequest*>(userdata1));
	if (!request) return;
	if (status != WGPURequestDeviceStatus_Success || device == nullptr) {
		if (device != nullptr) wgpuDeviceRelease(device);
		if (request->done) {
			request->done(nullptr, status == WGPURequestDeviceStatus_Success
									   ? std::string("the adapter returned no device")
									   : FromStringView(message));
		}
		return;
	}
	WGPULimits limits = WGPU_LIMITS_INIT;
	WGPUCompatibilityModeLimits compatibility = WGPU_COMPATIBILITY_MODE_LIMITS_INIT;
	limits.nextInChain = &compatibility.chain;
	if (wgpuDeviceGetLimits(device, &limits) != WGPUStatus_Success) {
		limits = request->adapter->limits();
		compatibility.maxStorageBuffersInVertexStage =
			request->adapter->compatibility_limits().max_storage_buffers_in_vertex_stage;
		compatibility.maxStorageTexturesInVertexStage =
			request->adapter->compatibility_limits().max_storage_textures_in_vertex_stage;
		compatibility.maxStorageBuffersInFragmentStage =
			request->adapter->compatibility_limits().max_storage_buffers_in_fragment_stage;
		compatibility.maxStorageTexturesInFragmentStage =
			request->adapter->compatibility_limits().max_storage_textures_in_fragment_stage;
	}
	limits.nextInChain = nullptr;
	CompatibilityLimits compatibility_limits{
		compatibility.maxStorageBuffersInVertexStage,
		compatibility.maxStorageTexturesInVertexStage,
		compatibility.maxStorageBuffersInFragmentStage,
		compatibility.maxStorageTexturesInFragmentStage};
	auto wrapped = std::make_shared<Device>(
		request->bridge, request->adapter, device, request->features, limits,
		compatibility_limits, request->callbacks, request->callbacks->reader);
	// A device that arrives after the bridge was handed to the reaper belongs to nobody: end it here,
	// on the thread that answers the request (the script thread, or the reaper at the library end).
	if (request->bridge->handedOff()) {
		wrapped->Silence();
		wrapped->EndOnReaper();
		return;
	}
	{
		std::lock_guard<std::mutex> lock(request->callbacks->mutex);
		request->callbacks->device = wrapped;
	}
	request->bridge->AddDevice(wrapped);
	if (request->done) request->done(std::move(wrapped), {});
}

struct MapRequest {
	std::shared_ptr<Buffer> buffer;
	std::shared_ptr<PendingBufferMap> pending;
};

void BufferMapCallback(
	WGPUMapAsyncStatus status, WGPUStringView message, void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<MapRequest> request(static_cast<MapRequest*>(userdata1));
	if (!request) return;
	if (request->buffer) {
		request->buffer->MapAsyncComplete(
			request->pending, status, FromStringView(message));
	}
}

// The pipeline's shaders and its whole state, without the label: several pipelines of one material share
// a label, and a label may change with the order in which a game makes its materials.
class PipelineText {
public:
	template <typename... Values> void Add(const Values&... values) { (AddOne(values), ...); }
	void AddStage(
		const std::shared_ptr<ShaderModule>& module, const std::string& entry,
		const std::vector<ConstantEntryDesc>& constants) {
		Add(module ? module->number() : 0, entry.size(), constants.size());
		text_ += entry;
		for (const ConstantEntryDesc& constant : constants) {
			Add(constant.value, constant.key.size());
			text_ += constant.key;
		}
	}
	uint64_t number() const { return ShaderStore::NumberOf(text_); }

private:
	template <typename Value> void AddOne(const Value& value) {
		static_assert(std::is_arithmetic_v<Value> || std::is_enum_v<Value>, "padding has no fixed content");
		text_.append(reinterpret_cast<const char*>(&value), sizeof value);
	}
	std::string text_;
};

} // namespace

uint64_t PipelineNumber(const RenderPipelineDesc& pipeline) {
	PipelineText text;
	text.AddStage(pipeline.vertex_module, pipeline.vertex_entry, pipeline.vertex_constants);
	text.AddStage(pipeline.fragment_module, pipeline.fragment_entry, pipeline.fragment_constants);
	text.Add(pipeline.vertex_buffers.size(), pipeline.targets.size());
	for (const VertexBufferLayoutDesc& buffer : pipeline.vertex_buffers) {
		text.Add(buffer.step_mode, buffer.array_stride, buffer.attributes.size());
		for (const VertexAttributeDesc& attribute : buffer.attributes)
			text.Add(attribute.format, attribute.offset, attribute.shader_location);
	}
	for (const ColorTarget& target : pipeline.targets) {
		text.Add(target.format, target.has_blend, target.write_mask);
		for (const BlendComponentDesc& blend : {target.blend.color, target.blend.alpha})
			text.Add(blend.operation, blend.src_factor, blend.dst_factor);
	}
	text.Add(pipeline.auto_layout, pipeline.topology, pipeline.strip_index_format, pipeline.front_face,
		pipeline.cull_mode, pipeline.unclipped_depth, pipeline.sample_count, pipeline.sample_mask,
		pipeline.alpha_to_coverage, pipeline.has_depth_stencil);
	const DepthStencilDesc& depth = pipeline.depth_stencil;
	text.Add(depth.format, depth.depth_write_enabled, depth.depth_compare, depth.stencil_read_mask,
		depth.stencil_write_mask, depth.depth_bias, depth.depth_bias_slope_scale, depth.depth_bias_clamp);
	for (const WGPUStencilFaceState& face : {depth.stencil_front, depth.stencil_back})
		text.Add(face.compare, face.failOp, face.depthFailOp, face.passOp);
	return text.number();
}

uint64_t PipelineNumber(const ComputePipelineDesc& pipeline) {
	PipelineText text;
	text.AddStage(pipeline.module, pipeline.entry_point, pipeline.constants);
	text.Add(pipeline.auto_layout);
	return text.number();
}

namespace {

struct PipelineRequest {
	std::shared_ptr<Device> device;
	std::shared_ptr<PipelineStorage> storage;
	std::function<void(std::shared_ptr<RenderPipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
		done;
	uint64_t number;
};

void RenderPipelineCallback(
	WGPUCreatePipelineAsyncStatus status, WGPURenderPipeline pipeline, WGPUStringView message,
	void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<PipelineRequest> request(static_cast<PipelineRequest*>(userdata1));
	if (!request) return;
	std::shared_ptr<Device> device = request->device;
	// A silenced device ends on the reaper thread: the script context is gone, so nothing is told and
	// the build queue is not touched there.
	if (device->silenced()) {
		if (pipeline != nullptr) wgpuRenderPipelineRelease(pipeline);
		return;
	}
	device->BuildAnswered();
	device->PipelineBuildEnds(status, FromStringView(message), request->number);
	if (status != WGPUCreatePipelineAsyncStatus_Success || pipeline == nullptr) {
		if (pipeline != nullptr) wgpuRenderPipelineRelease(pipeline);
		if (request->done) {
			request->done(nullptr, status, FromStringView(message));
		}
	} else {
		auto wrapped = std::make_shared<RenderPipeline>(
			device, pipeline, request->storage ? request->storage->label : std::string());
		if (request->done) request->done(std::move(wrapped), status, {});
	}
	// After the answer was delivered: the device end of a destroy that waited for this build.
	device->AfterBuildAnswer();
}

struct ComputePipelineRequest {
	std::shared_ptr<Device> device;
	std::shared_ptr<ComputePipelineStorage> storage;
	std::function<void(std::shared_ptr<ComputePipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
		done;
	uint64_t number;
};

void ComputePipelineCallback(
	WGPUCreatePipelineAsyncStatus status, WGPUComputePipeline pipeline, WGPUStringView message,
	void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<ComputePipelineRequest> request(
		static_cast<ComputePipelineRequest*>(userdata1));
	if (!request) return;
	std::shared_ptr<Device> device = request->device;
	if (device->silenced()) {
		if (pipeline != nullptr) wgpuComputePipelineRelease(pipeline);
		return;
	}
	device->BuildAnswered();
	device->PipelineBuildEnds(status, FromStringView(message), request->number);
	if (status != WGPUCreatePipelineAsyncStatus_Success || pipeline == nullptr) {
		if (pipeline != nullptr) wgpuComputePipelineRelease(pipeline);
		if (request->done) {
			request->done(nullptr, status, FromStringView(message));
		}
	} else {
		auto wrapped = std::make_shared<ComputePipeline>(
			device, pipeline, request->storage ? request->storage->label : std::string());
		if (request->done) request->done(std::move(wrapped), status, {});
	}
	device->AfterBuildAnswer();
}

struct ErrorScopeRequest {
	std::shared_ptr<Device> device;
	std::function<void(WGPUPopErrorScopeStatus, WGPUErrorType, std::string)> done;
};

void PopErrorScopeCallback(
	WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message,
	void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<ErrorScopeRequest> request(static_cast<ErrorScopeRequest*>(userdata1));
	if (!request) return;
	if (status == WGPUPopErrorScopeStatus_Success) request->device->NoteError(type, FromStringView(message));
	if (request->done) request->done(status, type, FromStringView(message));
}

struct PictureProof {
	ShaderStore::Reader* reader;
	int64_t handed_over_ms;
	WGPUBuffer buffer;
};

void PictureProofCallback(WGPUMapAsyncStatus status, WGPUStringView, void* userdata1, void*) {
	std::unique_ptr<PictureProof> proof(static_cast<PictureProof*>(userdata1));
	ShaderStore& store = *proof->reader->store;
	if (status == WGPUMapAsyncStatus_Success) store.PictureFinished(proof->reader, proof->handed_over_ms);
	else store.PictureLost();
	wgpuBufferRelease(proof->buffer);
}

struct QueueWorkDoneRequest {
	std::function<void(WGPUQueueWorkDoneStatus, std::string)> done;
};

void QueueWorkDoneCallback(
	WGPUQueueWorkDoneStatus status, WGPUStringView message, void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<QueueWorkDoneRequest> request(
		static_cast<QueueWorkDoneRequest*>(userdata1));
	if (!request) return;
	if (request->done) request->done(status, FromStringView(message));
}

void QueueWorkDoneChannelCallback(
	WGPUQueueWorkDoneStatus status, WGPUStringView message, void* userdata1, void* userdata2) {
	(void)status;
	(void)message;
	(void)userdata2;
	if (auto* channel = static_cast<QueueWorkDoneChannel*>(userdata1)) channel->Notify();
}

bool FillTimestampWrites(
	Device* device, const std::optional<PassTimestampWritesDesc>& source,
	WGPUPassTimestampWrites* out, std::string* error) {
	if (!source.has_value()) return true;
	if (!source->query_set || source->query_set->handle() == nullptr) {
		if (error != nullptr) *error = "a timestamp write needs a query set";
		return false;
	}
	if (source->query_set->destroyed()) {
		if (error != nullptr) *error = "the timestamp query set is destroyed";
		return false;
	}
	if (device == nullptr || source->query_set->device().get() != device) {
		if (error != nullptr) *error = "the timestamp query set belongs to another device";
		return false;
	}
	if (source->query_set->type() != WGPUQueryType_Timestamp) {
		if (error != nullptr) *error = "timestamp writes need a timestamp query set";
		return false;
	}
	if (!device->HasFeature(WGPUFeatureName_TimestampQuery)) {
		if (error != nullptr) *error = "timestamp writes need the timestamp-query feature";
		return false;
	}
	const uint32_t count = source->query_set->count();
	if (source->beginning_index.has_value() && *source->beginning_index >= count) {
		if (error != nullptr) *error = "the beginning timestamp index is outside the query set";
		return false;
	}
	if (source->ending_index.has_value() && *source->ending_index >= count) {
		if (error != nullptr) *error = "the ending timestamp index is outside the query set";
		return false;
	}
	if (!source->beginning_index.has_value() && !source->ending_index.has_value()) {
		if (error != nullptr) *error = "a timestamp write needs a beginning or ending index";
		return false;
	}
	if (source->beginning_index.has_value() && source->ending_index.has_value() &&
		*source->beginning_index == *source->ending_index) {
		if (error != nullptr) *error = "the beginning and ending timestamp indices must differ";
		return false;
	}
	*out = WGPU_PASS_TIMESTAMP_WRITES_INIT;
	out->querySet = source->query_set->handle();
	out->beginningOfPassWriteIndex =
		source->beginning_index.value_or(WGPU_QUERY_SET_INDEX_UNDEFINED);
	out->endOfPassWriteIndex =
		source->ending_index.value_or(WGPU_QUERY_SET_INDEX_UNDEFINED);
	return true;
}

bool ToSurfaceFormat(WGPUTextureFormat format, SurfaceFormat* out) {
	switch (format) {
	case WGPUTextureFormat_RGBA8Unorm: *out = SurfaceFormat::Rgba8Unorm; return true;
	case WGPUTextureFormat_RGBA8UnormSrgb: *out = SurfaceFormat::Rgba8UnormSrgb; return true;
	case WGPUTextureFormat_BGRA8Unorm: *out = SurfaceFormat::Bgra8Unorm; return true;
	case WGPUTextureFormat_BGRA8UnormSrgb: *out = SurfaceFormat::Bgra8UnormSrgb; return true;
	case WGPUTextureFormat_RGBA16Float: *out = SurfaceFormat::Rgba16Float; return true;
	case WGPUTextureFormat_RGB10A2Unorm: *out = SurfaceFormat::Rgb10a2Unorm; return true;
	default: return false;
	}
}

WGPUCompositeAlphaMode ToCompositeAlpha(AlphaMode mode) {
	switch (mode) {
	case AlphaMode::Opaque: return WGPUCompositeAlphaMode_Opaque;
	case AlphaMode::Premultiplied: return WGPUCompositeAlphaMode_Premultiplied;
	case AlphaMode::Unpremultiplied: return WGPUCompositeAlphaMode_Unpremultiplied;
	}
	return WGPUCompositeAlphaMode_Auto;
}

} // namespace

const char* FeatureNameString(WGPUFeatureName feature) {
	return TableName(FeatureTable(), feature);
}

bool FeatureNameFromString(const std::string& name, WGPUFeatureName* feature) {
	return FromName(name, FeatureTable(), feature);
}

const char* TextureFormatString(WGPUTextureFormat format) {
	return TableName(TextureFormatTable(), format);
}

bool TextureFormatFromString(const std::string& name, WGPUTextureFormat* format) {
	return FromName(name, TextureFormatTable(), format);
}

const char* TextureViewDimensionString(WGPUTextureViewDimension dimension) {
	switch (dimension) {
	case WGPUTextureViewDimension_1D: return "1d";
	case WGPUTextureViewDimension_2D: return "2d";
	case WGPUTextureViewDimension_2DArray: return "2d-array";
	case WGPUTextureViewDimension_Cube: return "cube";
	case WGPUTextureViewDimension_CubeArray: return "cube-array";
	case WGPUTextureViewDimension_3D: return "3d";
	default: return nullptr;
	}
}

bool TextureViewDimensionFromString(
	const std::string& name, WGPUTextureViewDimension* dimension) {
	static const std::vector<std::pair<const char*, WGPUTextureViewDimension>> table = {
		{"1d", WGPUTextureViewDimension_1D},
		{"2d", WGPUTextureViewDimension_2D},
		{"2d-array", WGPUTextureViewDimension_2DArray},
		{"cube", WGPUTextureViewDimension_Cube},
		{"cube-array", WGPUTextureViewDimension_CubeArray},
		{"3d", WGPUTextureViewDimension_3D},
	};
	return FromName(name, table, dimension);
}

const char* TextureDimensionString(WGPUTextureDimension dimension) {
	switch (dimension) {
	case WGPUTextureDimension_1D: return "1d";
	case WGPUTextureDimension_2D: return "2d";
	case WGPUTextureDimension_3D: return "3d";
	default: return nullptr;
	}
}

bool TextureDimensionFromString(const std::string& name, WGPUTextureDimension* dimension) {
	static const std::vector<std::pair<const char*, WGPUTextureDimension>> table = {
		{"1d", WGPUTextureDimension_1D},
		{"2d", WGPUTextureDimension_2D},
		{"3d", WGPUTextureDimension_3D},
	};
	return FromName(name, table, dimension);
}

const char* PrimitiveTopologyString(WGPUPrimitiveTopology topology) {
	switch (topology) {
	case WGPUPrimitiveTopology_PointList: return "point-list";
	case WGPUPrimitiveTopology_LineList: return "line-list";
	case WGPUPrimitiveTopology_LineStrip: return "line-strip";
	case WGPUPrimitiveTopology_TriangleList: return "triangle-list";
	case WGPUPrimitiveTopology_TriangleStrip: return "triangle-strip";
	default: return nullptr;
	}
}

bool PrimitiveTopologyFromString(const std::string& name, WGPUPrimitiveTopology* topology) {
	static const std::vector<std::pair<const char*, WGPUPrimitiveTopology>> table = {
		{"point-list", WGPUPrimitiveTopology_PointList},
		{"line-list", WGPUPrimitiveTopology_LineList},
		{"line-strip", WGPUPrimitiveTopology_LineStrip},
		{"triangle-list", WGPUPrimitiveTopology_TriangleList},
		{"triangle-strip", WGPUPrimitiveTopology_TriangleStrip},
	};
	return FromName(name, table, topology);
}

const char* FrontFaceString(WGPUFrontFace face) {
	switch (face) {
	case WGPUFrontFace_CCW: return "ccw";
	case WGPUFrontFace_CW: return "cw";
	default: return nullptr;
	}
}

bool FrontFaceFromString(const std::string& name, WGPUFrontFace* face) {
	static const std::vector<std::pair<const char*, WGPUFrontFace>> table = {
		{"ccw", WGPUFrontFace_CCW},
		{"cw", WGPUFrontFace_CW},
	};
	return FromName(name, table, face);
}

const char* CullModeString(WGPUCullMode mode) {
	switch (mode) {
	case WGPUCullMode_None: return "none";
	case WGPUCullMode_Front: return "front";
	case WGPUCullMode_Back: return "back";
	default: return nullptr;
	}
}

bool CullModeFromString(const std::string& name, WGPUCullMode* mode) {
	static const std::vector<std::pair<const char*, WGPUCullMode>> table = {
		{"none", WGPUCullMode_None},
		{"front", WGPUCullMode_Front},
		{"back", WGPUCullMode_Back},
	};
	return FromName(name, table, mode);
}

bool AddressModeFromString(const std::string& name, WGPUAddressMode* mode) {
	static const std::vector<std::pair<const char*, WGPUAddressMode>> table = {
		{"clamp-to-edge", WGPUAddressMode_ClampToEdge},
		{"repeat", WGPUAddressMode_Repeat},
		{"mirror-repeat", WGPUAddressMode_MirrorRepeat},
	};
	return FromName(name, table, mode);
}

bool FilterModeFromString(const std::string& name, WGPUFilterMode* mode) {
	static const std::vector<std::pair<const char*, WGPUFilterMode>> table = {
		{"nearest", WGPUFilterMode_Nearest},
		{"linear", WGPUFilterMode_Linear},
	};
	return FromName(name, table, mode);
}

bool MipmapFilterModeFromString(const std::string& name, WGPUMipmapFilterMode* mode) {
	static const std::vector<std::pair<const char*, WGPUMipmapFilterMode>> table = {
		{"nearest", WGPUMipmapFilterMode_Nearest},
		{"linear", WGPUMipmapFilterMode_Linear},
	};
	return FromName(name, table, mode);
}

bool CompareFunctionFromString(const std::string& name, WGPUCompareFunction* function) {
	static const std::vector<std::pair<const char*, WGPUCompareFunction>> table = {
		{"never", WGPUCompareFunction_Never},
		{"less", WGPUCompareFunction_Less},
		{"equal", WGPUCompareFunction_Equal},
		{"less-equal", WGPUCompareFunction_LessEqual},
		{"greater", WGPUCompareFunction_Greater},
		{"not-equal", WGPUCompareFunction_NotEqual},
		{"greater-equal", WGPUCompareFunction_GreaterEqual},
		{"always", WGPUCompareFunction_Always},
	};
	return FromName(name, table, function);
}

bool BlendFactorFromString(const std::string& name, WGPUBlendFactor* factor) {
	static const std::vector<std::pair<const char*, WGPUBlendFactor>> table = {
		{"zero", WGPUBlendFactor_Zero},
		{"one", WGPUBlendFactor_One},
		{"src", WGPUBlendFactor_Src},
		{"one-minus-src", WGPUBlendFactor_OneMinusSrc},
		{"src-alpha", WGPUBlendFactor_SrcAlpha},
		{"one-minus-src-alpha", WGPUBlendFactor_OneMinusSrcAlpha},
		{"dst", WGPUBlendFactor_Dst},
		{"one-minus-dst", WGPUBlendFactor_OneMinusDst},
		{"dst-alpha", WGPUBlendFactor_DstAlpha},
		{"one-minus-dst-alpha", WGPUBlendFactor_OneMinusDstAlpha},
		{"src-alpha-saturated", WGPUBlendFactor_SrcAlphaSaturated},
		{"constant", WGPUBlendFactor_Constant},
		{"one-minus-constant", WGPUBlendFactor_OneMinusConstant},
		{"src1", WGPUBlendFactor_Src1},
		{"one-minus-src1", WGPUBlendFactor_OneMinusSrc1},
		{"src1-alpha", WGPUBlendFactor_Src1Alpha},
		{"one-minus-src1-alpha", WGPUBlendFactor_OneMinusSrc1Alpha},
	};
	return FromName(name, table, factor);
}

bool BlendOperationFromString(const std::string& name, WGPUBlendOperation* operation) {
	static const std::vector<std::pair<const char*, WGPUBlendOperation>> table = {
		{"add", WGPUBlendOperation_Add},
		{"subtract", WGPUBlendOperation_Subtract},
		{"reverse-subtract", WGPUBlendOperation_ReverseSubtract},
		{"min", WGPUBlendOperation_Min},
		{"max", WGPUBlendOperation_Max},
	};
	return FromName(name, table, operation);
}

bool StencilOperationFromString(const std::string& name, WGPUStencilOperation* operation) {
	static const std::vector<std::pair<const char*, WGPUStencilOperation>> table = {
		{"keep", WGPUStencilOperation_Keep},
		{"zero", WGPUStencilOperation_Zero},
		{"replace", WGPUStencilOperation_Replace},
		{"invert", WGPUStencilOperation_Invert},
		{"increment-clamp", WGPUStencilOperation_IncrementClamp},
		{"decrement-clamp", WGPUStencilOperation_DecrementClamp},
		{"increment-wrap", WGPUStencilOperation_IncrementWrap},
		{"decrement-wrap", WGPUStencilOperation_DecrementWrap},
	};
	return FromName(name, table, operation);
}

bool LoadOpFromString(const std::string& name, WGPULoadOp* op) {
	static const std::vector<std::pair<const char*, WGPULoadOp>> table = {
		{"load", WGPULoadOp_Load},
		{"clear", WGPULoadOp_Clear},
	};
	return FromName(name, table, op);
}

bool StoreOpFromString(const std::string& name, WGPUStoreOp* op) {
	static const std::vector<std::pair<const char*, WGPUStoreOp>> table = {
		{"store", WGPUStoreOp_Store},
		{"discard", WGPUStoreOp_Discard},
	};
	return FromName(name, table, op);
}

bool IndexFormatFromString(const std::string& name, WGPUIndexFormat* format) {
	static const std::vector<std::pair<const char*, WGPUIndexFormat>> table = {
		{"uint16", WGPUIndexFormat_Uint16},
		{"uint32", WGPUIndexFormat_Uint32},
	};
	return FromName(name, table, format);
}

bool VertexFormatFromString(const std::string& name, WGPUVertexFormat* format) {
	static const std::vector<std::pair<const char*, WGPUVertexFormat>> table = {
		{"uint8", WGPUVertexFormat_Uint8},
		{"uint8x2", WGPUVertexFormat_Uint8x2},
		{"uint8x4", WGPUVertexFormat_Uint8x4},
		{"sint8", WGPUVertexFormat_Sint8},
		{"sint8x2", WGPUVertexFormat_Sint8x2},
		{"sint8x4", WGPUVertexFormat_Sint8x4},
		{"unorm8", WGPUVertexFormat_Unorm8},
		{"unorm8x2", WGPUVertexFormat_Unorm8x2},
		{"unorm8x4", WGPUVertexFormat_Unorm8x4},
		{"snorm8", WGPUVertexFormat_Snorm8},
		{"snorm8x2", WGPUVertexFormat_Snorm8x2},
		{"snorm8x4", WGPUVertexFormat_Snorm8x4},
		{"uint16", WGPUVertexFormat_Uint16},
		{"uint16x2", WGPUVertexFormat_Uint16x2},
		{"uint16x4", WGPUVertexFormat_Uint16x4},
		{"sint16", WGPUVertexFormat_Sint16},
		{"sint16x2", WGPUVertexFormat_Sint16x2},
		{"sint16x4", WGPUVertexFormat_Sint16x4},
		{"unorm16", WGPUVertexFormat_Unorm16},
		{"unorm16x2", WGPUVertexFormat_Unorm16x2},
		{"unorm16x4", WGPUVertexFormat_Unorm16x4},
		{"snorm16", WGPUVertexFormat_Snorm16},
		{"snorm16x2", WGPUVertexFormat_Snorm16x2},
		{"snorm16x4", WGPUVertexFormat_Snorm16x4},
		{"float16", WGPUVertexFormat_Float16},
		{"float16x2", WGPUVertexFormat_Float16x2},
		{"float16x4", WGPUVertexFormat_Float16x4},
		{"float32", WGPUVertexFormat_Float32},
		{"float32x2", WGPUVertexFormat_Float32x2},
		{"float32x3", WGPUVertexFormat_Float32x3},
		{"float32x4", WGPUVertexFormat_Float32x4},
		{"uint32", WGPUVertexFormat_Uint32},
		{"uint32x2", WGPUVertexFormat_Uint32x2},
		{"uint32x3", WGPUVertexFormat_Uint32x3},
		{"uint32x4", WGPUVertexFormat_Uint32x4},
		{"sint32", WGPUVertexFormat_Sint32},
		{"sint32x2", WGPUVertexFormat_Sint32x2},
		{"sint32x3", WGPUVertexFormat_Sint32x3},
		{"sint32x4", WGPUVertexFormat_Sint32x4},
		{"unorm10-10-10-2", WGPUVertexFormat_Unorm10_10_10_2},
		{"unorm8x4-bgra", WGPUVertexFormat_Unorm8x4BGRA},
		{"snorm10-10-10-2", WGPUVertexFormat_Snorm10_10_10_2},
	};
	return FromName(name, table, format);
}

bool VertexStepModeFromString(const std::string& name, WGPUVertexStepMode* mode) {
	static const std::vector<std::pair<const char*, WGPUVertexStepMode>> table = {
		{"vertex", WGPUVertexStepMode_Vertex},
		{"instance", WGPUVertexStepMode_Instance},
	};
	return FromName(name, table, mode);
}

bool BufferBindingTypeFromString(const std::string& name, WGPUBufferBindingType* type) {
	static const std::vector<std::pair<const char*, WGPUBufferBindingType>> table = {
		{"uniform", WGPUBufferBindingType_Uniform},
		{"storage", WGPUBufferBindingType_Storage},
		{"read-only-storage", WGPUBufferBindingType_ReadOnlyStorage},
	};
	return FromName(name, table, type);
}

bool SamplerBindingTypeFromString(const std::string& name, WGPUSamplerBindingType* type) {
	static const std::vector<std::pair<const char*, WGPUSamplerBindingType>> table = {
		{"filtering", WGPUSamplerBindingType_Filtering},
		{"non-filtering", WGPUSamplerBindingType_NonFiltering},
		{"comparison", WGPUSamplerBindingType_Comparison},
	};
	return FromName(name, table, type);
}

bool TextureSampleTypeFromString(const std::string& name, WGPUTextureSampleType* type) {
	static const std::vector<std::pair<const char*, WGPUTextureSampleType>> table = {
		{"float", WGPUTextureSampleType_Float},
		{"unfilterable-float", WGPUTextureSampleType_UnfilterableFloat},
		{"depth", WGPUTextureSampleType_Depth},
		{"sint", WGPUTextureSampleType_Sint},
		{"uint", WGPUTextureSampleType_Uint},
	};
	return FromName(name, table, type);
}

bool StorageTextureAccessFromString(const std::string& name, WGPUStorageTextureAccess* access) {
	static const std::vector<std::pair<const char*, WGPUStorageTextureAccess>> table = {
		{"write-only", WGPUStorageTextureAccess_WriteOnly},
		{"read-only", WGPUStorageTextureAccess_ReadOnly},
		{"read-write", WGPUStorageTextureAccess_ReadWrite},
	};
	return FromName(name, table, access);
}

bool TextureAspectFromString(const std::string& name, WGPUTextureAspect* aspect) {
	static const std::vector<std::pair<const char*, WGPUTextureAspect>> table = {
		{"all", WGPUTextureAspect_All},
		{"stencil-only", WGPUTextureAspect_StencilOnly},
		{"depth-only", WGPUTextureAspect_DepthOnly},
	};
	return FromName(name, table, aspect);
}

namespace {

// The pause between two looks at the GPU's progress.
constexpr std::chrono::microseconds kWorkPollInterval{500};

// The longest wait for one batch mark while a load submits more work.
constexpr std::chrono::seconds kBatchWait{10};

// True while this thread runs a call in which a device destroys what was released before work that
// has ended. Such a call destroys first and reports the end afterwards. Every other call that sees
// the end first leaves the released objects in place until later work ends.
thread_local bool device_cleans = false;

void TickDevice(WGPUDevice device) {
	device_cleans = true;
	wgpuDeviceTick(device);
	device_cleans = false;
}

void SubmitToQueue(WGPUQueue queue, size_t count, const WGPUCommandBuffer* commands) {
	device_cleans = true;
	wgpuQueueSubmit(queue, count, commands);
	device_cleans = false;
}

} // namespace

namespace {

// Returns the freed pages of the C++ allocator to the system. It needs no platform object: the host
// and its platform may already be gone when the reaper runs.
void ReturnFreedMemory() {
#if defined(__ANDROID__)
	mallopt(M_PURGE, 0);
#endif
}

// One batch of work for the process-wide reaper thread: the devices of a bridge that ended, the
// library instance, and the boxes that bridge kept for its callbacks.
struct ReaperJob {
	std::shared_ptr<Bridge> bridge;
	bool wait_for_release = false;
	std::vector<std::shared_ptr<Device>> devices;
	std::vector<WGPUDevice> raw_devices;
	WGPUInstance instance = nullptr;
	std::vector<std::shared_ptr<void>> boxes;
	bool purge = true;
};

// One thread for the whole process ends devices. It waits inside the library for the pipeline builds
// that a device has begun and destroys the device when they finish, so no script, UI or close thread
// ever waits for a build. It touches no Platform and no window after the hand-off.
class DeviceReaper {
public:
	static DeviceReaper& Shared() {
		static DeviceReaper* reaper = new DeviceReaper();
		return *reaper;
	}

	void Enqueue(ReaperJob job) {
		{
			std::lock_guard<std::mutex> lock(mutex_);
			jobs_.push_back(std::move(job));
			if (!started_) {
				started_ = true;
				std::thread([this] { Loop(); }).detach();
			}
		}
		cv_.notify_one();
	}

private:
	DeviceReaper() = default;

	void Loop() {
#if defined(__APPLE__)
		pthread_setname_np("null3d-reaper");
#elif defined(__linux__) || defined(__ANDROID__)
		prctl(PR_SET_NAME, "null3d-reaper", 0, 0, 0);
#endif
		for (;;) {
			ReaperJob job;
			{
				std::unique_lock<std::mutex> lock(mutex_);
				cv_.wait(lock, [this] { return !jobs_.empty(); });
				job = std::move(jobs_.front());
				jobs_.pop_front();
			}
			Run(job);
		}
	}

	static void Run(ReaperJob& job) {
		if (job.wait_for_release && job.bridge) job.bridge->WaitForContextRelease();
		for (std::shared_ptr<Device>& device : job.devices) {
			if (device) device->EndOnReaper();
		}
		// Deliver what the library has for the ended devices before their handles go, as the stop of
		// the bridge once did on the script thread. Callbacks here touch no script and no platform.
		if (job.instance != nullptr) wgpuInstanceProcessEvents(job.instance);
		job.devices.clear();
		for (WGPUDevice& handle : job.raw_devices) {
			if (handle != nullptr) {
				wgpuDeviceDestroy(handle);
				wgpuDeviceRelease(handle);
			}
		}
		job.raw_devices.clear();
		if (job.instance != nullptr) {
			wgpuInstanceProcessEvents(job.instance);
			wgpuInstanceRelease(job.instance);
			job.instance = nullptr;
		}
		job.boxes.clear();
		if (job.purge) ReturnFreedMemory();
		if (job.bridge) job.bridge->ReaperJobDone();
		job.bridge.reset();
	}

	std::mutex mutex_;
	std::condition_variable cv_;
	std::deque<ReaperJob> jobs_;
	bool started_ = false;
};

} // namespace

Bridge::Bridge(Platform& platform) : platform_(platform) {}

Bridge::~Bridge() {
	Stop();
	std::lock_guard<std::mutex> lock(boxes_mutex_);
	boxes_.clear();
}

bool Bridge::Initialize(std::string* error) {
	if (instance_ != nullptr) {
		if (error != nullptr) *error = "the WebGPU bridge is already initialized";
		return false;
	}
	// Some PowerVR drivers offer fewer values between the shader stages than WebGPU asks for, and Dawn
	// refuses their phones. This setting accepts them. Dawn reads it for PowerVR GPUs only. The
	// shader compiler holds engine shaders to the smaller number, and warns of a game's shader that
	// needs more.
	const char* const enabled_toggles[] = {"vulkan_relax_max_inter_stage_shader_variables"};
	WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;
	toggles.enabledToggleCount = std::size(enabled_toggles);
	toggles.enabledToggles = enabled_toggles;
	WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;
	descriptor.nextInChain = &toggles.chain;
	instance_ = wgpuCreateInstance(&descriptor);
	if (instance_ == nullptr) {
		if (error != nullptr) *error = "wgpuCreateInstance returned null";
		return false;
	}
	ShaderStoreSettings storage = platform_.ShaderStorage();
	if (!storage.folder.empty()) shader_store_ = &ShaderStore::OpenForProcess(std::move(storage));
	return true;
}

void Bridge::ReleaseWindow() {
	if (window_released_.exchange(true, std::memory_order_acq_rel)) return;
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		pending_present_.reset();
		present_scheduled_ = false;
		defer_ = nullptr;
		present_task_ = nullptr;
	}
	if (instance_ == nullptr) return;
	for (const std::shared_ptr<Device>& device : LiveDevices()) device->Silence();
	wgpuInstanceProcessEvents(instance_);
	// The next bridge draws to the same window, so this surface is destroyed before the bridge ends.
	// No script waits for this, so the wait keeps its whole limit.
	must_end_ = nullptr;
	if (!window_surface_.Destroy()) {
		platform_.LogFault("the window surface was not destroyed when the WebGPU bridge stopped");
		const uint64_t window = window_surface_.windowId();
		if (held_surface_.Hold(window)) HeldSurfaceWindows().Hold(window);
	}
}

void Bridge::Stop() {
	std::lock_guard<std::mutex> stop_lock(stop_mutex_);
	if (stop_entered_) return;
	stop_entered_ = true;
	// The window goes back while the platform and the script thread still live.
	ReleaseWindow();
	std::vector<std::shared_ptr<Device>> retiring;
	std::vector<std::shared_ptr<void>> boxes;
	WGPUInstance instance = nullptr;
	std::shared_ptr<Bridge> self;
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		handed_off_ = true;
		instance = std::exchange(instance_, nullptr);
		for (const std::weak_ptr<Device>& entry : devices_) {
			if (std::shared_ptr<Device> device = entry.lock()) retiring.push_back(std::move(device));
		}
		devices_.clear();
		std::lock_guard<std::mutex> box_lock(boxes_mutex_);
		boxes.swap(boxes_);
		if (instance != nullptr) self = shared_from_this();
	}
	if (instance == nullptr) {
		boxes.clear();
		return;
	}
	ReaperJob job;
	job.bridge = std::move(self);
	job.wait_for_release = true;
	job.devices = std::move(retiring);
	job.instance = instance;
	job.boxes = std::move(boxes);
	job.purge = true;
	job.bridge->ReaperJobQueued();
	DeviceReaper::Shared().Enqueue(std::move(job));
}

void Bridge::ScriptContextReleased() {
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		context_released_ = true;
	}
	state_cv_.notify_all();
}

void Bridge::WaitForContextRelease() {
	std::unique_lock<std::mutex> lock(state_mutex_);
	state_cv_.wait(lock, [this] { return context_released_; });
}

bool Bridge::handedOff() const {
	return handed_off_.load();
}

void Bridge::RetireEndingHandle(WGPUDevice handle) {
	if (handle == nullptr) return;
	ReaperJob job;
	job.bridge = shared_from_this();
	job.wait_for_release = true;
	job.raw_devices.push_back(handle);
	job.purge = false;
	job.bridge->ReaperJobQueued();
	DeviceReaper::Shared().Enqueue(std::move(job));
}

void Bridge::ReaperJobQueued() { held_surface_.JobQueued(); }

void Bridge::ReaperJobDone() {
	const uint64_t window = held_surface_.JobDone();
	if (window != 0) HeldSurfaceWindows().Release(window);
}

void Bridge::ProcessEvents() {
	if (instance_ == nullptr) return;
	if (window_surface_.IsStale() && !HasPendingCanvas()) window_surface_.Release();
	window_surface_.Poll();
	if (platform_.paused()) window_surface_.NotePause();
	if (shader_store_ != nullptr) shader_store_->Tick(open_pipeline_builds_);
	if (!replay_profile_enabled()) {
		wgpuInstanceProcessEvents(instance_);
	} else {
		const auto start = std::chrono::steady_clock::now();
		wgpuInstanceProcessEvents(instance_);
		const auto elapsed = std::chrono::duration<double, std::milli>(
			std::chrono::steady_clock::now() - start);
		RecordReplayProcessEvents(elapsed.count());
	}
	for (const std::weak_ptr<Device>& entry : devices_) {
		if (const std::shared_ptr<Device> device = entry.lock()) device->StartBuilds();
	}
}

void Bridge::AddDevice(const std::shared_ptr<Device>& device) {
	std::erase_if(devices_, [](const std::weak_ptr<Device>& entry) { return entry.expired(); });
	devices_.push_back(device);
}

std::vector<std::shared_ptr<Device>> Bridge::LiveDevices() const {
	std::vector<std::shared_ptr<Device>> live;
	for (const std::weak_ptr<Device>& entry : devices_) {
		if (std::shared_ptr<Device> device = entry.lock()) live.push_back(std::move(device));
	}
	return live;
}

void Bridge::KeepAlive(std::shared_ptr<void> box) {
	if (!box) return;
	std::lock_guard<std::mutex> lock(boxes_mutex_);
	boxes_.push_back(std::move(box));
}

void Bridge::SetDefer(std::function<bool(const std::function<void()>&)> defer) {
	std::lock_guard<std::mutex> lock(present_mutex_);
	defer_ = std::move(defer);
}

void Bridge::MarkCanvasTextureAcquired(const std::shared_ptr<CanvasContext>& canvas) {
	if (!canvas) return;
	std::lock_guard<std::mutex> lock(present_mutex_);
	pending_present_ = canvas;
}

bool Bridge::HasPendingCanvas() const {
	std::lock_guard<std::mutex> lock(present_mutex_);
	return !pending_present_.expired();
}

void Bridge::SetPresentAfterWork(bool enabled) {
	std::lock_guard<std::mutex> lock(present_mutex_);
	present_after_work_ = enabled;
}

void Bridge::ScheduleCanvasPresent() {
	std::function<bool(const std::function<void()>&)> defer;
	std::function<void()> task;
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		++submit_serial_;
		// Later submits of a frame join its present. A submit with no pending canvas is a timer or
		// proof submit after the frame presented, and has nothing to show.
		if (present_scheduled_) return;
		if (pending_present_.expired()) return;
		present_scheduled_ = true;
		if (!present_task_) {
			std::weak_ptr<Bridge> weak = weak_from_this();
			present_task_ = [weak]() {
				if (std::shared_ptr<Bridge> self = weak.lock()) self->FlushCanvasPresent();
			};
		}
		defer = defer_;
		task = present_task_;
	}
	if (!defer) {
		FlushCanvasPresent();
		return;
	}
	if (!defer(task)) {
		std::lock_guard<std::mutex> lock(present_mutex_);
		present_scheduled_ = false;
	}
}

void Bridge::PresentHeldCanvas() {
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		if (!present_scheduled_ || present_after_work_ || pending_present_.expired()) return;
	}
	FlushCanvasPresent();
}

void Bridge::FlushCanvasPresent() {
	std::shared_ptr<CanvasContext> canvas;
	bool after_work = false;
	uint64_t serial = 0;
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		canvas = pending_present_.lock();
		pending_present_.reset();
		if (!canvas) {
			present_scheduled_ = false;
			return;
		}
		after_work = present_after_work_;
		serial = submit_serial_;
	}
	if (after_work) {
		WaitForWorkAndPresent(std::move(canvas), serial);
		return;
	}
	PresentCanvasNow(std::move(canvas));
}

void Bridge::WaitForWorkAndPresent(std::shared_ptr<CanvasContext> canvas, uint64_t serial) {
	std::shared_ptr<Device> device = canvas ? canvas->device() : nullptr;
	if (!device) {
		PresentCanvasNow(std::move(canvas));
		return;
	}
	std::weak_ptr<Bridge> weak = weak_from_this();
	std::string error;
	device->OnSubmittedWorkDone(
		[weak, canvas, serial](WGPUQueueWorkDoneStatus status, std::string message) {
			std::shared_ptr<Bridge> self = weak.lock();
			if (!self) return;
			if (status != WGPUQueueWorkDoneStatus_Success) {
				self->FailCanvasPresentWait(status, message);
				return;
			}
			uint64_t current = 0;
			{
				std::lock_guard<std::mutex> lock(self->present_mutex_);
				current = self->submit_serial_;
			}
			if (current != serial) {
				self->WaitForWorkAndPresent(canvas, current);
				return;
			}
			std::function<bool(const std::function<void()>&)> defer;
			{
				std::lock_guard<std::mutex> lock(self->present_mutex_);
				defer = self->defer_;
			}
			std::weak_ptr<Bridge> post_weak = weak;
			auto present = [post_weak, canvas]() {
				if (std::shared_ptr<Bridge> target = post_weak.lock())
					target->PresentCanvasNow(canvas);
			};
			if (!defer || !defer(present)) present();
		},
		&error);
	if (!error.empty()) {
		// The page released its device before this picture reached the window, which is its right.
		platform_.Log(error.data(), error.size());
		PresentCanvasNow(std::move(canvas));
	}
}

void Bridge::FailCanvasPresentWait(WGPUQueueWorkDoneStatus status, const std::string& message) {
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		present_scheduled_ = false;
		pending_present_.reset();
	}
	std::string text = "the canvas present could not wait for submitted work, status " +
		std::to_string(static_cast<unsigned>(status));
	if (!message.empty()) text += ": " + message;
	// The GPU work of a scene that closes is cancelled, and its last picture is not needed.
	if (status == WGPUQueueWorkDoneStatus_CallbackCancelled) platform_.Log(text.data(), text.size());
	else platform_.LogFault(text);
}

void Bridge::PresentCanvasNow(std::shared_ptr<CanvasContext> canvas) {
	if (!canvas) return;
	{
		std::lock_guard<std::mutex> lock(present_mutex_);
		present_scheduled_ = false;
		pending_present_.reset();
		++present_frames_;
	}
	std::string error;
	if (!canvas->PresentSurface(&error) && !error.empty()) platform_.LogFault(error);
}

void Bridge::RecordSurfacePresent(bool ok) {
	std::lock_guard<std::mutex> lock(present_mutex_);
	++surface_present_calls_;
	if (!ok) ++surface_present_failures_;
}

uint64_t Bridge::canvas_present_frames() const {
	std::lock_guard<std::mutex> lock(present_mutex_);
	return present_frames_;
}

uint64_t Bridge::canvas_surface_present_calls() const {
	std::lock_guard<std::mutex> lock(present_mutex_);
	return surface_present_calls_;
}

uint64_t Bridge::canvas_surface_present_failures() const {
	std::lock_guard<std::mutex> lock(present_mutex_);
	return surface_present_failures_;
}

void Bridge::SetReplayProfile(bool enabled) {
	{
		std::lock_guard<std::mutex> lock(replay_profile_mutex_);
		replay_profile_ = ReplayProfileStats{};
	}
	replay_profile_enabled_.store(enabled, std::memory_order_release);
}

Bridge::ReplayProfileStats Bridge::ReplayProfile() const {
	std::lock_guard<std::mutex> lock(replay_profile_mutex_);
	return replay_profile_;
}

void Bridge::RecordReplaySubmit(double ms) {
	std::lock_guard<std::mutex> lock(replay_profile_mutex_);
	++replay_profile_.submit_calls;
	replay_profile_.submit_ms += ms;
}

void Bridge::RecordReplayPresent(double ms) {
	std::lock_guard<std::mutex> lock(replay_profile_mutex_);
	++replay_profile_.present_calls;
	replay_profile_.present_ms += ms;
}

void Bridge::RecordReplayProcessEvents(double ms) {
	std::lock_guard<std::mutex> lock(replay_profile_mutex_);
	++replay_profile_.process_events_calls;
	replay_profile_.process_events_ms += ms;
}

uint64_t Bridge::WindowGeneration() const { return platform_.SurfaceGeneration(); }

uint64_t Bridge::WindowId() const {
	const SurfaceHandle handle = platform_.NativeSurfaceHandle();
	if (handle.kind != SurfaceHandleKind::NativeWindow) return 0;
	return static_cast<uint64_t>(reinterpret_cast<uintptr_t>(handle.pointer));
}

WGPUSurface Bridge::CreateSurface() {
	return instance_ == nullptr ? nullptr : platform_.CreateDawnSurface(instance_);
}

void Bridge::ReleaseSurface(WGPUSurface surface) { wgpuSurfaceRelease(surface); }

bool Bridge::FreesImagesInUse() const { return platform_.FreesWindowImagesInUse(); }

WorkMark Bridge::MarkWork(const DeviceReference& device) {
	auto mark = std::make_shared<WorkEnd>();
	WGPUQueueWorkDoneCallbackInfo callback = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowSpontaneous;
	callback.callback = &QueueWorkDoneCallback;
	callback.userdata1 = new QueueWorkDoneRequest{
		[mark](WGPUQueueWorkDoneStatus, std::string) {
			mark->reached = true;
			mark->cleaned = device_cleans;
		}};
	WGPUQueue queue = wgpuDeviceGetQueue(device.get());
	wgpuQueueOnSubmittedWorkDone(queue, callback);
	wgpuQueueRelease(queue);
	return mark;
}

WorkMark Bridge::SubmitMark(const DeviceReference& device) {
	// The empty submission lets a device that draws nothing more, such as a paused app's, destroy what
	// was released.
	WGPUQueue queue = wgpuDeviceGetQueue(device.get());
	SubmitToQueue(queue, 0, nullptr);
	wgpuQueueRelease(queue);
	WorkMark mark = MarkWork(device);
	// Work that is over by now ended inside the submission, which cleans too. A lost device ends its
	// work at once and has nothing left to destroy.
	mark->cleaned = mark->reached;
	return mark;
}

PreviousRelease Bridge::WaitForPreviousRelease(uint64_t window) {
	return HeldSurfaceWindows().Wait(
		window, std::chrono::duration_cast<std::chrono::milliseconds>(kHeldSurfaceWait),
		kHeldSurfacePoll, [this] { return EndRequested(); });
}

bool Bridge::DeviceCanTick(const DeviceReference& device) const {
	for (const std::weak_ptr<Device>& entry : devices_) {
		if (const std::shared_ptr<Device> live = entry.lock(); live && live->handle() == device.get())
			return live->CanTick();
	}
	return false;
}

bool Bridge::WaitForWork(
	const DeviceReference& device, const WorkMark& mark, std::chrono::milliseconds limit) {
	return WaitForWorkLoop(
		limit, kWorkPollInterval, [] { return std::chrono::steady_clock::now(); },
		[&] { return mark->reached; }, [&] { return must_end_ && must_end_(); },
		[&] { return DeviceCanTick(device); },
		[&] { TickDevice(device.get()); });
}

void Bridge::RequestAdapter(
	const AdapterOptions& options,
	std::function<void(std::shared_ptr<Adapter>, std::string)> done) {
	if (instance_ == nullptr) {
		if (done) done(nullptr, "the WebGPU bridge is not initialized");
		return;
	}
	WGPURequestAdapterOptions adapter_options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
	adapter_options.featureLevel = options.feature_level;
	adapter_options.powerPreference = options.power_preference;
	adapter_options.compatibleSurface = window_surface_.Ensure();
	if (adapter_options.compatibleSurface == nullptr) {
		if (window_surface_.previousReleaseTimedOut()) {
			if (done) done(nullptr, HeldSurfaceMessage());
			return;
		}
		if (window_surface_.previousReleaseStopped()) {
			if (done) done(nullptr, "the window is closing");
			return;
		}
		if (!window_surface_.releasing() &&
			platform_.NativeSurfaceHandle().kind != SurfaceHandleKind::None) {
			if (done) done(nullptr, "cannot create a Dawn surface for the platform's native window");
			return;
		}
	}
	const char* const disabled_toggles[] = {"vulkan_use_dynamic_rendering"};
	WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;
	toggles.disabledToggleCount = std::size(disabled_toggles);
	toggles.disabledToggles = disabled_toggles;
	if (options.fixed_passes) adapter_options.nextInChain = &toggles.chain;
	WGPURequestAdapterCallbackInfo callback = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &RequestAdapterCallback;
	auto* request = new AdapterRequest{shared_from_this(), options, std::move(done)};
	callback.userdata1 = request;
	wgpuInstanceRequestAdapter(instance_, &adapter_options, callback);
}

Adapter::Adapter(
	std::shared_ptr<Bridge> bridge, WGPUAdapter handle, AdapterInfoData info,
	std::vector<WGPUFeatureName> features, WGPULimits limits,
	CompatibilityLimits compatibility_limits, WGPUFeatureLevel feature_level)
	: bridge_(std::move(bridge)), handle_(handle), info_(std::move(info)),
	  features_(std::move(features)), limits_(limits),
	  compatibility_limits_(compatibility_limits), feature_level_(feature_level) {}

Adapter::~Adapter() {
	if (handle_ != nullptr) {
		wgpuAdapterRelease(handle_);
		handle_ = nullptr;
	}
}

bool Adapter::HasFeature(WGPUFeatureName feature) const {
	for (WGPUFeatureName entry : features_) {
		if (entry == feature) return true;
	}
	return false;
}

namespace {

void AddFeatureUnique(std::vector<WGPUFeatureName>* features, WGPUFeatureName feature) {
	for (WGPUFeatureName existing : *features) {
		if (existing == feature) return;
	}
	features->push_back(feature);
}

std::vector<WGPUFeatureName> EffectiveDeviceFeatures(
	const std::vector<WGPUFeatureName>& requested, WGPUFeatureLevel feature_level) {
	std::vector<WGPUFeatureName> features;
	for (WGPUFeatureName feature : requested) AddFeatureUnique(&features, feature);
	if (feature_level == WGPUFeatureLevel_Core) {
		AddFeatureUnique(&features, WGPUFeatureName_CoreFeaturesAndLimits);
	}
	for (size_t i = 0; i < features.size(); ++i) {
		switch (features[i]) {
		case WGPUFeatureName_TextureFormatsTier2:
			AddFeatureUnique(&features, WGPUFeatureName_TextureFormatsTier1);
			break;
		case WGPUFeatureName_TextureFormatsTier1:
			AddFeatureUnique(&features, WGPUFeatureName_RG11B10UfloatRenderable);
			break;
		case WGPUFeatureName_TextureCompressionBCSliced3D:
			AddFeatureUnique(&features, WGPUFeatureName_TextureCompressionBC);
			break;
		case WGPUFeatureName_TextureCompressionASTCSliced3D:
			AddFeatureUnique(&features, WGPUFeatureName_TextureCompressionASTC);
			break;
		case WGPUFeatureName_SubgroupSizeControl:
			AddFeatureUnique(&features, WGPUFeatureName_Subgroups);
			break;
		default:
			break;
		}
	}
	return features;
}

} // namespace

void Adapter::RequestDevice(
	const DeviceRequestOptions& options,
	std::function<void(std::shared_ptr<Device>, std::string)> done) {
	if (handle_ == nullptr) {
		if (done) done(nullptr, "the adapter is released");
		return;
	}
	for (WGPUFeatureName feature : options.required_features) {
		if (!HasFeature(feature)) {
			if (done) {
				done(nullptr, "the adapter does not support the requested feature");
			}
			return;
		}
	}
	std::vector<WGPUFeatureName> device_features =
		EffectiveDeviceFeatures(options.required_features, feature_level_);
	auto callback_box = std::make_shared<DeviceCallbacks>();
	if (bridge_) bridge_->KeepAlive(callback_box);
	WGPUUncapturedErrorCallbackInfo error_callback = WGPU_UNCAPTURED_ERROR_CALLBACK_INFO_INIT;
	error_callback.callback = &UncapturedErrorCallback;
	error_callback.userdata1 = callback_box.get();
	WGPUDeviceLostCallbackInfo lost_callback = WGPU_DEVICE_LOST_CALLBACK_INFO_INIT;
	lost_callback.mode = WGPUCallbackMode_AllowProcessEvents;
	lost_callback.callback = &DeviceLostCallback;
	lost_callback.userdata1 = callback_box.get();
	WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
	descriptor.requiredFeatureCount = device_features.size();
	descriptor.requiredFeatures =
		device_features.empty() ? nullptr : device_features.data();
	WGPULimits required_limits = options.required_limits;
	WGPUCompatibilityModeLimits required_compatibility = WGPU_COMPATIBILITY_MODE_LIMITS_INIT;
	if (options.has_required_limits) {
		required_compatibility.maxStorageBuffersInVertexStage =
			options.compatibility_limits.max_storage_buffers_in_vertex_stage;
		required_compatibility.maxStorageTexturesInVertexStage =
			options.compatibility_limits.max_storage_textures_in_vertex_stage;
		required_compatibility.maxStorageBuffersInFragmentStage =
			options.compatibility_limits.max_storage_buffers_in_fragment_stage;
		required_compatibility.maxStorageTexturesInFragmentStage =
			options.compatibility_limits.max_storage_textures_in_fragment_stage;
		required_limits.nextInChain = &required_compatibility.chain;
		descriptor.requiredLimits = &required_limits;
	}
	// The strict rule for how pixels rejoin after a shader branch slows heavy pixel shaders on some
	// phones. Chrome's source leaves it off, and engine shaders use no subgroup operations.
	const char* const disabled_toggles[] = {"use_spirv_reconvergence_mode"};
	WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;
	toggles.disabledToggleCount = std::size(disabled_toggles);
	toggles.disabledToggles = disabled_toggles;
	descriptor.nextInChain = &toggles.chain;
	ShaderStore* const store = bridge_ ? bridge_->shader_store() : nullptr;
	callback_box->reader = store != nullptr ? store->AddDevice() : nullptr;
	WGPUDawnCacheDeviceDescriptor kept = WGPU_DAWN_CACHE_DEVICE_DESCRIPTOR_INIT;
	if (callback_box->reader != nullptr) {
		static const std::string owner = "null3d";
		kept.isolationKey = ToStringView(owner);
		kept.dawnLoadCacheDataCallbackInfo.callback = &LoadShaderPiece;
		kept.dawnLoadCacheDataCallbackInfo.userdata1 = callback_box->reader;
		kept.dawnStoreCacheDataCallbackInfo.callback = &StoreShaderPiece;
		kept.dawnStoreCacheDataCallbackInfo.userdata1 = callback_box->reader;
		toggles.chain.next = &kept.chain;
	}
	descriptor.uncapturedErrorCallbackInfo = error_callback;
	descriptor.deviceLostCallbackInfo = lost_callback;
	WGPURequestDeviceCallbackInfo callback = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &RequestDeviceCallback;
	auto* request = new DeviceRequest{
		shared_from_this(), bridge_, callback_box, std::move(device_features), std::move(done)};
	callback.userdata1 = request;
	wgpuAdapterRequestDevice(handle_, &descriptor, callback);
}

Device::Device(
	std::shared_ptr<Bridge> bridge, std::shared_ptr<Adapter> adapter, WGPUDevice handle,
	std::vector<WGPUFeatureName> features, WGPULimits limits,
	CompatibilityLimits compatibility_limits, std::shared_ptr<void> box, ShaderStore::Reader* reader)
	: bridge_(std::move(bridge)), adapter_(std::move(adapter)), handle_(handle),
	  features_(std::move(features)), limits_(limits),
	  compatibility_limits_(compatibility_limits), box_(std::move(box)), reader_(reader),
	  work_done_(std::make_shared<QueueWorkDoneChannel>()) {
	if (bridge_) bridge_->KeepAlive(work_done_);
	if (handle_ != nullptr) queue_ = wgpuDeviceGetQueue(handle_);
}

Device::~Device() {
	if (work_done_) work_done_->SetHandler({});
	if (queue_ != nullptr) {
		wgpuQueueRelease(queue_);
		queue_ = nullptr;
	}
	if (handle_ != nullptr) {
		WGPUDevice handle = std::exchange(handle_, nullptr);
		// A destroyed device has already had its one destroy (on the script thread or by the reaper);
		// its reference alone goes here. Only a device that still lives goes to the reaper to end.
		if (!destroyed_ && (destroy_pending_ || builds_.running() > 0)) {
			// The device still has builds in work: the reaper ends it once the script context is gone.
			if (auto bridge = bridge_) {
				bridge->RetireEndingHandle(handle);
			} else {
				wgpuDeviceDestroy(handle);
				wgpuDeviceRelease(handle);
			}
		} else {
			wgpuDeviceRelease(handle);
		}
	}
}

WGPUQueue Device::queue() const {
	return queue_;
}

bool Device::HasFeature(WGPUFeatureName feature) const {
	for (WGPUFeatureName entry : features_) {
		if (entry == feature) return true;
	}
	return false;
}

void Device::SetLostHandler(LostHandler handler) {
	std::lock_guard<std::mutex> lock(handler_mutex_);
	lost_handler_ = std::move(handler);
}

void Device::SetErrorHandler(ErrorHandler handler) {
	std::lock_guard<std::mutex> lock(handler_mutex_);
	error_handler_ = std::move(handler);
}

void Device::NotifyLost(WGPUDeviceLostReason reason, const std::string& message) {
	// A lost device may already sit in the library's disconnect path, so no wait of this host ticks it.
	lost_.store(true, std::memory_order_release);
	// The reaper may report the end of a silenced device on its own thread. It touches no build queue
	// and calls no handler.
	if (silenced_.load(std::memory_order_acquire)) return;
	const bool read_old = reason == WGPUDeviceLostReason_Unknown && reader_ != nullptr &&
		reader_->read_old.load(std::memory_order_acquire);
	builds_.Lose();
	StartBuilds();
	LostHandler handler;
	{
		std::lock_guard<std::mutex> lock(handler_mutex_);
		handler = lost_handler_;
	}
	if (handler) handler(reason, message, read_old);
}

void Device::NotifyError(WGPUErrorType type, const std::string& message) {
	if (silenced_.load(std::memory_order_acquire)) return;
	NoteError(type, message);
	ErrorHandler handler;
	{
		std::lock_guard<std::mutex> lock(handler_mutex_);
		handler = error_handler_;
	}
	if (handler) handler(type, message);
}

void Device::PipelineBuildEnds(
	WGPUCreatePipelineAsyncStatus status, const std::string& message, uint64_t pipeline) {
	if (bridge_) bridge_->PipelineBuildEnds();
	if (reader_ == nullptr) return;
	if (status == WGPUCreatePipelineAsyncStatus_Success) reader_->store->PipelineBuilt(reader_, pipeline);
	// Dawn gives the same status for a lost GPU and for a lack of memory.
	else if (ShaderStore::IsRefusal(message)) PipelineRefused(pipeline);
}

void Device::NoteError(WGPUErrorType type, const std::string& message) {
	if (reader_ == nullptr || type != WGPUErrorType_Internal || !ShaderStore::IsRefusal(message)) return;
	if (makes_pipeline_) pipeline_refused_ = true;
	else PipelineRefused(ShaderStore::NumberOf(message));
}

void Device::CountPass(uint64_t pixels) {
	if (reader_ != nullptr) reader_->Draws(pixels);
}

void Device::PipelineRefused(uint64_t pipeline) {
	if (reader_ == nullptr || handle_ == nullptr || !reader_->store->PipelineRefused(reader_, pipeline)) return;
	wgpuDeviceForceLoss(
		handle_, WGPUDeviceLostReason_Unknown,
		ToStringView("the driver refused a pipeline after it had read shaders of an earlier start"));
}

void Device::WatchPicture() {
	if (reader_ == nullptr) return;
	reader_->PictureEnds();
	int64_t handed_over_ms = 0;
	if (!reader_->store->WantsPicture(&handed_over_ms)) return;
	// A buffer that the GPU writes behind the picture. Its mapping fails when the GPU is lost, where the
	// queue reports the end of its work as a success.
	WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;
	descriptor.size = 4;
	descriptor.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
	const WGPUBuffer buffer = wgpuDeviceCreateBuffer(handle_, &descriptor);
	const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(handle_, nullptr);
	wgpuCommandEncoderClearBuffer(encoder, buffer, 0, descriptor.size);
	const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, nullptr);
	SubmitToQueue(queue_, 1, &commands);
	wgpuCommandBufferRelease(commands);
	wgpuCommandEncoderRelease(encoder);
	WGPUBufferMapCallbackInfo callback = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &PictureProofCallback;
	callback.userdata1 = new PictureProof{reader_, handed_over_ms, buffer};
	wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, descriptor.size, callback);
}

void Device::Destroy() {
	if (destroyed_ || destroy_pending_) return;
	if (handle_ == nullptr) {
		destroyed_ = true;
		return;
	}
	if (builds_.running() == 0 && builds_.waiting() == 0) {
		destroyed_ = true;
		wgpuDeviceDestroy(handle_);
		NotifyLost(WGPUDeviceLostReason_Destroyed, "Device was destroyed.");
		return;
	}
	// The device must not hold the script for the builds that it has begun. It becomes lost at once,
	// so the builds still waiting get the answer that the library gives on a lost device: success with
	// an invalid pipeline, at once and with no compile. The end waits for the handed builds to answer,
	// and runs after the last answer was delivered.
	destroy_pending_ = true;
	wgpuDeviceForceLoss(
		handle_, WGPUDeviceLostReason_Destroyed, ToStringView("Device was destroyed."));
	NotifyLost(WGPUDeviceLostReason_Destroyed, "Device was destroyed.");
}

void Device::BuildAnswered() {
	builds_.Answered();
}

void Device::AfterBuildAnswer() {
	if (!destroy_pending_ || destroyed_) return;
	if (builds_.running() != 0) return;
	destroy_pending_ = false;
	destroyed_ = true;
	if (handle_ != nullptr) wgpuDeviceDestroy(handle_);
}

void Device::EndOnReaper() {
	destroy_pending_ = false;
	if (destroyed_ || handle_ == nullptr) {
		destroyed_ = true;
		return;
	}
	destroyed_ = true;
	wgpuDeviceDestroy(handle_);
}

void Device::Silence() {
	silenced_.store(true, std::memory_order_release);
	uploads_.Clear();
	builds_.Drop();
	SetLostHandler({});
	SetErrorHandler({});
	SetWorkDoneHandler({});
	held_by_builds_.reset();
}

void Device::AddBuild(std::function<void()> build) {
	if (silenced_.load(std::memory_order_acquire) || destroy_pending_ || destroyed_) return;
	builds_.Add(std::move(build));
	StartBuilds();
}

void Device::StartBuilds() {
	if (silenced_.load(std::memory_order_acquire)) return;
	if (builds_.waiting() == 0) return;
	if (bridge_->BuildsMayStart()) builds_.Start();
	// The last line, because the device can end when it lets go of itself.
	held_by_builds_ = builds_.waiting() > 0 ? shared_from_this() : nullptr;
}

std::shared_ptr<Buffer> Device::CreateBuffer(
	const BufferDescriptor& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (descriptor.size == 0) {
		if (error != nullptr) *error = "buffer size must be positive";
		return nullptr;
	}
	WGPUBufferDescriptor raw = WGPU_BUFFER_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.usage = descriptor.usage;
	raw.size = descriptor.size;
	raw.mappedAtCreation = descriptor.mapped_at_creation ? WGPU_TRUE : WGPU_FALSE;
	WGPUBuffer buffer = wgpuDeviceCreateBuffer(handle_, &raw);
	if (buffer == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateBuffer returned null";
		return nullptr;
	}
	return std::make_shared<Buffer>(shared_from_this(), buffer, descriptor);
}

std::shared_ptr<Texture> Device::CreateTexture(
	const TextureDescriptor& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (descriptor.width == 0 || descriptor.height == 0 ||
		descriptor.depth_or_array_layers == 0) {
		if (error != nullptr) *error = "texture size must be positive";
		return nullptr;
	}
	WGPUTextureDescriptor raw = WGPU_TEXTURE_DESCRIPTOR_INIT;
	WGPUTextureBindingViewDimension binding_dimension = WGPU_TEXTURE_BINDING_VIEW_DIMENSION_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.usage = descriptor.usage;
	raw.dimension = descriptor.dimension;
	raw.size = WGPUExtent3D{descriptor.width, descriptor.height, descriptor.depth_or_array_layers};
	raw.format = descriptor.format;
	raw.mipLevelCount = descriptor.mip_level_count;
	raw.sampleCount = descriptor.sample_count;
	raw.viewFormatCount = descriptor.view_formats.size();
	raw.viewFormats = descriptor.view_formats.empty() ? nullptr : descriptor.view_formats.data();
	if (descriptor.texture_binding_view_dimension) {
		binding_dimension.textureBindingViewDimension = *descriptor.texture_binding_view_dimension;
		raw.nextInChain = &binding_dimension.chain;
	}
	WGPUTexture texture = wgpuDeviceCreateTexture(handle_, &raw);
	if (texture == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateTexture returned null";
		return nullptr;
	}
	return std::make_shared<Texture>(shared_from_this(), texture, descriptor);
}

std::shared_ptr<ShaderModule> Device::CreateShaderModule(
	const std::string& label, const std::string& code, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	const std::string repaired =
		adapter_ ? RepairShaderForMoltenVk(adapter_->info().vendor, code) : code;
	WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
	source.code = ToStringView(repaired);
	WGPUShaderModuleDescriptor raw = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
	raw.label = ToStringView(label);
	raw.nextInChain = &source.chain;
	WGPUShaderModule module = wgpuDeviceCreateShaderModule(handle_, &raw);
	if (module == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateShaderModule returned null";
		return nullptr;
	}
	return std::make_shared<ShaderModule>(
		shared_from_this(), module, label, reader_ ? ShaderStore::NumberOf(code) : 0);
}

// Dawn reports a refusal before its call returns, unless an error scope is open.
template <typename Make> auto Device::MakePipeline(uint64_t pipeline, const Make& make) {
	if (reader_ == nullptr) return make();
	makes_pipeline_ = true;
	pipeline_refused_ = false;
	const auto made = make();
	makes_pipeline_ = false;
	if (pipeline_refused_) PipelineRefused(pipeline);
	else if (open_error_scopes_ == 0) reader_->store->PipelineBuilt(reader_, pipeline);
	return made;
}

std::shared_ptr<RenderPipeline> Device::CreateRenderPipeline(
	const RenderPipelineDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (!descriptor.vertex_module) {
		if (error != nullptr) *error = "a render pipeline needs a vertex shader module";
		return nullptr;
	}
	PipelineStorage storage;
	FillPipelineStorage(descriptor, &storage);
	WGPURenderPipeline pipeline = MakePipeline(reader_ ? PipelineNumber(descriptor) : 0, [&] {
		return wgpuDeviceCreateRenderPipeline(handle_, &storage.descriptor);
	});
	if (pipeline == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateRenderPipeline returned null";
		return nullptr;
	}
	return std::make_shared<RenderPipeline>(shared_from_this(), pipeline, descriptor.label);
}

void Device::CreateRenderPipelineAsync(
	const RenderPipelineDesc& descriptor,
	std::function<void(
		std::shared_ptr<RenderPipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
		done) {
	if (handle_ == nullptr || destroy_pending_ || destroyed_ || !descriptor.vertex_module) {
		if (done) {
			done(
				nullptr, WGPUCreatePipelineAsyncStatus_ValidationError,
				(handle_ == nullptr || destroy_pending_ || destroyed_)
					? "the device is released"
					: "a render pipeline needs a vertex shader module");
		}
		return;
	}
	auto storage = std::make_shared<PipelineStorage>();
	FillPipelineStorage(descriptor, storage.get());
	const uint64_t number = reader_ ? PipelineNumber(descriptor) : 0;
	AddBuild([this, storage, number, done = std::move(done)] {
		WGPUCreateRenderPipelineAsyncCallbackInfo callback =
			WGPU_CREATE_RENDER_PIPELINE_ASYNC_CALLBACK_INFO_INIT;
		callback.mode = WGPUCallbackMode_AllowProcessEvents;
		callback.callback = &RenderPipelineCallback;
		auto* request = new PipelineRequest{shared_from_this(), storage, done, number};
		if (bridge_) bridge_->PipelineBuildBegins();
		callback.userdata1 = request;
		wgpuDeviceCreateRenderPipelineAsync(handle_, &storage->descriptor, callback);
	});
}

bool Device::QueueWorkAllowed() const {
	if (handle_ == nullptr || queue_ == nullptr || destroyed_ || destroy_pending_ || silenced_)
		return false;
	if (bridge_ && !bridge_->BuildsMayStart()) return false;
	return true;
}

bool Device::ReserveQueueWork(size_t bytes, bool submit) {
	return uploads_.Reserve(
		bytes, submit, [this] { return QueueWorkAllowed(); },
		[this] { return bridge_ && bridge_->EndRequested(); },
		[this](const WorkMark& mark) {
			const DeviceReference reference = RetainDeviceReference(handle_);
			return bridge_ && bridge_->WaitForWork(reference, mark, kBatchWait);
		});
}

WorkMark Device::NoteQueueWork(size_t bytes, bool submit) {
	if (!bridge_) return nullptr;
	return uploads_.Note(
		bytes, submit, QueueWorkAllowed(), bridge_->EndRequested(),
		[this] { return bridge_->MarkWork(RetainDeviceReference(handle_)); });
}

void Device::WaitAfterLargeWrite(const WorkMark& mark, size_t bytes) {
	if (!bridge_) return;
	uploads_.WaitAfterLarge(
		mark, bytes, QueueWorkAllowed(),
		[this](const WorkMark& waited) {
			const DeviceReference reference = RetainDeviceReference(handle_);
			return bridge_->WaitForWork(reference, waited, kBatchWait);
		});
}

void Device::WriteBuffer(
	const std::shared_ptr<Buffer>& buffer, uint64_t buffer_offset, const uint8_t* data,
	size_t size, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the buffer is not valid";
		return;
	}
	if (buffer_offset > buffer->size() || size > buffer->size() - buffer_offset) {
		if (error != nullptr) *error = "the write is outside the buffer";
		return;
	}
	if (!ReserveQueueWork(size, false)) return;
	wgpuQueueWriteBuffer(queue_, buffer->handle(), buffer_offset, data, size);
	WaitAfterLargeWrite(NoteQueueWork(size, false), size);
}

std::shared_ptr<BindGroupLayout> Device::CreateBindGroupLayout(
	const BindGroupLayoutDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	std::vector<WGPUBindGroupLayoutEntry> entries;
	entries.reserve(descriptor.entries.size());
	for (const BindGroupLayoutEntryDesc& source : descriptor.entries) {
		WGPUBindGroupLayoutEntry entry = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
		entry.binding = source.binding;
		entry.visibility = source.visibility;
		entry.bindingArraySize = source.binding_array_size;
		if (source.has_buffer) entry.buffer = source.buffer;
		if (source.has_sampler) entry.sampler = source.sampler;
		if (source.has_texture) entry.texture = source.texture;
		if (source.has_storage_texture) entry.storageTexture = source.storage_texture;
		entries.push_back(entry);
	}
	WGPUBindGroupLayoutDescriptor raw = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.entryCount = entries.size();
	raw.entries = entries.empty() ? nullptr : entries.data();
	WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(handle_, &raw);
	if (layout == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateBindGroupLayout returned null";
		return nullptr;
	}
	return std::make_shared<BindGroupLayout>(shared_from_this(), layout, descriptor.label);
}

std::shared_ptr<PipelineLayout> Device::CreatePipelineLayout(
	const PipelineLayoutDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	std::vector<WGPUBindGroupLayout> layouts;
	layouts.reserve(descriptor.layouts.size());
	for (const auto& layout : descriptor.layouts) {
		if (!layout || layout->handle() == nullptr) {
			if (error != nullptr) *error = "a pipeline layout needs bind group layouts";
			return nullptr;
		}
		layouts.push_back(layout->handle());
	}
	WGPUPipelineLayoutDescriptor raw = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.bindGroupLayoutCount = layouts.size();
	raw.bindGroupLayouts = layouts.empty() ? nullptr : layouts.data();
	WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(handle_, &raw);
	if (layout == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreatePipelineLayout returned null";
		return nullptr;
	}
	return std::make_shared<PipelineLayout>(
		shared_from_this(), layout, descriptor.label, descriptor.layouts);
}

std::shared_ptr<Sampler> Device::CreateSampler(
	const SamplerDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	WGPUSamplerDescriptor raw = WGPU_SAMPLER_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.addressModeU = descriptor.address_mode_u;
	raw.addressModeV = descriptor.address_mode_v;
	raw.addressModeW = descriptor.address_mode_w;
	raw.magFilter = descriptor.mag_filter;
	raw.minFilter = descriptor.min_filter;
	raw.mipmapFilter = descriptor.mipmap_filter;
	raw.lodMinClamp = descriptor.lod_min_clamp;
	raw.lodMaxClamp = descriptor.lod_max_clamp;
	raw.compare = descriptor.compare;
	raw.maxAnisotropy = descriptor.max_anisotropy;
	WGPUSampler sampler = wgpuDeviceCreateSampler(handle_, &raw);
	if (sampler == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateSampler returned null";
		return nullptr;
	}
	return std::make_shared<Sampler>(shared_from_this(), sampler, descriptor.label);
}

std::shared_ptr<BindGroup> Device::CreateBindGroup(
	const BindGroupDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (!descriptor.layout || descriptor.layout->handle() == nullptr) {
		if (error != nullptr) *error = "a bind group needs a layout";
		return nullptr;
	}
	std::vector<WGPUBindGroupEntry> entries;
	entries.reserve(descriptor.entries.size());
	for (const BindGroupEntryDesc& source : descriptor.entries) {
		WGPUBindGroupEntry entry = WGPU_BIND_GROUP_ENTRY_INIT;
		entry.binding = source.binding;
		switch (source.kind) {
		case BindGroupEntryDesc::ResourceKind::Buffer:
			if (!source.buffer || source.buffer->handle() == nullptr) {
				if (error != nullptr) *error = "a bind group buffer is not valid";
				return nullptr;
			}
			entry.buffer = source.buffer->handle();
			entry.offset = source.offset;
			entry.size = source.size;
			break;
		case BindGroupEntryDesc::ResourceKind::Sampler:
			if (!source.sampler || source.sampler->handle() == nullptr) {
				if (error != nullptr) *error = "a bind group sampler is not valid";
				return nullptr;
			}
			entry.sampler = source.sampler->handle();
			break;
		case BindGroupEntryDesc::ResourceKind::TextureView:
			if (!source.view || source.view->handle() == nullptr) {
				if (error != nullptr) *error = "a bind group texture view is not valid";
				return nullptr;
			}
			entry.textureView = source.view->handle();
			break;
		default:
			if (error != nullptr) *error = "a bind group entry has no resource";
			return nullptr;
		}
		entries.push_back(entry);
	}
	WGPUBindGroupDescriptor raw = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.layout = descriptor.layout->handle();
	raw.entryCount = entries.size();
	raw.entries = entries.empty() ? nullptr : entries.data();
	WGPUBindGroup group = wgpuDeviceCreateBindGroup(handle_, &raw);
	if (group == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateBindGroup returned null";
		return nullptr;
	}
	return std::make_shared<BindGroup>(shared_from_this(), group, descriptor.label);
}

std::shared_ptr<ComputePipeline> Device::CreateComputePipeline(
	const ComputePipelineDesc& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (!descriptor.module) {
		if (error != nullptr) *error = "a compute pipeline needs a shader module";
		return nullptr;
	}
	ComputePipelineStorage storage;
	FillComputePipelineStorage(descriptor, &storage);
	WGPUComputePipeline pipeline = MakePipeline(reader_ ? PipelineNumber(descriptor) : 0, [&] {
		return wgpuDeviceCreateComputePipeline(handle_, &storage.descriptor);
	});
	if (pipeline == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateComputePipeline returned null";
		return nullptr;
	}
	return std::make_shared<ComputePipeline>(shared_from_this(), pipeline, descriptor.label);
}

void Device::CreateComputePipelineAsync(
	const ComputePipelineDesc& descriptor,
	std::function<void(
		std::shared_ptr<ComputePipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
		done) {
	if (handle_ == nullptr || destroy_pending_ || destroyed_ || !descriptor.module) {
		if (done) {
			done(
				nullptr, WGPUCreatePipelineAsyncStatus_ValidationError,
				(handle_ == nullptr || destroy_pending_ || destroyed_)
					? "the device is released"
					: "a compute pipeline needs a shader module");
		}
		return;
	}
	auto storage = std::make_shared<ComputePipelineStorage>();
	FillComputePipelineStorage(descriptor, storage.get());
	const uint64_t number = reader_ ? PipelineNumber(descriptor) : 0;
	AddBuild([this, storage, number, done = std::move(done)] {
		WGPUCreateComputePipelineAsyncCallbackInfo callback =
			WGPU_CREATE_COMPUTE_PIPELINE_ASYNC_CALLBACK_INFO_INIT;
		callback.mode = WGPUCallbackMode_AllowProcessEvents;
		callback.callback = &ComputePipelineCallback;
		auto* request = new ComputePipelineRequest{shared_from_this(), storage, done, number};
		if (bridge_) bridge_->PipelineBuildBegins();
		callback.userdata1 = request;
		wgpuDeviceCreateComputePipelineAsync(handle_, &storage->descriptor, callback);
	});
}

std::shared_ptr<QuerySet> Device::CreateQuerySet(
	const QuerySetDescriptor& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	if (descriptor.type != WGPUQueryType_Timestamp &&
		descriptor.type != WGPUQueryType_Occlusion) {
		if (error != nullptr) *error = "the query set type is not supported";
		return nullptr;
	}
	if (descriptor.count == 0) {
		if (error != nullptr) *error = "a query set needs at least one query";
		return nullptr;
	}
	if (descriptor.type == WGPUQueryType_Timestamp &&
		!HasFeature(WGPUFeatureName_TimestampQuery)) {
		if (error != nullptr) *error = "timestamp query sets need the timestamp-query feature";
		return nullptr;
	}
	WGPUQuerySetDescriptor raw = WGPU_QUERY_SET_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.type = descriptor.type;
	raw.count = descriptor.count;
	WGPUQuerySet set = wgpuDeviceCreateQuerySet(handle_, &raw);
	if (set == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateQuerySet returned null";
		return nullptr;
	}
	return std::make_shared<QuerySet>(shared_from_this(), set, descriptor);
}

void Device::OnSubmittedWorkDone(
	std::function<void(WGPUQueueWorkDoneStatus, std::string)> done, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	WGPUQueueWorkDoneCallbackInfo callback = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &QueueWorkDoneCallback;
	auto* request = new QueueWorkDoneRequest{std::move(done)};
	callback.userdata1 = request;
	wgpuQueueOnSubmittedWorkDone(queue_, callback);
}

void QueueWorkDoneChannel::SetHandler(std::function<void()> handler) {
	std::shared_ptr<std::function<void()>> next;
	if (handler) {
		next = std::make_shared<std::function<void()>>(std::move(handler));
	}
	std::shared_ptr<std::function<void()>> previous;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		previous = std::move(handler_);
		handler_ = std::move(next);
	}
}

bool QueueWorkDoneChannel::HasHandler() const {
	std::lock_guard<std::mutex> lock(mutex_);
	return static_cast<bool>(handler_);
}

void QueueWorkDoneChannel::Notify() {
	std::shared_ptr<std::function<void()>> handler;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		handler = handler_;
	}
	if (handler && *handler) (*handler)();
}

void Device::SetWorkDoneHandler(std::function<void()> handler) {
	if (work_done_) work_done_->SetHandler(std::move(handler));
}

void Device::RequestWorkDoneNotification(std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	if (!work_done_ || !work_done_->HasHandler()) return;
	// AllowProcessEvents callbacks fire only inside Bridge::ProcessEvents, which the event loop
	// calls; the JavaScript handler still checks the loop thread and posts if it differs.
	WGPUQueueWorkDoneCallbackInfo callback = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &QueueWorkDoneChannelCallback;
	callback.userdata1 = work_done_.get();
	wgpuQueueOnSubmittedWorkDone(queue_, callback);
}

std::shared_ptr<CommandEncoder> Device::CreateCommandEncoder(
	const std::string& label, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return nullptr;
	}
	WGPUCommandEncoderDescriptor descriptor = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
	descriptor.label = ToStringView(label);
	WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(handle_, &descriptor);
	if (encoder == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateCommandEncoder returned null";
		return nullptr;
	}
	return std::make_shared<CommandEncoder>(shared_from_this(), encoder, label);
}

void Device::WriteTexture(
	const std::shared_ptr<Texture>& texture, const TexelCopyTextureInfoDesc& destination,
	const uint8_t* data, size_t size, const TexelCopyBufferLayoutDesc& data_layout,
	const Extent3DDesc& write_size, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	if (!texture || texture->handle() == nullptr) {
		if (error != nullptr) *error = "the texture is not valid";
		return;
	}
	WGPUTexelCopyTextureInfo raw_destination = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
	raw_destination.texture = texture->handle();
	raw_destination.mipLevel = destination.mip_level;
	raw_destination.origin = WGPUOrigin3D{
		destination.origin_x, destination.origin_y, destination.origin_z};
	raw_destination.aspect = destination.aspect == WGPUTextureAspect_Undefined
		? WGPUTextureAspect_All
		: destination.aspect;
	WGPUTexelCopyBufferLayout raw_layout = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
	raw_layout.offset = data_layout.offset;
	raw_layout.bytesPerRow = data_layout.bytes_per_row;
	raw_layout.rowsPerImage = data_layout.rows_per_image;
	WGPUExtent3D raw_size = WGPUExtent3D{
		write_size.width, write_size.height, write_size.depth_or_array_layers};
	if (!ReserveQueueWork(size, false)) return;
	wgpuQueueWriteTexture(queue_, &raw_destination, data, size, &raw_layout, &raw_size);
	WaitAfterLargeWrite(NoteQueueWork(size, false), size);
}

void Device::Submit(
	const std::vector<std::shared_ptr<CommandBuffer>>& commands, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	std::vector<WGPUCommandBuffer> handles;
	handles.reserve(commands.size());
	for (const auto& command : commands) {
		if (!command || command->handle() == nullptr) {
			if (error != nullptr) *error = "a submitted command buffer is not valid";
			return;
		}
		handles.push_back(command->handle());
	}
	if (!ReserveQueueWork(0, true)) return;
	SubmitHandles(handles.data(), handles.size(), !commands.empty());
	NoteQueueWork(0, true);
}

void Device::Submit(const std::shared_ptr<CommandBuffer>& command, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || queue_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	if (!command || command->handle() == nullptr) {
		if (error != nullptr) *error = "a submitted command buffer is not valid";
		return;
	}
	const WGPUCommandBuffer handle = command->handle();
	if (!ReserveQueueWork(0, true)) return;
	SubmitHandles(&handle, 1, true);
	NoteQueueWork(0, true);
}

void Device::SubmitHandles(const WGPUCommandBuffer* handles, size_t count, bool any_commands) {
	if (bridge_ && bridge_->replay_profile_enabled()) {
		const auto start = std::chrono::steady_clock::now();
		SubmitToQueue(queue_, count, count == 0 ? nullptr : handles);
		const double elapsed = std::chrono::duration<double, std::milli>(
			std::chrono::steady_clock::now() - start).count();
		bridge_->RecordReplaySubmit(elapsed);
	} else {
		SubmitToQueue(queue_, count, count == 0 ? nullptr : handles);
	}
	if (bridge_ && any_commands) bridge_->ScheduleCanvasPresent();
}

void Device::PushErrorScope(WGPUErrorFilter filter, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	++open_error_scopes_;
	wgpuDevicePushErrorScope(handle_, filter);
}

void Device::PopErrorScope(
	std::function<void(WGPUPopErrorScopeStatus, WGPUErrorType, std::string)> done,
	std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the device is released";
		return;
	}
	WGPUPopErrorScopeCallbackInfo callback = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &PopErrorScopeCallback;
	auto* request = new ErrorScopeRequest{shared_from_this(), std::move(done)};
	callback.userdata1 = request;
	if (open_error_scopes_ > 0) --open_error_scopes_;
	wgpuDevicePopErrorScope(handle_, callback);
}

QuerySet::QuerySet(
	std::shared_ptr<Device> device, WGPUQuerySet handle, const QuerySetDescriptor& descriptor)
	: device_(std::move(device)), handle_(handle), descriptor_(descriptor) {}

QuerySet::~QuerySet() {
	if (handle_ != nullptr) {
		wgpuQuerySetRelease(handle_);
		handle_ = nullptr;
	}
}

void QuerySet::Destroy() {
	if (destroyed_) return;
	if (handle_ != nullptr) wgpuQuerySetDestroy(handle_);
	destroyed_ = true;
}

Buffer::Buffer(
	std::shared_ptr<Device> device, WGPUBuffer handle, const BufferDescriptor& descriptor)
	: device_(std::move(device)), handle_(handle), size_(descriptor.size), usage_(descriptor.usage),
	  label_(descriptor.label), mapped_at_creation_(descriptor.mapped_at_creation),
	  mapped_(descriptor.mapped_at_creation), map_mode_(descriptor.mapped_at_creation
															 ? WGPUMapMode_Write
															 : WGPUMapMode_None),
	  map_size_(descriptor.mapped_at_creation ? descriptor.size : 0) {}

Buffer::~Buffer() {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	if (handle_ != nullptr) {
		if (mapped_) wgpuBufferUnmap(handle_);
		wgpuBufferRelease(handle_);
		handle_ = nullptr;
	}
}

bool Buffer::destroyed() const {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	return destroyed_;
}

bool Buffer::mapped() const {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	return mapped_;
}

bool Buffer::mapped_for_write() const {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	return mapped_ && map_mode_ == WGPUMapMode_Write;
}

bool Buffer::ValidateMapRequest(
	WGPUMapMode mode, uint64_t offset, uint64_t size, std::string* error) const {
	if (handle_ == nullptr || destroyed_) {
		if (error != nullptr) *error = "the buffer is destroyed";
		return false;
	}
	if (mapped_ || mapping_) {
		if (error != nullptr) *error = "the buffer is already mapped or mapping";
		return false;
	}
	if (mode != WGPUMapMode_Read && mode != WGPUMapMode_Write) {
		if (error != nullptr) *error = "the map mode is not read or write";
		return false;
	}
	if (mode == WGPUMapMode_Read && (usage_ & WGPUMapMode_Read) == 0) {
		if (error != nullptr) *error = "the buffer was not created with MAP_READ";
		return false;
	}
	if (mode == WGPUMapMode_Write && (usage_ & WGPUMapMode_Write) == 0) {
		if (error != nullptr) *error = "the buffer was not created with MAP_WRITE";
		return false;
	}
	if (offset % 8 != 0) {
		if (error != nullptr) *error = "the map offset must be a multiple of 8";
		return false;
	}
	if (size % 4 != 0) {
		if (error != nullptr) *error = "the map size must be a multiple of 4";
		return false;
	}
	if (size == 0) {
		if (error != nullptr) *error = "the mapped range is empty";
		return false;
	}
	if (offset > size_ || size > size_ - offset) {
		if (error != nullptr) *error = "the mapped range is outside the buffer";
		return false;
	}
	return true;
}

void Buffer::MapAsync(
	WGPUMapMode mode, uint64_t offset, uint64_t size,
	std::function<void(WGPUMapAsyncStatus, std::string)> done, std::string* error) {
	if (error != nullptr) error->clear();
	auto pending = std::make_shared<PendingBufferMap>();
	pending->done = std::move(done);
	WGPUBuffer handle = nullptr;
	{
		std::lock_guard<std::mutex> lock(mapping_mutex_);
		if (!ValidateMapRequest(mode, offset, size, error)) return;
		mapping_ = true;
		map_mode_ = mode;
		map_offset_ = offset;
		map_size_ = size;
		read_shadow_.clear();
		mapped_ranges_.clear();
		pending_map_ = pending;
		handle = handle_;
	}
	WGPUBufferMapCallbackInfo callback = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowProcessEvents;
	callback.callback = &BufferMapCallback;
	auto* request = new MapRequest{shared_from_this(), pending};
	callback.userdata1 = request;
	wgpuBufferMapAsync(
		handle, mode, static_cast<size_t>(offset), static_cast<size_t>(size), callback);
}

bool Buffer::CheckMappedRange(uint64_t offset, uint64_t size, std::string* error) {
	if (error != nullptr) error->clear();
	if (!mapped_ || handle_ == nullptr) {
		if (error != nullptr) *error = "the buffer is not mapped";
		return false;
	}
	if (offset % 8 != 0) {
		if (error != nullptr) *error = "the mapped range offset must be a multiple of 8";
		return false;
	}
	if (size % 4 != 0) {
		if (error != nullptr) *error = "the mapped range size must be a multiple of 4";
		return false;
	}
	if (offset < map_offset_ || offset > size_ || size > size_ - offset ||
		offset + size > map_offset_ + map_size_) {
		if (error != nullptr) *error = "the mapped range is outside the mapping";
		return false;
	}
	uint64_t end = offset + size;
	for (const MappedRangeRecord& existing : mapped_ranges_) {
		const uint64_t existing_end = existing.offset + existing.size;
		if (offset < existing_end && existing.offset < end) {
			if (error != nullptr) *error = "the mapped range overlaps another range";
			return false;
		}
	}
	return true;
}

const void* Buffer::MappedConstRange(uint64_t offset, uint64_t size, std::string* error) {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	if (!CheckMappedRange(offset, size, error)) return nullptr;
	const void* pointer = nullptr;
	if (map_mode_ == WGPUMapMode_Read) {
		if (read_shadow_.size() < map_size_ || offset < map_offset_) {
			if (error != nullptr) *error = "the mapped range is unavailable";
			return nullptr;
		}
		pointer = read_shadow_.data() + (offset - map_offset_);
	} else {
		pointer = wgpuBufferGetConstMappedRange(
			handle_, static_cast<size_t>(offset), static_cast<size_t>(size));
	}
	if (pointer == nullptr) {
		if (error != nullptr) *error = "the mapped range is unavailable";
		return nullptr;
	}
	mapped_ranges_.push_back(MappedRangeRecord{offset, size});
	return pointer;
}

void* Buffer::MappedRange(uint64_t offset, uint64_t size, std::string* error) {
	std::lock_guard<std::mutex> lock(mapping_mutex_);
	if (!CheckMappedRange(offset, size, error)) return nullptr;
	void* pointer = wgpuBufferGetMappedRange(
		handle_, static_cast<size_t>(offset), static_cast<size_t>(size));
	if (pointer == nullptr) {
		if (error != nullptr) *error = "the mapped range is unavailable";
		return nullptr;
	}
	mapped_ranges_.push_back(MappedRangeRecord{offset, size});
	return pointer;
}

void Buffer::MapAsyncComplete(
	const std::shared_ptr<PendingBufferMap>& pending, WGPUMapAsyncStatus status,
	std::string message) {
	bool accepted = false;
	{
		std::lock_guard<std::mutex> lock(mapping_mutex_);
		if (pending_map_ == pending) {
			accepted = true;
			pending_map_.reset();
			mapping_ = false;
			bool ok = status == WGPUMapAsyncStatus_Success && !destroyed_ && handle_ != nullptr;
			if (ok && map_mode_ == WGPUMapMode_Read) {
				const void* mapped = wgpuBufferGetConstMappedRange(
					handle_, static_cast<size_t>(map_offset_),
					static_cast<size_t>(map_size_));
				if (mapped == nullptr) {
					ok = false;
					status = WGPUMapAsyncStatus_Error;
					if (message.empty()) message = "the mapped range is unavailable";
				} else {
					read_shadow_.resize(static_cast<size_t>(map_size_));
					std::memcpy(read_shadow_.data(), mapped, static_cast<size_t>(map_size_));
				}
			}
			mapped_ = ok;
			if (!mapped_) {
				map_mode_ = WGPUMapMode_None;
				map_offset_ = 0;
				map_size_ = 0;
				read_shadow_.clear();
				mapped_ranges_.clear();
			}
		}
	}
	if (accepted && pending) pending->Finish(status, std::move(message));
}

void Buffer::Unmap() {
	std::shared_ptr<PendingBufferMap> pending;
	WGPUBuffer handle = nullptr;
	bool was_mapped = false;
	{
		std::lock_guard<std::mutex> lock(mapping_mutex_);
		pending = std::move(pending_map_);
		pending_map_.reset();
		was_mapped = mapped_;
		handle = handle_;
		mapped_ = false;
		mapping_ = false;
		map_mode_ = WGPUMapMode_None;
		map_offset_ = 0;
		map_size_ = 0;
		read_shadow_.clear();
		mapped_ranges_.clear();
	}
	if (handle != nullptr && (was_mapped || pending)) wgpuBufferUnmap(handle);
	if (pending) pending->Finish(WGPUMapAsyncStatus_Aborted, "the map was aborted");
}

void Buffer::Destroy() {
	std::shared_ptr<PendingBufferMap> pending;
	WGPUBuffer handle = nullptr;
	bool was_mapped = false;
	{
		std::lock_guard<std::mutex> lock(mapping_mutex_);
		pending = std::move(pending_map_);
		pending_map_.reset();
		was_mapped = mapped_;
		handle = handle_;
		destroyed_ = true;
		mapped_ = false;
		mapping_ = false;
		map_mode_ = WGPUMapMode_None;
		map_offset_ = 0;
		map_size_ = 0;
		read_shadow_.clear();
		mapped_ranges_.clear();
	}
	if (handle != nullptr) {
		if (was_mapped || pending) wgpuBufferUnmap(handle);
		wgpuBufferDestroy(handle);
	}
	if (pending) pending->Finish(WGPUMapAsyncStatus_Aborted, "the buffer was destroyed");
}

Texture::Texture(
	std::shared_ptr<Device> device, WGPUTexture handle, const TextureDescriptor& descriptor)
	: device_(std::move(device)), handle_(handle), descriptor_(descriptor) {}

Texture::~Texture() {
	if (handle_ != nullptr) {
		wgpuTextureRelease(handle_);
		handle_ = nullptr;
	}
}

std::shared_ptr<TextureView> Texture::CreateView(
	const TextureViewDescriptor& descriptor, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || destroyed_) {
		if (error != nullptr) *error = "the texture is destroyed";
		return nullptr;
	}
	WGPUTextureViewDescriptor raw = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.format = descriptor.format.value_or(WGPUTextureFormat_Undefined);
	raw.dimension = descriptor.dimension.value_or(WGPUTextureViewDimension_Undefined);
	raw.baseMipLevel = descriptor.base_mip_level;
	raw.mipLevelCount = descriptor.mip_level_count.value_or(WGPU_MIP_LEVEL_COUNT_UNDEFINED);
	raw.baseArrayLayer = descriptor.base_array_layer;
	raw.arrayLayerCount =
		descriptor.array_layer_count.value_or(WGPU_ARRAY_LAYER_COUNT_UNDEFINED);
	raw.aspect = descriptor.aspect;
	raw.usage = descriptor.usage.value_or(WGPUTextureUsage_None);
	WGPUTextureView view = wgpuTextureCreateView(handle_, &raw);
	if (view == nullptr) {
		if (error != nullptr) *error = "wgpuTextureCreateView returned null";
		return nullptr;
	}
	return std::make_shared<TextureView>(shared_from_this(), view, descriptor.base_mip_level);
}

void Texture::Destroy() {
	if (handle_ != nullptr) wgpuTextureDestroy(handle_);
	destroyed_ = true;
}

TextureView::TextureView(
	std::shared_ptr<Texture> texture, WGPUTextureView handle, uint32_t base_mip_level)
	: texture_(std::move(texture)), handle_(handle),
	  pixels_(uint64_t{std::max(1u, texture_->width() >> base_mip_level)} *
		  std::max(1u, texture_->height() >> base_mip_level)) {}

TextureView::~TextureView() {
	if (handle_ != nullptr) {
		wgpuTextureViewRelease(handle_);
		handle_ = nullptr;
	}
}

namespace {

TextureDescriptor CanvasTextureDescriptor(const CanvasConfiguration& configuration) {
	TextureDescriptor descriptor;
	descriptor.label = "canvas texture";
	descriptor.width = configuration.width;
	descriptor.height = configuration.height;
	descriptor.depth_or_array_layers = 1;
	descriptor.format = configuration.format;
	descriptor.usage = configuration.usage;
	descriptor.sample_count = 1;
	descriptor.mip_level_count = 1;
	descriptor.dimension = WGPUTextureDimension_2D;
	descriptor.view_formats = configuration.view_formats;
	return descriptor;
}

// True when both configurations ask for the same images from the same device.
bool SameImages(const CanvasConfiguration& a, const CanvasConfiguration& b) {
	return a.device == b.device && a.format == b.format && a.usage == b.usage &&
		a.width == b.width && a.height == b.height && a.view_formats == b.view_formats;
}

DeviceReference RetainDevice(WGPUDevice device) { return RetainDeviceReference(device); }

} // namespace

CanvasContext::CanvasContext(std::shared_ptr<Bridge> bridge) : bridge_(std::move(bridge)) {}

CanvasContext::~CanvasContext() {
	Unconfigure();
}

void CanvasContext::ExpireTexture() {
	if (current_) {
		current_.reset();
		++texture_generation_;
	}
}

bool CanvasContext::ApplyConfiguration(
	const CanvasConfiguration& configuration, std::string* error) {
	if (error != nullptr) error->clear();
	if (!configuration.device) {
		if (error != nullptr) *error = "canvas configure needs a device";
		return false;
	}
	if (configuration.width == 0 || configuration.height == 0) {
		if (error != nullptr) *error = "canvas size must be positive";
		return false;
	}
	if (configuration.format == WGPUTextureFormat_Undefined) {
		if (error != nullptr) *error = "canvas configure needs a format";
		return false;
	}
	if (configuration.usage == WGPUTextureUsage_None) {
		if (error != nullptr) *error = "canvas configure needs a texture usage";
		return false;
	}
	if (bridge_ == nullptr) {
		if (error != nullptr) *error = "the WebGPU bridge is not active";
		return false;
	}
	const bool paused = bridge_->platform().paused();
	SurfaceFormat platform_format = SurfaceFormat::Rgba8Unorm;
	if (!ToSurfaceFormat(configuration.format, &platform_format)) {
		if (error != nullptr) *error = "the canvas format is not supported by the platform surface";
		return false;
	}
	SurfaceConfiguration platform_config;
	platform_config.width = configuration.width;
	platform_config.height = configuration.height;
	platform_config.format = platform_format;
	platform_config.alpha_mode = configuration.alpha_mode;

	if (!paused && bridge_->platform().HasWindowSurface()) {
		std::string reason;
		switch (ConfigureWindow(configuration, platform_config, &reason)) {
		case WindowResult::Ready: return true;
		case WindowResult::Refused:
			if (AcceptRefusal(reason, error)) break;
			return false;
		case WindowResult::Failed:
			if (error != nullptr) *error = reason;
			return false;
		}
	} else if (!paused && !bridge_->platform().ConfigureSurface(platform_config, error)) {
		return false;
	}
	return ConfigureOffscreen(configuration, error);
}

bool CanvasContext::AcceptRefusal(const std::string& reason, std::string* error) {
	const auto now = WindowSurface::Clock::now();
	WindowSurface& window = bridge_->window_surface();
	// An app without a window draws on until it gets one; only a window that is there can refuse.
	if (bridge_->platform().NativeSurfaceHandle().kind == SurfaceHandleKind::None) {
		window.NoteAccepted();
		return true;
	}
	window.NoteRefusal(now);
	if (window.RefusalIsLasting(now)) {
		if (error != nullptr) *error = reason;
		return false;
	}
	if (window.refusals() == 1 || reason != refusal_) {
		refusal_ = reason;
		const std::string message = "the canvas draws off screen until the window is ready: " + reason;
		bridge_->platform().Log(message.data(), message.size());
	}
	return true;
}

bool CanvasContext::ConfigureOffscreen(
	const CanvasConfiguration& configuration, std::string* error) {
	if (!offscreen_ || !SameImages(configuration, configuration_)) {
		TextureDescriptor descriptor = CanvasTextureDescriptor(configuration);
		std::shared_ptr<Texture> offscreen = configuration.device->CreateTexture(descriptor, error);
		if (!offscreen) return false;
		offscreen_ = std::move(offscreen);
	}
	surface_configured_ = false;
	surface_generation_ = bridge_->platform().SurfaceGeneration();
	Adopt(configuration);
	return true;
}

void CanvasContext::Adopt(const CanvasConfiguration& configuration) {
	configuration_ = configuration;
	width_ = configuration.width;
	height_ = configuration.height;
	configured_ = true;
	current_.reset();
	++texture_generation_;
}

CanvasContext::WindowResult CanvasContext::ConfigureWindow(
	const CanvasConfiguration& configuration, const SurfaceConfiguration& platform_config,
	std::string* error) {
	const auto refuse = [&](const char* reason) {
		*error = reason;
		return WindowResult::Refused;
	};
	WindowSurface& window = bridge_->window_surface();
	// A configuration that changes nothing keeps the window's images. A frame that already drew to one
	// takes the long way, because its next texture must be a new one.
	if (surface_configured_ && !current_ && window.current() != nullptr && !window.IsStale() &&
		window.generation() == surface_generation_ && SameImages(configuration, configuration_) &&
		configuration.alpha_mode == configuration_.alpha_mode) {
		return WindowResult::Ready;
	}
	current_.reset();
	WGPUSurface surface = window.Ensure(configuration.device->handle());
	if (surface == nullptr) {
		if (window.previousReleaseTimedOut()) {
			*error = HeldSurfaceMessage();
			return WindowResult::Failed;
		}
		if (window.previousReleaseStopped()) return refuse("the window is closing");
		return refuse(
			window.releasing() ? "the window's previous surface is still in use"
							   : "the platform surface is not available");
	}
	if (!window.FinishFrames()) return refuse("the GPU still draws the window's previous frames");
	const WindowGate::Entry entry = bridge_->platform().EnterWindow(window.generation());
	if (!entry.owns_lock()) return refuse("the window changed");
	WGPUSurfaceCapabilities capabilities = WGPU_SURFACE_CAPABILITIES_INIT;
	if (!configuration.device->adapter() ||
		wgpuSurfaceGetCapabilities(
			surface, configuration.device->adapter()->handle(), &capabilities) !=
			WGPUStatus_Success) {
		return refuse("cannot query the platform surface capabilities");
	}
	bool format_ok = false;
	for (size_t i = 0; i < capabilities.formatCount; ++i) {
		if (capabilities.formats[i] == configuration.format) format_ok = true;
	}
	if (!format_ok) {
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		*error = "the platform surface does not offer the canvas format";
		return WindowResult::Failed;
	}
	if ((capabilities.usages & configuration.usage) != configuration.usage) {
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		*error = "the platform surface does not offer the requested usage";
		return WindowResult::Failed;
	}
	const WGPUCompositeAlphaMode requested = ToCompositeAlpha(configuration.alpha_mode);
	WGPUCompositeAlphaMode alpha = requested;
	bool alpha_ok = false;
	for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
		if (capabilities.alphaModes[i] == requested) alpha_ok = true;
	}
	if (!alpha_ok) {
		for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
			if (capabilities.alphaModes[i] == WGPUCompositeAlphaMode_Inherit) {
				alpha = WGPUCompositeAlphaMode_Inherit;
				alpha_ok = true;
			}
		}
	}
	if (!alpha_ok && requested == WGPUCompositeAlphaMode_Opaque) {
		for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
			if (capabilities.alphaModes[i] == WGPUCompositeAlphaMode_Auto) {
				alpha = WGPUCompositeAlphaMode_Auto;
				alpha_ok = true;
			}
		}
	}
	WGPUPresentMode present = WGPUPresentMode_Fifo;
	bool present_ok = false;
	for (size_t i = 0; i < capabilities.presentModeCount; ++i) {
		if (capabilities.presentModes[i] == WGPUPresentMode_Fifo) present_ok = true;
	}
	if (!present_ok && capabilities.presentModeCount > 0) {
		present = capabilities.presentModes[0];
	}
	if (!alpha_ok) {
		std::string offered;
		for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
			if (!offered.empty()) offered += ",";
			offered += std::to_string(static_cast<unsigned>(capabilities.alphaModes[i]));
		}
		*error =
			"the platform surface does not offer the canvas alpha mode (offered: " + offered + ")";
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		return WindowResult::Failed;
	}
	wgpuSurfaceCapabilitiesFreeMembers(capabilities);
	if (!bridge_->platform().ConfigureSurface(platform_config, error)) {
		// A pause or a lost window in the middle of this call is no fault of the configuration.
		const bool interrupted = bridge_->platform().paused() ||
			bridge_->platform().NativeSurfaceHandle().kind == SurfaceHandleKind::None;
		return interrupted ? WindowResult::Refused : WindowResult::Failed;
	}
	// A new surface has no configuration to take away.
	if (surface_configured_ && window.used()) wgpuSurfaceUnconfigure(surface);
	WGPUSurfaceConfiguration raw = WGPU_SURFACE_CONFIGURATION_INIT;
	raw.device = configuration.device->handle();
	raw.format = configuration.format;
	raw.usage = configuration.usage;
	raw.width = configuration.width;
	raw.height = configuration.height;
	raw.viewFormatCount = configuration.view_formats.size();
	raw.viewFormats =
		configuration.view_formats.empty() ? nullptr : configuration.view_formats.data();
	raw.alphaMode = alpha;
	raw.presentMode = present;
	wgpuSurfaceConfigure(surface, &raw);
	window.UseDevice(RetainDevice(configuration.device->handle()));
	offscreen_.reset();
	surface_configured_ = true;
	surface_generation_ = window.generation();
	Adopt(configuration);
	return WindowResult::Ready;
}

bool CanvasContext::RevalidateSurface(std::string* error) {
	if (error != nullptr) error->clear();
	if (!configured_ || !configuration_.device || !bridge_) return true;
	const Platform& platform = bridge_->platform();
	const bool wants_window = !platform.paused() && platform.HasWindowSurface();
	if (surface_configured_ == wants_window &&
		platform.SurfaceGeneration() == surface_generation_) {
		return true;
	}
	CanvasConfiguration candidate = configuration_;
	candidate.width = width_;
	candidate.height = height_;
	return ApplyConfiguration(candidate, error);
}

bool CanvasContext::Resize(uint32_t width, uint32_t height, std::string* error) {
	if (error != nullptr) error->clear();
	if (width == 0 || height == 0) {
		if (error != nullptr) *error = "canvas size must be positive";
		return false;
	}
	if (width == width_ && height == height_) return true;
	if (!configured_) {
		width_ = width;
		height_ = height;
		return true;
	}
	CanvasConfiguration candidate = configuration_;
	candidate.width = width;
	candidate.height = height;
	return ApplyConfiguration(candidate, error);
}

bool CanvasContext::Configure(
	const CanvasConfiguration& configuration, std::string* error) {
	if (error != nullptr) error->clear();
	CanvasConfiguration candidate = configuration;
	if (candidate.width == 0) candidate.width = width_;
	if (candidate.height == 0) candidate.height = height_;
	return ApplyConfiguration(candidate, error);
}

void CanvasContext::Unconfigure() {
	if (surface_configured_ && bridge_ &&
		bridge_->window_surface().generation() == surface_generation_) {
		const WindowGate::Entry entry = bridge_->platform().EnterWindow(surface_generation_);
		WGPUSurface surface = bridge_->window_surface().current();
		if (entry.owns_lock() && surface != nullptr) wgpuSurfaceUnconfigure(surface);
	}
	offscreen_.reset();
	current_.reset();
	configuration_ = CanvasConfiguration{};
	configured_ = false;
	surface_configured_ = false;
	++texture_generation_;
}

void CanvasContext::PresentHeldFrame() {
	if (bridge_) bridge_->PresentHeldCanvas();
}

std::shared_ptr<Texture> CanvasContext::GetCurrentTexture(std::string* error) {
	if (error != nullptr) error->clear();
	if (!configured_ || !configuration_.device) {
		if (error != nullptr) *error = "the canvas context is not configured";
		return nullptr;
	}
	// The texture of a frame stays the same until the frame is presented.
	if (current_) return current_;
	if (!RevalidateSurface(error)) return nullptr;
	if (surface_configured_) {
		std::string refusal;
		current_ = AcquireWindowTexture(&refusal);
		if (!current_ &&
			(!AcceptRefusal(refusal, error) || !ConfigureOffscreen(configuration_, error))) {
			return nullptr;
		}
	}
	if (!current_) current_ = offscreen_;
	++texture_generation_;
	bridge_->MarkCanvasTextureAcquired(shared_from_this());
	return current_;
}

std::shared_ptr<Texture> CanvasContext::AcquireWindowTexture(std::string* refusal) {
	WindowSurface& window = bridge_->window_surface();
	WGPUSurfaceTexture surface_texture = WGPU_SURFACE_TEXTURE_INIT;
	{
		const WindowGate::Entry entry = bridge_->platform().EnterWindow(surface_generation_);
		if (!entry.owns_lock() || window.current() == nullptr) {
			*refusal = "the window changed";
			return nullptr;
		}
		wgpuSurfaceGetCurrentTexture(window.current(), &surface_texture);
	}
	const bool ok =
		surface_texture.status == WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal ||
		surface_texture.status == WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal;
	if (ok && surface_texture.texture != nullptr) {
		if (const uint32_t refused = window.NoteAccepted(); refused > 0) {
			const std::string message =
				"the window is ready after " + std::to_string(refused) + " refused tries";
			bridge_->platform().Log(message.data(), message.size());
		}
		return std::make_shared<Texture>(
			configuration_.device, surface_texture.texture, CanvasTextureDescriptor(configuration_));
	}
	if (surface_texture.texture != nullptr) wgpuTextureRelease(surface_texture.texture);
	// A lost surface never gives a texture again. Every other status ends with a new configuration.
	if (surface_texture.status == WGPUSurfaceGetCurrentTextureStatus_Lost) window.Release();
	*refusal = "the platform surface gave no current texture, status " +
		std::to_string(static_cast<unsigned>(surface_texture.status));
	return nullptr;
}

bool CanvasContext::PresentSurface(std::string* error) {
	if (error != nullptr) error->clear();
	const bool drew = current_ != nullptr;
	ExpireTexture();
	if (!drew || !surface_configured_ || !bridge_) return true;
	const WindowGate::Entry entry = bridge_->platform().EnterWindow(surface_generation_);
	WGPUSurface surface = bridge_->window_surface().current();
	if (!entry.owns_lock() || surface == nullptr) {
		surface_configured_ = false;
		return true;
	}
	double present_ms = 0;
	WGPUStatus status = WGPUStatus_Success;
	if (bridge_->replay_profile_enabled()) {
		const auto start = std::chrono::steady_clock::now();
		status = wgpuSurfacePresent(surface);
		present_ms = std::chrono::duration<double, std::milli>(
			std::chrono::steady_clock::now() - start).count();
		bridge_->RecordReplayPresent(present_ms);
	} else {
		status = wgpuSurfacePresent(surface);
	}
	bridge_->RecordSurfacePresent(status == WGPUStatus_Success);
	if (status != WGPUStatus_Success) {
		if (error != nullptr) {
			*error = "the platform surface could not present the canvas texture, status " +
				std::to_string(static_cast<unsigned>(status));
		}
		return false;
	}
	if (configuration_.device) configuration_.device->WatchPicture();
	return true;
}

ShaderModule::ShaderModule(
	std::shared_ptr<Device> device, WGPUShaderModule handle, std::string label, uint64_t number)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)), number_(number) {}

ShaderModule::~ShaderModule() {
	if (handle_ != nullptr) {
		wgpuShaderModuleRelease(handle_);
		handle_ = nullptr;
	}
}

RenderPipeline::RenderPipeline(
	std::shared_ptr<Device> device, WGPURenderPipeline handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

RenderPipeline::~RenderPipeline() {
	if (handle_ != nullptr) {
		wgpuRenderPipelineRelease(handle_);
		handle_ = nullptr;
	}
}


std::shared_ptr<BindGroupLayout> RenderPipeline::GetBindGroupLayout(
	uint32_t index, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the pipeline is released";
		return nullptr;
	}
	WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(handle_, index);
	if (layout == nullptr) {
		if (error != nullptr) *error = "the pipeline has no bind group layout at that index";
		return nullptr;
	}
	return std::make_shared<BindGroupLayout>(device_, layout, std::string());
}

ComputePipeline::ComputePipeline(
	std::shared_ptr<Device> device, WGPUComputePipeline handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

ComputePipeline::~ComputePipeline() {
	if (handle_ != nullptr) {
		wgpuComputePipelineRelease(handle_);
		handle_ = nullptr;
	}
}

std::shared_ptr<BindGroupLayout> ComputePipeline::GetBindGroupLayout(
	uint32_t index, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr) {
		if (error != nullptr) *error = "the pipeline is released";
		return nullptr;
	}
	WGPUBindGroupLayout layout = wgpuComputePipelineGetBindGroupLayout(handle_, index);
	if (layout == nullptr) {
		if (error != nullptr) *error = "the pipeline has no bind group layout at that index";
		return nullptr;
	}
	return std::make_shared<BindGroupLayout>(device_, layout, std::string());
}

BindGroupLayout::BindGroupLayout(
	std::shared_ptr<Device> device, WGPUBindGroupLayout handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

BindGroupLayout::~BindGroupLayout() {
	if (handle_ != nullptr) {
		wgpuBindGroupLayoutRelease(handle_);
		handle_ = nullptr;
	}
}

PipelineLayout::PipelineLayout(
	std::shared_ptr<Device> device, WGPUPipelineLayout handle, std::string label,
	std::vector<std::shared_ptr<BindGroupLayout>> layouts)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)),
	  layouts_(std::move(layouts)) {}

PipelineLayout::~PipelineLayout() {
	if (handle_ != nullptr) {
		wgpuPipelineLayoutRelease(handle_);
		handle_ = nullptr;
	}
}

Sampler::Sampler(std::shared_ptr<Device> device, WGPUSampler handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

Sampler::~Sampler() {
	if (handle_ != nullptr) {
		wgpuSamplerRelease(handle_);
		handle_ = nullptr;
	}
}

BindGroup::BindGroup(std::shared_ptr<Device> device, WGPUBindGroup handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

BindGroup::~BindGroup() {
	if (handle_ != nullptr) {
		wgpuBindGroupRelease(handle_);
		handle_ = nullptr;
	}
}

CommandBuffer::CommandBuffer(std::shared_ptr<Device> device, WGPUCommandBuffer handle)
	: device_(std::move(device)), handle_(handle) {}

CommandBuffer::~CommandBuffer() {
	if (handle_ != nullptr) {
		wgpuCommandBufferRelease(handle_);
		handle_ = nullptr;
	}
}

RenderPassEncoder::RenderPassEncoder(
	std::shared_ptr<Device> device, WGPURenderPassEncoder handle,
	std::shared_ptr<CommandEncoder> encoder, uint64_t pixels)
	: device_(std::move(device)), encoder_(std::move(encoder)), handle_(handle), pixels_(pixels) {}

RenderPassEncoder::~RenderPassEncoder() {
	if (handle_ != nullptr) {
		if (!ended_) wgpuRenderPassEncoderEnd(handle_);
		wgpuRenderPassEncoderRelease(handle_);
		handle_ = nullptr;
	}
}

bool RenderPassEncoder::CheckOpen(std::string* error) const {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || ended_) {
		if (error != nullptr) *error = "the render pass has ended";
		return false;
	}
	return true;
}

bool RenderPassEncoder::SetPipeline(
	const std::shared_ptr<RenderPipeline>& pipeline, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!pipeline || pipeline->handle() == nullptr) {
		if (error != nullptr) *error = "the render pipeline is not valid";
		return false;
	}
	wgpuRenderPassEncoderSetPipeline(handle_, pipeline->handle());
	return true;
}

bool RenderPassEncoder::SetBindGroup(
	uint32_t index, const std::shared_ptr<BindGroup>& group,
	const uint32_t* dynamic_offsets, uint32_t dynamic_offset_count, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (group && group->handle() == nullptr) {
		if (error != nullptr) *error = "the bind group is not valid";
		return false;
	}
	wgpuRenderPassEncoderSetBindGroup(
		handle_, index, group ? group->handle() : nullptr, dynamic_offset_count,
		dynamic_offset_count == 0 ? nullptr : dynamic_offsets);
	return true;
}

bool RenderPassEncoder::SetVertexBuffer(
	uint32_t slot, const std::shared_ptr<Buffer>& buffer, uint64_t offset,
	std::optional<uint64_t> size, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (buffer && buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the vertex buffer is not valid";
		return false;
	}
	wgpuRenderPassEncoderSetVertexBuffer(
		handle_, slot, buffer ? buffer->handle() : nullptr, offset,
		size.has_value() ? *size : WGPU_WHOLE_SIZE);
	return true;
}

bool RenderPassEncoder::SetIndexBuffer(
	const std::shared_ptr<Buffer>& buffer, WGPUIndexFormat format, uint64_t offset,
	std::optional<uint64_t> size, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the index buffer is not valid";
		return false;
	}
	wgpuRenderPassEncoderSetIndexBuffer(
		handle_, buffer->handle(), format, offset,
		size.has_value() ? *size : WGPU_WHOLE_SIZE);
	return true;
}

bool RenderPassEncoder::Draw(
	uint32_t vertex_count, uint32_t instance_count, uint32_t first_vertex,
	uint32_t first_instance, std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuRenderPassEncoderDraw(handle_, vertex_count, instance_count, first_vertex, first_instance);
	return true;
}

bool RenderPassEncoder::DrawIndexed(
	uint32_t index_count, uint32_t instance_count, uint32_t first_index, int32_t base_vertex,
	uint32_t first_instance, std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuRenderPassEncoderDrawIndexed(
		handle_, index_count, instance_count, first_index, base_vertex, first_instance);
	return true;
}

bool RenderPassEncoder::DrawIndirect(
	const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the indirect buffer is not valid";
		return false;
	}
	wgpuRenderPassEncoderDrawIndirect(handle_, buffer->handle(), offset);
	return true;
}

bool RenderPassEncoder::DrawIndexedIndirect(
	const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the indirect buffer is not valid";
		return false;
	}
	wgpuRenderPassEncoderDrawIndexedIndirect(handle_, buffer->handle(), offset);
	return true;
}

bool RenderPassEncoder::SetViewport(
	float x, float y, float width, float height, float min_depth, float max_depth,
	std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuRenderPassEncoderSetViewport(handle_, x, y, width, height, min_depth, max_depth);
	viewport_pixels_ = std::max(viewport_pixels_, static_cast<uint64_t>(std::max(0.0f, width * height)));
	return true;
}

bool RenderPassEncoder::SetScissorRect(
	uint32_t x, uint32_t y, uint32_t width, uint32_t height, std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuRenderPassEncoderSetScissorRect(handle_, x, y, width, height);
	return true;
}

bool RenderPassEncoder::SetBlendConstant(
	double r, double g, double b, double a, std::string* error) {
	if (!CheckOpen(error)) return false;
	WGPUColor color{r, g, b, a};
	wgpuRenderPassEncoderSetBlendConstant(handle_, &color);
	return true;
}

bool RenderPassEncoder::SetStencilReference(uint32_t reference, std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuRenderPassEncoderSetStencilReference(handle_, reference);
	return true;
}

void RenderPassEncoder::End() {
	if (handle_ == nullptr || ended_) return;
	wgpuRenderPassEncoderEnd(handle_);
	wgpuRenderPassEncoderRelease(handle_);
	handle_ = nullptr;
	ended_ = true;
	device_->CountPass(viewport_pixels_ != 0 ? viewport_pixels_ : pixels_);
}

ComputePassEncoder::ComputePassEncoder(
	std::shared_ptr<Device> device, WGPUComputePassEncoder handle,
	std::shared_ptr<CommandEncoder> encoder)
	: device_(std::move(device)), encoder_(std::move(encoder)), handle_(handle) {}

ComputePassEncoder::~ComputePassEncoder() {
	if (handle_ != nullptr) {
		if (!ended_) wgpuComputePassEncoderEnd(handle_);
		wgpuComputePassEncoderRelease(handle_);
		handle_ = nullptr;
	}
}

bool ComputePassEncoder::CheckOpen(std::string* error) const {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || ended_) {
		if (error != nullptr) *error = "the compute pass has ended";
		return false;
	}
	return true;
}

bool ComputePassEncoder::SetPipeline(
	const std::shared_ptr<ComputePipeline>& pipeline, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!pipeline || pipeline->handle() == nullptr) {
		if (error != nullptr) *error = "the compute pipeline is not valid";
		return false;
	}
	wgpuComputePassEncoderSetPipeline(handle_, pipeline->handle());
	return true;
}

bool ComputePassEncoder::SetBindGroup(
	uint32_t index, const std::shared_ptr<BindGroup>& group,
	const uint32_t* dynamic_offsets, uint32_t dynamic_offset_count, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (group && group->handle() == nullptr) {
		if (error != nullptr) *error = "the bind group is not valid";
		return false;
	}
	wgpuComputePassEncoderSetBindGroup(
		handle_, index, group ? group->handle() : nullptr, dynamic_offset_count,
		dynamic_offset_count == 0 ? nullptr : dynamic_offsets);
	return true;
}

bool ComputePassEncoder::DispatchWorkgroups(
	uint32_t x, uint32_t y, uint32_t z, std::string* error) {
	if (!CheckOpen(error)) return false;
	wgpuComputePassEncoderDispatchWorkgroups(handle_, x, y, z);
	return true;
}

bool ComputePassEncoder::DispatchWorkgroupsIndirect(
	const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the indirect buffer is not valid";
		return false;
	}
	wgpuComputePassEncoderDispatchWorkgroupsIndirect(handle_, buffer->handle(), offset);
	return true;
}

void ComputePassEncoder::End() {
	if (handle_ == nullptr || ended_) return;
	wgpuComputePassEncoderEnd(handle_);
	wgpuComputePassEncoderRelease(handle_);
	handle_ = nullptr;
	ended_ = true;
}

namespace {

WGPUTexelCopyTextureInfo CopyTextureInfo(const TexelCopyTextureInfoDesc& source) {
	WGPUTexelCopyTextureInfo raw = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
	if (source.texture) raw.texture = source.texture->handle();
	raw.mipLevel = source.mip_level;
	raw.origin = WGPUOrigin3D{source.origin_x, source.origin_y, source.origin_z};
	raw.aspect = source.aspect == WGPUTextureAspect_Undefined ? WGPUTextureAspect_All
															   : source.aspect;
	return raw;
}

WGPUTexelCopyBufferInfo CopyBufferInfo(const TexelCopyBufferInfoDesc& source) {
	WGPUTexelCopyBufferInfo raw = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
	if (source.buffer) raw.buffer = source.buffer->handle();
	raw.layout.offset = source.layout.offset;
	raw.layout.bytesPerRow = source.layout.bytes_per_row;
	raw.layout.rowsPerImage = source.layout.rows_per_image;
	return raw;
}

WGPUExtent3D CopyExtent(const Extent3DDesc& extent) {
	return WGPUExtent3D{
		extent.width, extent.height, extent.depth_or_array_layers};
}

} // namespace

CommandEncoder::CommandEncoder(
	std::shared_ptr<Device> device, WGPUCommandEncoder handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

CommandEncoder::~CommandEncoder() {
	if (handle_ != nullptr) {
		wgpuCommandEncoderRelease(handle_);
		handle_ = nullptr;
	}
}

bool CommandEncoder::CheckOpen(std::string* error) const {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || finished_) {
		if (error != nullptr) *error = "the command encoder is finished";
		return false;
	}
	return true;
}

std::shared_ptr<RenderPassEncoder> CommandEncoder::BeginRenderPass(
	const RenderPassDesc& descriptor, std::string* error) {
	if (!CheckOpen(error)) return nullptr;
	if (descriptor.color_attachments.size() > kMaxRenderPassColorAttachments) {
		if (error != nullptr) *error = "a render pass has too many color attachments";
		return nullptr;
	}
	WGPURenderPassColorAttachment colors[kMaxRenderPassColorAttachments];
	size_t color_count = 0;
	for (const RenderPassColorAttachmentDesc& source : descriptor.color_attachments) {
		if (source.view && source.view->handle() == nullptr) {
			if (error != nullptr) *error = "a color attachment view is not valid";
			return nullptr;
		}
		if (source.resolve_target && source.resolve_target->handle() == nullptr) {
			if (error != nullptr) *error = "a resolve target view is not valid";
			return nullptr;
		}
		WGPURenderPassColorAttachment& attachment = colors[color_count++];
		attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
		attachment.view = source.view ? source.view->handle() : nullptr;
		attachment.resolveTarget =
			source.resolve_target ? source.resolve_target->handle() : nullptr;
		attachment.loadOp = source.load_op;
		attachment.storeOp = source.store_op;
		attachment.clearValue = WGPUColor{
			source.clear_r, source.clear_g, source.clear_b, source.clear_a};
		attachment.depthSlice = source.depth_slice;
	}
	WGPURenderPassDepthStencilAttachment depth = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
	if (descriptor.depth_stencil.has_value()) {
		const RenderPassDepthStencilAttachmentDesc& source = *descriptor.depth_stencil;
		if (!source.view || source.view->handle() == nullptr) {
			if (error != nullptr) *error = "the depth attachment view is not valid";
			return nullptr;
		}
		depth.view = source.view->handle();
		depth.depthLoadOp = source.depth_load_op;
		depth.depthStoreOp = source.depth_store_op;
		depth.depthClearValue = source.depth_clear_value;
		depth.depthReadOnly = source.depth_read_only ? WGPU_TRUE : WGPU_FALSE;
		depth.stencilLoadOp = source.stencil_load_op;
		depth.stencilStoreOp = source.stencil_store_op;
		depth.stencilClearValue = source.stencil_clear_value;
		depth.stencilReadOnly = source.stencil_read_only ? WGPU_TRUE : WGPU_FALSE;
	}
	WGPUPassTimestampWrites timestamp_writes = WGPU_PASS_TIMESTAMP_WRITES_INIT;
	if (!FillTimestampWrites(device_.get(), descriptor.timestamp_writes, &timestamp_writes, error)) {
		return nullptr;
	}
	WGPURenderPassDescriptor raw = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
	raw.label = ToStringView(descriptor.label);
	raw.colorAttachmentCount = color_count;
	raw.colorAttachments = color_count == 0 ? nullptr : colors;
	raw.depthStencilAttachment =
		descriptor.depth_stencil.has_value() ? &depth : nullptr;
	raw.timestampWrites =
		descriptor.timestamp_writes.has_value() ? &timestamp_writes : nullptr;
	WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(handle_, &raw);
	if (pass == nullptr) {
		if (error != nullptr) *error = "wgpuCommandEncoderBeginRenderPass returned null";
		return nullptr;
	}
	uint64_t pixels = descriptor.depth_stencil.has_value() ? descriptor.depth_stencil->view->pixels() : 0;
	for (const RenderPassColorAttachmentDesc& source : descriptor.color_attachments)
		if (source.view) pixels = source.view->pixels();
	return std::make_shared<RenderPassEncoder>(device_, pass, shared_from_this(), pixels);
}

std::shared_ptr<ComputePassEncoder> CommandEncoder::BeginComputePass(
	const std::string& label,
	const std::optional<PassTimestampWritesDesc>& timestamp_writes, std::string* error) {
	if (!CheckOpen(error)) return nullptr;
	WGPUPassTimestampWrites raw_writes = WGPU_PASS_TIMESTAMP_WRITES_INIT;
	if (!FillTimestampWrites(device_.get(), timestamp_writes, &raw_writes, error)) return nullptr;
	WGPUComputePassDescriptor descriptor = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
	descriptor.label = ToStringView(label);
	descriptor.timestampWrites = timestamp_writes.has_value() ? &raw_writes : nullptr;
	WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(handle_, &descriptor);
	if (pass == nullptr) {
		if (error != nullptr) *error = "wgpuCommandEncoderBeginComputePass returned null";
		return nullptr;
	}
	return std::make_shared<ComputePassEncoder>(device_, pass, shared_from_this());
}

bool CommandEncoder::CopyBufferToBuffer(
	const std::shared_ptr<Buffer>& source, uint64_t source_offset,
	const std::shared_ptr<Buffer>& destination, uint64_t destination_offset, uint64_t size,
	std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!source || source->handle() == nullptr || !destination ||
		destination->handle() == nullptr) {
		if (error != nullptr) *error = "a copied buffer is not valid";
		return false;
	}
	wgpuCommandEncoderCopyBufferToBuffer(
		handle_, source->handle(), source_offset, destination->handle(), destination_offset, size);
	return true;
}

bool CommandEncoder::CopyBufferToTexture(
	const TexelCopyBufferInfoDesc& source, const TexelCopyTextureInfoDesc& destination,
	const Extent3DDesc& copy_size, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!source.buffer || source.buffer->handle() == nullptr || !destination.texture ||
		destination.texture->handle() == nullptr) {
		if (error != nullptr) *error = "a texture copy source or destination is not valid";
		return false;
	}
	WGPUTexelCopyBufferInfo raw_source = CopyBufferInfo(source);
	WGPUTexelCopyTextureInfo raw_destination = CopyTextureInfo(destination);
	WGPUExtent3D raw_size = CopyExtent(copy_size);
	wgpuCommandEncoderCopyBufferToTexture(handle_, &raw_source, &raw_destination, &raw_size);
	return true;
}

bool CommandEncoder::CopyTextureToBuffer(
	const TexelCopyTextureInfoDesc& source, const TexelCopyBufferInfoDesc& destination,
	const Extent3DDesc& copy_size, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!source.texture || source.texture->handle() == nullptr || !destination.buffer ||
		destination.buffer->handle() == nullptr) {
		if (error != nullptr) *error = "a texture copy source or destination is not valid";
		return false;
	}
	WGPUTexelCopyTextureInfo raw_source = CopyTextureInfo(source);
	WGPUTexelCopyBufferInfo raw_destination = CopyBufferInfo(destination);
	WGPUExtent3D raw_size = CopyExtent(copy_size);
	wgpuCommandEncoderCopyTextureToBuffer(handle_, &raw_source, &raw_destination, &raw_size);
	return true;
}

bool CommandEncoder::CopyTextureToTexture(
	const TexelCopyTextureInfoDesc& source, const TexelCopyTextureInfoDesc& destination,
	const Extent3DDesc& copy_size, std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!source.texture || source.texture->handle() == nullptr || !destination.texture ||
		destination.texture->handle() == nullptr) {
		if (error != nullptr) *error = "a texture copy source or destination is not valid";
		return false;
	}
	WGPUTexelCopyTextureInfo raw_source = CopyTextureInfo(source);
	WGPUTexelCopyTextureInfo raw_destination = CopyTextureInfo(destination);
	WGPUExtent3D raw_size = CopyExtent(copy_size);
	wgpuCommandEncoderCopyTextureToTexture(handle_, &raw_source, &raw_destination, &raw_size);
	return true;
}

bool CommandEncoder::ClearBuffer(
	const std::shared_ptr<Buffer>& buffer, uint64_t offset, uint64_t size,
	std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!buffer || buffer->handle() == nullptr) {
		if (error != nullptr) *error = "the cleared buffer is not valid";
		return false;
	}
	wgpuCommandEncoderClearBuffer(handle_, buffer->handle(), offset, size);
	return true;
}

bool CommandEncoder::ResolveQuerySet(
	const std::shared_ptr<QuerySet>& query_set, uint32_t first_query, uint32_t query_count,
	const std::shared_ptr<Buffer>& destination, uint64_t destination_offset,
	std::string* error) {
	if (!CheckOpen(error)) return false;
	if (!query_set || query_set->handle() == nullptr) {
		if (error != nullptr) *error = "the query set is not valid";
		return false;
	}
	if (!destination || destination->handle() == nullptr) {
		if (error != nullptr) *error = "the query destination buffer is not valid";
		return false;
	}
	if (query_set->destroyed()) {
		if (error != nullptr) *error = "the query set is destroyed";
		return false;
	}
	if (query_set->device().get() != device_.get()) {
		if (error != nullptr) *error = "the query set belongs to another device";
		return false;
	}
	if (query_set->type() != WGPUQueryType_Timestamp &&
		query_set->type() != WGPUQueryType_Occlusion) {
		if (error != nullptr) *error = "resolveQuerySet needs a timestamp or occlusion query set";
		return false;
	}
	if (query_count == 0) {
		if (error != nullptr) *error = "resolveQuerySet needs at least one query";
		return false;
	}
	if (first_query > query_set->count() ||
		query_count > query_set->count() - first_query) {
		if (error != nullptr) *error = "the query range is outside the query set";
		return false;
	}
	if (destination->destroyed()) {
		if (error != nullptr) *error = "the query destination buffer is destroyed";
		return false;
	}
	if (destination->device().get() != device_.get()) {
		if (error != nullptr) *error = "the query destination buffer belongs to another device";
		return false;
	}
	if ((destination->usage() & WGPUBufferUsage_QueryResolve) == 0) {
		if (error != nullptr) *error = "the query destination buffer lacks QUERY_RESOLVE usage";
		return false;
	}
	if (destination_offset % 8 != 0) {
		if (error != nullptr) *error = "the query destination offset must be a multiple of 8";
		return false;
	}
	const uint64_t bytes = static_cast<uint64_t>(query_count) * 8;
	if (destination_offset > destination->size() ||
		bytes > destination->size() - destination_offset) {
		if (error != nullptr) *error = "the query destination range is outside the buffer";
		return false;
	}
	wgpuCommandEncoderResolveQuerySet(
		handle_, query_set->handle(), first_query, query_count, destination->handle(),
		destination_offset);
	return true;
}

std::shared_ptr<CommandBuffer> CommandEncoder::Finish(std::string* error) {
	if (!CheckOpen(error)) return nullptr;
	WGPUCommandBufferDescriptor descriptor = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
	descriptor.label = ToStringView(label_);
	WGPUCommandBuffer command = wgpuCommandEncoderFinish(handle_, &descriptor);
	if (command == nullptr) {
		if (error != nullptr) *error = "wgpuCommandEncoderFinish returned null";
		return nullptr;
	}
	wgpuCommandEncoderRelease(handle_);
	handle_ = nullptr;
	finished_ = true;
	return std::make_shared<CommandBuffer>(device_, command);
}

} // namespace null3d::host::webgpu
