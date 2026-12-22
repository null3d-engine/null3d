#pragma once

#include "webgpu_bridge.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace null3d::host::webgpu {

class ReplayTimer;
struct ReplayAsyncMemory;
struct ReplayRetiredTextures;

// The GPU resources that a sky map keeps, registered by the host so that stages of it run here.
// One draw of a reflection probe's filter, registered by the host so that the filter runs here.
struct ProbeDraw {
	std::shared_ptr<TextureView> view;
	std::shared_ptr<RenderPipeline> pipeline;
	std::shared_ptr<BindGroup> group;
	uint32_t offset = 0;
};

struct SkyMapResources {
	std::shared_ptr<Texture> chain;
	std::shared_ptr<Texture> fresh;
	std::shared_ptr<Texture> staging;
	std::shared_ptr<Texture> capture_target;
	std::shared_ptr<Buffer> strip;
	std::shared_ptr<Buffer> finished;
	std::shared_ptr<Buffer> uniforms;
	std::shared_ptr<Buffer> sky;
	std::shared_ptr<Buffer> layer_values;
	std::shared_ptr<Buffer> capture_step;
	std::shared_ptr<RenderPipeline> pipeline_sky;
	std::shared_ptr<RenderPipeline> pipeline_panorama;
	std::shared_ptr<RenderPipeline> pipeline_blend;
	std::shared_ptr<RenderPipeline> pipeline_prefilter;
	std::shared_ptr<RenderPipeline> pipeline_layer_sky;
	std::shared_ptr<RenderPipeline> pipeline_layer_panorama;
	std::shared_ptr<RenderPipeline> pipeline_feedback;
	std::shared_ptr<RenderPipeline> pipeline_cloud_sky;
	std::shared_ptr<RenderPipeline> pipeline_cloud_panorama;
	std::shared_ptr<BindGroup> group_sky;
	std::shared_ptr<BindGroup> group_chain;
	std::shared_ptr<BindGroup> group_blend;
	std::shared_ptr<BindGroup> group_layer_sky;
	std::shared_ptr<BindGroup> group_layer_panorama;
	std::shared_ptr<BindGroup> group_panorama;
	std::shared_ptr<BindGroup> group_cloud_sky;
	std::shared_ptr<BindGroup> group_cloud_panorama;
	std::shared_ptr<BindGroup> group_noise;
	std::shared_ptr<BindGroup> group_capture;
	uint32_t panorama_id = 0;
	uint32_t noise_id = 0;
	uint32_t layer_id = 0;
	uint32_t light_id = 0;
	uint32_t cloud_steps = 0;
};

// Holds the draw-list resource tables and the command encoder of one replay session. Rust decodes
// commands and drives the state machine; this class resolves draw-list ids to Dawn objects and
// records their operations on the device.
class ReplaySession {
public:
	ReplaySession(
		std::shared_ptr<Device> device, std::shared_ptr<CanvasContext> canvas,
		WGPUTextureFormat canvas_format);
	~ReplaySession();

	ReplaySession(const ReplaySession&) = delete;
	ReplaySession& operator=(const ReplaySession&) = delete;

	// Starts preparing a new frame: presents a previous frame whose deferred present is still pending.
	void BeginFrame();
	// Sets whether the uploads of this frame belong to a drawn frame.
	void SetFrameDraws(bool drawn);

	// Host registrations for objects that the pipeline and image controllers own.
	void RegisterLayout(uint32_t id, std::shared_ptr<BindGroupLayout> layout);
	void ClearLayout(uint32_t id);
	void SetRenderPipelineSlot(
		uint32_t id, std::shared_ptr<RenderPipeline> pipeline, bool lines);
	void ClearRenderPipeline(uint32_t id);
	void SetComputePipelineSlot(uint32_t id, std::shared_ptr<ComputePipeline> pipeline);
	void ClearComputePipeline(uint32_t id);
	// Registers decoded pixels under an image id. The format is the draw-list code for RGBA8 or
	// BGRA8 pixels, so uploads can match the destination texture's channel order.
	void SetImage(
		uint32_t id, uint32_t width, uint32_t height, uint32_t format,
		std::vector<uint8_t> pixels);
	int32_t ReleaseImage(uint32_t id);
	void ClearImage(uint32_t id);

