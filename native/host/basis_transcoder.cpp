#include "decoders.h"

#include "basisu_transcoder.h"

#include <algorithm>
#include <limits>
#include <mutex>
#include <string>

namespace null3d::host {

namespace {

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
	std::vector<uint8_t>* output, std::string* error) {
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
	if (levels == 0) levels = file_levels;
	if (layers == 0) layers = file_layers;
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
