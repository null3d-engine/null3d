#include "headless_platform.h"

#include "image_decode.h"

#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>

#include <algorithm>
#include <array>
#include <fstream>
#include <iostream>
#include <limits>
#include <system_error>
#include <utility>

namespace null3d::host {

namespace {

constexpr size_t READ_CHUNK = 64 * 1024;

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

bool ResolveAssetPath(
	const std::string& root, const std::string& path, std::string* resolved,
	std::string* error) {
	if (path.empty()) {
		SetError(error, "asset path is empty");
		return false;
	}
	std::string out = root;
	if (!out.empty() && out.back() != '/') out.push_back('/');
	bool any = false;
	size_t at = 0;
	while (at <= path.size()) {
		const size_t slash = path.find('/', at);
		const std::string part = path.substr(at, slash == std::string::npos ? std::string::npos : slash - at);
		if (part == "..") {
			SetError(error, "asset path cannot leave the asset root");
			return false;
		}
		if (!part.empty() && part != ".") {
			out += part;
			any = true;
		}
		if (slash == std::string::npos) break;
		out.push_back('/');
		at = slash + 1;
	}
	if (!any) {
		SetError(error, "asset path names no file");
		return false;
	}
	*resolved = std::move(out);
	return true;
}

} // namespace

HeadlessPlatform::HeadlessPlatform(HeadlessPlatformOptions options)
	: options_(std::move(options)), decode_pool_(2, options_.image_decode_bytes),
	  start_(std::chrono::steady_clock::now()), next_tick_(start_) {
	if (options_.display_interval_ms <= 0) options_.display_interval_ms = 1000.0 / 60.0;
	if (options_.device_info.hardware_concurrency == 0) {
		const unsigned count = std::thread::hardware_concurrency();
		options_.device_info.hardware_concurrency = count > 0 ? count : 1;
	}
	clock_thread_ = std::thread([this] { FrameLoop(); });
}

HeadlessPlatform::~HeadlessPlatform() {
	StopAudio();
	decode_pool_.Shutdown();
	StopFrameLoop();
}

void HeadlessPlatform::StopFrameLoop() {
	{
		std::lock_guard<std::mutex> lock(clock_mutex_);
		if (stopping_) return;
		stopping_ = true;
		frame_requested_ = false;
		frame_callback_ = nullptr;
	}
	clock_cv_.notify_all();
	if (clock_thread_.joinable()) clock_thread_.join();
}

double HeadlessPlatform::NowMs() const {
	return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start_)
		.count();
}

void HeadlessPlatform::SetLogLineHandler(std::function<void(const std::string&)> handler) {
	std::lock_guard<std::mutex> lock(log_mutex_);
	log_line_handler_ = std::move(handler);
}

void HeadlessPlatform::Log(const char* bytes, size_t length) {
	std::function<void(const std::string&)> handler;
	std::string line;
	{
		std::lock_guard<std::mutex> lock(log_mutex_);
		std::ostream& stream = options_.log_stream != nullptr ? *options_.log_stream : std::cerr;
		if (bytes != nullptr && length > 0) {
			stream.write(bytes, static_cast<std::streamsize>(length));
			if (log_line_handler_) line.assign(bytes, length);
		}
		stream.put('\n');
		stream.flush();
		handler = log_line_handler_;
	}
	if (handler) handler(line);
}

SurfaceCapabilities HeadlessPlatform::SurfaceOffers() const {
	return SurfaceCapabilities{options_.surface_formats, options_.surface_transparent};
}

bool HeadlessPlatform::ConfigureSurface(
	const SurfaceConfiguration& config, std::string* error) {
	if (error != nullptr) error->clear();
	if (paused_.load(std::memory_order_acquire)) {
		SetError(error, "surface cannot be configured while paused");
		return false;
	}
	if (config.width == 0 || config.height == 0) {
		SetError(error, "surface width and height must be positive");
		return false;
	}
	if (std::find(
			options_.surface_formats.begin(), options_.surface_formats.end(), config.format) ==
		options_.surface_formats.end()) {
		SetError(error, "surface does not offer the requested format");
		return false;
	}
	if (config.alpha_mode != AlphaMode::Opaque && !options_.surface_transparent) {
		SetError(error, "surface does not support transparency");
		return false;
	}
	std::lock_guard<std::mutex> lock(surface_mutex_);
	surface_ = config;
	surface_configured_ = true;
	surface_configure_count_.fetch_add(1, std::memory_order_relaxed);
	return true;
}

