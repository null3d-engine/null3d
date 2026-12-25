#pragma once

#include "image_decode.h"
#include "input_queue.h"
#include "platform.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <mutex>
#include <ostream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace null3d::host {

struct HeadlessPlatformOptions {
	// Folder that web-style asset paths resolve from. An empty value uses the current directory.
	// Paths below it reject `..` components; this test platform does not resolve symlinks.
	std::string asset_root;
	// Display refresh period in milliseconds.
	double display_interval_ms = 1000.0 / 60.0;
	// Formats in preference order, and whether a transparent surface is supported.
	std::vector<SurfaceFormat> surface_formats{
		SurfaceFormat::Rgba8Unorm,
		SurfaceFormat::Rgba16Float,
	};
	bool surface_transparent = true;
	// Where compiled shaders stay between two runs. Without a folder nothing is kept.
	webgpu::ShaderStoreSettings shader_storage;
	// Where the page's local and session notes stay between hosts. Without a folder they are absent.
	std::string storage_folder;
	// Where saved games keep values and scratch files. Without folders they are absent.
	std::string save_values_folder;
	std::string save_scratch_folder;
	// Stream that Log writes to, or null for the standard error stream. It must outlive the platform.
	std::ostream* log_stream = nullptr;
	// Facts that the device facts hook reports; a zero hardware count uses the machine's count.
	DeviceFacts device_info{
		"null3D/headless",
		0,
		false,
		0,
		1.0,
		1280,
		720,
		"https://appassets.androidplatform.net/",
		true,
		false,
		false,
		"light",
	};
	// Image decoder for tests, which receives the bytes and options. Without it, decodeImage
	// uses ImageIO through the decoder pool.
	std::function<void(std::vector<uint8_t>, ImageDecodeOptions, ImageDecodeCallback)>
		decode_image;
	// Takes the app's sound in time with the clock and plays it nowhere. Without it, the host reports
	// that it has no audio output.
	bool silent_audio = false;
	// Total bytes that the image decode pool may hold across queued inputs and active decodes.
	uint64_t image_decode_bytes = kMaxImageDecodeBytes;
	// Tests: refuse to start helper threads, to exercise a main loop whose thread never starts.
	bool refuse_helper_threads = false;
};

// A windowless platform for CI and headless tests: no native window, surface, or audio output.
class HeadlessPlatform final : public Platform {
public:
	explicit HeadlessPlatform(HeadlessPlatformOptions options = {});
	~HeadlessPlatform() override;

	HeadlessPlatform(const HeadlessPlatform&) = delete;
	HeadlessPlatform& operator=(const HeadlessPlatform&) = delete;

	double NowMs() const override;
	void Log(const char* bytes, size_t length) override;

	webgpu::ShaderStoreSettings ShaderStorage() const override { return options_.shader_storage; }
	std::string StorageFolder() const override { return options_.storage_folder; }
	SaveFolderPaths SaveFolders() const override {
		return {options_.save_values_folder, options_.save_scratch_folder};
	}
	SurfaceCapabilities SurfaceOffers() const override;
	bool ConfigureSurface(const SurfaceConfiguration& config, std::string* error) override;
	void ReleaseSurface() override;
	bool CurrentSurface(SurfaceConfiguration* config) const override;
	uint64_t SurfaceGeneration() const override {
		return surface_generation_.load(std::memory_order_acquire);
	}

	double DisplayIntervalMs() const override;
	ThermalState Thermal() const override;
	void SetFrameCallback(std::function<void(double time_ms)> callback) override;
	void RequestFrame() override;
	bool frame_clock_paused() const override;

	bool PollInput(InputEvent* event) override;
	void SetInputNotify(std::function<void()> notify) override;

	bool ReadAsset(
		const std::string& path, std::vector<uint8_t>* bytes, std::string* error) override;
	bool ReadAssetRange(
		const std::string& path, uint64_t offset, uint64_t length, std::vector<uint8_t>* bytes,
		std::string* error) override;

	void DecodeImage(
		std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) override;
	/** Decodes with ImageIO and CoreGraphics through the decoder pool. */
	void DecodeImageWithImageIO(
		std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done);
	std::thread StartHelperThread(std::function<void()> entry, std::string* error) override;

	bool StartAudio(
		const AudioSpec& spec, AudioCallback callback, std::string* error) override;
	void StopAudio() override;
	AudioOutputState AudioState() override;
	// Test helper: ends the output as an unplugged device does.
	void LoseAudio() { audio_lost_.store(true, std::memory_order_release); }
	// Test helper: the largest sample that an output took, over the platform's life.
	float AudioPeak() const { return audio_peak_.load(std::memory_order_acquire); }
	// Test helper: the outputs that started, over the platform's life.
	uint32_t AudioStarts() const { return audio_starts_.load(std::memory_order_acquire); }

	void Pause() override;
	void Resume() override;
	bool paused() const override;

	DeviceFacts DeviceInfo() const override;

	ViewInfo View() const override;
	void SetViewListener(std::function<void(const ViewInfo&)> listener) override;
	void SetLifecycleListener(std::function<void(LifecycleEvent)> listener) override;
	bool LifecycleHidden() const override { return lifecycle_hidden_.load(std::memory_order_acquire); }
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

