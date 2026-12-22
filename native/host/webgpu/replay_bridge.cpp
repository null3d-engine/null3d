#include "replay_bridge.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <deque>
#include <limits>
#include <mutex>
#include <thread>
#include <utility>

namespace null3d::host::webgpu {

namespace {

constexpr uint32_t kNoTarget = 0xffffffffu;
constexpr uint32_t kBufferCopySrc = 0x0004;
constexpr uint32_t kBufferIndirect = 0x0100;
constexpr uint32_t kTextureCopyDst = 0x02;
constexpr uint32_t kTextureBinding = 0x04;
constexpr uint32_t kTextureStorageBinding = 0x08;
constexpr uint32_t kTextureRenderAttachment = 0x10;
constexpr uint32_t kTextureTransientAttachment = 0x20;
constexpr uint32_t kPassClearColor = 1;
constexpr uint32_t kPassClearDepth = 2;
constexpr uint32_t kPassStoreColor = 4;
constexpr uint32_t kPassStoreDepth = 8;
constexpr uint32_t kUploadRelease = 2;
constexpr uint32_t kResourceBuffer = 0;
constexpr uint32_t kResourceTexture = 1;
constexpr uint32_t kResourceSampler = 2;

bool FormatFromCode(uint32_t code, WGPUTextureFormat canvas, WGPUTextureFormat* out) {
	switch (code) {
	case 1:
		if (canvas == WGPUTextureFormat_Undefined) return false;
		*out = canvas;
		return true;
	case 2: *out = WGPUTextureFormat_RGBA8Unorm; return true;
	case 3: *out = WGPUTextureFormat_BGRA8Unorm; return true;
	case 4: *out = WGPUTextureFormat_RGBA16Float; return true;
	case 5: *out = WGPUTextureFormat_Depth24Plus; return true;
	case 6: *out = WGPUTextureFormat_Depth32Float; return true;
	case 7: *out = WGPUTextureFormat_RGBA32Float; return true;
	case 8: *out = WGPUTextureFormat_R32Uint; return true;
	case 9: *out = WGPUTextureFormat_RGBA8UnormSrgb; return true;
	case 10: *out = WGPUTextureFormat_RG11B10Ufloat; return true;
	case 11: *out = WGPUTextureFormat_ASTC4x4Unorm; return true;
	case 12: *out = WGPUTextureFormat_ASTC4x4UnormSrgb; return true;
	case 13: *out = WGPUTextureFormat_BC7RGBAUnorm; return true;
	case 14: *out = WGPUTextureFormat_BC7RGBAUnormSrgb; return true;
	case 15: *out = WGPUTextureFormat_ETC2RGB8Unorm; return true;
	case 16: *out = WGPUTextureFormat_ETC2RGB8UnormSrgb; return true;
	case 17: *out = WGPUTextureFormat_ETC2RGBA8Unorm; return true;
	case 18: *out = WGPUTextureFormat_ETC2RGBA8UnormSrgb; return true;
	case 19: *out = WGPUTextureFormat_RGB9E5Ufloat; return true;
	case 20: *out = WGPUTextureFormat_R32Float; return true;
	case 21: *out = WGPUTextureFormat_BC6HRGBUfloat; return true;
	case 22: *out = WGPUTextureFormat_Depth16Unorm; return true;
	case 23: *out = WGPUTextureFormat_RGBA32Uint; return true;
	case 24: *out = WGPUTextureFormat_RG16Float; return true;
	case 25: *out = WGPUTextureFormat_R16Float; return true;
	case 26: *out = WGPUTextureFormat_R8Unorm; return true;
	default: return false;
	}
}

bool ViewDimensionFromCode(uint32_t code, WGPUTextureViewDimension* out) {
	switch (code) {
	case 0: *out = WGPUTextureViewDimension_2D; return true;
	case 1: *out = WGPUTextureViewDimension_2DArray; return true;
	case 2: *out = WGPUTextureViewDimension_Cube; return true;
	case 3: *out = WGPUTextureViewDimension_3D; return true;
	default: return false;
	}
}

bool FormatBlockInfo(
	uint32_t format_code, WGPUTextureFormat resolved, uint32_t* block_size,
	uint32_t* block_bytes) {
	*block_size = 1;
	if ((format_code >= 11 && format_code <= 18) || format_code == 21) *block_size = 4;
	*block_bytes = 0;
	switch (format_code) {
	case 1:
		switch (resolved) {
		case WGPUTextureFormat_RGBA16Float: *block_bytes = 8; break;
		case WGPUTextureFormat_RGBA32Float:
		case WGPUTextureFormat_RGBA32Uint: *block_bytes = 16; break;
		case WGPUTextureFormat_Depth16Unorm:
		case WGPUTextureFormat_R16Float: *block_bytes = 2; break;
		case WGPUTextureFormat_R8Unorm: *block_bytes = 1; break;
		default: *block_bytes = 4; break;
		}
		return true;
	case 2:
	case 3:
	case 6:
	case 8:
	case 9:
	case 10:
	case 19:
	case 20:
	case 24: *block_bytes = 4; return true;
	case 22:
	case 25: *block_bytes = 2; return true;
	case 26: *block_bytes = 1; return true;
	case 4:
	case 15:
	case 16: *block_bytes = 8; return true;
	case 7:
	case 23:
	case 11:
	case 12:
	case 13:
	case 14:
	case 17:
	case 18:
	case 21: *block_bytes = 16; return true;
	case 5: *block_bytes = 0; return true;
	}
	return false;
}

uint64_t TextureBytesOf(
	uint32_t format_code, WGPUTextureFormat resolved, uint32_t width, uint32_t height,
	uint32_t layers, uint32_t mips, uint32_t samples, bool volume) {
	uint32_t block = 1;
	uint32_t block_bytes = 0;
	if (!FormatBlockInfo(format_code, resolved, &block, &block_bytes)) return 0;
	// Depth24Plus has no copyable texels but GPUs store four bytes each.
	if (block_bytes == 0 && format_code == 5) block_bytes = 4;
	uint64_t bytes = 0;
	for (uint32_t level = 0; level < mips; ++level) {
		const uint32_t across = (std::max(1u, width >> level) + block - 1) / block;
		const uint32_t down = (std::max(1u, height >> level) + block - 1) / block;
		const uint32_t deep = volume ? std::max(1u, layers >> level) : layers;
		bytes += static_cast<uint64_t>(across) * down * deep * block_bytes;
	}
	return bytes * std::max(1u, samples);
}

float FloatAt(const uint32_t* words, uint32_t index) {
	return std::bit_cast<float>(words[index]);
}

TexelCopyTextureInfoDesc TextureLocation(
	const std::shared_ptr<Texture>& texture, const uint32_t* words) {
	TexelCopyTextureInfoDesc info;
	info.texture = texture;
	info.mip_level = words[1];
	info.origin_x = words[2];
	info.origin_y = words[3];
	info.origin_z = words[4];
	return info;
}

constexpr uint32_t kSkyAlignment = 256;
constexpr uint32_t kSkyBytes = 64;
constexpr uint32_t kLayerValuesBytes = 28;
constexpr uint32_t kShareOffset = 28;
constexpr uint32_t kCaptureTexels = 16;
constexpr uint32_t kCaptureBytes = kCaptureTexels * 16;
constexpr uint32_t kSkyWordLayer = 20;
constexpr uint32_t kLightBufferWord = 28;
constexpr uint32_t kCloudStepsWord = 29;
constexpr uint32_t kCloudFieldWord = 30;

uint32_t SkyRowBytes(uint32_t size) {
	return ((6 * size * 4 + kSkyAlignment - 1) / kSkyAlignment) * kSkyAlignment;
}

uint32_t SkyChainLevels(uint32_t size) {
	uint32_t levels = 1;
	for (uint32_t side = size; side > 1; side >>= 1) levels++;
	return levels;
}

uint32_t SkyFirstBlend(uint32_t size, uint32_t levels) {
	return SkyChainLevels(size) + levels - 1;
}

double SkyLevelWeight(uint32_t size, uint32_t level) {
	const uint32_t side = size >> level;
	return static_cast<double>(side) * static_cast<double>(side) * static_cast<double>(1u << level);
}

} // namespace

struct ReplayAsyncMemory {
	mutable std::mutex mutex;
	const uint8_t* base = nullptr;
	uint64_t size = 0;
	int32_t* slots = nullptr;
	uint32_t slot_count = 0;
	bool active = true;

	void Configure(
		const uint8_t* next_base, uint64_t next_size, int32_t* next_slots,
		uint32_t next_slot_count) {
		std::lock_guard<std::mutex> lock(mutex);
		base = next_base;
		size = next_size;
		slots = next_slots;
		slot_count = next_slot_count;
		active = true;
	}

	void Disable() {
		std::lock_guard<std::mutex> lock(mutex);
		active = false;
		base = nullptr;
		size = 0;
		slots = nullptr;
		slot_count = 0;
	}

	bool Deliver(
		uint32_t destination, uint32_t length, uint32_t slot, const void* bytes,
		const std::shared_ptr<Buffer>& buffer) {
		std::lock_guard<std::mutex> lock(mutex);
		if (!active || base == nullptr || slots == nullptr || slot >= slot_count) return false;
		if (static_cast<uint64_t>(destination) + length > size) return false;
		if (length > 0) {
			std::memcpy(const_cast<uint8_t*>(base) + destination, bytes, length);
		}
		buffer->Unmap();
		__atomic_add_fetch(&slots[slot], 1, __ATOMIC_SEQ_CST);
		return true;
	}
};

struct ReplayRetiredTextures {
	struct Entry {
		std::shared_ptr<Texture> texture;
		uint64_t bytes = 0;
	};
	mutable std::mutex mutex;
	std::vector<Entry> retired;
	std::vector<Entry> retiring;
	bool destroyed = false;

	void Retire(std::shared_ptr<Texture> texture, uint64_t bytes) {
		if (!texture) return;
		bool drop = false;
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (destroyed) drop = true;
			else retired.push_back(Entry{texture, bytes});
		}
		if (drop) texture->Destroy();
	}

	std::shared_ptr<std::vector<Entry>> TakeForSubmit() {
		std::lock_guard<std::mutex> lock(mutex);
		if (retired.empty()) return nullptr;
		auto batch = std::make_shared<std::vector<Entry>>();
		*batch = std::move(retired);
		retired.clear();
		retiring.insert(retiring.end(), batch->begin(), batch->end());
		return batch;
	}

	void CompleteBatch(const std::vector<Entry>& batch) {
		std::vector<Entry> done;
		{
			std::lock_guard<std::mutex> lock(mutex);
			for (const auto& entry : batch) {
				auto found = std::find_if(
					retiring.begin(), retiring.end(),
					[&](const Entry& item) { return item.texture == entry.texture; });
				if (found == retiring.end()) continue;
				done.push_back(*found);
				retiring.erase(found);
			}
		}
		for (const auto& entry : done) {
			if (entry.texture) entry.texture->Destroy();
		}
	}

	void DestroyAll() {
		std::vector<Entry> all;
		{
			std::lock_guard<std::mutex> lock(mutex);
			destroyed = true;
			all = std::move(retired);
			retired.clear();
			all.insert(
				all.end(), std::make_move_iterator(retiring.begin()),
				std::make_move_iterator(retiring.end()));
			retiring.clear();
		}
		for (const auto& entry : all) {
			if (entry.texture) entry.texture->Destroy();
		}
	}

	uint32_t Count() const {
		std::lock_guard<std::mutex> lock(mutex);
		return static_cast<uint32_t>(retired.size() + retiring.size());
	}

	uint64_t Bytes() const {
		std::lock_guard<std::mutex> lock(mutex);
		uint64_t total = 0;
		for (const auto& entry : retired) total += entry.bytes;
		for (const auto& entry : retiring) total += entry.bytes;
		return total;
	}
};

class ReplayTimer : public std::enable_shared_from_this<ReplayTimer> {
public:
	static constexpr uint32_t kSlots = 4;
	static constexpr uint32_t kTimedPasses = 7;
	static constexpr uint32_t kFirstPass = 2;
	static constexpr uint32_t kLaterPass = kFirstPass + 2 * kTimedPasses;
	static constexpr uint32_t kQueries = kLaterPass + 2;
	static constexpr uint32_t kResolveStride = 256;
	static constexpr uint32_t kTimestampBytes = 8;
	static constexpr double kHighWordNs = 4294967296.0;

	struct Result {
		uint32_t frame = 0;
		uint32_t slot = 0;
		uint32_t pass_count = 0;
		uint32_t render_mask = 0;
		std::vector<double> times;
		std::vector<uint32_t> pass_labels;
		std::vector<uint32_t> pass_scopes;
	};

	explicit ReplayTimer(std::shared_ptr<Device> device)
		: device_(std::move(device)), owner_thread_(std::this_thread::get_id()) {}

	bool started() const { return started_; }
	bool frame_open() const { return slot_ >= 0; }

	void CancelFrame() {
		if (slot_ < 0) return;
		slot_ = -1;
		passes_ = 0;
		render_mask_ = 0;
	}

	bool Start(std::string* error) {
		if (started_) return true;
		if (!device_) {
			if (error != nullptr) *error = "the replay timer needs a device";
			return false;
		}
		if (!device_->HasFeature(WGPUFeatureName_TimestampQuery)) {
			if (error != nullptr) *error = "the device has no timestamp-query feature";
			return false;
		}
		std::string local_error;
		QuerySetDescriptor query_desc;
		query_desc.label = "gpu timer timestamps";
		query_desc.type = WGPUQueryType_Timestamp;
		query_desc.count = kSlots * kQueries;
		query_set_ = device_->CreateQuerySet(query_desc, &local_error);
		if (!query_set_) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		BufferDescriptor resolve_desc;
		resolve_desc.label = "gpu timer resolve";
		resolve_desc.size = kSlots * kResolveStride;
		resolve_desc.usage = WGPUBufferUsage_QueryResolve | WGPUBufferUsage_CopySrc;
		resolve_buffer_ = device_->CreateBuffer(resolve_desc, &local_error);
		if (!resolve_buffer_) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		for (uint32_t slot = 0; slot < kSlots; slot++) {
			BufferDescriptor read_desc;
			read_desc.label = "gpu timer readback";
			read_desc.size = kQueries * kTimestampBytes;
			read_desc.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
			readbacks_[slot] = device_->CreateBuffer(read_desc, &local_error);
			if (!readbacks_[slot]) {
				if (error != nullptr) *error = local_error;
				return false;
			}
		}
		auto module = device_->CreateShaderModule(
			"gpu timer start mark",
			"@compute @workgroup_size(1, 1, 1)\nfn main() {\n    return;\n}\n",
			&local_error);
		if (!module) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		ComputePipelineDesc pipeline_desc;
		pipeline_desc.label = "gpu timer start mark";
		pipeline_desc.auto_layout = true;
		pipeline_desc.module = module;
		pipeline_desc.entry_point = "main";
		mark_pipeline_ = device_->CreateComputePipeline(pipeline_desc, &local_error);
		if (!mark_pipeline_) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		started_ = true;
		return true;
	}

	bool TryBeginFrame(uint32_t frame, bool* ring_full, std::string* error) {
		if (ring_full != nullptr) *ring_full = false;
		if (!started_) {
			if (error != nullptr) *error = "the replay timer is not started";
			return false;
		}
		if (slot_ >= 0) {
			if (error != nullptr) *error = "a timer frame is already open";
			return false;
		}
		passes_ = 0;
		render_mask_ = 0;
		if (pending_[next_] != 0) {
			slot_ = -1;
			if (ring_full != nullptr) *ring_full = true;
			if (error != nullptr) *error = "the timer ring is full";
			return false;
		}
		slot_ = static_cast<int32_t>(next_);
		next_ = (next_ + 1) % kSlots;
		slot_frames_[static_cast<uint32_t>(slot_)] = frame;
		pass_counts_[static_cast<uint32_t>(slot_)] = 0;
		render_masks_[static_cast<uint32_t>(slot_)] = 0;
		const uint32_t base = static_cast<uint32_t>(slot_) * kTimedPasses;
		for (uint32_t pass = 0; pass < kTimedPasses; pass++) {
			pass_label_values_[base + pass] = 0;
			pass_scope_values_[base + pass] = 0;
		}
		return true;
	}