	using PipelineCallback = std::function<bool(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error)>;
	using GeneratorCallback = std::function<bool(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error)>;
	enum class GeneratorSetupResult { Handled, Fallback, Error };
	using GeneratorSetupCallback = std::function<GeneratorSetupResult(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error)>;
	void SetPipelineCallback(PipelineCallback callback);
	void SetGeneratorCallback(GeneratorCallback callback);
	// Called once for a generator that has no native pipeline yet, to have the host register it.
	// A fallback result keeps the command on the generator callback path.
	void SetGeneratorSetupCallback(GeneratorSetupCallback callback);
	// Counts calls made to the setup callback since the session started.
	uint64_t GeneratorSetupCalls() const;
	// Counts the native generator handles the session currently holds.
	uint32_t SkyMapCount() const;
	uint32_t MipChainCount() const;
	uint32_t ProbeFilterCount() const;
	// Host-registered generator pipelines: kind 0 makes mip levels, kind 1 scales an image.
	void SetGeneratorPipeline(
		uint32_t kind, WGPUTextureFormat format, std::shared_ptr<RenderPipeline> pipeline);
	// Registers the resources of the sky map in texture `target_id` before its stages run here.
	bool SetSkyMap(uint32_t target_id, SkyMapResources resources, std::string* error);
	// Registers the draws of the probe filter that the next ProbeFilter command records.
	bool SetProbeFilter(std::vector<ProbeDraw> draws, std::string* error);
	// Resolves an image that the host owns when an upload names one that is not registered, and
	// hears when an upload releases an image.
	using ImageResolver = std::function<bool(uint32_t id, std::string* error)>;
	void SetImageResolver(ImageResolver resolver);
	void SetImageReleaseCallback(std::function<void(uint32_t id)> callback);
	using LayoutResolver = std::function<bool(uint32_t id, std::string* error)>;
	void SetLayoutResolver(LayoutResolver resolver);

	// Capture supplies an offscreen target in place of the canvas texture at target id 0.
	void SetCaptureTarget(std::shared_ptr<Texture> target);
	void ClearCaptureTarget();

	// Native timing over the device's timestamp queries. Each completed timed frame keeps the
	// engine frame number and timer slot it was recorded for until the host consumes it.
	bool StartTimer(std::string* error);
	bool BeginTimerFrame(uint32_t frame, bool* ring_full, std::string* error);
	bool TimerReady() const;
	uint32_t TimerReadyCount() const;
	uint32_t TimerResultFrame() const;
	uint32_t TimerResultSlot() const;
	void TimerConsume();
	void CancelTimerFrame();
	uint32_t TimerPassCount() const;
	uint32_t TimerRenderMask() const;
	const std::vector<double>& TimerTimes() const;
	const std::vector<uint32_t>& TimerPassLabels() const;
	const std::vector<uint32_t>& TimerPassScopes() const;

	// Textures replaced by a later creation wait for submitted work before destruction.
	uint32_t PendingRetiredTextureCount() const;

	// Accessors for generator callbacks and the host's statistics.
	std::shared_ptr<Texture> FindTexture(uint32_t id) const;
	uint32_t TextureToken(uint32_t id) const;
	std::shared_ptr<Buffer> FindBuffer(uint32_t id) const;
	std::shared_ptr<CommandEncoder> GetEncoder(std::string* error);
	uint64_t BufferBytes() const { return buffer_bytes_; }
	uint64_t TextureBytes() const;

	const std::string& error() const { return error_; }

