#pragma once

#include "android_audio.h"
#include "image_decode.h"
#include "input_queue.h"
#include "platform.h"

#include <jni.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>

struct AAssetManager;
struct ANativeWindow;

namespace null3d::host {

// The Android platform services for the shared host. It uses Android's native window, asset manager,
// Choreographer and thermal APIs, and keeps all Android calls out of native/host.
class AndroidPlatform final : public Platform {
public:
	explicit AndroidPlatform(
		AAssetManager* assets, JavaVM* vm = nullptr, std::string asset_directory = {});
	~AndroidPlatform() override;

	AndroidPlatform(const AndroidPlatform&) = delete;
	AndroidPlatform& operator=(const AndroidPlatform&) = delete;

	// Takes ownership of one acquired ANativeWindow reference. A null window detaches the surface,
	// and the window that is already attached changes nothing. After a detach returns, no graphics
	// call uses the old window.
	void AttachSurface(ANativeWindow* window);
	// Queues one input event for PollInput and wakes the input notify listener.
	void PushInput(const InputEvent& event) { input_queue_.Push(event); }
	InputQueue::Stats InputStats() const { return input_queue_.stats(); }
	std::function<void()> TakeInputNotify() { return input_queue_.TakeNotify(); }
	// Sets the device facts before the host starts.
	void SetDeviceInfo(const DeviceFacts& facts);
	// Sets where compiled shaders stay between the starts of the app, before the host starts.
	void SetShaderStorage(webgpu::ShaderStoreSettings settings);
	webgpu::ShaderStoreSettings ShaderStorage() const override { return shader_storage_; }
	// Sets where the page's local and session notes stay, before the host starts.
	void SetStorageFolder(std::string folder) { storage_folder_ = std::move(folder); }
	std::string StorageFolder() const override { return storage_folder_; }
	// Sets where the app's saved games keep values and scratch files, before the host starts.
	void SetSaveFolders(std::string values, std::string scratch) {
		save_values_folder_ = std::move(values);
		save_scratch_folder_ = std::move(scratch);
	}
	SaveFolderPaths SaveFolders() const override {
		return {save_values_folder_, save_scratch_folder_};
	}
	// View metrics from the attached scene view, in CSS pixels.
	void SetViewMetrics(
		uint32_t view_token, double width, double height, double pixel_ratio, double inset_top,
		double inset_right, double inset_bottom, double inset_left, bool landscape, bool visible,
		bool focused);
	// Notifies lifecycle observers of an activity or surface change.
	void EmitLifecycle(LifecycleEvent event);
	// Sends a pointer capture request to the Java view bridge and returns false if it was not posted.
	using PointerLockRequestHandler =
		std::function<bool(bool locked, bool unadjusted_movement, uint64_t request_id)>;
	void SetPointerLockHandler(PointerLockRequestHandler handler);
	void FinishPointerLock(uint64_t request_id, bool ok, const std::string& error);
	void OnScriptContextRestart() override;
	void RequestPointerLock(
		bool locked, bool unadjusted_movement, PointerLockCallback done) override;
	// Stores one gamepad slot reading and notifies observers when asked.
	void SetGamepad(const GamepadReading& pad);
	void EmitGamepadsChanged();

	double NowMs() const override;
	void Log(const char* bytes, size_t length) override;

	SurfaceCapabilities SurfaceOffers() const override;
	bool ConfigureSurface(const SurfaceConfiguration& config, std::string* error) override;
	void ReleaseSurface() override;
	bool CurrentSurface(SurfaceConfiguration* config) const override;
	SurfaceHandle NativeSurfaceHandle() const override;
	bool HasWindowSurface() const override { return true; }
	uint64_t SurfaceGeneration() const override;
	WindowGate::Entry EnterWindow(uint64_t generation) override;
	bool FreesWindowImagesInUse() const override;
	WGPUSurface CreateDawnSurface(WGPUInstance instance) override;

	double DisplayIntervalMs() const override;
	ThermalState Thermal() const override;
	void SetFrameCallback(std::function<void(double time_ms)> callback) override;
	void RequestFrame() override;
	bool frame_clock_paused() const override;
	bool frame_posted() const;

	bool PollInput(InputEvent* event) override;
	void SetInputNotify(std::function<void()> notify) override;

	bool ReadAsset(
		const std::string& path, std::vector<uint8_t>* bytes, std::string* error) override;
	bool ReadAssetRange(
		const std::string& path, uint64_t offset, uint64_t length, std::vector<uint8_t>* bytes,
		std::string* error) override;

	void DecodeImage(
		std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) override;
	std::thread StartHelperThread(std::function<void()> entry, std::string* error) override;

	bool StartAudio(
		const AudioSpec& spec, AudioCallback callback, std::string* error) override;
	void StopAudio() override;
	AudioOutputState AudioState() override;
	bool DecodeAudio(
		const std::vector<uint8_t>& bytes, const std::atomic<bool>& cancelled,
		DecodedAudio* output, std::string* error) override;

	void Pause() override;
	void Resume() override;
	bool paused() const override;

	DeviceFacts DeviceInfo() const override;

