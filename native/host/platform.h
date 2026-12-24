#pragma once

#include "audio_decode.h"
#include "webgpu/shader_store.h"
#include "window_gate.h"

#include <webgpu/webgpu.h>

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace null3d::host {

enum class SurfaceFormat : uint8_t {
	Rgba8Unorm,
	Rgba8UnormSrgb,
	Bgra8Unorm,
	Bgra8UnormSrgb,
	Rgba16Float,
	Rgb10a2Unorm,
};

enum class AlphaMode : uint8_t {
	Opaque,
	Premultiplied,
	Unpremultiplied,
};

struct SurfaceCapabilities {
	// Formats in the platform's preferred order. The host picks the first one offered.
	std::vector<SurfaceFormat> formats;
	bool supports_transparent = false;
};

struct SurfaceConfiguration {
	uint32_t width = 0;
	uint32_t height = 0;
	SurfaceFormat format = SurfaceFormat::Rgba8Unorm;
	AlphaMode alpha_mode = AlphaMode::Opaque;
};

struct SurfaceSelection {
	bool ok = false;
	SurfaceConfiguration configuration{};
	std::string error{};
};

// An opaque window handle for a future graphics backend binding. The platform owns it and keeps it
// valid until ReleaseSurface, a replacement surface on Android, or platform destruction.
enum class SurfaceHandleKind : uint8_t {
	None,
	NativeWindow,
};

struct SurfaceHandle {
	SurfaceHandleKind kind = SurfaceHandleKind::None;
	void* pointer = nullptr;
};

// Chooses a surface format and alpha mode from what the platform offers.
SurfaceSelection ChooseSurfaceConfiguration(
	const SurfaceCapabilities& capabilities, uint32_t width, uint32_t height, bool transparent);

enum class ThermalState : uint8_t {
	Nominal,
	Fair,
	Serious,
	Critical,
};

// Input event kinds and fields match the engine's control block (packages/engine/src/shared/control.ts).
enum class InputEventType : uint32_t {
	PointerMove = 1,
	PointerDown = 2,
	PointerUp = 3,
	KeyDown = 4,
	KeyUp = 5,
	Wheel = 6,
	GamepadButton = 7,
	GamepadAxis = 8,
	PointerLeave = 9,
	PointerLock = 10,
};

enum class PointerKind : uint8_t { Mouse, Pen, Touch };

struct PointerFields {
	float movement_x = 0;
	float movement_y = 0;
	uint32_t button = 0;
	uint32_t buttons = 0;
	PointerKind kind = PointerKind::Mouse;
	bool primary = false;
	uint32_t modifiers = 0;
};

// One queued input event. The producer supplies the fields of its kind; the queue assigns the
// sequence number. The host pairs events with the presented frame when JavaScript writes them into
// the control ring.
struct InputEvent {
	InputEventType type = InputEventType::PointerMove;
	uint64_t sequence = 0;
	float x = 0;
	float y = 0;
	uint32_t pointer_id = 0;
	PointerFields pointer{};
	std::string key;
	bool key_repeat = false;
	bool locked = false;
	float wheel_x = 0;
	float wheel_y = 0;
	uint32_t gamepad_slot = 0;
	uint32_t gamepad_button = 0;
	float gamepad_axis = 0;
	// True for the centered axis values sent on a pad release or disconnect, which stay discrete.
	bool gamepad_release = false;
};

struct GamepadReading {
	uint32_t slot = 0;
	bool connected = false;
	float buttons[17] = {};
	float axes[4] = {};
};

struct ViewInfo {
	uint32_t serial = 0;
	uint32_t view_token = 0;
	double width = 0;
	double height = 0;
	double pixel_ratio = 1;
	struct {
		double top = 0;
		double right = 0;
		double bottom = 0;
		double left = 0;
	} insets{};
	bool landscape = false;
	bool visible = false;
	bool focused = false;
};

enum class LifecycleEvent : uint8_t {
	Hidden,
	Shown,
	SurfaceLost,
	SurfaceRestored,
	MemoryWarning,
	FocusLost,
	FocusGained,
	Closing,
};

struct UiCounters {
	uint64_t label_crossing_hidden = 0;
	uint64_t label_stale_dropped = 0;
};

struct LabelBindCommand {
	uint32_t view_token = 0;
	uint32_t handle = 0;
	uint32_t binding_epoch = 0;
	enum class Op : uint8_t { Bind, Unbind, Detach } op = Op::Bind;
	std::string id;
};

struct LabelFrame {
	uint32_t view_token = 0;
	uint32_t binding_epoch = 0;
	uint32_t presented_frame = 0;
	std::vector<uint8_t> bytes;
};

using PointerLockCallback = std::function<void(bool ok, const std::string& error)>;

struct NetworkRequest {
	uint64_t id = 0;
	std::string method;
	std::string url;
	std::vector<std::pair<std::string, std::string>> headers;
	bool has_body = false;
	std::vector<uint8_t> body;
	bool follow_redirects = true;
};

inline constexpr uint64_t kMaxNetworkBodyBytes = 64ull * 1024ull * 1024ull;
inline constexpr uint64_t kMaxNetworkRequestBodyBytes = kMaxNetworkBodyBytes;

struct NetworkResult {
	bool ok = false;
	bool cancelled = false;
	bool redirected = false;
	uint32_t status = 0;
	std::string status_text;
	std::string final_url;
	std::vector<std::pair<std::string, std::string>> headers;
	std::vector<uint8_t> body;
	std::string error;
};

using NetworkCallback = std::function<void(NetworkResult)>;

// Facts about the device that the JavaScript host reports to the page code.
struct DeviceFacts {
	std::string user_agent = "null3D";
	uint32_t hardware_concurrency = 1;
	bool has_device_memory = false;
	double device_memory_gb = 0;
	double device_pixel_ratio = 1;
	// The whole screen in CSS pixels, as a page's `screen` gives it. The engine tells a phone from a
	// tablet by the shorter edge.
	uint32_t screen_width = 0;
	uint32_t screen_height = 0;
	std::string location_href = "https://appassets.androidplatform.net/";
	bool cross_origin_isolated = true;
	// Optional media query facts. Their defaults make the matching queries false/light.
	bool pointer_coarse = false;
	bool prefers_reduced_motion = false;
	std::string color_scheme = "light";
};

enum class PremultiplyAlpha : uint8_t {
	None,
	Premultiply,
};

enum class ColorSpaceConversion : uint8_t {
	None,
	Default,
};

enum class ImageOrientation : uint8_t {
	FromImage,
	FlipY,
};

enum class ResizeQuality : uint8_t {
	Low,
	Medium,
	High,
};

struct ImageDecodeOptions {
	PremultiplyAlpha premultiply_alpha = PremultiplyAlpha::None;
	ColorSpaceConversion color_space_conversion = ColorSpaceConversion::Default;
	ImageOrientation image_orientation = ImageOrientation::FromImage;
	// A zero side keeps the decoded image's size on that axis.
	uint32_t resize_width = 0;
	uint32_t resize_height = 0;
	ResizeQuality resize_quality = ResizeQuality::Low;
};

struct DecodedImage {
	enum class Format : uint8_t {
		Rgba8Unorm,
		Rgba8UnormSrgb,
		Bgra8Unorm,
	};
	uint32_t width = 0;
	uint32_t height = 0;
	Format format = Format::Rgba8Unorm;
	std::vector<uint8_t> pixels;
};

// Called when decoding ends. It may run on a thread other than the JavaScript thread.
using ImageDecodeCallback =
	std::function<void(bool ok, DecodedImage image, std::string error)>;

struct AudioSpec {
	uint32_t sample_rate = 48000;
	uint32_t channels = 2;
};

// Fills `frames` stereo samples as interleaved floats on the platform's audio thread. Returns false
// when the sound has ended for now, so the platform stops its output after these samples.
using AudioCallback = std::function<bool(float* samples, size_t frames)>;

// How the audio output stands since its last start.
struct AudioOutputState {
	// The output ended by itself, as when the user unplugs the headphones, and a new start reopens it.
	bool lost = false;
	// The times that the output ran out of samples, over every start of this platform.
	uint64_t underruns = 0;
};

// The services that each native platform gives the shared host. The host calls every method from
// its own threads: the main JavaScript event loop, worker JavaScript loops, job and helper threads,
// and the platform's thread. An implementation must therefore make every method safe to call from
// any host thread, including concurrent calls, unless its comment names a narrower rule. Callbacks
// such as the frame callback and decode completion may also run on any thread. The interface and
// its implementations hold no call into another platform's own API.
class Platform {
public:
	virtual ~Platform() = default;

	// A monotonic clock in milliseconds that never goes back. Any thread may call it.
	virtual double NowMs() const = 0;
	// A message for the developer, as UTF-8 bytes. Any thread may call it.
	virtual void Log(const char* bytes, size_t length) = 0;
	// A fault of the host, marked in the log like an error of the page. A check of a run refuses the
	// mark, so a refusal that belongs to normal use, such as one of a paused app, goes to Log.
	void LogFault(std::string_view message) {
		const std::string line = "[error] " + std::string(message);
		Log(line.data(), line.size());
	}

	// Surface: choose a configuration, apply it, reconfigure it after a resize or resume, or release it.
	virtual SurfaceCapabilities SurfaceOffers() const = 0;
	virtual bool ConfigureSurface(const SurfaceConfiguration& config, std::string* error) = 0;
	virtual void ReleaseSurface() = 0;
	virtual bool CurrentSurface(SurfaceConfiguration* config) const = 0;
	virtual SurfaceHandle NativeSurfaceHandle() const { return {}; }
	// True when the platform drives a native window surface instead of an offscreen canvas.
	virtual bool HasWindowSurface() const { return false; }
	// Changes when the native surface is replaced or released, so cached graphics surfaces can be
	// rebuilt. Attaching the same window again keeps it. Any thread may call it.
	virtual uint64_t SurfaceGeneration() const { return 0; }
	// Keeps the window of this generation in place for one graphics call that uses it. The entry is
	// empty when the window changed, or when the platform has no window.
	virtual WindowGate::Entry EnterWindow(uint64_t generation) {
		(void)generation;
		return {};
	}
	// True when the system frees a window's images as soon as a new configuration replaces them, even
	// while the GPU still draws to them. The host then waits for the GPU first.
	virtual bool FreesWindowImagesInUse() const { return false; }
	// Graphics: creates the Dawn surface for the platform's current native surface, or null when
	// the platform has no window (the headless host) or no surface is attached. The caller owns
	// the returned surface and releases it.
	virtual WGPUSurface CreateDawnSurface(WGPUInstance instance) {
		(void)instance;
		return nullptr;
	}

	// Where compiled shaders stay between the starts of the app. The log function must outlive this
	// platform, because the store lives as long as the process. Without a folder nothing is kept.
	virtual webgpu::ShaderStoreSettings ShaderStorage() const { return {}; }

	// Where the page's local and session notes stay between starts. Without a folder the host keeps
	// none and the engine's storage service reports it unavailable.
	virtual std::string StorageFolder() const { return {}; }

	// Frame clock: draw at the display's rate, pause it with lifecycle, and report thermal state.
	virtual double DisplayIntervalMs() const = 0;
	virtual ThermalState Thermal() const = 0;
	virtual void SetFrameCallback(std::function<void(double time_ms)> callback) = 0;
	virtual void RequestFrame() = 0;
	virtual bool frame_clock_paused() const = 0;

	// Input: returns the next queued event, or false when none is queued.
	virtual bool PollInput(InputEvent* event) = 0;

	// Assets: read a file by its web-style path, or a byte range of it for streamed reads.
	virtual bool ReadAsset(
		const std::string& path, std::vector<uint8_t>* bytes, std::string* error) = 0;
	virtual bool ReadAssetRange(
		const std::string& path, uint64_t offset, uint64_t length, std::vector<uint8_t>* bytes,
		std::string* error) = 0;

	// Image decode: decode image bytes with the given options away from the JavaScript thread when a
	// decoder exists, then call done. A platform without a decoder may call done inline with an error.
	virtual void DecodeImage(
		std::vector<uint8_t> bytes, ImageDecodeOptions options, ImageDecodeCallback done) = 0;

	// Helper thread: runs entry on a new thread. Returns a joinable thread, or a non-joinable thread
	// and sets error.
	virtual std::thread StartHelperThread(std::function<void()> entry, std::string* error) = 0;

	// Audio: starts the output and its callback, or reports why it cannot. One output runs at a time.
	virtual bool StartAudio(
		const AudioSpec& spec, AudioCallback callback, std::string* error) = 0;
	// Ends the output. The callback runs no more once this returns.
	virtual void StopAudio() = 0;
	virtual AudioOutputState AudioState() { return {}; }

	// Audio decode: decodes a sound file at its own rate and channels. The shared host reads WAV
	// files itself and asks for every other format, on a thread of its own. A decode ends early, with
	// an error, once `cancelled` is true. A platform without a decoder reports an error.
	virtual bool DecodeAudio(
		const std::vector<uint8_t>& bytes, const std::atomic<bool>& cancelled,
		DecodedAudio* output, std::string* error) {
		(void)bytes;
		(void)cancelled;
		(void)output;
		if (error != nullptr) *error = "this platform has no audio decoder";
		return false;
	}

	// Lifecycle: pause stops the frame clock; the core keeps its memory. A platform with a native
	// window keeps it through a pause, until the system takes the window back.
	virtual void Pause() = 0;
	virtual void Resume() = 0;
	virtual bool paused() const = 0;

	// Device facts for the JavaScript host, such as the user agent, screen size and app address.
	virtual DeviceFacts DeviceInfo() const = 0;

	// Input inbox wake and gamepad changes. Any thread may call the registered listener.
	virtual void SetInputNotify(std::function<void()> notify) { (void)notify; }
	virtual void SetGamepadChangeListener(std::function<void()> listener) { (void)listener; }

	// Pointer lock is asynchronous; the platform posts the result when the UI side settles it.
	// A default implementation may call done inline with a refusal; the host always posts the
	// result to the JavaScript loop before settling the promise.
	virtual void RequestPointerLock(
		bool locked, bool unadjusted_movement, PointerLockCallback done) {
		(void)locked;
		(void)unadjusted_movement;
		if (done) done(false, "pointer lock is not supported");
	}

	// Gamepad snapshot for slots 0..3.
	virtual void ReadGamepads(std::vector<GamepadReading>* out) {
		if (out != nullptr) out->clear();
	}

	// View and lifecycle facts. The neutral view has zero size, view_token 0 and is not visible.
	virtual ViewInfo View() const { return {}; }
	virtual void SetViewListener(std::function<void(const ViewInfo&)> listener) {
		(void)listener;
	}
	virtual void SetLifecycleListener(std::function<void(LifecycleEvent)> listener) {
		(void)listener;
	}
	// True while the view is hidden. The platform keeps this state before it calls the listener, so a
	// host that reads it after it has set its listener starts current.
	virtual bool LifecycleHidden() const = 0;
	// Clears platform state tied to the old script context when the host replaces it.
	virtual void OnScriptContextRestart() {}

	// Counters from the UI sink, readable from any thread for host ui.stats() and tests.
	virtual UiCounters UiStats() const { return {}; }

	// Host UI bridge. All calls are non-blocking and safe from any host thread.
	virtual void PostUiMessage(const std::string& name, const std::string& json) {
		(void)name;
		(void)json;
	}
	virtual void SetUiMessageListener(
		std::function<void(uint32_t view_token, const std::string& name, const std::string& json)>
			listener) {
		(void)listener;
	}
	virtual void SetLabelBindListener(std::function<bool(const LabelBindCommand&)> listener) {
		(void)listener;
	}
	virtual void PostLabelFrame(LabelFrame frame) { (void)frame; }
	virtual void ClearUiBindings(uint32_t view_token) { (void)view_token; }
	virtual void ReportStartResult(uint32_t token, bool ok, const std::string& error) {
		(void)token;
		(void)ok;
		(void)error;
	}
	/** The running engine stopped: the failure's text, and whether the scene was too heavy for the GPU. */
	virtual void ReportSketchStopped(const std::string& failure, bool too_heavy) {
		(void)failure;
		(void)too_heavy;
	}

	/** The folders in which the app's saved games keep values and scratch part files. Empty keeps none. */
	struct SaveFolderPaths {
		std::string values;
		std::string scratch;
	};
	virtual SaveFolderPaths SaveFolders() const { return {}; }

	// Network. The platform performs the request asynchronously and calls done once on completion.
	// The default may call done inline with an unsupported error; the host posts it to the loop.
	virtual void Fetch(NetworkRequest request, NetworkCallback done) {
		(void)request;
		if (done) {
			NetworkResult result;
			result.error = "network is not supported";
			done(std::move(result));
		}
	}
	virtual void CancelNetwork(uint64_t id) { (void)id; }
};

} // namespace null3d::host