void HeadlessPlatform::ReleaseSurface() {
	std::lock_guard<std::mutex> lock(surface_mutex_);
	surface_configured_ = false;
	surface_generation_.fetch_add(1, std::memory_order_release);
}

bool HeadlessPlatform::CurrentSurface(SurfaceConfiguration* config) const {
	std::lock_guard<std::mutex> lock(surface_mutex_);
	if (!surface_configured_) return false;
	if (config != nullptr) *config = surface_;
	return true;
}

double HeadlessPlatform::DisplayIntervalMs() const {
	return options_.display_interval_ms;
}

ThermalState HeadlessPlatform::Thermal() const {
	return ThermalState::Nominal;
}

void HeadlessPlatform::SetFrameCallback(std::function<void(double time_ms)> callback) {
	std::lock_guard<std::mutex> lock(clock_mutex_);
	frame_callback_ = std::move(callback);
	if (!frame_callback_) frame_requested_ = false;
}

void HeadlessPlatform::RequestFrame() {
	std::lock_guard<std::mutex> lock(clock_mutex_);
	if (paused_.load(std::memory_order_acquire) || !frame_callback_) return;
	frame_requested_ = true;
	clock_cv_.notify_all();
}

bool HeadlessPlatform::frame_clock_paused() const {
	return paused_.load(std::memory_order_acquire);
}

void HeadlessPlatform::FrameLoop() {
	std::unique_lock<std::mutex> lock(clock_mutex_);
	for (;;) {
		if (stopping_) return;
		if (paused_.load(std::memory_order_acquire)) {
			clock_cv_.wait(lock, [this] {
				return stopping_ || !paused_.load(std::memory_order_acquire);
			});
			continue;
		}
		if (!frame_requested_) {
			clock_cv_.wait(lock, [this] {
				return stopping_ || paused_.load(std::memory_order_acquire) || frame_requested_;
			});
			continue;
		}
		const auto now = std::chrono::steady_clock::now();
		if (now < next_tick_) {
			clock_cv_.wait_until(lock, next_tick_, [this] {
				return stopping_ || paused_.load(std::memory_order_acquire) || !frame_requested_;
			});
			continue;
		}
		std::function<void(double time_ms)> callback = frame_callback_;
		frame_requested_ = false;
		const auto interval = std::chrono::duration_cast<std::chrono::steady_clock::duration>(
			std::chrono::duration<double, std::milli>(options_.display_interval_ms));
		next_tick_ = now + (interval > std::chrono::steady_clock::duration::zero()
							   ? interval
							   : std::chrono::milliseconds(1));
		lock.unlock();
		if (callback) callback(NowMs());
		lock.lock();
	}
}

bool HeadlessPlatform::PollInput(InputEvent* event) {
	return input_queue_.Poll(event);
}

void HeadlessPlatform::SetInputNotify(std::function<void()> notify) {
	input_queue_.SetNotify(std::move(notify));
}

void HeadlessPlatform::SetPointerLockAllowed(bool allowed) {
	std::lock_guard<std::mutex> lock(input_control_mutex_);
	pointer_lock_allowed_ = allowed;
}

void HeadlessPlatform::RequestPointerLock(
	bool locked, bool unadjusted_movement, PointerLockCallback done) {
	(void)locked;
	(void)unadjusted_movement;
	bool allowed = false;
	{
		std::lock_guard<std::mutex> lock(input_control_mutex_);
		allowed = pointer_lock_allowed_;
	}
	if (!done) return;
	if (!allowed) {
		done(false, "pointer lock is not supported");
		return;
	}
	done(true, "");
}

void HeadlessPlatform::ReadGamepads(std::vector<GamepadReading>* out) {
	if (out == nullptr) return;
	std::lock_guard<std::mutex> lock(input_control_mutex_);
	*out = gamepads_;
}

