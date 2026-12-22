#pragma once

#include "build_queue.h"
#include "platform.h"
#include "bridge_bounds.h"
#include "shader_store.h"
#include "window_surface.h"

#include <webgpu/webgpu.h>

#include <array>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host::webgpu {

/**
 * Repairs WGSL for MoltenVK on Apple GPUs. MoltenVK leaves out a workgroup atomic that a function
 * only loads, so the shader fails to compile; an atomic add of zero reads the same value and
 * keeps the variable referenced. Other vendors' shaders are returned unchanged.
 */
std::string RepairShaderForMoltenVk(const std::string& vendor, const std::string& code);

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
	WGPUFeatureLevel feature_level = WGPUFeatureLevel_Core;
	WGPUPowerPreference power_preference = WGPUPowerPreference_Undefined;
	// Draws with render passes that the driver knows in advance, for drivers that need them.
	bool fixed_passes = false;
};

struct CompatibilityLimits {
	uint32_t max_storage_buffers_in_vertex_stage = WGPU_LIMIT_U32_UNDEFINED;
	uint32_t max_storage_textures_in_vertex_stage = WGPU_LIMIT_U32_UNDEFINED;
	uint32_t max_storage_buffers_in_fragment_stage = WGPU_LIMIT_U32_UNDEFINED;
	uint32_t max_storage_textures_in_fragment_stage = WGPU_LIMIT_U32_UNDEFINED;
};

