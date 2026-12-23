#include "android_platform.h"

#include "frame_clock.h"
#include "image_decode.h"

#include <android/api-level.h>
#include <android/asset_manager.h>
#include <android/log.h>
#include <android/native_window.h>
#include <android/thermal.h>
#include <dlfcn.h>
#include <unistd.h>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdio>
#include <fstream>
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

AndroidPlatform::AndroidPlatform(AAssetManager* assets, JavaVM* vm, std::string asset_directory)
	: assets_(assets),
	  vm_(vm),
	  asset_directory_(std::move(asset_directory)),
	  start_(std::chrono::steady_clock::now()) {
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
	frame_clock_id_ = FrameClock::Shared().Attach(
		[this] { return TakeFrameRequest(); },
		[this](int64_t frame_time_nanos) { OnFrame(frame_time_nanos); });
}

AndroidPlatform::~AndroidPlatform() {
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		pointer_lock_handler_ = {};
		pointer_lock_callbacks_.clear();
	}
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		ui_message_listener_ = {};
		label_bind_listener_ = {};
		post_ui_message_handler_ = {};
		post_label_frame_handler_ = {};
		clear_labels_handler_ = {};
		start_result_handler_ = {};
		sketch_stopped_handler_ = {};
	}
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		network_start_handler_ = {};
		network_cancel_handler_ = {};
		network_callbacks_.clear();
	}
	decode_pool_.Shutdown();
	FrameClock::Shared().Detach(frame_clock_id_);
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
	ReplaceWindow(window);
}

void AndroidPlatform::ReplaceWindow(ANativeWindow* window) {
	ANativeWindow* previous = nullptr;
	{
		std::lock_guard<std::mutex> lock(surface_mutex_);
		previous = surface_window_;
		if (window != previous) {
			surface_window_ = window;
			surface_configured_ = false;
		}
	}
	// A window that takes the place of itself keeps its graphics surface: a window takes only one.
	// The caller gives the platform a reference to the window that it passes. On this path the platform
	// keeps that new reference in place of the old one, so the old reference goes back here.
	if (window == previous) {
		if (previous != nullptr) ANativeWindow_release(previous);
		return;
	}
	// The generation moves at once, so no later graphics call enters the old window. The reference that
	// the platform holds goes when the last call that already uses the old window leaves the gate, or now
	// when no call runs. The thread that changes the window never waits.
	window_gate_.Change([previous] {
		if (previous != nullptr) ANativeWindow_release(previous);
	});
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

void AndroidPlatform::ReleaseSurface() { ReplaceWindow(nullptr); }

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
	return window_gate_.generation();
}

WindowGate::Entry AndroidPlatform::EnterWindow(uint64_t generation) {
	return window_gate_.Enter(generation);
}

bool AndroidPlatform::FreesWindowImagesInUse() const {
	// Android 12 and later keep a replaced image until the GPU has ended its frame.
	return android_get_device_api_level() < 31;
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
	FrameClock::Shared().Wake();
}

void AndroidPlatform::RequestFrame() {
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		if (paused_.load(std::memory_order_acquire) || !frame_callback_) return;
		frame_requested_ = true;
	}
	FrameClock::Shared().Wake();
}

bool AndroidPlatform::frame_clock_paused() const {
	return paused_.load(std::memory_order_acquire);
}

bool AndroidPlatform::frame_posted() const {
	std::lock_guard<std::mutex> lock(frame_mutex_);
	return frame_posted_;
}

bool AndroidPlatform::TakeFrameRequest() {
	if (paused_.load(std::memory_order_acquire)) return false;
	std::lock_guard<std::mutex> lock(frame_mutex_);
	if (!frame_callback_) frame_requested_ = false;
	if (!frame_requested_ || frame_posted_) return false;
	frame_requested_ = false;
	frame_posted_ = true;
	return true;
}

void AndroidPlatform::OnFrame(int64_t frame_time_nanos) {
	std::function<void(double time_ms)> callback;
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		frame_posted_ = false;
		const bool stale = frame_posted_stale_;
		frame_posted_stale_ = false;
		if (!stale && !paused_.load(std::memory_order_acquire)) callback = frame_callback_;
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
	return input_queue_.Poll(event);
}

void AndroidPlatform::SetInputNotify(std::function<void()> notify) {
	input_queue_.SetNotify(std::move(notify));
}

ViewInfo AndroidPlatform::View() const {
	std::lock_guard<std::mutex> lock(view_mutex_);
	return view_info_;
}

void AndroidPlatform::SetViewListener(std::function<void(const ViewInfo&)> listener) {
	std::lock_guard<std::mutex> lock(view_mutex_);
	view_listener_ = std::move(listener);
}