void HeadlessPlatform::SetGamepadChangeListener(std::function<void()> listener) {
	std::lock_guard<std::mutex> lock(input_control_mutex_);
	gamepad_listener_ = std::move(listener);
}

void HeadlessPlatform::SetGamepads(std::vector<GamepadReading> pads) {
	std::lock_guard<std::mutex> lock(input_control_mutex_);
	gamepads_ = std::move(pads);
}

void HeadlessPlatform::EmitGamepadsChanged() {
	std::function<void()> listener;
	{
		std::lock_guard<std::mutex> lock(input_control_mutex_);
		listener = gamepad_listener_;
	}
	if (listener) listener();
}

bool HeadlessPlatform::ReadAsset(
	const std::string& path, std::vector<uint8_t>* bytes, std::string* error) {
	if (error != nullptr) error->clear();
	if (bytes == nullptr) {
		SetError(error, "asset output is null");
		return false;
	}
	std::string resolved;
	if (!ResolveAssetPath(options_.asset_root, path, &resolved, error)) return false;
	std::ifstream file(resolved, std::ios::binary | std::ios::ate);
	if (!file) {
		SetError(error, "cannot open asset " + path);
		return false;
	}
	const std::streampos end = file.tellg();
	if (end < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	const auto length = static_cast<uint64_t>(end);
	if (length > std::numeric_limits<size_t>::max()) {
		SetError(error, "asset is too large: " + path);
		return false;
	}
	bytes->resize(static_cast<size_t>(length));
	file.seekg(0, std::ios::beg);
	if (length > 0) {
		file.read(
			reinterpret_cast<char*>(bytes->data()), static_cast<std::streamsize>(length));
		if (!file) {
			SetError(error, "cannot read asset " + path);
			return false;
		}
	}
	return true;
}

bool HeadlessPlatform::ReadAssetRange(
	const std::string& path, uint64_t offset, uint64_t length, std::vector<uint8_t>* bytes,
	std::string* error) {
	if (error != nullptr) error->clear();
	if (bytes == nullptr) {
		SetError(error, "asset output is null");
		return false;
	}
	std::string resolved;
	if (!ResolveAssetPath(options_.asset_root, path, &resolved, error)) return false;
	if (offset > static_cast<uint64_t>(std::numeric_limits<std::streamoff>::max())) {
		SetError(error, "asset range offset is out of range");
		return false;
	}
	std::ifstream file(resolved, std::ios::binary | std::ios::ate);
	if (!file) {
		SetError(error, "cannot open asset " + path);
		return false;
	}
	const std::streampos end = file.tellg();
	if (end < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	const uint64_t file_size = static_cast<uint64_t>(end);
	if (offset > file_size) {
		SetError(error, "asset range starts past the end of " + path);
		return false;
	}
	bytes->clear();
	if (offset == file_size || length == 0) return true;
	file.seekg(static_cast<std::streamoff>(offset), std::ios::beg);
	if (!file) {
		SetError(error, "cannot seek in asset " + path);
		return false;
	}
	std::array<char, READ_CHUNK> buffer{};
	uint64_t remaining = length;
	while (remaining > 0 && file) {
		const size_t wanted = static_cast<size_t>(std::min<uint64_t>(remaining, READ_CHUNK));
		file.read(buffer.data(), static_cast<std::streamsize>(wanted));
		const size_t got = static_cast<size_t>(file.gcount());
		if (got > 0) bytes->insert(bytes->end(), buffer.begin(), buffer.begin() + got);
		if (got < wanted) break;
		remaining -= got;
	}
	if (file.bad()) {
		SetError(error, "cannot read asset range of " + path);
		return false;
	}
	return true;
}


namespace {

void Unpremultiply(uint8_t* r, uint8_t* g, uint8_t* b, uint8_t a) {
	if (a == 0) {
		*r = *g = *b = 0;
		return;
	}
	if (a == 255) return;
	*r = static_cast<uint8_t>(std::min(255u, (static_cast<unsigned>(*r) * 255u + a / 2u) / a));
	*g = static_cast<uint8_t>(std::min(255u, (static_cast<unsigned>(*g) * 255u + a / 2u) / a));
	*b = static_cast<uint8_t>(std::min(255u, (static_cast<unsigned>(*b) * 255u + a / 2u) / a));
}

bool ExtractRawPixels(
	CGImageRef image, uint32_t width, uint32_t height, std::vector<uint8_t>* pixels) {
	if (CGImageGetBitsPerComponent(image) != 8) return false;
	const size_t bpp = CGImageGetBitsPerPixel(image);
	if (bpp != 24 && bpp != 32) return false;
	const size_t bytes_per_pixel = bpp / 8;
	const size_t row_bytes = CGImageGetBytesPerRow(image);
	if (row_bytes < static_cast<size_t>(width) * bytes_per_pixel) return false;
	if ((CGImageGetBitmapInfo(image) & kCGBitmapByteOrderMask) != kCGBitmapByteOrderDefault) {
		return false;
	}
	const CGImageAlphaInfo alpha = CGImageGetAlphaInfo(image);
	if (bpp == 24) {
		if (alpha != kCGImageAlphaNone && alpha != kCGImageAlphaNoneSkipLast &&
			alpha != kCGImageAlphaNoneSkipFirst) {
			return false;
		}
	} else {
		switch (alpha) {
			case kCGImageAlphaLast:
			case kCGImageAlphaPremultipliedLast:
			case kCGImageAlphaNoneSkipLast:
			case kCGImageAlphaFirst:
			case kCGImageAlphaPremultipliedFirst:
			case kCGImageAlphaNoneSkipFirst:
				break;
			default:
				return false;
		}
	}
	CGDataProviderRef provider = CGImageGetDataProvider(image);
	if (provider == nullptr) return false;
	CFDataRef raw = CGDataProviderCopyData(provider);
	if (raw == nullptr) return false;
	const uint8_t* base = CFDataGetBytePtr(raw);
	const CFIndex length = CFDataGetLength(raw);
	const int64_t needed = static_cast<int64_t>(height - 1) * static_cast<int64_t>(row_bytes) +
		static_cast<int64_t>(width) * static_cast<int64_t>(bytes_per_pixel);
	if (base == nullptr || needed < 0 || length < needed) {
		CFRelease(raw);
		return false;
	}
	pixels->resize(static_cast<size_t>(width) * height * 4);
	for (uint32_t y = 0; y < height; y++) {
		const uint8_t* row = base + static_cast<size_t>(y) * row_bytes;
		uint8_t* out = pixels->data() + static_cast<size_t>(y) * width * 4;
		for (uint32_t x = 0; x < width; x++) {
			const uint8_t* source = row + static_cast<size_t>(x) * bytes_per_pixel;
			uint8_t r = 0;
			uint8_t g = 0;
			uint8_t b = 0;
			uint8_t a = 255;
			if (bpp == 24) {
				r = source[0];
				g = source[1];
				b = source[2];
			} else {
				switch (alpha) {
					case kCGImageAlphaLast:
						r = source[0]; g = source[1]; b = source[2]; a = source[3];
						break;
					case kCGImageAlphaPremultipliedLast:
						r = source[0]; g = source[1]; b = source[2]; a = source[3];
						Unpremultiply(&r, &g, &b, a);
						break;
					case kCGImageAlphaNoneSkipLast:
						r = source[0]; g = source[1]; b = source[2];
						break;
					case kCGImageAlphaFirst:
						a = source[0]; r = source[1]; g = source[2]; b = source[3];
						break;
					case kCGImageAlphaPremultipliedFirst:
						a = source[0]; r = source[1]; g = source[2]; b = source[3];
						Unpremultiply(&r, &g, &b, a);
						break;
					case kCGImageAlphaNoneSkipFirst:
						r = source[1]; g = source[2]; b = source[3];
						break;
					default:
						break;
				}
			}
			out[x * 4] = r;
			out[x * 4 + 1] = g;
			out[x * 4 + 2] = b;
			out[x * 4 + 3] = a;
		}
	}
	CFRelease(raw);
	return true;
}

bool DrawImage(
	CGImageRef image, uint32_t width, uint32_t height, CGColorSpaceRef space,
	std::vector<uint8_t>* pixels, std::string* error) {
	if (space == nullptr) {
		if (error != nullptr) *error = "the image has no color space";
		return false;
	}
	pixels->assign(static_cast<size_t>(width) * height * 4, 0);
	CGContextRef context = CGBitmapContextCreate(
		pixels->data(), width, height, 8, static_cast<size_t>(width) * 4, space,
		static_cast<CGBitmapInfo>(kCGImageAlphaPremultipliedLast) | kCGBitmapByteOrder32Big);
	if (context == nullptr) {
		if (error != nullptr) *error = "cannot make a bitmap context for the image";
		return false;
	}
	CGContextClearRect(context, CGRectMake(0, 0, width, height));
	CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
	CGContextRelease(context);
	for (size_t i = 0; i < pixels->size(); i += 4) {
		Unpremultiply(&(*pixels)[i], &(*pixels)[i + 1], &(*pixels)[i + 2], (*pixels)[i + 3]);
	}
	return true;
}

bool DecodeWithImageIO(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodePool* pool,
	DecodedImage* image, std::string* error) {
	if (bytes.empty()) {
		if (error != nullptr) *error = "the image data is empty";
		return false;
	}
	if (!ValidateImageInputSize(bytes.size(), error)) return false;
	if (bytes.size() > static_cast<size_t>(std::numeric_limits<CFIndex>::max())) {
		if (error != nullptr) *error = "the image data is too large";
		return false;
	}
	CFDataRef data = CFDataCreate(
		kCFAllocatorDefault, bytes.data(), static_cast<CFIndex>(bytes.size()));
	if (data == nullptr) {
		if (error != nullptr) *error = "cannot copy the image data";
		return false;
	}
	std::vector<uint8_t>().swap(bytes);
	CGImageSourceRef source = CGImageSourceCreateWithData(data, nullptr);
	CFRelease(data);
	if (source == nullptr) {
		if (error != nullptr) *error = "the image could not be decoded";
		return false;
	}
	uint32_t orientation = 1;
	uint32_t source_width = 0;
	uint32_t source_height = 0;
	CFDictionaryRef properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nullptr);
	if (properties != nullptr) {
		CFNumberRef orientation_value = static_cast<CFNumberRef>(
			CFDictionaryGetValue(properties, kCGImagePropertyOrientation));
		int tag = 1;
		if (orientation_value != nullptr &&
			CFGetTypeID(orientation_value) == CFNumberGetTypeID() &&
			CFNumberGetValue(orientation_value, kCFNumberIntType, &tag) && tag >= 1 && tag <= 8) {
			orientation = static_cast<uint32_t>(tag);
		}
		int width = 0;
		int height = 0;
		CFNumberRef width_value = static_cast<CFNumberRef>(
			CFDictionaryGetValue(properties, kCGImagePropertyPixelWidth));
		CFNumberRef height_value = static_cast<CFNumberRef>(
			CFDictionaryGetValue(properties, kCGImagePropertyPixelHeight));
		if (width_value != nullptr && CFGetTypeID(width_value) == CFNumberGetTypeID() &&
			height_value != nullptr && CFGetTypeID(height_value) == CFNumberGetTypeID() &&
			CFNumberGetValue(width_value, kCFNumberIntType, &width) &&
			CFNumberGetValue(height_value, kCFNumberIntType, &height) && width > 0 &&
			height > 0) {
			source_width = static_cast<uint32_t>(width);
			source_height = static_cast<uint32_t>(height);
		}
		CFRelease(properties);
	}
	if (!ValidateImagePreflightDimensions(source_width, source_height, error)) {
		CFRelease(source);
		return false;
	}
	uint32_t target_width = 0;
	uint32_t target_height = 0;
	if (!ImageDecodeOutputDimensions(
			source_width, source_height, orientation, options, &target_width, &target_height,
			error)) {
		CFRelease(source);
		return false;
	}
	const uint64_t source_pixels =
		static_cast<uint64_t>(source_width) * static_cast<uint64_t>(source_height);
	const uint64_t target_pixels =
		static_cast<uint64_t>(target_width) * static_cast<uint64_t>(target_height);
	ImageDecodeReservation reservation;
	if (!reservation.Reserve(pool, std::max(source_pixels, target_pixels))) {
		CFRelease(source);
		if (error != nullptr) *error = kImageDecodeBusyError;
		return false;
	}
	CGImageRef decoded = CGImageSourceCreateImageAtIndex(source, 0, nullptr);
	CFRelease(source);
	if (decoded == nullptr) {
		if (error != nullptr) *error = "the image could not be decoded";
		return false;
	}
	const size_t width = CGImageGetWidth(decoded);
	const size_t height = CGImageGetHeight(decoded);
	if (width > kMaxImageSide || height > kMaxImageSide ||
		!ValidateImageDimensions(static_cast<uint32_t>(width), static_cast<uint32_t>(height), error)) {
		CGImageRelease(decoded);
		return false;
	}
	CGColorSpaceRef source_space = CGImageGetColorSpace(decoded);
	bool convert = false;
	if (options.color_space_conversion == ColorSpaceConversion::Default &&
		source_space != nullptr) {
		CFStringRef name = CGColorSpaceCopyName(source_space);
		convert = name == nullptr || CFStringCompare(name, kCGColorSpaceSRGB, 0) != kCFCompareEqualTo;
		if (name != nullptr) CFRelease(name);
	}
	std::vector<uint8_t> pixels;
	bool extracted = false;
	if (!convert) extracted = ExtractRawPixels(decoded, static_cast<uint32_t>(width),
		static_cast<uint32_t>(height), &pixels);
	if (!extracted) {
		CGColorSpaceRef target = nullptr;
		bool release_target = false;
		if (convert || source_space == nullptr ||
			CGColorSpaceGetModel(source_space) != kCGColorSpaceModelRGB) {
			target = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
			release_target = true;
		} else {
			target = source_space;
		}
		extracted = DrawImage(decoded, static_cast<uint32_t>(width),
			static_cast<uint32_t>(height), target, &pixels, error);
		if (release_target && target != nullptr) CFRelease(target);
	}
	CGImageRelease(decoded);
	if (!extracted) {
		if (error != nullptr && error->empty()) *error = "the image could not be decoded";
		return false;
	}
	return ApplyImageDecodeOptions(
		static_cast<uint32_t>(width), static_cast<uint32_t>(height), std::move(pixels),
		orientation, options, image, error);
}

} // namespace

void HeadlessPlatform::DecodeImageWithImageIO(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) {
	if (!done) return;
	std::string size_error;
	if (!ValidateImageInputSize(bytes.size(), &size_error)) {
		done(false, DecodedImage{}, size_error);
		return;
	}
	const uint64_t input_bytes = bytes.size();
	ImageDecodeCallback busy_done = done;
	if (!decode_pool_.Submit(
			input_bytes,
			[this, bytes = std::move(bytes), options, done = std::move(done)]() mutable {
				DecodedImage image;
				std::string error;
				bool ok = false;
				try {
					ok = DecodeWithImageIO(
						std::move(bytes), options, &decode_pool_, &image, &error);
				} catch (const std::exception& failure) {
					error = std::string("image decoding failed: ") + failure.what();
				} catch (...) {
					error = "image decoding failed";
				}
				done(ok, std::move(image), std::move(error));
			})) {
		busy_done(false, DecodedImage{}, kImageDecodeBusyError);
	}
}

void HeadlessPlatform::DecodeImage(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) {
	if (options_.decode_image) {
		options_.decode_image(std::move(bytes), options, std::move(done));
		return;
	}
	DecodeImageWithImageIO(std::move(bytes), options, std::move(done));
}

std::thread HeadlessPlatform::StartHelperThread(std::function<void()> entry, std::string* error) {
	if (error != nullptr) error->clear();
	if (options_.refuse_helper_threads) {
		SetError(error, "cannot start helper thread: refused for the test");
		return std::thread();
	}
	if (!entry) {
		SetError(error, "helper thread entry is empty");
		return std::thread();
	}
	try {
		return std::thread([entry = std::move(entry)]() mutable { entry(); });
	} catch (const std::system_error& failure) {
		SetError(error, std::string("cannot start helper thread: ") + failure.what());
		return std::thread();
	}
}

bool HeadlessPlatform::StartAudio(
	const AudioSpec& spec, AudioCallback callback, std::string* error) {
	if (!options_.silent_audio) {
		SetError(error, "audio output is not available on the headless host");
		return false;
	}
	StopAudio();
	audio_stops_.store(false, std::memory_order_release);
	audio_lost_.store(false, std::memory_order_release);
	audio_starts_.fetch_add(1, std::memory_order_acq_rel);
	audio_thread_ = std::thread([this, spec, callback = std::move(callback)] {
		constexpr auto kPeriod = std::chrono::milliseconds(10);
		const size_t frames = spec.sample_rate / 100;
		std::vector<float> samples(frames * spec.channels);
		auto next = std::chrono::steady_clock::now();
		while (!audio_stops_.load(std::memory_order_acquire) &&
			   !audio_lost_.load(std::memory_order_acquire) && callback(samples.data(), frames)) {
			float peak = audio_peak_.load(std::memory_order_relaxed);
			for (const float sample : samples) peak = std::max(peak, std::abs(sample));
			audio_peak_.store(peak, std::memory_order_release);
			next += kPeriod;
			std::this_thread::sleep_until(next);
		}
	});
	return true;
}

void HeadlessPlatform::StopAudio() {
	audio_stops_.store(true, std::memory_order_release);
	if (audio_thread_.joinable()) audio_thread_.join();
}

AudioOutputState HeadlessPlatform::AudioState() {
	return {audio_lost_.load(std::memory_order_acquire), 0};
}

void HeadlessPlatform::Pause() {
	if (paused_.exchange(true, std::memory_order_acq_rel)) return;
	lifecycle_hidden_.store(true, std::memory_order_release);
	ReleaseSurface();
	{
		std::lock_guard<std::mutex> lock(clock_mutex_);
		frame_requested_ = false;
		next_tick_ = std::chrono::steady_clock::now();
	}
	clock_cv_.notify_all();
}

void HeadlessPlatform::Resume() {
	if (!paused_.exchange(false, std::memory_order_acq_rel)) return;
	lifecycle_hidden_.store(false, std::memory_order_release);
	{
		std::lock_guard<std::mutex> lock(clock_mutex_);
		next_tick_ = std::chrono::steady_clock::now();
	}
	clock_cv_.notify_all();
}

bool HeadlessPlatform::paused() const {
	return paused_.load(std::memory_order_acquire);
}

DeviceFacts HeadlessPlatform::DeviceInfo() const {
	return options_.device_info;
}


ViewInfo HeadlessPlatform::View() const {
	std::lock_guard<std::mutex> lock(view_mutex_);
	return view_info_;
}

void HeadlessPlatform::SetViewListener(std::function<void(const ViewInfo&)> listener) {
	std::lock_guard<std::mutex> lock(view_mutex_);
	view_listener_ = std::move(listener);
}

UiCounters HeadlessPlatform::UiStats() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return ui_counters_;
}