	// Operations called through the C ABI. Each returns 0 on success or a negative status, and
	// leaves a detail string in error() when it fails.
	int32_t SetMemory(
		const uint8_t* base, uint64_t size, int32_t* slots, uint32_t slot_count);
	int32_t CreateBuffer(uint32_t id, uint32_t size, uint32_t usage);
	int32_t WriteBuffer(uint32_t id, uint32_t offset, uint32_t source, uint32_t size);
	int32_t DestroyBuffer(uint32_t id);
	int32_t CreateTexture(const uint32_t* operands);
	int32_t DestroyTexture(uint32_t id);
	int32_t CreateTextureView(const uint32_t* operands);
	int32_t CreateBindView(const uint32_t* operands);
	int32_t CreateSampler(const uint32_t* operands);
	int32_t CreateBindGroup(const uint32_t* operands, uint32_t entries);
	int32_t ClearBuffer(uint32_t id, uint32_t offset, uint32_t size);
	int32_t WriteTexture(const uint32_t* operands);
	int32_t UploadImage(const uint32_t* operands);
	int32_t ResizeCanvas(uint32_t width, uint32_t height);
	int32_t CreateRenderPipeline(const uint32_t* operands, uint32_t length);
	int32_t CreateComputePipeline(const uint32_t* operands, uint32_t length);
	int32_t DestroyPipeline(uint32_t id);
	int32_t SetPipeline(uint32_t id, uint32_t* ready, uint32_t* lines);
	int32_t SetComputePipeline(uint32_t id, uint32_t* ready);
	int32_t BeginRenderPass(
		const uint32_t* operands, uint32_t length, uint32_t label, uint32_t scope);
	int32_t EndRenderPass();
	int32_t SetBindGroup(
		uint32_t index, uint32_t group, const uint32_t* offsets, uint32_t count, bool rebuild);
	int32_t SetVertexBuffer(uint32_t slot, uint32_t buffer, uint32_t offset, uint32_t size);
	int32_t SetIndexBuffer(uint32_t buffer, uint32_t format, uint32_t offset, uint32_t size);
	int32_t SetViewport(
		uint32_t x, uint32_t y, uint32_t width, uint32_t height, float min_depth,
		float max_depth);
	int32_t SetScissor(uint32_t x, uint32_t y, uint32_t width, uint32_t height);
	int32_t Draw(
		uint32_t vertices, uint32_t instances, uint32_t first_vertex, uint32_t first_instance);
	int32_t DrawIndexed(
		uint32_t indices, uint32_t instances, uint32_t first_index, int32_t base_vertex,
		uint32_t first_instance);
	int32_t DrawIndexedIndirect(uint32_t buffer, uint32_t offset);
	int32_t BeginComputePass(uint32_t label, uint32_t scope);
	int32_t EndComputePass();
	int32_t Dispatch(uint32_t x, uint32_t y, uint32_t z);
	int32_t CopyBufferToBuffer(
		uint32_t source, uint32_t source_offset, uint32_t destination,
		uint32_t destination_offset, uint32_t size);
	int32_t CopyTextureToTexture(const uint32_t* operands);
	int32_t CopyTextureToBuffer(const uint32_t* operands);
	int32_t ReadBuffer(
		uint32_t buffer, uint32_t offset, uint32_t size, uint32_t destination, uint32_t slot);
	int32_t ClearTexture(uint32_t texture, uint32_t base_layer, uint32_t layer_count);
	int32_t GenerateMipmaps(uint32_t texture, uint32_t layer);
	int32_t GenerateTexture(const uint32_t* operands, uint32_t length);
	int32_t SkyMapStep(const uint32_t* operands, uint32_t length);
	int32_t ProbeFilter(const uint32_t* operands, uint32_t length);
	int32_t CopyIntoImage(const uint32_t* operands, uint32_t length);
	int32_t Submit();

private:
	struct TextureEntry {
		std::shared_ptr<Texture> texture;
		uint32_t format = 0;
		uint32_t width = 0;
		uint32_t height = 0;
		uint32_t layers = 0;
		uint32_t usage = 0;
		uint32_t samples = 1;
		uint32_t mips = 1;
		uint32_t view_dimension = 0;
	};

	struct BindingViewEntry {
		std::shared_ptr<TextureView> view;
		uint32_t dimension = 0;
	};

	struct BufferEntry {
		std::shared_ptr<Buffer> buffer;
		uint32_t usage = 0;
	};

	struct ImageEntry {
		uint32_t width = 0;
		uint32_t height = 0;
		uint32_t format = 0;
		std::vector<uint8_t> pixels;
	};

	struct PipelineSlot {
		std::shared_ptr<RenderPipeline> render;
		std::shared_ptr<ComputePipeline> compute;
		bool lines = false;
	};

	struct PendingRead {
		std::shared_ptr<Buffer> buffer;
		uint32_t offset = 0;
		uint32_t size = 0;
		uint32_t destination = 0;
		uint32_t slot = 0;
	};