void AndroidPlatform::SetViewMetrics(
	uint32_t view_token, double width, double height, double pixel_ratio, double inset_top,
	double inset_right, double inset_bottom, double inset_left, bool landscape, bool visible,
	bool focused) {
	auto clean = [](double value) { return std::isfinite(value) && value >= 0.0 ? value : 0.0; };
	ViewInfo next;
	next.view_token = view_token;
	next.width = clean(width);
	next.height = clean(height);
	next.pixel_ratio = pixel_ratio > 0.0 && std::isfinite(pixel_ratio) ? pixel_ratio : 1.0;
	next.insets.top = clean(inset_top);
	next.insets.right = clean(inset_right);
	next.insets.bottom = clean(inset_bottom);
	next.insets.left = clean(inset_left);
	next.landscape = landscape;
	next.visible = visible;
	next.focused = focused;
	std::function<void(const ViewInfo&)> listener;
	{
		std::lock_guard<std::mutex> lock(view_mutex_);
		const ViewInfo& current = view_info_;
		if (has_view_info_ && current.view_token == next.view_token && current.width == next.width &&
			current.height == next.height && current.pixel_ratio == next.pixel_ratio &&
			current.insets.top == next.insets.top && current.insets.right == next.insets.right &&
			current.insets.bottom == next.insets.bottom &&
			current.insets.left == next.insets.left && current.landscape == next.landscape &&
			current.visible == next.visible && current.focused == next.focused) {
			return;
		}
		has_view_info_ = true;
		next.serial = ++view_serial_;
		view_info_ = next;
		listener = view_listener_;
	}
	if (listener) listener(next);
}


void AndroidPlatform::SetNetworkBridge(
	NetworkStartHandler start, NetworkCancelHandler cancel) {
	std::lock_guard<std::mutex> lock(network_mutex_);
	network_start_handler_ = std::move(start);
	network_cancel_handler_ = std::move(cancel);
}

void AndroidPlatform::Fetch(NetworkRequest request, NetworkCallback done) {
	if (!done) return;
	NetworkStartHandler start;
	bool duplicate = false;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		if (network_callbacks_.find(request.id) != network_callbacks_.end()) {
			duplicate = true;
		} else {
			start = network_start_handler_;
			if (start) network_callbacks_[request.id] = std::move(done);
		}
	}
	if (duplicate) {
		NetworkResult result;
		result.error = "a network request with this id is already active";
		done(std::move(result));
		return;
	}
	if (!start) {
		NetworkResult result;
		result.error = "network is not supported";
		done(std::move(result));
		return;
	}
	bool accepted = false;
	std::string error;
	try {
		accepted = start(request);
	} catch (const std::exception& failure) {
		error = std::string("the Android network bridge failed: ") + failure.what();
	} catch (...) {
		error = "the Android network bridge failed";
	}
	if (!accepted) {
		NetworkCallback failed;
		{
			std::lock_guard<std::mutex> lock(network_mutex_);
			auto found = network_callbacks_.find(request.id);
			if (found != network_callbacks_.end()) {
				failed = std::move(found->second);
				network_callbacks_.erase(found);
			}
		}
		if (failed) {
			NetworkResult result;
			result.error = error.empty() ? "the Android network bridge is not available" : error;
			failed(std::move(result));
		}
	}
}

void AndroidPlatform::CancelNetwork(uint64_t id) {
	NetworkCancelHandler cancel;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		cancel = network_cancel_handler_;
	}
	if (cancel) {
		try {
			cancel(id);
		} catch (...) {
		}
	}
}

void AndroidPlatform::CompleteNetwork(uint64_t id, NetworkResult result) {
	NetworkCallback done;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		auto found = network_callbacks_.find(id);
		if (found != network_callbacks_.end()) {
			done = std::move(found->second);
			network_callbacks_.erase(found);
		}
	}
	if (done) {
		try {
			done(std::move(result));
		} catch (...) {
		}
	}
}

UiCounters AndroidPlatform::UiStats() const {
	UiCounters counters;
	counters.label_crossing_hidden =
		label_crossing_hidden_.load(std::memory_order_relaxed);
	counters.label_stale_dropped = label_stale_dropped_.load(std::memory_order_relaxed);
	return counters;
}

void AndroidPlatform::SetUiMessageListener(
	std::function<void(uint32_t, const std::string&, const std::string&)> listener) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	ui_message_listener_ = std::move(listener);
}

void AndroidPlatform::SetLabelBindListener(
	std::function<bool(const LabelBindCommand&)> listener) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	label_bind_listener_ = std::move(listener);
}

void AndroidPlatform::SetUiBridgeCallbacks(
	UiMessagePostHandler message, LabelFramePostHandler frame, ClearLabelsHandler clear) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	post_ui_message_handler_ = std::move(message);
	post_label_frame_handler_ = std::move(frame);
	clear_labels_handler_ = std::move(clear);
}