struct DeviceRequestOptions {
	std::vector<WGPUFeatureName> required_features;
	bool has_required_limits = false;
	WGPULimits required_limits{};
	CompatibilityLimits compatibility_limits{};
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
	std::optional<WGPUTextureViewDimension> texture_binding_view_dimension;
	std::vector<WGPUTextureFormat> view_formats;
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

struct BlendComponentDesc {
	WGPUBlendOperation operation = WGPUBlendOperation_Add;
	WGPUBlendFactor src_factor = WGPUBlendFactor_One;
	WGPUBlendFactor dst_factor = WGPUBlendFactor_Zero;
};

struct BlendStateDesc {
	BlendComponentDesc color;
	BlendComponentDesc alpha;
};

struct ColorTarget {
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	bool has_blend = false;
	BlendStateDesc blend{};
	WGPUColorWriteMask write_mask = WGPUColorWriteMask_All;
};

struct ConstantEntryDesc {
	std::string key;
	double value = 0;
};

struct VertexAttributeDesc {
	WGPUVertexFormat format = WGPUVertexFormat_Force32;
	uint64_t offset = 0;
	uint32_t shader_location = 0;
};

struct VertexBufferLayoutDesc {
	WGPUVertexStepMode step_mode = WGPUVertexStepMode_Vertex;
	uint64_t array_stride = 0;
	std::vector<VertexAttributeDesc> attributes;
};

struct DepthStencilDesc {
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	WGPUOptionalBool depth_write_enabled = WGPUOptionalBool_False;
	WGPUCompareFunction depth_compare = WGPUCompareFunction_Always;
	WGPUStencilFaceState stencil_front = {
		WGPUCompareFunction_Always, WGPUStencilOperation_Keep, WGPUStencilOperation_Keep,
		WGPUStencilOperation_Keep};
	WGPUStencilFaceState stencil_back = {
		WGPUCompareFunction_Always, WGPUStencilOperation_Keep, WGPUStencilOperation_Keep,
		WGPUStencilOperation_Keep};
	uint32_t stencil_read_mask = 0xffffffffu;
	uint32_t stencil_write_mask = 0xffffffffu;
	int32_t depth_bias = 0;
	float depth_bias_slope_scale = 0;
	float depth_bias_clamp = 0;
};

struct RenderPipelineDesc {
	std::string label;
	std::shared_ptr<class PipelineLayout> layout;
	bool auto_layout = true;
	std::shared_ptr<class ShaderModule> vertex_module;
	std::string vertex_entry;
	std::vector<ConstantEntryDesc> vertex_constants;
	std::vector<VertexBufferLayoutDesc> vertex_buffers;
	std::shared_ptr<class ShaderModule> fragment_module;
	std::string fragment_entry;
	std::vector<ConstantEntryDesc> fragment_constants;
	std::vector<ColorTarget> targets;
	WGPUPrimitiveTopology topology = WGPUPrimitiveTopology_TriangleList;
	WGPUIndexFormat strip_index_format = WGPUIndexFormat_Undefined;
	WGPUFrontFace front_face = WGPUFrontFace_CCW;
	WGPUCullMode cull_mode = WGPUCullMode_None;
	bool unclipped_depth = false;
	bool has_depth_stencil = false;
	DepthStencilDesc depth_stencil{};
	uint32_t sample_count = 1;
	uint32_t sample_mask = 0xffffffffu;
	bool alpha_to_coverage = false;
};

struct ComputePipelineDesc {
	std::string label;
	std::shared_ptr<class PipelineLayout> layout;
	bool auto_layout = true;
	std::shared_ptr<class ShaderModule> module;
	std::string entry_point;
	std::vector<ConstantEntryDesc> constants;
};

// A number that stands for the shaders and the whole state of a pipeline, the same in each start.
uint64_t PipelineNumber(const RenderPipelineDesc& pipeline);
uint64_t PipelineNumber(const ComputePipelineDesc& pipeline);

struct BindGroupLayoutEntryDesc {
	uint32_t binding = 0;
	WGPUShaderStage visibility = WGPUShaderStage_None;
	uint32_t binding_array_size = 0;
	bool has_buffer = false;
	WGPUBufferBindingLayout buffer = WGPU_BUFFER_BINDING_LAYOUT_INIT;
	bool has_sampler = false;
	WGPUSamplerBindingLayout sampler = WGPU_SAMPLER_BINDING_LAYOUT_INIT;
	bool has_texture = false;
	WGPUTextureBindingLayout texture = WGPU_TEXTURE_BINDING_LAYOUT_INIT;
	bool has_storage_texture = false;
	WGPUStorageTextureBindingLayout storage_texture = WGPU_STORAGE_TEXTURE_BINDING_LAYOUT_INIT;
};

struct BindGroupLayoutDesc {
	std::string label;
	std::vector<BindGroupLayoutEntryDesc> entries;
};

struct PipelineLayoutDesc {
	std::string label;
	std::vector<std::shared_ptr<class BindGroupLayout>> layouts;
};

struct SamplerDesc {
	std::string label;
	WGPUAddressMode address_mode_u = WGPUAddressMode_ClampToEdge;
	WGPUAddressMode address_mode_v = WGPUAddressMode_ClampToEdge;
	WGPUAddressMode address_mode_w = WGPUAddressMode_ClampToEdge;
	WGPUFilterMode mag_filter = WGPUFilterMode_Nearest;
	WGPUFilterMode min_filter = WGPUFilterMode_Nearest;
	WGPUMipmapFilterMode mipmap_filter = WGPUMipmapFilterMode_Nearest;
	float lod_min_clamp = 0;
	float lod_max_clamp = 32;
	WGPUCompareFunction compare = WGPUCompareFunction_Undefined;
	uint16_t max_anisotropy = 1;
};

struct BindGroupEntryDesc {
	enum class ResourceKind : uint8_t { None, Buffer, Sampler, TextureView };
	uint32_t binding = 0;
	ResourceKind kind = ResourceKind::None;
	std::shared_ptr<class Buffer> buffer;
	uint64_t offset = 0;
	uint64_t size = WGPU_WHOLE_SIZE;
	std::shared_ptr<class Sampler> sampler;
	std::shared_ptr<class TextureView> view;
};

struct BindGroupDesc {
	std::string label;
	std::shared_ptr<class BindGroupLayout> layout;
	std::vector<BindGroupEntryDesc> entries;
};

struct TexelCopyTextureInfoDesc {
	std::shared_ptr<class Texture> texture;
	uint32_t mip_level = 0;
	uint32_t origin_x = 0;
	uint32_t origin_y = 0;
	uint32_t origin_z = 0;
	WGPUTextureAspect aspect = WGPUTextureAspect_Undefined;
};

struct TexelCopyBufferLayoutDesc {
	uint64_t offset = 0;
	uint32_t bytes_per_row = WGPU_COPY_STRIDE_UNDEFINED;
	uint32_t rows_per_image = WGPU_COPY_STRIDE_UNDEFINED;
};

struct TexelCopyBufferInfoDesc {
	std::shared_ptr<class Buffer> buffer;
	TexelCopyBufferLayoutDesc layout;
};

struct Extent3DDesc {
	uint32_t width = 0;
	uint32_t height = 0;
	uint32_t depth_or_array_layers = 1;
};

struct RenderPassColorAttachmentDesc {
	std::shared_ptr<class TextureView> view;
	std::shared_ptr<class TextureView> resolve_target;
	WGPULoadOp load_op = WGPULoadOp_Undefined;
	WGPUStoreOp store_op = WGPUStoreOp_Undefined;
	double clear_r = 0;
	double clear_g = 0;
	double clear_b = 0;
	double clear_a = 0;
	uint32_t depth_slice = WGPU_DEPTH_SLICE_UNDEFINED;
};

struct RenderPassDepthStencilAttachmentDesc {
	std::shared_ptr<class TextureView> view;
	WGPULoadOp depth_load_op = WGPULoadOp_Undefined;
	WGPUStoreOp depth_store_op = WGPUStoreOp_Undefined;
	float depth_clear_value = 1.0f;
	bool depth_read_only = false;
	WGPULoadOp stencil_load_op = WGPULoadOp_Undefined;
	WGPUStoreOp stencil_store_op = WGPUStoreOp_Undefined;
	uint32_t stencil_clear_value = 0;
	bool stencil_read_only = false;
};

struct QuerySetDescriptor {
	std::string label;
	WGPUQueryType type = WGPUQueryType_Timestamp;
	uint32_t count = 0;
};

struct PassTimestampWritesDesc {
	std::shared_ptr<class QuerySet> query_set;
	std::optional<uint32_t> beginning_index;
	std::optional<uint32_t> ending_index;
};

constexpr size_t kMaxRenderPassColorAttachments = 8;

/** Fixed storage for a pass's color attachments, bounded by WebGPU's limit of eight. */
class RenderPassColorAttachments {
public:
	bool push_back(RenderPassColorAttachmentDesc value) {
		if (count_ >= items_.size()) return false;
		items_[count_++] = std::move(value);
		return true;
	}
	bool empty() const { return count_ == 0; }
	size_t size() const { return count_; }
	const RenderPassColorAttachmentDesc* data() const { return items_.data(); }
	const RenderPassColorAttachmentDesc* begin() const { return items_.data(); }
	const RenderPassColorAttachmentDesc* end() const { return items_.data() + count_; }

private:
	std::array<RenderPassColorAttachmentDesc, kMaxRenderPassColorAttachments> items_{};
	size_t count_ = 0;
};

struct RenderPassDesc {
	std::string label;
	RenderPassColorAttachments color_attachments;
	std::optional<RenderPassDepthStencilAttachmentDesc> depth_stencil;
	std::optional<PassTimestampWritesDesc> timestamp_writes;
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
bool AddressModeFromString(const std::string& name, WGPUAddressMode* mode);
bool FilterModeFromString(const std::string& name, WGPUFilterMode* mode);
bool MipmapFilterModeFromString(const std::string& name, WGPUMipmapFilterMode* mode);
bool CompareFunctionFromString(const std::string& name, WGPUCompareFunction* function);
bool BlendFactorFromString(const std::string& name, WGPUBlendFactor* factor);
bool BlendOperationFromString(const std::string& name, WGPUBlendOperation* operation);
bool StencilOperationFromString(const std::string& name, WGPUStencilOperation* operation);
bool LoadOpFromString(const std::string& name, WGPULoadOp* op);
bool StoreOpFromString(const std::string& name, WGPUStoreOp* op);
bool IndexFormatFromString(const std::string& name, WGPUIndexFormat* format);
bool VertexFormatFromString(const std::string& name, WGPUVertexFormat* format);
bool VertexStepModeFromString(const std::string& name, WGPUVertexStepMode* mode);
bool BufferBindingTypeFromString(const std::string& name, WGPUBufferBindingType* type);
bool SamplerBindingTypeFromString(const std::string& name, WGPUSamplerBindingType* type);
bool TextureSampleTypeFromString(const std::string& name, WGPUTextureSampleType* type);
bool StorageTextureAccessFromString(const std::string& name, WGPUStorageTextureAccess* access);
bool TextureAspectFromString(const std::string& name, WGPUTextureAspect* aspect);

class Bridge;
class Adapter;
class Device;
class Buffer;
struct PendingBufferMap;
class Texture;
class TextureView;
class QuerySet;
class ShaderModule;
class RenderPipeline;
class ComputePipeline;
class BindGroupLayout;
class PipelineLayout;
class Sampler;
class BindGroup;
class CommandEncoder;
class CommandBuffer;
class RenderPassEncoder;
class ComputePassEncoder;
class CanvasContext;
class Queue;

// Owns the Dawn instance, the platform's surface and the Dawn event processing for one JavaScript
// context. The host event loop polls ProcessEvents on the JavaScript thread, and asynchronous
// callbacks use WGPUCallbackMode_AllowProcessEvents so their completions run on that thread too.
class Bridge : public std::enable_shared_from_this<Bridge>, private WindowSurfaceSystem {
public:
	explicit Bridge(Platform& platform);
	~Bridge() override;

