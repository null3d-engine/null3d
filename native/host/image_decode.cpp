#include "image_decode.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

bool Oriented(
	uint32_t width, uint32_t height, const std::vector<uint8_t>& pixels, uint32_t orientation,
	uint32_t* out_width, uint32_t* out_height, std::vector<uint8_t>* out) {
	const bool transpose = orientation >= 5 && orientation <= 8;
	const uint32_t target_width = transpose ? height : width;
	const uint32_t target_height = transpose ? width : height;
	out->resize(static_cast<size_t>(target_width) * target_height * 4);
	for (uint32_t y = 0; y < height; y++) {
		for (uint32_t x = 0; x < width; x++) {
			uint32_t tx = x;
			uint32_t ty = y;
			switch (orientation) {
				case 2: tx = width - 1 - x; break;
				case 3: tx = width - 1 - x; ty = height - 1 - y; break;
				case 4: ty = height - 1 - y; break;
				case 5: tx = y; ty = x; break;
				case 6: tx = height - 1 - y; ty = x; break;
				case 7: tx = height - 1 - y; ty = width - 1 - x; break;
				case 8: tx = y; ty = width - 1 - x; break;
				default: break;
			}
			const size_t source = (static_cast<size_t>(y) * width + x) * 4;
			const size_t target = (static_cast<size_t>(ty) * target_width + tx) * 4;
			out->at(target) = pixels[source];
			out->at(target + 1) = pixels[source + 1];
			out->at(target + 2) = pixels[source + 2];
			out->at(target + 3) = pixels[source + 3];
		}
	}
	*out_width = target_width;
	*out_height = target_height;
	return true;
}

void FlipVertically(
	uint32_t width, uint32_t height, std::vector<uint8_t>* pixels) {
	const size_t row = static_cast<size_t>(width) * 4;
	std::vector<uint8_t> copy(row);
	for (uint32_t y = 0; y < height / 2; y++) {
		uint8_t* top = pixels->data() + static_cast<size_t>(y) * row;
		uint8_t* bottom = pixels->data() + static_cast<size_t>(height - 1 - y) * row;
		std::copy(top, top + row, copy.begin());
		std::copy(bottom, bottom + row, top);
		std::copy(copy.begin(), copy.end(), bottom);
	}
}

void Premultiply(uint32_t width, uint32_t height, std::vector<uint8_t>* pixels) {
	const size_t count = static_cast<size_t>(width) * height;
	for (size_t i = 0; i < count; i++) {
		uint8_t* pixel = pixels->data() + i * 4;
		const uint32_t alpha = pixel[3];
		pixel[0] = static_cast<uint8_t>((pixel[0] * alpha + 127) / 255);
		pixel[1] = static_cast<uint8_t>((pixel[1] * alpha + 127) / 255);
		pixel[2] = static_cast<uint8_t>((pixel[2] * alpha + 127) / 255);
	}
}

uint32_t ScaledSide(uint64_t side, uint32_t asked, uint32_t original) {
	const uint64_t scaled = (side * asked * 2 + original) / (2ull * original);
	const uint64_t clamped = std::max<uint64_t>(1, scaled);
	if (clamped > std::numeric_limits<uint32_t>::max()) {
		return std::numeric_limits<uint32_t>::max();
	}
	return static_cast<uint32_t>(clamped);
}