	bool MarkStart(
		const std::shared_ptr<CommandEncoder>& encoder, std::string* error) {
		if (slot_ < 0) return true;
		if (!encoder) {
			if (error != nullptr) *error = "the timer needs an encoder";
			return false;
		}
		PassTimestampWritesDesc writes;
		writes.query_set = query_set_;
		writes.beginning_index = static_cast<uint32_t>(slot_) * kQueries;
		writes.ending_index = static_cast<uint32_t>(slot_) * kQueries + 1;
		std::string local_error;
		auto pass = encoder->BeginComputePass("gpu timer start mark", writes, &local_error);
		if (!pass) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		if (!pass->SetPipeline(mark_pipeline_, &local_error)) {
			pass->End();
			if (error != nullptr) *error = local_error;
			return false;
		}
		if (!pass->DispatchWorkgroups(1, 1, 1, &local_error)) {
			pass->End();
			if (error != nullptr) *error = local_error;
			return false;
		}
		pass->End();
		return true;
	}

	std::optional<PassTimestampWritesDesc> PeekPassWrites() const {
		if (slot_ < 0 || !query_set_) return std::nullopt;
		const uint32_t pass = passes_;
		const uint32_t base = static_cast<uint32_t>(slot_) * kQueries;
		PassTimestampWritesDesc writes;
		writes.query_set = query_set_;
		if (pass < kTimedPasses) {
			writes.beginning_index = base + kFirstPass + 2 * pass;
			writes.ending_index = base + kFirstPass + 2 * pass + 1;
			return writes;
		}
		if (pass == kTimedPasses) writes.beginning_index = base + kLaterPass;
		writes.ending_index = base + kLaterPass + 1;
		return writes;
	}

	void CommitPass(bool render, uint32_t label, uint32_t scope) {
		if (slot_ < 0 || !query_set_) return;
		const uint32_t pass = passes_;
		if (pass < kTimedPasses) {
			const uint32_t index = static_cast<uint32_t>(slot_) * kTimedPasses + pass;
			pass_label_values_[index] = label;
			pass_scope_values_[index] = scope;
			if (render) render_mask_ |= 1u << pass;
		}
		if (passes_ != std::numeric_limits<uint32_t>::max()) passes_++;
	}

	void EndFrame() {
		if (slot_ < 0) return;
		const int32_t slot = slot_;
		if (passes_ == 0) {
			slot_ = -1;
			return;
		}
		pass_counts_[static_cast<uint32_t>(slot)] = passes_;
		render_masks_[static_cast<uint32_t>(slot)] = render_mask_;
	}

	void AfterSubmit() {
		if (slot_ < 0) return;
		const uint32_t slot = static_cast<uint32_t>(slot_);
		slot_ = -1;
		pending_[slot] = 1;
		if (!device_) {
			pending_[slot] = 0;
			return;
		}
		std::string error;
		std::weak_ptr<ReplayTimer> weak = weak_from_this();
		device_->OnSubmittedWorkDone(
			[weak, slot](WGPUQueueWorkDoneStatus status, std::string) {
				auto self = weak.lock();
				if (!self) return;
				self->HandleWorkDone(slot, status);
			},
			&error);
		if (!error.empty()) pending_[slot] = 0;
	}

	bool ready() const { return !results_.empty(); }
	size_t queued() const { return results_.size(); }
	const Result& result() const { return results_.front(); }
	void consume() {
		if (!results_.empty()) results_.pop_front();
	}

private:
	static bool Written(const uint32_t* words, uint32_t query) {
		const uint32_t low = words[2 * query];
		const uint32_t high = words[2 * query + 1];
		return (low != 0 || high != 0) && (low != 0xffffffffu || high != 0xffffffffu);
	}

	static bool TimedPass(const uint32_t* words, uint32_t query) {
		if (!Written(words, query) || !Written(words, query + 1)) return false;
		const uint32_t begin_high = words[2 * query + 1];
		const uint32_t end_high = words[2 * query + 3];
		return end_high > begin_high ||
			(end_high == begin_high && words[2 * query + 2] >= words[2 * query]);
	}

	void HandleWorkDone(uint32_t slot, WGPUQueueWorkDoneStatus status) {
		if (std::this_thread::get_id() != owner_thread_) return;
		if (status != WGPUQueueWorkDoneStatus_Success) {
			pending_[slot] = 0;
			return;
		}
		CopyOut(slot);
	}

	void CopyOut(uint32_t slot) {
		if (!device_ || !query_set_) {
			pending_[slot] = 0;
			return;
		}
		const uint32_t passes = pass_counts_[slot];
		const uint32_t timed = std::min(passes, kTimedPasses);
		const uint32_t count =
			kFirstPass + 2 * timed + (passes > kTimedPasses ? 2 : 0);
		const uint32_t offset = slot * kResolveStride;
		std::string error;
		auto encoder = device_->CreateCommandEncoder("gpu timer resolve", &error);
		if (!encoder) {
			pending_[slot] = 0;
			return;
		}
		if (!encoder->ResolveQuerySet(
				query_set_, slot * kQueries, count, resolve_buffer_, offset, &error) ||
			!encoder->CopyBufferToBuffer(
				resolve_buffer_, offset, readbacks_[slot], 0,
				static_cast<uint64_t>(count) * kTimestampBytes, &error)) {
			pending_[slot] = 0;
			return;
		}
		auto command = encoder->Finish(&error);
		if (!command) {
			pending_[slot] = 0;
			return;
		}
		device_->Submit(command, &error);
		if (!error.empty()) {
			pending_[slot] = 0;
			return;
		}
		if (!readbacks_[slot]) {
			pending_[slot] = 0;
			return;
		}
		std::weak_ptr<ReplayTimer> weak = weak_from_this();
		readbacks_[slot]->MapAsync(
			WGPUMapMode_Read, 0, kQueries * kTimestampBytes,
			[weak, slot, count](WGPUMapAsyncStatus status, std::string) {
				auto self = weak.lock();
				if (!self) return;
				self->Publish(slot, count, status);
			},
			&error);
		if (!error.empty()) pending_[slot] = 0;
	}

	void Publish(uint32_t slot, uint32_t count, WGPUMapAsyncStatus status) {
		if (std::this_thread::get_id() != owner_thread_) return;
		if (!readbacks_[slot]) {
			pending_[slot] = 0;
			return;
		}
		if (status != WGPUMapAsyncStatus_Success) {
			readbacks_[slot]->Unmap();
			pending_[slot] = 0;
			return;
		}
		std::string error;
		const void* mapped = readbacks_[slot]->MappedConstRange(
			0, kQueries * kTimestampBytes, &error);
		if (mapped == nullptr) {
			readbacks_[slot]->Unmap();
			pending_[slot] = 0;
			return;
		}
		std::array<uint32_t, kQueries * 2> words{};
		std::memcpy(words.data(), mapped, kQueries * kTimestampBytes);
		readbacks_[slot]->Unmap();

		const uint32_t window = std::min(count, kQueries);
		const uint32_t timed = std::min(pass_counts_[slot], kTimedPasses);
		const bool later = pass_counts_[slot] > kTimedPasses;
		const uint32_t timed_end = kFirstPass + 2 * timed;
		uint32_t first = kFirstPass;
		while (first < timed_end && !TimedPass(words.data(), first)) first += 2;
		const bool later_timed = later && TimedPass(words.data(), kLaterPass);

		Result result;
		result.frame = slot_frames_[slot];
		result.slot = slot;
		result.pass_count = pass_counts_[slot];
		result.render_mask = render_masks_[slot];
		result.times.assign(kQueries, std::numeric_limits<double>::quiet_NaN());
		result.pass_labels.assign(kTimedPasses, 0);
		result.pass_scopes.assign(kTimedPasses, 0);
		if (first < timed_end || later_timed) {
			const uint32_t anchor = first < timed_end ? first : kLaterPass;
			const uint32_t anchor_low = words[2 * anchor];
			const uint32_t anchor_high = words[2 * anchor + 1];
			for (uint32_t q = 0; q < window; q++) {
				if (!Written(words.data(), q)) continue;
				const uint32_t low = words[2 * q];
				const uint32_t high = words[2 * q + 1];
				result.times[q] =
					(static_cast<double>(high) - static_cast<double>(anchor_high)) * kHighWordNs +
					(static_cast<double>(low) - static_cast<double>(anchor_low));
			}
		}
		const uint32_t labelled = std::min(result.pass_count, kTimedPasses);
		for (uint32_t pass = 0; pass < labelled; pass++) {
			result.pass_labels[pass] = pass_label_values_[slot * kTimedPasses + pass];
			result.pass_scopes[pass] = pass_scope_values_[slot * kTimedPasses + pass];
		}
		results_.push_back(std::move(result));
		pending_[slot] = 0;
	}

	std::shared_ptr<Device> device_;
	std::thread::id owner_thread_;
	bool started_ = false;
	std::shared_ptr<QuerySet> query_set_;
	std::shared_ptr<Buffer> resolve_buffer_;
	std::array<std::shared_ptr<Buffer>, kSlots> readbacks_{};
	std::shared_ptr<ComputePipeline> mark_pipeline_;
	std::array<uint8_t, kSlots> pending_{};
	std::array<uint32_t, kSlots> slot_frames_{};
	std::array<uint32_t, kSlots> pass_counts_{};
	std::array<uint32_t, kSlots> render_masks_{};
	std::array<uint32_t, kSlots * kTimedPasses> pass_label_values_{};
	std::array<uint32_t, kSlots * kTimedPasses> pass_scope_values_{};
	int32_t slot_ = -1;
	uint32_t passes_ = 0;
	uint32_t render_mask_ = 0;
	uint32_t next_ = 0;
	std::deque<Result> results_;
};

ReplaySession::ReplaySession(
	std::shared_ptr<Device> device, std::shared_ptr<CanvasContext> canvas,
	WGPUTextureFormat canvas_format)
	: device_(std::move(device)), canvas_(std::move(canvas)), canvas_format_(canvas_format),
	  owner_thread_(std::this_thread::get_id()),
	  memory_state_(std::make_shared<ReplayAsyncMemory>()),
	  retired_state_(std::make_shared<ReplayRetiredTextures>()),
	  timer_(std::make_shared<ReplayTimer>(device_)) {}

ReplaySession::~ReplaySession() {
	if (memory_state_) memory_state_->Disable();
	if (retired_state_) retired_state_->DestroyAll();
}

void ReplaySession::BeginFrame() {
	if (canvas_ && OnOwnerThread(nullptr)) canvas_->PresentHeldFrame();
}

void ReplaySession::SetFrameDraws(bool drawn) {
	if (device_ && OnOwnerThread(nullptr)) device_->SetDrawnFrameUploads(drawn);
}

void ReplaySession::ClearError() {
	error_.clear();
}

int32_t ReplaySession::Fail(const std::string& message) {
	error_ = message;
	return -1;
}

bool ReplaySession::OnOwnerThread(std::string* error) const {
	if (std::this_thread::get_id() == owner_thread_) return true;
	if (error != nullptr) *error = "the replay session must run on its owner thread";
	return false;
}

int32_t ReplaySession::BeginOperation() {
	ClearError();
	if (!OnOwnerThread(nullptr)) {
		return Fail("the replay session must run on its owner thread");
	}
	if (!device_) return Fail("the replay session has no device");
	return 0;
}

void ReplaySession::RegisterLayout(
	uint32_t id, std::shared_ptr<BindGroupLayout> layout) {
	if (!OnOwnerThread(nullptr)) return;
	layouts_[id] = std::move(layout);
}

void ReplaySession::ClearLayout(uint32_t id) {
	if (!OnOwnerThread(nullptr)) return;
	layouts_.erase(id);
}

void ReplaySession::SetRenderPipelineSlot(
	uint32_t id, std::shared_ptr<RenderPipeline> pipeline, bool lines) {
	if (!OnOwnerThread(nullptr)) return;
	render_pipelines_[id] = PipelineSlot{std::move(pipeline), nullptr, lines};
}

void ReplaySession::ClearRenderPipeline(uint32_t id) {
	if (!OnOwnerThread(nullptr)) return;
	render_pipelines_.erase(id);
}

void ReplaySession::SetComputePipelineSlot(
	uint32_t id, std::shared_ptr<ComputePipeline> pipeline) {
	if (!OnOwnerThread(nullptr)) return;
	compute_pipelines_[id] = PipelineSlot{nullptr, std::move(pipeline), false};
}

void ReplaySession::ClearComputePipeline(uint32_t id) {
	if (!OnOwnerThread(nullptr)) return;
	compute_pipelines_.erase(id);
}

void ReplaySession::SetImage(
	uint32_t id, uint32_t width, uint32_t height, uint32_t format,
	std::vector<uint8_t> pixels) {
	if (!OnOwnerThread(nullptr)) return;
	images_[id] = ImageEntry{width, height, format, std::move(pixels)};
}

void ReplaySession::ClearImage(uint32_t id) {
	if (!OnOwnerThread(nullptr)) return;
	images_.erase(id);
}

int32_t ReplaySession::ReleaseImage(uint32_t id) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	images_.erase(id);
	if (image_release_callback_) image_release_callback_(id);
	return 0;
}

void ReplaySession::SetPipelineCallback(PipelineCallback callback) {
	if (!OnOwnerThread(nullptr)) return;
	pipeline_callback_ = std::move(callback);
}

void ReplaySession::SetGeneratorCallback(GeneratorCallback callback) {
	if (!OnOwnerThread(nullptr)) return;
	generator_callback_ = std::move(callback);
}

void ReplaySession::SetGeneratorSetupCallback(GeneratorSetupCallback callback) {
	if (!OnOwnerThread(nullptr)) return;
	generator_setup_callback_ = std::move(callback);
}

uint64_t ReplaySession::GeneratorSetupCalls() const { return generator_setup_calls_; }

uint32_t ReplaySession::SkyMapCount() const { return static_cast<uint32_t>(sky_maps_.size()); }
uint32_t ReplaySession::MipChainCount() const {
	return static_cast<uint32_t>(mip_chains_.size());
}
uint32_t ReplaySession::ProbeFilterCount() const {
	return static_cast<uint32_t>(probe_filter_cache_.size());
}

void ReplaySession::SetGeneratorPipeline(
	uint32_t kind, WGPUTextureFormat format, std::shared_ptr<RenderPipeline> pipeline) {
	if (!OnOwnerThread(nullptr)) return;
	if (kind == 0)
		generator_mip_pipelines_[format] = std::move(pipeline);
	else if (kind == 1)
		generator_scale_pipelines_[format] = std::move(pipeline);
}

bool ReplaySession::SetSkyMap(
	uint32_t target_id, SkyMapResources resources, std::string* error) {
	if (!OnOwnerThread(error)) return false;
	auto found = textures_.find(target_id);
	if (found == textures_.end() || !found->second.texture) {
		if (error != nullptr)
			*error = "sky map target " + std::to_string(target_id) + " does not exist";
		return false;
	}
	if (!resources.chain || !resources.fresh || !resources.staging || !resources.strip ||
		!resources.finished || !resources.uniforms || !resources.sky || !resources.layer_values ||
		!resources.capture_step || !resources.pipeline_sky || !resources.pipeline_panorama ||
		!resources.pipeline_blend || !resources.pipeline_prefilter || !resources.group_sky ||
		!resources.group_chain || !resources.group_blend) {
		if (error != nullptr) *error = "sky map resources are incomplete";
		return false;
	}
	SkyMapState state;
	state.resources = std::move(resources);
	state.target = found->second.texture;
	state.size = state.target->width();
	state.levels = std::max(1u, state.target->mip_level_count());
	state.chained = SkyChainLevels(state.size);
	state.blend_from = SkyFirstBlend(state.size, state.levels);
	state.offsets.push_back(0);
	for (uint32_t level = 0; level < state.levels; level++) {
		const uint32_t side = state.size >> level;
		state.offsets.push_back(state.offsets[level] + SkyRowBytes(side) * side);
	}
	// The chain's draws come first, then the filtered levels of the map, then the blends.
	uint32_t row = 0;
	for (uint32_t level = 0; level < state.chained; level++) {
		const uint32_t side = state.size >> level;
		SkyStep step;
		step.level = level;
		step.size = side;
		step.row = row;
		step.source_sky = true;
		step.into_chain = true;
		step.into_target = level == 0;
		state.steps.push_back(step);
		row += side;
	}
	for (uint32_t level = 1; level < state.levels; level++) {
		SkyStep step;
		step.level = level;
		step.size = state.size >> level;
		step.row = 0;
		step.into_target = true;
		state.steps.push_back(step);
	}
	for (uint32_t level = 0; level < state.levels; level++) {
		SkyStep step;
		step.level = level;
		step.size = state.size >> level;
		step.row = state.steps[level].row;
		state.steps.push_back(step);
	}
	// The first six stages draw one face of every chain level each; the filtered levels follow in
	// whole-face groups; a final stage copies the finished levels into the map.
	for (uint32_t face = 0; face < 6; face++) {
		std::vector<SkyPart> parts;
		for (uint32_t step = 0; step < state.chained; step++)
			parts.push_back(SkyPart{step, face, 1});
		state.stages.push_back(std::move(parts));
	}
	if (state.levels > 1) {
		const double weight_one = SkyLevelWeight(state.size, 1);
		for (uint32_t level = 1; level < state.levels; level++) {
			const uint32_t step = state.chained + level - 1;
			const double weight = SkyLevelWeight(state.size, level);
			const uint32_t count = weight_one > 0.0
				? static_cast<uint32_t>(std::ceil(6.0 * weight / weight_one))
				: 6;
			const uint32_t faces = count > 0 ? static_cast<uint32_t>(std::ceil(6.0 / count)) : 6;
			for (uint32_t first = 0; first < 6; first += faces) {
				std::vector<SkyPart> parts;
				parts.push_back(SkyPart{step, first, std::min(faces, 6 - first)});
				state.stages.push_back(std::move(parts));
			}
		}
	}
	state.stages.push_back({});
	TextureViewDescriptor view_desc;
	state.staging_view = state.resources.staging->CreateView(view_desc, error);
	if (!state.staging_view) return false;
	if (state.resources.capture_target) {
		TextureViewDescriptor capture_desc;
		state.capture_view = state.resources.capture_target->CreateView(capture_desc, error);
		if (!state.capture_view) return false;
	}
	sky_maps_.insert_or_assign(target_id, std::move(state));
	return true;
}