	Bridge(const Bridge&) = delete;
	Bridge& operator=(const Bridge&) = delete;

	bool Initialize(std::string* error);
	// Gives the window's surface back. The next bridge draws to the same window, so this comes before
	// the rest of the end. The GPU says no word to the script from here on.
	void ReleaseWindow();
	// Hands every device that still lives and the library to the process-wide reaper thread. The script
	// thread never waits for a device end. A second call, also from the destructor, does nothing more.
	void Stop();
	// Tells the reaper that the script context is gone, so no script-side GPU call can run any more.
	void ScriptContextReleased();
	// Waits until ScriptContextReleased. Called on the reaper thread.
	void WaitForContextRelease();
	// True once Stop has handed the bridge to the reaper.
	bool handedOff() const;
	// Hands one device handle that still has builds in work to the reaper: it is destroyed after the
	// script context is gone. Used by a device that is destroyed while its builds run.
	void RetireEndingHandle(WGPUDevice handle);
	// The reaper records each job that carries a bridge and calls back when its work is done.
	void ReaperJobQueued();
	void ReaperJobDone();
	void ProcessEvents();

	Platform& platform() { return platform_; }
	WGPUInstance instance() const { return instance_; }
	WindowSurface& window_surface() { return window_surface_; }
	void KeepAlive(std::shared_ptr<void> box);
	// Null on a platform that keeps no compiled shaders.
	ShaderStore* shader_store() const { return shader_store_; }
	// Counts the pipelines that the driver builds in the background.
	void PipelineBuildBegins() { ++open_pipeline_builds_; }
	void PipelineBuildEnds() { --open_pipeline_builds_; }
	void SetDefer(std::function<bool(const std::function<void()>&)> defer);
	// Sets the question whether the app ends, which a script that waits for the GPU asks. Call it before
	// that script starts. Its wait then stops at once, so the script can save, and the stop of the
	// bridge waits for the window instead.
	void SetMustEnd(std::function<bool()> must_end) { must_end_ = std::move(must_end); }
	bool EndRequested() const { return must_end_ && must_end_(); }
	// Sets the question whether the library may get more pipeline builds now. Without it, it always may.
	void SetBuildsMayStart(std::function<bool()> may) { builds_may_start_ = std::move(may); }
	bool BuildsMayStart() const { return !builds_may_start_ || builds_may_start_(); }
	// Remembers a new device, so that the end of the bridge reaches it.
	void AddDevice(const std::shared_ptr<Device>& device);
	std::vector<std::shared_ptr<Device>> LiveDevices() const;
	// Waits for the canvas device's submitted work before presenting, for hold-mode captures
	// whose single software frame takes longer to render than the deferred present takes to run.
	// Disabling clears the flag for a later live drawing on the same bridge.
	void SetPresentAfterWork(bool enabled);
	void MarkCanvasTextureAcquired(const std::shared_ptr<CanvasContext>& canvas);
	void ScheduleCanvasPresent();
	void FlushCanvasPresent();
	// Presents a frame that still holds the canvas texture before a new frame draws into it.
	void PresentHeldCanvas();
	void RecordSurfacePresent(bool ok);
	uint64_t canvas_present_frames() const;
	uint64_t canvas_surface_present_calls() const;
	uint64_t canvas_surface_present_failures() const;

