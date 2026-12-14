#include "android_platform.h"

#include <android/api-level.h>
#include <android/asset_manager.h>
#include <android/choreographer.h>
#include <android/log.h>
#include <android/looper.h>
#include <android/native_window.h>
#include <android/thermal.h>
#include <dlfcn.h>
#include <sys/eventfd.h>
#include <unistd.h>

#include <algorithm>
#include <climits>
#include <cstdio>
#include <limits>
#include <memory>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

constexpr const char* kLogTag = "null3d";

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

struct AssetCloser {
	void operator()(AAsset* asset) const {
		if (asset != nullptr) AAsset_close(asset);
	}
};

bool ReadBytes(AAsset* asset, uint8_t* out, size_t length, const std::string& path,
	std::string* error) {
	size_t done = 0;
	while (done < length) {
		const size_t chunk = std::min<size_t>(length - done, INT_MAX);
		const int got = AAsset_read(asset, out + done, chunk);
		if (got <= 0) {
			SetError(error, "cannot read asset " + path);
			return false;
		}
		done += static_cast<size_t>(got);
	}
	return true;
}

} // namespace

AndroidPlatform::AndroidPlatform(AAssetManager* assets)
	: assets_(assets), start_(std::chrono::steady_clock::now()) {
	device_info_.user_agent = "null3D Android API " + std::to_string(android_get_device_api_level());
	const unsigned cores = std::thread::hardware_concurrency();
	device_info_.hardware_concurrency = cores > 0 ? cores : 1;
	if (android_get_device_api_level() >= 30) {
		thermal_acquire_ =
			reinterpret_cast<ThermalAcquireFn>(dlsym(RTLD_DEFAULT, "AThermal_acquireManager"));
		thermal_status_ = reinterpret_cast<ThermalStatusFn>(
			dlsym(RTLD_DEFAULT, "AThermal_getCurrentThermalStatus"));
		thermal_release_ = reinterpret_cast<ThermalReleaseFn>(
			dlsym(RTLD_DEFAULT, "AThermal_releaseManager"));
		if (thermal_acquire_ != nullptr && thermal_status_ != nullptr &&
			thermal_release_ != nullptr) {
			thermal_manager_ = thermal_acquire_();
		}
	}
	wake_fd_ = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
	frame_thread_ = std::thread([this] { FrameThreadMain(); });
}

AndroidPlatform::~AndroidPlatform() {
	stopping_.store(true, std::memory_order_release);
	WakeFrameThread();
	if (frame_thread_.joinable()) frame_thread_.join();
	if (wake_fd_ >= 0) {
		close(wake_fd_);
		wake_fd_ = -1;
	}
	ReleaseSurface();
	if (thermal_manager_ != nullptr && thermal_release_ != nullptr) {
		thermal_release_(thermal_manager_);
		thermal_manager_ = nullptr;
	}
}

void AndroidPlatform::AttachSurface(ANativeWindow* window) {
	if (window == nullptr) {
		ReleaseSurface();
		return;
	}
	ANativeWindow* previous = nullptr;
	{
		std::lock_guard<std::mutex> lock(surface_mutex_);
		previous = surface_window_;
		surface_window_ = window;
		surface_configured_ = false;
		surface_generation_.fetch_add(1, std::memory_order_release);
	}
	if (previous != nullptr) ANativeWindow_release(previous);
}

double AndroidPlatform::NowMs() const {
	return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start_)
		.count();
}

void AndroidPlatform::Log(const char* bytes, size_t length) {
	if (bytes == nullptr || length == 0) {
		__android_log_write(ANDROID_LOG_INFO, kLogTag, "");
		return;
	}
	size_t offset = 0;
	while (offset < length) {
		const size_t chunk = std::min<size_t>(length - offset, 4000);
		const std::string line(bytes + offset, chunk);
		__android_log_write(ANDROID_LOG_INFO, kLogTag, line.c_str());
		offset += chunk;
	}
}

SurfaceCapabilities AndroidPlatform::SurfaceOffers() const {
	SurfaceCapabilities offers;
	offers.formats.push_back(SurfaceFormat::Rgba8Unorm);
	offers.supports_transparent = true;
	{
		std::lock_guard<std::mutex> lock(surface_mutex_);
		if (surface_window_ != nullptr) {
			const int32_t format = ANativeWindow_getFormat(surface_window_);
			if (format == WINDOW_FORMAT_RGBX_8888) offers.supports_transparent = false;
		}
	}
	return offers;
}