void HeadlessPlatform::PostUiMessage(const std::string& name, const std::string& json) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	posted_ui_messages_.emplace_back(name, json);
}

void HeadlessPlatform::SetUiMessageListener(
	std::function<void(uint32_t view_token, const std::string& name, const std::string& json)>
		listener) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	ui_message_listener_ = std::move(listener);
}

void HeadlessPlatform::SetLabelBindListener(
	std::function<bool(const LabelBindCommand&)> listener) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	label_bind_listener_ = std::move(listener);
}

void HeadlessPlatform::PostLabelFrame(LabelFrame frame) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	posted_label_frames_.push_back(std::move(frame));
}

void HeadlessPlatform::ClearUiBindings(uint32_t view_token) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	cleared_ui_bindings_.push_back(view_token);
}

void HeadlessPlatform::ReportStartResult(
	uint32_t token, bool ok, const std::string& error) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	start_results_.push_back(StartResult{token, ok, error});
}

void HeadlessPlatform::ReportSketchStopped(const std::string& failure, bool too_heavy) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	sketch_stopped_reports_.push_back(StoppedReport{failure, too_heavy});
}

void HeadlessPlatform::EmitUiMessage(const std::string& name, const std::string& json) {
	uint32_t view_token = 0;
	{
		std::lock_guard<std::mutex> lock(view_mutex_);
		view_token = view_info_.view_token;
	}
	EmitUiMessage(view_token, name, json);
}