	struct ReplayProfileStats {
		uint64_t submit_calls = 0;
		double submit_ms = 0;
		uint64_t present_calls = 0;
		double present_ms = 0;
		uint64_t process_events_calls = 0;
		double process_events_ms = 0;
	};
	// Test-only timing of the queue submit, surface present and Dawn event processing calls.
	void SetReplayProfile(bool enabled);
	bool replay_profile_enabled() const { return replay_profile_enabled_.load(std::memory_order_acquire); }
	ReplayProfileStats ReplayProfile() const;
	void RecordReplaySubmit(double ms);
	void RecordReplayPresent(double ms);
	void RecordReplayProcessEvents(double ms);

	void RequestAdapter(
		const AdapterOptions& options,
		std::function<void(std::shared_ptr<Adapter>, std::string)> done);

private:
	friend class Device;
	uint64_t WindowGeneration() const override;
	uint64_t WindowId() const override;
	WGPUSurface CreateSurface() override;
	void ReleaseSurface(WGPUSurface surface) override;
	bool FreesImagesInUse() const override;
	WorkMark MarkWork(const DeviceReference& device) override;
	WorkMark SubmitMark(const DeviceReference& device) override;
	bool WaitForWork(
		const DeviceReference& device, const WorkMark& mark,
		std::chrono::milliseconds limit) override;
	PreviousRelease WaitForPreviousRelease(uint64_t window) override;
	bool DeviceCanTick(const DeviceReference& device) const;
	// True while a frame holds the canvas's texture.
	bool HasPendingCanvas() const;

	void WaitForWorkAndPresent(std::shared_ptr<CanvasContext> canvas, uint64_t serial);
	void FailCanvasPresentWait(WGPUQueueWorkDoneStatus status, const std::string& message);
	void PresentCanvasNow(std::shared_ptr<CanvasContext> canvas);

	Platform& platform_;
	WGPUInstance instance_ = nullptr;
	ShaderStore* shader_store_ = nullptr;
	std::atomic<size_t> open_pipeline_builds_{0};
	WindowSurface window_surface_{*this};
	// Guards the hand-off to the reaper and the context-release signal. The reaper reads the signal.
	std::mutex stop_mutex_;
	std::mutex state_mutex_;
	std::condition_variable state_cv_;
	bool stop_entered_ = false;
	std::atomic<bool> window_released_{false};
	ReaperHold held_surface_;
	std::atomic<bool> handed_off_{false};
	bool context_released_ = false;
	std::mutex boxes_mutex_;
	std::vector<std::shared_ptr<void>> boxes_;
	mutable std::mutex present_mutex_;
	std::weak_ptr<CanvasContext> pending_present_;
	std::function<bool(const std::function<void()>&)> defer_;
	std::function<void()> present_task_;
	std::function<bool()> must_end_;
	std::function<bool()> builds_may_start_;
	// Only the script's thread touches these.
	std::vector<std::weak_ptr<Device>> devices_;
	bool present_scheduled_ = false;
	bool present_after_work_ = false;
	uint64_t submit_serial_ = 0;
	uint64_t present_frames_ = 0;
	uint64_t surface_present_calls_ = 0;
	uint64_t surface_present_failures_ = 0;
	std::atomic<bool> replay_profile_enabled_{false};
	mutable std::mutex replay_profile_mutex_;
	ReplayProfileStats replay_profile_{};
};

class Adapter : public std::enable_shared_from_this<Adapter> {
public:
	Adapter(
		std::shared_ptr<Bridge> bridge, WGPUAdapter handle, AdapterInfoData info,
		std::vector<WGPUFeatureName> features, WGPULimits limits,
		CompatibilityLimits compatibility_limits, WGPUFeatureLevel feature_level);
	~Adapter();

	Adapter(const Adapter&) = delete;
	Adapter& operator=(const Adapter&) = delete;

	WGPUAdapter handle() const { return handle_; }
	const AdapterInfoData& info() const { return info_; }
	const std::vector<WGPUFeatureName>& features() const { return features_; }
	const WGPULimits& limits() const { return limits_; }
	const CompatibilityLimits& compatibility_limits() const { return compatibility_limits_; }
	WGPUFeatureLevel feature_level() const { return feature_level_; }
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
	CompatibilityLimits compatibility_limits_{};
	WGPUFeatureLevel feature_level_ = WGPUFeatureLevel_Core;
};

/** Persistent listener for one queue's work completions, kept alive by the bridge. */
class QueueWorkDoneChannel {
public:
	void SetHandler(std::function<void()> handler);
	bool HasHandler() const;
	void Notify();

private:
	mutable std::mutex mutex_;
	std::shared_ptr<std::function<void()>> handler_;
};

class Device : public std::enable_shared_from_this<Device> {
public:
	using LostHandler = std::function<void(WGPUDeviceLostReason, const std::string&, bool)>;
	using ErrorHandler = std::function<void(WGPUErrorType, const std::string&)>;

	Device(
		std::shared_ptr<Bridge> bridge, std::shared_ptr<Adapter> adapter, WGPUDevice handle,
		std::vector<WGPUFeatureName> features, WGPULimits limits,
		CompatibilityLimits compatibility_limits, std::shared_ptr<void> box,
		ShaderStore::Reader* reader);
	~Device();

	Device(const Device&) = delete;
	Device& operator=(const Device&) = delete;