bool AndroidPlatform::ConfigureSurface(
	const SurfaceConfiguration& config, std::string* error) {
	if (error != nullptr) error->clear();
	if (paused_.load(std::memory_order_acquire)) {
		SetError(error, "the Android surface cannot be configured while paused");
		return false;
	}
	if (config.width == 0 || config.height == 0) {
		SetError(error, "surface width and height must be positive");
		return false;
	}
	if (config.width > static_cast<uint32_t>(INT32_MAX) ||
		config.height > static_cast<uint32_t>(INT32_MAX)) {
		SetError(error, "surface size is too large");
		return false;
	}
	if (config.format != SurfaceFormat::Rgba8Unorm) {
		SetError(error, "the Android surface offers only RGBA8");
		return false;
	}
	std::lock_guard<std::mutex> lock(surface_mutex_);
	if (surface_window_ == nullptr) {
		SetError(error, "no Android native window is attached");
		return false;
	}
	const int32_t window_format = ANativeWindow_getFormat(surface_window_);
	if (config.alpha_mode != AlphaMode::Opaque && window_format == WINDOW_FORMAT_RGBX_8888) {
		SetError(error, "the Android surface does not support transparency");
		return false;
	}
	const int32_t status = ANativeWindow_setBuffersGeometry(
		surface_window_, static_cast<int32_t>(config.width), static_cast<int32_t>(config.height),
		WINDOW_FORMAT_RGBA_8888);
	if (status != 0) {
		SetError(
			error, "ANativeWindow_setBuffersGeometry failed with " + std::to_string(status));
		return false;
	}
	surface_ = config;
	surface_configured_ = true;
	return true;
}

void AndroidPlatform::ReleaseSurface() {
	ANativeWindow* released = nullptr;
	{
		std::lock_guard<std::mutex> lock(surface_mutex_);
		surface_configured_ = false;
		released = surface_window_;
		surface_window_ = nullptr;
		surface_generation_.fetch_add(1, std::memory_order_release);
	}
	if (released != nullptr) ANativeWindow_release(released);
}

bool AndroidPlatform::CurrentSurface(SurfaceConfiguration* config) const {
	std::lock_guard<std::mutex> lock(surface_mutex_);
	if (!surface_configured_) return false;
	if (config != nullptr) *config = surface_;
	return true;
}

SurfaceHandle AndroidPlatform::NativeSurfaceHandle() const {
	std::lock_guard<std::mutex> lock(surface_mutex_);
	if (surface_window_ == nullptr) return {};
	return SurfaceHandle{SurfaceHandleKind::NativeWindow, static_cast<void*>(surface_window_)};
}

uint64_t AndroidPlatform::SurfaceGeneration() const {
	return surface_generation_.load(std::memory_order_acquire);
}

WGPUSurface AndroidPlatform::CreateDawnSurface(WGPUInstance instance) {
	if (instance == nullptr) return nullptr;
	std::lock_guard<std::mutex> lock(surface_mutex_);
	if (surface_window_ == nullptr) return nullptr;
	WGPUSurfaceSourceAndroidNativeWindow source = WGPU_SURFACE_SOURCE_ANDROID_NATIVE_WINDOW_INIT;
	source.window = static_cast<void*>(surface_window_);
	WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
	descriptor.label = WGPUStringView{"null3d surface", 14};
	descriptor.nextInChain = &source.chain;
	return wgpuInstanceCreateSurface(instance, &descriptor);
}

double AndroidPlatform::DisplayIntervalMs() const {
	return display_interval_ms_.load(std::memory_order_relaxed);
}

ThermalState AndroidPlatform::Thermal() const {
	if (thermal_manager_ == nullptr || thermal_status_ == nullptr) {
		return ThermalState::Nominal;
	}
	switch (thermal_status_(thermal_manager_)) {
	case ATHERMAL_STATUS_LIGHT: return ThermalState::Fair;
	case ATHERMAL_STATUS_MODERATE:
	case ATHERMAL_STATUS_SEVERE: return ThermalState::Serious;
	case ATHERMAL_STATUS_CRITICAL:
	case ATHERMAL_STATUS_EMERGENCY:
	case ATHERMAL_STATUS_SHUTDOWN: return ThermalState::Critical;
	default: return ThermalState::Nominal;
	}
}