void AndroidPlatform::SetStartResultHandler(StartResultHandler handler) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	start_result_handler_ = std::move(handler);
}

void AndroidPlatform::ReportStartResult(
	uint32_t token, bool ok, const std::string& error) {
	StartResultHandler handler;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		handler = start_result_handler_;
	}
	if (handler) handler(token, ok, error);
}

void AndroidPlatform::SetSketchStoppedHandler(SketchStoppedHandler handler) {
	std::lock_guard<std::mutex> lock(ui_mutex_);
	sketch_stopped_handler_ = std::move(handler);
}

void AndroidPlatform::ReportSketchStopped(const std::string& failure, bool too_heavy) {
	SketchStoppedHandler handler;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		handler = sketch_stopped_handler_;
	}
	if (handler) handler(failure, too_heavy);
}

void AndroidPlatform::PostUiMessage(const std::string& name, const std::string& json) {
	UiMessagePostHandler handler;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		handler = post_ui_message_handler_;
	}
	if (handler) handler(name, json);
}

void AndroidPlatform::PostLabelFrame(LabelFrame frame) {
	LabelFramePostHandler handler;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		handler = post_label_frame_handler_;
	}
	if (handler) handler(std::move(frame));
}

void AndroidPlatform::ClearUiBindings(uint32_t view_token) {
	ClearLabelsHandler handler;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		handler = clear_labels_handler_;
	}
	if (handler) handler(view_token);
}

void AndroidPlatform::ReceiveUiMessage(
	uint32_t view_token, const std::string& name, const std::string& json) {
	std::function<void(uint32_t, const std::string&, const std::string&)> listener;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		listener = ui_message_listener_;
	}
	if (listener) listener(view_token, name, json);
}

bool AndroidPlatform::ReceiveLabelBindCommand(const LabelBindCommand& command) {
	std::function<bool(const LabelBindCommand&)> listener;
	{
		std::lock_guard<std::mutex> lock(ui_mutex_);
		listener = label_bind_listener_;
	}
	return listener ? listener(command) : false;
}

void AndroidPlatform::RecordLabelCrossingHidden(uint64_t count) {
	label_crossing_hidden_.fetch_add(count, std::memory_order_relaxed);
}

void AndroidPlatform::RecordLabelStaleDropped(uint64_t count) {
	label_stale_dropped_.fetch_add(count, std::memory_order_relaxed);
}

void AndroidPlatform::SetLifecycleListener(std::function<void(LifecycleEvent)> listener) {
	std::lock_guard<std::mutex> lock(lifecycle_mutex_);
	lifecycle_listener_ = std::move(listener);
}

void AndroidPlatform::EmitLifecycle(LifecycleEvent event) {
	switch (event) {
	case LifecycleEvent::Hidden:
	case LifecycleEvent::FocusLost:
		lifecycle_hidden_.store(true, std::memory_order_release);
		break;
	case LifecycleEvent::Shown:
	case LifecycleEvent::FocusGained:
		lifecycle_hidden_.store(false, std::memory_order_release);
		break;
	default:
		break;
	}
	std::function<void(LifecycleEvent)> listener;
	{
		std::lock_guard<std::mutex> lock(lifecycle_mutex_);
		listener = lifecycle_listener_;
	}
	if (listener) listener(event);
}

void AndroidPlatform::SetPointerLockHandler(PointerLockRequestHandler handler) {
	std::unordered_map<uint64_t, PointerLockCallback> pending;
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		const bool replaced = static_cast<bool>(pointer_lock_handler_);
		pointer_lock_handler_ = std::move(handler);
		++pointer_lock_handler_generation_;
		if (replaced) pending.swap(pointer_lock_callbacks_);
	}
	for (auto& entry : pending) {
		if (entry.second) entry.second(false, "the pointer capture view changed");
	}
}

void AndroidPlatform::FinishPointerLock(
	uint64_t request_id, bool ok, const std::string& error) {
	PointerLockCallback done;
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		auto found = pointer_lock_callbacks_.find(request_id);
		if (found == pointer_lock_callbacks_.end()) return;
		done = std::move(found->second);
		pointer_lock_callbacks_.erase(found);
	}
	if (done) done(ok, error);
}

void AndroidPlatform::OnScriptContextRestart() {
	PointerLockRequestHandler handler;
	uint64_t generation = 0;
	std::unordered_map<uint64_t, PointerLockCallback> pending;
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		pending.swap(pointer_lock_callbacks_);
		handler = pointer_lock_handler_;
		generation = pointer_lock_handler_generation_;
	}
	for (auto& entry : pending) {
		if (entry.second) entry.second(false, "the script context restarted");
	}
	if (!handler) return;
	bool delivered = false;
	try {
		delivered = handler(false, false, 0);
	} catch (...) {
		delivered = false;
	}
	if (!delivered) {
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		if (pointer_lock_handler_generation_ == generation) {
			pointer_lock_handler_ = {};
			++pointer_lock_handler_generation_;
		}
	}
}