void HeadlessPlatform::EmitUiMessage(
	uint32_t view_token, const std::string& name, const std::string& json) {
	std::function<void(uint32_t, const std::string&, const std::string&)> listener;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		listener = ui_message_listener_;
	}
	if (listener) listener(view_token, name, json);
}

bool HeadlessPlatform::EmitLabelBind(LabelBindCommand command) {
	std::function<bool(const LabelBindCommand&)> listener;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		listener = label_bind_listener_;
	}
	return listener ? listener(command) : false;
}

void HeadlessPlatform::SetUiCounters(UiCounters counters) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	ui_counters_ = counters;
}

std::vector<std::pair<std::string, std::string>> HeadlessPlatform::PostedUiMessages() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return posted_ui_messages_;
}

std::vector<LabelFrame> HeadlessPlatform::PostedLabelFrames() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return posted_label_frames_;
}

std::vector<uint32_t> HeadlessPlatform::ClearedUiBindings() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return cleared_ui_bindings_;
}

uint32_t HeadlessPlatform::SketchStoppedCount() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return static_cast<uint32_t>(sketch_stopped_reports_.size());
}

std::vector<HeadlessPlatform::StoppedReport> HeadlessPlatform::StoppedReports() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return sketch_stopped_reports_;
}

std::vector<HeadlessPlatform::StartResult> HeadlessPlatform::StartResults() const {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	return start_results_;
}