	ViewInfo View() const override;
	void SetViewListener(std::function<void(const ViewInfo&)> listener) override;
	void SetLifecycleListener(std::function<void(LifecycleEvent)> listener) override;
	bool LifecycleHidden() const override { return lifecycle_hidden_.load(std::memory_order_acquire); }
	void ReadGamepads(std::vector<GamepadReading>* out) override;
	void SetGamepadChangeListener(std::function<void()> listener) override;
	// Network requests run through the Java network worker. The start handler returns false when it
	// could not hand the request to Java.
	using NetworkStartHandler = std::function<bool(const NetworkRequest&)>;
	using NetworkCancelHandler = std::function<void(uint64_t)>;
	void SetNetworkBridge(NetworkStartHandler start, NetworkCancelHandler cancel);
	void CompleteNetwork(uint64_t id, NetworkResult result);
	void Fetch(NetworkRequest request, NetworkCallback done) override;
	void CancelNetwork(uint64_t id) override;
	UiCounters UiStats() const override;
	void PostUiMessage(const std::string& name, const std::string& json) override;
	void SetUiMessageListener(
		std::function<void(uint32_t view_token, const std::string& name, const std::string& json)>
			listener) override;
	void SetLabelBindListener(std::function<bool(const LabelBindCommand&)> listener) override;
	void PostLabelFrame(LabelFrame frame) override;
	void ClearUiBindings(uint32_t view_token) override;
	void ReportStartResult(uint32_t token, bool ok, const std::string& error) override;
	void ReportSketchStopped(const std::string& failure, bool too_heavy) override;
	// JNI-side bridge callbacks for messages and labels going from JavaScript to the UI thread.
	using UiMessagePostHandler = std::function<void(const std::string&, const std::string&)>;
	using LabelFramePostHandler = std::function<void(LabelFrame)>;
	using ClearLabelsHandler = std::function<void(uint32_t)>;
	using StartResultHandler = std::function<void(uint32_t, bool, const std::string&)>;
	using SketchStoppedHandler = std::function<void(const std::string&, bool)>;
	void SetUiBridgeCallbacks(
		UiMessagePostHandler message, LabelFramePostHandler frame, ClearLabelsHandler clear);
	void SetStartResultHandler(StartResultHandler handler);
	void SetSketchStoppedHandler(SketchStoppedHandler handler);
	void ReceiveUiMessage(
		uint32_t view_token, const std::string& name, const std::string& json);
	bool ReceiveLabelBindCommand(const LabelBindCommand& command);
	void RecordLabelCrossingHidden(uint64_t count = 1);
	void RecordLabelStaleDropped(uint64_t count = 1);

private:
	bool TakeFrameRequest();
	void OnFrame(int64_t frame_time_nanos);
	bool ResolveAssetPath(
		const std::string& path, std::string* resolved, std::string* error) const;

	AAssetManager* assets_ = nullptr;
	JavaVM* vm_ = nullptr;
	std::string asset_directory_;
	ImageDecodePool decode_pool_;
	AndroidAudioOutput audio_;
	const std::chrono::steady_clock::time_point start_;

	// Takes ownership of the window reference, and releases the one that it replaces.
	void ReplaceWindow(ANativeWindow* window);

	WindowGate window_gate_;
	mutable std::mutex surface_mutex_;
	ANativeWindow* surface_window_ = nullptr;
	SurfaceConfiguration surface_{};
	bool surface_configured_ = false;

	std::atomic<bool> paused_{false};
	std::atomic<double> display_interval_ms_{1000.0 / 60.0};
	uint64_t frame_clock_id_ = 0;
	mutable std::mutex frame_mutex_;
	std::function<void(double time_ms)> frame_callback_;
	bool frame_requested_ = false;
	bool frame_posted_ = false;
	// Marked on pause so a callback posted before it is dropped after a later resume.
	bool frame_posted_stale_ = false;
	int64_t last_frame_nanos_ = 0;
	bool has_last_frame_ = false;

	InputQueue input_queue_;
	mutable std::mutex view_mutex_;
	ViewInfo view_info_;
	uint32_t view_serial_ = 0;
	bool has_view_info_ = false;
	std::function<void(const ViewInfo&)> view_listener_;
	std::mutex lifecycle_mutex_;
	std::function<void(LifecycleEvent)> lifecycle_listener_;
	std::atomic<bool> lifecycle_hidden_{false};
	mutable std::mutex gamepad_mutex_;
	std::vector<GamepadReading> gamepads_;
	std::function<void()> gamepad_listener_;
	mutable std::mutex pointer_lock_mutex_;
	PointerLockRequestHandler pointer_lock_handler_;
	uint64_t pointer_lock_handler_generation_ = 0;
	std::unordered_map<uint64_t, PointerLockCallback> pointer_lock_callbacks_;
	uint64_t next_pointer_lock_request_ = 1;

	using ThermalAcquireFn = void* (*)();
	using ThermalStatusFn = int (*)(void*);
	using ThermalReleaseFn = void (*)(void*);
	void* thermal_manager_ = nullptr;
	ThermalAcquireFn thermal_acquire_ = nullptr;
	ThermalStatusFn thermal_status_ = nullptr;
	ThermalReleaseFn thermal_release_ = nullptr;
	DeviceFacts device_info_;
	webgpu::ShaderStoreSettings shader_storage_;
	std::string storage_folder_;
	std::string save_values_folder_;
	std::string save_scratch_folder_;
	mutable std::mutex ui_mutex_;
	std::function<void(uint32_t, const std::string&, const std::string&)> ui_message_listener_;
	std::function<bool(const LabelBindCommand&)> label_bind_listener_;
	UiMessagePostHandler post_ui_message_handler_;
	LabelFramePostHandler post_label_frame_handler_;
	ClearLabelsHandler clear_labels_handler_;
	StartResultHandler start_result_handler_;
	SketchStoppedHandler sketch_stopped_handler_;
	mutable std::mutex network_mutex_;
	NetworkStartHandler network_start_handler_;
	NetworkCancelHandler network_cancel_handler_;
	std::unordered_map<uint64_t, NetworkCallback> network_callbacks_;
	std::atomic<uint64_t> label_crossing_hidden_{0};
	std::atomic<uint64_t> label_stale_dropped_{0};
};

} // namespace null3d::host