	// Test helpers: stores a view snapshot and notifies the listener, or emits a lifecycle event.
	void SetViewInfo(const ViewInfo& info);
	void EmitLifecycle(LifecycleEvent event);
	// Test helpers: the UI bridge and its recorded platform-side calls.
	void EmitUiMessage(const std::string& name, const std::string& json);
	void EmitUiMessage(uint32_t view_token, const std::string& name, const std::string& json);
	bool EmitLabelBind(LabelBindCommand command);
	void SetUiCounters(UiCounters counters);
	std::vector<std::pair<std::string, std::string>> PostedUiMessages() const;
	std::vector<LabelFrame> PostedLabelFrames() const;
	std::vector<uint32_t> ClearedUiBindings() const;
	uint32_t SketchStoppedCount() const;
	struct StoppedReport {
		std::string failure;
		bool tooHeavy = false;
	};
	std::vector<StoppedReport> StoppedReports() const;
	struct StartResult {
		uint32_t token = 0;
		bool ok = false;
		std::string error;
	};
	std::vector<StartResult> StartResults() const;
	// Test helper: delivers one lifecycle event as soon as a listener is installed.
	void SetLifecycleOnListen(LifecycleEvent event);
	// Test helper: queues an input event and wakes the input notify listener.
	void PushInput(const InputEvent& event) { input_queue_.Push(event); }
	InputQueue::Stats InputStats() const { return input_queue_.stats(); }
	// Test helper: allows or refuses pointer lock requests.
	void SetPointerLockAllowed(bool allowed);
	// Test helper: receives each line written through Log.
	void SetLogLineHandler(std::function<void(const std::string&)> handler);
	// Test helpers: stores gamepad readings and wakes the gamepad change listener.
	void SetGamepads(std::vector<GamepadReading> pads);
	void EmitGamepadsChanged();

	void RequestPointerLock(
		bool locked, bool unadjusted_movement, PointerLockCallback done) override;
	void ReadGamepads(std::vector<GamepadReading>* out) override;
	void SetGamepadChangeListener(std::function<void()> listener) override;

	// Test helpers: fake network services. Without a fetch handler, Fetch reports unsupported.
	using NetworkFetchHandler = std::function<void(NetworkRequest, NetworkCallback)>;
	using NetworkCancelHandler = std::function<void(uint64_t)>;
	void SetNetworkFetchHandler(NetworkFetchHandler handler);
	void SetNetworkCancelHandler(NetworkCancelHandler handler);
	void Fetch(NetworkRequest request, NetworkCallback done) override;
	void CancelNetwork(uint64_t id) override;

	uint32_t surface_configure_count() const {
		return surface_configure_count_.load(std::memory_order_relaxed);
	}

private:
	void FrameLoop();
	void StopFrameLoop();

	HeadlessPlatformOptions options_;
	ImageDecodePool decode_pool_;
	const std::chrono::steady_clock::time_point start_;
	std::atomic<bool> paused_{false};

	mutable std::mutex surface_mutex_;
	SurfaceConfiguration surface_{};
	bool surface_configured_ = false;
	std::atomic<uint32_t> surface_configure_count_{0};
	std::atomic<uint64_t> surface_generation_{0};

	mutable std::mutex log_mutex_;
	std::function<void(const std::string&)> log_line_handler_;

	mutable std::mutex clock_mutex_;
	std::condition_variable clock_cv_;
	bool stopping_ = false;
	bool frame_requested_ = false;
	std::function<void(double time_ms)> frame_callback_;
	std::chrono::steady_clock::time_point next_tick_;
	std::thread clock_thread_;

	std::thread audio_thread_;
	std::atomic<bool> audio_stops_{false};
	std::atomic<bool> audio_lost_{false};
	std::atomic<uint32_t> audio_starts_{0};
	std::atomic<float> audio_peak_{0};

	mutable std::mutex view_mutex_;
	ViewInfo view_info_;
	std::function<void(const ViewInfo&)> view_listener_;
	std::function<void(LifecycleEvent)> lifecycle_listener_;
	std::atomic<bool> lifecycle_hidden_{false};
	bool has_lifecycle_on_listen_ = false;
	LifecycleEvent lifecycle_on_listen_ = LifecycleEvent::Hidden;
	InputQueue input_queue_;
	mutable std::mutex input_control_mutex_;
	bool pointer_lock_allowed_ = false;
	std::vector<GamepadReading> gamepads_;
	std::function<void()> gamepad_listener_;
	mutable std::mutex network_mutex_;
	NetworkFetchHandler network_fetch_handler_;
	NetworkCancelHandler network_cancel_handler_;
	mutable std::mutex ui_mutex_;
	std::function<void(uint32_t, const std::string&, const std::string&)> ui_message_listener_;
	std::function<bool(const LabelBindCommand&)> label_bind_listener_;
	std::vector<std::pair<std::string, std::string>> posted_ui_messages_;
	std::vector<LabelFrame> posted_label_frames_;
	std::vector<uint32_t> cleared_ui_bindings_;
	std::vector<StartResult> start_results_;
	std::vector<StoppedReport> sketch_stopped_reports_;
	UiCounters ui_counters_;
};

} // namespace null3d::host