	WGPUDevice handle() const { return handle_; }
	WGPUQueue queue() const;
	const std::shared_ptr<Adapter>& adapter() const { return adapter_; }
	const std::vector<WGPUFeatureName>& features() const { return features_; }
	const WGPULimits& limits() const { return limits_; }
	const CompatibilityLimits& compatibility_limits() const { return compatibility_limits_; }
	bool HasFeature(WGPUFeatureName feature) const;

	void SetLostHandler(LostHandler handler);
	void SetErrorHandler(ErrorHandler handler);
	void NotifyLost(WGPUDeviceLostReason reason, const std::string& message);
	void NotifyError(WGPUErrorType type, const std::string& message);
	// Ends this device when the driver refused a pipeline because of shaders of an earlier start, so that
	// the engine's restart makes the pipeline from its source.
	void PipelineRefused(uint64_t pipeline);
	void PipelineBuildEnds(
		WGPUCreatePipelineAsyncStatus status, const std::string& message, uint64_t pipeline);
	// Makes a pipeline at once with `make`, and tells the shader store how it went.
	template <typename Make> auto MakePipeline(uint64_t pipeline, const Make& make);
	// The same for an error of a pipeline that is made at once, or that Dawn makes for its own work.
	void NoteError(WGPUErrorType type, const std::string& message);
	// Tells the shader store about the end of the picture that was handed over just now, when the
	// store asks for one.
	void WatchPicture();
	// Counts the pixels of one render pass for the shader store.
	void CountPass(uint64_t pixels);
	void Destroy();
	// Drops the builds that wait, and tells the script nothing more.
	void Silence();
	// Hands waiting pipeline builds to the library, as far as the bridge and the queue allow.
	void StartBuilds();
	// Notes that the library has answered a build (script thread, devices that are not silenced).
	void BuildAnswered();
	// Destroys the device after the last build's answer was delivered, when a destroy waited for it.
	void AfterBuildAnswer();
	// Ends this device on the reaper thread: destroys it there and lets its builds answer on that thread.
	void EndOnReaper();
	bool silenced() const { return silenced_.load(std::memory_order_acquire); }
	const BuildQueue& builds() const { return builds_; }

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
	std::shared_ptr<BindGroupLayout> CreateBindGroupLayout(
		const BindGroupLayoutDesc& descriptor, std::string* error);
	std::shared_ptr<PipelineLayout> CreatePipelineLayout(
		const PipelineLayoutDesc& descriptor, std::string* error);
	std::shared_ptr<Sampler> CreateSampler(const SamplerDesc& descriptor, std::string* error);
	std::shared_ptr<BindGroup> CreateBindGroup(const BindGroupDesc& descriptor, std::string* error);
	std::shared_ptr<ComputePipeline> CreateComputePipeline(
		const ComputePipelineDesc& descriptor, std::string* error);
	std::shared_ptr<QuerySet> CreateQuerySet(
		const QuerySetDescriptor& descriptor, std::string* error);
	void CreateComputePipelineAsync(
		const ComputePipelineDesc& descriptor,
		std::function<void(
			std::shared_ptr<ComputePipeline>, WGPUCreatePipelineAsyncStatus, std::string)>
			done);
	std::shared_ptr<CommandEncoder> CreateCommandEncoder(
		const std::string& label, std::string* error);
	void WriteBuffer(
		const std::shared_ptr<Buffer>& buffer, uint64_t buffer_offset, const uint8_t* data,
		size_t size, std::string* error);
	void WriteTexture(
		const std::shared_ptr<Texture>& texture, const TexelCopyTextureInfoDesc& destination,
		const uint8_t* data, size_t size, const TexelCopyBufferLayoutDesc& data_layout,
		const Extent3DDesc& write_size, std::string* error);
	void Submit(const std::vector<std::shared_ptr<CommandBuffer>>& commands, std::string* error);
	void Submit(const std::shared_ptr<CommandBuffer>& command, std::string* error);
	// True while the device can receive another GPU submission.
	bool QueueWorkAllowed() const;
	// Waits until the queue has room for another batch of the given size. False when no work may go.
	bool ReserveQueueWork(size_t bytes, bool submit);
	// Notes a submitted queue operation, with its upload bytes, for the in-flight bound.
	WorkMark NoteQueueWork(size_t bytes, bool submit);
	// Waits for a large upload to finish before the script posts more work.
	void WaitAfterLargeWrite(const WorkMark& mark, size_t bytes);
	// Sets whether the uploads that follow belong to a drawn frame.
	void SetDrawnFrameUploads(bool enabled) { uploads_.SetDrawnFrame(enabled); }
	// True while the library may process events for this device without a device end running.
	bool CanTick() const {
		return DeviceCanTickNow(destroyed_, destroy_pending_,
			lost_.load(std::memory_order_acquire));
	}
	void PushErrorScope(WGPUErrorFilter filter, std::string* error);
	void PopErrorScope(
		std::function<void(WGPUPopErrorScopeStatus, WGPUErrorType, std::string)> done,
		std::string* error);
	void OnSubmittedWorkDone(
		std::function<void(WGPUQueueWorkDoneStatus, std::string)> done,
		std::string* error);
	void SetWorkDoneHandler(std::function<void()> handler);
	void RequestWorkDoneNotification(std::string* error);

private:
	void SubmitHandles(const WGPUCommandBuffer* handles, size_t count, bool any_commands);
	void AddBuild(std::function<void()> build);

