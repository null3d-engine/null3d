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
/**
 * The total bytes that queued inputs and active decodes may hold together. One maximum image
 * reserves eight bytes per pixel for its platform bitmap and native RGBA buffers.
 */
constexpr uint64_t kMaxImageDecodeBytes = 384ull * 1024 * 1024;
/** The error that callers receive when the decode pool is full or busy. */
constexpr const char* kImageDecodeBusyError = "the image decoder is busy";

/** Checks input bytes against the image decode limit. */
bool ValidateImageInputSize(uint64_t bytes, std::string* error);

/** Checks decoded dimensions against the image pixel and side limits. */
bool ValidateImageDimensions(uint32_t width, uint32_t height, std::string* error);

/** Checks preflight dimensions before decoding pixels, with a distinct error from the post check. */
bool ValidateImagePreflightDimensions(uint32_t width, uint32_t height, std::string* error);

/**
 * Runs image decodes on a bounded set of worker threads. The pool holds a bounded total of queued
 * input bytes and active decode buffers. A task may reserve more bytes once it reads the image
 * dimensions, so callers reject work when the decoder is busy instead of exceeding the budget.
 */
class ImageDecodePool {
public:
	explicit ImageDecodePool(
		size_t workers = 2, uint64_t max_bytes = kMaxImageDecodeBytes);
	~ImageDecodePool();

	ImageDecodePool(const ImageDecodePool&) = delete;
	ImageDecodePool& operator=(const ImageDecodePool&) = delete;

	/** Queues a task that owns input_bytes bytes, or returns false when the pool is full. */
	bool Submit(uint64_t input_bytes, std::function<void()> task);
	/** Reserves extra bytes for a running task, or returns false when the budget is full. */
	bool TryReserve(uint64_t bytes);
	/** Releases bytes reserved by TryReserve. */
	void Release(uint64_t bytes);
	/** Waits for every queued task to finish and stops the workers. */
	void Shutdown();

private:
	struct Work {
		uint64_t input_bytes = 0;
		std::function<void()> run;
	};
	void Worker();

	const uint64_t max_bytes_;
	std::mutex mutex_;
	std::condition_variable condition_;
	std::deque<Work> queue_;
	uint64_t used_bytes_ = 0;
	bool stopping_ = false;
	std::vector<std::thread> workers_;
};

/** Reserves a decode buffer budget for the lifetime of a running task. */
class ImageDecodeReservation {
public:
	ImageDecodeReservation() = default;
	~ImageDecodeReservation();
	ImageDecodeReservation(const ImageDecodeReservation&) = delete;
	ImageDecodeReservation& operator=(const ImageDecodeReservation&) = delete;

	/** Reserves eight bytes per pixel for the platform bitmap and native pixel buffers. */
	bool Reserve(ImageDecodePool* pool, uint64_t pixels);
	void Release();

private:
	ImageDecodePool* pool_ = nullptr;
	uint64_t bytes_ = 0;
};

/**
 * Gives the output size after orientation and resize options, or rejects an oversized target.
 * `exif_orientation` is the image's EXIF orientation tag (1 to 8).
 */
bool ImageDecodeOutputDimensions(
	uint32_t width, uint32_t height, uint32_t exif_orientation,
	const ImageDecodeOptions& options, uint32_t* out_width, uint32_t* out_height,
	std::string* error);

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
