#pragma once

#include "platform.h"

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace null3d::host {

/** The most compressed image bytes that one decode accepts. */
constexpr uint64_t kMaxImageInputBytes = 64ull * 1024 * 1024;
/** The most pixels that one decoded or resized image may hold. */
constexpr uint64_t kMaxImagePixels = 32ull * 1024 * 1024;
/** The longest side that one decoded or resized image may have. */
constexpr uint32_t kMaxImageSide = 65535;

/** Checks input bytes against the image decode limit. */
bool ValidateImageInputSize(uint64_t bytes, std::string* error);

/** Checks dimensions against the image pixel and side limits. */
bool ValidateImageDimensions(uint32_t width, uint32_t height, std::string* error);

/**
 * Runs image decodes on a bounded set of worker threads. The queue holds a bounded number of
 * input bytes, so callers reject work when the decoder is busy instead of queuing without limit.
 */
class ImageDecodePool {
public:
	explicit ImageDecodePool(
		size_t workers = 2, uint64_t max_pending_bytes = kMaxImageInputBytes);
	~ImageDecodePool();

	ImageDecodePool(const ImageDecodePool&) = delete;
	ImageDecodePool& operator=(const ImageDecodePool&) = delete;

	/** Queues a task that owns input_bytes bytes, or returns false when the queue is full. */
	bool Submit(uint64_t input_bytes, std::function<void()> task);
	/** Waits for every queued task to finish and stops the workers. */
	void Shutdown();

private:
	struct Work {
		uint64_t input_bytes = 0;
		std::function<void()> run;
	};
	void Worker();

	const uint64_t max_pending_bytes_;
	std::mutex mutex_;
	std::condition_variable condition_;
	std::deque<Work> queue_;
	uint64_t pending_bytes_ = 0;
	bool stopping_ = false;
	std::vector<std::thread> workers_;
};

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