void AndroidPlatform::SetFrameCallback(std::function<void(double time_ms)> callback) {
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		frame_callback_ = std::move(callback);
		if (!frame_callback_) frame_requested_ = false;
	}
	WakeFrameThread();
}

void AndroidPlatform::RequestFrame() {
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		if (paused_.load(std::memory_order_acquire) || !frame_callback_) return;
		frame_requested_ = true;
	}
	WakeFrameThread();
}

bool AndroidPlatform::frame_clock_paused() const {
	return paused_.load(std::memory_order_acquire);
}

void AndroidPlatform::WakeFrameThread() {
	if (wake_fd_ < 0) return;
	const uint64_t one = 1;
	ssize_t ignored = write(wake_fd_, &one, sizeof one);
	(void)ignored;
}

void AndroidPlatform::FrameThreadMain() {
	ALooper* looper = ALooper_prepare(ALOOPER_PREPARE_ALLOW_NON_CALLBACKS);
	if (looper == nullptr) return;
	bool wake_registered = false;
	if (wake_fd_ >= 0) {
		wake_registered =
			ALooper_addFd(looper, wake_fd_, 0, ALOOPER_EVENT_INPUT, nullptr, nullptr) != -1;
	}
	AChoreographer* choreographer = AChoreographer_getInstance();
	for (;;) {
		if (stopping_.load(std::memory_order_acquire)) return;
		if (!paused_.load(std::memory_order_acquire)) {
			bool post = false;
			{
				std::lock_guard<std::mutex> lock(frame_mutex_);
				if (!frame_callback_) {
					frame_requested_ = false;
				} else if (frame_requested_ && !frame_posted_ && choreographer != nullptr) {
					frame_requested_ = false;
					frame_posted_ = true;
					post = true;
				}
			}
			if (post) {
				AChoreographer_postFrameCallback64(
					choreographer, &AndroidPlatform::OnChoreographerFrame, this);
			}
		}
		int out_fd = -1;
		int out_events = 0;
		void* out_data = nullptr;
		const int timeout = (wake_registered && choreographer != nullptr) ? -1 : 16;
		const int result = ALooper_pollOnce(timeout, &out_fd, &out_events, &out_data);
		if (wake_registered && (out_fd == wake_fd_ || result == ALOOPER_POLL_WAKE)) {
			uint64_t drained = 0;
			while (read(wake_fd_, &drained, sizeof drained) == static_cast<ssize_t>(sizeof drained)) {
			}
		}
		(void)out_events;
		(void)out_data;
	}
}

void AndroidPlatform::OnChoreographerFrame(int64_t frame_time_nanos, void* data) {
	static_cast<AndroidPlatform*>(data)->OnFrame(frame_time_nanos);
}

void AndroidPlatform::OnFrame(int64_t frame_time_nanos) {
	std::function<void(double time_ms)> callback;
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		frame_posted_ = false;
		if (!paused_.load(std::memory_order_acquire)) callback = frame_callback_;
	}
	if (callback) {
		const int64_t delta = frame_time_nanos - last_frame_nanos_;
		if (has_last_frame_ && delta >= 1000000 && delta <= 100000000) {
			display_interval_ms_.store(
				static_cast<double>(delta) / 1000000.0, std::memory_order_relaxed);
		}
		last_frame_nanos_ = frame_time_nanos;
		has_last_frame_ = true;
		callback(NowMs());
	}
}

bool AndroidPlatform::PollInput(InputEvent* event) {
	std::lock_guard<std::mutex> lock(input_mutex_);
	if (input_queue_.empty()) return false;
	if (event != nullptr) *event = input_queue_.front();
	input_queue_.pop_front();
	return true;
}

void AndroidPlatform::PushInput(const InputEvent& event) {
	std::lock_guard<std::mutex> lock(input_mutex_);
	if (input_queue_.size() >= 1024) input_queue_.pop_front();
	input_queue_.push_back(event);
}

bool AndroidPlatform::ResolveAssetPath(
	const std::string& path, std::string* resolved, std::string* error) const {
	if (path.empty()) {
		SetError(error, "asset path is empty");
		return false;
	}
	std::string result;
	bool any = false;
	size_t at = 0;
	while (at <= path.size()) {
		const size_t slash = path.find('/', at);
		const std::string part =
			path.substr(at, slash == std::string::npos ? std::string::npos : slash - at);
		if (part == "..") {
			SetError(error, "asset path cannot leave the asset root");
			return false;
		}
		if (!part.empty() && part != ".") {
			if (any) result.push_back('/');
			result += part;
			any = true;
		}
		if (slash == std::string::npos) break;
		at = slash + 1;
	}
	if (!any) {
		SetError(error, "asset path names no file");
		return false;
	}
	*resolved = std::move(result);
	return true;
}

