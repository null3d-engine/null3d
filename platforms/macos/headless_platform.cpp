#include "headless_platform.h"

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
	: options_(std::move(options)), start_(std::chrono::steady_clock::now()),
	  next_tick_(start_) {
	if (options_.display_interval_ms <= 0) options_.display_interval_ms = 1000.0 / 60.0;
	if (options_.device_info.hardware_concurrency == 0) {
		const unsigned count = std::thread::hardware_concurrency();
		options_.device_info.hardware_concurrency = count > 0 ? count : 1;
	}
	clock_thread_ = std::thread([this] { FrameLoop(); });
}

HeadlessPlatform::~HeadlessPlatform() {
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

void HeadlessPlatform::Log(const char* bytes, size_t length) {
	std::lock_guard<std::mutex> lock(log_mutex_);
	std::ostream& stream = options_.log_stream != nullptr ? *options_.log_stream : std::cerr;
	if (bytes != nullptr && length > 0) {
		stream.write(bytes, static_cast<std::streamsize>(length));
	}
	stream.put('\n');
	stream.flush();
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
	if (event != nullptr) *event = InputEvent{};
	return false;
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

void HeadlessPlatform::DecodeImage(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) {
	if (options_.decode_image) {
		options_.decode_image(std::move(bytes), options, std::move(done));
		return;
	}
	(void)bytes;
	(void)options;
	if (done) {
		done(false, DecodedImage{}, "image decoding is not available on the headless host");
	}
}

std::thread HeadlessPlatform::StartHelperThread(std::function<void()> entry, std::string* error) {
	if (error != nullptr) error->clear();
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
	(void)spec;
	(void)callback;
	SetError(error, "audio output is not available on the headless host");
	return false;
}

void HeadlessPlatform::StopAudio() {}

void HeadlessPlatform::Pause() {
	if (paused_.exchange(true, std::memory_order_acq_rel)) return;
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

} // namespace null3d::host