bool ReplaySession::SetProbeFilter(std::vector<ProbeDraw> draws, std::string* error) {
	if (!OnOwnerThread(error)) return false;
	for (const ProbeDraw& draw : draws) {
		if (!draw.view || !draw.pipeline || !draw.group) {
			if (error != nullptr) *error = "a probe filter draw is incomplete";
			return false;
		}
	}
	probe_draws_ = std::move(draws);
	return true;
}

ReplaySession::GeneratorSetupResult ReplaySession::EnsureSkyMap(
	const uint32_t* operands, uint32_t length, SkyMapState** map, std::string* error) {
	if (length < 31 || operands == nullptr) {
		if (error != nullptr) *error = "SkyMapStep needs 31 operands";
		return GeneratorSetupResult::Error;
	}
	const uint32_t target_id = operands[0];
	const uint32_t panorama_id = operands[3];
	const uint32_t layer_id = operands[kSkyWordLayer];
	const uint32_t cloud_steps = operands[kCloudStepsWord];
	const uint32_t noise_id = cloud_steps > 0 ? operands[kCloudFieldWord] : 0;
	const uint32_t light_id =
		operands[kLightBufferWord] != 0 && !capture_target_ ? operands[kLightBufferWord] : 0;
	auto found = sky_maps_.find(target_id);
	const bool matches = found != sky_maps_.end() &&
		found->second.resources.panorama_id == panorama_id &&
		found->second.resources.noise_id == noise_id &&
		found->second.resources.layer_id == layer_id &&
		found->second.resources.light_id == light_id &&
		(found->second.resources.cloud_steps > 0) == (cloud_steps > 0);
	if (!matches) {
		if (!generator_setup_callback_) return GeneratorSetupResult::Fallback;
		const GeneratorSetupResult outcome =
			EnsureGeneratorSetup(55, operands, length, error);
		if (outcome != GeneratorSetupResult::Handled) return outcome;
		found = sky_maps_.find(target_id);
		if (found == sky_maps_.end()) {
			if (error != nullptr) *error = "the sky map setup registered no resources";
			return GeneratorSetupResult::Error;
		}
		if (found->second.resources.panorama_id != panorama_id ||
			found->second.resources.noise_id != noise_id ||
			found->second.resources.layer_id != layer_id ||
			found->second.resources.light_id != light_id ||
			(found->second.resources.cloud_steps > 0) != (cloud_steps > 0)) {
			if (error != nullptr)
				*error = "the sky map setup registered handles for another stage";
			return GeneratorSetupResult::Error;
		}
	}
	*map = &found->second;
	return GeneratorSetupResult::Handled;
}

bool ReplaySession::NativeSkyMapStep(
	SkyMapState* map, const uint32_t* operands, std::string* error) {
	if (map == nullptr) {
		if (error != nullptr) *error = "the sky map has no registered resources";
		return false;
	}
	if (!EnsureEncoder(error)) return false;
	std::shared_ptr<Buffer> readback;
	if (map->resources.light_id != 0) {
		auto found = buffers_.find(map->resources.light_id);
		if (found != buffers_.end()) readback = found->second.buffer;
	}
	return map->NativeStage(
		operands, device_, encoder_, capture_target_ != nullptr, readback, error);
}

bool ReplaySession::SkyMapState::CopyFaces(
	const std::shared_ptr<CommandEncoder>& encoder, const std::shared_ptr<Buffer>& from,
	uint32_t start, const std::shared_ptr<Texture>& into, uint32_t level, uint32_t first,
	uint32_t faces, std::string* error) {
	const uint32_t side = size >> level;
	const uint32_t stride = SkyRowBytes(side);
	for (uint32_t face = first; face < first + faces; face++) {
		TexelCopyBufferInfoDesc source;
		source.buffer = from;
		source.layout.offset = static_cast<uint64_t>(start) + static_cast<uint64_t>(face) * side * 4;
		source.layout.bytes_per_row = stride;
		source.layout.rows_per_image = side;
		TexelCopyTextureInfoDesc destination;
		destination.texture = into;
		destination.mip_level = level;
		destination.origin_x = 0;
		destination.origin_y = 0;
		destination.origin_z = face;
		Extent3DDesc copy_size;
		copy_size.width = side;
		copy_size.height = side;
		copy_size.depth_or_array_layers = 1;
		if (!encoder->CopyBufferToTexture(source, destination, copy_size, error)) return false;
	}
	return true;
}

bool ReplaySession::SkyMapState::CopyOut(
	const std::shared_ptr<CommandEncoder>& encoder, const SkyPart& part, std::string* error) {
	if (part.step >= steps.size()) {
		if (error != nullptr) *error = "sky map part names a step that does not exist";
		return false;
	}
	const SkyStep& step = steps[part.step];
	const uint32_t side = step.size;
	const uint32_t across = part.first * side * 4;
	const uint32_t stride = SkyRowBytes(side);
	TexelCopyTextureInfoDesc source;
	source.texture = resources.staging;
	source.mip_level = 0;
	source.origin_x = part.first * side;
	source.origin_y = step.row;
	source.origin_z = 0;
	Extent3DDesc copy_size;
	copy_size.width = part.faces * side;
	copy_size.height = side;
	copy_size.depth_or_array_layers = 1;
	if (step.into_chain) {
		TexelCopyBufferInfoDesc destination;
		destination.buffer = resources.strip;
		destination.layout.offset = across;
		destination.layout.bytes_per_row = stride;
		destination.layout.rows_per_image = side;
		if (!encoder->CopyTextureToBuffer(source, destination, copy_size, error)) return false;
		if (!CopyFaces(
				encoder, resources.strip, 0, resources.chain, step.level, part.first, part.faces,
				error))
			return false;
	}
	if (step.into_target) {
		TexelCopyBufferInfoDesc destination;
		destination.buffer = resources.finished;
		destination.layout.offset = offsets[step.level] + across;
		destination.layout.bytes_per_row = stride;
		destination.layout.rows_per_image = side;
		if (!encoder->CopyTextureToBuffer(source, destination, copy_size, error)) return false;
	}
	return true;
}

bool ReplaySession::SkyMapState::Draw(
	const uint32_t* operands, const std::shared_ptr<Device>& device,
	const std::shared_ptr<CommandEncoder>& encoder, std::string* error) {
	const uint32_t stage = operands[2];
	if (stage >= stages.size()) {
		if (error != nullptr) *error = "sky map stage is outside its plan";
		return false;
	}
	const std::vector<SkyPart>& parts = stages[stage];
	if (resources.layer_id != 0 && resources.pipeline_layer_sky == nullptr) {
		if (error != nullptr)
			*error = "the sky map layer pipeline for this layer is not registered";
		return false;
	}
	const bool layer_active = resources.pipeline_layer_sky != nullptr;
	const bool clouded = operands[kCloudStepsWord] > 0 && resources.group_noise != nullptr;
	RenderPassDesc pass;
	pass.label = "sky map";
	RenderPassColorAttachmentDesc color;
	color.view = staging_view;
	color.load_op = WGPULoadOp_Clear;
	color.store_op = WGPUStoreOp_Store;
	color.clear_r = 0;
	color.clear_g = 0;
	color.clear_b = 0;
	color.clear_a = 0;
	if (!pass.color_attachments.push_back(std::move(color))) {
		if (error != nullptr) *error = "too many color attachments";
		return false;
	}
	auto render = encoder->BeginRenderPass(pass, error);
	if (!render) return false;
	const uint32_t panorama = operands[3];
	for (const SkyPart& part : parts) {
		if (part.step >= steps.size()) {
			if (error != nullptr) *error = "sky map part names a step that does not exist";
			render->End();
			return false;
		}
		const SkyStep& step = steps[part.step];
		const bool reread = panorama != 0 && step.source_sky;
		const bool drawn = layer_active && step.source_sky;
		std::shared_ptr<RenderPipeline> cloud;
		if (clouded && !drawn) {
			if (reread) cloud = resources.pipeline_cloud_panorama;
			else if (step.source_sky) cloud = resources.pipeline_cloud_sky;
		}
		if (!render->SetViewport(
				static_cast<float>(part.first * step.size), static_cast<float>(step.row),
				static_cast<float>(part.faces * step.size), static_cast<float>(step.size), 0.0f,
				1.0f, error)) {
			render->End();
			return false;
		}
		const uint32_t offset = part.step * kSkyAlignment;
		std::shared_ptr<RenderPipeline> pipeline;
		std::shared_ptr<BindGroup> group;
		if (cloud) {
			const float steps_float = static_cast<float>(operands[kCloudStepsWord]);
			if (!device || !resources.uniforms) {
				if (error != nullptr) *error = "sky map uniforms are missing";
				render->End();
				return false;
			}
			std::string write_error;
			device->WriteBuffer(
				resources.uniforms,
				static_cast<uint64_t>(part.step) * kSkyAlignment + 24,
				reinterpret_cast<const uint8_t*>(&steps_float), sizeof(steps_float), &write_error);
			if (!write_error.empty()) {
				if (error != nullptr) *error = write_error;
				render->End();
				return false;
			}
			pipeline = cloud;
			if (!render->SetPipeline(pipeline, error)) {
				render->End();
				return false;
			}
			if (!render->SetBindGroup(
					0, reread ? resources.group_cloud_panorama : resources.group_cloud_sky, &offset, 1,
					error) ||
				!render->SetBindGroup(1, resources.group_noise, nullptr, 0, error)) {
				render->End();
				return false;
			}
		} else {
			if (drawn) {
				pipeline = reread ? resources.pipeline_layer_panorama : resources.pipeline_layer_sky;
				group = reread ? resources.group_layer_panorama : resources.group_layer_sky;
			} else if (reread) {
				pipeline = resources.pipeline_panorama;
				group = resources.group_panorama;
			} else if (step.source_sky) {
				pipeline = resources.pipeline_sky;
				group = resources.group_sky;
			} else {
				pipeline = resources.pipeline_prefilter;
				group = resources.group_chain;
			}
			if (!pipeline || !group) {
				if (error != nullptr) *error = "sky map draw has no pipeline or bind group";
				render->End();
				return false;
			}
			if (!render->SetPipeline(pipeline, error)) {
				render->End();
				return false;
			}
			if (!render->SetBindGroup(0, group, &offset, 1, error)) {
				render->End();
				return false;
			}
		}
		if (!render->Draw(3, 1, 0, 0, error)) {
			render->End();
			return false;
		}
	}
	render->End();
	for (const SkyPart& part : parts)
		if (!CopyOut(encoder, part, error)) return false;
	return true;
}

bool ReplaySession::SkyMapState::Blend(
	const std::shared_ptr<Device>& device, const std::shared_ptr<CommandEncoder>& encoder,
	int32_t step, std::string* error) {
	if (step == 0) {
		for (uint32_t level = 0; level < levels; level++)
			if (!CopyFaces(
					encoder, resources.finished, offsets[level], resources.fresh, level, 0, 6,
					error))
				return false;
		return true;
	}
	const uint32_t count = static_cast<uint32_t>(stages.size());
	const float share = 1.0f / static_cast<float>(count - static_cast<uint32_t>(step) + 1);
	if (!device) {
		if (error != nullptr) *error = "the device is not active";
		return false;
	}
	for (uint32_t level = 0; level < levels; level++) {
		const uint32_t slot = blend_from + level;
		const uint64_t offset = static_cast<uint64_t>(slot) * kSkyAlignment + kShareOffset;
		std::string write_error;
		device->WriteBuffer(
			resources.uniforms, offset, reinterpret_cast<const uint8_t*>(&share), sizeof(share),
			&write_error);
		if (!write_error.empty()) {
			if (error != nullptr) *error = write_error;
			return false;
		}
	}
	RenderPassDesc pass;
	pass.label = "sky map blend";
	RenderPassColorAttachmentDesc color;
	color.view = staging_view;
	color.load_op = WGPULoadOp_Clear;
	color.store_op = WGPUStoreOp_Store;
	color.clear_r = 0;
	color.clear_g = 0;
	color.clear_b = 0;
	color.clear_a = 0;
	if (!pass.color_attachments.push_back(std::move(color))) {
		if (error != nullptr) *error = "too many color attachments";
		return false;
	}
	auto render = encoder->BeginRenderPass(pass, error);
	if (!render) return false;
	if (!render->SetPipeline(resources.pipeline_blend, error)) {
		render->End();
		return false;
	}
	for (uint32_t level = 0; level < levels; level++) {
		const uint32_t slot = blend_from + level;
		const SkyStep& step_info = steps[slot];
		if (!render->SetViewport(
				0.0f, static_cast<float>(step_info.row), static_cast<float>(6 * step_info.size),
				static_cast<float>(step_info.size), 0.0f, 1.0f, error)) {
			render->End();
			return false;
		}
		const uint32_t offset = slot * kSkyAlignment;
		if (!render->SetBindGroup(0, resources.group_blend, &offset, 1, error) ||
			!render->Draw(3, 1, 0, 0, error)) {
			render->End();
			return false;
		}
	}
	render->End();
	for (uint32_t level = 0; level < levels; level++) {
		const SkyStep& step_info = steps[blend_from + level];
		const uint32_t side = step_info.size;
		const uint32_t stride = SkyRowBytes(side);
		TexelCopyTextureInfoDesc source;
		source.texture = resources.staging;
		source.mip_level = 0;
		source.origin_x = 0;
		source.origin_y = step_info.row;
		source.origin_z = 0;
		TexelCopyBufferInfoDesc destination;
		destination.buffer = resources.strip;
		destination.layout.offset = 0;
		destination.layout.bytes_per_row = stride;
		destination.layout.rows_per_image = side;
		Extent3DDesc copy_size;
		copy_size.width = 6 * side;
		copy_size.height = side;
		copy_size.depth_or_array_layers = 1;
		if (!encoder->CopyTextureToBuffer(source, destination, copy_size, error)) return false;
		if (!CopyFaces(encoder, resources.strip, 0, target, level, 0, 6, error)) return false;
	}
	return true;
}