void AndroidPlatform::RequestPointerLock(
	bool locked, bool unadjusted_movement, PointerLockCallback done) {
	if (unadjusted_movement) {
		if (done) done(false, "unadjusted movement is not supported on Android");
		return;
	}
	PointerLockRequestHandler handler;
	uint64_t request_id = 0;
	bool has_handler = false;
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		handler = pointer_lock_handler_;
		has_handler = static_cast<bool>(handler);
		if (has_handler) {
			request_id = next_pointer_lock_request_++;
			if (request_id == 0) request_id = next_pointer_lock_request_++;
			pointer_lock_callbacks_[request_id] = std::move(done);
		}
	}
	if (!has_handler) {
		if (done) done(false, "pointer capture is not available");
		return;
	}
	bool delivered = false;
	try {
		delivered = handler(locked, unadjusted_movement, request_id);
	} catch (...) {
		delivered = false;
	}
	if (delivered) return;
	PointerLockCallback failed;
	{
		std::lock_guard<std::mutex> lock(pointer_lock_mutex_);
		auto found = pointer_lock_callbacks_.find(request_id);
		if (found != pointer_lock_callbacks_.end()) {
			failed = std::move(found->second);
			pointer_lock_callbacks_.erase(found);
		}
	}
	if (failed) failed(false, "pointer capture request could not be sent");
}

void AndroidPlatform::ReadGamepads(std::vector<GamepadReading>* out) {
	if (out == nullptr) return;
	std::lock_guard<std::mutex> lock(gamepad_mutex_);
	*out = gamepads_;
}

void AndroidPlatform::SetGamepadChangeListener(std::function<void()> listener) {
	std::lock_guard<std::mutex> lock(gamepad_mutex_);
	gamepad_listener_ = std::move(listener);
}

void AndroidPlatform::SetGamepad(const GamepadReading& pad) {
	if (pad.slot >= 4) return;
	std::lock_guard<std::mutex> lock(gamepad_mutex_);
	bool replaced = false;
	for (GamepadReading& current : gamepads_) {
		if (current.slot != pad.slot) continue;
		current = pad;
		replaced = true;
		break;
	}
	if (!replaced) gamepads_.push_back(pad);
}

