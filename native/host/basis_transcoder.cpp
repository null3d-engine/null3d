#include "decoders.h"

#include "basisu_transcoder.h"

#include <algorithm>
#include <limits>
#include <mutex>
#include <string>

namespace null3d::host {

namespace {

constexpr size_t kKtx2HeaderBytes = 80;
constexpr size_t kKtx2LevelBytes = 24;
constexpr uint32_t kKtx2RawBlockBytes = 16;
constexpr uint32_t kKtx2SupercompressionNone = 0;
constexpr uint32_t kKtx2SupercompressionBasisLz = 1;
constexpr uint32_t kKtx2SupercompressionZstandard = 2;
constexpr uint32_t kKtx2ModelEtc1s = 163;
constexpr uint32_t kKtx2ModelUastc = 166;
constexpr uint32_t kKtx2ModelUastcHdr = 167;
constexpr uint32_t kKtx2VkFormatAstc4x4Sfloat = 1000066000;
constexpr size_t kKtx2DescriptorBytes = 24;
constexpr size_t kKtx2SampleBytes = 16;
constexpr uint8_t kKtx2Identifier[12] = {
	0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
};

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

bool FormatOf(Ktx2Format format, basist::transcoder_texture_format* out) {
	switch (format) {
		case Ktx2Format::Astc4x4Rgba:
			*out = basist::transcoder_texture_format::cTFASTC_LDR_4x4_RGBA;
			return true;
		case Ktx2Format::Bc6h:
			*out = basist::transcoder_texture_format::cTFBC6H;
			return true;
		case Ktx2Format::Bc7Rgba:
			*out = basist::transcoder_texture_format::cTFBC7_RGBA;
			return true;
		case Ktx2Format::Etc1Rgb:
			*out = basist::transcoder_texture_format::cTFETC1_RGB;
			return true;
		case Ktx2Format::Etc2Rgba:
			*out = basist::transcoder_texture_format::cTFETC2_RGBA;
			return true;
		case Ktx2Format::Rgba32:
			*out = basist::transcoder_texture_format::cTFRGBA32;
			return true;
		case Ktx2Format::Rgb9e5:
			*out = basist::transcoder_texture_format::cTFRGB_9E5;
			return true;
	}
	return false;
}

const char* FormatName(Ktx2Format format) {
	switch (format) {
		case Ktx2Format::Astc4x4Rgba:
			return "astc-4x4-unorm";
		case Ktx2Format::Bc6h:
			return "bc6h-rgb-ufloat";
		case Ktx2Format::Bc7Rgba:
			return "bc7-rgba-unorm";
		case Ktx2Format::Etc1Rgb:
			return "etc2-rgb8unorm";
		case Ktx2Format::Etc2Rgba:
			return "etc2-rgba8unorm";
		case Ktx2Format::Rgba32:
			return "rgba8unorm";
		case Ktx2Format::Rgb9e5:
			return "rgb9e5ufloat";
	}
	return "unknown";
}

/** The bytes of one 4 x 4 block, or zero for an uncompressed format, whose texel is four bytes. */
uint32_t BlockBytes(Ktx2Format format) {
	switch (format) {
		case Ktx2Format::Astc4x4Rgba:
		case Ktx2Format::Bc6h:
		case Ktx2Format::Bc7Rgba:
		case Ktx2Format::Etc2Rgba:
			return 16;
		case Ktx2Format::Etc1Rgb:
			return 8;
		case Ktx2Format::Rgba32:
		case Ktx2Format::Rgb9e5:
			return 0;
	}
	return 0;
}

uint32_t Word(const uint8_t* file, size_t at) {
	return static_cast<uint32_t>(file[at]) |
		(static_cast<uint32_t>(file[at + 1]) << 8) |
		(static_cast<uint32_t>(file[at + 2]) << 16) |
		(static_cast<uint32_t>(file[at + 3]) << 24);
}

bool MulWithin(uint64_t a, uint64_t b, uint64_t cap, uint64_t* out) {
	if (a == 0 || b == 0) {
		*out = 0;
		return true;
	}
	if (a > cap / b) return false;
	const uint64_t product = a * b;
	if (product > cap) return false;
	*out = product;
	return true;
}

bool AddWithin(uint64_t a, uint64_t b, uint64_t cap, uint64_t* out) {
	if (a > cap || b > cap - a) return false;
	*out = a + b;
	return true;
}

uint32_t SideAt(uint32_t side, uint32_t level) {
	const uint32_t shifted = level >= 32 ? 0 : side >> level;
	return std::max<uint32_t>(1, shifted);
}

uint32_t FullChain(uint32_t width, uint32_t height) {
	uint32_t side = std::max<uint32_t>(1, std::max(width, height));
	uint32_t chain = 0;
	do {
		chain++;
		side >>= 1;
	} while (side > 0);
	return chain;
}

uint64_t RawTexelBytes(
	uint32_t width, uint32_t height, uint32_t level, uint32_t layers, uint64_t cap) {
	const uint64_t across = SideAt(width, level);
	const uint64_t down = SideAt(height, level);
	uint64_t value = 0;
	if (!MulWithin((across + 3) / 4, (down + 3) / 4, cap, &value)) return cap;
	if (!MulWithin(value, kKtx2RawBlockBytes, cap, &value)) return cap;
	if (!MulWithin(value, layers, cap, &value)) return cap;
	return value;
}

bool TextureBytesWithin(
	Ktx2Format format, uint32_t width, uint32_t height, uint32_t layers, uint32_t levels,
	uint64_t cap, uint64_t* out) {
	const uint32_t block = BlockBytes(format);
	uint64_t total = 0;
	for (uint32_t level = 0; level < levels; level++) {
		const uint64_t across = SideAt(width, level);
		const uint64_t down = SideAt(height, level);
		uint64_t level_bytes = 0;
		if (block == 0) {
			if (!MulWithin(across, down, cap, &level_bytes)) return false;
			if (!MulWithin(level_bytes, 4, cap, &level_bytes)) return false;
		} else {
			if (!MulWithin((across + 3) / 4, (down + 3) / 4, cap, &level_bytes)) return false;
			if (!MulWithin(level_bytes, block, cap, &level_bytes)) return false;
		}
		if (!AddWithin(total, level_bytes, cap, &total)) return false;
	}
	if (!MulWithin(total, layers, cap, &total)) return false;
	*out = total;
	return true;
}

struct Ktx2Header {
	uint32_t width = 0;
	uint32_t height = 0;
	uint32_t layers = 1;
	uint32_t levels = 1;
	uint32_t supercompression = 0;
};

bool ReadKtx2Header(
	const uint8_t* file, size_t file_length, const Ktx2Limits& limits,
	Ktx2Header* header, std::string* error) {
	if (file_length < kKtx2HeaderBytes ||
		!std::equal(kKtx2Identifier, kKtx2Identifier + 12, file)) {
		SetError(error, "the file does not start with a KTX2 header");
		return false;
	}
	const uint32_t vk_format = Word(file, 12);
	const uint32_t width = Word(file, 20);
	const uint32_t height = Word(file, 24);
	const uint32_t depth = Word(file, 28);
	const uint32_t layers = Word(file, 32);
	const uint32_t faces = Word(file, 36);
	const uint32_t levels = Word(file, 40);
	const uint32_t supercompression = Word(file, 44);
	const uint32_t dfd = Word(file, 48);
	const uint32_t dfd_bytes = Word(file, 52);
	const uint64_t dfd_end = static_cast<uint64_t>(dfd) + dfd_bytes;
	if (dfd_end > file_length ||
		dfd_bytes < 4 + kKtx2DescriptorBytes + kKtx2SampleBytes) {
		SetError(error, "its data format descriptor is cut short");
		return false;
	}
	const uint32_t model = file[static_cast<size_t>(dfd) + 12];
	if (vk_format != 0 &&
		!(model == kKtx2ModelUastcHdr && vk_format == kKtx2VkFormatAstc4x4Sfloat)) {
		SetError(
			error,
			"it holds texels in Vulkan format " + std::to_string(vk_format) +
				", and the engine loads KTX2 files of Basis Universal data, in ETC1S, UASTC or UASTC HDR");
		return false;
	}
	if (depth > 0) {
		SetError(error, "it holds a 3D texture");
		return false;
	}
	if (faces != 1) {
		SetError(error, "it holds a cube map");
		return false;
	}
	if (width == 0 || height == 0) {
		SetError(error, "it has no texels");
		return false;
	}
	if (model == kKtx2ModelEtc1s) {
		if (supercompression != kKtx2SupercompressionBasisLz) {
			SetError(error, "its ETC1S data is not in BasisLZ");
			return false;
		}
	} else if (model == kKtx2ModelUastc || model == kKtx2ModelUastcHdr) {
		if (supercompression != kKtx2SupercompressionNone &&
			supercompression != kKtx2SupercompressionZstandard) {
			SetError(
				error,
				"its UASTC data has supercompression scheme " +
					std::to_string(supercompression));
			return false;
		}
	} else {
		SetError(
			error,
			"it holds data of color model " + std::to_string(model) +
				", and the engine loads ETC1S, UASTC and UASTC HDR data");
		return false;
	}
	if (levels < 1) {
		SetError(error, "it holds no mip levels");
		return false;
	}
	if (static_cast<uint64_t>(levels) * kKtx2LevelBytes + kKtx2HeaderBytes > file_length) {
		SetError(error, "its level index is cut short");
		return false;
	}
	const uint32_t layer_count = std::max<uint32_t>(1, layers);
	for (uint32_t level = 0; level < levels; level++) {
		const size_t at = kKtx2HeaderBytes + static_cast<size_t>(level) * kKtx2LevelBytes;
		const uint32_t offset = Word(file, at);
		const uint32_t offset_high = Word(file, at + 4);
		const uint32_t length = Word(file, at + 8);
		const uint32_t length_high = Word(file, at + 12);
		const uint32_t uncompressed = Word(file, at + 16);
		const uint32_t uncompressed_high = Word(file, at + 20);
		if (offset_high != 0 || length_high != 0 || uncompressed_high != 0) {
			SetError(
				error,
				"its level " + std::to_string(level) +
					" holds more than 4 GiB of data or texels, more than any texture the engine loads");
			return false;
		}
		if (offset < kKtx2HeaderBytes || length == 0 ||
			static_cast<uint64_t>(offset) + length > file_length) {
			SetError(error, "its level " + std::to_string(level) + "'s data lies outside the file");
			return false;
		}
		const uint64_t texels = RawTexelBytes(
			width, height, level, layer_count, limits.itemBytes);
		if (uncompressed > texels) {
			SetError(
				error,
				"its level " + std::to_string(level) + " says it decompresses to " +
					std::to_string(uncompressed) + " bytes, more than the " +
					std::to_string(texels) + " bytes that its texels hold");
			return false;
		}
		if (model == kKtx2ModelEtc1s && uncompressed != 0) {
			SetError(
				error,
				"its level " + std::to_string(level) +
					" gives an uncompressed length, and BasisLZ data holds none");
			return false;
		}
		if (supercompression == kKtx2SupercompressionZstandard && uncompressed == 0) {
			SetError(
				error,
				"its level " + std::to_string(level) +
					" holds no uncompressed length, which Zstandard data must give");
			return false;
		}
	}
	header->width = width;
	header->height = height;
	header->layers = layer_count;
	header->levels = levels;
	header->supercompression = supercompression;
	return true;
}

} // namespace

bool ParseKtx2Format(std::string_view name, Ktx2Format* format) {
	if (format == nullptr) return false;
	if (name == "cTFASTC_4x4_RGBA") {
		*format = Ktx2Format::Astc4x4Rgba;
		return true;
	}
	if (name == "cTFBC6H") {
		*format = Ktx2Format::Bc6h;
		return true;
	}
	if (name == "cTFBC7_RGBA") {
		*format = Ktx2Format::Bc7Rgba;
		return true;
	}
	if (name == "cTFETC1_RGB") {
		*format = Ktx2Format::Etc1Rgb;
		return true;
	}
	if (name == "cTFETC2_RGBA") {
		*format = Ktx2Format::Etc2Rgba;
		return true;
	}
	if (name == "cTFRGBA32") {
		*format = Ktx2Format::Rgba32;
		return true;
	}
	if (name == "cTFRGB_9E5") {
		*format = Ktx2Format::Rgb9e5;
		return true;
	}
	return false;
}

bool TranscodeKtx2(
	const uint8_t* file, size_t file_length,
	Ktx2Format format, uint32_t levels, uint32_t layers,
	std::vector<uint8_t>* output, std::string* error, const Ktx2Limits* limits) {
	if (error != nullptr) error->clear();
	if (output != nullptr) output->clear();
	if (output == nullptr) {
		SetError(error, "the output buffer is missing");
		return false;
	}
	if (file == nullptr || file_length == 0) {
		SetError(error, "the KTX2 file is empty");
		return false;
	}
	if (file_length > std::numeric_limits<uint32_t>::max()) {
		SetError(error, "the KTX2 file is too large");
		return false;
	}
	basist::transcoder_texture_format target{};
	if (!FormatOf(format, &target)) {
		SetError(error, "the KTX2 format is not supported");
		return false;
	}
	const Ktx2Limits effective = limits != nullptr ? *limits : Ktx2Limits{};
	Ktx2Header header;
	if (!ReadKtx2Header(file, file_length, effective, &header, error)) return false;
	if (header.width > effective.maxSize || header.height > effective.maxSize) {
		SetError(
			error,
			"it is " + std::to_string(header.width) + " x " + std::to_string(header.height) +
				" texels, larger than the " + std::to_string(effective.maxSize) +
				" a side that this device holds for " + FormatName(format) + " textures");
		return false;
	}
	const uint32_t chain = FullChain(header.width, header.height);
	if (header.layers > effective.maxLayers) {
		SetError(
			error,
			"it holds " + std::to_string(header.layers) + " layers, more than the " +
				std::to_string(effective.maxLayers) + " that a texture may hold");
		return false;
	}
	if (header.levels > chain) {
		SetError(
			error,
			"it holds " + std::to_string(header.levels) +
				" mip levels, more than the " + std::to_string(chain) +
				" that a texture of its size has");
		return false;
	}
	const uint32_t requested_levels = levels == 0 ? header.levels : levels;
	const uint32_t requested_layers = layers == 0 ? header.layers : layers;
	if (requested_levels > header.levels) {
		SetError(error, "the file holds fewer mip levels than were asked for");
		return false;
	}
	if (requested_layers > header.layers) {
		SetError(error, "the file holds fewer layers than were asked for");
		return false;
	}
	uint64_t engine_bytes = 0;
	if (!TextureBytesWithin(
			format, header.width, header.height, requested_layers, requested_levels,
			effective.itemBytes, &engine_bytes) ||
		engine_bytes > effective.itemBytes) {
		SetError(
			error,
			"its texels take more than the " + std::to_string(effective.itemBytes) +
				" bytes that one " + FormatName(format) + " texture may hold");
		return false;
	}
	static std::once_flag initialized;
	std::call_once(initialized, [] { basist::basisu_transcoder_init(); });

	basist::ktx2_transcoder transcoder;
	if (!transcoder.init(file, static_cast<uint32_t>(file_length))) {
		SetError(error, "the transcoder could not read the file");
		return false;
	}
	if (transcoder.get_faces() != 1) {
		SetError(error, "cube maps are not supported");
		return false;
	}
	const uint32_t file_levels = transcoder.get_levels();
	const uint32_t file_layers = std::max<uint32_t>(1, transcoder.get_layers());
	levels = requested_levels;
	layers = requested_layers;
	if (levels > file_levels) {
		SetError(error, "the file holds fewer mip levels than were asked for");
		return false;
	}
	if (layers > file_layers) {
		SetError(error, "the file holds fewer layers than were asked for");
		return false;
	}
	if (!transcoder.start_transcoding()) {
		SetError(error, "the transcoder could not start on the file");
		return false;
	}

	struct Part {
		uint32_t level;
		uint32_t layer;
		uint32_t width;
		uint32_t height;
		uint32_t bytes;
	};
	std::vector<Part> parts;
	parts.reserve(static_cast<size_t>(levels) * layers);
	size_t total = 0;
	for (uint32_t level = 0; level < levels; level++) {
		for (uint32_t layer = 0; layer < layers; layer++) {
			basist::ktx2_image_level_info info{};
			if (!transcoder.get_image_level_info(info, level, layer, 0)) {
				SetError(error, "the transcoder could not read a mip level");
				return false;
			}
			const uint32_t bytes = basist::basis_compute_transcoded_image_size_in_bytes(
				target, info.m_orig_width, info.m_orig_height);
			if (bytes > std::numeric_limits<size_t>::max() - total) {
				SetError(error, "the transcoded output is too large");
				return false;
			}
			total += bytes;
			if (total > effective.itemBytes) {
				SetError(
					error,
					"its texels take more than the " + std::to_string(effective.itemBytes) +
						" bytes that one " + FormatName(format) + " texture may hold");
				return false;
			}
			parts.push_back({level, layer, info.m_orig_width, info.m_orig_height, bytes});
		}
	}
	output->resize(total);
	const bool uncompressed = basist::basis_transcoder_format_is_uncompressed(target);
	const uint32_t block_bytes = basist::basis_get_bytes_per_block_or_pixel(target);
	size_t offset = 0;
	for (const Part& part : parts) {
		bool ok = false;
		if (uncompressed) {
			ok = transcoder.transcode_image_level(
				part.level, part.layer, 0,
				output->data() + offset,
				part.width * part.height,
				target, 0, part.width, part.height,
				-1, -1, nullptr);
		} else {
			ok = transcoder.transcode_image_level(
				part.level, part.layer, 0,
				output->data() + offset,
				part.bytes / block_bytes,
				target, 0, 0, 0,
				-1, -1, nullptr);
		}
		if (!ok) {
			output->clear();
			SetError(
				error,
				"the transcoder failed on mip level " + std::to_string(part.level) +
					", layer " + std::to_string(part.layer));
			return false;
		}
		offset += part.bytes;
	}
	return true;
}

} // namespace null3d::host