bool ReplaySession::SkyMapState::Capture(
	const std::shared_ptr<CommandEncoder>& encoder, const std::shared_ptr<Buffer>& readback,
	std::string* error) {
	if (!resources.capture_target || !capture_view || !resources.group_capture ||
		!resources.pipeline_feedback || !resources.capture_step) {
		if (error != nullptr) *error = "sky map light capture is missing its resources";
		return false;
	}
	if (!readback) {
		if (error != nullptr) *error = "sky map light capture buffer does not exist";
		return false;
	}
	RenderPassDesc pass;
	pass.label = "sky map capture";
	RenderPassColorAttachmentDesc color;
	color.view = capture_view;
	color.load_op = WGPULoadOp_Clear;
	color.store_op = WGPUStoreOp_Store;
	color.clear_r = 0;
	color.clear_g = 0;
	color.clear_b = 0;
	color.clear_a = 0;
	if (!pass.color_attachments.push_back(std::move(color))) {
		if (error != nullptr) *error = "too many color attachments";
		return false;
	}
	auto render = encoder->BeginRenderPass(pass, error);
	if (!render) return false;
	if (!render->SetPipeline(resources.pipeline_feedback, error)) {
		render->End();
		return false;
	}
	const uint32_t zero = 0;
	if (!render->SetBindGroup(0, resources.group_capture, &zero, 1, error) ||
		!render->Draw(3, 1, 0, 0, error)) {
		render->End();
		return false;
	}
	render->End();
	TexelCopyTextureInfoDesc source;
	source.texture = resources.capture_target;
	source.mip_level = 0;
	source.origin_x = 0;
	source.origin_y = 0;
	source.origin_z = 0;
	TexelCopyBufferInfoDesc destination;
	destination.buffer = readback;
	destination.layout.offset = 0;
	destination.layout.bytes_per_row = kCaptureBytes;
	destination.layout.rows_per_image = 1;
	Extent3DDesc copy_size;
	copy_size.width = kCaptureTexels;
	copy_size.height = 1;
	copy_size.depth_or_array_layers = 1;
	return encoder->CopyTextureToBuffer(source, destination, copy_size, error);
}

bool ReplaySession::SkyMapState::NativeStage(
	const uint32_t* operands, const std::shared_ptr<Device>& device,
	const std::shared_ptr<CommandEncoder>& encoder, bool capture_active,
	const std::shared_ptr<Buffer>& readback_buffer, std::string* error) {
	const uint32_t stage = operands[2];
	const uint32_t count = static_cast<uint32_t>(stages.size());
	const int32_t blend_step = stage >= count ? static_cast<int32_t>(stage - count) : -1;
	if (capture_active && blend_step > 0) return true;
	const bool layer_active = resources.pipeline_layer_sky != nullptr;
	const bool readback = layer_active && resources.light_id != 0;
	if (blend_step >= 0) {
		if (!Blend(device, encoder, blend_step, error)) return false;
		if (readback && !Capture(encoder, readback_buffer, error)) return false;
		return true;
	}
	if (stage >= count) {
		if (error != nullptr) *error = "sky map stage is outside its plan";
		return false;
	}
	if (stage == 0) {
		if (!device) {
			if (error != nullptr) *error = "the device is not active";
			return false;
		}
		std::string write_error;
		device->WriteBuffer(
			resources.sky, 0, reinterpret_cast<const uint8_t*>(operands + 4), kSkyBytes,
			&write_error);
		if (!write_error.empty()) {
			if (error != nullptr) *error = write_error;
			return false;
		}
		if (layer_active) {
			device->WriteBuffer(
				resources.layer_values, 0, reinterpret_cast<const uint8_t*>(operands + 21),
				kLayerValuesBytes, &write_error);
			if (!write_error.empty()) {
				if (error != nullptr) *error = write_error;
				return false;
			}
		}
	}
	if (!stages[stage].empty()) {
		if (!Draw(operands, device, encoder, error)) return false;
	} else {
		for (uint32_t level = 0; level < levels; level++)
			if (!CopyFaces(encoder, resources.finished, offsets[level], target, level, 0, 6, error))
				return false;
	}
	if (readback && !Capture(encoder, readback_buffer, error)) return false;
	return true;
}

void ReplaySession::SetImageResolver(ImageResolver resolver) {
	if (!OnOwnerThread(nullptr)) return;
	image_resolver_ = std::move(resolver);
}

void ReplaySession::SetImageReleaseCallback(std::function<void(uint32_t)> callback) {
	if (!OnOwnerThread(nullptr)) return;
	image_release_callback_ = std::move(callback);
}

void ReplaySession::SetLayoutResolver(LayoutResolver resolver) {
	if (!OnOwnerThread(nullptr)) return;
	layout_resolver_ = std::move(resolver);
}

std::shared_ptr<Texture> ReplaySession::FindTexture(uint32_t id) const {
	if (std::this_thread::get_id() != owner_thread_) return nullptr;
	auto found = textures_.find(id);
	return found != textures_.end() ? found->second.texture : nullptr;
}

uint32_t ReplaySession::TextureToken(uint32_t id) const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	auto found = texture_tokens_.find(id);
	return found != texture_tokens_.end() ? found->second : 0;
}

std::shared_ptr<Buffer> ReplaySession::FindBuffer(uint32_t id) const {
	if (std::this_thread::get_id() != owner_thread_) return nullptr;
	auto found = buffers_.find(id);
	return found != buffers_.end() ? found->second.buffer : nullptr;
}

std::shared_ptr<CommandEncoder> ReplaySession::GetEncoder(std::string* error) {
	if (!OnOwnerThread(error)) return nullptr;
	if (!device_) {
		if (error != nullptr) *error = "the replay session has no device";
		return nullptr;
	}
	if (!EnsureEncoder(error)) return nullptr;
	return encoder_;
}

void ReplaySession::SetCaptureTarget(std::shared_ptr<Texture> target) {
	if (!OnOwnerThread(nullptr)) return;
	capture_target_ = std::move(target);
	capture_view_.reset();
}

void ReplaySession::ClearCaptureTarget() {
	if (!OnOwnerThread(nullptr)) return;
	capture_target_.reset();
	capture_view_.reset();
	for (auto& [id, stand_in] : resolve_stand_ins_) {
		if (texture_bytes_ >= stand_in.bytes) texture_bytes_ -= stand_in.bytes;
		if (stand_in.texture) stand_in.texture->Destroy();
	}
	resolve_stand_ins_.clear();
}

bool ReplaySession::StartTimer(std::string* error) {
	if (!OnOwnerThread(error)) return false;
	if (!device_) {
		if (error != nullptr) *error = "the replay session has no device";
		return false;
	}
	return timer_ && timer_->Start(error);
}

bool ReplaySession::BeginTimerFrame(uint32_t frame, bool* ring_full, std::string* error) {
	if (ring_full != nullptr) *ring_full = false;
	if (error != nullptr) error->clear();
	if (!OnOwnerThread(error)) return false;
	if (!device_) {
		if (error != nullptr) *error = "the replay session has no device";
		return false;
	}
	if (!timer_ || !timer_->started()) return true;
	if (encoder_ || render_pass_ || compute_pass_) {
		if (error != nullptr) *error = "a timer frame cannot begin while an encoder is open";
		return false;
	}
	return timer_->TryBeginFrame(frame, ring_full, error);
}

bool ReplaySession::TimerReady() const {
	if (std::this_thread::get_id() != owner_thread_) return false;
	return timer_ && timer_->ready();
}

uint32_t ReplaySession::TimerReadyCount() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return timer_ && timer_->ready() ? static_cast<uint32_t>(timer_->queued()) : 0;
}

uint32_t ReplaySession::TimerResultFrame() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return timer_ && timer_->ready() ? timer_->result().frame : 0;
}

uint32_t ReplaySession::TimerResultSlot() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return timer_ && timer_->ready() ? timer_->result().slot : 0;
}

void ReplaySession::TimerConsume() {
	if (std::this_thread::get_id() != owner_thread_) return;
	if (timer_) timer_->consume();
}

void ReplaySession::CancelTimerFrame() {
	if (std::this_thread::get_id() != owner_thread_) return;
	if (timer_) timer_->CancelFrame();
}

uint32_t ReplaySession::TimerPassCount() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return timer_ && timer_->ready() ? timer_->result().pass_count : 0;
}

uint32_t ReplaySession::TimerRenderMask() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return timer_ && timer_->ready() ? timer_->result().render_mask : 0;
}

const std::vector<double>& ReplaySession::TimerTimes() const {
	static const std::vector<double> empty;
	if (std::this_thread::get_id() != owner_thread_) return empty;
	return timer_ && timer_->ready() ? timer_->result().times : empty;
}

const std::vector<uint32_t>& ReplaySession::TimerPassLabels() const {
	static const std::vector<uint32_t> empty;
	if (std::this_thread::get_id() != owner_thread_) return empty;
	return timer_ && timer_->ready() ? timer_->result().pass_labels : empty;
}

const std::vector<uint32_t>& ReplaySession::TimerPassScopes() const {
	static const std::vector<uint32_t> empty;
	if (std::this_thread::get_id() != owner_thread_) return empty;
	return timer_ && timer_->ready() ? timer_->result().pass_scopes : empty;
}

uint32_t ReplaySession::PendingRetiredTextureCount() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return retired_state_ ? retired_state_->Count() : 0;
}

uint64_t ReplaySession::TextureBytes() const {
	if (std::this_thread::get_id() != owner_thread_) return 0;
	return texture_bytes_ + (retired_state_ ? retired_state_->Bytes() : 0);
}

bool ReplaySession::EnsureEncoder(std::string* error) {
	if (encoder_) return true;
	if (!device_) {
		if (error != nullptr) *error = "the replay session has no device";
		return false;
	}
	std::string local_error;
	auto encoder = device_->CreateCommandEncoder("replay", &local_error);
	if (!encoder) {
		if (error != nullptr) *error = local_error;
		return false;
	}
	if (timer_ && timer_->started()) {
		std::string timer_error;
		if (!timer_->MarkStart(encoder, &timer_error)) {
			timer_->EndFrame();
			if (error != nullptr) *error = timer_error;
			return false;
		}
	}
	encoder_ = std::move(encoder);
	return true;
}

bool ReplaySession::TargetView(
	uint32_t id, std::shared_ptr<TextureView>* out, std::string* error) {
	if (id == kNoTarget) {
		*out = nullptr;
		return true;
	}
	if (id == 0) return CanvasView(out, error);
	auto found = target_views_.find(id);
	if (found == target_views_.end() || !found->second) {
		if (error != nullptr) {
			*error = "draw list names render target " + std::to_string(id) +
				", which does not exist";
		}
		return false;
	}
	*out = found->second;
	return true;
}

bool ReplaySession::ColorView(
	uint32_t id, uint32_t resolve_id, std::shared_ptr<TextureView>* out, std::string* error) {
	if (!capture_target_) {
		if (resolve_id == 0 && id != 0) canvas_resolved_.insert(id);
		return TargetView(id, out, error);
	}
	if (id == 0 || id == kNoTarget || canvas_resolved_.find(id) == canvas_resolved_.end()) {
		return TargetView(id, out, error);
	}
	auto stand_in = resolve_stand_ins_.find(id);
	if (stand_in == resolve_stand_ins_.end()) {
		auto texture = textures_.find(id);
		if (texture == textures_.end() || !texture->second.texture) {
			return TargetView(id, out, error);
		}
		const TextureEntry& entry = texture->second;
		WGPUTextureFormat format = WGPUTextureFormat_Undefined;
		if (!FormatFromCode(entry.format, canvas_format_, &format)) {
			if (error != nullptr) *error = "unknown texture format code " + std::to_string(entry.format);
			return false;
		}
		std::string local_error;
		TextureDescriptor descriptor;
		descriptor.label = "resolve stand-in";
		descriptor.width = entry.width;
		descriptor.height = entry.height;
		descriptor.depth_or_array_layers = 1;
		descriptor.format = format;
		descriptor.usage = static_cast<WGPUTextureUsage>(entry.usage);
		descriptor.sample_count = entry.samples;
		descriptor.mip_level_count = 1;
		descriptor.dimension = WGPUTextureDimension_2D;
		auto created = device_->CreateTexture(descriptor, &local_error);
		if (!created) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		TextureViewDescriptor view_descriptor;
		view_descriptor.label = "resolve stand-in view";
		view_descriptor.dimension = WGPUTextureViewDimension_2D;
		view_descriptor.usage = static_cast<WGPUTextureUsage>(
			entry.usage & (kTextureRenderAttachment | kTextureTransientAttachment));
		auto view = created->CreateView(view_descriptor, &local_error);
		if (!view) {
			created->Destroy();
			if (error != nullptr) *error = local_error;
			return false;
		}
		const uint64_t bytes = TextureBytesOf(
			entry.format, format, entry.width, entry.height, 1, 1, entry.samples, false);
		texture_bytes_ += bytes;
		stand_in = resolve_stand_ins_.emplace(id, ResolveStandIn{created, view, bytes}).first;
	}
	*out = stand_in->second.view;
	return true;
}

bool ReplaySession::CanvasView(
	std::shared_ptr<TextureView>* out, std::string* error) {
	if (capture_target_) {
		if (!capture_view_) {
			TextureViewDescriptor descriptor;
			descriptor.label = "capture target";
			descriptor.dimension = WGPUTextureViewDimension_2D;
			if ((capture_target_->usage() & kTextureRenderAttachment) != 0)
				descriptor.usage = WGPUTextureUsage_RenderAttachment;
			std::string local_error;
			capture_view_ = capture_target_->CreateView(descriptor, &local_error);
			if (!capture_view_) {
				if (error != nullptr) *error = local_error;
				return false;
			}
		}
		*out = capture_view_;
		return true;
	}
	if (!canvas_) {
		if (error != nullptr) *error = "no canvas target to draw into";
		return false;
	}
	std::string local_error;
	auto texture = canvas_->GetCurrentTexture(&local_error);
	if (!texture) {
		if (error != nullptr) {
			*error = local_error.empty() ? std::string("no canvas target to draw into") : local_error;
		}
		return false;
	}
	const uint64_t generation = canvas_->texture_generation();
	if (!canvas_view_ || canvas_view_generation_ != generation) {
		TextureViewDescriptor descriptor;
		descriptor.label = "canvas target";
		descriptor.dimension = WGPUTextureViewDimension_2D;
		if ((texture->usage() & kTextureRenderAttachment) != 0)
			descriptor.usage = WGPUTextureUsage_RenderAttachment;
		canvas_view_ = texture->CreateView(descriptor, &local_error);
		if (!canvas_view_) {
			if (error != nullptr) *error = local_error;
			return false;
		}
		canvas_view_generation_ = generation;
	}
	*out = canvas_view_;
	return true;
}

bool ReplaySession::ReleaseTexture(uint32_t id, std::string* error) {
	// The callback may reenter the session, so no texture-table iterator may span it.
	auto found = textures_.find(id);
	if (found != textures_.end()) {
		if (found->second.texture && generator_callback_) {
			const uint32_t operand = id;
			std::string callback_error;
			if (!generator_callback_(60, &operand, 1, &callback_error)) {
				if (error != nullptr) *error = callback_error;
				return false;
			}
			found = textures_.find(id);
		}
		if (found != textures_.end()) {
			WGPUTextureFormat resolved = WGPUTextureFormat_Undefined;
			FormatFromCode(found->second.format, canvas_format_, &resolved);
			const uint64_t bytes = TextureBytesOf(
				found->second.format, resolved, found->second.width, found->second.height,
				found->second.layers, found->second.mips, found->second.samples,
				found->second.view_dimension == 3);
			if (texture_bytes_ >= bytes) texture_bytes_ -= bytes;
			if (found->second.texture && retired_state_)
				retired_state_->Retire(found->second.texture, bytes);
			textures_.erase(found);
		}
	}
	auto stand_in = resolve_stand_ins_.find(id);
	if (stand_in != resolve_stand_ins_.end()) {
		if (texture_bytes_ >= stand_in->second.bytes) texture_bytes_ -= stand_in->second.bytes;
		if (stand_in->second.texture) stand_in->second.texture->Destroy();
		resolve_stand_ins_.erase(stand_in);
	}
	canvas_resolved_.erase(id);
	texture_tokens_.erase(id);
	binding_views_.erase(id);
	target_views_.erase(id);
	mip_chains_.erase(id);
	sky_maps_.erase(id);
	probe_filter_cache_.clear();
	probe_draws_.clear();
	return true;
}

bool ReplaySession::ProcessPipelineCommand(
	uint32_t op, const uint32_t* operands, uint32_t length, std::string* error) {
	if (!pipeline_callback_) {
		if (error != nullptr) *error = "no pipeline callback is set";
		return false;
	}
	return pipeline_callback_(op, operands, length, error);
}

bool ReplaySession::ProcessGeneratorCommand(
	uint32_t op, const uint32_t* operands, uint32_t length, std::string* error) {
	if (!generator_callback_) {
		if (error != nullptr) *error = "no generator callback is set";
		return false;
	}
	return generator_callback_(op, operands, length, error);
}