void HeadlessPlatform::SetLifecycleListener(std::function<void(LifecycleEvent)> listener) {
	bool pending = false;
	LifecycleEvent event = LifecycleEvent::Hidden;
	{
		std::lock_guard<std::mutex> lock(view_mutex_);
		lifecycle_listener_ = std::move(listener);
		if (lifecycle_listener_ && has_lifecycle_on_listen_) {
			pending = true;
			event = lifecycle_on_listen_;
			has_lifecycle_on_listen_ = false;
		}
	}
	if (pending) EmitLifecycle(event);
}

void HeadlessPlatform::SetLifecycleOnListen(LifecycleEvent event) {
	std::lock_guard<std::mutex> lock(view_mutex_);
	has_lifecycle_on_listen_ = true;
	lifecycle_on_listen_ = event;
}

void HeadlessPlatform::SetViewInfo(const ViewInfo& info) {
	std::function<void(const ViewInfo&)> listener;
	{
		std::lock_guard<std::mutex> lock(view_mutex_);
		view_info_ = info;
		listener = view_listener_;
	}
	if (listener) listener(info);
}

void HeadlessPlatform::EmitLifecycle(LifecycleEvent event) {
	if (event == LifecycleEvent::Hidden || event == LifecycleEvent::FocusLost) {
		lifecycle_hidden_.store(true, std::memory_order_release);
	} else if (event == LifecycleEvent::Shown || event == LifecycleEvent::FocusGained) {
		lifecycle_hidden_.store(false, std::memory_order_release);
	}
	std::function<void(LifecycleEvent)> listener;
	{
		std::lock_guard<std::mutex> lock(view_mutex_);
		listener = lifecycle_listener_;
	}
	if (listener) listener(event);
}

void HeadlessPlatform::SetNetworkFetchHandler(NetworkFetchHandler handler) {
	std::lock_guard<std::mutex> lock(network_mutex_);
	network_fetch_handler_ = std::move(handler);
}

void HeadlessPlatform::SetNetworkCancelHandler(NetworkCancelHandler handler) {
	std::lock_guard<std::mutex> lock(network_mutex_);
	network_cancel_handler_ = std::move(handler);
}

void HeadlessPlatform::Fetch(NetworkRequest request, NetworkCallback done) {
	NetworkFetchHandler handler;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		handler = network_fetch_handler_;
	}
	if (handler) {
		handler(std::move(request), std::move(done));
		return;
	}
	if (done) {
		NetworkResult result;
		result.error = "network is not supported";
		done(std::move(result));
	}
}

void HeadlessPlatform::CancelNetwork(uint64_t id) {
	NetworkCancelHandler handler;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		handler = network_cancel_handler_;
	}
	if (handler) handler(id);
}

} // namespace null3d::host