	struct SkyMapState;

	void ClearError();
	int32_t Fail(const std::string& message);
	int32_t BeginOperation();
	bool OnOwnerThread(std::string* error) const;
	bool EnsureEncoder(std::string* error);
	bool TargetView(uint32_t id, std::shared_ptr<TextureView>* out, std::string* error);
	bool ColorView(
		uint32_t id, uint32_t resolve_id, std::shared_ptr<TextureView>* out, std::string* error);
	bool CanvasView(std::shared_ptr<TextureView>* out, std::string* error);
	bool ReleaseTexture(uint32_t id, std::string* error);
	bool MakeBindGroup(
		uint32_t id, const std::vector<uint32_t>& words, std::shared_ptr<BindGroup>* out,
		std::string* error);
	bool ProcessPipelineCommand(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error);
	bool ProcessGeneratorCommand(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error);
	GeneratorSetupResult EnsureGeneratorSetup(
		uint32_t op, const uint32_t* operands, uint32_t length, std::string* error);
	bool NativeGenerateMipmaps(
		uint32_t id, uint32_t layer, uint32_t levels, std::string* error);
	bool NativeCopyIntoImage(const uint32_t* operands, std::string* error);
	GeneratorSetupResult EnsureSkyMap(
		const uint32_t* operands, uint32_t length, SkyMapState** map, std::string* error);
	bool NativeSkyMapStep(
		SkyMapState* map, const uint32_t* operands, std::string* error);

	struct MipChain {
		uint32_t layer = 0;
		std::shared_ptr<RenderPipeline> pipeline;
		std::vector<std::shared_ptr<BindGroup>> groups;
		std::vector<RenderPassDesc> passes;
	};

	struct SkyPart {
		uint32_t step = 0;
		uint32_t first = 0;
		uint32_t faces = 0;
	};

	struct SkyStep {
		uint32_t level = 0;
		uint32_t size = 0;
		uint32_t row = 0;
		bool source_sky = false;
		bool into_chain = false;
		bool into_target = false;
	};

	struct SkyMapState {
		SkyMapResources resources;
		std::shared_ptr<Texture> target;
		uint32_t size = 0;
		uint32_t levels = 1;
		uint32_t chained = 1;
		uint32_t blend_from = 0;
		std::vector<SkyStep> steps;
		std::vector<std::vector<SkyPart>> stages;
		std::vector<uint32_t> offsets;
		std::shared_ptr<TextureView> staging_view;
		std::shared_ptr<TextureView> capture_view;
		bool NativeStage(const uint32_t* operands, const std::shared_ptr<Device>& device,
			const std::shared_ptr<CommandEncoder>& encoder, bool capture_active,
			const std::shared_ptr<Buffer>& readback, std::string* error);
		bool Draw(const uint32_t* operands, const std::shared_ptr<Device>& device,
			const std::shared_ptr<CommandEncoder>& encoder, std::string* error);
		bool CopyOut(const std::shared_ptr<CommandEncoder>& encoder, const SkyPart& part,
			std::string* error);
		bool CopyFaces(const std::shared_ptr<CommandEncoder>& encoder,
			const std::shared_ptr<Buffer>& from, uint32_t start,
			const std::shared_ptr<Texture>& into, uint32_t level, uint32_t first,
			uint32_t faces, std::string* error);
		bool Blend(const std::shared_ptr<Device>& device,
			const std::shared_ptr<CommandEncoder>& encoder, int32_t step, std::string* error);
		bool Capture(const std::shared_ptr<CommandEncoder>& encoder,
			const std::shared_ptr<Buffer>& readback, std::string* error);
	};

	std::shared_ptr<Device> device_;
	std::shared_ptr<CanvasContext> canvas_;
	WGPUTextureFormat canvas_format_ = WGPUTextureFormat_Undefined;
	std::thread::id owner_thread_;

	const uint8_t* memory_base_ = nullptr;
	uint64_t memory_size_ = 0;
	int32_t* control_slots_ = nullptr;
	uint32_t control_slot_count_ = 0;
	std::shared_ptr<ReplayAsyncMemory> memory_state_;