void AndroidPlatform::EmitGamepadsChanged() {
	std::function<void()> listener;
	{
		std::lock_guard<std::mutex> lock(gamepad_mutex_);
		listener = gamepad_listener_;
	}
	if (listener) listener();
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

namespace {

/** The file under the app's asset directory for a resolved asset path. */
std::string AssetFilePath(const std::string& directory, const std::string& name) {
	return directory + "/" + name;
}

/** Reads a whole file from a directory. False with `found` false means the file is not there. */
bool ReadDirectoryFile(const std::string& directory, const std::string& name,
	std::vector<uint8_t>* bytes, std::string* error, const std::string& path, bool* found) {
	*found = false;
	std::ifstream file(AssetFilePath(directory, name), std::ios::binary | std::ios::ate);
	if (!file) return false;
	*found = true;
	const std::streamoff length = file.tellg();
	if (length < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	if (static_cast<uint64_t>(length) > std::numeric_limits<size_t>::max()) {
		SetError(error, "asset is too large: " + path);
		return false;
	}
	file.seekg(0, std::ios::beg);
	bytes->resize(static_cast<size_t>(length));
	if (length > 0 && !file.read(reinterpret_cast<char*>(bytes->data()), length)) {
		SetError(error, "cannot read asset " + path);
		return false;
	}
	return true;
}

/** Reads a byte range of a file from a directory. False with `found` false means it is not there. */
bool ReadDirectoryRange(const std::string& directory, const std::string& name, uint64_t offset,
	uint64_t length, std::vector<uint8_t>* bytes, std::string* error, const std::string& path,
	bool* found) {
	*found = false;
	std::ifstream file(AssetFilePath(directory, name), std::ios::binary | std::ios::ate);
	if (!file) return false;
	*found = true;
	const std::streamoff end = file.tellg();
	if (end < 0) {
		SetError(error, "cannot read the size of asset " + path);
		return false;
	}
	const uint64_t size = static_cast<uint64_t>(end);
	if (offset > size) {
		SetError(error, "asset range starts past the end of " + path);
		return false;
	}
	bytes->clear();
	if (offset == size || length == 0) return true;
	const uint64_t wanted = std::min<uint64_t>(length, size - offset);
	if (wanted > std::numeric_limits<size_t>::max()) {
		SetError(error, "asset range is too large: " + path);
		return false;
	}
	file.seekg(static_cast<std::streamoff>(offset), std::ios::beg);
	bytes->resize(static_cast<size_t>(wanted));
	if (!file.read(reinterpret_cast<char*>(bytes->data()), static_cast<std::streamsize>(wanted))) {
		SetError(error, "cannot read asset " + path);
		return false;
	}
	return true;
}

} // namespace

bool AndroidPlatform::ReadAsset(
	const std::string& path, std::vector<uint8_t>* bytes, std::string* error) {
	if (error != nullptr) error->clear();
	if (bytes == nullptr) {
		SetError(error, "asset output is null");
		return false;
	}
	std::string name;
	if (!ResolveAssetPath(path, &name, error)) return false;
	if (!asset_directory_.empty()) {
		bool found = false;
		const bool read = ReadDirectoryFile(asset_directory_, name, bytes, error, path, &found);
		if (found) return read;
	}
	if (assets_ == nullptr) {
		SetError(error, "no Android asset manager is attached");
		return false;
	}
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
	std::string name;
	if (!ResolveAssetPath(path, &name, error)) return false;
	if (!asset_directory_.empty()) {
		bool found = false;
		const bool read =
			ReadDirectoryRange(asset_directory_, name, offset, length, bytes, error, path, &found);
		if (found) return read;
	}
	if (assets_ == nullptr) {
		SetError(error, "no Android asset manager is attached");
		return false;
	}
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

namespace {

template <typename T>
struct LocalRef {
	JNIEnv* env;
	T value;
	LocalRef(JNIEnv* environment, T reference) : env(environment), value(reference) {}
	~LocalRef() { Reset(); }
	LocalRef(const LocalRef&) = delete;
	LocalRef& operator=(const LocalRef&) = delete;
	void Reset() {
		if (value != nullptr) env->DeleteLocalRef(value);
		value = nullptr;
	}
};

bool ClearException(JNIEnv* env) {
	if (!env->ExceptionCheck()) return false;
	env->ExceptionClear();
	return true;
}

bool DecodeWithAndroid(
	JNIEnv* env, std::vector<uint8_t> bytes, ImageDecodeOptions options,
	ImageDecodePool* pool, DecodedImage* out, std::string* error) {
	if (bytes.empty()) {
		*error = "the image data is empty";
		return false;
	}
	if (!ValidateImageInputSize(bytes.size(), error)) return false;
	if (bytes.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
		*error = "the image data is too large";
		return false;
	}
	const jsize byte_length = static_cast<jsize>(bytes.size());
	ClearException(env);
	LocalRef<jbyteArray> byte_array(env, env->NewByteArray(byte_length));
	if (byte_array.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot copy the image data";
		return false;
	}
	env->SetByteArrayRegion(
		byte_array.value, 0, byte_length,
		reinterpret_cast<const jbyte*>(bytes.data()));
	if (ClearException(env)) {
		*error = "cannot copy the image data";
		return false;
	}
	std::vector<uint8_t>().swap(bytes);
	LocalRef<jclass> options_class(env, env->FindClass("android/graphics/BitmapFactory$Options"));
	if (options_class.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder";
		return false;
	}
	const auto option_method = [&](const char* name, const char* signature) -> jmethodID {
		jmethodID id = env->GetMethodID(options_class.value, name, signature);
		if (id == nullptr || ClearException(env)) {
			ClearException(env);
			return nullptr;
		}
		return id;
	};
	const auto option_field = [&](const char* name, const char* signature) -> jfieldID {
		jfieldID id = env->GetFieldID(options_class.value, name, signature);
		if (id == nullptr || ClearException(env)) {
			ClearException(env);
			return nullptr;
		}
		return id;
	};
	jmethodID options_ctor = option_method("<init>", "()V");
	jfieldID just_bounds_field = option_field("inJustDecodeBounds", "Z");
	jfieldID out_width_field = option_field("outWidth", "I");
	jfieldID out_height_field = option_field("outHeight", "I");
	jfieldID premultiplied_field = option_field("inPremultiplied", "Z");
	jfieldID config_field = option_field(
		"inPreferredConfig", "Landroid/graphics/Bitmap$Config;");
	jfieldID color_space_field = option_field(
		"inPreferredColorSpace", "Landroid/graphics/ColorSpace;");
	if (options_ctor == nullptr || just_bounds_field == nullptr || out_width_field == nullptr ||
		out_height_field == nullptr || premultiplied_field == nullptr || config_field == nullptr ||
		color_space_field == nullptr) {
		*error = "cannot load the image decoder options";
		return false;
	}
	LocalRef<jobject> bitmap_options(env, env->NewObject(options_class.value, options_ctor));
	if (bitmap_options.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot create image decoder options";
		return false;
	}
	LocalRef<jclass> config_class(env, env->FindClass("android/graphics/Bitmap$Config"));
	if (config_class.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder configuration";
		return false;
	}
	jfieldID argb_field = env->GetStaticFieldID(
		config_class.value, "ARGB_8888", "Landroid/graphics/Bitmap$Config;");
	if (argb_field == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder configuration";
		return false;
	}
	LocalRef<jobject> argb_config(env, env->GetStaticObjectField(config_class.value, argb_field));
	if (argb_config.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder configuration";
		return false;
	}
	LocalRef<jclass> factory_class(env, env->FindClass("android/graphics/BitmapFactory"));
	if (factory_class.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder";
		return false;
	}
	jmethodID decode_method = env->GetStaticMethodID(
		factory_class.value, "decodeByteArray",
		"([BIILandroid/graphics/BitmapFactory$Options;)Landroid/graphics/Bitmap;");
	if (decode_method == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot load the image decoder";
		return false;
	}
	env->SetBooleanField(bitmap_options.value, just_bounds_field, JNI_TRUE);
	env->SetBooleanField(bitmap_options.value, premultiplied_field, JNI_FALSE);
	env->SetObjectField(bitmap_options.value, config_field, argb_config.value);
	if (ClearException(env)) {
		*error = "cannot configure the image decoder";
		return false;
	}
	LocalRef<jobject> bounds_bitmap(env, env->CallStaticObjectMethod(
		factory_class.value, decode_method, byte_array.value, 0, byte_length,
		bitmap_options.value));
	bounds_bitmap.Reset();
	if (ClearException(env)) {
		*error = "the image could not be decoded";
		return false;
	}
	const jint source_width = env->GetIntField(bitmap_options.value, out_width_field);
	const jint source_height = env->GetIntField(bitmap_options.value, out_height_field);
	if (ClearException(env)) {
		*error = "the image could not be decoded";
		return false;
	}
	if (source_width <= 0 || source_height <= 0) {
		*error = "the image has no pixels";
		return false;
	}
	if (!ValidateImagePreflightDimensions(
			static_cast<uint32_t>(source_width), static_cast<uint32_t>(source_height), error)) {
		return false;
	}
	uint32_t orientation = 1;
	if (options.image_orientation == ImageOrientation::FromImage) {
		ClearException(env);
		LocalRef<jclass> stream_class(env, env->FindClass("java/io/ByteArrayInputStream"));
		if (stream_class.value == nullptr || ClearException(env)) {
			ClearException(env);
			stream_class.Reset();
		}
		LocalRef<jclass> exif_class(env, env->FindClass("android/media/ExifInterface"));
		if (exif_class.value == nullptr || ClearException(env)) {
			ClearException(env);
			exif_class.Reset();
		}
		if (stream_class.value == nullptr || exif_class.value == nullptr) {
			ClearException(env);
		} else {
			jmethodID stream_ctor = env->GetMethodID(stream_class.value, "<init>", "([B)V");
			jmethodID exif_ctor = env->GetMethodID(
				exif_class.value, "<init>", "(Ljava/io/InputStream;)V");
			if (stream_ctor == nullptr || exif_ctor == nullptr || ClearException(env)) {
				ClearException(env);
			} else {
				LocalRef<jobject> stream(
					env, env->NewObject(stream_class.value, stream_ctor, byte_array.value));
				LocalRef<jobject> exif(env, nullptr);
				if (stream.value != nullptr && !ClearException(env)) {
					exif.value = env->NewObject(exif_class.value, exif_ctor, stream.value);
					ClearException(env);
				}
				if (exif.value != nullptr) {
					jmethodID attribute_method = env->GetMethodID(
						exif_class.value, "getAttributeInt", "(Ljava/lang/String;I)I");
					jfieldID tag_field = env->GetStaticFieldID(
						exif_class.value, "TAG_ORIENTATION", "Ljava/lang/String;");
					if (attribute_method != nullptr && tag_field != nullptr &&
						!ClearException(env)) {
						LocalRef<jstring> tag(env, static_cast<jstring>(
							env->GetStaticObjectField(exif_class.value, tag_field)));
						if (tag.value != nullptr && !ClearException(env)) {
							const jint tag_value =
								env->CallIntMethod(exif.value, attribute_method, tag.value, 1);
							if (!ClearException(env) && tag_value >= 1 && tag_value <= 8) {
								orientation = static_cast<uint32_t>(tag_value);
							}
						}
					}
				}
			}
		}
		ClearException(env);
	}
	uint32_t target_width = 0;
	uint32_t target_height = 0;
	if (!ImageDecodeOutputDimensions(
			static_cast<uint32_t>(source_width), static_cast<uint32_t>(source_height), orientation,
			options, &target_width, &target_height, error)) {
		return false;
	}
	const uint64_t source_pixels =
		static_cast<uint64_t>(source_width) * static_cast<uint64_t>(source_height);
	const uint64_t target_pixels =
		static_cast<uint64_t>(target_width) * static_cast<uint64_t>(target_height);
	ImageDecodeReservation reservation;
	if (!reservation.Reserve(pool, std::max(source_pixels, target_pixels))) {
		*error = kImageDecodeBusyError;
		return false;
	}
	if (options.color_space_conversion == ColorSpaceConversion::Default) {
		const auto fail_color_space = [&]() {
			ClearException(env);
			*error = "the image decoder cannot set the sRGB color space";
			return false;
		};
		ClearException(env);
		LocalRef<jclass> color_space_class(env, env->FindClass("android/graphics/ColorSpace"));
		if (color_space_class.value == nullptr || ClearException(env)) return fail_color_space();
		LocalRef<jclass> named_class(env, env->FindClass("android/graphics/ColorSpace$Named"));
		if (named_class.value == nullptr || ClearException(env)) return fail_color_space();
		jfieldID srgb_field = env->GetStaticFieldID(
			named_class.value, "SRGB", "Landroid/graphics/ColorSpace$Named;");
		if (srgb_field == nullptr || ClearException(env)) return fail_color_space();
		jmethodID get_method = env->GetStaticMethodID(
			color_space_class.value, "get",
			"(Landroid/graphics/ColorSpace$Named;)Landroid/graphics/ColorSpace;");
		if (get_method == nullptr || ClearException(env)) return fail_color_space();
		LocalRef<jobject> named_srgb(
			env, env->GetStaticObjectField(named_class.value, srgb_field));
		if (named_srgb.value == nullptr || ClearException(env)) return fail_color_space();
		LocalRef<jobject> srgb(
			env, env->CallStaticObjectMethod(
					 color_space_class.value, get_method, named_srgb.value));
		if (srgb.value == nullptr || ClearException(env)) return fail_color_space();
		env->SetObjectField(bitmap_options.value, color_space_field, srgb.value);
		if (ClearException(env)) return fail_color_space();
	}
	env->SetBooleanField(bitmap_options.value, just_bounds_field, JNI_FALSE);
	LocalRef<jobject> bitmap(env, env->CallStaticObjectMethod(
		factory_class.value, decode_method, byte_array.value, 0, byte_length,
		bitmap_options.value));
	if (ClearException(env) || bitmap.value == nullptr) {
		ClearException(env);
		*error = "the image could not be decoded";
		return false;
	}
	byte_array.Reset();
	options_class.Reset();
	config_class.Reset();
	argb_config.Reset();
	jclass bitmap_class_raw = env->GetObjectClass(bitmap.value);
	if (ClearException(env) || bitmap_class_raw == nullptr) {
		ClearException(env);
		*error = "the image could not be decoded";
		return false;
	}
	LocalRef<jclass> bitmap_class(env, bitmap_class_raw);
	const auto bitmap_method = [&](const char* name, const char* signature) -> jmethodID {
		jmethodID id = env->GetMethodID(bitmap_class.value, name, signature);
		if (id == nullptr || ClearException(env)) {
			ClearException(env);
			return nullptr;
		}
		return id;
	};
	jmethodID width_method = bitmap_method("getWidth", "()I");
	jmethodID height_method = bitmap_method("getHeight", "()I");
	jmethodID pixels_method = bitmap_method("getPixels", "([IIIIIII)V");
	jmethodID recycle_method = bitmap_method("recycle", "()V");
	if (width_method == nullptr || height_method == nullptr || pixels_method == nullptr ||
		recycle_method == nullptr) {
		*error = "the image could not be decoded";
		return false;
	}
	const jint width = env->CallIntMethod(bitmap.value, width_method);
	const jint height = env->CallIntMethod(bitmap.value, height_method);
	if (ClearException(env) || width != source_width || height != source_height) {
		ClearException(env);
		*error = "the image decoder changed the image size";
		return false;
	}
	const size_t row_count = static_cast<size_t>(height);
	const size_t row_width = static_cast<size_t>(width);
	const size_t count = row_count * row_width;
	std::vector<uint8_t> rgba(count * 4);
	constexpr size_t kBandPixels = 8192;
	const size_t rows_per_band = row_width >= kBandPixels ? 1 : kBandPixels / row_width;
	const size_t band_pixels = rows_per_band * row_width;
	LocalRef<jintArray> row_argb(env, env->NewIntArray(static_cast<jsize>(band_pixels)));
	if (row_argb.value == nullptr || ClearException(env)) {
		ClearException(env);
		*error = "cannot allocate the image pixels";
		return false;
	}
	constexpr size_t kChunk = 8192;
	jint chunk[kChunk];
	for (size_t y = 0; y < row_count; y += rows_per_band) {
		const size_t rows = std::min(rows_per_band, row_count - y);
		const size_t pixels = rows * row_width;
		env->CallVoidMethod(
			bitmap.value, pixels_method, row_argb.value, 0, width, 0,
			static_cast<jint>(y), width, static_cast<jint>(rows));
		if (ClearException(env)) {
			*error = "the image could not be decoded";
			return false;
		}
		for (size_t at = 0; at < pixels; at += kChunk) {
			const size_t take = std::min(kChunk, pixels - at);
			env->GetIntArrayRegion(
				row_argb.value, static_cast<jsize>(at), static_cast<jsize>(take), chunk);
			if (ClearException(env)) {
				*error = "the image could not be decoded";
				return false;
			}
			for (size_t i = 0; i < take; i++) {
				const uint32_t color = static_cast<uint32_t>(chunk[i]);
				const size_t out_at = (y * row_width + at + i) * 4;
				rgba[out_at] = static_cast<uint8_t>((color >> 16) & 0xff);
				rgba[out_at + 1] = static_cast<uint8_t>((color >> 8) & 0xff);
				rgba[out_at + 2] = static_cast<uint8_t>(color & 0xff);
				rgba[out_at + 3] = static_cast<uint8_t>((color >> 24) & 0xff);
			}
		}
	}
	row_argb.Reset();
	env->CallVoidMethod(bitmap.value, recycle_method);
	ClearException(env);
	bitmap.Reset();
	bitmap_class.Reset();
	return ApplyImageDecodeOptions(
		static_cast<uint32_t>(width), static_cast<uint32_t>(height), std::move(rgba),
		orientation, options, out, error);
}
} // namespace

void AndroidPlatform::DecodeImage(
	std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) {
	if (!done) return;
	std::string size_error;
	if (!ValidateImageInputSize(bytes.size(), &size_error)) {
		done(false, DecodedImage{}, size_error);
		return;
	}
	JavaVM* vm = vm_;
	const uint64_t input_bytes = bytes.size();
	ImageDecodeCallback busy_done = done;
	if (!decode_pool_.Submit(
			input_bytes,
			[this, vm, bytes = std::move(bytes), options, done = std::move(done)]() mutable {
				DecodedImage image;
				std::string error;
				bool ok = false;
				JNIEnv* env = nullptr;
				bool attached = false;
				if (vm == nullptr) {
					error = "the Android JVM is not available";
				} else if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
					if (vm->AttachCurrentThread(&env, nullptr) == JNI_OK) attached = true;
					else error = "cannot attach to the Android JVM";
				}
				if (env != nullptr) {
					try {
						ok = DecodeWithAndroid(
							env, std::move(bytes), options, &decode_pool_, &image, &error);
					} catch (const std::exception& failure) {
						ok = false;
						error = std::string("image decoding failed: ") + failure.what();
					} catch (...) {
						ok = false;
						error = "image decoding failed";
					}
				}
				if (attached) vm->DetachCurrentThread();
				done(ok, std::move(image), std::move(error));
			})) {
		busy_done(false, DecodedImage{}, kImageDecodeBusyError);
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
	return audio_.Start(spec, std::move(callback), error);
}

void AndroidPlatform::StopAudio() { audio_.Stop(); }

AudioOutputState AndroidPlatform::AudioState() { return audio_.State(); }

bool AndroidPlatform::DecodeAudio(
	const std::vector<uint8_t>& bytes, const std::atomic<bool>& cancelled, DecodedAudio* output,
	std::string* error) {
	return DecodeAudioWithCodec(bytes, cancelled, output, error);
}

void AndroidPlatform::Pause() {
	if (paused_.exchange(true, std::memory_order_acq_rel)) return;
	lifecycle_hidden_.store(true, std::memory_order_release);
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		frame_requested_ = false;
		if (frame_posted_) frame_posted_stale_ = true;
	}
	FrameClock::Shared().Wake();
}

void AndroidPlatform::Resume() {
	if (!paused_.exchange(false, std::memory_order_acq_rel)) return;
	lifecycle_hidden_.store(false, std::memory_order_release);
	FrameClock::Shared().Wake();
}

bool AndroidPlatform::paused() const {
	return paused_.load(std::memory_order_acquire);
}

void AndroidPlatform::SetDeviceInfo(const DeviceFacts& facts) {
	device_info_ = facts;
}

void AndroidPlatform::SetShaderStorage(webgpu::ShaderStoreSettings settings) {
	shader_storage_ = std::move(settings);
	shader_storage_.library = NULL3D_DAWN_HASH;
	shader_storage_.log = [](const std::string& line) {
		__android_log_write(ANDROID_LOG_INFO, kLogTag, line.c_str());
	};
}

DeviceFacts AndroidPlatform::DeviceInfo() const {
	return device_info_;
}

} // namespace null3d::host
