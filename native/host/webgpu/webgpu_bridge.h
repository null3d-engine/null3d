#pragma once

#include "platform.h"

#include <webgpu/webgpu.h>

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace null3d::host::webgpu {

struct AdapterInfoData {
	std::string vendor;
	std::string architecture;
	std::string device;
	std::string description;
	WGPUBackendType backend = WGPUBackendType_Undefined;
	WGPUAdapterType type = WGPUAdapterType_Unknown;
	uint32_t vendor_id = 0;
	uint32_t device_id = 0;
};

struct AdapterOptions {
	WGPUFeatureLevel feature_level = WGPUFeatureLevel_Compatibility;
	WGPUPowerPreference power_preference = WGPUPowerPreference_Undefined;
};

struct DeviceRequestOptions {
	std::vector<WGPUFeatureName> required_features;
	bool has_required_limits = false;
	WGPULimits required_limits{};
};

struct BufferDescriptor {
	std::string label;
	uint64_t size = 0;
	WGPUBufferUsage usage = WGPUBufferUsage_None;
	bool mapped_at_creation = false;
};

struct TextureDescriptor {
	std::string label;
	uint32_t width = 0;
	uint32_t height = 0;
	uint32_t depth_or_array_layers = 1;
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	WGPUTextureUsage usage = WGPUTextureUsage_None;
	uint32_t sample_count = 1;
	uint32_t mip_level_count = 1;
	WGPUTextureDimension dimension = WGPUTextureDimension_2D;
};

struct TextureViewDescriptor {
	std::string label;
	std::optional<WGPUTextureFormat> format;
	std::optional<WGPUTextureViewDimension> dimension;
	uint32_t base_mip_level = 0;
	std::optional<uint32_t> mip_level_count;
	uint32_t base_array_layer = 0;
	std::optional<uint32_t> array_layer_count;
	WGPUTextureAspect aspect = WGPUTextureAspect_Undefined;
	std::optional<WGPUTextureUsage> usage;
};

struct ColorTarget {
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	WGPUColorWriteMask write_mask = WGPUColorWriteMask_All;
};

struct RenderPipelineDesc {
	std::string label;
	std::shared_ptr<class ShaderModule> vertex_module;
	std::string vertex_entry;
	std::shared_ptr<class ShaderModule> fragment_module;
	std::string fragment_entry;
	std::vector<ColorTarget> targets;
	WGPUPrimitiveTopology topology = WGPUPrimitiveTopology_TriangleList;
	WGPUFrontFace front_face = WGPUFrontFace_CCW;
	WGPUCullMode cull_mode = WGPUCullMode_None;
	uint32_t sample_count = 1;
	uint32_t sample_mask = 0xffffffffu;
	bool alpha_to_coverage = false;
};

const char* FeatureNameString(WGPUFeatureName feature);
bool FeatureNameFromString(const std::string& name, WGPUFeatureName* feature);
const char* TextureFormatString(WGPUTextureFormat format);
bool TextureFormatFromString(const std::string& name, WGPUTextureFormat* format);
const char* TextureViewDimensionString(WGPUTextureViewDimension dimension);
bool TextureViewDimensionFromString(
	const std::string& name, WGPUTextureViewDimension* dimension);
const char* TextureDimensionString(WGPUTextureDimension dimension);
bool TextureDimensionFromString(const std::string& name, WGPUTextureDimension* dimension);
const char* PrimitiveTopologyString(WGPUPrimitiveTopology topology);
bool PrimitiveTopologyFromString(
	const std::string& name, WGPUPrimitiveTopology* topology);
const char* FrontFaceString(WGPUFrontFace face);
bool FrontFaceFromString(const std::string& name, WGPUFrontFace* face);
const char* CullModeString(WGPUCullMode mode);
bool CullModeFromString(const std::string& name, WGPUCullMode* mode);

class Bridge;
class Adapter;
class Device;
class Buffer;
class Texture;
class TextureView;
class ShaderModule;
class RenderPipeline;
class Queue;

// Owns the Dawn instance, the platform's surface and the event pump for one JavaScript context.
// Every asynchronous operation runs its completion callback on the pump thread; the JavaScript
// binding posts the result back to its event loop.
class Bridge : public std::enable_shared_from_this<Bridge> {
public:
	explicit Bridge(Platform& platform);
	~Bridge();

	Bridge(const Bridge&) = delete;
	Bridge& operator=(const Bridge&) = delete;

	bool Initialize(std::string* error);
	void Stop();

	Platform& platform() { return platform_; }
	WGPUInstance instance() const { return instance_; }
	WGPUSurface surface() const { return surface_; }
	WGPUSurface EnsureSurface();
	void KeepAlive(std::shared_ptr<void> box);

	void RequestAdapter(
		const AdapterOptions& options,
		std::function<void(std::shared_ptr<Adapter>, std::string)> done);

private:
	void PumpLoop();

	Platform& platform_;
	WGPUInstance instance_ = nullptr;
	WGPUSurface surface_ = nullptr;
	std::thread pump_;
	std::mutex pump_mutex_;
	std::condition_variable pump_cv_;
	bool stopping_ = false;
	std::mutex boxes_mutex_;
	std::vector<std::shared_ptr<void>> boxes_;
};

class Adapter : public std::enable_shared_from_this<Adapter> {
public:
	Adapter(
		std::shared_ptr<Bridge> bridge, WGPUAdapter handle, AdapterInfoData info,
		std::vector<WGPUFeatureName> features, WGPULimits limits);
	~Adapter();

	Adapter(const Adapter&) = delete;
	Adapter& operator=(const Adapter&) = delete;

	WGPUAdapter handle() const { return handle_; }
	const AdapterInfoData& info() const { return info_; }
	const std::vector<WGPUFeatureName>& features() const { return features_; }
	const WGPULimits& limits() const { return limits_; }
	bool HasFeature(WGPUFeatureName feature) const;

	void RequestDevice(
		const DeviceRequestOptions& options,
		std::function<void(std::shared_ptr<Device>, std::string)> done);

private:
	std::shared_ptr<Bridge> bridge_;
	WGPUAdapter handle_;
	AdapterInfoData info_;
	std::vector<WGPUFeatureName> features_;
	WGPULimits limits_{};
};

class Device : public std::enable_shared_from_this<Device> {
public:
	using LostHandler = std::function<void(WGPUDeviceLostReason, const std::string&)>;
	using ErrorHandler = std::function<void(WGPUErrorType, const std::string&)>;

	Device(
		std::shared_ptr<Bridge> bridge, std::shared_ptr<Adapter> adapter, WGPUDevice handle,
		std::vector<WGPUFeatureName> features, WGPULimits limits, std::shared_ptr<void> box);
	~Device();

	Device(const Device&) = delete;
	Device& operator=(const Device&) = delete;

	WGPUDevice handle() const { return handle_; }
	WGPUQueue queue() const;
	const std::shared_ptr<Adapter>& adapter() const { return adapter_; }
	const std::vector<WGPUFeatureName>& features() const { return features_; }
	const WGPULimits& limits() const { return limits_; }
	bool HasFeature(WGPUFeatureName feature) const;

	void SetLostHandler(LostHandler handler);
	void SetErrorHandler(ErrorHandler handler);
	void NotifyLost(WGPUDeviceLostReason reason, const std::string& message);
	void NotifyError(WGPUErrorType type, const std::string& message);
	void Destroy();

	std::shared_ptr<Buffer> CreateBuffer(const BufferDescriptor& descriptor, std::string* error);
	std::shared_ptr<Texture> CreateTexture(const TextureDescriptor& descriptor, std::string* error);
	std::shared_ptr<ShaderModule> CreateShaderModule(
		const std::string& label, const std::string& code, std::string* error);
	std::shared_ptr<RenderPipeline> CreateRenderPipeline(
		const RenderPipelineDesc& descriptor, std::string* error);
	void CreateRenderPipelineAsync(
		const RenderPipelineDesc& descriptor,
		std::function<void(
			std::shared_ptr<RenderPipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
			done);
	void WriteBuffer(
		const std::shared_ptr<Buffer>& buffer, uint64_t buffer_offset, const uint8_t* data,
		size_t size, std::string* error);

private:
	std::shared_ptr<Bridge> bridge_;
	std::shared_ptr<Adapter> adapter_;
	WGPUDevice handle_ = nullptr;
	WGPUQueue queue_ = nullptr;
	std::vector<WGPUFeatureName> features_;
	WGPULimits limits_{};
	std::shared_ptr<void> box_;
	mutable std::mutex handler_mutex_;
	LostHandler lost_handler_;
	ErrorHandler error_handler_;
};

class Buffer : public std::enable_shared_from_this<Buffer> {
public:
	Buffer(std::shared_ptr<Device> device, WGPUBuffer handle, const BufferDescriptor& descriptor);
	~Buffer();

	Buffer(const Buffer&) = delete;
	Buffer& operator=(const Buffer&) = delete;

	WGPUBuffer handle() const { return handle_; }
	uint64_t size() const { return size_; }
	WGPUBufferUsage usage() const { return usage_; }
	const std::string& label() const { return label_; }
	bool mapped_at_creation() const { return mapped_at_creation_; }
	bool destroyed() const { return destroyed_; }
	bool mapped() const { return mapped_; }
	bool mapped_for_write() const {
		return mapped_ && map_mode_ == WGPUMapMode_Write;
	}

	void MapAsync(
		WGPUMapMode mode, uint64_t offset, uint64_t size,
		std::function<void(bool, std::string)> done, std::string* error);
	void MapAsyncComplete(bool ok);
	const void* MappedConstRange(uint64_t offset, uint64_t size, std::string* error);
	void* MappedRange(uint64_t offset, uint64_t size, std::string* error);
	void Unmap();
	void Destroy();

private:
	std::shared_ptr<Device> device_;
	WGPUBuffer handle_;
	uint64_t size_ = 0;
	WGPUBufferUsage usage_ = WGPUBufferUsage_None;
	std::string label_;
	bool mapped_at_creation_ = false;
	bool destroyed_ = false;
	bool mapped_ = false;
	bool mapping_ = false;
	WGPUMapMode map_mode_ = WGPUMapMode_None;
	uint64_t map_offset_ = 0;
	uint64_t map_size_ = 0;
};

class Texture : public std::enable_shared_from_this<Texture> {
public:
	Texture(std::shared_ptr<Device> device, WGPUTexture handle, const TextureDescriptor& descriptor);
	~Texture();

	Texture(const Texture&) = delete;
	Texture& operator=(const Texture&) = delete;

	WGPUTexture handle() const { return handle_; }
	uint32_t width() const { return descriptor_.width; }
	uint32_t height() const { return descriptor_.height; }
	uint32_t depth_or_array_layers() const { return descriptor_.depth_or_array_layers; }
	WGPUTextureFormat format() const { return descriptor_.format; }
	WGPUTextureUsage usage() const { return descriptor_.usage; }
	uint32_t sample_count() const { return descriptor_.sample_count; }
	uint32_t mip_level_count() const { return descriptor_.mip_level_count; }
	WGPUTextureDimension dimension() const { return descriptor_.dimension; }
	const std::string& label() const { return descriptor_.label; }

	std::shared_ptr<TextureView> CreateView(
		const TextureViewDescriptor& descriptor, std::string* error);
	void Destroy();

private:
	std::shared_ptr<Device> device_;
	WGPUTexture handle_;
	TextureDescriptor descriptor_;
	bool destroyed_ = false;
};

class TextureView {
public:
	TextureView(std::shared_ptr<Texture> texture, WGPUTextureView handle);
	~TextureView();

	TextureView(const TextureView&) = delete;
	TextureView& operator=(const TextureView&) = delete;

	WGPUTextureView handle() const { return handle_; }

private:
	std::shared_ptr<Texture> texture_;
	WGPUTextureView handle_;
};

// One WebGPU canvas context tied to the platform surface. Repeated calls return the same context.
// On a platform with a native window it configures Dawn's surface; on the windowless host it owns
// an offscreen texture of the configured size and format.
class CanvasContext {
public:
	explicit CanvasContext(std::shared_ptr<Bridge> bridge);
	~CanvasContext();

	CanvasContext(const CanvasContext&) = delete;
	CanvasContext& operator=(const CanvasContext&) = delete;

	uint32_t width() const { return width_; }
	uint32_t height() const { return height_; }
	bool configured() const { return configured_; }
	bool Resize(uint32_t width, uint32_t height, std::string* error);
	bool Configure(
		const std::shared_ptr<Device>& device, WGPUTextureFormat format, AlphaMode alpha_mode,
		WGPUTextureUsage usage, std::string* error);
	void Unconfigure();
	std::shared_ptr<Texture> GetCurrentTexture(std::string* error);

private:
	bool ApplyConfiguration(std::string* error);

	std::shared_ptr<Bridge> bridge_;
	std::shared_ptr<Device> device_;
	uint32_t width_ = 300;
	uint32_t height_ = 150;
	WGPUTextureFormat format_ = WGPUTextureFormat_Undefined;
	AlphaMode alpha_mode_ = AlphaMode::Opaque;
	WGPUTextureUsage usage_ = WGPUTextureUsage_RenderAttachment;
	bool configured_ = false;
	bool surface_configured_ = false;
	std::shared_ptr<Texture> offscreen_;
};

class ShaderModule {
public:
	ShaderModule(std::shared_ptr<Device> device, WGPUShaderModule handle, std::string label);
	~ShaderModule();

	ShaderModule(const ShaderModule&) = delete;
	ShaderModule& operator=(const ShaderModule&) = delete;

	WGPUShaderModule handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPUShaderModule handle_;
	std::string label_;
};

class RenderPipeline {
public:
	RenderPipeline(std::shared_ptr<Device> device, WGPURenderPipeline handle, std::string label);
	~RenderPipeline();

	RenderPipeline(const RenderPipeline&) = delete;
	RenderPipeline& operator=(const RenderPipeline&) = delete;

	WGPURenderPipeline handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPURenderPipeline handle_;
	std::string label_;
};

} // namespace null3d::host::webgpu
