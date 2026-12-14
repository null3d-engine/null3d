#include "webgpu_bridge.h"

#include <chrono>
#include <utility>

namespace null3d::host::webgpu {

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
	WGPUStringView label_view{};
	WGPUStringView vertex_entry{};
	WGPUStringView fragment_entry{};
	std::vector<WGPUColorTargetState> targets;
	WGPUFragmentState fragment{};
	WGPUPrimitiveState primitive{};
	WGPUMultisampleState multisample{};
	WGPURenderPipelineDescriptor descriptor{};
};

void FillPipelineStorage(
	const RenderPipelineDesc& desc, PipelineStorage* storage) {
	storage->label = desc.label;
	storage->label_view = ToStringView(storage->label);
	storage->vertex_entry = ToStringView(desc.vertex_entry);
	storage->fragment_entry = ToStringView(desc.fragment_entry);
	storage->targets.clear();
	storage->targets.reserve(desc.targets.size());
	for (const ColorTarget& target : desc.targets) {
		WGPUColorTargetState state = WGPU_COLOR_TARGET_STATE_INIT;
		state.format = target.format;
		state.writeMask = target.write_mask;
		storage->targets.push_back(state);
	}
	storage->fragment = WGPUFragmentState{};
	storage->fragment = WGPU_FRAGMENT_STATE_INIT;
	if (desc.fragment_module) {
		storage->fragment.module = desc.fragment_module->handle();
		storage->fragment.entryPoint = storage->fragment_entry;
		storage->fragment.targetCount = storage->targets.size();
		storage->fragment.targets = storage->targets.empty() ? nullptr : storage->targets.data();
	}
	storage->primitive = WGPU_PRIMITIVE_STATE_INIT;
	storage->primitive.topology = desc.topology;
	storage->primitive.frontFace = desc.front_face;
	storage->primitive.cullMode = desc.cull_mode;
	storage->multisample = WGPU_MULTISAMPLE_STATE_INIT;
	storage->multisample.count = desc.sample_count;
	storage->multisample.mask = desc.sample_mask;
	storage->multisample.alphaToCoverageEnabled = desc.alpha_to_coverage ? WGPU_TRUE : WGPU_FALSE;
	storage->descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
	storage->descriptor.label = storage->label_view;
	storage->descriptor.layout = nullptr;
	storage->descriptor.vertex.module =
		desc.vertex_module ? desc.vertex_module->handle() : nullptr;
	storage->descriptor.vertex.entryPoint = storage->vertex_entry;
	storage->descriptor.primitive = storage->primitive;
	storage->descriptor.multisample = storage->multisample;
	storage->descriptor.fragment = desc.fragment_module ? &storage->fragment : nullptr;
}

struct DeviceCallbacks {
	std::mutex mutex;
	std::weak_ptr<Device> device;
};

void DeviceLostCallback(
	WGPUDevice const* device, WGPUDeviceLostReason reason, WGPUStringView message, void* userdata1,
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
	std::function<void(std::shared_ptr<Adapter>, std::string)> done;
};

void RequestAdapterCallback(
	WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void* userdata1,
	void* userdata2) {
	(void)userdata2;
	std::unique_ptr<AdapterRequest> request(static_cast<AdapterRequest*>(userdata1));
	if (!request) return;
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
	AdapterInfoData info;
	WGPUAdapterInfo raw_info = {};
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
	WGPULimits limits = WGPU_LIMITS_INIT;
	if (wgpuAdapterGetLimits(adapter, &limits) != WGPUStatus_Success) {
		limits = WGPU_LIMITS_INIT;
	}
	auto wrapped = std::make_shared<Adapter>(
		request->bridge, adapter, std::move(info), AdapterFeatures(adapter), limits);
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
	if (wgpuDeviceGetLimits(device, &limits) != WGPUStatus_Success) {
		limits = request->adapter->limits();
	}
	auto wrapped = std::make_shared<Device>(
		request->bridge, request->adapter, device, request->features, limits, request->callbacks);
	{
		std::lock_guard<std::mutex> lock(request->callbacks->mutex);
		request->callbacks->device = wrapped;
	}
	if (request->done) request->done(std::move(wrapped), {});
}

struct MapRequest {
	std::shared_ptr<Buffer> buffer;
	std::function<void(bool, std::string)> done;
};