int32_t ReplaySession::SetMemory(
	const uint8_t* base, uint64_t size, int32_t* slots, uint32_t slot_count) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (size > 0 && base == nullptr)
		return Fail("engine memory has a size but no base pointer");
	if (slot_count > 0 && slots == nullptr)
		return Fail("the control block has slots but no pointer");
	memory_base_ = base;
	memory_size_ = size;
	control_slots_ = slots;
	control_slot_count_ = slot_count;
	if (memory_state_) memory_state_->Configure(base, size, slots, slot_count);
	return 0;
}

int32_t ReplaySession::CreateBuffer(uint32_t id, uint32_t size, uint32_t usage) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto existing = buffers_.find(id);
	if (existing != buffers_.end()) {
		auto old = existing->second.buffer;
		pending_reads_.erase(
			std::remove_if(
				pending_reads_.begin(), pending_reads_.end(),
				[&](const PendingRead& read) { return read.buffer == old; }),
			pending_reads_.end());
		if (old) {
			const uint64_t bytes = old->size();
			if (buffer_bytes_ >= bytes) buffer_bytes_ -= bytes;
		}
		buffers_.erase(existing);
		if (old) old->Destroy();
	}
	BufferDescriptor descriptor;
	uint32_t gpu_usage = usage & ~0x00010000u;
	if (gpu_usage & kBufferIndirect) gpu_usage |= kBufferCopySrc;
	descriptor.size = size;
	descriptor.usage = static_cast<WGPUBufferUsage>(gpu_usage);
	std::string local_error;
	auto buffer = device_->CreateBuffer(descriptor, &local_error);
	if (!buffer) return Fail(local_error);
	buffer_bytes_ += size;
	buffers_[id] = BufferEntry{std::move(buffer), usage};
	return 0;
}

int32_t ReplaySession::WriteBuffer(
	uint32_t id, uint32_t offset, uint32_t source, uint32_t size) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = buffers_.find(id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail("draw list names buffer " + std::to_string(id) + ", which does not exist");
	if (size > 0 && memory_base_ == nullptr)
		return Fail("engine memory is not available");
	if (static_cast<uint64_t>(source) + size > memory_size_)
		return Fail("write buffer source lies outside engine memory");
	if (size == 0) return 0;
	std::string local_error;
	device_->WriteBuffer(
		found->second.buffer, offset, memory_base_ + source, size, &local_error);
	if (!local_error.empty()) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::DestroyBuffer(uint32_t id) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = buffers_.find(id);
	if (found == buffers_.end() || !found->second.buffer) return 0;
	auto buffer = found->second.buffer;
	pending_reads_.erase(
		std::remove_if(
			pending_reads_.begin(), pending_reads_.end(),
			[&](const PendingRead& read) { return read.buffer == buffer; }),
		pending_reads_.end());
	const uint64_t bytes = buffer->size();
	if (buffer_bytes_ >= bytes) buffer_bytes_ -= bytes;
	buffers_.erase(found);
	buffer->Destroy();
	return 0;
}

int32_t ReplaySession::CreateTexture(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	const uint32_t width = operands[1];
	const uint32_t height = operands[2];
	const uint32_t layers = operands[3];
	const uint32_t format_code = operands[4];
	const uint32_t usage = operands[5];
	const uint32_t samples = operands[6];
	const uint32_t mips = operands[7];
	const uint32_t view_code = operands[8];
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!FormatFromCode(format_code, canvas_format_, &format))
		return Fail("unknown texture format code " + std::to_string(format_code));
	WGPUTextureViewDimension dimension = WGPUTextureViewDimension_2D;
	if (!ViewDimensionFromCode(view_code, &dimension))
		return Fail("unknown view dimension " + std::to_string(view_code));
	std::string local_error;
	if (!ReleaseTexture(id, &local_error)) return Fail(local_error);
	TextureDescriptor descriptor;
	descriptor.label = "replay texture";
	descriptor.width = width;
	descriptor.height = height;
	descriptor.depth_or_array_layers = layers;
	descriptor.format = format;
	descriptor.usage = static_cast<WGPUTextureUsage>(usage);
	descriptor.sample_count = samples;
	descriptor.mip_level_count = mips;
	descriptor.dimension =
		dimension == WGPUTextureViewDimension_3D ? WGPUTextureDimension_3D
												 : WGPUTextureDimension_2D;
	if ((usage & kTextureBinding) != 0) descriptor.texture_binding_view_dimension = dimension;
	auto texture = device_->CreateTexture(descriptor, &local_error);
	if (!texture) return Fail(local_error);
	std::shared_ptr<TextureView> binding_view;
	if ((usage & kTextureBinding) != 0) {
		TextureViewDescriptor view_desc;
		view_desc.label = "texture binding view";
		view_desc.dimension = dimension;
		view_desc.usage = static_cast<WGPUTextureUsage>(
			kTextureBinding | (usage & kTextureStorageBinding));
		binding_view = texture->CreateView(view_desc, &local_error);
		if (!binding_view) return Fail(local_error);
	}
	std::shared_ptr<TextureView> target_view;
	if ((usage & kTextureRenderAttachment) != 0 && layers == 1 && mips == 1) {
		TextureViewDescriptor view_desc;
		view_desc.label = "render target view";
		view_desc.dimension = WGPUTextureViewDimension_2D;
		view_desc.usage = static_cast<WGPUTextureUsage>(
			usage & (kTextureRenderAttachment | kTextureTransientAttachment));
		target_view = texture->CreateView(view_desc, &local_error);
		if (!target_view) return Fail(local_error);
	}
	texture_bytes_ += TextureBytesOf(
		format_code, format, width, height, layers, mips, samples,
		view_code == 3);
	textures_[id] = TextureEntry{
		texture, format_code, width, height, layers, usage, samples, mips, view_code};
	texture_tokens_[id] = next_texture_token_++;
	if (next_texture_token_ == 0) next_texture_token_ = 1;
	if (binding_view) binding_views_[id] = BindingViewEntry{binding_view, view_code};
	if (target_view) target_views_[id] = target_view;
	return 0;
}