bool Resized(
	uint32_t width, uint32_t height, const std::vector<uint8_t>& pixels,
	uint32_t target_width, uint32_t target_height, bool nearest,
	std::vector<uint8_t>* out) {
	out->resize(static_cast<size_t>(target_width) * target_height * 4);
	const auto sample = [&](uint32_t x, uint32_t y, int channel) -> double {
		const double sx = ((static_cast<double>(x) + 0.5) * width) / target_width - 0.5;
		const double sy = ((static_cast<double>(y) + 0.5) * height) / target_height - 0.5;
		const uint32_t x0 =
			static_cast<uint32_t>(std::clamp(std::floor(sx), 0.0, static_cast<double>(width - 1)));
		const uint32_t x1 =
			static_cast<uint32_t>(std::clamp(std::ceil(sx), 0.0, static_cast<double>(width - 1)));
		const uint32_t y0 =
			static_cast<uint32_t>(std::clamp(std::floor(sy), 0.0, static_cast<double>(height - 1)));
		const uint32_t y1 =
			static_cast<uint32_t>(std::clamp(std::ceil(sy), 0.0, static_cast<double>(height - 1)));
		const double fx = nearest ? 0.0 : std::clamp(sx - x0, 0.0, 1.0);
		const double fy = nearest ? 0.0 : std::clamp(sy - y0, 0.0, 1.0);
		const double top =
			pixels[(static_cast<size_t>(y0) * width + x0) * 4 + channel] * (1.0 - fx) +
			pixels[(static_cast<size_t>(y0) * width + x1) * 4 + channel] * fx;
		const double bottom =
			pixels[(static_cast<size_t>(y1) * width + x0) * 4 + channel] * (1.0 - fx) +
			pixels[(static_cast<size_t>(y1) * width + x1) * 4 + channel] * fx;
		return top * (1.0 - fy) + bottom * fy;
	};
	for (uint32_t y = 0; y < target_height; y++) {
		for (uint32_t x = 0; x < target_width; x++) {
			const size_t at = (static_cast<size_t>(y) * target_width + x) * 4;
			for (int channel = 0; channel < 4; channel++) {
				const double value = sample(x, y, channel);
				(*out)[at + channel] = static_cast<uint8_t>(
					std::clamp(std::floor(value + 0.5), 0.0, 255.0));
			}
		}
	}
	return true;
}

} // namespace

bool ValidateImageInputSize(uint64_t bytes, std::string* error) {
	if (bytes > kMaxImageInputBytes) {
		SetError(error, "the image data is too large");
		return false;
	}
	return true;
}

bool ValidateImageDimensions(uint32_t width, uint32_t height, std::string* error) {
	if (width == 0 || height == 0) {
		SetError(error, "the image has no pixels");
		return false;
	}
	if (width > kMaxImageSide || height > kMaxImageSide ||
		static_cast<uint64_t>(width) * height > kMaxImagePixels) {
		SetError(error, "the image is too large to decode");
		return false;
	}
	return true;
}

bool ValidateImagePreflightDimensions(uint32_t width, uint32_t height, std::string* error) {
	if (width == 0 || height == 0) {
		SetError(error, "the image has no pixels");
		return false;
	}
	if (width > kMaxImageSide || height > kMaxImageSide ||
		static_cast<uint64_t>(width) * height > kMaxImagePixels) {
		SetError(error, "the image header dimensions are too large to decode");
		return false;
	}
	return true;
}

ImageDecodePool::ImageDecodePool(size_t workers, uint64_t max_bytes)
	: max_bytes_(max_bytes) {
	for (size_t i = 0; i < workers; i++) {
		workers_.emplace_back([this] { Worker(); });
	}
}

ImageDecodePool::~ImageDecodePool() {
	Shutdown();
}

bool ImageDecodePool::Submit(uint64_t input_bytes, std::function<void()> task) {
	if (!task) return false;
	std::lock_guard<std::mutex> lock(mutex_);
	if (stopping_) return false;
	if (input_bytes > max_bytes_ || used_bytes_ > max_bytes_ - input_bytes) {
		return false;
	}
	used_bytes_ += input_bytes;
	queue_.push_back({input_bytes, std::move(task)});
	condition_.notify_one();
	return true;
}

bool ImageDecodePool::TryReserve(uint64_t bytes) {
	if (bytes == 0) return true;
	std::lock_guard<std::mutex> lock(mutex_);
	if (bytes > max_bytes_ || used_bytes_ > max_bytes_ - bytes) return false;
	used_bytes_ += bytes;
	return true;
}

void ImageDecodePool::Release(uint64_t bytes) {
	if (bytes == 0) return;
	std::lock_guard<std::mutex> lock(mutex_);
	used_bytes_ = bytes > used_bytes_ ? 0 : used_bytes_ - bytes;
}

void ImageDecodePool::Shutdown() {
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (stopping_) return;
		stopping_ = true;
	}
	condition_.notify_all();
	for (std::thread& worker : workers_) {
		if (worker.joinable()) worker.join();
	}
	workers_.clear();
}

void ImageDecodePool::Worker() {
	for (;;) {
		Work work;
		{
			std::unique_lock<std::mutex> lock(mutex_);
			condition_.wait(lock, [&] { return stopping_ || !queue_.empty(); });
			if (queue_.empty()) {
				if (stopping_) return;
				continue;
			}
			work = std::move(queue_.front());
			queue_.pop_front();
		}
		try {
			work.run();
		} catch (...) {
		}
		{
			std::lock_guard<std::mutex> lock(mutex_);
			used_bytes_ = work.input_bytes > used_bytes_ ? 0 : used_bytes_ - work.input_bytes;
		}
	}
}