	std::unordered_map<uint32_t, BufferEntry> buffers_;
	std::unordered_map<uint32_t, TextureEntry> textures_;
	std::unordered_map<uint32_t, uint32_t> texture_tokens_;
	uint32_t next_texture_token_ = 1;
	std::unordered_map<uint32_t, BindingViewEntry> binding_views_;
	std::unordered_map<uint32_t, std::shared_ptr<TextureView>> target_views_;
	std::unordered_map<uint32_t, std::shared_ptr<Sampler>> samplers_;
	std::unordered_map<uint32_t, std::shared_ptr<BindGroup>> bind_groups_;
	std::unordered_map<uint32_t, std::vector<uint32_t>> bind_group_words_;
	std::unordered_map<uint32_t, std::shared_ptr<BindGroupLayout>> layouts_;
	std::unordered_map<uint32_t, PipelineSlot> render_pipelines_;
	std::unordered_map<uint32_t, PipelineSlot> compute_pipelines_;
	std::unordered_map<uint32_t, ImageEntry> images_;

	std::shared_ptr<ReplayRetiredTextures> retired_state_;
	std::shared_ptr<CommandEncoder> encoder_;
	std::shared_ptr<RenderPassEncoder> render_pass_;
	std::shared_ptr<ComputePassEncoder> compute_pass_;
	std::shared_ptr<TextureView> canvas_view_;
	uint64_t canvas_view_generation_ = 0;
	std::shared_ptr<Texture> capture_target_;
	std::shared_ptr<TextureView> capture_view_;
	struct ResolveStandIn {
		std::shared_ptr<Texture> texture;
		std::shared_ptr<TextureView> view;
		uint64_t bytes = 0;
	};
	std::unordered_set<uint32_t> canvas_resolved_;
	std::unordered_map<uint32_t, ResolveStandIn> resolve_stand_ins_;

	std::vector<PendingRead> pending_reads_;
	PipelineCallback pipeline_callback_;
	GeneratorCallback generator_callback_;
	GeneratorSetupCallback generator_setup_callback_;
	std::unordered_map<WGPUTextureFormat, std::shared_ptr<RenderPipeline>> generator_mip_pipelines_;
	std::unordered_map<WGPUTextureFormat, std::shared_ptr<RenderPipeline>> generator_scale_pipelines_;
	std::shared_ptr<Sampler> generator_mip_sampler_;
	uint64_t generator_setup_calls_ = 0;
	std::unordered_map<uint32_t, MipChain> mip_chains_;
	std::unordered_map<uint32_t, SkyMapState> sky_maps_;
	std::vector<ProbeDraw> probe_draws_;
	std::unordered_map<std::string, std::vector<ProbeDraw>> probe_filter_cache_;
	ImageResolver image_resolver_;
	std::function<void(uint32_t)> image_release_callback_;
	LayoutResolver layout_resolver_;
	uint64_t buffer_bytes_ = 0;
	uint64_t texture_bytes_ = 0;
	std::shared_ptr<ReplayTimer> timer_;
	std::string error_;
};

} // namespace null3d::host::webgpu

using N3dReplaySession = null3d::host::webgpu::ReplaySession;

