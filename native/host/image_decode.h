#pragma once

#include "platform.h"

#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

/**
 * Applies the image decode options to straight RGBA8 pixels from a platform decoder. The pixels
 * cover the unrotated image; exif_orientation is its EXIF orientation tag (1 to 8). Orientation is
 * applied for FromImage, vertical flip for FlipY, then premultiplied alpha and resizing. The output
 * format is sRGB for color space conversion Default and linear for None.
 */
bool ApplyImageDecodeOptions(
	uint32_t width, uint32_t height, std::vector<uint8_t> rgba,
	uint32_t exif_orientation, const ImageDecodeOptions& options,
	DecodedImage* out, std::string* error);

} // namespace null3d::host