ImageDecodeReservation::~ImageDecodeReservation() {
	Release();
}

bool ImageDecodeReservation::Reserve(ImageDecodePool* pool, uint64_t pixels) {
	Release();
	if (pool == nullptr) return false;
	constexpr uint64_t kBytesPerPixel = 8;
	if (pixels > std::numeric_limits<uint64_t>::max() / kBytesPerPixel) return false;
	const uint64_t bytes = pixels * kBytesPerPixel;
	if (!pool->TryReserve(bytes)) return false;
	pool_ = pool;
	bytes_ = bytes;
	return true;
}

void ImageDecodeReservation::Release() {
	if (pool_ != nullptr && bytes_ != 0) pool_->Release(bytes_);
	pool_ = nullptr;
	bytes_ = 0;
}

bool ImageDecodeOutputDimensions(
	uint32_t width, uint32_t height, uint32_t exif_orientation,
	const ImageDecodeOptions& options, uint32_t* out_width, uint32_t* out_height,
	std::string* error) {
	uint32_t oriented_width = width;
	uint32_t oriented_height = height;
	if (options.image_orientation == ImageOrientation::FromImage &&
		exif_orientation >= 5 && exif_orientation <= 8) {
		std::swap(oriented_width, oriented_height);
	}
	uint32_t target_width = oriented_width;
	uint32_t target_height = oriented_height;
	const uint32_t asked_width = options.resize_width;
	const uint32_t asked_height = options.resize_height;
	if (asked_width != 0 && asked_height != 0) {
		target_width = std::max<uint32_t>(1, asked_width);
		target_height = std::max<uint32_t>(1, asked_height);
	} else if (asked_width != 0) {
		target_width = std::max<uint32_t>(1, asked_width);
		target_height = ScaledSide(oriented_height, target_width, oriented_width);
	} else if (asked_height != 0) {
		target_height = std::max<uint32_t>(1, asked_height);
		target_width = ScaledSide(oriented_width, target_height, oriented_height);
	}
	if (target_width > kMaxImageSide || target_height > kMaxImageSide ||
		static_cast<uint64_t>(target_width) * target_height > kMaxImagePixels) {
		SetError(error, "the resized image is too large");
		return false;
	}
	if (out_width != nullptr) *out_width = target_width;
	if (out_height != nullptr) *out_height = target_height;
	return true;
}

bool ApplyImageDecodeOptions(
	uint32_t width, uint32_t height, std::vector<uint8_t> rgba,
	uint32_t exif_orientation, const ImageDecodeOptions& options,
	DecodedImage* out, std::string* error) {
	if (error != nullptr) error->clear();
	if (!ValidateImageDimensions(width, height, error)) return false;
	if (rgba.size() != static_cast<size_t>(width) * height * 4) {
		SetError(error, "the decoder returned the wrong number of bytes");
		return false;
	}
	uint32_t target_width = 0;
	uint32_t target_height = 0;
	if (!ImageDecodeOutputDimensions(
			width, height, exif_orientation, options, &target_width, &target_height, error)) {
		return false;
	}
	uint32_t current_width = width;
	uint32_t current_height = height;
	if (options.image_orientation == ImageOrientation::FromImage) {
		if (exif_orientation >= 2 && exif_orientation <= 8) {
			std::vector<uint8_t> rotated;
			Oriented(width, height, rgba, exif_orientation, &current_width, &current_height, &rotated);
			rgba = std::move(rotated);
		}
	} else {
		FlipVertically(current_width, current_height, &rgba);
	}
	if (options.premultiply_alpha == PremultiplyAlpha::Premultiply) {
		Premultiply(current_width, current_height, &rgba);
	}
	if (target_width != current_width || target_height != current_height) {
		std::vector<uint8_t> resized;
		Resized(
			current_width, current_height, rgba, target_width, target_height,
			options.resize_quality == ResizeQuality::Low, &resized);
		rgba = std::move(resized);
		current_width = target_width;
		current_height = target_height;
	}
	if (out == nullptr) {
		SetError(error, "the image output is missing");
		return false;
	}
	out->width = current_width;
	out->height = current_height;
	out->format = options.color_space_conversion == ColorSpaceConversion::Default
		? DecodedImage::Format::Rgba8UnormSrgb
		: DecodedImage::Format::Rgba8Unorm;
	out->pixels = std::move(rgba);
	return true;
}

} // namespace null3d::host