	std::shared_ptr<Bridge> bridge_;
	std::shared_ptr<Adapter> adapter_;
	WGPUDevice handle_ = nullptr;
	WGPUQueue queue_ = nullptr;
	std::vector<WGPUFeatureName> features_;
	WGPULimits limits_{};
	CompatibilityLimits compatibility_limits_{};
	std::shared_ptr<void> box_;
	ShaderStore::Reader* const reader_;
	// Whether a pipeline is made at once now, whether the driver refused it, and the open error scopes,
	// which would keep that answer to themselves.
	bool makes_pipeline_ = false;
	bool pipeline_refused_ = false;
	int open_error_scopes_ = 0;
	std::shared_ptr<QueueWorkDoneChannel> work_done_;
	PendingUploads uploads_;
	BuildQueue builds_;
	// Keeps the device while builds wait, as a build that runs does. The end of the bridge lets go.
	std::shared_ptr<Device> held_by_builds_;
	// Set by Silence at a close: no handler runs and the reaper owns the device's end.
	std::atomic<bool> silenced_{false};
	std::atomic<bool> lost_{false};
	// Script thread only. A destroy that waits for the builds handed over to answer.
	bool destroy_pending_ = false;
	bool destroyed_ = false;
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
	std::shared_ptr<Device> device() const { return device_; }
	bool mapped_at_creation() const { return mapped_at_creation_; }
	bool destroyed() const;
	bool mapped() const;
	bool mapped_for_write() const;

	void MapAsync(
		WGPUMapMode mode, uint64_t offset, uint64_t size,
		std::function<void(WGPUMapAsyncStatus, std::string)> done, std::string* error);
	void MapAsyncComplete(
		const std::shared_ptr<PendingBufferMap>& pending, WGPUMapAsyncStatus status,
		std::string message);
	const void* MappedConstRange(uint64_t offset, uint64_t size, std::string* error);
	void* MappedRange(uint64_t offset, uint64_t size, std::string* error);
	void Unmap();
	void Destroy();

private:
	struct MappedRangeRecord {
		uint64_t offset = 0;
		uint64_t size = 0;
	};

	bool ValidateMapRequest(
		WGPUMapMode mode, uint64_t offset, uint64_t size, std::string* error) const;
	bool CheckMappedRange(uint64_t offset, uint64_t size, std::string* error);

	std::shared_ptr<Device> device_;
	WGPUBuffer handle_;
	uint64_t size_ = 0;
	WGPUBufferUsage usage_ = WGPUBufferUsage_None;
	std::string label_;
	bool mapped_at_creation_ = false;
	mutable std::mutex mapping_mutex_;
	bool destroyed_ = false;
	bool mapped_ = false;
	bool mapping_ = false;
	WGPUMapMode map_mode_ = WGPUMapMode_None;
	uint64_t map_offset_ = 0;
	uint64_t map_size_ = 0;
	std::vector<uint8_t> read_shadow_;
	std::vector<MappedRangeRecord> mapped_ranges_;
	std::shared_ptr<PendingBufferMap> pending_map_;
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

class QuerySet : public std::enable_shared_from_this<QuerySet> {
public:
	QuerySet(std::shared_ptr<Device> device, WGPUQuerySet handle, const QuerySetDescriptor& descriptor);
	~QuerySet();

	QuerySet(const QuerySet&) = delete;
	QuerySet& operator=(const QuerySet&) = delete;

	WGPUQuerySet handle() const { return handle_; }
	WGPUQueryType type() const { return descriptor_.type; }
	uint32_t count() const { return descriptor_.count; }
	const std::string& label() const { return descriptor_.label; }
	std::shared_ptr<Device> device() const { return device_; }
	bool destroyed() const { return destroyed_; }
	void Destroy();

private:
	std::shared_ptr<Device> device_;
	WGPUQuerySet handle_;
	QuerySetDescriptor descriptor_;
	bool destroyed_ = false;
};

class TextureView {
public:
	TextureView(std::shared_ptr<Texture> texture, WGPUTextureView handle, uint32_t base_mip_level);
	~TextureView();

	TextureView(const TextureView&) = delete;
	TextureView& operator=(const TextureView&) = delete;

	WGPUTextureView handle() const { return handle_; }
	// The size of the view's first level.
	uint64_t pixels() const { return pixels_; }

private:
	std::shared_ptr<Texture> texture_;
	WGPUTextureView handle_;
	uint64_t pixels_;
};

struct CanvasConfiguration {
	std::shared_ptr<Device> device;
	uint32_t width = 0;
	uint32_t height = 0;
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	AlphaMode alpha_mode = AlphaMode::Opaque;
	WGPUTextureUsage usage = WGPUTextureUsage_RenderAttachment;
	std::vector<WGPUTextureFormat> view_formats;
};

// One WebGPU canvas context tied to the platform surface. Repeated calls return the same context.
// On a platform with a native window it configures Dawn's surface. On the windowless host, and in a
// frame whose window is missing, changing or refused, it owns an offscreen texture of the
// configured size and format. Each later frame tries the window again.
class CanvasContext : public std::enable_shared_from_this<CanvasContext> {
public:
	explicit CanvasContext(std::shared_ptr<Bridge> bridge);
	~CanvasContext();

	CanvasContext(const CanvasContext&) = delete;
	CanvasContext& operator=(const CanvasContext&) = delete;

	uint32_t width() const { return width_; }
	uint32_t height() const { return height_; }
	bool configured() const { return configured_; }
	uint64_t texture_generation() const { return texture_generation_; }
	const CanvasConfiguration& configuration() const { return configuration_; }
	std::shared_ptr<Device> device() const { return configuration_.device; }
	bool Resize(uint32_t width, uint32_t height, std::string* error);
	bool Configure(const CanvasConfiguration& configuration, std::string* error);
	void Unconfigure();
	// Presents a previous frame that still holds the canvas texture before the next frame draws.
	void PresentHeldFrame();
	std::shared_ptr<Texture> GetCurrentTexture(std::string* error);
	bool PresentSurface(std::string* error);

private:
	enum class WindowResult { Ready, Refused, Failed };