extern "C" {

int32_t n3d_replay_set_memory(
	N3dReplaySession* session, const uint8_t* base, uint64_t size, int32_t* slots,
	uint32_t slot_count);
int32_t n3d_replay_create_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t size, uint32_t usage);
int32_t n3d_replay_write_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t offset, uint32_t source, uint32_t size);
int32_t n3d_replay_destroy_buffer(N3dReplaySession* session, uint32_t id);
int32_t n3d_replay_create_texture(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_destroy_texture(N3dReplaySession* session, uint32_t id);
int32_t n3d_replay_create_texture_view(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_create_bind_view(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_create_sampler(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_create_bind_group(
	N3dReplaySession* session, const uint32_t* operands, uint32_t entries);
int32_t n3d_replay_clear_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t offset, uint32_t size);
int32_t n3d_replay_write_texture(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_upload_image(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_release_image(N3dReplaySession* session, uint32_t id);
int32_t n3d_replay_resize_canvas(
	N3dReplaySession* session, uint32_t width, uint32_t height);
int32_t n3d_replay_create_render_pipeline(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_create_compute_pipeline(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_destroy_pipeline(N3dReplaySession* session, uint32_t id);
int32_t n3d_replay_set_pipeline(
	N3dReplaySession* session, uint32_t id, uint32_t* ready, uint32_t* lines);
int32_t n3d_replay_set_compute_pipeline(
	N3dReplaySession* session, uint32_t id, uint32_t* ready);
int32_t n3d_replay_begin_render_pass(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length, uint32_t label,
	uint32_t scope);
int32_t n3d_replay_end_render_pass(N3dReplaySession* session);
int32_t n3d_replay_set_bind_group(
	N3dReplaySession* session, uint32_t index, uint32_t group, const uint32_t* offsets,
	uint32_t count, uint32_t rebuild);
int32_t n3d_replay_set_vertex_buffer(
	N3dReplaySession* session, uint32_t slot, uint32_t buffer, uint32_t offset,
	uint32_t size);
int32_t n3d_replay_set_index_buffer(
	N3dReplaySession* session, uint32_t buffer, uint32_t format, uint32_t offset,
	uint32_t size);
int32_t n3d_replay_set_viewport(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t width, uint32_t height,
	float min_depth, float max_depth);
int32_t n3d_replay_set_scissor(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t width, uint32_t height);
int32_t n3d_replay_draw(
	N3dReplaySession* session, uint32_t vertices, uint32_t instances, uint32_t first_vertex,
	uint32_t first_instance);
int32_t n3d_replay_draw_indexed(
	N3dReplaySession* session, uint32_t indices, uint32_t instances, uint32_t first_index,
	int32_t base_vertex, uint32_t first_instance);
int32_t n3d_replay_draw_indexed_indirect(
	N3dReplaySession* session, uint32_t buffer, uint32_t offset);
int32_t n3d_replay_begin_compute_pass(
	N3dReplaySession* session, uint32_t label, uint32_t scope);
int32_t n3d_replay_end_compute_pass(N3dReplaySession* session);
int32_t n3d_replay_dispatch(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t z);
int32_t n3d_replay_copy_buffer_to_buffer(
	N3dReplaySession* session, uint32_t source, uint32_t source_offset, uint32_t destination,
	uint32_t destination_offset, uint32_t size);
int32_t n3d_replay_copy_texture_to_texture(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_copy_texture_to_buffer(
	N3dReplaySession* session, const uint32_t* operands);
int32_t n3d_replay_read_buffer(
	N3dReplaySession* session, uint32_t buffer, uint32_t offset, uint32_t size,
	uint32_t destination, uint32_t slot);
int32_t n3d_replay_clear_texture(
	N3dReplaySession* session, uint32_t texture, uint32_t base_layer, uint32_t layer_count);
int32_t n3d_replay_generate_mipmaps(
	N3dReplaySession* session, uint32_t texture, uint32_t layer);
int32_t n3d_replay_generate_texture(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_sky_map_step(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_probe_filter(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_copy_into_image(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length);
int32_t n3d_replay_submit(N3dReplaySession* session);
const char* n3d_replay_session_error(N3dReplaySession* session);

// Rust replay state and execution entry point.
struct N3dReplayState;
struct N3dReplayStats {
	uint64_t upload_bytes;
	uint64_t draw_calls;
	uint64_t dispatches;
	uint64_t pipelines;
	uint64_t objects;
	uint64_t skipped_draws;
	uint64_t triangles;
	uint64_t instances;
	uint64_t submits;
};

N3dReplayState* null3d_replay_state_create(void);
void null3d_replay_state_destroy(N3dReplayState* state);
void null3d_replay_state_reset_stats(N3dReplayState* state);
void null3d_replay_state_stats(const N3dReplayState* state, N3dReplayStats* out);
uint32_t null3d_replay_execute(
	N3dReplayState* state, N3dReplaySession* session, const uint32_t* words,
	uint32_t words_len, uint32_t start, uint32_t end, const uint8_t* memory_base,
	uint64_t memory_len, int32_t* slots, uint32_t slot_count, uint8_t draws,
	uint8_t capture, N3dReplayStats* stats);
const char* null3d_replay_last_error(const N3dReplayState* state);
uint32_t null3d_replay_last_error_word(const N3dReplayState* state);
uint32_t null3d_replay_last_error_op(const N3dReplayState* state);

}