bool AndroidPlatform::ReadAsset(
	const std::string& path, std::vector<uint8_t>* bytes, std::string* error) {
	if (error != nullptr) error->clear();
	if (bytes == nullptr) {
		SetError(error, "asset output is null");
		return false;
	}
	if (assets_ == nullptr) {
		SetError(error, "no Android asset manager is attached");
		return false;
	}
	std::string name;
	if (!ResolveAssetPath(path, &name, error)) return false;
	std::unique_ptr<AAsset, AssetCloser> asset(
		AAssetManager_open(assets_, name.c_str(), AASSET_MODE_RANDOM));
	if (!asset) {
		SetError(error, "cannot open asset " + path);
		return false;
	}
	const off64_t length = AAsset_getLength64(asset.get());
	if (length < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	if (static_cast<uint64_t>(length) > std::numeric_limits<size_t>::max()) {
		SetError(error, "asset is too large: " + path);
		return false;
	}
	bytes->resize(static_cast<size_t>(length));
	if (!ReadBytes(asset.get(), bytes->data(), bytes->size(), path, error)) return false;
	return true;
}

bool AndroidPlatform::ReadAssetRange(
	const std::string& path, uint64_t offset, uint64_t length, std::vector<uint8_t>* bytes,
	std::string* error) {
	if (error != nullptr) error->clear();
	if (bytes == nullptr) {
		SetError(error, "asset output is null");
		return false;
	}
	if (assets_ == nullptr) {
		SetError(error, "no Android asset manager is attached");
		return false;
	}
	std::string name;
	if (!ResolveAssetPath(path, &name, error)) return false;
	std::unique_ptr<AAsset, AssetCloser> asset(
		AAssetManager_open(assets_, name.c_str(), AASSET_MODE_RANDOM));
	if (!asset) {
		SetError(error, "cannot open asset " + path);
		return false;
	}
	const off64_t total = AAsset_getLength64(asset.get());
	if (total < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	const uint64_t file_size = static_cast<uint64_t>(total);
	if (offset > file_size) {
		SetError(error, "asset range starts past the end of " + path);
		return false;
	}
	bytes->clear();
	if (offset == file_size || length == 0) return true;
	const uint64_t wanted = std::min<uint64_t>(length, file_size - offset);
	if (wanted > std::numeric_limits<size_t>::max()) {
		SetError(error, "asset range is too large: " + path);
		return false;
	}
	if (offset > 0) {
		const off64_t position =
			AAsset_seek64(asset.get(), static_cast<off64_t>(offset), SEEK_SET);
		if (position < 0 || static_cast<uint64_t>(position) != offset) {
			SetError(error, "cannot seek in asset " + path);
			return false;
		}
	}
	bytes->resize(static_cast<size_t>(wanted));
	return ReadBytes(asset.get(), bytes->data(), bytes->size(), path, error);
}

void AndroidPlatform::DecodeImage(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) {
	(void)bytes;
	(void)options;
	if (done) {
		done(false, DecodedImage{}, "image decoding is not implemented on Android yet");
	}
}

std::thread AndroidPlatform::StartHelperThread(std::function<void()> entry, std::string* error) {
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

bool AndroidPlatform::StartAudio(
	const AudioSpec& spec, AudioCallback callback, std::string* error) {
	(void)spec;
	(void)callback;
	SetError(error, "audio output is not implemented on Android yet");
	return false;
}

void AndroidPlatform::StopAudio() {}

void AndroidPlatform::Pause() {
	if (paused_.exchange(true, std::memory_order_acq_rel)) return;
	ReleaseSurface();
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		frame_requested_ = false;
	}
	WakeFrameThread();
}

void AndroidPlatform::Resume() {
	if (!paused_.exchange(false, std::memory_order_acq_rel)) return;
	WakeFrameThread();
}

bool AndroidPlatform::paused() const {
	return paused_.load(std::memory_order_acquire);
}

void AndroidPlatform::SetDeviceInfo(const DeviceFacts& facts) {
	device_info_ = facts;
}

DeviceFacts AndroidPlatform::DeviceInfo() const {
	return device_info_;
}

} // namespace null3d::host
