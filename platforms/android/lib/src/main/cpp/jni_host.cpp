#include "android_platform.h"
#include "close_log.h"
#include "host.h"
#include "process_record.h"
#include "text.h"

#include <android/asset_manager_jni.h>
#include <android/log.h>
#include <android/native_window_jni.h>
#include <jni.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <limits>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {

#ifdef NULL3D_LABEL_TIMING
std::atomic<bool> g_label_frame_timing_enabled{false};
std::atomic<uint64_t> g_label_frame_timing_count{0};
std::atomic<int64_t> g_label_frame_timing_copy_total_ns{0};
std::atomic<int64_t> g_label_frame_timing_copy_max_ns{0};
std::atomic<int64_t> g_label_frame_timing_call_total_ns{0};
std::atomic<int64_t> g_label_frame_timing_call_max_ns{0};

int64_t ElapsedNanos(
	std::chrono::steady_clock::time_point start,
	std::chrono::steady_clock::time_point end) {
	return std::chrono::duration_cast<std::chrono::nanoseconds>(end - start).count();
}
#endif

struct AndroidHost {
	AAssetManager* assets = nullptr;
	// The log ends last, so it also times the end of the platform's threads.
	null3d::host::CloseLog close_log;
	null3d::host::AndroidPlatform platform;
	null3d::host::Host host;

	AndroidHost(AAssetManager* assets, JavaVM* vm, std::string asset_directory)
		: assets(assets),
		  close_log([](const std::string& line) {
			  __android_log_write(ANDROID_LOG_INFO, "null3d", line.c_str());
		  }),
		  platform(assets, vm, std::move(asset_directory)), host(platform, &close_log) {}
};

struct PointerLockBridge {
	JavaVM* vm = nullptr;
	jobject handler = nullptr;
	jmethodID method = nullptr;

	~PointerLockBridge() {
		if (handler == nullptr || vm == nullptr) return;
		JNIEnv* env = nullptr;
		bool attached = false;
		if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
			if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
			attached = true;
		}
		if (env != nullptr) {
			env->DeleteGlobalRef(handler);
			if (env->ExceptionCheck()) env->ExceptionClear();
		}
		if (attached) vm->DetachCurrentThread();
	}
};

bool RequestPointerLockOnJava(
	const std::shared_ptr<PointerLockBridge>& bridge, bool locked, bool unadjusted_movement,
	uint64_t request_id) {
	if (!bridge || bridge->vm == nullptr || bridge->handler == nullptr ||
		bridge->method == nullptr) {
		return false;
	}
	JNIEnv* env = nullptr;
	bool attached = false;
	if (bridge->vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
		if (bridge->vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return false;
		attached = true;
	}
	bool delivered = false;
	if (env != nullptr) {
		const jboolean result = env->CallBooleanMethod(
			bridge->handler, bridge->method, locked ? JNI_TRUE : JNI_FALSE,
			unadjusted_movement ? JNI_TRUE : JNI_FALSE,
			static_cast<jlong>(request_id));
		if (env->ExceptionCheck()) {
			env->ExceptionClear();
			delivered = false;
		} else {
			delivered = result == JNI_TRUE;
		}
	}
	if (attached) bridge->vm->DetachCurrentThread();
	return delivered;
}

jstring ToJava(JNIEnv* env, const std::string& text);
std::string FromJava(JNIEnv* env, jstring value);
void ThrowIllegalArgument(JNIEnv* env, const std::string& message);

struct NetworkBridge {
	JavaVM* vm = nullptr;
	jobject object = nullptr;
	jmethodID fetch = nullptr;
	jmethodID set_follow_redirects = nullptr;
	jmethodID cancel = nullptr;

	~NetworkBridge() {
		if (object == nullptr || vm == nullptr) return;
		JNIEnv* env = nullptr;
		bool attached = false;
		if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
			if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
			attached = true;
		}
		if (env != nullptr) {
			env->DeleteGlobalRef(object);
			if (env->ExceptionCheck()) env->ExceptionClear();
		}
		if (attached) vm->DetachCurrentThread();
	}
};

bool WithNetworkEnv(
	const std::shared_ptr<NetworkBridge>& bridge, const std::function<bool(JNIEnv*)>& work) {
	if (!bridge || bridge->vm == nullptr || bridge->object == nullptr) return false;
	JNIEnv* env = nullptr;
	bool attached = false;
	if (bridge->vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
		if (bridge->vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return false;
		attached = true;
	}
	bool ok = false;
	if (env != nullptr) {
		ok = work(env);
		if (env->ExceptionCheck()) {
			env->ExceptionClear();
			ok = false;
		}
	}
	if (attached) bridge->vm->DetachCurrentThread();
	return ok;
}

bool FetchNetworkOnJava(
	const std::shared_ptr<NetworkBridge>& bridge, const null3d::host::NetworkRequest& request) {
	if (!bridge || bridge->fetch == nullptr || bridge->set_follow_redirects == nullptr) return false;
	return WithNetworkEnv(bridge, [&](JNIEnv* env) {
		jstring method = nullptr;
		jstring url = nullptr;
		jobjectArray headers = nullptr;
		jbyteArray body = nullptr;
		bool ok = false;
		do {
			method = ToJava(env, request.method);
			url = ToJava(env, request.url);
			if (method == nullptr || url == nullptr) break;
			jclass string_class = env->FindClass("java/lang/String");
			if (string_class == nullptr) break;
			const size_t count = request.headers.size() * 2;
			if (count > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
				env->DeleteLocalRef(string_class);
				break;
			}
			headers = env->NewObjectArray(static_cast<jsize>(count), string_class, nullptr);
			env->DeleteLocalRef(string_class);
			if (headers == nullptr) break;
			bool headers_ok = true;
			for (size_t index = 0; index < request.headers.size() && headers_ok; index++) {
				jstring name = ToJava(env, request.headers[index].first);
				jstring value = ToJava(env, request.headers[index].second);
				if (name == nullptr || value == nullptr) {
					headers_ok = false;
				} else {
					env->SetObjectArrayElement(headers, static_cast<jsize>(index * 2), name);
					if (!env->ExceptionCheck()) {
						env->SetObjectArrayElement(
							headers, static_cast<jsize>(index * 2 + 1), value);
					}
					if (env->ExceptionCheck()) {
						env->ExceptionClear();
						headers_ok = false;
					}
				}
				if (name != nullptr) env->DeleteLocalRef(name);
				if (value != nullptr) env->DeleteLocalRef(value);
			}
			if (!headers_ok) break;
			if (request.has_body) {
				if (request.body.size() > static_cast<size_t>(std::numeric_limits<jsize>::max()))
					break;
				body = env->NewByteArray(static_cast<jsize>(request.body.size()));
				if (body == nullptr) break;
				if (!request.body.empty()) {
					env->SetByteArrayRegion(
						body, 0, static_cast<jsize>(request.body.size()),
						reinterpret_cast<const jbyte*>(request.body.data()));
					if (env->ExceptionCheck()) {
						env->ExceptionClear();
						break;
					}
				}
			}
			env->CallVoidMethod(
				bridge->object, bridge->set_follow_redirects, static_cast<jlong>(request.id),
				request.follow_redirects ? JNI_TRUE : JNI_FALSE);
			if (env->ExceptionCheck()) {
				env->ExceptionClear();
				break;
			}
			env->CallVoidMethod(
				bridge->object, bridge->fetch, static_cast<jlong>(request.id), method, url, headers,
				body);
			if (env->ExceptionCheck()) {
				env->ExceptionClear();
				break;
			}
			ok = true;
		} while (false);
		if (body != nullptr) env->DeleteLocalRef(body);
		if (headers != nullptr) env->DeleteLocalRef(headers);
		if (method != nullptr) env->DeleteLocalRef(method);
		if (url != nullptr) env->DeleteLocalRef(url);
		return ok;
	});
}

void CancelNetworkOnJava(const std::shared_ptr<NetworkBridge>& bridge, uint64_t id) {
	if (!bridge || bridge->cancel == nullptr) return;
	WithNetworkEnv(bridge, [&](JNIEnv* env) {
		env->CallVoidMethod(bridge->object, bridge->cancel, static_cast<jlong>(id));
		return true;
	});
}

bool ReadOptionalJavaText(JNIEnv* env, jstring value, std::string* out) {
	if (value == nullptr) {
		out->clear();
		return true;
	}
	*out = FromJava(env, value);
	if (env->ExceptionCheck()) {
		env->ExceptionClear();
		return false;
	}
	return true;
}

struct UiBridge {
	JavaVM* vm = nullptr;
	jobject bridge = nullptr;
	jmethodID on_message = nullptr;
	jmethodID on_label_frame = nullptr;
	jmethodID clear_labels = nullptr;
	jmethodID on_start_result = nullptr;
	jmethodID on_sketch_stopped = nullptr;

	~UiBridge() {
		if (bridge == nullptr || vm == nullptr) return;
		JNIEnv* env = nullptr;
		bool attached = false;
		if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
			if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
			attached = true;
		}
		if (env != nullptr) {
			env->DeleteGlobalRef(bridge);
			if (env->ExceptionCheck()) env->ExceptionClear();
		}
		if (attached) vm->DetachCurrentThread();
	}
};