int32_t ReplaySession::DestroyTexture(uint32_t id) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	std::string local_error;
	if (!ReleaseTexture(id, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::CreateTextureView(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	const uint32_t texture_id = operands[1];
	const uint32_t mip = operands[2];
	const uint32_t layer = operands[3];
	std::string local_error;
	if (!ReleaseTexture(id, &local_error)) return Fail(local_error);
	auto found = textures_.find(texture_id);
	if (found == textures_.end() || !found->second.texture)
		return Fail(
			"draw list names texture " + std::to_string(texture_id) + ", which does not exist");
	TextureViewDescriptor descriptor;
	descriptor.label = "render target view";
	descriptor.dimension = WGPUTextureViewDimension_2D;
	descriptor.usage = WGPUTextureUsage_RenderAttachment;
	descriptor.base_mip_level = mip;
	descriptor.mip_level_count = 1;
	descriptor.base_array_layer = layer;
	descriptor.array_layer_count = 1;
	auto view = found->second.texture->CreateView(descriptor, &local_error);
	if (!view) return Fail(local_error);
	target_views_[id] = view;
	return 0;
}

int32_t ReplaySession::CreateBindView(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	const uint32_t texture_id = operands[1];
	const uint32_t base_layer = operands[2];
	const uint32_t layer_count = operands[3];
	std::string local_error;
	if (!ReleaseTexture(id, &local_error)) return Fail(local_error);
	auto texture = textures_.find(texture_id);
	if (texture == textures_.end() || !texture->second.texture)
		return Fail(
			"draw list names texture " + std::to_string(texture_id) + ", which does not exist");
	auto binding = binding_views_.find(texture_id);
	if (binding == binding_views_.end() || !binding->second.view)
		return Fail(
			"texture " + std::to_string(texture_id) + " has no view for bind groups");
	TextureViewDescriptor descriptor;
	descriptor.label = "texture bind view";
	WGPUTextureViewDimension dimension = WGPUTextureViewDimension_2D;
	if (!ViewDimensionFromCode(binding->second.dimension, &dimension)) {
		return Fail("unknown view dimension " + std::to_string(binding->second.dimension));
	}
	descriptor.dimension = dimension;
	descriptor.base_array_layer = base_layer;
	descriptor.array_layer_count = layer_count;
	auto view = texture->second.texture->CreateView(descriptor, &local_error);
	if (!view) return Fail(local_error);
	binding_views_[id] = BindingViewEntry{view, binding->second.dimension};
	return 0;
}

int32_t ReplaySession::CreateSampler(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	if (operands[1] > 2 || operands[2] > 2 || operands[3] > 2)
		return Fail("unknown sampler address mode");
	if (operands[4] > 1 || operands[5] > 1 || operands[6] > 1)
		return Fail("unknown sampler filter");
	if (operands[9] > 8) return Fail("unknown sampler compare function");
	SamplerDesc descriptor;
	descriptor.label = "replay sampler";
	descriptor.address_mode_u = static_cast<WGPUAddressMode>(operands[1] + 1);
	descriptor.address_mode_v = static_cast<WGPUAddressMode>(operands[2] + 1);
	descriptor.address_mode_w = static_cast<WGPUAddressMode>(operands[3] + 1);
	descriptor.mag_filter = static_cast<WGPUFilterMode>(operands[4] + 1);
	descriptor.min_filter = static_cast<WGPUFilterMode>(operands[5] + 1);
	descriptor.mipmap_filter = static_cast<WGPUMipmapFilterMode>(operands[6] + 1);
	descriptor.lod_min_clamp = FloatAt(operands, 7);
	descriptor.lod_max_clamp = FloatAt(operands, 8);
	descriptor.compare = operands[9] == 0
		? WGPUCompareFunction_Undefined
		: static_cast<WGPUCompareFunction>(operands[9]);
	descriptor.max_anisotropy = static_cast<uint16_t>(operands[10]);
	std::string local_error;
	auto sampler = device_->CreateSampler(descriptor, &local_error);
	if (!sampler) return Fail(local_error);
	samplers_[id] = std::move(sampler);
	return 0;
}

bool ReplaySession::MakeBindGroup(
	uint32_t id, const std::vector<uint32_t>& words, std::shared_ptr<BindGroup>* out,
	std::string* error) {
	if (words.size() < 3) {
		if (error != nullptr) *error = "bind group words are truncated";
		return false;
	}
	const uint32_t layout_id = words[1];
	const uint32_t count = words[2];
	const size_t available = words.size() - 3;
	if (available % 5 != 0 || static_cast<size_t>(count) != available / 5) {
		if (error != nullptr) *error = "bind group entry count does not match its words";
		return false;
	}
	auto layout = layouts_.find(layout_id);
	if ((layout == layouts_.end() || !layout->second) && layout_resolver_) {
		std::string resolve_error;
		if (!layout_resolver_(layout_id, &resolve_error)) {
			if (error != nullptr) {
				*error = resolve_error.empty()
					? "draw list names bind group layout " + std::to_string(layout_id) +
						", which does not exist"
					: resolve_error;
			}
			return false;
		}
		layout = layouts_.find(layout_id);
	}
	if (layout == layouts_.end() || !layout->second) {
		if (error != nullptr) {
			*error = "draw list names bind group layout " + std::to_string(layout_id) +
				", which does not exist";
		}
		return false;
	}
	BindGroupDesc descriptor;
	descriptor.label = "replay bind group";
	descriptor.layout = layout->second;
	descriptor.entries.reserve(count);
	for (uint32_t entry = 0; entry < count; entry++) {
		const size_t at = 3 + static_cast<size_t>(entry) * 5;
		const uint32_t binding = words[at];
		const uint32_t kind = words[at + 1];
		const uint32_t resource_id = words[at + 2];
		const uint64_t offset = words[at + 3];
		const uint64_t size = words[at + 4];
		BindGroupEntryDesc desc;
		desc.binding = binding;
		if (kind == kResourceBuffer) {
			auto found = buffers_.find(resource_id);
			if (found == buffers_.end() || !found->second.buffer) {
				if (error != nullptr) {
					*error = "draw list names buffer " + std::to_string(resource_id) +
						", which does not exist";
				}
				return false;
			}
			desc.kind = BindGroupEntryDesc::ResourceKind::Buffer;
			desc.buffer = found->second.buffer;
			desc.offset = offset;
			desc.size = size == 0 ? WGPU_WHOLE_SIZE : size;
		} else if (kind == kResourceTexture) {
			auto found = binding_views_.find(resource_id);
			if (found == binding_views_.end() || !found->second.view) {
				if (error != nullptr) {
					*error = "draw list names bound texture " + std::to_string(resource_id) +
						", which does not exist";
				}
				return false;
			}
			desc.kind = BindGroupEntryDesc::ResourceKind::TextureView;
			desc.view = found->second.view;
		} else if (kind == kResourceSampler) {
			auto found = samplers_.find(resource_id);
			if (found == samplers_.end() || !found->second) {
				if (error != nullptr) {
					*error = "draw list names sampler " + std::to_string(resource_id) +
						", which does not exist";
				}
				return false;
			}
			desc.kind = BindGroupEntryDesc::ResourceKind::Sampler;
			desc.sampler = found->second;
		} else {
			if (error != nullptr)
				*error = "unknown bind group resource kind " + std::to_string(kind);
			return false;
		}
		descriptor.entries.push_back(std::move(desc));
	}
	std::string local_error;
	auto group = device_->CreateBindGroup(descriptor, &local_error);
	if (!group) {
		if (error != nullptr) *error = local_error;
		return false;
	}
	*out = std::move(group);
	(void)id;
	return true;
}

int32_t ReplaySession::CreateBindGroup(const uint32_t* operands, uint32_t entries) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (operands == nullptr) return Fail("bind group operands are missing");
	if (entries > (std::numeric_limits<uint32_t>::max() - 3u) / 5u) {
		return Fail("bind group has too many entries");
	}
	if (operands[2] != entries) {
		return Fail("bind group entry count differs from its operands");
	}
	const uint32_t id = operands[0];
	const uint64_t length = 3u + static_cast<uint64_t>(entries) * 5u;
	if (length > std::numeric_limits<size_t>::max()) {
		return Fail("bind group words are too large");
	}
	std::vector<uint32_t> words(operands, operands + static_cast<size_t>(length));
	std::string local_error;
	std::shared_ptr<BindGroup> group;
	if (!MakeBindGroup(id, words, &group, &local_error)) return Fail(local_error);
	bind_group_words_[id] = std::move(words);
	bind_groups_[id] = std::move(group);
	return 0;
}

int32_t ReplaySession::ClearBuffer(uint32_t id, uint32_t offset, uint32_t size) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = buffers_.find(id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail("draw list names buffer " + std::to_string(id) + ", which does not exist");
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	if (!encoder_->ClearBuffer(found->second.buffer, offset, size, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::WriteTexture(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	auto found = textures_.find(id);
	if (found == textures_.end() || !found->second.texture)
		return Fail("draw list names texture " + std::to_string(id) + ", which does not exist");
	uint32_t block_size = 1;
	uint32_t block_bytes = 0;
	if (!FormatBlockInfo(
			found->second.format, found->second.texture->format(), &block_size,
			&block_bytes) ||
		block_bytes == 0) {
		return Fail("texture " + std::to_string(id) + " has no texel layout for a write");
	}
	const uint32_t width = operands[5];
	const uint32_t height = operands[6];
	const uint32_t layers = operands[7];
	const uint32_t source = operands[8];
	const uint32_t byte_length = operands[9];
	if (byte_length > 0 && memory_base_ == nullptr)
		return Fail("engine memory is not available");
	if (static_cast<uint64_t>(source) + byte_length > memory_size_)
		return Fail("write texture source lies outside engine memory");
	const uint64_t blocks_wide =
		(static_cast<uint64_t>(width) + block_size - 1u) / block_size;
	const uint64_t blocks_high =
		(static_cast<uint64_t>(height) + block_size - 1u) / block_size;
	const uint64_t bytes_per_row = blocks_wide * block_bytes;
	const uint64_t rounded_width = blocks_wide * block_size;
	const uint64_t rounded_height = blocks_high * block_size;
	const uint64_t max_u32 = std::numeric_limits<uint32_t>::max();
	if (bytes_per_row > max_u32 || blocks_high > max_u32 || rounded_width > max_u32 ||
		rounded_height > max_u32) {
		return Fail("texture write dimensions are too large");
	}
	TexelCopyTextureInfoDesc destination;
	destination.texture = found->second.texture;
	destination.mip_level = operands[1];
	destination.origin_x = operands[2];
	destination.origin_y = operands[3];
	destination.origin_z = operands[4];
	TexelCopyBufferLayoutDesc layout;
	layout.offset = 0;
	layout.bytes_per_row = static_cast<uint32_t>(bytes_per_row);
	layout.rows_per_image = static_cast<uint32_t>(blocks_high);
	Extent3DDesc write_size;
	write_size.width = static_cast<uint32_t>(rounded_width);
	write_size.height = static_cast<uint32_t>(rounded_height);
	write_size.depth_or_array_layers = layers;
	if (byte_length == 0) return 0;
	std::string local_error;
	device_->WriteTexture(
		found->second.texture, destination, memory_base_ + source, byte_length, layout,
		write_size, &local_error);
	if (!local_error.empty()) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::UploadImage(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	const uint32_t id = operands[0];
	auto texture = textures_.find(id);
	if (texture == textures_.end() || !texture->second.texture)
		return Fail("draw list names texture " + std::to_string(id) + ", which does not exist");
	const uint32_t image_id = operands[7];
	auto image = images_.find(image_id);
	if (image == images_.end() && image_resolver_) {
		std::string resolve_error;
		if (!image_resolver_(image_id, &resolve_error)) {
			return Fail(resolve_error.empty()
				? "draw list image " + std::to_string(image_id) + " could not be resolved"
				: resolve_error);
		}
		image = images_.find(image_id);
	}
	if (image == images_.end())
		return Fail("draw list names image " + std::to_string(image_id) + ", which does not exist");
	const uint32_t width = operands[5];
	const uint32_t height = operands[6];
	const uint32_t flags = operands[8];
	const uint32_t source_x = operands[9];
	const uint32_t source_y = operands[10];
	if (width == 0 || height == 0)
		return Fail("an image upload must have a positive size");
	if (image->second.width == 0 || image->second.height == 0)
		return Fail("the image has no pixels");
	if (image->second.pixels.size() % 4 != 0)
		return Fail("the image pixels do not match its size");
	const uint64_t pixel_count = image->second.pixels.size() / 4;
	if (pixel_count % image->second.width != 0 ||
		pixel_count / image->second.width != image->second.height) {
		return Fail("the image pixels do not match its size");
	}
	const WGPUTextureFormat destination_format = texture->second.texture->format();
	const bool destination_bgra = destination_format == WGPUTextureFormat_BGRA8Unorm ||
		destination_format == WGPUTextureFormat_BGRA8UnormSrgb;
	if (!destination_bgra && destination_format != WGPUTextureFormat_RGBA8Unorm &&
		destination_format != WGPUTextureFormat_RGBA8UnormSrgb) {
		return Fail("the destination texture format is not supported for image uploads");
	}
	if ((texture->second.usage & kTextureCopyDst) == 0)
		return Fail("the destination texture lacks COPY_DST usage");
	if (static_cast<uint64_t>(source_x) + width > image->second.width ||
		static_cast<uint64_t>(source_y) + height > image->second.height) {
		return Fail("the image upload is outside the image");
	}
	const uint64_t row_bytes = static_cast<uint64_t>(width) * 4;
	if (row_bytes > std::numeric_limits<uint32_t>::max()) {
		return Fail("the image upload row is too wide");
	}
	if (height > std::numeric_limits<size_t>::max() / static_cast<size_t>(row_bytes)) {
		return Fail("the image upload is too large");
	}
	std::vector<uint8_t> rows(static_cast<size_t>(height) * static_cast<size_t>(row_bytes));
	const bool source_bgra = image->second.format == 3;
	for (uint32_t y = 0; y < height; y++) {
		const uint64_t source_row =
			(static_cast<uint64_t>(source_y) + y) * image->second.width + source_x;
		const uint8_t* source =
			image->second.pixels.data() + static_cast<size_t>(source_row * 4);
		uint8_t* target =
			rows.data() + static_cast<size_t>(y) * static_cast<size_t>(row_bytes);
		if (source_bgra != destination_bgra) {
			for (uint32_t x = 0; x < width; x++) {
				const uint8_t* pixel = source + static_cast<size_t>(x) * 4;
				uint8_t* out = target + static_cast<size_t>(x) * 4;
				out[0] = pixel[2];
				out[1] = pixel[1];
				out[2] = pixel[0];
				out[3] = pixel[3];
			}
		} else {
			std::memcpy(target, source, static_cast<size_t>(row_bytes));
		}
	}
	TexelCopyTextureInfoDesc destination;
	destination.texture = texture->second.texture;
	destination.mip_level = operands[1];
	destination.origin_x = operands[2];
	destination.origin_y = operands[3];
	destination.origin_z = operands[4];
	TexelCopyBufferLayoutDesc layout;
	layout.offset = 0;
	layout.bytes_per_row = static_cast<uint32_t>(row_bytes);
	layout.rows_per_image = height;
	Extent3DDesc write_size;
	write_size.width = width;
	write_size.height = height;
	write_size.depth_or_array_layers = 1;
	std::string local_error;
	device_->WriteTexture(
		texture->second.texture, destination, rows.data(), rows.size(), layout, write_size,
		&local_error);
	if (!local_error.empty()) return Fail(local_error);
	if ((flags & kUploadRelease) != 0) {
		images_.erase(image_id);
		if (image_release_callback_) image_release_callback_(image_id);
	}
	return 0;
}

int32_t ReplaySession::ResizeCanvas(uint32_t width, uint32_t height) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (encoder_ || render_pass_ || compute_pass_)
		return Fail("ResizeCanvas cannot run while an encoder is open");
	if (!canvas_) return 0;
	std::string local_error;
	if (!canvas_->Resize(width, height, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::CreateRenderPipeline(
	const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	render_pipelines_[operands[0]] = PipelineSlot{};
	std::string local_error;
	if (!ProcessPipelineCommand(7, operands, length, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::CreateComputePipeline(
	const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	compute_pipelines_[operands[0]] = PipelineSlot{};
	std::string local_error;
	if (!ProcessPipelineCommand(8, operands, length, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::DestroyPipeline(uint32_t id) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	render_pipelines_.erase(id);
	compute_pipelines_.erase(id);
	if (pipeline_callback_) {
		const uint32_t operand = id;
		std::string local_error;
		if (!pipeline_callback_(52, &operand, 1, &local_error)) return Fail(local_error);
	}
	return 0;
}

int32_t ReplaySession::SetPipeline(uint32_t id, uint32_t* ready, uint32_t* lines) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = render_pipelines_.find(id);
	if (found == render_pipelines_.end())
		return Fail(
			"draw list names render pipeline " + std::to_string(id) + ", which does not exist");
	if (lines != nullptr) *lines = found->second.lines ? 1u : 0u;
	if (!found->second.render) {
		if (ready != nullptr) *ready = 0;
		return 0;
	}
	if (!render_pass_) return Fail("SetPipeline is outside a render pass");
	std::string local_error;
	if (!render_pass_->SetPipeline(found->second.render, &local_error)) return Fail(local_error);
	if (ready != nullptr) *ready = 1;
	return 0;
}

int32_t ReplaySession::SetComputePipeline(uint32_t id, uint32_t* ready) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = compute_pipelines_.find(id);
	if (found == compute_pipelines_.end())
		return Fail(
			"draw list names compute pipeline " + std::to_string(id) + ", which does not exist");
	if (!found->second.compute) {
		if (ready != nullptr) *ready = 0;
		return 0;
	}
	if (!compute_pass_) return Fail("SetComputePipeline is outside a compute pass");
	std::string local_error;
	if (!compute_pass_->SetPipeline(found->second.compute, &local_error))
		return Fail(local_error);
	if (ready != nullptr) *ready = 1;
	return 0;
}

int32_t ReplaySession::BeginRenderPass(
	const uint32_t* operands, uint32_t length, uint32_t label, uint32_t scope) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (render_pass_ || compute_pass_)
		return Fail("BeginRenderPass cannot run while a pass is open");
	if (length < 9) return Fail("BeginRenderPass needs at least nine operands");
	const uint32_t flags = operands[8];
	RenderPassDesc descriptor;
	descriptor.label = "replay render pass";
	const uint32_t color_id = operands[0];
	if (color_id != kNoTarget) {
		std::shared_ptr<TextureView> color_view;
		std::string local_error;
		if (!ColorView(color_id, operands[1], &color_view, &local_error))
			return Fail(local_error);
		std::shared_ptr<TextureView> resolve_view;
		if (operands[1] != kNoTarget &&
			!TargetView(operands[1], &resolve_view, &local_error)) {
			return Fail(local_error);
		}
		RenderPassColorAttachmentDesc attachment;
		attachment.view = color_view;
		attachment.resolve_target = resolve_view;
		const bool clear = (flags & kPassClearColor) != 0;
		attachment.load_op = clear ? WGPULoadOp_Clear : WGPULoadOp_Load;
		attachment.store_op = (flags & kPassStoreColor) != 0 ? WGPUStoreOp_Store
															 : WGPUStoreOp_Discard;
		attachment.clear_r = FloatAt(operands, 3);
		attachment.clear_g = FloatAt(operands, 4);
		attachment.clear_b = FloatAt(operands, 5);
		attachment.clear_a = FloatAt(operands, 6);
		if (!descriptor.color_attachments.push_back(attachment)) return Fail("too many color attachments");
		if (length > 11 && operands[9] != kNoTarget) {
			std::shared_ptr<TextureView> second_view;
			if (!TargetView(operands[9], &second_view, &local_error))
				return Fail(local_error);
			RenderPassColorAttachmentDesc second = attachment;
			second.view = second_view;
			second.resolve_target.reset();
			if (!descriptor.color_attachments.push_back(second)) return Fail("too many color attachments");
		}
	}
	const uint32_t depth_id = operands[2];
	if (depth_id != kNoTarget) {
		std::shared_ptr<TextureView> depth_view;
		std::string local_error;
		if (!TargetView(depth_id, &depth_view, &local_error)) return Fail(local_error);
		RenderPassDepthStencilAttachmentDesc depth;
		depth.view = depth_view;
		depth.depth_load_op =
			(flags & kPassClearDepth) != 0 ? WGPULoadOp_Clear : WGPULoadOp_Load;
		depth.depth_store_op =
			(flags & kPassStoreDepth) != 0 ? WGPUStoreOp_Store : WGPUStoreOp_Discard;
		depth.depth_clear_value = FloatAt(operands, 7);
		descriptor.depth_stencil = depth;
	}
	if (timer_ && timer_->started()) descriptor.timestamp_writes = timer_->PeekPassWrites();
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	auto pass = encoder_->BeginRenderPass(descriptor, &local_error);
	if (!pass) return Fail(local_error);
	if (timer_ && timer_->started()) timer_->CommitPass(true, label, scope);
	render_pass_ = std::move(pass);
	return 0;
}

int32_t ReplaySession::EndRenderPass() {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("EndRenderPass is outside a render pass");
	render_pass_->End();
	render_pass_.reset();
	return 0;
}

int32_t ReplaySession::SetBindGroup(
	uint32_t index, uint32_t group, const uint32_t* offsets, uint32_t count, bool rebuild) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (rebuild) {
		auto words = bind_group_words_.find(group);
		if (words == bind_group_words_.end())
			return Fail("no saved words for bind group " + std::to_string(group));
		std::string local_error;
		std::shared_ptr<BindGroup> rebuilt;
		if (!MakeBindGroup(group, words->second, &rebuilt, &local_error))
			return Fail(local_error);
		bind_groups_[group] = std::move(rebuilt);
	}
	auto found = bind_groups_.find(group);
	if (found == bind_groups_.end() || !found->second)
		return Fail(
			"draw list names bind group " + std::to_string(group) + ", which does not exist");
	if (count > 0 && offsets == nullptr)
		return Fail("bind group dynamic offsets are missing");
	std::string local_error;
	if (render_pass_) {
		if (!render_pass_->SetBindGroup(index, found->second, offsets, count, &local_error))
			return Fail(local_error);
		return 0;
	}
	if (compute_pass_) {
		if (!compute_pass_->SetBindGroup(index, found->second, offsets, count, &local_error))
			return Fail(local_error);
		return 0;
	}
	return Fail("SetBindGroup is outside a pass");
}

int32_t ReplaySession::SetVertexBuffer(
	uint32_t slot, uint32_t buffer_id, uint32_t offset, uint32_t size) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("SetVertexBuffer is outside a render pass");
	auto found = buffers_.find(buffer_id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail(
			"draw list names buffer " + std::to_string(buffer_id) + ", which does not exist");
	std::optional<uint64_t> optional_size;
	if (size != 0) optional_size = size;
	std::string local_error;
	if (!render_pass_->SetVertexBuffer(slot, found->second.buffer, offset, optional_size, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::SetIndexBuffer(
	uint32_t buffer_id, uint32_t format, uint32_t offset, uint32_t size) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("SetIndexBuffer is outside a render pass");
	auto found = buffers_.find(buffer_id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail(
			"draw list names buffer " + std::to_string(buffer_id) + ", which does not exist");
	std::optional<uint64_t> optional_size;
	if (size != 0) optional_size = size;
	std::string local_error;
	if (!render_pass_->SetIndexBuffer(
			found->second.buffer, format == 1 ? WGPUIndexFormat_Uint32 : WGPUIndexFormat_Uint16,
			offset, optional_size, &local_error)) {
		return Fail(local_error);
	}
	return 0;
}

int32_t ReplaySession::SetViewport(
	uint32_t x, uint32_t y, uint32_t width, uint32_t height, float min_depth,
	float max_depth) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("SetViewport is outside a render pass");
	std::string local_error;
	if (!render_pass_->SetViewport(
			static_cast<float>(x), static_cast<float>(y), static_cast<float>(width),
			static_cast<float>(height), min_depth, max_depth, &local_error)) {
		return Fail(local_error);
	}
	return 0;
}

int32_t ReplaySession::SetScissor(
	uint32_t x, uint32_t y, uint32_t width, uint32_t height) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("SetScissor is outside a render pass");
	std::string local_error;
	if (!render_pass_->SetScissorRect(x, y, width, height, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::Draw(
	uint32_t vertices, uint32_t instances, uint32_t first_vertex, uint32_t first_instance) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("Draw is outside a render pass");
	std::string local_error;
	if (!render_pass_->Draw(vertices, instances, first_vertex, first_instance, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::DrawIndexed(
	uint32_t indices, uint32_t instances, uint32_t first_index, int32_t base_vertex,
	uint32_t first_instance) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("DrawIndexed is outside a render pass");
	std::string local_error;
	if (!render_pass_->DrawIndexed(
			indices, instances, first_index, base_vertex, first_instance, &local_error)) {
		return Fail(local_error);
	}
	return 0;
}

int32_t ReplaySession::DrawIndexedIndirect(uint32_t buffer_id, uint32_t offset) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!render_pass_) return Fail("DrawIndexedIndirect is outside a render pass");
	auto found = buffers_.find(buffer_id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail(
			"draw list names buffer " + std::to_string(buffer_id) + ", which does not exist");
	std::string local_error;
	if (!render_pass_->DrawIndexedIndirect(found->second.buffer, offset, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::BeginComputePass(uint32_t label, uint32_t scope) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (render_pass_ || compute_pass_)
		return Fail("BeginComputePass cannot run while a pass is open");
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	std::optional<PassTimestampWritesDesc> writes;
	if (timer_ && timer_->started()) writes = timer_->PeekPassWrites();
	auto pass = encoder_->BeginComputePass("replay compute pass", writes, &local_error);
	if (!pass) return Fail(local_error);
	if (timer_ && timer_->started()) timer_->CommitPass(false, label, scope);
	compute_pass_ = std::move(pass);
	return 0;
}

int32_t ReplaySession::EndComputePass() {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!compute_pass_) return Fail("EndComputePass is outside a compute pass");
	compute_pass_->End();
	compute_pass_.reset();
	return 0;
}

int32_t ReplaySession::Dispatch(uint32_t x, uint32_t y, uint32_t z) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (!compute_pass_) return Fail("Dispatch is outside a compute pass");
	std::string local_error;
	if (!compute_pass_->DispatchWorkgroups(x, y, z, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::CopyBufferToBuffer(
	uint32_t source_id, uint32_t source_offset, uint32_t destination_id,
	uint32_t destination_offset, uint32_t size) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto source = buffers_.find(source_id);
	if (source == buffers_.end() || !source->second.buffer)
		return Fail("draw list names buffer " + std::to_string(source_id) + ", which does not exist");
	auto destination = buffers_.find(destination_id);
	if (destination == buffers_.end() || !destination->second.buffer)
		return Fail(
			"draw list names buffer " + std::to_string(destination_id) + ", which does not exist");
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	if (!encoder_->CopyBufferToBuffer(
			source->second.buffer, source_offset, destination->second.buffer,
			destination_offset, size, &local_error)) {
		return Fail(local_error);
	}
	return 0;
}

int32_t ReplaySession::CopyTextureToTexture(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto source = textures_.find(operands[0]);
	if (source == textures_.end() || !source->second.texture)
		return Fail("draw list names texture " + std::to_string(operands[0]) + ", which does not exist");
	auto destination = textures_.find(operands[5]);
	if (destination == textures_.end() || !destination->second.texture)
		return Fail("draw list names texture " + std::to_string(operands[5]) + ", which does not exist");
	TexelCopyTextureInfoDesc source_info = TextureLocation(source->second.texture, operands);
	TexelCopyTextureInfoDesc destination_info =
		TextureLocation(destination->second.texture, operands + 5);
	Extent3DDesc size;
	size.width = operands[10];
	size.height = operands[11];
	size.depth_or_array_layers = operands[12];
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	if (!encoder_->CopyTextureToTexture(source_info, destination_info, size, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::CopyTextureToBuffer(const uint32_t* operands) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto source = textures_.find(operands[0]);
	if (source == textures_.end() || !source->second.texture)
		return Fail("draw list names texture " + std::to_string(operands[0]) + ", which does not exist");
	auto destination = buffers_.find(operands[5]);
	if (destination == buffers_.end() || !destination->second.buffer)
		return Fail("draw list names buffer " + std::to_string(operands[5]) + ", which does not exist");
	TexelCopyTextureInfoDesc source_info = TextureLocation(source->second.texture, operands);
	TexelCopyBufferInfoDesc destination_info;
	destination_info.buffer = destination->second.buffer;
	destination_info.layout.offset = operands[6];
	destination_info.layout.bytes_per_row = operands[7];
	destination_info.layout.rows_per_image = operands[8];
	Extent3DDesc size;
	size.width = operands[9];
	size.height = operands[10];
	size.depth_or_array_layers = 1;
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	if (!encoder_->CopyTextureToBuffer(source_info, destination_info, size, &local_error))
		return Fail(local_error);
	return 0;
}

int32_t ReplaySession::ReadBuffer(
	uint32_t buffer_id, uint32_t offset, uint32_t size, uint32_t destination,
	uint32_t slot) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = buffers_.find(buffer_id);
	if (found == buffers_.end() || !found->second.buffer)
		return Fail(
			"draw list names buffer " + std::to_string(buffer_id) + ", which does not exist");
	if (control_slots_ == nullptr || slot >= control_slot_count_)
		return Fail(
			"ReadBuffer control slot " + std::to_string(slot) +
			" is outside the control block");
	if (size == 0) return Fail("ReadBuffer needs a non-empty range");
	if (memory_base_ == nullptr)
		return Fail("engine memory is not available");
	if (static_cast<uint64_t>(destination) + size > memory_size_)
		return Fail("read buffer destination lies outside engine memory");
	pending_reads_.push_back(
		PendingRead{found->second.buffer, offset, size, destination, slot});
	return 0;
}

int32_t ReplaySession::ClearTexture(
	uint32_t texture_id, uint32_t base_layer, uint32_t layer_count) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = textures_.find(texture_id);
	if (found == textures_.end() || !found->second.texture)
		return Fail(
			"draw list names texture " + std::to_string(texture_id) + ", which does not exist");
	std::string local_error;
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	for (uint32_t layer = 0; layer < layer_count; layer++) {
		TextureViewDescriptor view_desc;
		view_desc.label = "clear texture view";
		view_desc.dimension = WGPUTextureViewDimension_2D;
		view_desc.usage = WGPUTextureUsage_RenderAttachment;
		view_desc.base_array_layer = base_layer + layer;
		view_desc.array_layer_count = 1;
		auto view = found->second.texture->CreateView(view_desc, &local_error);
		if (!view) return Fail(local_error);
		RenderPassDesc pass_desc;
		pass_desc.label = "clear texture";
		RenderPassColorAttachmentDesc color;
		color.view = view;
		color.load_op = WGPULoadOp_Clear;
		color.store_op = WGPUStoreOp_Store;
		color.clear_r = 0;
		color.clear_g = 0;
		color.clear_b = 0;
		color.clear_a = 0;
		if (!pass_desc.color_attachments.push_back(color)) return Fail("too many color attachments");
		auto pass = encoder_->BeginRenderPass(pass_desc, &local_error);
		if (!pass) return Fail(local_error);
		pass->End();
	}
	return 0;
}

int32_t ReplaySession::GenerateMipmaps(uint32_t texture, uint32_t layer) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	auto found = textures_.find(texture);
	if (found == textures_.end() || !found->second.texture)
		return Fail(
			"draw list names texture " + std::to_string(texture) + ", which does not exist");
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!FormatFromCode(found->second.format, canvas_format_, &format))
		return Fail("the texture has an unknown format");
	auto mip = generator_mip_pipelines_.find(format);
	if (mip == generator_mip_pipelines_.end()) {
		const uint32_t operands[2] = {texture, layer};
		if (generator_setup_callback_) {
			std::string setup_error;
			const GeneratorSetupResult outcome =
				EnsureGeneratorSetup(15, operands, 2, &setup_error);
			if (outcome == GeneratorSetupResult::Error) return Fail(setup_error);
			if (outcome == GeneratorSetupResult::Fallback) {
				if (!generator_callback_) {
					return Fail(
						setup_error.empty()
							? "the mip generator pipeline for this texture format is not registered"
							: setup_error);
				}
				std::string local_error;
				if (!ProcessGeneratorCommand(15, operands, 2, &local_error))
					return Fail(local_error);
				return 0;
			}
			mip = generator_mip_pipelines_.find(format);
			if (mip == generator_mip_pipelines_.end()) {
				return Fail(
					std::string("the mip generator pipeline for format ") +
					TextureFormatString(format) + " is not registered");
			}
		} else if (generator_callback_) {
			std::string local_error;
			if (!ProcessGeneratorCommand(15, operands, 2, &local_error)) return Fail(local_error);
			return 0;
		} else {
			return Fail(
				std::string("the mip generator pipeline for format ") +
				TextureFormatString(format) + " is not registered");
		}
	}
	// An entry with no pipeline means the mip shader is absent, which leaves the levels as they are.
	if (!mip->second) return 0;
	std::string local_error;
	if (!NativeGenerateMipmaps(texture, layer, 0, &local_error)) return Fail(local_error);
	return 0;
}

ReplaySession::GeneratorSetupResult ReplaySession::EnsureGeneratorSetup(
	uint32_t op, const uint32_t* operands, uint32_t length, std::string* error) {
	if (!generator_setup_callback_) return GeneratorSetupResult::Fallback;
	generator_setup_calls_++;
	std::string setup_error;
	const GeneratorSetupResult outcome =
		generator_setup_callback_(op, operands, length, &setup_error);
	if (outcome == GeneratorSetupResult::Error && error != nullptr) {
		*error = setup_error.empty() ? "the generator could not set up" : setup_error;
	}
	return outcome;
}

bool ReplaySession::NativeGenerateMipmaps(
	uint32_t id, uint32_t layer, uint32_t levels, std::string* error) {
	auto found = textures_.find(id);
	if (found == textures_.end() || !found->second.texture) {
		if (error != nullptr)
			*error = "draw list names texture " + std::to_string(id) + ", which does not exist";
		return false;
	}
	TextureEntry& entry = found->second;
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!FormatFromCode(entry.format, canvas_format_, &format)) {
		if (error != nullptr) *error = "the texture has an unknown format";
		return false;
	}
	auto piped = generator_mip_pipelines_.find(format);
	if (piped == generator_mip_pipelines_.end()) {
		if (error != nullptr)
			*error = std::string("the mip generator pipeline for format ") +
				TextureFormatString(format) + " is not registered";
		return false;
	}
	if (!piped->second) return true;
	const std::shared_ptr<RenderPipeline> pipeline = piped->second;
	if (!generator_mip_sampler_) {
		SamplerDesc sampler;
		sampler.label = "mip sampler";
		sampler.mag_filter = WGPUFilterMode_Linear;
		sampler.min_filter = WGPUFilterMode_Linear;
		std::string sampler_error;
		generator_mip_sampler_ = device_->CreateSampler(sampler, &sampler_error);
		if (!generator_mip_sampler_) {
			if (error != nullptr)
				*error = sampler_error.empty() ? "could not create the mip sampler" : sampler_error;
			return false;
		}
	}
	const uint32_t mips = entry.texture->mip_level_count();
	auto chained = mip_chains_.find(id);
	if (chained == mip_chains_.end() || chained->second.layer != layer ||
		chained->second.pipeline != pipeline) {
		MipChain chain;
		chain.layer = layer;
		chain.pipeline = pipeline;
		std::string layout_error;
		auto layout = pipeline->GetBindGroupLayout(0, &layout_error);
		if (!layout) {
			if (error != nullptr)
				*error = layout_error.empty() ? "the mip pipeline has no layout" : layout_error;
			return false;
		}
		for (uint32_t level = 1; level < mips; level++) {
			TextureViewDescriptor source_desc;
			source_desc.label = "mip source";
			source_desc.dimension = WGPUTextureViewDimension_2DArray;
			source_desc.base_mip_level = level - 1;
			source_desc.mip_level_count = 1;
			source_desc.usage = WGPUTextureUsage_TextureBinding;
			auto source = entry.texture->CreateView(source_desc, error);
			if (!source) return false;
			BindGroupDesc group_desc;
			group_desc.label = "mip levels";
			group_desc.layout = layout;
			BindGroupEntryDesc source_entry;
			source_entry.binding = 0;
			source_entry.kind = BindGroupEntryDesc::ResourceKind::TextureView;
			source_entry.view = source;
			group_desc.entries.push_back(std::move(source_entry));
			BindGroupEntryDesc sampler_entry;
			sampler_entry.binding = 1;
			sampler_entry.kind = BindGroupEntryDesc::ResourceKind::Sampler;
			sampler_entry.sampler = generator_mip_sampler_;
			group_desc.entries.push_back(std::move(sampler_entry));
			auto group = device_->CreateBindGroup(group_desc, error);
			if (!group) return false;
			chain.groups.push_back(std::move(group));
			TextureViewDescriptor target_desc;
			target_desc.label = "mip target";
			target_desc.dimension = WGPUTextureViewDimension_2D;
			target_desc.base_mip_level = level;
			target_desc.mip_level_count = 1;
			target_desc.base_array_layer = layer;
			target_desc.array_layer_count = 1;
			target_desc.usage = WGPUTextureUsage_RenderAttachment;
			auto target = entry.texture->CreateView(target_desc, error);
			if (!target) return false;
			RenderPassDesc pass;
			pass.label = "mip level";
			RenderPassColorAttachmentDesc color;
			color.view = target;
			color.load_op = WGPULoadOp_Clear;
			color.store_op = WGPUStoreOp_Store;
			color.clear_r = 0;
			color.clear_g = 0;
			color.clear_b = 0;
			color.clear_a = 0;
			if (!pass.color_attachments.push_back(std::move(color))) {
				if (error != nullptr) *error = "too many color attachments";
				return false;
			}
			chain.passes.push_back(std::move(pass));
		}
		chained = mip_chains_.insert_or_assign(id, std::move(chain)).first;
	}
	MipChain& chain = chained->second;
	const uint32_t count = levels == 0 ? mips : std::min(levels, mips);
	if (!EnsureEncoder(error)) return false;
	for (uint32_t level = 1; level < count && level - 1 < chain.passes.size(); level++) {
		auto pass = encoder_->BeginRenderPass(chain.passes[level - 1], error);
		if (!pass) return false;
		if (!pass->SetPipeline(pipeline, error)) return false;
		if (!pass->SetBindGroup(0, chain.groups[level - 1], nullptr, 0, error)) return false;
		if (!pass->Draw(3, 1, 0, layer, error)) return false;
		pass->End();
	}
	return true;
}

bool ReplaySession::NativeCopyIntoImage(const uint32_t* operands, std::string* error) {
	const uint32_t source_id = operands[0];
	const uint32_t source_layer = operands[1];
	const uint32_t dest_id = operands[2];
	const uint32_t dest_layer = operands[3];
	const uint32_t size = operands[4];
	const uint32_t levels = operands[5];
	auto source = textures_.find(source_id);
	auto dest = textures_.find(dest_id);
	if (source == textures_.end() || !source->second.texture ||
		dest == textures_.end() || !dest->second.texture) {
		if (error != nullptr) *error = "CopyIntoImage names a texture that does not exist";
		return false;
	}
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!FormatFromCode(dest->second.format, canvas_format_, &format)) {
		if (error != nullptr) *error = "the destination texture has an unknown format";
		return false;
	}
	auto piped = generator_scale_pipelines_.find(format);
	if (piped == generator_scale_pipelines_.end() || !piped->second) {
		if (error != nullptr)
			*error = std::string("the copy-into-image scale pipeline for format ") +
				TextureFormatString(format) + " is not registered";
		return false;
	}
	if (generator_mip_pipelines_.find(format) == generator_mip_pipelines_.end()) {
		if (error != nullptr)
			*error = std::string("the mip generator pipeline for format ") +
				TextureFormatString(format) + " is not registered";
		return false;
	}
	const std::shared_ptr<RenderPipeline> pipeline = piped->second;
	if (!generator_mip_sampler_) {
		SamplerDesc sampler;
		sampler.label = "mip sampler";
		sampler.mag_filter = WGPUFilterMode_Linear;
		sampler.min_filter = WGPUFilterMode_Linear;
		std::string sampler_error;
		generator_mip_sampler_ = device_->CreateSampler(sampler, &sampler_error);
		if (!generator_mip_sampler_) {
			if (error != nullptr)
				*error = sampler_error.empty() ? "could not create the mip sampler" : sampler_error;
			return false;
		}
	}
	TextureViewDescriptor source_desc;
	source_desc.label = "scale source";
	source_desc.dimension = WGPUTextureViewDimension_2DArray;
	source_desc.base_mip_level = 0;
	source_desc.mip_level_count = 1;
	source_desc.usage = WGPUTextureUsage_TextureBinding;
	auto source_view = source->second.texture->CreateView(source_desc, error);
	if (!source_view) return false;
	std::string layout_error;
	auto layout = pipeline->GetBindGroupLayout(0, &layout_error);
	if (!layout) {
		if (error != nullptr)
			*error = layout_error.empty() ? "the scale pipeline has no layout" : layout_error;
		return false;
	}
	BindGroupDesc group_desc;
	group_desc.label = "image scale";
	group_desc.layout = layout;
	BindGroupEntryDesc source_entry;
	source_entry.binding = 0;
	source_entry.kind = BindGroupEntryDesc::ResourceKind::TextureView;
	source_entry.view = source_view;
	group_desc.entries.push_back(std::move(source_entry));
	BindGroupEntryDesc sampler_entry;
	sampler_entry.binding = 1;
	sampler_entry.kind = BindGroupEntryDesc::ResourceKind::Sampler;
	sampler_entry.sampler = generator_mip_sampler_;
	group_desc.entries.push_back(std::move(sampler_entry));
	auto group = device_->CreateBindGroup(group_desc, error);
	if (!group) return false;
	TextureViewDescriptor target_desc;
	target_desc.label = "image scale target";
	target_desc.dimension = WGPUTextureViewDimension_2D;
	target_desc.base_mip_level = 0;
	target_desc.mip_level_count = 1;
	target_desc.base_array_layer = dest_layer;
	target_desc.array_layer_count = 1;
	target_desc.usage = WGPUTextureUsage_RenderAttachment;
	auto target = dest->second.texture->CreateView(target_desc, error);
	if (!target) return false;
	RenderPassDesc pass;
	pass.label = "image scale";
	RenderPassColorAttachmentDesc color;
	color.view = target;
	color.load_op = WGPULoadOp_Clear;
	color.store_op = WGPUStoreOp_Store;
	color.clear_r = 0;
	color.clear_g = 0;
	color.clear_b = 0;
	color.clear_a = 0;
	if (!pass.color_attachments.push_back(std::move(color))) {
		if (error != nullptr) *error = "too many color attachments";
		return false;
	}
	if (!EnsureEncoder(error)) return false;
	auto encoder_pass = encoder_->BeginRenderPass(pass, error);
	if (!encoder_pass) return false;
	if (!encoder_pass->SetPipeline(pipeline, error)) return false;
	if (!encoder_pass->SetBindGroup(0, group, nullptr, 0, error)) return false;
	if (!encoder_pass->SetScissorRect(0, 0, size, size, error)) return false;
	if (!encoder_pass->Draw(3, 1, 0, size | (source_layer << 10), error)) return false;
	encoder_pass->End();
	return NativeGenerateMipmaps(dest_id, dest_layer, levels, error);
}

int32_t ReplaySession::GenerateTexture(const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	std::string local_error;
	if (!ProcessGeneratorCommand(54, operands, length, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::SkyMapStep(const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	std::string local_error;
	SkyMapState* map = nullptr;
	if (generator_setup_callback_) {
		const GeneratorSetupResult outcome = EnsureSkyMap(operands, length, &map, &local_error);
		if (outcome == GeneratorSetupResult::Error) return Fail(local_error);
		if (outcome == GeneratorSetupResult::Handled) {
			if (!NativeSkyMapStep(map, operands, &local_error)) return Fail(local_error);
			return 0;
		}
		if (!generator_callback_) {
			return Fail(
				local_error.empty()
					? "the sky map generator is not registered for this command"
					: local_error);
		}
	}
	if (!ProcessGeneratorCommand(55, operands, length, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::ProbeFilter(const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (operands == nullptr || length == 0) return Fail("ProbeFilter needs operands");
	std::string local_error;
	const std::string key(
		reinterpret_cast<const char*>(operands), static_cast<size_t>(length) * sizeof(uint32_t));
	const std::vector<ProbeDraw>* draws = nullptr;
	auto cached = probe_filter_cache_.find(key);
	if (cached != probe_filter_cache_.end()) {
		draws = &cached->second;
	} else if (generator_setup_callback_) {
		std::string setup_error;
		probe_draws_.clear();
		const GeneratorSetupResult outcome =
			EnsureGeneratorSetup(56, operands, length, &setup_error);
		if (outcome == GeneratorSetupResult::Error) return Fail(setup_error);
		if (outcome == GeneratorSetupResult::Fallback) {
			if (!generator_callback_) {
				return Fail(
					setup_error.empty()
						? "the probe filter generator is not registered for this command"
						: setup_error);
			}
			if (!ProcessGeneratorCommand(56, operands, length, &local_error))
				return Fail(local_error);
			return 0;
		}
		if (probe_draws_.empty()) {
			return Fail("the probe filter setup registered no draws");
		}
		cached = probe_filter_cache_.emplace(key, probe_draws_).first;
		draws = &cached->second;
	} else {
		if (!ProcessGeneratorCommand(56, operands, length, &local_error))
			return Fail(local_error);
		return 0;
	}
	if (!EnsureEncoder(&local_error)) return Fail(local_error);
	for (const ProbeDraw& draw : *draws) {
		RenderPassDesc pass;
		pass.label = "probe filter";
		RenderPassColorAttachmentDesc color;
		color.view = draw.view;
		color.load_op = WGPULoadOp_Clear;
		color.store_op = WGPUStoreOp_Store;
		color.clear_r = 0;
		color.clear_g = 0;
		color.clear_b = 0;
		color.clear_a = 0;
		if (!pass.color_attachments.push_back(std::move(color)))
			return Fail("too many color attachments");
		auto render = encoder_->BeginRenderPass(pass, &local_error);
		if (!render) return Fail(local_error);
		if (!render->SetPipeline(draw.pipeline, &local_error) ||
			!render->SetBindGroup(0, draw.group, &draw.offset, 1, &local_error) ||
			!render->Draw(3, 1, 0, 0, &local_error)) {
			render->End();
			return Fail(local_error);
		}
		render->End();
	}
	return 0;
}

int32_t ReplaySession::CopyIntoImage(const uint32_t* operands, uint32_t length) {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	std::string local_error;
	if (length < 6 || !operands) return Fail("CopyIntoImage needs six operands");
	auto dest = textures_.find(operands[2]);
	if (dest != textures_.end() && dest->second.texture) {
		WGPUTextureFormat format = WGPUTextureFormat_Undefined;
		if (!FormatFromCode(dest->second.format, canvas_format_, &format))
			return Fail("the destination texture has an unknown format");
		auto scale = generator_scale_pipelines_.find(format);
		const bool ready = scale != generator_scale_pipelines_.end() && scale->second &&
			generator_mip_pipelines_.find(format) != generator_mip_pipelines_.end();
		if (!ready) {
			if (generator_setup_callback_) {
				std::string setup_error;
				const GeneratorSetupResult outcome =
					EnsureGeneratorSetup(59, operands, length, &setup_error);
				if (outcome == GeneratorSetupResult::Error) return Fail(setup_error);
				if (outcome == GeneratorSetupResult::Fallback) {
					if (!generator_callback_) {
						return Fail(
							setup_error.empty()
								? "the copy-into-image pipeline for this format is not registered"
								: setup_error);
					}
					if (!ProcessGeneratorCommand(59, operands, length, &local_error))
						return Fail(local_error);
					return 0;
				}
				scale = generator_scale_pipelines_.find(format);
				if (scale == generator_scale_pipelines_.end() || !scale->second) {
					return Fail(
						std::string("the copy-into-image scale pipeline for format ") +
						TextureFormatString(format) + " is not registered");
				}
				if (generator_mip_pipelines_.find(format) == generator_mip_pipelines_.end()) {
					return Fail(
						std::string("the mip generator pipeline for format ") +
						TextureFormatString(format) + " is not registered");
				}
			} else if (generator_callback_) {
				if (!ProcessGeneratorCommand(59, operands, length, &local_error))
					return Fail(local_error);
				return 0;
			} else {
				return Fail(
					std::string("the copy-into-image scale pipeline for format ") +
					TextureFormatString(format) + " is not registered");
			}
		}
	}
	if (!NativeCopyIntoImage(operands, &local_error)) return Fail(local_error);
	return 0;
}

int32_t ReplaySession::Submit() {
	if (const int32_t ready = BeginOperation(); ready != 0) return ready;
	if (render_pass_ || compute_pass_)
		return Fail("Submit cannot run while a pass is open");
	if (timer_ && timer_->started()) timer_->EndFrame();
	std::string local_error;
	if (encoder_) {
		auto encoder = std::move(encoder_);
		auto command = encoder->Finish(&local_error);
		if (!command) return Fail(local_error);
		device_->Submit(command, &local_error);
		if (!local_error.empty()) return Fail(local_error);
	}
	if (retired_state_) {
		auto batch = retired_state_->TakeForSubmit();
		if (batch && !batch->empty()) {
			auto state = retired_state_;
			std::string retired_error;
			device_->OnSubmittedWorkDone(
				[state, batch](WGPUQueueWorkDoneStatus status, std::string) {
					if (status == WGPUQueueWorkDoneStatus_Success) {
						state->CompleteBatch(*batch);
					}
				},
				&retired_error);
		}
	}
	auto memory = memory_state_;
	std::string first_error;
	for (const PendingRead& read : pending_reads_) {
		auto buffer = read.buffer;
		const uint32_t offset = read.offset;
		const uint32_t size = read.size;
		const uint32_t destination = read.destination;
		const uint32_t slot = read.slot;
		std::string map_error;
		buffer->MapAsync(
			WGPUMapMode_Read, offset, size,
			[memory, buffer, offset, size, destination, slot](
				WGPUMapAsyncStatus status, std::string) {
				if (status != WGPUMapAsyncStatus_Success) {
					buffer->Unmap();
					return;
				}
				if (!memory) {
					buffer->Unmap();
					return;
				}
				std::string read_error;
				const void* mapped = buffer->MappedConstRange(offset, size, &read_error);
				if (mapped == nullptr) {
					buffer->Unmap();
					return;
				}
				if (!memory->Deliver(destination, size, slot, mapped, buffer)) {
					buffer->Unmap();
				}
			},
			&map_error);
		if (!map_error.empty() && first_error.empty()) first_error = map_error;
	}
	pending_reads_.clear();
	if (timer_ && timer_->started()) timer_->AfterSubmit();
	if (!first_error.empty()) return Fail(first_error);
	return 0;
}

} // namespace null3d::host::webgpu

extern "C" {

int32_t n3d_replay_set_memory(
	N3dReplaySession* session, const uint8_t* base, uint64_t size, int32_t* slots,
	uint32_t slot_count) {
	return session != nullptr ? session->SetMemory(base, size, slots, slot_count) : -1;
}
int32_t n3d_replay_create_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t size, uint32_t usage) {
	return session != nullptr ? session->CreateBuffer(id, size, usage) : -1;
}
int32_t n3d_replay_write_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t offset, uint32_t source, uint32_t size) {
	return session != nullptr ? session->WriteBuffer(id, offset, source, size) : -1;
}
int32_t n3d_replay_destroy_buffer(N3dReplaySession* session, uint32_t id) {
	return session != nullptr ? session->DestroyBuffer(id) : -1;
}
int32_t n3d_replay_create_texture(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CreateTexture(operands) : -1;
}
int32_t n3d_replay_destroy_texture(N3dReplaySession* session, uint32_t id) {
	return session != nullptr ? session->DestroyTexture(id) : -1;
}
int32_t n3d_replay_create_texture_view(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CreateTextureView(operands) : -1;
}
int32_t n3d_replay_create_bind_view(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CreateBindView(operands) : -1;
}
int32_t n3d_replay_create_sampler(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CreateSampler(operands) : -1;
}
int32_t n3d_replay_create_bind_group(
	N3dReplaySession* session, const uint32_t* operands, uint32_t entries) {
	return session != nullptr ? session->CreateBindGroup(operands, entries) : -1;
}
int32_t n3d_replay_clear_buffer(
	N3dReplaySession* session, uint32_t id, uint32_t offset, uint32_t size) {
	return session != nullptr ? session->ClearBuffer(id, offset, size) : -1;
}
int32_t n3d_replay_write_texture(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->WriteTexture(operands) : -1;
}
int32_t n3d_replay_upload_image(N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->UploadImage(operands) : -1;
}
int32_t n3d_replay_release_image(N3dReplaySession* session, uint32_t id) {
	return session != nullptr ? session->ReleaseImage(id) : -1;
}
int32_t n3d_replay_resize_canvas(
	N3dReplaySession* session, uint32_t width, uint32_t height) {
	return session != nullptr ? session->ResizeCanvas(width, height) : -1;
}
int32_t n3d_replay_create_render_pipeline(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->CreateRenderPipeline(operands, length) : -1;
}
int32_t n3d_replay_create_compute_pipeline(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->CreateComputePipeline(operands, length) : -1;
}
int32_t n3d_replay_destroy_pipeline(N3dReplaySession* session, uint32_t id) {
	return session != nullptr ? session->DestroyPipeline(id) : -1;
}
int32_t n3d_replay_set_pipeline(
	N3dReplaySession* session, uint32_t id, uint32_t* ready, uint32_t* lines) {
	return session != nullptr ? session->SetPipeline(id, ready, lines) : -1;
}
int32_t n3d_replay_set_compute_pipeline(
	N3dReplaySession* session, uint32_t id, uint32_t* ready) {
	return session != nullptr ? session->SetComputePipeline(id, ready) : -1;
}
int32_t n3d_replay_begin_render_pass(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length, uint32_t label,
	uint32_t scope) {
	return session != nullptr
		? session->BeginRenderPass(operands, length, label, scope)
		: -1;
}
int32_t n3d_replay_end_render_pass(N3dReplaySession* session) {
	return session != nullptr ? session->EndRenderPass() : -1;
}
int32_t n3d_replay_set_bind_group(
	N3dReplaySession* session, uint32_t index, uint32_t group, const uint32_t* offsets,
	uint32_t count, uint32_t rebuild) {
	return session != nullptr
		? session->SetBindGroup(index, group, offsets, count, rebuild != 0)
		: -1;
}
int32_t n3d_replay_set_vertex_buffer(
	N3dReplaySession* session, uint32_t slot, uint32_t buffer, uint32_t offset, uint32_t size) {
	return session != nullptr
		? session->SetVertexBuffer(slot, buffer, offset, size)
		: -1;
}
int32_t n3d_replay_set_index_buffer(
	N3dReplaySession* session, uint32_t buffer, uint32_t format, uint32_t offset,
	uint32_t size) {
	return session != nullptr
		? session->SetIndexBuffer(buffer, format, offset, size)
		: -1;
}
int32_t n3d_replay_set_viewport(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t width, uint32_t height,
	float min_depth, float max_depth) {
	return session != nullptr
		? session->SetViewport(x, y, width, height, min_depth, max_depth)
		: -1;
}
int32_t n3d_replay_set_scissor(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t width, uint32_t height) {
	return session != nullptr ? session->SetScissor(x, y, width, height) : -1;
}
int32_t n3d_replay_draw(
	N3dReplaySession* session, uint32_t vertices, uint32_t instances, uint32_t first_vertex,
	uint32_t first_instance) {
	return session != nullptr
		? session->Draw(vertices, instances, first_vertex, first_instance)
		: -1;
}
int32_t n3d_replay_draw_indexed(
	N3dReplaySession* session, uint32_t indices, uint32_t instances, uint32_t first_index,
	int32_t base_vertex, uint32_t first_instance) {
	return session != nullptr
		? session->DrawIndexed(indices, instances, first_index, base_vertex, first_instance)
		: -1;
}
int32_t n3d_replay_draw_indexed_indirect(
	N3dReplaySession* session, uint32_t buffer, uint32_t offset) {
	return session != nullptr
		? session->DrawIndexedIndirect(buffer, offset)
		: -1;
}
int32_t n3d_replay_begin_compute_pass(
	N3dReplaySession* session, uint32_t label, uint32_t scope) {
	return session != nullptr ? session->BeginComputePass(label, scope) : -1;
}
int32_t n3d_replay_end_compute_pass(N3dReplaySession* session) {
	return session != nullptr ? session->EndComputePass() : -1;
}
int32_t n3d_replay_dispatch(
	N3dReplaySession* session, uint32_t x, uint32_t y, uint32_t z) {
	return session != nullptr ? session->Dispatch(x, y, z) : -1;
}
int32_t n3d_replay_copy_buffer_to_buffer(
	N3dReplaySession* session, uint32_t source, uint32_t source_offset, uint32_t destination,
	uint32_t destination_offset, uint32_t size) {
	return session != nullptr
		? session->CopyBufferToBuffer(
			  source, source_offset, destination, destination_offset, size)
		: -1;
}
int32_t n3d_replay_copy_texture_to_texture(
	N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CopyTextureToTexture(operands) : -1;
}
int32_t n3d_replay_copy_texture_to_buffer(
	N3dReplaySession* session, const uint32_t* operands) {
	return session != nullptr ? session->CopyTextureToBuffer(operands) : -1;
}
int32_t n3d_replay_read_buffer(
	N3dReplaySession* session, uint32_t buffer, uint32_t offset, uint32_t size,
	uint32_t destination, uint32_t slot) {
	return session != nullptr
		? session->ReadBuffer(buffer, offset, size, destination, slot)
		: -1;
}
int32_t n3d_replay_clear_texture(
	N3dReplaySession* session, uint32_t texture, uint32_t base_layer, uint32_t layer_count) {
	return session != nullptr
		? session->ClearTexture(texture, base_layer, layer_count)
		: -1;
}
int32_t n3d_replay_generate_mipmaps(
	N3dReplaySession* session, uint32_t texture, uint32_t layer) {
	return session != nullptr ? session->GenerateMipmaps(texture, layer) : -1;
}
int32_t n3d_replay_generate_texture(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->GenerateTexture(operands, length) : -1;
}
int32_t n3d_replay_sky_map_step(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->SkyMapStep(operands, length) : -1;
}
int32_t n3d_replay_probe_filter(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->ProbeFilter(operands, length) : -1;
}
int32_t n3d_replay_copy_into_image(
	N3dReplaySession* session, const uint32_t* operands, uint32_t length) {
	return session != nullptr ? session->CopyIntoImage(operands, length) : -1;
}
int32_t n3d_replay_submit(N3dReplaySession* session) {
	return session != nullptr ? session->Submit() : -1;
}
const char* n3d_replay_session_error(N3dReplaySession* session) {
	return session ? session->error().c_str() : "no replay session";
}

} // extern "C"