void BufferMapCallback(
	WGPUMapAsyncStatus status, WGPUStringView message, void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<MapRequest> request(static_cast<MapRequest*>(userdata1));
	if (!request) return;
	const bool ok = status == WGPUMapAsyncStatus_Success;
	if (request->buffer) request->buffer->MapAsyncComplete(ok);
	if (request->done) request->done(ok, FromStringView(message));
}

struct PipelineRequest {
	std::shared_ptr<Device> device;
	std::shared_ptr<PipelineStorage> storage;
	std::shared_ptr<ShaderModule> vertex_module;
	std::shared_ptr<ShaderModule> fragment_module;
	std::function<void(std::shared_ptr<RenderPipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
		done;
};

void RenderPipelineCallback(
	WGPUCreatePipelineAsyncStatus status, WGPURenderPipeline pipeline, WGPUStringView message,
	void* userdata1, void* userdata2) {
	(void)userdata2;
	std::unique_ptr<PipelineRequest> request(static_cast<PipelineRequest*>(userdata1));
	if (!request) return;
	if (status != WGPUCreatePipelineAsyncStatus_Success || pipeline == nullptr) {
		if (pipeline != nullptr) wgpuRenderPipelineRelease(pipeline);
		if (request->done) {
			request->done(nullptr, status, FromStringView(message));
		}
		return;
	}
	auto wrapped = std::make_shared<RenderPipeline>(
		request->device, pipeline, request->storage ? request->storage->label : std::string());
	if (request->done) request->done(std::move(wrapped), status, {});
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

Bridge::Bridge(Platform& platform) : platform_(platform) {}

Bridge::~Bridge() {
	Stop();
	if (surface_ != nullptr) {
		wgpuSurfaceRelease(surface_);
		surface_ = nullptr;
	}
	if (instance_ != nullptr) {
		wgpuInstanceRelease(instance_);
		instance_ = nullptr;
	}
	std::lock_guard<std::mutex> lock(boxes_mutex_);
	boxes_.clear();
}

bool Bridge::Initialize(std::string* error) {
	if (instance_ != nullptr) {
		if (error != nullptr) *error = "the WebGPU bridge is already initialized";
		return false;
	}
	WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;
	instance_ = wgpuCreateInstance(&descriptor);
	if (instance_ == nullptr) {
		if (error != nullptr) *error = "wgpuCreateInstance returned null";
		return false;
	}
	try {
		pump_ = std::thread([this] { PumpLoop(); });
	} catch (const std::exception& failure) {
		wgpuInstanceRelease(instance_);
		instance_ = nullptr;
		if (error != nullptr) *error = std::string("cannot start the WebGPU event pump: ") + failure.what();
		return false;
	}
	return true;
}

void Bridge::Stop() {
	{
		std::lock_guard<std::mutex> lock(pump_mutex_);
		if (stopping_) return;
		stopping_ = true;
	}
	pump_cv_.notify_all();
	if (pump_.joinable()) {
		if (pump_.get_id() != std::this_thread::get_id()) pump_.join();
	}
}

void Bridge::KeepAlive(std::shared_ptr<void> box) {
	if (!box) return;
	std::lock_guard<std::mutex> lock(boxes_mutex_);
	boxes_.push_back(std::move(box));
}

void Bridge::PumpLoop() {
	while (true) {
		{
			std::lock_guard<std::mutex> lock(pump_mutex_);
			if (stopping_) return;
		}
		wgpuInstanceProcessEvents(instance_);
		std::unique_lock<std::mutex> lock(pump_mutex_);
		if (stopping_) return;
		pump_cv_.wait_for(lock, std::chrono::milliseconds(4), [this] { return stopping_; });
	}
}

WGPUSurface Bridge::EnsureSurface() {
	if (surface_ != nullptr) return surface_;
	if (instance_ == nullptr) return nullptr;
	surface_ = platform_.CreateDawnSurface(instance_);
	return surface_;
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
	adapter_options.compatibleSurface = EnsureSurface();
	if (adapter_options.compatibleSurface == nullptr &&
		platform_.NativeSurfaceHandle().kind != SurfaceHandleKind::None) {
		if (done) done(nullptr, "cannot create a Dawn surface for the platform's native window");
		return;
	}
	WGPURequestAdapterCallbackInfo callback = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowSpontaneous;
	callback.callback = &RequestAdapterCallback;
	auto* request = new AdapterRequest{shared_from_this(), std::move(done)};
	callback.userdata1 = request;
	wgpuInstanceRequestAdapter(instance_, &adapter_options, callback);
}

Adapter::Adapter(
	std::shared_ptr<Bridge> bridge, WGPUAdapter handle, AdapterInfoData info,
	std::vector<WGPUFeatureName> features, WGPULimits limits)
	: bridge_(std::move(bridge)), handle_(handle), info_(std::move(info)),
	  features_(std::move(features)), limits_(limits) {}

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

void Adapter::RequestDevice(
	const DeviceRequestOptions& options,
	std::function<void(std::shared_ptr<Device>, std::string)> done) {
	if (handle_ == nullptr) {
		if (done) done(nullptr, "the adapter is released");
		return;
	}
	auto callback_box = std::make_shared<DeviceCallbacks>();
	if (bridge_) bridge_->KeepAlive(callback_box);
	WGPUUncapturedErrorCallbackInfo error_callback = WGPU_UNCAPTURED_ERROR_CALLBACK_INFO_INIT;
	error_callback.callback = &UncapturedErrorCallback;
	error_callback.userdata1 = callback_box.get();
	WGPUDeviceLostCallbackInfo lost_callback = WGPU_DEVICE_LOST_CALLBACK_INFO_INIT;
	lost_callback.mode = WGPUCallbackMode_AllowSpontaneous;
	lost_callback.callback = &DeviceLostCallback;
	lost_callback.userdata1 = callback_box.get();
	WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
	descriptor.requiredFeatureCount = options.required_features.size();
	descriptor.requiredFeatures =
		options.required_features.empty() ? nullptr : options.required_features.data();
	descriptor.requiredLimits =
		options.has_required_limits ? &options.required_limits : nullptr;
	descriptor.uncapturedErrorCallbackInfo = error_callback;
	descriptor.deviceLostCallbackInfo = lost_callback;
	WGPURequestDeviceCallbackInfo callback = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowSpontaneous;
	callback.callback = &RequestDeviceCallback;
	auto* request = new DeviceRequest{
		shared_from_this(), bridge_, callback_box, features_, std::move(done)};
	callback.userdata1 = request;
	wgpuAdapterRequestDevice(handle_, &descriptor, callback);
}

Device::Device(
	std::shared_ptr<Bridge> bridge, std::shared_ptr<Adapter> adapter, WGPUDevice handle,
	std::vector<WGPUFeatureName> features, WGPULimits limits, std::shared_ptr<void> box)
	: bridge_(std::move(bridge)), adapter_(std::move(adapter)), handle_(handle),
	  features_(std::move(features)), limits_(limits), box_(std::move(box)) {
	if (handle_ != nullptr) queue_ = wgpuDeviceGetQueue(handle_);
}

Device::~Device() {
	if (queue_ != nullptr) {
		wgpuQueueRelease(queue_);
		queue_ = nullptr;
	}
	if (handle_ != nullptr) {
		wgpuDeviceRelease(handle_);
		handle_ = nullptr;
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
	LostHandler handler;
	{
		std::lock_guard<std::mutex> lock(handler_mutex_);
		handler = lost_handler_;
	}
	if (handler) handler(reason, message);
}

void Device::NotifyError(WGPUErrorType type, const std::string& message) {
	ErrorHandler handler;
	{
		std::lock_guard<std::mutex> lock(handler_mutex_);
		handler = error_handler_;
	}
	if (handler) handler(type, message);
}

void Device::Destroy() {
	if (handle_ != nullptr) {
		wgpuDeviceDestroy(handle_);
	}
	NotifyLost(WGPUDeviceLostReason_Destroyed, "Device was destroyed.");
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
	raw.label = ToStringView(descriptor.label);
	raw.usage = descriptor.usage;
	raw.dimension = descriptor.dimension;
	raw.size = WGPUExtent3D{descriptor.width, descriptor.height, descriptor.depth_or_array_layers};
	raw.format = descriptor.format;
	raw.mipLevelCount = descriptor.mip_level_count;
	raw.sampleCount = descriptor.sample_count;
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
	WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
	source.code = ToStringView(code);
	WGPUShaderModuleDescriptor raw = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
	raw.label = ToStringView(label);
	raw.nextInChain = &source.chain;
	WGPUShaderModule module = wgpuDeviceCreateShaderModule(handle_, &raw);
	if (module == nullptr) {
		if (error != nullptr) *error = "wgpuDeviceCreateShaderModule returned null";
		return nullptr;
	}
	return std::make_shared<ShaderModule>(shared_from_this(), module, label);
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
	WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(handle_, &storage.descriptor);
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
	if (handle_ == nullptr || !descriptor.vertex_module) {
		if (done) {
			done(
				nullptr, WGPUCreatePipelineAsyncStatus_ValidationError,
				handle_ == nullptr ? "the device is released"
								   : "a render pipeline needs a vertex shader module");
		}
		return;
	}
	auto storage = std::make_shared<PipelineStorage>();
	FillPipelineStorage(descriptor, storage.get());
	WGPUCreateRenderPipelineAsyncCallbackInfo callback =
		WGPU_CREATE_RENDER_PIPELINE_ASYNC_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowSpontaneous;
	callback.callback = &RenderPipelineCallback;
	auto* request = new PipelineRequest{
		shared_from_this(), storage, descriptor.vertex_module, descriptor.fragment_module,
		std::move(done)};
	callback.userdata1 = request;
	wgpuDeviceCreateRenderPipelineAsync(handle_, &storage->descriptor, callback);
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
	wgpuQueueWriteBuffer(queue_, buffer->handle(), buffer_offset, data, size);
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
	if (handle_ != nullptr) {
		if (mapped_) wgpuBufferUnmap(handle_);
		wgpuBufferRelease(handle_);
		handle_ = nullptr;
	}
}

void Buffer::MapAsync(
	WGPUMapMode mode, uint64_t offset, uint64_t size,
	std::function<void(bool, std::string)> done, std::string* error) {
	if (error != nullptr) error->clear();
	if (handle_ == nullptr || destroyed_) {
		if (error != nullptr) *error = "the buffer is destroyed";
		return;
	}
	if (mapped_ || mapping_) {
		if (error != nullptr) *error = "the buffer is already mapped or mapping";
		return;
	}
	if (mode != WGPUMapMode_Read && mode != WGPUMapMode_Write) {
		if (error != nullptr) *error = "the map mode is not read or write";
		return;
	}
	if (offset > size_ || size > size_ - offset) {
		if (error != nullptr) *error = "the mapped range is outside the buffer";
		return;
	}
	if (size == 0) {
		if (error != nullptr) *error = "the mapped range is empty";
		return;
	}
	mapping_ = true;
	map_mode_ = mode;
	map_offset_ = offset;
	map_size_ = size;
	WGPUBufferMapCallbackInfo callback = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
	callback.mode = WGPUCallbackMode_AllowSpontaneous;
	callback.callback = &BufferMapCallback;
	auto* request = new MapRequest{shared_from_this(), std::move(done)};
	callback.userdata1 = request;
	wgpuBufferMapAsync(handle_, mode, static_cast<size_t>(offset), static_cast<size_t>(size), callback);
}

const void* Buffer::MappedConstRange(uint64_t offset, uint64_t size, std::string* error) {
	if (error != nullptr) error->clear();
	if (!mapped_ || handle_ == nullptr) {
		if (error != nullptr) *error = "the buffer is not mapped";
		return nullptr;
	}
	if (offset < map_offset_ || offset > size_ || size > size_ - offset ||
		offset + size > map_offset_ + map_size_) {
		if (error != nullptr) *error = "the mapped range is outside the buffer";
		return nullptr;
	}
	return wgpuBufferGetConstMappedRange(
		handle_, static_cast<size_t>(offset), static_cast<size_t>(size));
}

void* Buffer::MappedRange(uint64_t offset, uint64_t size, std::string* error) {
	if (error != nullptr) error->clear();
	if (!mapped_ || handle_ == nullptr) {
		if (error != nullptr) *error = "the buffer is not mapped";
		return nullptr;
	}
	if (offset < map_offset_ || offset > size_ || size > size_ - offset ||
		offset + size > map_offset_ + map_size_) {
		if (error != nullptr) *error = "the mapped range is outside the buffer";
		return nullptr;
	}
	return wgpuBufferGetMappedRange(
		handle_, static_cast<size_t>(offset), static_cast<size_t>(size));
}

void Buffer::MapAsyncComplete(bool ok) {
	mapping_ = false;
	mapped_ = ok;
	if (!ok) {
		map_offset_ = 0;
		map_size_ = 0;
	}
}

void Buffer::Unmap() {
	if (handle_ != nullptr && mapped_) {
		wgpuBufferUnmap(handle_);
	}
	mapped_ = false;
	mapping_ = false;
	map_offset_ = 0;
	map_size_ = 0;
}

void Buffer::Destroy() {
	if (handle_ != nullptr) {
		wgpuBufferDestroy(handle_);
	}
	destroyed_ = true;
	mapped_ = false;
	mapping_ = false;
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
	return std::make_shared<TextureView>(shared_from_this(), view);
}

void Texture::Destroy() {
	if (handle_ != nullptr) wgpuTextureDestroy(handle_);
	destroyed_ = true;
}

TextureView::TextureView(std::shared_ptr<Texture> texture, WGPUTextureView handle)
	: texture_(std::move(texture)), handle_(handle) {}

TextureView::~TextureView() {
	if (handle_ != nullptr) {
		wgpuTextureViewRelease(handle_);
		handle_ = nullptr;
	}
}

CanvasContext::CanvasContext(std::shared_ptr<Bridge> bridge) : bridge_(std::move(bridge)) {}

CanvasContext::~CanvasContext() {
	Unconfigure();
}

bool CanvasContext::ApplyConfiguration(std::string* error) {
	if (error != nullptr) error->clear();
	if (!device_) {
		if (error != nullptr) *error = "canvas context has no device";
		return false;
	}
	if (width_ == 0 || height_ == 0) {
		if (error != nullptr) *error = "canvas size must be positive";
		return false;
	}
	SurfaceFormat platform_format = SurfaceFormat::Rgba8Unorm;
	if (!ToSurfaceFormat(format_, &platform_format)) {
		if (error != nullptr) *error = "the canvas format is not supported by the platform surface";
		return false;
	}
	SurfaceConfiguration platform_config;
	platform_config.width = width_;
	platform_config.height = height_;
	platform_config.format = platform_format;
	platform_config.alpha_mode = alpha_mode_;
	if (!bridge_->platform().ConfigureSurface(platform_config, error)) return false;
	WGPUSurface surface = bridge_->EnsureSurface();
	if (surface == nullptr) {
		if (bridge_->platform().NativeSurfaceHandle().kind != SurfaceHandleKind::None) {
			if (error != nullptr) {
				*error = "cannot create a Dawn surface for the platform's native window";
			}
			return false;
		}
		TextureDescriptor descriptor;
		descriptor.label = "canvas texture";
		descriptor.width = width_;
		descriptor.height = height_;
		descriptor.depth_or_array_layers = 1;
		descriptor.format = format_;
		descriptor.usage = usage_;
		descriptor.sample_count = 1;
		descriptor.mip_level_count = 1;
		descriptor.dimension = WGPUTextureDimension_2D;
		offscreen_ = device_->CreateTexture(descriptor, error);
		if (!offscreen_) return false;
		surface_configured_ = false;
		configured_ = true;
		return true;
	}
	if (surface_configured_) {
		wgpuSurfaceUnconfigure(surface);
		surface_configured_ = false;
	}
	WGPUSurfaceCapabilities capabilities = WGPU_SURFACE_CAPABILITIES_INIT;
	if (!device_->adapter() ||
		wgpuSurfaceGetCapabilities(surface, device_->adapter()->handle(), &capabilities) !=
			WGPUStatus_Success) {
		if (error != nullptr) *error = "cannot query the platform surface capabilities";
		return false;
	}
	bool format_ok = false;
	for (size_t i = 0; i < capabilities.formatCount; ++i) {
		if (capabilities.formats[i] == format_) format_ok = true;
	}
	if (!format_ok) {
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		if (error != nullptr) *error = "the platform surface does not offer the canvas format";
		return false;
	}
	if ((capabilities.usages & usage_) != usage_) {
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		if (error != nullptr) *error = "the platform surface does not offer the requested usage";
		return false;
	}
	const WGPUCompositeAlphaMode requested = ToCompositeAlpha(alpha_mode_);
	WGPUCompositeAlphaMode alpha = requested;
	bool alpha_ok = false;
	for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
		if (capabilities.alphaModes[i] == requested) alpha_ok = true;
	}
	if (!alpha_ok) {
		for (size_t i = 0; i < capabilities.alphaModeCount; ++i) {
			if (capabilities.alphaModes[i] == WGPUCompositeAlphaMode_Auto) {
				alpha = WGPUCompositeAlphaMode_Auto;
				alpha_ok = true;
			}
		}
	}
	if (!alpha_ok && capabilities.alphaModeCount > 0) {
		alpha = capabilities.alphaModes[0];
		alpha_ok = true;
	}
	if (!alpha_ok) {
		wgpuSurfaceCapabilitiesFreeMembers(capabilities);
		if (error != nullptr) *error = "the platform surface offers no alpha mode";
		return false;
	}
	WGPUPresentMode present = WGPUPresentMode_Fifo;
	bool present_ok = false;
	for (size_t i = 0; i < capabilities.presentModeCount; ++i) {
		if (capabilities.presentModes[i] == WGPUPresentMode_Fifo) present_ok = true;
	}
	if (!present_ok && capabilities.presentModeCount > 0) {
		present = capabilities.presentModes[0];
	}
	wgpuSurfaceCapabilitiesFreeMembers(capabilities);
	WGPUSurfaceConfiguration configuration = WGPU_SURFACE_CONFIGURATION_INIT;
	configuration.device = device_->handle();
	configuration.format = format_;
	configuration.usage = usage_;
	configuration.width = width_;
	configuration.height = height_;
	configuration.alphaMode = alpha;
	configuration.presentMode = present;
	wgpuSurfaceConfigure(surface, &configuration);
	offscreen_.reset();
	surface_configured_ = true;
	configured_ = true;
	return true;
}

bool CanvasContext::Resize(uint32_t width, uint32_t height, std::string* error) {
	if (error != nullptr) error->clear();
	if (width == 0 || height == 0) {
		if (error != nullptr) *error = "canvas size must be positive";
		return false;
	}
	if (width == width_ && height == height_) return true;
	width_ = width;
	height_ = height;
	if (!configured_) return true;
	return ApplyConfiguration(error);
}

bool CanvasContext::Configure(
	const std::shared_ptr<Device>& device, WGPUTextureFormat format, AlphaMode alpha_mode,
	WGPUTextureUsage usage, std::string* error) {
	if (error != nullptr) error->clear();
	if (!device) {
		if (error != nullptr) *error = "canvas configure needs a device";
		return false;
	}
	if (format == WGPUTextureFormat_Undefined) {
		if (error != nullptr) *error = "canvas configure needs a format";
		return false;
	}
	if (usage == WGPUTextureUsage_None) {
		if (error != nullptr) *error = "canvas configure needs a texture usage";
		return false;
	}
	Unconfigure();
	device_ = device;
	format_ = format;
	alpha_mode_ = alpha_mode;
	usage_ = usage;
	if (!ApplyConfiguration(error)) {
		device_.reset();
		configured_ = false;
		return false;
	}
	return true;
}

void CanvasContext::Unconfigure() {
	if (surface_configured_ && bridge_) {
		WGPUSurface surface = bridge_->surface();
		if (surface != nullptr) wgpuSurfaceUnconfigure(surface);
	}
	offscreen_.reset();
	device_.reset();
	configured_ = false;
	surface_configured_ = false;
}

std::shared_ptr<Texture> CanvasContext::GetCurrentTexture(std::string* error) {
	if (error != nullptr) error->clear();
	if (!configured_ || !device_) {
		if (error != nullptr) *error = "the canvas context is not configured";
		return nullptr;
	}
	if (surface_configured_) {
		WGPUSurface surface = bridge_->surface();
		if (surface == nullptr) {
			if (error != nullptr) *error = "the platform surface is not available";
			return nullptr;
		}
		WGPUSurfaceTexture surface_texture = WGPU_SURFACE_TEXTURE_INIT;
		wgpuSurfaceGetCurrentTexture(surface, &surface_texture);
		const bool ok =
			surface_texture.status == WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal ||
			surface_texture.status == WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal;
		if (!ok || surface_texture.texture == nullptr) {
			if (surface_texture.texture != nullptr) wgpuTextureRelease(surface_texture.texture);
			if (error != nullptr) {
				*error = "the platform surface gave no current texture, status " +
					std::to_string(static_cast<unsigned>(surface_texture.status));
			}
			return nullptr;
		}
		TextureDescriptor descriptor;
		descriptor.label = "canvas texture";
		descriptor.width = width_;
		descriptor.height = height_;
		descriptor.depth_or_array_layers = 1;
		descriptor.format = format_;
		descriptor.usage = usage_;
		descriptor.sample_count = 1;
		descriptor.mip_level_count = 1;
		descriptor.dimension = WGPUTextureDimension_2D;
		return std::make_shared<Texture>(device_, surface_texture.texture, descriptor);
	}
	if (!offscreen_) {
		if (error != nullptr) *error = "the canvas has no offscreen texture";
		return nullptr;
	}
	return offscreen_;
}

ShaderModule::ShaderModule(
	std::shared_ptr<Device> device, WGPUShaderModule handle, std::string label)
	: device_(std::move(device)), handle_(handle), label_(std::move(label)) {}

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

} // namespace null3d::host::webgpu