bool WithJavaEnv(const std::shared_ptr<UiBridge>& bridge, const std::function<bool(JNIEnv*)>& work) {
	if (!bridge || bridge->vm == nullptr || bridge->bridge == nullptr) return false;
	JNIEnv* env = nullptr;
	bool attached = false;
	if (bridge->vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
		if (bridge->vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return false;
		attached = true;
	}
	bool ok = false;
	if (env != nullptr) {
		ok = work(env);
		if (env->ExceptionCheck()) {
			env->ExceptionClear();
			ok = false;
		}
	}
	if (attached) bridge->vm->DetachCurrentThread();
	return ok;
}

void PostUiMessageOnJava(
	const std::shared_ptr<UiBridge>& bridge, const std::string& name,
	const std::string& json) {
	WithJavaEnv(bridge, [&](JNIEnv* env) {
		jstring name_text = ToJava(env, name);
		jstring json_text = ToJava(env, json);
		if (name_text == nullptr || json_text == nullptr) {
			if (name_text != nullptr) env->DeleteLocalRef(name_text);
			if (json_text != nullptr) env->DeleteLocalRef(json_text);
			return false;
		}
		env->CallVoidMethod(bridge->bridge, bridge->on_message, name_text, json_text);
		env->DeleteLocalRef(name_text);
		env->DeleteLocalRef(json_text);
		return true;
	});
}

void PostLabelFrameOnJava(
	const std::shared_ptr<UiBridge>& bridge, null3d::host::LabelFrame frame) {
	if (frame.bytes.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) return;
#ifdef NULL3D_LABEL_TIMING
	const bool timed = g_label_frame_timing_enabled.load(std::memory_order_relaxed);
#endif
	WithJavaEnv(bridge, [&](JNIEnv* env) {
#ifdef NULL3D_LABEL_TIMING
		const auto copy_start = timed ? std::chrono::steady_clock::now()
			: std::chrono::steady_clock::time_point{};
#endif
		const jsize length = static_cast<jsize>(frame.bytes.size());
		jbyteArray bytes = env->NewByteArray(length);
		if (bytes == nullptr) return false;
		if (length > 0) {
			env->SetByteArrayRegion(
				bytes, 0, length, reinterpret_cast<const jbyte*>(frame.bytes.data()));
		}
#ifdef NULL3D_LABEL_TIMING
		const auto call_start = timed ? std::chrono::steady_clock::now()
			: std::chrono::steady_clock::time_point{};
#endif
		env->CallVoidMethod(
			bridge->bridge, bridge->on_label_frame,
			static_cast<jint>(frame.view_token), static_cast<jint>(frame.binding_epoch),
			static_cast<jint>(frame.presented_frame), bytes);
#ifdef NULL3D_LABEL_TIMING
		if (timed) {
			const auto call_end = std::chrono::steady_clock::now();
			const int64_t copy_ns = ElapsedNanos(copy_start, call_start);
			const int64_t call_ns = ElapsedNanos(call_start, call_end);
			const int64_t previous_copy_max =
				g_label_frame_timing_copy_max_ns.load(std::memory_order_relaxed);
			if (copy_ns > previous_copy_max)
				g_label_frame_timing_copy_max_ns.store(copy_ns, std::memory_order_relaxed);
			const int64_t previous_call_max =
				g_label_frame_timing_call_max_ns.load(std::memory_order_relaxed);
			if (call_ns > previous_call_max)
				g_label_frame_timing_call_max_ns.store(call_ns, std::memory_order_relaxed);
			g_label_frame_timing_copy_total_ns.fetch_add(copy_ns, std::memory_order_relaxed);
			g_label_frame_timing_call_total_ns.fetch_add(call_ns, std::memory_order_relaxed);
			g_label_frame_timing_count.fetch_add(1, std::memory_order_release);
		}
#endif
		env->DeleteLocalRef(bytes);
		return true;
	});
}

void ClearUiBindingsOnJava(const std::shared_ptr<UiBridge>& bridge, uint32_t view_token) {
	WithJavaEnv(bridge, [&](JNIEnv* env) {
		env->CallVoidMethod(
			bridge->bridge, bridge->clear_labels, static_cast<jint>(view_token));
		return true;
	});
}

/** An error's text for Java, defined further down with the other Java helpers. */
jstring ErrorToJava(JNIEnv* env, const std::string& error);

void PostSketchStoppedOnJava(
	const std::shared_ptr<UiBridge>& bridge, const std::string& failure, bool too_heavy) {
	WithJavaEnv(bridge, [&](JNIEnv* env) {
		jstring message = ErrorToJava(env, failure);
		if (message == nullptr) return false;
		env->CallVoidMethod(
			bridge->bridge, bridge->on_sketch_stopped, message,
			static_cast<jboolean>(too_heavy ? JNI_TRUE : JNI_FALSE));
		env->DeleteLocalRef(message);
		return true;
	});
}

void PostStartResultOnJava(
	const std::shared_ptr<UiBridge>& bridge, uint32_t token, bool ok,
	const std::string& error) {
	WithJavaEnv(bridge, [&](JNIEnv* env) {
		jstring message = ErrorToJava(env, error);
		if (message == nullptr) return false;
		env->CallVoidMethod(
			bridge->bridge, bridge->on_start_result, static_cast<jint>(token),
			ok ? JNI_TRUE : JNI_FALSE, message);
		env->DeleteLocalRef(message);
		return true;
	});
}

AndroidHost* FromHandle(jlong handle) {
	if (handle == 0) return nullptr;
	return reinterpret_cast<AndroidHost*>(static_cast<intptr_t>(handle));
}

std::string FromJava(JNIEnv* env, jstring value) {
	if (value == nullptr) return {};
	const jsize length = env->GetStringLength(value);
	if (length <= 0) return {};
	const jchar* units = env->GetStringChars(value, nullptr);
	if (units == nullptr) return {};
	std::string out;
	const bool ok = null3d::host::EncodeUtf16ToUtf8Strict(
		reinterpret_cast<const uint16_t*>(units), static_cast<size_t>(length), out);
	env->ReleaseStringChars(value, units);
	if (!ok) {
		ThrowIllegalArgument(env, "a Java string contains an unpaired UTF-16 surrogate");
		return {};
	}
	return out;
}

bool FromJavaChecked(JNIEnv* env, jstring value, std::string* out) {
	*out = FromJava(env, value);
	return !env->ExceptionCheck();
}

jstring ToJava(JNIEnv* env, const std::string& text) {
	// Invalid UTF-8 never reaches a Java string; callers surface an error result instead.

	std::vector<JSChar> units;
	if (!null3d::host::DecodeUtf8ToUnits(
			reinterpret_cast<const uint8_t*>(text.data()), text.size(), true, units)) {
		return nullptr;
	}
	if (units.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
		return nullptr;
	}
	static const jchar empty = 0;
	return env->NewString(
		reinterpret_cast<const jchar*>(units.empty() ? &empty : units.data()),
		static_cast<jsize>(units.size()));
}

jstring ErrorToJava(JNIEnv* env, const std::string& error) {
	jstring message = ToJava(env, error);
	if (message != nullptr) return message;
	return ToJava(env, "the native error text is not valid UTF-8");
}

void ThrowJava(JNIEnv* env, const char* class_name, const std::string& message) {
	jclass type = env->FindClass(class_name);
	if (type == nullptr) return;
	jmethodID constructor = env->GetMethodID(type, "<init>", "(Ljava/lang/String;)V");
	if (constructor == nullptr) return;
	jstring text = ToJava(env, message);
	if (text == nullptr) text = ToJava(env, "a native error message is not valid UTF-8");
	if (text == nullptr) return;
	jthrowable throwable =
		static_cast<jthrowable>(env->NewObject(type, constructor, text));
	if (throwable != nullptr) env->Throw(throwable);
}

void ThrowIllegalState(JNIEnv* env, const std::string& message) {
	ThrowJava(env, "java/lang/IllegalStateException", message);
}

void ThrowIllegalArgument(JNIEnv* env, const std::string& message) {
	ThrowJava(env, "java/lang/IllegalArgumentException", message);
}

void ThrowIOException(JNIEnv* env, const std::string& message) {
	ThrowJava(env, "java/io/IOException", message);
}

jbyteArray ToJavaBytes(JNIEnv* env, const std::vector<uint8_t>& bytes) {
	const jsize length = static_cast<jsize>(bytes.size());
	jbyteArray array = env->NewByteArray(length);
	if (array != nullptr && length > 0) {
		env->SetByteArrayRegion(
			array, 0, length, reinterpret_cast<const jbyte*>(bytes.data()));
	}
	return array;
}

// The longest wait for one step of a check, which a busy machine can stretch far beyond its usual time.
constexpr std::chrono::seconds kStepLimit{20};

struct FrameWait {
	std::mutex mutex;
	std::condition_variable condition;
	bool seen = false;
	double time_ms = 0;
};

struct ExpectedInput {
	bool present = false;
	null3d::host::InputEvent event{};
};

bool SameInput(const null3d::host::InputEvent& first, const null3d::host::InputEvent& second) {
	return first.type == second.type && first.x == second.x && first.y == second.y &&
		first.pointer_id == second.pointer_id &&
		first.pointer.movement_x == second.pointer.movement_x &&
		first.pointer.movement_y == second.pointer.movement_y &&
		first.pointer.button == second.pointer.button &&
		first.pointer.buttons == second.pointer.buttons &&
		first.pointer.kind == second.pointer.kind &&
		first.pointer.primary == second.pointer.primary &&
		first.pointer.modifiers == second.pointer.modifiers && first.key == second.key &&
		first.key_repeat == second.key_repeat && first.locked == second.locked &&
		first.wheel_x == second.wheel_x && first.wheel_y == second.wheel_y &&
		first.gamepad_slot == second.gamepad_slot &&
		first.gamepad_button == second.gamepad_button &&
		first.gamepad_axis == second.gamepad_axis &&
		first.gamepad_release == second.gamepad_release;
}

null3d::host::InputEvent TestInput(
	int type, float x, float y, int button, int pointer_id, int buttons, int modifiers) {
	null3d::host::InputEvent event;
	event.type = static_cast<null3d::host::InputEventType>(static_cast<uint32_t>(type));
	event.x = x;
	event.y = y;
	event.pointer_id = static_cast<uint32_t>(pointer_id);
	event.pointer.button = static_cast<uint32_t>(button);
	event.pointer.buttons = static_cast<uint32_t>(buttons);
	event.pointer.modifiers = static_cast<uint32_t>(modifiers);
	return event;
}

std::string SelfCheck(
	null3d::host::AndroidPlatform& platform, const ExpectedInput* expected = nullptr) {
	using namespace null3d::host;

	const SurfaceHandle surface_handle = platform.NativeSurfaceHandle();
	if (surface_handle.kind != SurfaceHandleKind::NativeWindow || surface_handle.pointer == nullptr) {
		return "the native surface handle is missing";
	}
	SurfaceConfiguration surface;
	if (!platform.CurrentSurface(&surface)) return "the surface is not configured";
	if (surface.width == 0 || surface.height == 0 || surface.format != SurfaceFormat::Rgba8Unorm) {
		return "the current surface configuration is invalid";
	}
	if (!(platform.DisplayIntervalMs() > 0.0) || !std::isfinite(platform.DisplayIntervalMs())) {
		return "the display interval is invalid";
	}
	(void)platform.Thermal();
	const DeviceFacts facts = platform.DeviceInfo();
	if (facts.user_agent.empty() || facts.hardware_concurrency == 0 || facts.screen_width == 0 ||
		facts.screen_height == 0 || facts.location_href.empty()) {
		return "the device facts are incomplete";
	}
	if (platform.paused()) return "the platform is paused during its self check";

	{
		struct NotifyGuard {
			AndroidPlatform& platform;
			std::function<void()> notify;
			explicit NotifyGuard(AndroidPlatform& target) : platform(target), notify(target.TakeInputNotify()) {}
			~NotifyGuard() { platform.SetInputNotify(std::move(notify)); }
		} guard(platform);
		InputEvent polled{};
		if (expected != nullptr && expected->present) {
			if (!platform.PollInput(&polled)) return "the Java input event is missing";
			if (!SameInput(polled, expected->event)) return "the Java input event fields differ";
			if (platform.PollInput(&polled)) return "the input queue has another event";
		} else {
			InputEvent stale;
			while (platform.PollInput(&stale)) {
			}
		}
		InputEvent sent = TestInput(2, 12.5f, 34.5f, 3, 4, 5, 6);
		platform.PushInput(sent);
		if (!platform.PollInput(&polled)) return "the input queue did not return the queued event";
		if (polled.sequence == 0) return "the input queue did not assign a sequence number";
		if (!SameInput(polled, sent)) return "the input queue changed the event fields";
		if (platform.PollInput(&polled)) return "the input queue kept the event after polling it";
	}

	auto frame = std::make_shared<FrameWait>();
	platform.SetFrameCallback([frame](double time_ms) {
		{
			std::lock_guard<std::mutex> lock(frame->mutex);
			frame->seen = true;
			frame->time_ms = time_ms;
		}
		frame->condition.notify_all();
	});
	platform.RequestFrame();
	{
		std::unique_lock<std::mutex> lock(frame->mutex);
		if (!frame->condition.wait_for(
				lock, kStepLimit, [&] { return frame->seen; })) {
			platform.SetFrameCallback(nullptr);
			return "the frame clock did not deliver a frame";
		}
	}
	platform.SetFrameCallback(nullptr);
	if (!(frame->time_ms >= 0.0) || !std::isfinite(frame->time_ms)) {
		return "the frame clock delivered an invalid time";
	}

	std::atomic<bool> helper_ran{false};
	std::string error;
	std::thread helper = platform.StartHelperThread([&] { helper_ran.store(true); }, &error);
	if (!helper.joinable()) return "the helper thread did not start: " + error;
	helper.join();
	if (!helper_ran.load()) return "the helper thread did not run";

	struct DecodeWait {
		std::mutex mutex;
		std::condition_variable condition;
		bool seen = false;
		bool ok = true;
		std::string error;
	};
	auto decode_state = std::make_shared<DecodeWait>();
	platform.DecodeImage({}, ImageDecodeOptions{}, [decode_state](bool ok, DecodedImage, std::string message) {
		{
			std::lock_guard<std::mutex> lock(decode_state->mutex);
			decode_state->ok = ok;
			decode_state->error = std::move(message);
			decode_state->seen = true;
		}
		decode_state->condition.notify_all();
	});
	{
		std::unique_lock<std::mutex> lock(decode_state->mutex);
		if (!decode_state->condition.wait_for(
				lock, kStepLimit, [&] { return decode_state->seen; })) {
			return "the image decoder did not call back";
		}
		if (decode_state->ok || decode_state->error.empty()) {
			return "the image decoder did not report an error";
		}
	}

	AudioSpec audio;
	error.clear();
	if (platform.StartAudio(audio, nullptr, &error)) return "the audio output started with no callback";
	if (error.empty()) return "the audio output reported no error";

	std::vector<uint8_t> bytes;
	error.clear();
	if (platform.ReadAsset("../outside", &bytes, &error)) {
		return "the asset reader accepted a parent path";
	}
	if (error.find("cannot leave the asset root") == std::string::npos) {
		return "the asset reader did not reject a parent path for its reason: " + error;
	}
	return {};
}

std::string PauseRaceCheck(AAssetManager* assets) {
	using namespace null3d::host;
	if (assets == nullptr) return "the asset manager is null";
	std::atomic<int> frames{0};
	AndroidPlatform platform(assets);
	platform.SetFrameCallback([&frames](double) {
		frames.fetch_add(1, std::memory_order_relaxed);
	});
	int checked = 0;
	for (int attempt = 0; attempt < 60 && checked < 4; ++attempt) {
		const int delivered = frames.load(std::memory_order_relaxed);
		platform.RequestFrame();
		bool posted = false;
		const auto deadline = std::chrono::steady_clock::now() + kStepLimit;
		while (std::chrono::steady_clock::now() < deadline) {
			if (platform.frame_posted()) {
				posted = true;
				break;
			}
			if (frames.load(std::memory_order_relaxed) != delivered) break;
			std::this_thread::sleep_for(std::chrono::microseconds(200));
		}
		// On a busy device the frame can come between two looks.
		if (!posted && frames.load(std::memory_order_relaxed) != delivered) continue;
		if (!posted) return "the frame clock did not post a frame";
		platform.Pause();
		if (!platform.frame_posted()) {
			platform.Resume();
			continue;
		}
		const int before = frames.load(std::memory_order_relaxed);
		if (!platform.frame_posted()) {
			platform.Resume();
			continue;
		}
		platform.Resume();
		const auto cleared = std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
		while (platform.frame_posted() && std::chrono::steady_clock::now() < cleared) {
			std::this_thread::sleep_for(std::chrono::microseconds(500));
		}
		if (platform.frame_posted()) return "the paused frame callback did not complete";
		if (frames.load(std::memory_order_relaxed) != before) {
			return "a frame posted before pause was delivered after resume";
		}
		const int normalBefore = frames.load(std::memory_order_relaxed);
		platform.RequestFrame();
		const auto normalDeadline =
			std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
		while (frames.load(std::memory_order_relaxed) == normalBefore &&
			   std::chrono::steady_clock::now() < normalDeadline) {
			std::this_thread::sleep_for(std::chrono::microseconds(200));
		}
		if (frames.load(std::memory_order_relaxed) != normalBefore + 1) {
			return "a frame requested after resume was not delivered";
		}
		++checked;
	}
	if (checked == 0) return "could not hold a posted frame through pause";
	platform.SetFrameCallback(nullptr);
	return {};
}

std::string PausedCheck(null3d::host::AndroidPlatform& platform) {
	using namespace null3d::host;
	if (!platform.paused()) return "the platform is not paused";
	if (!platform.frame_clock_paused()) return "the frame clock is not paused";
	if (platform.NativeSurfaceHandle().kind != SurfaceHandleKind::NativeWindow) {
		return "the pause let go of a window that the system did not take back";
	}
	auto frame = std::make_shared<FrameWait>();
	platform.SetFrameCallback([frame](double time_ms) {
		{
			std::lock_guard<std::mutex> lock(frame->mutex);
			frame->seen = true;
			frame->time_ms = time_ms;
		}
		frame->condition.notify_all();
	});
	platform.RequestFrame();
	{
		std::unique_lock<std::mutex> lock(frame->mutex);
		frame->condition.wait_for(lock, std::chrono::milliseconds(80), [&] { return frame->seen; });
	}
	platform.SetFrameCallback(nullptr);
	if (frame->seen) return "the frame clock delivered a frame while paused";
	return {};
}

} // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeCreate(
	JNIEnv* env, jclass, jobject assets_object, jstring user_agent_text,
	jint hardware_concurrency, jfloat device_pixel_ratio, jint screen_width, jint screen_height,
	jdouble device_memory_gb, jboolean pointer_coarse, jboolean prefers_reduced_motion,
	jstring color_scheme_text, jint shader_store, jstring shader_folder, jstring storage_folder,
	jstring save_values_folder, jstring save_scratch_folder, jstring system,
	jstring asset_directory_text, jlongArray process_records) {
	if (assets_object == nullptr) {
		ThrowIllegalState(env, "the Android asset manager is null");
		return 0;
	}
	AAssetManager* assets = AAssetManager_fromJava(env, assets_object);
	if (assets == nullptr) {
		ThrowIllegalState(env, "cannot get the Android asset manager");
		return 0;
	}
	null3d::host::DeviceFacts facts;
	std::string user_agent;
	std::string color_scheme;
	std::string asset_directory;
	if (!FromJavaChecked(env, user_agent_text, &user_agent)) return 0;
	if (!FromJavaChecked(env, color_scheme_text, &color_scheme)) return 0;
	null3d::host::webgpu::ShaderStoreSettings shaders;
	if (!FromJavaChecked(env, shader_folder, &shaders.folder)) return 0;
	std::string storage_path;
	if (!FromJavaChecked(env, storage_folder, &storage_path)) return 0;
	std::string save_values_path;
	if (!FromJavaChecked(env, save_values_folder, &save_values_path)) return 0;
	std::string save_scratch_path;
	if (!FromJavaChecked(env, save_scratch_folder, &save_scratch_path)) return 0;
	if (!FromJavaChecked(env, system, &shaders.system)) return 0;
	if (!FromJavaChecked(env, asset_directory_text, &asset_directory)) return 0;
	shaders.mode = static_cast<null3d::host::webgpu::ShaderStoreMode>(shader_store);
	if (process_records != nullptr) {
		std::vector<null3d::host::ProcessRecord> records(
			static_cast<size_t>(env->GetArrayLength(process_records)) /
			(sizeof(null3d::host::ProcessRecord) / sizeof(jlong)));
		env->GetLongArrayRegion(
			process_records, 0, env->GetArrayLength(process_records), reinterpret_cast<jlong*>(records.data()));
		shaders.how_ended = [records = std::move(records)](int64_t process, int64_t after_ms) {
			return null3d::host::HowEnded(records, process, after_ms);
		};
	}
	facts.user_agent = user_agent.empty() ? "null3D Android" : user_agent;
	facts.hardware_concurrency = hardware_concurrency > 0 ? static_cast<uint32_t>(hardware_concurrency) : 1;
	facts.has_device_memory = device_memory_gb > 0;
	facts.device_memory_gb = facts.has_device_memory ? device_memory_gb : 0;
	facts.device_pixel_ratio = device_pixel_ratio > 0 ? device_pixel_ratio : 1.0;
	facts.screen_width = screen_width > 0 ? static_cast<uint32_t>(screen_width) : 0;
	facts.screen_height = screen_height > 0 ? static_cast<uint32_t>(screen_height) : 0;
	facts.pointer_coarse = pointer_coarse == JNI_TRUE;
	facts.prefers_reduced_motion = prefers_reduced_motion == JNI_TRUE;
	facts.color_scheme = color_scheme == "dark" ? "dark" : "light";
	JavaVM* vm = nullptr;
	if (env->GetJavaVM(&vm) != JNI_OK || vm == nullptr) {
		ThrowIllegalState(env, "cannot get the Java VM");
		return 0;
	}
	AndroidHost* host = nullptr;
	try {
		host = new AndroidHost(assets, vm, std::move(asset_directory));
		host->platform.SetDeviceInfo(facts);
		host->platform.SetShaderStorage(std::move(shaders));
		host->platform.SetStorageFolder(std::move(storage_path));
		host->platform.SetSaveFolders(
			std::move(save_values_path), std::move(save_scratch_path));
	} catch (const std::exception& failure) {
		delete host;
		ThrowIllegalState(env, std::string("cannot create the native host: ") + failure.what());
		return 0;
	}
	std::string error;
	if (!host->host.Initialize(&error)) {
		delete host;
		ThrowIllegalState(env, "the native host did not start: " + error);
		return 0;
	}
	return static_cast<jlong>(reinterpret_cast<intptr_t>(host));
}

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeAttachSurface(
	JNIEnv* env, jclass, jlong handle, jobject surface) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr || surface == nullptr) return JNI_FALSE;
	ANativeWindow* window = ANativeWindow_fromSurface(env, surface);
	if (window == nullptr) {
		host->platform.LogFault("ANativeWindow_fromSurface returned null");
		return JNI_FALSE;
	}
	host->platform.AttachSurface(window);
	return JNI_TRUE;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeConfigureSurface(
	JNIEnv*, jclass, jlong handle, jint width, jint height, jboolean transparent) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return JNI_FALSE;
	std::string error;
	const bool configured = host->host.ConfigureSurface(
		static_cast<uint32_t>(width < 0 ? 0 : width),
		static_cast<uint32_t>(height < 0 ? 0 : height), transparent == JNI_TRUE, nullptr, &error);
	if (!configured) {
		const std::string text = "configureSurface: " + error;
		// Android can take the window away or pause the app before a new size arrives.
		const bool waits = host->platform.paused() ||
			host->platform.NativeSurfaceHandle().kind == null3d::host::SurfaceHandleKind::None;
		if (waits) host->platform.Log(text.data(), text.size());
		else host->platform.LogFault(text);
	}
	return configured ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeReleaseSurface(
	JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->platform.ReleaseSurface();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativePause(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.Pause();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeLeftScreen(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.LeftScreen();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeResume(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.Resume();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetSoundMuted(
	JNIEnv*, jclass, jlong handle, jboolean muted) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.sound().SetMuted(muted == JNI_TRUE);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeLeave(
	JNIEnv*, jclass, jlong handle, jboolean closes) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.Leave(closes == JNI_TRUE);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeEndScripts(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.EndScripts();
}

// The numbers are the states of SaveWait.java.
extern "C" JNIEXPORT jint JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSaveState(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr || host->host.scripts_ended() || host->host.saves_ended()) return 2;
	return host->host.close_heard() ? 1 : 0;
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRestartScriptContext(
	JNIEnv* env, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	std::string error;
	if (host->host.RestartScriptContext(&error)) return nullptr;
	jstring message = ToJava(env, error);
	return message != nullptr ? message : ToJava(env, "the native error text is not valid UTF-8");
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRunScript(
	JNIEnv* env, jclass, jlong handle, jstring source_text, jstring name_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	std::string source;
	std::string name;
	if (!FromJavaChecked(env, source_text, &source)) return nullptr;
	if (!FromJavaChecked(env, name_text, &name)) return nullptr;
	std::string error;
	if (!host->host.RunScript(source, name, &error)) return ErrorToJava(env, error);
	return nullptr;
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRunAssetScript(
	JNIEnv* env, jclass, jlong handle, jstring path_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	std::string path;
	if (!FromJavaChecked(env, path_text, &path)) return nullptr;
	std::vector<uint8_t> bytes;
	std::string error;
	if (!host->platform.ReadAsset(path, &bytes, &error)) return ErrorToJava(env, error);
	const std::string source(bytes.begin(), bytes.end());
	if (!host->host.RunScript(source, path, &error)) return ErrorToJava(env, error);
	return nullptr;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeReadAsset(
	JNIEnv* env, jclass, jlong handle, jstring path_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) {
		ThrowIOException(env, "the native host is closed");
		return nullptr;
	}
	std::string path;
	if (!FromJavaChecked(env, path_text, &path)) return nullptr;
	std::vector<uint8_t> bytes;
	std::string error;
	if (!host->platform.ReadAsset(path, &bytes, &error)) {
		ThrowIOException(env, error);
		return nullptr;
	}
	if (bytes.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
		ThrowIOException(env, "the asset is too large for Java");
		return nullptr;
	}
	return ToJavaBytes(env, bytes);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeReadAssetRange(
	JNIEnv* env, jclass, jlong handle, jstring path_text, jlong offset, jlong length) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) {
		ThrowIOException(env, "the native host is closed");
		return nullptr;
	}
	if (offset < 0 || length < 0) {
		ThrowIOException(env, "asset range offset and length must not be negative");
		return nullptr;
	}
	std::string path;
	if (!FromJavaChecked(env, path_text, &path)) return nullptr;
	std::vector<uint8_t> bytes;
	std::string error;
	if (!host->platform.ReadAssetRange(
			path, static_cast<uint64_t>(offset), static_cast<uint64_t>(length), &bytes, &error)) {
		ThrowIOException(env, error);
		return nullptr;
	}
	if (bytes.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
		ThrowIOException(env, "the asset range is too large for Java");
		return nullptr;
	}
	return ToJavaBytes(env, bytes);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSendInput(
	JNIEnv* env, jclass, jlong handle, jint type, jfloat x, jfloat y, jint button,
	jint pointer_id, jint buttons, jint modifiers) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (type < 1 || type > 10) {
		ThrowIllegalArgument(env, "the input event type is not one of the control block's kinds");
		return;
	}
	host->platform.PushInput(TestInput(type, x, y, button, pointer_id, buttons, modifiers));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSendInputEvent(
	JNIEnv* env, jclass, jlong handle, jint type, jfloat x, jfloat y, jint pointer_id,
	jint button, jint buttons, jint modifiers, jint pointer_kind, jboolean primary,
	jboolean locked, jstring key_text, jboolean repeat, jfloat wheel_x, jfloat wheel_y,
	jfloat movement_x, jfloat movement_y) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (type < 1 || type > 10) {
		ThrowIllegalArgument(env, "the input event type is not one of the control block's kinds");
		return;
	}
	if (pointer_kind < 0 || pointer_kind > 2) {
		ThrowIllegalArgument(env, "the pointer kind is not mouse, pen or touch");
		return;
	}
	if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(wheel_x) ||
		!std::isfinite(wheel_y) || !std::isfinite(movement_x) ||
		!std::isfinite(movement_y)) {
		ThrowIllegalArgument(
			env, "the input coordinates, movement and wheel deltas must be finite");
		return;
	}
	null3d::host::InputEvent event;
	event.type = static_cast<null3d::host::InputEventType>(static_cast<uint32_t>(type));
	event.x = x;
	event.y = y;
	event.pointer.movement_x = movement_x;
	event.pointer.movement_y = movement_y;
	event.pointer_id = static_cast<uint32_t>(pointer_id < 0 ? 0 : pointer_id);
	event.pointer.button = static_cast<uint32_t>(button < 0 ? 0 : button);
	event.pointer.buttons = static_cast<uint32_t>(buttons < 0 ? 0 : buttons);
	event.pointer.modifiers = static_cast<uint32_t>(modifiers < 0 ? 0 : modifiers);
	event.pointer.kind = static_cast<null3d::host::PointerKind>(static_cast<uint8_t>(pointer_kind));
	event.pointer.primary = primary == JNI_TRUE;
	event.locked = locked == JNI_TRUE;
	if (!FromJavaChecked(env, key_text, &event.key)) return;
	event.key_repeat = repeat == JNI_TRUE;
	event.wheel_x = wheel_x;
	event.wheel_y = wheel_y;
	host->platform.PushInput(event);
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSelfCheck(JNIEnv* env, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	const std::string failure = SelfCheck(host->platform);
	if (failure.empty()) return nullptr;
	jstring message = ToJava(env, failure);
	return message != nullptr ? message : ToJava(env, "the native error text is not valid UTF-8");
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSelfCheckInput(
	JNIEnv* env, jclass, jlong handle, jint type, jfloat x, jfloat y, jint button,
	jint pointer_id, jint buttons, jint modifiers) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	if (type < 1 || type > 10) {
		ThrowIllegalArgument(env, "the input event type is not one of the control block's kinds");
		return nullptr;
	}
	ExpectedInput expected;
	expected.present = true;
	expected.event = TestInput(type, x, y, button, pointer_id, buttons, modifiers);
	const std::string failure = SelfCheck(host->platform, &expected);
	if (failure.empty()) return nullptr;
	jstring message = ToJava(env, failure);
	return message != nullptr ? message : ToJava(env, "the native error text is not valid UTF-8");
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativePausedCheck(JNIEnv* env, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	const std::string failure = PausedCheck(host->platform);
	if (failure.empty()) return nullptr;
	jstring message = ToJava(env, failure);
	return message != nullptr ? message : ToJava(env, "the native error text is not valid UTF-8");
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_nativehost_NativeHost_nativePauseRaceCheck(JNIEnv* env, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return ToJava(env, "the native host is closed");
	const std::string failure = PauseRaceCheck(host->assets);
	if (failure.empty()) return nullptr;
	jstring message = ToJava(env, failure);
	return message != nullptr ? message : ToJava(env, "the native error text is not valid UTF-8");
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetViewMetrics(
	JNIEnv*, jclass, jlong handle, jint view_token, jdouble width, jdouble height,
	jdouble pixel_ratio, jdouble inset_top, jdouble inset_right, jdouble inset_bottom,
	jdouble inset_left, jboolean landscape, jboolean visible, jboolean focused) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	host->platform.SetViewMetrics(
		static_cast<uint32_t>(view_token < 0 ? 0 : view_token), width, height, pixel_ratio,
		inset_top, inset_right, inset_bottom, inset_left, landscape == JNI_TRUE,
		visible == JNI_TRUE, focused == JNI_TRUE);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeEmitLifecycle(
	JNIEnv* env, jclass, jlong handle, jint event) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (event < 0 || event > static_cast<jint>(null3d::host::LifecycleEvent::Closing)) {
		ThrowIllegalArgument(env, "the lifecycle event is not one of the known kinds");
		return;
	}
	host->platform.EmitLifecycle(static_cast<null3d::host::LifecycleEvent>(event));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetGamepad(
	JNIEnv* env, jclass, jlong handle, jint slot, jboolean connected, jfloatArray buttons,
	jfloatArray axes) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (slot < 0 || slot > 3) {
		ThrowIllegalArgument(env, "the gamepad slot must be between 0 and 3");
		return;
	}
	null3d::host::GamepadReading pad;
	pad.slot = static_cast<uint32_t>(slot);
	pad.connected = connected == JNI_TRUE;
	if (buttons != nullptr) {
		const jsize length = std::min<jsize>(env->GetArrayLength(buttons), 17);
		jfloat values[17] = {};
		env->GetFloatArrayRegion(buttons, 0, length, values);
		if (env->ExceptionCheck()) return;
		for (size_t index = 0; index < 17; index++) pad.buttons[index] = values[index];
	}
	if (axes != nullptr) {
		const jsize length = std::min<jsize>(env->GetArrayLength(axes), 4);
		jfloat values[4] = {};
		env->GetFloatArrayRegion(axes, 0, length, values);
		if (env->ExceptionCheck()) return;
		for (size_t index = 0; index < 4; index++) pad.axes[index] = values[index];
	}
	host->platform.SetGamepad(pad);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeEmitGamepadChange(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->platform.EmitGamepadsChanged();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetPointerLockHandler(
	JNIEnv* env, jclass, jlong handle, jobject handler) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (handler == nullptr) {
		host->platform.SetPointerLockHandler({});
		return;
	}
	JavaVM* vm = nullptr;
	if (env->GetJavaVM(&vm) != JNI_OK || vm == nullptr) return;
	std::shared_ptr<PointerLockBridge> bridge = std::make_shared<PointerLockBridge>();
	bridge->vm = vm;
	bridge->handler = env->NewGlobalRef(handler);
	jclass type = env->GetObjectClass(handler);
	bridge->method = type == nullptr
		? nullptr
		: env->GetMethodID(type, "onPointerLockRequest", "(ZZJ)Z");
	if (type != nullptr) env->DeleteLocalRef(type);
	if (bridge->handler == nullptr || bridge->method == nullptr) {
		if (env->ExceptionCheck()) env->ExceptionClear();
		bridge.reset();
		host->platform.SetPointerLockHandler({});
		return;
	}
	host->platform.SetPointerLockHandler(
		[bridge = std::move(bridge)](
			bool locked, bool unadjusted_movement, uint64_t request_id) {
			return RequestPointerLockOnJava(
				bridge, locked, unadjusted_movement, request_id);
		});
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeFinishPointerLock(
	JNIEnv* env, jclass, jlong handle, jlong request_id, jboolean ok, jstring reason) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	std::string reason_text;
	if (!FromJavaChecked(env, reason, &reason_text)) return;
	host->platform.FinishPointerLock(
		static_cast<uint64_t>(request_id < 0 ? 0 : request_id), ok == JNI_TRUE, reason_text);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetNetworkBridge(
	JNIEnv* env, jclass, jlong handle, jobject network_object) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (network_object == nullptr) {
		host->platform.SetNetworkBridge({}, {});
		return;
	}
	JavaVM* vm = nullptr;
	if (env->GetJavaVM(&vm) != JNI_OK || vm == nullptr) return;
	std::shared_ptr<NetworkBridge> bridge = std::make_shared<NetworkBridge>();
	bridge->vm = vm;
	bridge->object = env->NewGlobalRef(network_object);
	jclass type = env->GetObjectClass(network_object);
	bridge->fetch = type == nullptr
		? nullptr
		: env->GetMethodID(
			type, "fetch", "(JLjava/lang/String;Ljava/lang/String;[Ljava/lang/String;[B)V");
	bridge->set_follow_redirects = type == nullptr
		? nullptr
		: env->GetMethodID(type, "setFollowRedirects", "(JZ)V");
	bridge->cancel = type == nullptr
		? nullptr
		: env->GetMethodID(type, "cancel", "(J)V");
	if (type != nullptr) env->DeleteLocalRef(type);
	if (bridge->object == nullptr || bridge->fetch == nullptr ||
		bridge->set_follow_redirects == nullptr || bridge->cancel == nullptr) {
		if (env->ExceptionCheck()) env->ExceptionClear();
		bridge.reset();
		host->platform.SetNetworkBridge({}, {});
		return;
	}
	const std::shared_ptr<NetworkBridge> shared = bridge;
	host->platform.SetNetworkBridge(
		[shared](const null3d::host::NetworkRequest& request) {
			return FetchNetworkOnJava(shared, request);
		},
		[shared](uint64_t id) { CancelNetworkOnJava(shared, id); });
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeNetwork_nativeComplete(
	JNIEnv* env, jclass, jlong handle, jlong id, jboolean ok, jboolean cancelled,
	jboolean redirected, jint status, jstring status_text, jstring final_url,
	jobjectArray headers, jbyteArray body, jstring error_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	null3d::host::NetworkResult result;
	result.ok = ok == JNI_TRUE;
	result.cancelled = cancelled == JNI_TRUE;
	result.redirected = redirected == JNI_TRUE;
	result.status = status < 0 ? 0 : static_cast<uint32_t>(status);
	bool valid = true;
	if (!ReadOptionalJavaText(env, status_text, &result.status_text)) valid = false;
	if (!ReadOptionalJavaText(env, final_url, &result.final_url)) valid = false;
	if (!ReadOptionalJavaText(env, error_text, &result.error)) valid = false;
	if (valid && headers != nullptr) {
		const jsize length = env->GetArrayLength(headers);
		if (env->ExceptionCheck()) {
			env->ExceptionClear();
			valid = false;
		}
		if (valid && (length < 0 || (length & 1) != 0)) valid = false;
		if (valid) {
			for (jsize index = 0; index < length && valid; index += 2) {
				std::string pair[2];
				for (jsize half = 0; half < 2 && valid; half++) {
					jobject item = env->GetObjectArrayElement(headers, index + half);
					if (env->ExceptionCheck()) {
						env->ExceptionClear();
						if (item != nullptr) env->DeleteLocalRef(item);
						valid = false;
						break;
					}
					if (item == nullptr) {
						valid = false;
						break;
					}
					const bool text_ok = ReadOptionalJavaText(
						env, static_cast<jstring>(item), &pair[half]);
					env->DeleteLocalRef(item);
					if (!text_ok) valid = false;
				}
				if (valid) {
					result.headers.emplace_back(std::move(pair[0]), std::move(pair[1]));
				}
			}
		}
	}
	if (valid && body != nullptr) {
		const jsize length = env->GetArrayLength(body);
		if (env->ExceptionCheck()) {
			env->ExceptionClear();
			valid = false;
		}
		if (valid) {
			if (length < 0 ||
				static_cast<uint64_t>(length) > null3d::host::kMaxNetworkBodyBytes) {
				valid = false;
				result.error = "response body exceeds the " +
					std::to_string(null3d::host::kMaxNetworkBodyBytes) + "-byte limit";
			} else if (length > 0) {
				result.body.resize(static_cast<size_t>(length));
				env->GetByteArrayRegion(
					body, 0, length, reinterpret_cast<jbyte*>(result.body.data()));
				if (env->ExceptionCheck()) {
					env->ExceptionClear();
					valid = false;
				}
			}
		}
	}
	if (!valid) {
		result.ok = false;
		result.cancelled = false;
		result.headers.clear();
		result.body.clear();
		if (result.error.empty()) result.error = "the network result is invalid";
	}
	host->platform.CompleteNetwork(
		static_cast<uint64_t>(id < 0 ? 0 : id), std::move(result));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetUiBridge(
	JNIEnv* env, jclass, jlong handle, jobject bridge_object) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return;
	if (bridge_object == nullptr) {
		host->platform.SetStartResultHandler({});
		host->platform.SetSketchStoppedHandler({});
		host->platform.SetUiBridgeCallbacks({}, {}, {});
		return;
	}
	JavaVM* vm = nullptr;
	if (env->GetJavaVM(&vm) != JNI_OK || vm == nullptr) return;
	std::shared_ptr<UiBridge> bridge = std::make_shared<UiBridge>();
	bridge->vm = vm;
	bridge->bridge = env->NewGlobalRef(bridge_object);
	jclass type = env->GetObjectClass(bridge_object);
	bridge->on_message = type == nullptr
		? nullptr
		: env->GetMethodID(type, "onUiMessage", "(Ljava/lang/String;Ljava/lang/String;)V");
	bridge->on_label_frame = type == nullptr
		? nullptr
		: env->GetMethodID(type, "onLabelFrame", "(III[B)V");
	bridge->clear_labels = type == nullptr
		? nullptr
		: env->GetMethodID(type, "clearLabels", "(I)V");
	bridge->on_start_result = type == nullptr
		? nullptr
		: env->GetMethodID(type, "onStartResult", "(IZLjava/lang/String;)V");
	bridge->on_sketch_stopped = type == nullptr
		? nullptr
		: env->GetMethodID(type, "onSketchStopped", "(Ljava/lang/String;Z)V");
	if (type != nullptr) env->DeleteLocalRef(type);
	if (bridge->bridge == nullptr || bridge->on_message == nullptr ||
		bridge->on_label_frame == nullptr || bridge->clear_labels == nullptr ||
		bridge->on_start_result == nullptr || bridge->on_sketch_stopped == nullptr) {
		if (env->ExceptionCheck()) env->ExceptionClear();
		bridge.reset();
		host->platform.SetStartResultHandler({});
		host->platform.SetSketchStoppedHandler({});
		host->platform.SetUiBridgeCallbacks({}, {}, {});
		return;
	}
	const std::shared_ptr<UiBridge> shared = bridge;
	host->platform.SetUiBridgeCallbacks(
		[shared](const std::string& name, const std::string& json) {
			PostUiMessageOnJava(shared, name, json);
		},
		[shared](null3d::host::LabelFrame frame) {
			PostLabelFrameOnJava(shared, std::move(frame));
		},
		[shared](uint32_t view_token) { ClearUiBindingsOnJava(shared, view_token); });
	host->platform.SetStartResultHandler(
		[shared](uint32_t token, bool ok, const std::string& error) {
			PostStartResultOnJava(shared, token, ok, error);
		});
	host->platform.SetSketchStoppedHandler(
		[shared](const std::string& failure, bool too_heavy) {
			PostSketchStoppedOnJava(shared, failure, too_heavy);
		});
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSendUiMessage(
	JNIEnv* env, jclass, jlong handle, jint view_token, jstring name_text, jstring json_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr || view_token < 0) return;
	const std::string name = FromJava(env, name_text);
	if (env->ExceptionCheck()) return;
	const std::string json = FromJava(env, json_text);
	if (env->ExceptionCheck()) return;
	host->platform.ReceiveUiMessage(static_cast<uint32_t>(view_token), name, json);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeEmitLabelBinding(
	JNIEnv* env, jclass, jlong handle, jint view_token, jint binding_handle,
	jint binding_epoch, jint op, jstring id_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr) return JNI_FALSE;
	if (op < 0 || op > 2) {
		ThrowIllegalArgument(env, "the label binding operation is not known");
		return JNI_FALSE;
	}
	if (view_token < 0 || binding_handle < 0 || binding_epoch < 0) {
		ThrowIllegalArgument(env, "the label binding fields must be non-negative");
		return JNI_FALSE;
	}
	null3d::host::LabelBindCommand command;
	command.view_token = static_cast<uint32_t>(view_token);
	command.handle = static_cast<uint32_t>(binding_handle);
	command.binding_epoch = static_cast<uint32_t>(binding_epoch);
	command.op = op == 0 ? null3d::host::LabelBindCommand::Op::Bind
		: op == 1 ? null3d::host::LabelBindCommand::Op::Unbind
		: null3d::host::LabelBindCommand::Op::Detach;
	command.id = FromJava(env, id_text);
	if (env->ExceptionCheck()) return JNI_FALSE;
	return host->platform.ReceiveLabelBindCommand(command) ? JNI_TRUE : JNI_FALSE;
}

#ifdef NULL3D_LABEL_TIMING
extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetLabelFrameTiming(
	JNIEnv*, jclass, jboolean enabled) {
	g_label_frame_timing_enabled.store(enabled == JNI_TRUE, std::memory_order_relaxed);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeResetLabelFrameTiming(JNIEnv*, jclass) {
	g_label_frame_timing_count.store(0, std::memory_order_relaxed);
	g_label_frame_timing_copy_total_ns.store(0, std::memory_order_relaxed);
	g_label_frame_timing_copy_max_ns.store(0, std::memory_order_relaxed);
	g_label_frame_timing_call_total_ns.store(0, std::memory_order_relaxed);
	g_label_frame_timing_call_max_ns.store(0, std::memory_order_relaxed);
}

extern "C" JNIEXPORT jlongArray JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeLabelFrameTiming(
	JNIEnv* env, jclass) {
	jlong values[5] = {
		static_cast<jlong>(g_label_frame_timing_count.load(std::memory_order_acquire)),
		static_cast<jlong>(g_label_frame_timing_copy_total_ns.load(std::memory_order_relaxed)),
		static_cast<jlong>(g_label_frame_timing_copy_max_ns.load(std::memory_order_relaxed)),
		static_cast<jlong>(g_label_frame_timing_call_total_ns.load(std::memory_order_relaxed)),
		static_cast<jlong>(g_label_frame_timing_call_max_ns.load(std::memory_order_relaxed)),
	};
	jlongArray result = env->NewLongArray(5);
	if (result == nullptr) return nullptr;
	env->SetLongArrayRegion(result, 0, 5, values);
	return result;
}
#else
extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeSetLabelFrameTiming(
	JNIEnv*, jclass, jboolean) {}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeResetLabelFrameTiming(JNIEnv*, jclass) {}

extern "C" JNIEXPORT jlongArray JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeLabelFrameTiming(
	JNIEnv* env, jclass) {
	jlong values[5] = {0, 0, 0, 0, 0};
	jlongArray result = env->NewLongArray(5);
	if (result == nullptr) return nullptr;
	env->SetLongArrayRegion(result, 0, 5, values);
	return result;
}
#endif

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeStartSketch(
	JNIEnv* env, jclass, jlong handle, jint token, jstring entry_text,
	jstring options_text, jstring preset_text, jboolean input, jstring start_script_text) {
	AndroidHost* host = FromHandle(handle);
	if (host == nullptr || token < 0) return JNI_FALSE;
	const std::string entry = FromJava(env, entry_text);
	if (env->ExceptionCheck()) return JNI_FALSE;
	const std::string options = FromJava(env, options_text);
	if (env->ExceptionCheck()) return JNI_FALSE;
	const std::string preset = FromJava(env, preset_text);
	if (env->ExceptionCheck()) return JNI_FALSE;
	const std::string start_script = FromJava(env, start_script_text);
	if (env->ExceptionCheck()) return JNI_FALSE;
	std::string error;
	const bool posted = host->host.StartSketchAsync(
		static_cast<uint32_t>(token), entry, options, preset, input == JNI_TRUE,
		start_script, &error);
	return posted ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordLabelCrossingHidden(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0)
		host->platform.RecordLabelCrossingHidden(static_cast<uint64_t>(count));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordLabelStaleDropped(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0)
		host->platform.RecordLabelStaleDropped(static_cast<uint64_t>(count));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordLabelSnapshotsDropped(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0)
		host->host.RecordLabelSnapshotsDropped(static_cast<uint64_t>(count));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordLabelBindingCapacityDropped(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0)
		host->host.RecordLabelBindingCapacityDropped(static_cast<uint64_t>(count));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordUiMessageError(
	JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr) host->host.RecordUiMessageError();
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordMessageDroppedPreStart(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0) {
		host->host.RecordMessageDroppedPreStart(static_cast<uint64_t>(count));
	}
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeRecordLabelMalformed(
	JNIEnv*, jclass, jlong handle, jint count) {
	AndroidHost* host = FromHandle(handle);
	if (host != nullptr && count > 0) {
		host->host.RecordLabelMalformed(static_cast<uint64_t>(count));
	}
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_nativehost_NativeHost_nativeDestroy(JNIEnv*, jclass, jlong handle) {
	AndroidHost* host = FromHandle(handle);
	delete host;
}