	bool ApplyConfiguration(const CanvasConfiguration& configuration, std::string* error);
	// Configures the window's surface. Refused means that the window is not usable in this frame.
	WindowResult ConfigureWindow(
		const CanvasConfiguration& configuration, const SurfaceConfiguration& platform_config,
		std::string* error);
	bool ConfigureOffscreen(const CanvasConfiguration& configuration, std::string* error);
	// Takes a window that refused a frame. Returns false with the reason when it refused for so long
	// that the app must learn of it.
	bool AcceptRefusal(const std::string& reason, std::string* error);
	// Makes this the canvas's configuration and ends the current frame's texture.
	void Adopt(const CanvasConfiguration& configuration);
	std::shared_ptr<Texture> AcquireWindowTexture(std::string* refusal);
	bool RevalidateSurface(std::string* error);
	void ExpireTexture();

	std::shared_ptr<Bridge> bridge_;
	uint32_t width_ = 300;
	uint32_t height_ = 150;
	CanvasConfiguration configuration_{};
	bool configured_ = false;
	bool surface_configured_ = false;
	uint64_t surface_generation_ = 0;
	uint64_t texture_generation_ = 0;
	std::string refusal_;
	std::shared_ptr<Texture> offscreen_;
	std::shared_ptr<Texture> current_;
};

class ShaderModule {
public:
	ShaderModule(
		std::shared_ptr<Device> device, WGPUShaderModule handle, std::string label, uint64_t number);
	~ShaderModule();

	ShaderModule(const ShaderModule&) = delete;
	ShaderModule& operator=(const ShaderModule&) = delete;

	WGPUShaderModule handle() const { return handle_; }
	const std::string& label() const { return label_; }
	// The number of the shader's text, or zero on a device that uses no shader store.
	uint64_t number() const { return number_; }

private:
	std::shared_ptr<Device> device_;
	WGPUShaderModule handle_;
	std::string label_;
	uint64_t number_;
};

class RenderPipeline {
public:
	RenderPipeline(std::shared_ptr<Device> device, WGPURenderPipeline handle, std::string label);
	~RenderPipeline();

	RenderPipeline(const RenderPipeline&) = delete;
	RenderPipeline& operator=(const RenderPipeline&) = delete;

	WGPURenderPipeline handle() const { return handle_; }
	const std::string& label() const { return label_; }
	std::shared_ptr<BindGroupLayout> GetBindGroupLayout(uint32_t index, std::string* error);

private:
	std::shared_ptr<Device> device_;
	WGPURenderPipeline handle_;
	std::string label_;
};

class ComputePipeline {
public:
	ComputePipeline(std::shared_ptr<Device> device, WGPUComputePipeline handle, std::string label);
	~ComputePipeline();

	ComputePipeline(const ComputePipeline&) = delete;
	ComputePipeline& operator=(const ComputePipeline&) = delete;

	WGPUComputePipeline handle() const { return handle_; }
	const std::string& label() const { return label_; }
	std::shared_ptr<BindGroupLayout> GetBindGroupLayout(uint32_t index, std::string* error);

private:
	std::shared_ptr<Device> device_;
	WGPUComputePipeline handle_;
	std::string label_;
};

class BindGroupLayout {
public:
	BindGroupLayout(std::shared_ptr<Device> device, WGPUBindGroupLayout handle, std::string label);
	~BindGroupLayout();

	BindGroupLayout(const BindGroupLayout&) = delete;
	BindGroupLayout& operator=(const BindGroupLayout&) = delete;

	WGPUBindGroupLayout handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPUBindGroupLayout handle_;
	std::string label_;
};

class PipelineLayout {
public:
	PipelineLayout(
		std::shared_ptr<Device> device, WGPUPipelineLayout handle, std::string label,
		std::vector<std::shared_ptr<BindGroupLayout>> layouts);
	~PipelineLayout();

	PipelineLayout(const PipelineLayout&) = delete;
	PipelineLayout& operator=(const PipelineLayout&) = delete;

	WGPUPipelineLayout handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPUPipelineLayout handle_;
	std::string label_;
	std::vector<std::shared_ptr<BindGroupLayout>> layouts_;
};

class Sampler {
public:
	Sampler(std::shared_ptr<Device> device, WGPUSampler handle, std::string label);
	~Sampler();

	Sampler(const Sampler&) = delete;
	Sampler& operator=(const Sampler&) = delete;

	WGPUSampler handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPUSampler handle_;
	std::string label_;
};

class BindGroup {
public:
	BindGroup(std::shared_ptr<Device> device, WGPUBindGroup handle, std::string label);
	~BindGroup();

	BindGroup(const BindGroup&) = delete;
	BindGroup& operator=(const BindGroup&) = delete;

	WGPUBindGroup handle() const { return handle_; }
	const std::string& label() const { return label_; }

private:
	std::shared_ptr<Device> device_;
	WGPUBindGroup handle_;
	std::string label_;
};

class CommandBuffer {
public:
	CommandBuffer(std::shared_ptr<Device> device, WGPUCommandBuffer handle);
	~CommandBuffer();

	CommandBuffer(const CommandBuffer&) = delete;
	CommandBuffer& operator=(const CommandBuffer&) = delete;

	WGPUCommandBuffer handle() const { return handle_; }

private:
	std::shared_ptr<Device> device_;
	WGPUCommandBuffer handle_;
};

class CommandEncoder;

class RenderPassEncoder {
public:
	RenderPassEncoder(
		std::shared_ptr<Device> device, WGPURenderPassEncoder handle,
		std::shared_ptr<CommandEncoder> encoder, uint64_t pixels);
	~RenderPassEncoder();

	RenderPassEncoder(const RenderPassEncoder&) = delete;
	RenderPassEncoder& operator=(const RenderPassEncoder&) = delete;

	bool SetPipeline(
		const std::shared_ptr<RenderPipeline>& pipeline, std::string* error);
	bool SetBindGroup(
		uint32_t index, const std::shared_ptr<BindGroup>& group,
		const uint32_t* dynamic_offsets, uint32_t dynamic_offset_count, std::string* error);
	bool SetVertexBuffer(
		uint32_t slot, const std::shared_ptr<Buffer>& buffer, uint64_t offset,
		std::optional<uint64_t> size, std::string* error);
	bool SetIndexBuffer(
		const std::shared_ptr<Buffer>& buffer, WGPUIndexFormat format, uint64_t offset,
		std::optional<uint64_t> size, std::string* error);
	bool Draw(
		uint32_t vertex_count, uint32_t instance_count, uint32_t first_vertex,
		uint32_t first_instance, std::string* error);
	bool DrawIndexed(
		uint32_t index_count, uint32_t instance_count, uint32_t first_index,
		int32_t base_vertex, uint32_t first_instance, std::string* error);
	bool DrawIndirect(
		const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error);
	bool DrawIndexedIndirect(
		const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error);
	bool SetViewport(
		float x, float y, float width, float height, float min_depth, float max_depth,
		std::string* error);
	bool SetScissorRect(
		uint32_t x, uint32_t y, uint32_t width, uint32_t height, std::string* error);
	bool SetBlendConstant(double r, double g, double b, double a, std::string* error);
	bool SetStencilReference(uint32_t reference, std::string* error);
	void End();

private:
	bool CheckOpen(std::string* error) const;

	std::shared_ptr<Device> device_;
	std::shared_ptr<CommandEncoder> encoder_;
	WGPURenderPassEncoder handle_;
	bool ended_ = false;
	// The pixels that the pass can draw: its largest viewport, or its whole target.
	uint64_t pixels_;
	uint64_t viewport_pixels_ = 0;
};

class ComputePassEncoder {
public:
	ComputePassEncoder(
		std::shared_ptr<Device> device, WGPUComputePassEncoder handle,
		std::shared_ptr<CommandEncoder> encoder);
	~ComputePassEncoder();

	ComputePassEncoder(const ComputePassEncoder&) = delete;
	ComputePassEncoder& operator=(const ComputePassEncoder&) = delete;

	bool SetPipeline(
		const std::shared_ptr<ComputePipeline>& pipeline, std::string* error);
	bool SetBindGroup(
		uint32_t index, const std::shared_ptr<BindGroup>& group,
		const uint32_t* dynamic_offsets, uint32_t dynamic_offset_count, std::string* error);
	bool DispatchWorkgroups(
		uint32_t x, uint32_t y, uint32_t z, std::string* error);
	bool DispatchWorkgroupsIndirect(
		const std::shared_ptr<Buffer>& buffer, uint64_t offset, std::string* error);
	void End();

private:
	bool CheckOpen(std::string* error) const;

	std::shared_ptr<Device> device_;
	std::shared_ptr<CommandEncoder> encoder_;
	WGPUComputePassEncoder handle_;
	bool ended_ = false;
};

class CommandEncoder : public std::enable_shared_from_this<CommandEncoder> {
public:
	CommandEncoder(std::shared_ptr<Device> device, WGPUCommandEncoder handle, std::string label);
	~CommandEncoder();

	CommandEncoder(const CommandEncoder&) = delete;
	CommandEncoder& operator=(const CommandEncoder&) = delete;

	bool finished() const { return finished_; }
	const std::string& label() const { return label_; }

	std::shared_ptr<RenderPassEncoder> BeginRenderPass(
		const RenderPassDesc& descriptor, std::string* error);
	std::shared_ptr<ComputePassEncoder> BeginComputePass(
		const std::string& label,
		const std::optional<PassTimestampWritesDesc>& timestamp_writes, std::string* error);
	bool ResolveQuerySet(
		const std::shared_ptr<QuerySet>& query_set, uint32_t first_query, uint32_t query_count,
		const std::shared_ptr<Buffer>& destination, uint64_t destination_offset,
		std::string* error);
	bool CopyBufferToBuffer(
		const std::shared_ptr<Buffer>& source, uint64_t source_offset,
		const std::shared_ptr<Buffer>& destination, uint64_t destination_offset, uint64_t size,
		std::string* error);
	bool CopyBufferToTexture(
		const TexelCopyBufferInfoDesc& source, const TexelCopyTextureInfoDesc& destination,
		const Extent3DDesc& copy_size, std::string* error);
	bool CopyTextureToBuffer(
		const TexelCopyTextureInfoDesc& source, const TexelCopyBufferInfoDesc& destination,
		const Extent3DDesc& copy_size, std::string* error);
	bool CopyTextureToTexture(
		const TexelCopyTextureInfoDesc& source, const TexelCopyTextureInfoDesc& destination,
		const Extent3DDesc& copy_size, std::string* error);
	bool ClearBuffer(
		const std::shared_ptr<Buffer>& buffer, uint64_t offset, uint64_t size,
		std::string* error);
	std::shared_ptr<CommandBuffer> Finish(std::string* error);

private:
	bool CheckOpen(std::string* error) const;

	std::shared_ptr<Device> device_;
	WGPUCommandEncoder handle_;
	std::string label_;
	bool finished_ = false;
};

} // namespace null3d::host::webgpu
