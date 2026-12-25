#include "host.h"

#include "blob_urls.h"
#include "close_log.h"
#include "event_loop.h"
#include "host_hooks.h"
#include "js_util.h"
#include "jsc_glue.h"
#include "label_snapshot.h"
#include "null3d.h"
#include "save_files.h"
#include "sound_hooks.h"
#include "text.h"
#include "webgpu/webgpu_bridge.h"
#include "webgpu/webgpu_js.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <system_error>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

std::atomic<Host*> g_host{nullptr};

void ClearHostPointer(Host* host) {
	Host* expected = host;
	g_host.compare_exchange_strong(expected, nullptr, std::memory_order_acq_rel);
}

JSValueRef HostViewUnsubscribe(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return JSValueMakeUndefined(context);
	}
	return loop->host().ViewUnsubscribeHook(*loop, function, context);
}

JSValueRef HostLifecycleUnsubscribe(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return JSValueMakeUndefined(context);
	}
	return loop->host().LifecycleUnsubscribeHook(*loop, function, context);
}

JSValueRef HostInputUnsubscribe(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return JSValueMakeUndefined(context);
	}
	return loop->host().InputUnsubscribeHook(*loop, function, context);
}

JSValueRef HostUiUnsubscribe(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return JSValueMakeUndefined(context);
	}
	return loop->host().UiUnsubscribeHook(*loop, function, context);
}

JSValueRef HostSetJobWorkersYielded(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	Host* host = Host::Current();
	if (host == nullptr) return ThrowError(context, exception, "the null3D host is not active");
	const bool yielded = argc > 0 && JSValueToBoolean(context, argv[0]);
	return JSValueMakeBoolean(context, host->SetJobWorkersYielded(yielded));
}

JSValueRef HostStopJobWorkersThroughControlBlock(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	Host* host = Host::Current();
	if (host == nullptr) return ThrowError(context, exception, "the null3D host is not active");
	return JSValueMakeBoolean(context, host->StopJobWorkersThroughControlBlock());
}

JSValueRef HostWakeJobWorkers(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	Host* host = Host::Current();
	if (host == nullptr) return ThrowError(context, exception, "the null3D host is not active");
	host->WakeJobWorkers();
	return JSValueMakeUndefined(context);
}

bool InstallJobControls(JSContextRef context, JSObjectRef controls, JSValueRef* exception) {
	const struct {
		const char* name;
		JSObjectCallAsFunctionCallback callback;
	} entries[] = {
		{"setJobWorkersYielded", &HostSetJobWorkersYielded},
		{"stopJobWorkersThroughControlBlock", &HostStopJobWorkersThroughControlBlock},
		{"wakeJobWorkers", &HostWakeJobWorkers},
	};
	for (const auto& entry : entries) {
		if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
			return false;
		}
	}
	return true;
}

} // namespace

class FrameHub {
public:
	explicit FrameHub(Platform* platform) : platform_(platform) {}

	void AddLoop(const std::shared_ptr<EventLoop>& loop) {
		std::lock_guard<std::mutex> lock(mutex_);
		if (closed_ || loop == nullptr) return;
		loops_.push_back(loop);
	}

	void OnPlatformFrame(double time_ms) {
		std::vector<std::shared_ptr<EventLoop>> loops;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			if (closed_) return;
			std::vector<std::weak_ptr<EventLoop>> kept;
			kept.reserve(loops_.size());
			for (const std::weak_ptr<EventLoop>& weak : loops_) {
				if (std::shared_ptr<EventLoop> loop = weak.lock()) {
					kept.push_back(loop);
					loops.push_back(loop);
				}
			}
			loops_.swap(kept);
		}
		for (const std::shared_ptr<EventLoop>& loop : loops) loop->PostFrame(time_ms);
	}

	void RequestFrame() {
		Platform* platform = nullptr;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			if (closed_ || platform_ == nullptr) return;
			platform = platform_;
		}
		platform->RequestFrame();
	}

	void RemoveLoop(const EventLoop* loop) {
		std::lock_guard<std::mutex> lock(mutex_);
		std::vector<std::weak_ptr<EventLoop>> kept;
		kept.reserve(loops_.size());
		for (const std::weak_ptr<EventLoop>& weak : loops_) {
			std::shared_ptr<EventLoop> target = weak.lock();
			if (!target || target.get() == loop) continue;
			kept.push_back(weak);
		}
		loops_.swap(kept);
	}

	void Close() {
		std::lock_guard<std::mutex> lock(mutex_);
		closed_ = true;
		loops_.clear();
		platform_ = nullptr;
	}

private:
	std::mutex mutex_;
	bool closed_ = false;
	Platform* platform_ = nullptr;
	std::vector<std::weak_ptr<EventLoop>> loops_;
};


extern "C" double Null3dHostNowCallback() {
	Host* host = g_host.load(std::memory_order_acquire);
	return host != nullptr ? host->Now() : 0.0;
}

extern "C" void Null3dHostWantJobWorkersCallback() {
	Host* host = g_host.load(std::memory_order_acquire);
	if (host != nullptr) host->StartJobWorkers();
}

extern "C" void Null3dHostReportCallback(const char* bytes, size_t length) {
	Host* host = g_host.load(std::memory_order_acquire);
	if (host != nullptr) host->Report(bytes, length);
}

namespace {

// The core keeps one set of callbacks for the life of the process. Each callback looks up the host
// that is open at the time of the call, so one set serves every host.
bool SetCoreCallbacks() {
	static const bool set = [] {
		Null3dHost callbacks{};
		callbacks.now = &Null3dHostNowCallback;
		callbacks.wantJobWorkers = &Null3dHostWantJobWorkersCallback;
		callbacks.report = &Null3dHostReportCallback;
		return null3d_set_host(callbacks);
	}();
	return set;
}

} // namespace

Host::Host(Platform& platform, CloseLog* close_log)
	: platform_(platform), sound_(platform), close_log_(close_log) {}

Host::~Host() {
	platform_.SetViewListener({});
	platform_.SetLifecycleListener({});
	platform_.SetInputNotify({});
	platform_.SetGamepadChangeListener({});
	platform_.SetUiMessageListener({});
	platform_.SetLabelBindListener({});
	if (frame_hub_) {
		platform_.SetFrameCallback(nullptr);
		frame_hub_->Close();
	}
	if (main_loop_) {
		main_loop_->Stop();
		SetMainLoop(nullptr);
	}
	CloseStep("the sound");
	sound_.Close();
	pending_ui_messages_.clear();
	pending_label_frames_.clear();
	{
		std::lock_guard<std::mutex> lock(label_binding_mutex_);
		pending_label_bindings_.clear();
	}
	FreeGpu();
	CloseStep("the threads of the platform");
	frame_hub_.reset();
	memory_.reset();
	memory_object_ = nullptr;
	glue_object_ = nullptr;
	context_ = nullptr;
	ClearHostPointer(this);
}

Host* Host::Current() {
	return g_host.load(std::memory_order_acquire);
}

JSValueRef Host::MakeViewInfoValue(
	JSContextRef context, const ViewInfo& info, JSValueRef* exception) {
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	if (object == nullptr)
		return ThrowError(context, exception, "cannot make a view info object");
	JSValueRef failure = nullptr;
	auto set = [&](const char* name, JSValueRef value) {
		if (failure != nullptr) return;
		if (value == nullptr || !SetJsProperty(context, object, name, value, &failure)) {
			if (failure == nullptr) failure = ThrowError(context, &failure, "cannot set view info");
		}
	};
	set("serial", JSValueMakeNumber(context, static_cast<double>(info.serial)));
	set("viewToken", JSValueMakeNumber(context, static_cast<double>(info.view_token)));
	set("width", JSValueMakeNumber(context, info.width));
	set("height", JSValueMakeNumber(context, info.height));
	set("pixelRatio", JSValueMakeNumber(context, info.pixel_ratio));
	JSObjectRef insets = JSObjectMake(context, nullptr, nullptr);
	if (insets == nullptr) {
		if (failure == nullptr) failure = ThrowError(context, &failure, "cannot make view insets");
	} else {
		SetJsProperty(context, insets, "top", JSValueMakeNumber(context, info.insets.top), &failure);
		SetJsProperty(context, insets, "right", JSValueMakeNumber(context, info.insets.right), &failure);
		SetJsProperty(context, insets, "bottom", JSValueMakeNumber(context, info.insets.bottom), &failure);
		SetJsProperty(context, insets, "left", JSValueMakeNumber(context, info.insets.left), &failure);
		set("insets", insets);
	}
	const char* orientation = info.landscape ? "landscape" : "portrait";
	set("orientation", MakeJsStringValue(context, orientation, std::strlen(orientation)));
	set("visible", JSValueMakeBoolean(context, info.visible));
	set("focused", JSValueMakeBoolean(context, info.focused));
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return JSValueMakeUndefined(context);
	}
	return object;
}

bool Host::ValidateSceneToken(
	JSContextRef context, size_t argc, const JSValueRef argv[], size_t index, bool optional,
	JSValueRef* exception) {
	if (index >= argc) {
		if (optional) return true;
		ThrowTypeError(context, exception, "the scene canvas token is required");
		return false;
	}
	const JSValueRef value = argv[index];
	if (optional && JSValueIsUndefined(context, value)) return true;
	if (!JSValueIsNumber(context, value)) {
		ThrowTypeError(context, exception, "the scene canvas token must be a number");
		return false;
	}
	JSValueRef failure = nullptr;
	const double token = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	if (!std::isfinite(token) || token < 1 || std::floor(token) != token ||
		token != static_cast<double>(scene_canvas_token_)) {
		ThrowError(
			context, exception,
			"the native host supports view and input only for the scene canvas");
		return false;
	}
	return true;
}

JSValueRef Host::ViewInfoHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (!ValidateSceneToken(context, argc, argv, 0, true, exception)) {
		return JSValueMakeUndefined(context);
	}
	return MakeViewInfoValue(context, platform_.View(), exception);
}

JSValueRef Host::ViewTokenHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (!ValidateSceneToken(context, argc, argv, 0, true, exception)) {
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeNumber(context, static_cast<double>(platform_.View().view_token));
}

JSValueRef Host::ViewUnsubscribeHook(EventLoop& loop, JSObjectRef function, JSContextRef context) {
	(void)context;
	auto found = view_unsubscribe_ids_.find(function);
	if (found == view_unsubscribe_ids_.end()) return JSValueMakeUndefined(context);
	const uint32_t id = found->second;
	view_unsubscribe_ids_.erase(found);
	auto entry = view_observers_.find(id);
	if (entry != view_observers_.end()) {
		loop.UnprotectTracked(entry->second.handler);
		loop.UnprotectTracked(entry->second.unsubscribe);
		view_observers_.erase(entry);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef Host::ViewObserveHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef handler = ToCallable(
		context, argc > 1 ? argv[1] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSValueRef initial = MakeViewInfoValue(context, platform_.View(), exception);
	if (exception != nullptr && *exception != nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostViewUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	view_observers_[id] = ObserverEntry{handler, unsubscribe};
	view_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	loop.ProtectTracked(initial);
	JSValueRef argument = initial;
	loop.InvokeCallback(handler, 1, &argument, "view observer");
	loop.UnprotectTracked(initial);
	return unsubscribe;
}

JSValueRef Host::LifecycleHiddenHook(JSContextRef context) {
	return JSValueMakeBoolean(context, lifecycle_hidden_.load(std::memory_order_acquire));
}

JSValueRef Host::LifecycleUnsubscribeHook(
	EventLoop& loop, JSObjectRef function, JSContextRef context) {
	auto found = lifecycle_unsubscribe_ids_.find(function);
	if (found == lifecycle_unsubscribe_ids_.end()) return JSValueMakeUndefined(context);
	const uint32_t id = found->second;
	lifecycle_unsubscribe_ids_.erase(found);
	auto entry = lifecycle_observers_.find(id);
	if (entry != lifecycle_observers_.end()) {
		loop.UnprotectTracked(entry->second.handler);
		loop.UnprotectTracked(entry->second.unsubscribe);
		lifecycle_observers_.erase(entry);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef Host::LifecycleObserveHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	JSObjectRef handler = ToCallable(
		context, argc > 0 ? argv[0] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostLifecycleUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	lifecycle_observers_[id] = ObserverEntry{handler, unsubscribe};
	lifecycle_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	return unsubscribe;
}

void Host::NotifyViewObservers(const ViewInfo& info) {
	const uint32_t current_token = DropPendingLabelBindingsForCurrent();
	DropPendingUiMessagesExcept(current_token);
	DropPendingLabelFramesExcept(current_token);
	if (!main_loop_ || main_loop_->context() == nullptr) return;
	JSContextRef context = main_loop_->context();
	JSValueRef failure = nullptr;
	JSValueRef argument = MakeViewInfoValue(context, info, &failure);
	if (failure != nullptr) {
		main_loop_->ReportException(context, failure, "view observer");
		return;
	}
	main_loop_->ProtectTracked(argument);
	std::vector<uint32_t> ids;
	ids.reserve(view_observers_.size());
	for (const auto& entry : view_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = view_observers_.find(id);
		if (found == view_observers_.end()) continue;
		main_loop_->InvokeCallback(found->second.handler, 1, &argument, "view observer");
	}
	main_loop_->UnprotectTracked(argument);
}

void Host::ApplyLifecycleHidden(LifecycleEvent event) {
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
}

std::shared_ptr<void> Host::HoldForSave() {
	open_saves_->fetch_add(1, std::memory_order_acq_rel);
	return std::shared_ptr<void>(open_saves_.get(), [open = open_saves_](void*) {
		open->fetch_sub(1, std::memory_order_acq_rel);
	});
}

void Host::BeginScriptSave() {
	script_saves_.push_back(HoldForSave());
}

void Host::EndScriptSave() {
	if (script_saves_.empty()) return;
	// The work that ends here can have sent a worker something to save.
	if (close_heard()) HoldForWorkerMessages();
	script_saves_.pop_back();
}

void Host::NotifyLifecycleObservers(LifecycleEvent event) {
	bool visibility = false;
	bool hidden = false;
	switch (event) {
	case LifecycleEvent::Hidden:
	case LifecycleEvent::FocusLost:
		visibility = true;
		hidden = true;
		break;
	case LifecycleEvent::Shown:
	case LifecycleEvent::FocusGained:
		visibility = true;
		hidden = false;
		break;
	default:
		break;
	}
	if (visibility &&
		lifecycle_notified_hidden_.exchange(hidden, std::memory_order_acq_rel) == hidden)
		return;
	if (!main_loop_ || main_loop_->context() == nullptr) return;
	const char* name = "hidden";
	switch (event) {
	case LifecycleEvent::Hidden:
	case LifecycleEvent::FocusLost: name = "hidden"; break;
	case LifecycleEvent::Shown:
	case LifecycleEvent::FocusGained: name = "shown"; break;
	case LifecycleEvent::SurfaceLost: name = "surface-lost"; break;
	case LifecycleEvent::SurfaceRestored: name = "surface-restored"; break;
	case LifecycleEvent::MemoryWarning: name = "memory-warning"; break;
	case LifecycleEvent::Closing: name = "closing"; break;
	}
	if (leaving()) close_heard_.store(true, std::memory_order_release);
	JSContextRef context = main_loop_->context();
	JSValueRef argument = MakeJsStringValue(context, name, std::strlen(name));
	if (argument == nullptr) {
		ThrowError(context, nullptr, "cannot make a lifecycle event name");
		return;
	}
	main_loop_->ProtectTracked(argument);
	std::vector<uint32_t> ids;
	ids.reserve(lifecycle_observers_.size());
	for (const auto& entry : lifecycle_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = lifecycle_observers_.find(id);
		if (found == lifecycle_observers_.end()) continue;
		main_loop_->InvokeCallback(found->second.handler, 1, &argument, "lifecycle observer");
	}
	main_loop_->UnprotectTracked(argument);
	if (event == LifecycleEvent::Closing) HoldForWorkerMessages();
}

JSValueRef Host::MakeInputEventValue(
	JSContextRef context, const InputEvent& event, JSValueRef* exception) {
	const char* kind = nullptr;
	bool pointer_event = false;
	switch (event.type) {
	case InputEventType::PointerDown: kind = "pointerdown"; pointer_event = true; break;
	case InputEventType::PointerMove: kind = "pointermove"; pointer_event = true; break;
	case InputEventType::PointerUp: kind = "pointerup"; pointer_event = true; break;
	case InputEventType::PointerLeave: kind = "pointerleave"; pointer_event = true; break;
	case InputEventType::PointerLock: kind = "pointerlock"; pointer_event = true; break;
	case InputEventType::Wheel: kind = "wheel"; break;
	case InputEventType::KeyDown: kind = "keydown"; break;
	case InputEventType::KeyUp: kind = "keyup"; break;
	default: return nullptr;
	}
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	if (object == nullptr)
		return ThrowError(context, exception, "cannot make an input event object");
	JSValueRef failure = nullptr;
	auto set = [&](const char* name, JSValueRef value) {
		if (failure != nullptr) return;
		if (value == nullptr || !SetJsProperty(context, object, name, value, &failure)) {
			if (failure == nullptr) failure = ThrowError(context, &failure, "cannot set input event");
		}
	};
	const char* pointer_kind = "mouse";
	if (event.pointer.kind == PointerKind::Pen) pointer_kind = "pen";
	else if (event.pointer.kind == PointerKind::Touch) pointer_kind = "touch";
	const bool locked = event.type == InputEventType::PointerLock
		? event.locked
		: (pointer_event && (event.locked || pointer_locked_.load(std::memory_order_acquire)));
	const bool movement_position = pointer_event && event.type != InputEventType::PointerLock && locked;
	set("kind", MakeJsStringValue(context, kind, std::strlen(kind)));
	set("pointerId", JSValueMakeNumber(context, event.pointer_id));
	set("pointerType", MakeJsStringValue(context, pointer_kind, std::strlen(pointer_kind)));
	set("primary", JSValueMakeBoolean(context, event.pointer.primary));
	set("x", JSValueMakeNumber(context, movement_position ? event.pointer.movement_x : event.x));
	set("y", JSValueMakeNumber(context, movement_position ? event.pointer.movement_y : event.y));
	set("movementX", JSValueMakeNumber(context, event.pointer.movement_x));
	set("movementY", JSValueMakeNumber(context, event.pointer.movement_y));
	set("button", JSValueMakeNumber(context, event.pointer.button));
	set("buttons", JSValueMakeNumber(context, event.pointer.buttons));
	set("modifiers", JSValueMakeNumber(context, event.pointer.modifiers));
	set("wheelDeltaX", JSValueMakeNumber(context, event.wheel_x));
	set("wheelDeltaY", JSValueMakeNumber(context, event.wheel_y));
	set("key", MakeJsStringValue(context, event.key.data(), event.key.size()));
	set("repeat", JSValueMakeBoolean(context, event.key_repeat));
	set("locked", JSValueMakeBoolean(context, locked));
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return JSValueMakeUndefined(context);
	}
	return object;
}

bool Host::EnsureGamepadCache(JSContextRef context, JSValueRef* exception) {
	if (gamepads_cache_ != nullptr) return true;
	if (main_loop_ == nullptr) {
		ThrowError(context, exception, "the host is not initialized");
		return false;
	}
	JSStringRef slot_key = JSStringCreateWithUTF8CString("slot");
	JSStringRef connected_key = JSStringCreateWithUTF8CString("connected");
	JSStringRef buttons_key = JSStringCreateWithUTF8CString("buttons");
	JSStringRef axes_key = JSStringCreateWithUTF8CString("axes");
	if (slot_key == nullptr || connected_key == nullptr || buttons_key == nullptr ||
		axes_key == nullptr) {
		if (slot_key != nullptr) JSStringRelease(slot_key);
		if (connected_key != nullptr) JSStringRelease(connected_key);
		if (buttons_key != nullptr) JSStringRelease(buttons_key);
		if (axes_key != nullptr) JSStringRelease(axes_key);
		ThrowError(context, exception, "cannot make the gamepad property names");
		return false;
	}
	JSValueRef objects[4] = {};
	JSObjectRef created_objects[4] = {};
	JSObjectRef created_buttons[4] = {};
	JSObjectRef created_axes[4] = {};
	auto cleanup = [&] {
		for (int slot = 0; slot < 4; slot++) {
			created_objects[slot] = nullptr;
			created_buttons[slot] = nullptr;
			created_axes[slot] = nullptr;
		}
		JSStringRelease(slot_key);
		JSStringRelease(connected_key);
		JSStringRelease(buttons_key);
		JSStringRelease(axes_key);
	};
	for (uint32_t slot = 0; slot < 4; slot++) {
		JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
		if (object == nullptr) {
			cleanup();
			ThrowError(context, exception, "cannot make a gamepad object");
			return false;
		}
		JSObjectSetProperty(
			context, object, slot_key, JSValueMakeNumber(context, slot), kJSPropertyAttributeNone,
			exception);
		JSObjectSetProperty(
			context, object, connected_key, JSValueMakeBoolean(context, false),
			kJSPropertyAttributeNone, exception);
		if (exception != nullptr && *exception != nullptr) {
			cleanup();
			return false;
		}
		JSValueRef button_values[17];
		for (size_t index = 0; index < 17; index++) button_values[index] = JSValueMakeNumber(context, 0);
		JSObjectRef buttons = JSObjectMakeArray(context, 17, button_values, exception);
		if (buttons == nullptr || (exception != nullptr && *exception != nullptr)) {
			cleanup();
			if (exception != nullptr && *exception == nullptr)
				ThrowError(context, exception, "cannot make gamepad buttons");
			return false;
		}
		JSValueRef axis_values[4];
		for (size_t index = 0; index < 4; index++) axis_values[index] = JSValueMakeNumber(context, 0);
		JSObjectRef axes = JSObjectMakeArray(context, 4, axis_values, exception);
		if (axes == nullptr || (exception != nullptr && *exception != nullptr)) {
			cleanup();
			if (exception != nullptr && *exception == nullptr)
				ThrowError(context, exception, "cannot make gamepad axes");
			return false;
		}
		JSObjectSetProperty(
			context, object, buttons_key, buttons, kJSPropertyAttributeNone, exception);
		JSObjectSetProperty(context, object, axes_key, axes, kJSPropertyAttributeNone, exception);
		if (exception != nullptr && *exception != nullptr) {
			cleanup();
			return false;
		}
		created_objects[slot] = object;
		created_buttons[slot] = buttons;
		created_axes[slot] = axes;
		objects[slot] = object;
	}
	JSObjectRef array = JSObjectMakeArray(context, 4, objects, exception);
	if (array == nullptr || (exception != nullptr && *exception != nullptr)) {
		// Objects remain referenced only by the local array values until here.
		cleanup();
		if (exception != nullptr && *exception == nullptr)
			ThrowError(context, exception, "cannot make the gamepad array");
		return false;
	}
	for (uint32_t slot = 0; slot < 4; slot++) {
		gamepad_objects_[slot] = created_objects[slot];
		gamepad_buttons_[slot] = created_buttons[slot];
		gamepad_axes_[slot] = created_axes[slot];
	}
	gamepad_slot_key_ = slot_key;
	gamepad_connected_key_ = connected_key;
	gamepad_buttons_key_ = buttons_key;
	gamepad_axes_key_ = axes_key;
	gamepads_cache_ = array;
	main_loop_->ProtectTracked(array);
	return true;
}

void Host::ClearGamepadCache() {
	if (gamepads_cache_ != nullptr && main_loop_ != nullptr)
		main_loop_->UnprotectTracked(gamepads_cache_);
	gamepads_cache_ = nullptr;
	for (int slot = 0; slot < 4; slot++) {
		gamepad_objects_[slot] = nullptr;
		gamepad_buttons_[slot] = nullptr;
		gamepad_axes_[slot] = nullptr;
	}
	if (gamepad_slot_key_ != nullptr) JSStringRelease(gamepad_slot_key_);
	if (gamepad_connected_key_ != nullptr) JSStringRelease(gamepad_connected_key_);
	if (gamepad_buttons_key_ != nullptr) JSStringRelease(gamepad_buttons_key_);
	if (gamepad_axes_key_ != nullptr) JSStringRelease(gamepad_axes_key_);
	gamepad_slot_key_ = nullptr;
	gamepad_connected_key_ = nullptr;
	gamepad_buttons_key_ = nullptr;
	gamepad_axes_key_ = nullptr;
	gamepad_readings_.clear();
}

JSValueRef Host::InputObserveSceneHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception))
		return JSValueMakeUndefined(context);
	JSObjectRef handler = ToCallable(
		context, argc > 1 ? argv[1] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostInputUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	input_observers_[id] = ObserverEntry{handler, unsubscribe};
	input_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	return unsubscribe;
}

JSValueRef Host::InputObservePointerLockHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception))
		return JSValueMakeUndefined(context);
	JSObjectRef handler = ToCallable(
		context, argc > 1 ? argv[1] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostInputUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	pointer_lock_observers_[id] = ObserverEntry{handler, unsubscribe};
	pointer_lock_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	const bool locked = pointer_locked_.load(std::memory_order_acquire);
	JSValueRef argument = JSValueMakeBoolean(context, locked);
	loop.InvokeCallback(handler, 1, &argument, "pointer lock observer");
	return unsubscribe;
}

JSValueRef Host::InputObserveGamepadsHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception))
		return JSValueMakeUndefined(context);
	JSObjectRef handler = ToCallable(
		context, argc > 1 ? argv[1] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostInputUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	gamepad_observers_[id] = ObserverEntry{handler, unsubscribe};
	gamepad_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	return unsubscribe;
}

JSValueRef Host::InputUnsubscribeHook(
	EventLoop& loop, JSObjectRef function, JSContextRef context) {
	auto remove = [&](std::map<uint32_t, ObserverEntry>& observers,
					  std::map<JSObjectRef, uint32_t>& ids) -> bool {
		auto found = ids.find(function);
		if (found == ids.end()) return false;
		const uint32_t id = found->second;
		ids.erase(found);
		auto entry = observers.find(id);
		if (entry != observers.end()) {
			loop.UnprotectTracked(entry->second.handler);
			loop.UnprotectTracked(entry->second.unsubscribe);
			observers.erase(entry);
		}
		return true;
	};
	if (!remove(input_observers_, input_unsubscribe_ids_) &&
		!remove(pointer_lock_observers_, pointer_lock_unsubscribe_ids_) &&
		!remove(gamepad_observers_, gamepad_unsubscribe_ids_)) {
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef Host::UiSendMessageHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (context == nullptr) return JSValueMakeUndefined(context);
	const JSValueRef name_value = argc > 0 ? argv[0] : JSValueMakeUndefined(context);
	const JSValueRef json_value = argc > 1 ? argv[1] : JSValueMakeUndefined(context);
	if (!JSValueIsString(context, name_value) || !JSValueIsString(context, json_value)) {
		ThrowTypeError(context, exception, "a UI message needs a string name and JSON text");
		return JSValueMakeUndefined(context);
	}
	std::string name;
	std::string json;
	if (!JsValueToUtf8(context, name_value, name, exception) ||
		!JsValueToUtf8(context, json_value, json, exception)) {
		return JSValueMakeUndefined(context);
	}
	platform_.PostUiMessage(name, json);
	return JSValueMakeUndefined(context);
}

JSValueRef Host::UiOnMessageHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	JSObjectRef handler = ToCallable(
		context, argc > 0 ? argv[0] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostUiUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	ui_message_observers_[id] = ObserverEntry{handler, unsubscribe};
	ui_message_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	if (!pending_ui_messages_.empty() && !ui_message_flush_scheduled_) {
		ui_message_flush_scheduled_ = true;
		std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
		if (!loop.Post([weak_loop]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().FlushPendingUiMessages();
			})) {
			ui_message_flush_scheduled_ = false;
		}
	}
	return unsubscribe;
}

JSValueRef Host::UiObserveLabelBindingsHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	JSObjectRef handler = ToCallable(
		context, argc > 0 ? argv[0] : JSValueMakeUndefined(context), exception);
	if (handler == nullptr) return JSValueMakeUndefined(context);
	JSStringRef name = MakeJsString("unsubscribe", 11);
	if (name == nullptr) return ThrowError(context, exception, "cannot make the unsubscribe function");
	JSObjectRef unsubscribe =
		JSObjectMakeFunctionWithCallback(context, name, &HostUiUnsubscribe);
	JSStringRelease(name);
	if (unsubscribe == nullptr)
		return ThrowError(context, exception, "cannot make the unsubscribe function");
	const uint32_t id = next_observer_id_++;
	label_binding_observers_[id] = ObserverEntry{handler, unsubscribe};
	label_binding_unsubscribe_ids_[unsubscribe] = id;
	loop.ProtectTracked(handler);
	loop.ProtectTracked(unsubscribe);
	label_binding_observers_count_.fetch_add(1, std::memory_order_acq_rel);
	bool schedule = false;
	{
		std::lock_guard<std::mutex> lock(label_binding_mutex_);
		if (!pending_label_bindings_.empty() && !label_binding_flush_scheduled_) {
			label_binding_flush_scheduled_ = true;
			schedule = true;
		}
	}
	if (schedule) {
		std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
		if (!loop.Post([weak_loop]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().FlushPendingLabelBindings();
			})) {
			std::lock_guard<std::mutex> lock(label_binding_mutex_);
			label_binding_flush_scheduled_ = false;
		}
	}
	return unsubscribe;
}

JSValueRef Host::UiUnsubscribeHook(
	EventLoop& loop, JSObjectRef function, JSContextRef context) {
	auto remove = [&](std::map<uint32_t, ObserverEntry>& observers,
					  std::map<JSObjectRef, uint32_t>& ids) -> bool {
		auto found = ids.find(function);
		if (found == ids.end()) return false;
		const uint32_t id = found->second;
		ids.erase(found);
		auto entry = observers.find(id);
		if (entry != observers.end()) {
			loop.UnprotectTracked(entry->second.handler);
			loop.UnprotectTracked(entry->second.unsubscribe);
			observers.erase(entry);
		}
		return true;
	};
	if (remove(ui_message_observers_, ui_message_unsubscribe_ids_))
		return JSValueMakeUndefined(context);
	if (remove(label_binding_observers_, label_binding_unsubscribe_ids_))
		label_binding_observers_count_.fetch_sub(1, std::memory_order_acq_rel);
	return JSValueMakeUndefined(context);
}

JSValueRef Host::UiSendLabelFrameHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	std::vector<uint8_t> bytes;
	if (!CopyArrayBufferBytes(
			loop, argc > 0 ? argv[0] : JSValueMakeUndefined(context), &bytes, exception)) {
		return JSValueMakeUndefined(context);
	}
	LabelSnapshotHeader header;
	std::string error;
	if (!ValidateLabelSnapshotHeader(bytes.data(), bytes.size(), &header, &error)) {
		RecordLabelMalformed();
		ThrowError(context, exception, "invalid label snapshot: " + error);
		return JSValueMakeUndefined(context);
	}
	LabelFrame frame;
	frame.view_token = header.view_token;
	frame.binding_epoch = header.binding_epoch;
	frame.presented_frame = header.presented_frame;
	frame.bytes = std::move(bytes);
	const bool schedule = pending_label_frames_.find(header.view_token) == pending_label_frames_.end();
	if (!schedule) RecordLabelSnapshotsDropped();
	pending_label_frames_[header.view_token] = std::move(frame);
	if (schedule) {
		std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
		const uint32_t token = header.view_token;
		if (!loop.Post([weak_loop, token]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().FlushPendingLabelFrame(token);
			})) {
			pending_label_frames_.erase(token);
		}
	}
	return JSValueMakeUndefined(context);
}

JSValueRef Host::UiClearLabelsHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	const JSValueRef value = argc > 0 ? argv[0] : JSValueMakeUndefined(context);
	JSValueRef failure = nullptr;
	const double number = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return JSValueMakeUndefined(context);
	}
	if (!std::isfinite(number) || number < 0 || number > 4294967295.0 ||
		number != std::floor(number)) {
		ThrowError(context, exception, "the label view token must be a non-negative integer");
		return JSValueMakeUndefined(context);
	}
	platform_.ClearUiBindings(static_cast<uint32_t>(number));
	return JSValueMakeUndefined(context);
}

JSValueRef Host::UiStatsHook(JSContextRef context, JSValueRef* exception) {
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr)
		return ThrowError(context, exception, "cannot make the UI stats object");
	const UiCounters sink = platform_.UiStats();
	const uint64_t snapshots_stale =
		ui_label_snapshots_stale_.load(std::memory_order_relaxed) + sink.label_stale_dropped;
	const struct {
		const char* name;
		uint64_t value;
	} fields[] = {
		{"messageErrors", ui_message_errors_.load(std::memory_order_relaxed)},
		{"messageDroppedPreStart", ui_message_dropped_prestart_.load(std::memory_order_relaxed)},
		{"labelBindingsStale", ui_label_bindings_stale_.load(std::memory_order_relaxed)},
		{"labelBindingsEarlyDropped",
		 ui_label_bindings_early_dropped_.load(std::memory_order_relaxed)},
		{"labelBindingsCapacityDropped",
		 ui_label_bindings_capacity_dropped_.load(std::memory_order_relaxed)},
		{"labelSnapshotsDropped", ui_label_snapshots_dropped_.load(std::memory_order_relaxed)},
		{"labelSnapshotsStale", snapshots_stale},
		{"labelMalformed", ui_label_malformed_.load(std::memory_order_relaxed)},
		{"labelCrossingHidden", sink.label_crossing_hidden},
	};
	for (const auto& field : fields) {
		if (!SetJsProperty(
				context, result, field.name,
				JSValueMakeNumber(context, static_cast<double>(field.value)), exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	return result;
}

namespace {
constexpr size_t kMaxPendingUiMessages = 256;
}

namespace {

constexpr size_t kMaxNetworkRequestHeaders = 65536;

JSValueRef MakeNetworkErrorValue(JSContextRef context, const std::string& message) {
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSValueRef failure = nullptr;
	JSObjectRef error = JSObjectMakeError(
		context, argument != nullptr ? 1 : 0, argument != nullptr ? &argument : nullptr, &failure);
	if (error != nullptr && failure == nullptr) return error;
	return MakeJsStringValue(context, message.data(), message.size());
}

bool ReadNetworkProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef* out,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make a network request property name");
		return false;
	}
	*out = JSObjectGetProperty(context, object, key, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

bool ReadNetworkIndex(
	JSContextRef context, JSValueRef value, const char* name, uint64_t* out,
	JSValueRef* exception) {
	if (value == nullptr) {
		ThrowError(context, exception, std::string(name) + " must be a non-negative integer");
		return false;
	}
	JSValueRef failure = nullptr;
	const double number = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	if (!std::isfinite(number) || number < 0 || number != std::floor(number) ||
		number > 9007199254740991.0) {
		ThrowError(context, exception, std::string(name) + " must be a non-negative integer");
		return false;
	}
	*out = static_cast<uint64_t>(number);
	return true;
}

bool IsHttpUrl(const std::string& url) {
	auto startsWith = [&](const char* prefix) {
		const size_t length = std::strlen(prefix);
		if (url.size() <= length) return false;
		for (size_t i = 0; i < length; i++) {
			char c = url[i];
			if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
			if (c != prefix[i]) return false;
		}
		return true;
	};
	return startsWith("http://") || startsWith("https://");
}

bool HasHeaderBreak(const std::string& text) {
	for (const char c : text) {
		if (c == '\r' || c == '\n' || c == '\0') return true;
	}
	return false;
}

std::string UpperAscii(std::string text) {
	for (char& c : text) {
		if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
	}
	return text;
}

bool IsHttpToken(const std::string& text) {
	if (text.empty()) return false;
	for (const unsigned char c : text) {
		const bool digit = c >= '0' && c <= '9';
		const bool alpha = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
		const bool special = c == '!' || c == '#' || c == '$' || c == '%' || c == '&' ||
			c == '\'' || c == '*' || c == '+' || c == '-' || c == '.' || c == '^' || c == '_' ||
			c == '`' || c == '|' || c == '~';
		if (!digit && !alpha && !special) return false;
	}
	return true;
}

bool NormalizeNetworkMethod(const std::string& method, std::string* out) {
	if (!IsHttpToken(method)) return false;
	const std::string upper = UpperAscii(method);
	if (upper == "TRACE" || upper == "CONNECT" || upper == "TRACK") return false;
	if (upper == "GET" || upper == "HEAD" || upper == "POST" || upper == "PUT" ||
		upper == "DELETE" || upper == "OPTIONS") {
		*out = upper;
	} else {
		*out = method;
	}
	return true;
}

} // namespace

JSValueRef Host::NetworkFetchHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	const JSValueRef request_value = argc > 0 ? argv[0] : JSValueMakeUndefined(context);
	if (!JSValueIsObject(context, request_value)) {
		return ThrowTypeError(context, exception, "networkFetch expects a request object");
	}
	JSObjectRef request = JSValueToObject(context, request_value, exception);
	if (request == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}

	JSValueRef value = nullptr;
	if (!ReadNetworkProperty(context, request, "id", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t id = 0;
	if (!ReadNetworkIndex(context, value, "network request id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReadNetworkProperty(context, request, "method", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (value == nullptr || !JSValueIsString(context, value)) {
		return ThrowTypeError(context, exception, "network request method must be a string");
	}
	std::string method_input;
	if (!JsValueToUtf8(context, value, method_input, exception)) return JSValueMakeUndefined(context);
	std::string method;
	if (!NormalizeNetworkMethod(method_input, &method)) {
		return ThrowTypeError(
			context, exception, "network request method is not a supported HTTP method");
	}
	if (!ReadNetworkProperty(context, request, "url", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (value == nullptr || !JSValueIsString(context, value)) {
		return ThrowTypeError(context, exception, "network request URL must be a string");
	}
	std::string url;
	if (!JsValueToUtf8(context, value, url, exception)) return JSValueMakeUndefined(context);
	if (!IsHttpUrl(url)) {
		return ThrowError(context, exception, "network fetch supports only http and https URLs");
	}
	if (!ReadNetworkProperty(context, request, "body", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	bool has_body = false;
	std::vector<uint8_t> request_body;
	if (value != nullptr && !JSValueIsUndefined(context, value) && !JSValueIsNull(context, value)) {
		if (!JSValueIsObject(context, value)) {
			return ThrowTypeError(context, exception, "network request body must be an ArrayBuffer");
		}
		JSValueRef type_failure = nullptr;
		const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, &type_failure);
		if (type_failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = type_failure;
			return JSValueMakeUndefined(context);
		}
		if (type != kJSTypedArrayTypeArrayBuffer) {
			return ThrowTypeError(context, exception, "network request body must be an ArrayBuffer");
		}
		JSObjectRef buffer = JSValueToObject(context, value, exception);
		if (buffer == nullptr || (exception != nullptr && *exception != nullptr)) {
			return JSValueMakeUndefined(context);
		}
		JSValueRef length_failure = nullptr;
		const size_t byte_length = JSObjectGetArrayBufferByteLength(context, buffer, &length_failure);
		if (length_failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = length_failure;
			return JSValueMakeUndefined(context);
		}
		if (static_cast<uint64_t>(byte_length) > kMaxNetworkRequestBodyBytes) {
			return ThrowError(
				context, exception,
				"request body exceeds the " +
					std::to_string(kMaxNetworkRequestBodyBytes) + "-byte limit");
		}
		if (!CopyArrayBufferBytes(loop, value, &request_body, exception)) {
			return JSValueMakeUndefined(context);
		}
		has_body = true;
	}
	if ((method == "GET" || method == "HEAD") && has_body) {
		return ThrowTypeError(
			context, exception, "GET and HEAD network requests cannot have a body");
	}
	bool keepalive = false;
	if (!ReadNetworkProperty(context, request, "keepalive", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (value != nullptr && !JSValueIsUndefined(context, value) && !JSValueIsNull(context, value)) {
		if (!JSValueIsBoolean(context, value)) {
			return ThrowTypeError(context, exception, "network request keepalive must be a boolean");
		}
		keepalive = JSValueToBoolean(context, value);
	}
	bool follow_redirects = true;
	if (!ReadNetworkProperty(context, request, "redirect", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (value != nullptr && !JSValueIsUndefined(context, value) && !JSValueIsNull(context, value)) {
		if (!JSValueIsString(context, value)) {
			return ThrowTypeError(context, exception, "network request redirect must be a string");
		}
		std::string redirect;
		if (!JsValueToUtf8(context, value, redirect, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (redirect == "error") follow_redirects = false;
		else if (redirect != "follow") {
			return ThrowError(context, exception, "network request redirect must be follow or error");
		}
	}
	if (!ReadNetworkProperty(context, request, "headers", &value, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<std::pair<std::string, std::string>> headers;
	if (value != nullptr && !JSValueIsUndefined(context, value) && !JSValueIsNull(context, value)) {
		if (!JSValueIsObject(context, value) || !JSValueIsArray(context, value)) {
			return ThrowTypeError(context, exception, "network request headers must be an array");
		}
		JSObjectRef array = JSValueToObject(context, value, exception);
		if (array == nullptr || (exception != nullptr && *exception != nullptr)) {
			return JSValueMakeUndefined(context);
		}
		JSValueRef length_value = nullptr;
		if (!ReadNetworkProperty(context, array, "length", &length_value, exception)) {
			return JSValueMakeUndefined(context);
		}
		uint64_t length = 0;
		if (!ReadNetworkIndex(context, length_value, "network request header count", &length, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (length > kMaxNetworkRequestHeaders) {
			return ThrowError(context, exception, "the network request has too many headers");
		}
		headers.reserve(static_cast<size_t>(length));
		for (uint64_t index = 0; index < length; index++) {
			JSValueRef item_value = JSObjectGetPropertyAtIndex(
				context, array, static_cast<unsigned>(index), exception);
			if (item_value == nullptr || (exception != nullptr && *exception != nullptr)) {
				return JSValueMakeUndefined(context);
			}
			if (!JSValueIsObject(context, item_value) || !JSValueIsArray(context, item_value)) {
				return ThrowTypeError(
					context, exception, "each network request header must be a [name, value] pair");
			}
			JSObjectRef pair = JSValueToObject(context, item_value, exception);
			if (pair == nullptr || (exception != nullptr && *exception != nullptr)) {
				return JSValueMakeUndefined(context);
			}
			JSValueRef pair_length_value = nullptr;
			if (!ReadNetworkProperty(context, pair, "length", &pair_length_value, exception)) {
				return JSValueMakeUndefined(context);
			}
			double pair_length = 0;
			JSValueRef pair_length_failure = nullptr;
			pair_length = JSValueToNumber(context, pair_length_value, &pair_length_failure);
			if (pair_length_failure != nullptr ||
				!std::isfinite(pair_length) || pair_length != 2) {
				return ThrowTypeError(
					context, exception, "each network request header must be a [name, value] pair");
			}
			JSValueRef name_value = JSObjectGetPropertyAtIndex(context, pair, 0, exception);
			if (name_value == nullptr || (exception != nullptr && *exception != nullptr)) {
				return JSValueMakeUndefined(context);
			}
			JSValueRef header_value = JSObjectGetPropertyAtIndex(context, pair, 1, exception);
			if (header_value == nullptr || (exception != nullptr && *exception != nullptr)) {
				return JSValueMakeUndefined(context);
			}
			if (!JSValueIsString(context, name_value) || !JSValueIsString(context, header_value)) {
				return ThrowTypeError(
					context, exception, "network request header names and values must be strings");
			}
			std::string name;
			std::string header_text;
			if (!JsValueToUtf8(context, name_value, name, exception) ||
				!JsValueToUtf8(context, header_value, header_text, exception)) {
				return JSValueMakeUndefined(context);
			}
			if (name.empty()) {
				return ThrowError(context, exception, "network request header names must not be empty");
			}
			if (HasHeaderBreak(name) || HasHeaderBreak(header_text)) {
				return ThrowError(
					context, exception, "network request headers cannot contain control characters");
			}
			headers.emplace_back(std::move(name), std::move(header_text));
		}
	}
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise = JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
	if (promise == nullptr || resolve == nullptr || reject == nullptr ||
		(exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	auto waiter = std::make_shared<NetworkWaiter>();
	waiter->id = id;
	waiter->url = url;
	waiter->resolve = resolve;
	waiter->reject = reject;
	waiter->platform_id = next_platform_network_id_.fetch_add(1, std::memory_order_relaxed);
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		const auto key = std::make_pair(static_cast<const EventLoop*>(&loop), id);
		if (network_waiters_.find(key) != network_waiters_.end()) {
			return ThrowError(
				context, exception, "a network request with this id is already active");
		}
		network_waiters_[key] = waiter;
	}
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	if (has_body || keepalive) waiter->hold = HoldForSave();

	NetworkRequest request_details;
	request_details.id = waiter->platform_id;
	request_details.method = method;
	request_details.url = url;
	request_details.headers = std::move(headers);
	request_details.has_body = has_body;
	request_details.body = std::move(request_body);
	request_details.follow_redirects = follow_redirects;
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	try {
		platform_.Fetch(std::move(request_details), [weak_loop, waiter](NetworkResult result) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			auto shared = std::make_shared<NetworkResult>(std::move(result));
			target->Post([weak_loop, waiter, shared]() {
				if (std::shared_ptr<EventLoop> loop_target = weak_loop.lock()) {
					loop_target->host().CompleteNetworkRequest(
						*loop_target, waiter, std::move(*shared));
				}
			});
		});
	} catch (const std::exception& failure) {
		NetworkResult result;
		result.error = std::string("the platform network request failed: ") + failure.what();
		CompleteNetworkRequest(loop, waiter, std::move(result));
	} catch (...) {
		NetworkResult result;
		result.error = "the platform network request failed";
		CompleteNetworkRequest(loop, waiter, std::move(result));
	}
	return promise;
}

JSValueRef Host::NetworkCancelHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (argc < 1) {
		return ThrowError(context, exception, "networkCancel needs a request id");
	}
	uint64_t id = 0;
	if (!ReadNetworkIndex(context, argv[0], "network request id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t platform_id = 0;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		const auto found = network_waiters_.find(
			std::make_pair(static_cast<const EventLoop*>(&loop), id));
		if (found == network_waiters_.end()) return JSValueMakeUndefined(context);
		platform_id = found->second->platform_id;
	}
	try {
		platform_.CancelNetwork(platform_id);
	} catch (const std::exception& failure) {
		return ThrowError(
			context, exception, std::string("cannot cancel the network request: ") + failure.what());
	} catch (...) {
		return ThrowError(context, exception, "cannot cancel the network request");
	}
	return JSValueMakeUndefined(context);
}

void Host::CompleteNetworkRequest(
	EventLoop& loop, const std::shared_ptr<NetworkWaiter>& waiter, NetworkResult result) {
	if (waiter == nullptr) return;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		const auto key = std::make_pair(static_cast<const EventLoop*>(&loop), waiter->id);
		auto found = network_waiters_.find(key);
		if (found == network_waiters_.end() || found->second != waiter) return;
		network_waiters_.erase(found);
	}
	if (waiter->settled.exchange(true, std::memory_order_acq_rel)) return;
	JSObjectRef resolve = waiter->resolve;
	JSObjectRef reject = waiter->reject;
	waiter->resolve = nullptr;
	waiter->reject = nullptr;
	auto release_callbacks = [&]() {
		if (resolve != nullptr) loop.UnprotectTracked(resolve);
		if (reject != nullptr) loop.UnprotectTracked(reject);
	};
	auto release_hold = [&]() {
		if (waiter->hold == nullptr) return;
		loop.Post([held = std::move(waiter->hold)]() mutable {});
	};
	JSContextRef context = loop.context();
	if (context == nullptr) {
		waiter->hold.reset();
		release_callbacks();
		return;
	}
	auto reject_with = [&](const std::string& message) {
		if (reject == nullptr) return;
		JSValueRef error = MakeNetworkErrorValue(context, message);
		if (error == nullptr) error = MakeJsStringValue(context, "", 0);
		loop.ProtectTracked(error);
		JSValueRef call_failure = nullptr;
		JSValueRef args[1] = {error};
		JSObjectCallAsFunction(context, reject, nullptr, 1, args, &call_failure);
		loop.UnprotectTracked(error);
	};
	if (!result.cancelled && !result.ok) {
		reject_with(result.error.empty() ? "network request failed" : result.error);
		release_callbacks();
		release_hold();
		return;
	}
	if (!result.cancelled && result.body.size() > kMaxNetworkBodyBytes) {
		const std::string target = result.final_url.empty() ? waiter->url : result.final_url;
		reject_with(
			"response body from " + target + " exceeds the " +
			std::to_string(kMaxNetworkBodyBytes) + "-byte limit");
		release_callbacks();
		release_hold();
		return;
	}
	JSValueRef failure = nullptr;
	JSObjectRef response = JSObjectMake(context, nullptr, nullptr);
	if (response == nullptr) {
		reject_with("cannot make the network response");
		release_callbacks();
		release_hold();
		return;
	}
	loop.ProtectTracked(response);
	auto set = [&](const char* name, JSValueRef value) {
		if (failure != nullptr) return;
		if (value == nullptr || !SetJsProperty(context, response, name, value, &failure)) {
			if (failure == nullptr) {
				failure = MakeNetworkErrorValue(context, "cannot set a network response field");
			}
		}
	};
	set("status", JSValueMakeNumber(context, static_cast<double>(result.status)));
	const std::string& final_url = result.final_url.empty() ? waiter->url : result.final_url;
	set("statusText", MakeJsStringValue(context, result.status_text.data(), result.status_text.size()));
	set("finalUrl", MakeJsStringValue(context, final_url.data(), final_url.size()));
	set("redirected", JSValueMakeBoolean(context, result.redirected));
	if (result.cancelled) set("cancelled", JSValueMakeBoolean(context, true));
	JSObjectRef headers_array = JSObjectMakeArray(context, 0, nullptr, &failure);
	if (headers_array != nullptr && failure == nullptr) {
		loop.ProtectTracked(headers_array);
		unsigned header_index = 0;
		for (const auto& header : result.headers) {
			JSValueRef pair_values[2] = {
				MakeJsStringValue(context, header.first.data(), header.first.size()),
				MakeJsStringValue(context, header.second.data(), header.second.size()),
			};
			if (pair_values[0] == nullptr || pair_values[1] == nullptr) {
				failure = MakeNetworkErrorValue(context, "cannot make a network response header");
				break;
			}
			JSObjectRef pair = JSObjectMakeArray(context, 2, pair_values, &failure);
			if (pair == nullptr || failure != nullptr) break;
			loop.ProtectTracked(pair);
			JSObjectSetPropertyAtIndex(context, headers_array, header_index++, pair, &failure);
			loop.UnprotectTracked(pair);
			if (failure != nullptr) break;
		}
		if (failure == nullptr) set("headers", headers_array);
		loop.UnprotectTracked(headers_array);
	}
	if (failure == nullptr) {
		JSValueRef body = MakeArrayBufferOwned(context, std::move(result.body), &failure);
		if (body != nullptr && failure == nullptr) {
			loop.ProtectTracked(body);
			set("body", body);
			loop.UnprotectTracked(body);
		}
	}
	if (failure != nullptr) {
		loop.UnprotectTracked(response);
		reject_with("cannot make the network response");
		release_callbacks();
		release_hold();
		return;
	}
	if (resolve != nullptr) {
		JSValueRef call_failure = nullptr;
		JSValueRef args[1] = {response};
		JSObjectCallAsFunction(context, resolve, nullptr, 1, args, &call_failure);
	}
	loop.UnprotectTracked(response);
	release_callbacks();
	release_hold();
}

void Host::ClearNetworkRequestsForLoop(EventLoop& loop) {
	std::vector<std::shared_ptr<NetworkWaiter>> waiters;
	{
		std::lock_guard<std::mutex> lock(network_mutex_);
		for (auto entry = network_waiters_.begin(); entry != network_waiters_.end();) {
			if (entry->first.first != &loop) {
				++entry;
				continue;
			}
			waiters.push_back(entry->second);
			entry = network_waiters_.erase(entry);
		}
	}
	for (const auto& waiter : waiters) {
		if (waiter == nullptr) continue;
		waiter->hold.reset();
		if (waiter->settled.exchange(true, std::memory_order_acq_rel)) continue;
		if (waiter->resolve != nullptr) loop.UnprotectTracked(waiter->resolve);
		if (waiter->reject != nullptr) loop.UnprotectTracked(waiter->reject);
		waiter->resolve = nullptr;
		waiter->reject = nullptr;
		try {
			platform_.CancelNetwork(waiter->platform_id);
		} catch (...) {
		}
	}
}

namespace {
constexpr size_t kMaxPendingLabelBindings = 4096;
}

JSValueRef Host::ReportStartHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (context == nullptr) return JSValueMakeUndefined(context);
	if (argc < 2) {
		ThrowError(context, exception, "reportStart needs a start token and a result");
		return JSValueMakeUndefined(context);
	}
	JSValueRef failure = nullptr;
	const double token_number = JSValueToNumber(context, argv[0], &failure);
	if (failure != nullptr || !std::isfinite(token_number) || token_number < 0 ||
		token_number > 4294967295.0 || token_number != std::floor(token_number)) {
		ThrowError(context, exception, "the start token must be an unsigned 32-bit integer");
		return JSValueMakeUndefined(context);
	}
	const bool ok = JSValueToBoolean(context, argv[1]);
	std::string error;
	if (!ok) {
		const JSValueRef error_value = argc > 2 ? argv[2] : JSValueMakeUndefined(context);
		if (!JSValueIsUndefined(context, error_value) && !JSValueIsNull(context, error_value)) {
			if (!JSValueIsString(context, error_value)) {
				ThrowError(context, exception, "a failed start needs an error string");
				return JSValueMakeUndefined(context);
			}
			if (!JsValueToUtf8(context, error_value, error, exception))
				return JSValueMakeUndefined(context);
		}
	}
	if (!ok) {
		ClearPendingUiMessages();
		ClearPendingLabelBindings();
	}
	platform_.ReportStartResult(static_cast<uint32_t>(token_number), ok, error);
	return JSValueMakeUndefined(context);
}

JSValueRef Host::ReportSketchStoppedHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	std::string failure;
	if (argc > 0 && JSValueIsString(context, argv[0]) &&
		!JsValueToUtf8(context, argv[0], failure, exception))
		return JSValueMakeUndefined(context);
	const bool too_heavy = argc > 1 && JSValueToBoolean(context, argv[1]);
	ClearPendingUiMessages();
	ClearPendingLabelBindings();
	ClearPendingLabelFrames();
	platform_.ReportSketchStopped(failure, too_heavy);
	return JSValueMakeUndefined(context);
}

void Host::DeliverUiMessage(
	uint32_t view_token, const std::string& name, const std::string& json) {
	if (!main_loop_ || main_loop_->context() == nullptr) {
		RecordMessageDroppedPreStart();
		return;
	}
	const uint32_t active = platform_.View().view_token;
	if (view_token == 0 || view_token != active) {
		RecordMessageDroppedPreStart();
		return;
	}
	if (!ui_message_observers_.empty()) {
		NotifyUiMessageObservers(name, json);
		return;
	}
	if (pending_ui_messages_.size() >= kMaxPendingUiMessages) {
		pending_ui_messages_.pop_front();
		RecordMessageDroppedPreStart();
	}
	pending_ui_messages_.push_back(PendingUiMessage{view_token, name, json});
}

void Host::FlushPendingUiMessages() {
	ui_message_flush_scheduled_ = false;
	while (!pending_ui_messages_.empty() && !ui_message_observers_.empty()) {
		PendingUiMessage message = std::move(pending_ui_messages_.front());
		pending_ui_messages_.pop_front();
		if (message.view_token != platform_.View().view_token) {
			RecordMessageDroppedPreStart();
			continue;
		}
		NotifyUiMessageObservers(message.name, message.json);
	}
}

void Host::ClearPendingUiMessages() {
	ui_message_flush_scheduled_ = false;
	if (pending_ui_messages_.empty()) return;
	RecordMessageDroppedPreStart(pending_ui_messages_.size());
	pending_ui_messages_.clear();
}

void Host::DropPendingUiMessagesExcept(uint32_t view_token) {
	if (pending_ui_messages_.empty()) {
		ui_message_flush_scheduled_ = false;
		return;
	}
	size_t dropped = 0;
	std::deque<PendingUiMessage> kept;
	for (PendingUiMessage& message : pending_ui_messages_) {
		if (message.view_token == view_token) {
			kept.push_back(std::move(message));
		} else {
			++dropped;
		}
	}
	pending_ui_messages_.swap(kept);
	if (pending_ui_messages_.empty()) ui_message_flush_scheduled_ = false;
	if (dropped > 0) RecordMessageDroppedPreStart(dropped);
}

bool Host::EnqueueLabelBinding(
	const std::shared_ptr<EventLoop>& loop, const LabelBindCommand& command) {
	if (!loop) {
		RecordLabelBindingEarlyDropped();
		return false;
	}
	const uint32_t active = platform_.View().view_token;
	if (command.op == LabelBindCommand::Op::Detach) {
		if (command.view_token != 0 && command.view_token != active) {
			RecordLabelBindingStale();
			return false;
		}
		size_t dropped = 0;
		bool notify = false;
		{
			std::lock_guard<std::mutex> lock(label_binding_mutex_);
			dropped = pending_label_bindings_.size();
			pending_label_bindings_.clear();
			label_binding_flush_scheduled_ = false;
			notify = label_binding_observers_count_.load(std::memory_order_acquire) > 0;
		}
		if (dropped > 0) RecordLabelBindingEarlyDropped(dropped);
		if (notify) {
			std::weak_ptr<EventLoop> weak_loop = loop->weak_from_this();
			if (!loop->Post([weak_loop, command]() {
					if (std::shared_ptr<EventLoop> target = weak_loop.lock())
						target->host().NotifyLabelBindingOnMain(command);
				})) {
				return false;
			}
		}
		return true;
	}
	if (command.view_token == 0 || command.view_token != active) {
		RecordLabelBindingStale();
		return false;
	}
	bool schedule = false;
	bool direct = false;
	bool dropped = false;
	bool rejected = false;
	{
		std::lock_guard<std::mutex> lock(label_binding_mutex_);
		const bool observers =
			label_binding_observers_count_.load(std::memory_order_acquire) > 0;
		if (!observers || !pending_label_bindings_.empty()) {
			if (pending_label_bindings_.size() >= kMaxPendingLabelBindings) {
				dropped = true;
				if (command.op == LabelBindCommand::Op::Bind) {
					rejected = true;
				} else {
					pending_label_bindings_.pop_front();
				}
			}
			if (!rejected) {
				pending_label_bindings_.push_back(command);
				if (observers && !label_binding_flush_scheduled_) {
					label_binding_flush_scheduled_ = true;
					schedule = true;
				}
			}
		} else {
			direct = true;
		}
	}
	if (dropped) RecordLabelBindingEarlyDropped();
	if (rejected) return false;
	if (schedule) {
		std::weak_ptr<EventLoop> weak_loop = loop->weak_from_this();
		if (!loop->Post([weak_loop]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().FlushPendingLabelBindings();
			})) {
			size_t lost = 0;
			{
				std::lock_guard<std::mutex> lock(label_binding_mutex_);
				label_binding_flush_scheduled_ = false;
				lost = pending_label_bindings_.size();
				pending_label_bindings_.clear();
			}
			if (lost > 0) RecordLabelBindingEarlyDropped(lost);
			return false;
		}
	} else if (direct) {
		std::weak_ptr<EventLoop> weak_loop = loop->weak_from_this();
		if (!loop->Post([weak_loop, command]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().NotifyLabelBindingOnMain(command);
			})) {
			return false;
		}
	}
	return true;
}

void Host::NotifyLabelBindingOnMain(const LabelBindCommand& command) {
	const uint32_t active = platform_.View().view_token;
	if (command.op == LabelBindCommand::Op::Detach) {
		if (active != 0 && command.view_token != active) {
			RecordLabelBindingStale();
			return;
		}
		NotifyLabelBindingObservers(command);
		return;
	}
	if (command.view_token == 0 || command.view_token != active) {
		RecordLabelBindingStale();
		return;
	}
	NotifyLabelBindingObservers(command);
}

void Host::FlushPendingLabelBindings() {
	{
		std::lock_guard<std::mutex> lock(label_binding_mutex_);
		label_binding_flush_scheduled_ = false;
	}
	for (;;) {
		LabelBindCommand command;
		bool has_command = false;
		{
			std::lock_guard<std::mutex> lock(label_binding_mutex_);
			if (pending_label_bindings_.empty() ||
				label_binding_observers_count_.load(std::memory_order_acquire) == 0) {
				break;
			}
			command = std::move(pending_label_bindings_.front());
			pending_label_bindings_.pop_front();
			has_command = true;
		}
		if (!has_command) break;
		NotifyLabelBindingOnMain(command);
	}
}

void Host::ClearPendingLabelBindings() {
	std::lock_guard<std::mutex> lock(label_binding_mutex_);
	label_binding_flush_scheduled_ = false;
	if (pending_label_bindings_.empty()) return;
	RecordLabelBindingEarlyDropped(pending_label_bindings_.size());
	pending_label_bindings_.clear();
}

uint32_t Host::DropPendingLabelBindingsForCurrent() {
	size_t dropped = 0;
	uint32_t current_token = 0;
	{
		std::lock_guard<std::mutex> lock(label_binding_mutex_);
		current_token = platform_.View().view_token;
		for (auto it = pending_label_bindings_.begin(); it != pending_label_bindings_.end();) {
			if (it->view_token == current_token) {
				++it;
			} else {
				++dropped;
				it = pending_label_bindings_.erase(it);
			}
		}
		if (pending_label_bindings_.empty()) label_binding_flush_scheduled_ = false;
	}
	if (dropped > 0) RecordLabelBindingEarlyDropped(dropped);
	return current_token;
}

void Host::FlushPendingLabelFrame(uint32_t view_token) {
	auto found = pending_label_frames_.find(view_token);
	if (found == pending_label_frames_.end()) return;
	LabelFrame frame = std::move(found->second);
	pending_label_frames_.erase(found);
	platform_.PostLabelFrame(std::move(frame));
}

void Host::ClearPendingLabelFrames() {
	if (pending_label_frames_.empty()) return;
	RecordLabelSnapshotsDropped(pending_label_frames_.size());
	pending_label_frames_.clear();
}

void Host::DropPendingLabelFramesExcept(uint32_t view_token) {
	if (pending_label_frames_.empty()) return;
	size_t dropped = 0;
	for (auto it = pending_label_frames_.begin(); it != pending_label_frames_.end();) {
		if (it->first == view_token) {
			++it;
		} else {
			++dropped;
			it = pending_label_frames_.erase(it);
		}
	}
	if (dropped > 0) RecordLabelSnapshotsDropped(dropped);
}

void Host::NotifyUiMessageObservers(const std::string& name, const std::string& json) {
	if (!main_loop_ || main_loop_->context() == nullptr) return;
	JSContextRef context = main_loop_->context();
	JSValueRef name_value = MakeJsStringValue(context, name.data(), name.size());
	JSValueRef json_value = MakeJsStringValue(context, json.data(), json.size());
	if (name_value == nullptr || json_value == nullptr) {
		ThrowError(context, nullptr, "cannot make a UI message");
		return;
	}
	main_loop_->ProtectTracked(name_value);
	main_loop_->ProtectTracked(json_value);
	JSValueRef args[2] = {name_value, json_value};
	std::vector<uint32_t> ids;
	ids.reserve(ui_message_observers_.size());
	for (const auto& entry : ui_message_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = ui_message_observers_.find(id);
		if (found == ui_message_observers_.end()) continue;
		main_loop_->InvokeCallback(found->second.handler, 2, args, "ui message observer");
	}
	main_loop_->UnprotectTracked(name_value);
	main_loop_->UnprotectTracked(json_value);
}

void Host::NotifyLabelBindingObservers(const LabelBindCommand& command) {
	if (!main_loop_ || main_loop_->context() == nullptr) return;
	const char* op = "bind";
	if (command.op == LabelBindCommand::Op::Unbind) op = "unbind";
	else if (command.op == LabelBindCommand::Op::Detach) op = "detach";
	JSContextRef context = main_loop_->context();
	JSObjectRef value = JSObjectMake(context, nullptr, nullptr);
	if (value == nullptr) {
		ThrowError(context, nullptr, "cannot make a label binding event");
		return;
	}
	JSValueRef failure = nullptr;
	auto set = [&](const char* name, JSValueRef field) {
		if (failure != nullptr) return;
		if (field == nullptr || !SetJsProperty(context, value, name, field, &failure)) {
			if (failure == nullptr) failure = ThrowError(context, &failure, "cannot set label event");
		}
	};
	set("viewToken", JSValueMakeNumber(context, static_cast<double>(command.view_token)));
	set("handle", JSValueMakeNumber(context, static_cast<double>(command.handle)));
	set("bindingEpoch", JSValueMakeNumber(context, static_cast<double>(command.binding_epoch)));
	set("op", MakeJsStringValue(context, op, std::strlen(op)));
	set("id", MakeJsStringValue(context, command.id.data(), command.id.size()));
	if (failure != nullptr) {
		main_loop_->ReportException(context, failure, "label binding event");
		return;
	}
	main_loop_->ProtectTracked(value);
	std::vector<uint32_t> ids;
	ids.reserve(label_binding_observers_.size());
	for (const auto& entry : label_binding_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = label_binding_observers_.find(id);
		if (found == label_binding_observers_.end()) continue;
		main_loop_->InvokeCallback(found->second.handler, 1, &value, "label binding observer");
	}
	main_loop_->UnprotectTracked(value);
}

void Host::RecordUiMessageError(uint64_t count) {
	ui_message_errors_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordMessageDroppedPreStart(uint64_t count) {
	ui_message_dropped_prestart_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelMalformed(uint64_t count) {
	ui_label_malformed_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelBindingStale(uint64_t count) {
	ui_label_bindings_stale_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelBindingEarlyDropped(uint64_t count) {
	ui_label_bindings_early_dropped_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelBindingCapacityDropped(uint64_t count) {
	ui_label_bindings_capacity_dropped_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelSnapshotsDropped(uint64_t count) {
	ui_label_snapshots_dropped_.fetch_add(count, std::memory_order_relaxed);
}

void Host::RecordLabelSnapshotsStale(uint64_t count) {
	ui_label_snapshots_stale_.fetch_add(count, std::memory_order_relaxed);
}

JSValueRef Host::InputPointerLockedHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception)) {
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeBoolean(
		context, pointer_locked_.load(std::memory_order_acquire));
}

JSValueRef Host::InputRequestPointerLockHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception))
		return JSValueMakeUndefined(context);
	bool unadjusted = false;
	if (argc > 1 && !JSValueIsUndefined(context, argv[1]) && !JSValueIsNull(context, argv[1])) {
		if (!JSValueIsObject(context, argv[1])) {
			ThrowTypeError(context, exception, "pointer lock options must be an object");
			return JSValueMakeUndefined(context);
		}
		JSObjectRef options = JSValueToObject(context, argv[1], exception);
		if (options == nullptr) return JSValueMakeUndefined(context);
		JSStringRef name = JSStringCreateWithUTF8CString("unadjustedMovement");
		JSValueRef failure = nullptr;
		JSValueRef value = JSObjectGetProperty(context, options, name, &failure);
		JSStringRelease(name);
		if (failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = failure;
			return JSValueMakeUndefined(context);
		}
		unadjusted = value != nullptr && JSValueToBoolean(context, value);
	}
	JSObjectRef resolve = ToCallable(
		context, argc > 2 ? argv[2] : JSValueMakeUndefined(context), exception);
	if (resolve == nullptr) return JSValueMakeUndefined(context);
	JSObjectRef reject = ToCallable(
		context, argc > 3 ? argv[3] : JSValueMakeUndefined(context), exception);
	if (reject == nullptr) return JSValueMakeUndefined(context);
	auto waiter = std::make_shared<PointerLockWaiter>();
	waiter->resolve = resolve;
	waiter->reject = reject;
	waiter->id = next_pointer_lock_id_++;
	pointer_lock_waiters_[waiter->id] = waiter;
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	platform_.RequestPointerLock(
		true, unadjusted, [weak_loop, waiter](bool ok, const std::string& error) {
			if (std::shared_ptr<EventLoop> target = weak_loop.lock()) {
				target->Post([weak_loop, waiter, ok, error]() {
					if (std::shared_ptr<EventLoop> loop_target = weak_loop.lock()) {
						loop_target->host().FinishPointerLock(
							*loop_target, waiter, true, ok, error);
					}
				});
			}
		});
	return JSValueMakeUndefined(context);
}

JSValueRef Host::InputExitPointerLockHook(
	JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (!main_loop_ || context == nullptr)
		return ThrowError(context, exception, "the host is not initialized");
	if (!ValidateSceneToken(context, argc, argv, 0, false, exception))
		return JSValueMakeUndefined(context);
	if (!pointer_locked_.load(std::memory_order_acquire)) return JSValueMakeUndefined(context);
	std::weak_ptr<EventLoop> weak_loop = main_loop_->weak_from_this();
	platform_.RequestPointerLock(false, false, [weak_loop](bool ok, const std::string&) {
		if (!ok) return;
		if (std::shared_ptr<EventLoop> target = weak_loop.lock()) {
			target->Post([weak_loop]() {
				if (std::shared_ptr<EventLoop> loop_target = weak_loop.lock()) {
					loop_target->host().FinishPointerLock(
						*loop_target, nullptr, false, true, "");
				}
			});
		}
	});
	return JSValueMakeUndefined(context);
}

JSValueRef Host::InputGamepadsHook(JSContextRef context, JSValueRef* exception) {
	if (!EnsureGamepadCache(context, exception)) return JSValueMakeUndefined(context);
	platform_.ReadGamepads(&gamepad_readings_);
	GamepadReading pads[4];
	for (uint32_t slot = 0; slot < 4; slot++) pads[slot].slot = slot;
	for (const GamepadReading& reading : gamepad_readings_) {
		if (reading.slot < 4) pads[reading.slot] = reading;
	}
	for (uint32_t slot = 0; slot < 4; slot++) {
		JSObjectSetProperty(
			context, gamepad_objects_[slot], gamepad_connected_key_,
			JSValueMakeBoolean(context, pads[slot].connected), kJSPropertyAttributeNone, exception);
		for (size_t index = 0; index < 17; index++) {
			const float value =
				std::isfinite(pads[slot].buttons[index]) ? pads[slot].buttons[index] : 0.0f;
			JSObjectSetPropertyAtIndex(
				context, gamepad_buttons_[slot], static_cast<unsigned>(index),
				JSValueMakeNumber(context, static_cast<double>(value)), exception);
		}
		for (size_t index = 0; index < 4; index++) {
			const float value =
				std::isfinite(pads[slot].axes[index]) ? pads[slot].axes[index] : 0.0f;
			JSObjectSetPropertyAtIndex(
				context, gamepad_axes_[slot], static_cast<unsigned>(index),
				JSValueMakeNumber(context, static_cast<double>(value)), exception);
		}
		if (exception != nullptr && *exception != nullptr) return JSValueMakeUndefined(context);
	}
	return gamepads_cache_;
}

void Host::NotifyGamepadObservers() {
	if (!main_loop_ || main_loop_->context() == nullptr) return;
	std::vector<uint32_t> ids;
	ids.reserve(gamepad_observers_.size());
	for (const auto& entry : gamepad_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = gamepad_observers_.find(id);
		if (found == gamepad_observers_.end()) continue;
		main_loop_->InvokeCallback(found->second.handler, 0, nullptr, "gamepad observer");
	}
}

bool Host::PostInOrder(const std::shared_ptr<EventLoop>& loop, std::function<void()> change) {
	{
		std::lock_guard<std::mutex> lock(changes_mutex_);
		OrderedChange next;
		InputEvent event;
		while (platform_.PollInput(&event)) next.input.push_back(std::move(event));
		next.change = std::move(change);
		changes_.push_back(std::move(next));
	}
	std::weak_ptr<EventLoop> weak = loop;
	return loop->Post([weak]() {
		if (std::shared_ptr<EventLoop> target = weak.lock()) target->host().DeliverEvents(*target);
	});
}

bool Host::TakeEvent(InputEvent* input, std::function<void()>* change) {
	std::lock_guard<std::mutex> lock(changes_mutex_);
	if (changes_.empty()) return platform_.PollInput(input);
	OrderedChange& next = changes_.front();
	if (!next.input.empty()) {
		*input = std::move(next.input.front());
		next.input.pop_front();
		return true;
	}
	*change = std::move(next.change);
	changes_.pop_front();
	return true;
}

void Host::DeliverEvents(EventLoop& loop) {
	InputEvent input;
	std::function<void()> change;
	while (!scripts_ended() && TakeEvent(&input, &change)) {
		if (change) {
			change();
			change = nullptr;
		} else if (main_loop_ && loop.context() != nullptr) {
			DeliverInputEvent(loop, input);
		}
	}
}

void Host::DeliverLeave(EventLoop& loop) {
	if (leaving() && SharedMainLoop().get() == &loop) DeliverEvents(loop);
}

void Host::DrainInput(
	const std::weak_ptr<EventLoop>& weak_loop,
	const std::shared_ptr<std::atomic<bool>>& pending) {
	// Input that arrives from here on posts another drain.
	pending->store(false, std::memory_order_release);
	if (std::shared_ptr<EventLoop> loop = weak_loop.lock()) DeliverEvents(*loop);
}

void Host::DeliverInputEvent(EventLoop& loop, const InputEvent& event) {
	if (event.type == InputEventType::PointerLock) {
		SetPointerLock(loop, event.locked);
		return;
	}
	if (event.type == InputEventType::GamepadButton ||
		event.type == InputEventType::GamepadAxis) {
		return;
	}
	JSContextRef context = loop.context();
	if (context == nullptr) return;
	JSValueRef failure = nullptr;
	JSValueRef value = MakeInputEventValue(context, event, &failure);
	if (failure != nullptr) {
		loop.ReportException(context, failure, "input event");
		return;
	}
	if (value == nullptr) return;
	loop.ProtectTracked(value);
	std::vector<uint32_t> ids;
	ids.reserve(input_observers_.size());
	for (const auto& entry : input_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = input_observers_.find(id);
		if (found == input_observers_.end()) continue;
		loop.InvokeCallback(found->second.handler, 1, &value, "input observer");
	}
	loop.UnprotectTracked(value);
}

void Host::SetPointerLock(EventLoop& loop, bool locked) {
	if (pointer_locked_.load(std::memory_order_acquire) == locked) return;
	pointer_locked_.store(locked, std::memory_order_release);
	JSContextRef context = loop.context();
	if (context == nullptr) return;
	JSValueRef bool_value = JSValueMakeBoolean(context, locked);
	loop.ProtectTracked(bool_value);
	std::vector<uint32_t> lock_ids;
	lock_ids.reserve(pointer_lock_observers_.size());
	for (const auto& entry : pointer_lock_observers_) lock_ids.push_back(entry.first);
	for (const uint32_t id : lock_ids) {
		auto found = pointer_lock_observers_.find(id);
		if (found == pointer_lock_observers_.end()) continue;
		loop.InvokeCallback(found->second.handler, 1, &bool_value, "pointer lock observer");
	}
	loop.UnprotectTracked(bool_value);
	InputEvent event;
	event.type = InputEventType::PointerLock;
	event.locked = locked;
	JSValueRef failure = nullptr;
	JSValueRef value = MakeInputEventValue(context, event, &failure);
	if (failure != nullptr) {
		loop.ReportException(context, failure, "pointer lock event");
		return;
	}
	if (value == nullptr) return;
	loop.ProtectTracked(value);
	std::vector<uint32_t> ids;
	ids.reserve(input_observers_.size());
	for (const auto& entry : input_observers_) ids.push_back(entry.first);
	for (const uint32_t id : ids) {
		auto found = input_observers_.find(id);
		if (found == input_observers_.end()) continue;
		loop.InvokeCallback(found->second.handler, 1, &value, "pointer lock event");
	}
	loop.UnprotectTracked(value);
}

void Host::ClearPointerLockWaiters() {
	for (auto& entry : pointer_lock_waiters_) {
		const std::shared_ptr<PointerLockWaiter>& waiter = entry.second;
		if (waiter == nullptr || waiter->settled.exchange(true)) continue;
		if (main_loop_ != nullptr) {
			main_loop_->UnprotectTracked(waiter->resolve);
			main_loop_->UnprotectTracked(waiter->reject);
		}
		waiter->resolve = nullptr;
		waiter->reject = nullptr;
	}
	pointer_lock_waiters_.clear();
}

void Host::FinishPointerLock(
	EventLoop& loop, const std::shared_ptr<PointerLockWaiter>& waiter, bool locked,
	bool ok, const std::string& error) {
	if (waiter != nullptr) {
		if (waiter->settled.exchange(true, std::memory_order_acq_rel)) return;
		pointer_lock_waiters_.erase(waiter->id);
	}
	if (ok) SetPointerLock(loop, locked);
	if (waiter == nullptr) return;
	JSContextRef context = loop.context();
	if (ok) {
		loop.InvokeCallback(waiter->resolve, 0, nullptr, "pointer lock resolve");
	} else {
		const std::string message = error.empty() ? "pointer lock refused" : error;
		JSValueRef value = MakeJsStringValue(context, message.data(), message.size());
		if (value != nullptr) {
			loop.ProtectTracked(value);
			loop.InvokeCallback(waiter->reject, 1, &value, "pointer lock reject");
			loop.UnprotectTracked(value);
		}
	}
	loop.UnprotectTracked(waiter->resolve);
	loop.UnprotectTracked(waiter->reject);
	waiter->resolve = nullptr;
	waiter->reject = nullptr;
}

void Host::ClearObservers() {
	auto clear = [this](std::map<uint32_t, ObserverEntry>& observers,
						 std::map<JSObjectRef, uint32_t>& ids) {
		if (main_loop_) {
			for (auto& entry : observers) {
				main_loop_->UnprotectTracked(entry.second.handler);
				main_loop_->UnprotectTracked(entry.second.unsubscribe);
			}
		}
		observers.clear();
		ids.clear();
	};
	clear(view_observers_, view_unsubscribe_ids_);
	clear(lifecycle_observers_, lifecycle_unsubscribe_ids_);
	clear(input_observers_, input_unsubscribe_ids_);
	clear(pointer_lock_observers_, pointer_lock_unsubscribe_ids_);
	clear(gamepad_observers_, gamepad_unsubscribe_ids_);
	clear(ui_message_observers_, ui_message_unsubscribe_ids_);
	clear(label_binding_observers_, label_binding_unsubscribe_ids_);
}

bool Host::Initialize(std::string* error) {
	if (main_loop_ != nullptr) {
		if (error != nullptr) *error = "the host is already initialized";
		return false;
	}
	Host* expected = nullptr;
	if (!g_host.compare_exchange_strong(expected, this, std::memory_order_acq_rel)) {
		if (error != nullptr) *error = "another host is active in this process";
		return false;
	}
	if (!SetCoreCallbacks()) {
		ClearHostPointer(this);
		if (error != nullptr) *error = "the core already has the callbacks of another program";
		return false;
	}

	storage_ = std::make_unique<WebStorage>(platform_.StorageFolder());
	{
		const Platform::SaveFolderPaths folders = platform_.SaveFolders();
		SaveFiles::App().UseFolders(folders.values, folders.scratch);
	}
	frame_hub_ = std::make_shared<FrameHub>(&platform_);
	platform_.SetFrameCallback(
		[hub = frame_hub_](double time_ms) { hub->OnPlatformFrame(time_ms); });
	if (!StartMainLoop(error)) {
		frame_hub_->Close();
		platform_.SetFrameCallback(nullptr);
		frame_hub_.reset();
		ClearHostPointer(this);
		return false;
	}
	return true;
}

bool Host::StartMainLoop(std::string* error) {
#ifdef NULL3D_HOST_TEST_FAILURE
	if (!next_start_failure_.empty()) {
		std::string message = next_start_failure_;
		next_start_failure_.clear();
		if (error != nullptr) *error = message;
		return false;
	}
#endif
	{
		// The changes of the last script context ended with it.
		std::lock_guard<std::mutex> lock(changes_mutex_);
		changes_.clear();
	}
	scripts_ended_.store(false, std::memory_order_release);
	leaving_.store(false);
	// The player can leave while a script starts.
	if (closes_.load()) leaving_.store(true);
	close_heard_.store(false, std::memory_order_release);
	script_saves_.clear();
	SetMainLoop(std::make_shared<EventLoop>(*this, "main"));
	std::weak_ptr<EventLoop> weak_loop = main_loop_;
	auto setup = [this](std::string* setup_error) -> bool {
		EventLoop& loop = *main_loop_;
		JSContextRef context = loop.context();
		context_ = context;
		auto fail = [&](const std::string& message) {
			if (setup_error != nullptr) *setup_error = message;
			if (webgpu_) webgpu_->Stop();
			memory_.reset();
			memory_object_ = nullptr;
			glue_object_ = nullptr;
			context_ = nullptr;
			return false;
		};
		JSValueRef exception = nullptr;
		JSObjectRef global = loop.global();
		glue_object_ = JSObjectMake(context, nullptr, nullptr);
		if (glue_object_ == nullptr) return fail("cannot create the glue object");
		if (!InstallGlue(context, glue_object_, &glue_function_count_, &exception)) {
			return fail("cannot install the glue: " + JsExceptionText(context, exception));
		}
		if (!SetJsProperty(context, global, "glue", glue_object_, &exception)) {
			return fail("cannot bind the glue object: " + JsExceptionText(context, exception));
		}
		JSObjectRef memory_object = JSObjectMake(context, nullptr, nullptr);
		if (memory_object == nullptr) return fail("cannot create the memory object");
		memory_object_ = memory_object;
		memory_ = std::make_unique<MemoryBridge>(context, memory_object);
		exception = nullptr;
		if (!memory_->Refresh(&exception)) {
			return fail("cannot wrap the core memory: " + JsExceptionText(context, exception));
		}
		if (!SetJsProperty(context, global, "memory", memory_object, &exception)) {
			return fail("cannot bind the memory object: " + JsExceptionText(context, exception));
		}
		exception = nullptr;
		if (!InstallRuntimeHelpers(loop, &exception)) {
			return fail("cannot install the host helpers: " + JsExceptionText(context, exception));
		}
		JSObjectRef controls = JSObjectMake(context, nullptr, nullptr);
		if (controls == nullptr) return fail("cannot create the native host controls");
		if (!InstallJobControls(context, controls, &exception)) {
			return fail("cannot bind the job controls: " + JsExceptionText(context, exception));
		}
		if (!InstallCommonHostHooks(loop, controls, &exception) ||
			!InstallSoundHooks(loop, controls, &exception)) {
			return fail("cannot bind the host services: " + JsExceptionText(context, exception));
		}
		if (!InstallWorkerMainHooks(loop, controls, &exception)) {
			return fail("cannot bind the worker controls: " + JsExceptionText(context, exception));
		}
		webgpu_ = std::make_shared<webgpu::Bridge>(platform_);
		// The bridge learns when the script context is gone on every path, also when a setup step fails
		// and the host lets go of the bridge before the loop ends.
		// The callback holds the bridge so it lives until the release call, also when the host lets go
		// of it as soon as the start reports the setup failure.
		loop.SetContextReleased([bridge = webgpu_] { bridge->ScriptContextReleased(); });
		std::string webgpu_error;
		if (!webgpu_->Initialize(&webgpu_error)) {
			return fail("cannot initialize WebGPU: " + webgpu_error);
		}
#ifdef NULL3D_HOST_TEST_FAILURE
		if (!setup_failure_after_bridge_.empty()) {
			std::string message = setup_failure_after_bridge_;
			setup_failure_after_bridge_.clear();
			return fail(message);
		}
#endif
		exception = nullptr;
		if (!InstallWebGpuHooks(loop, controls, webgpu_, &exception)) {
			return fail("cannot bind WebGPU: " + JsExceptionText(context, exception));
		}
		std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
		webgpu_->SetDefer([weak_loop](const std::function<void()>& task) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return false;
			return target->Post(task);
		});
		webgpu_->SetMustEnd(&EventLoop::WorkEnds);
		// A player who leaves waits for the builds that run, so no new one starts until the script has
		// heard of it. A save can need builds for a picture, so they go on then, until the scripts end.
		webgpu_->SetBuildsMayStart(
			[this] { return !scripts_ended() && (!leaving() || close_heard()); });
		loop.SetPoller([this] {
			if (webgpu_) webgpu_->ProcessEvents();
		}, std::chrono::milliseconds(4));
		if (!SetJsProperty(context, global, "__null3dHost", controls, &exception)) {
			return fail("cannot bind the native host controls: " + JsExceptionText(context, exception));
		}
		loop.SetCleanup([this] { CleanupMainJs(); });
		return true;
	};
	std::string start_error;
	if (!main_loop_->Start(std::move(setup), &start_error)) {
		platform_.SetViewListener({});
		platform_.SetLifecycleListener({});
		platform_.SetInputNotify({});
		platform_.SetGamepadChangeListener({});
		// A loop whose thread never started will run no cleanup and send no context release. Its
		// bridge, when one was made, must not leave the reaper thread waiting for that release.
		if (webgpu_ && !main_loop_->HasThread()) webgpu_->ScriptContextReleased();
		webgpu_.reset();
		SetMainLoop(nullptr);
		if (error != nullptr) *error = start_error;
		return false;
	}
	RegisterFrameLoop(main_loop_);
	platform_.SetViewListener([weak_loop](const ViewInfo& info) {
		if (std::shared_ptr<EventLoop> loop = weak_loop.lock()) {
			loop->host().PostInOrder(loop, [weak_loop, info]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().NotifyViewObservers(info);
			});
		}
	});
	platform_.SetLifecycleListener([weak_loop](LifecycleEvent event) {
		if (std::shared_ptr<EventLoop> loop = weak_loop.lock()) {
			loop->host().ApplyLifecycleHidden(event);
			// The close stays open until every listener has returned.
			std::shared_ptr<void> hold;
			if (event == LifecycleEvent::Closing) {
				hold = loop->host().HoldForSave();
				loop->host().leaving_.store(true, std::memory_order_release);
				loop->host().sound().StopEarMaking();
			}
			loop->host().PostInOrder(loop, [weak_loop, event, hold = std::move(hold)]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().NotifyLifecycleObservers(event);
			});
		}
	});
	// The listener may bring a newer state between the read and the write, so a second read must
	// agree with the first.
	bool hidden = false;
	do {
		hidden = platform_.LifecycleHidden();
		lifecycle_hidden_.store(hidden, std::memory_order_release);
		lifecycle_notified_hidden_.store(hidden, std::memory_order_release);
	} while (platform_.LifecycleHidden() != hidden);
	platform_.SetGamepadChangeListener([weak_loop]() {
		if (std::shared_ptr<EventLoop> loop = weak_loop.lock()) {
			loop->Post([weak_loop]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock()) {
					target->host().NotifyGamepadObservers();
				}
			});
		}
	});
	auto input_pending = std::make_shared<std::atomic<bool>>(false);
	std::function<void()> input_notify = [weak_loop, input_pending]() {
		if (input_pending->exchange(true, std::memory_order_acq_rel)) return;
		std::shared_ptr<EventLoop> loop = weak_loop.lock();
		if (!loop || !loop->Post([weak_loop, input_pending]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock()) {
					target->host().DrainInput(weak_loop, input_pending);
				} else {
					input_pending->store(false, std::memory_order_release);
				}
			})) {
			input_pending->store(false, std::memory_order_release);
		}
	};
	platform_.SetInputNotify(input_notify);
	platform_.SetUiMessageListener([weak_loop](
		uint32_t view_token, const std::string& name, const std::string& json) {
		if (std::shared_ptr<EventLoop> loop = weak_loop.lock()) {
			loop->Post([weak_loop, view_token, name, json]() {
				if (std::shared_ptr<EventLoop> target = weak_loop.lock())
					target->host().DeliverUiMessage(view_token, name, json);
			});
		}
	});
	platform_.SetLabelBindListener([weak_loop](const LabelBindCommand& command) -> bool {
		std::shared_ptr<EventLoop> loop = weak_loop.lock();
		if (!loop) return false;
		return loop->host().EnqueueLabelBinding(loop, command);
	});
	// Drain input that arrived before the host started; the queue keeps it until now.
	input_notify();
	return true;
}

void Host::Leave(bool closes) {
	if (closes) closes_.store(true);
	sound_.StopEarMaking();
	if (!leaving_.exchange(true)) CloseStep("the script to save");
}

void Host::EndScripts() {
	CloseStep("the script that runs");
	scripts_ended_.store(true, std::memory_order_release);
	if (const std::shared_ptr<EventLoop> loop = SharedMainLoop()) loop->Abandon();
}

bool Host::RestartScriptContext(std::string* error) {
	const bool ended = EndScriptContext(error);
	// Each return ends the log, also when no script runs after a start that failed.
	if (close_log_ != nullptr) close_log_->End();
	if (!ended) return false;
	if (closes_.load(std::memory_order_acquire)) {
		if (error != nullptr) *error = "the host closes";
		return false;
	}
	platform_.OnScriptContextRestart();
	if (scene_canvas_token_ == 0xffffffffu) scene_canvas_token_ = 1;
	else ++scene_canvas_token_;
	std::string start_error;
	if (!StartMainLoop(&start_error)) {
		platform_.SetFrameCallback(nullptr);
		if (error != nullptr) *error = start_error;
		return false;
	}
	platform_.SetFrameCallback(
		[hub = frame_hub_](double time_ms) { hub->OnPlatformFrame(time_ms); });
	return true;
}

bool Host::EndScriptContext(std::string* error) {
	if (!frame_hub_) {
		if (error != nullptr) *error = "the host is not initialized";
		return false;
	}
	if (main_loop_ && main_loop_->OnThread()) {
		if (error != nullptr) *error = "the script context cannot restart from its own thread";
		return false;
	}
	if (main_loop_) {
		frame_hub_->RemoveLoop(main_loop_.get());
		platform_.SetFrameCallback(nullptr);
		std::shared_ptr<EventLoop> old_loop = main_loop_;
		old_loop->Stop();
		old_loop.reset();
		SetMainLoop(nullptr);
		sound_.Close();
		ClearPendingUiMessages();
		ClearPendingLabelBindings();
		ClearPendingLabelFrames();
		FreeGpu();
	}
	return true;
}

void Host::FreeGpu() {
	if (!webgpu_) return;
	// The script context has ended, so its objects hold no device any more.
	if (const size_t left = webgpu_->LiveDevices().size(); left > 0) {
		platform_.LogFault(
			"a script context that ended left " + std::to_string(left) + " GPU devices in memory");
	}
	webgpu_.reset();
}

bool Host::StartSketchAsync(
	uint32_t token, const std::string& entry, const std::string& start_options,
	const std::string& preset, bool input, const std::string& start_script,
	std::string* error) {
	const std::shared_ptr<EventLoop> loop = SharedMainLoop();
	if (!loop) {
		if (error != nullptr) *error = "the host is not initialized";
		return false;
	}
	std::weak_ptr<EventLoop> weak_loop = loop->weak_from_this();
	const bool posted = loop->Post([weak_loop, token, entry, start_options, preset, input,
									start_script]() {
		if (std::shared_ptr<EventLoop> target = weak_loop.lock())
			target->host().StartSketchOnMain(
				token, entry, start_options, preset, input, start_script);
	});
	if (!posted && error != nullptr) *error = "the host is stopping";
	return posted;
}

void Host::StartSketchOnMain(
	uint32_t token, const std::string& entry, const std::string& start_options,
	const std::string& preset, bool input, const std::string& start_script) {
	if (context_ == nullptr || main_loop_ == nullptr) {
		platform_.ReportStartResult(token, false, "the host is not initialized");
		return;
	}
	JSObjectRef global = JSContextGetGlobalObject(context_);
	JSValueRef failure = nullptr;
	JSValueRef options_value = start_options.empty()
		? JSValueMakeNull(context_)
		: MakeJsStringValue(context_, start_options.data(), start_options.size());
	if (options_value == nullptr ||
		!SetJsProperty(context_, global, "__null3dStartOptions", options_value, &failure) ||
		failure != nullptr) {
		platform_.ReportStartResult(token, false, "cannot set the native start options");
		return;
	}
	const ViewInfo view = platform_.View();
	const double ratio = view.pixel_ratio > 0.0 ? view.pixel_ratio : 1.0;
	double surface_width = std::round(view.width * ratio);
	double surface_height = std::round(view.height * ratio);
	const bool view_surface = surface_width >= 1.0 && surface_height >= 1.0;
	if (!view_surface) {
		surface_width = static_cast<double>(configured_surface_width_.load(std::memory_order_acquire));
		surface_height = static_cast<double>(configured_surface_height_.load(std::memory_order_acquire));
	}
	JSStringRef surface_key = MakeJsString("__null3dSurface", 17);
	JSValueRef existing_surface =
		surface_key == nullptr ? nullptr
							   : JSObjectGetProperty(context_, global, surface_key, &failure);
	if (surface_key != nullptr) JSStringRelease(surface_key);
	const bool has_existing_surface =
		failure == nullptr && existing_surface != nullptr &&
		JSValueIsObject(context_, existing_surface);
	failure = nullptr;
	const bool use_surface =
		(view_surface || !has_existing_surface) && surface_width >= 1.0 && surface_height >= 1.0;
	if (use_surface) {
		JSObjectRef surface = JSObjectMake(context_, nullptr, nullptr);
		if (surface != nullptr &&
			SetJsProperty(
				context_, surface, "width", JSValueMakeNumber(context_, surface_width),
				&failure) &&
			SetJsProperty(
				context_, surface, "height", JSValueMakeNumber(context_, surface_height),
				&failure) && failure == nullptr) {
			SetJsProperty(context_, global, "__null3dSurface", surface, &failure);
		}
		failure = nullptr;
	}
	std::vector<uint8_t> bytes;
	std::string error;
	if (!platform_.ReadAsset(entry, &bytes, &error)) {
		platform_.ReportStartResult(
			token, false, error.empty() ? "cannot read the native sketch entry" : error);
		return;
	}
	const std::string source(bytes.begin(), bytes.end());
	if (!RunScriptOnMain(source, entry, &error)) {
		platform_.ReportStartResult(
			token, false, error.empty() ? "the native sketch entry failed" : error);
		return;
	}
	failure = nullptr;
	if (!SetJsProperty(
			context_, global, "__null3dStartToken",
			JSValueMakeNumber(context_, static_cast<double>(token)), &failure) ||
		failure != nullptr) {
		platform_.ReportStartResult(token, false, "cannot set the native start token");
		return;
	}
	if (!start_script.empty()) {
		std::vector<uint8_t> script_bytes;
		std::string script_error;
		if (!platform_.ReadAsset(start_script, &script_bytes, &script_error)) {
			platform_.ReportStartResult(
				token, false,
				script_error.empty() ? "cannot read the native start script" : script_error);
			return;
		}
		const std::string script_source(script_bytes.begin(), script_bytes.end());
		if (!RunScriptOnMain(script_source, start_script, &script_error)) {
			platform_.ReportStartResult(
				token, false,
				script_error.empty() ? "the native start script failed" : script_error);
		}
		return;
	}
	JSStringRef name = MakeJsString("__null3dNativeStart", 19);
	if (name == nullptr) {
		platform_.ReportStartResult(token, false, "cannot name the native start hook");
		return;
	}
	failure = nullptr;
	JSValueRef function = JSObjectGetProperty(context_, global, name, &failure);
	JSStringRelease(name);
	JSObjectRef start_function =
		failure == nullptr && function != nullptr ? JSValueToObject(context_, function, &failure)
												  : nullptr;
	if (failure != nullptr || start_function == nullptr ||
		!JSObjectIsFunction(context_, start_function)) {
		platform_.ReportStartResult(
			token, false, "the native sketch entry did not install __null3dNativeStart");
		return;
	}
	JSValueRef entry_value = MakeJsStringValue(context_, entry.data(), entry.size());
	JSValueRef preset_value = MakeJsStringValue(context_, preset.data(), preset.size());
	if (entry_value == nullptr || preset_value == nullptr) {
		platform_.ReportStartResult(token, false, "cannot make the native start arguments");
		return;
	}
	main_loop_->ProtectTracked(entry_value);
	main_loop_->ProtectTracked(preset_value);
	JSValueRef args[4] = {
		JSValueMakeNumber(context_, static_cast<double>(token)),
		entry_value,
		preset_value,
		JSValueMakeBoolean(context_, input),
	};
	failure = nullptr;
	JSObjectCallAsFunction(context_, start_function, global, 4, args, &failure);
	main_loop_->UnprotectTracked(entry_value);
	main_loop_->UnprotectTracked(preset_value);
	if (failure != nullptr) {
		platform_.ReportStartResult(token, false, JsExceptionText(context_, failure));
	}
}

void Host::RegisterFrameLoop(const std::shared_ptr<EventLoop>& loop) {
	if (frame_hub_ && loop) frame_hub_->AddLoop(loop);
}

void Host::RequestPlatformFrame() {
	if (frame_hub_) frame_hub_->RequestFrame();
}

void Host::CleanupMainJs() {
	ClearPendingUiMessages();
	ClearPendingLabelBindings();
	ClearPendingLabelFrames();
	platform_.SetViewListener({});
	platform_.SetLifecycleListener({});
	platform_.SetInputNotify({});
	platform_.SetGamepadChangeListener({});
	platform_.SetUiMessageListener({});
	platform_.SetLabelBindListener({});
	pointer_locked_.store(false, std::memory_order_release);
	ClearPointerLockWaiters();
	if (main_loop_) ClearNetworkRequestsForLoop(*main_loop_);
	ClearGamepadCache();
	ClearObservers();
	label_binding_observers_count_.store(0, std::memory_order_release);
	if (main_loop_) CloseBroadcastEndpointsForLoop(*main_loop_);
	CloseStep("the worker scripts");
	ShutdownWorkersOnMainThread();
	ClearBlobUrls();
	if (main_loop_) main_loop_->SetPoller(nullptr, std::chrono::milliseconds(0));
	CloseStep("the GPU to give the window back");
	if (webgpu_) webgpu_->ReleaseWindow();
	CloseStep("the GPU device");
	if (webgpu_) webgpu_->Stop();
	CloseStep("the job threads of the engine");
	const bool had_engine = engine_active_.exchange(false, std::memory_order_acq_rel);
	StopJobWorkers();
	CloseStep("the memory of the engine");
	if (had_engine) null3d_destroyEngine();
	job_worker_count_.store(0, std::memory_order_relaxed);
	memory_.reset();
	memory_object_ = nullptr;
	glue_object_ = nullptr;
	context_ = nullptr;
	// The event loop frees the script context next, with every GPU object that the script held.
	CloseStep("the script context and its GPU objects");
}

void Host::CloseStep(std::string_view name) {
	if (close_log_ != nullptr) close_log_->Step(name);
}

bool Host::RunScriptOnMain(
	const std::string& source, const std::string& filename, std::string* error) {
	if (context_ == nullptr) {
		if (error != nullptr) *error = "the host is not initialized";
		return false;
	}
	JSStringRef script = MakeJsString(source.data(), source.size());
	JSStringRef url = MakeJsString(filename.data(), filename.size());
	if (script == nullptr || url == nullptr) {
		if (script != nullptr) JSStringRelease(script);
		if (url != nullptr) JSStringRelease(url);
		if (error != nullptr) *error = "cannot encode the script";
		return false;
	}
	JSValueRef exception = nullptr;
	JSValueRef result =
		JSEvaluateScript(context_, script, JSContextGetGlobalObject(context_), url, 1, &exception);
	JSStringRelease(url);
	JSStringRelease(script);
	(void)result;
	if (exception != nullptr) {
		if (error != nullptr) *error = filename + ": " + JsExceptionText(context_, exception);
		return false;
	}
	return true;
}

bool Host::RunScript(
	const std::string& source, const std::string& filename, std::string* error) {
	const std::shared_ptr<EventLoop> loop = SharedMainLoop();
	if (!loop) {
		if (error != nullptr) *error = "the host is not initialized";
		return false;
	}
	bool ok = false;
	const bool ran = loop->RunSync(
		[&] { ok = RunScriptOnMain(source, filename, error); });
	if (!ran) {
		if (error != nullptr) *error = "the host is stopping";
		return false;
	}
	return ok;
}

bool Host::CheckMemoryBridge(std::string* error) {
	const std::shared_ptr<EventLoop> loop = SharedMainLoop();
	if (!loop) {
		if (error != nullptr) *error = "the host is not initialized";
		return false;
	}
	bool ok = false;
	std::string result;
	const bool ran = loop->RunSync([&] {
		if (memory_ == nullptr) {
			result = "the memory bridge is not installed";
			return;
		}
		ok = memory_->Verify(&result);
	});
	if (!ran) {
		if (error != nullptr) *error = "the host is stopping";
		return false;
	}
	if (error != nullptr) *error = result;
	return ok;
}

bool Host::ConfigureSurface(
	uint32_t width, uint32_t height, bool transparent, SurfaceConfiguration* chosen,
	std::string* error) {
	const SurfaceSelection selection =
		ChooseSurfaceConfiguration(platform_.SurfaceOffers(), width, height, transparent);
	if (!selection.ok) {
		if (error != nullptr) *error = selection.error;
		return false;
	}
	if (!platform_.ConfigureSurface(selection.configuration, error)) return false;
	configured_surface_width_.store(selection.configuration.width, std::memory_order_release);
	configured_surface_height_.store(selection.configuration.height, std::memory_order_release);
	if (chosen != nullptr) *chosen = selection.configuration;
	return true;
}

std::shared_ptr<EventLoop> Host::SharedMainLoop() const {
	std::lock_guard<std::mutex> lock(main_loop_mutex_);
	return main_loop_;
}

void Host::SetMainLoop(std::shared_ptr<EventLoop> loop) {
	std::lock_guard<std::mutex> lock(main_loop_mutex_);
	main_loop_.swap(loop);
}

void Host::Pause() {
	const bool wasHidden = lifecycle_hidden_.exchange(true, std::memory_order_acq_rel);
	platform_.Pause();
	if (webgpu::ShaderStore* store = webgpu::ShaderStore::ForProcess()) store->Paused();
	lifecycle_hidden_.store(true, std::memory_order_release);
	const std::shared_ptr<EventLoop> loop = SharedMainLoop();
	if (wasHidden || !loop) return;
	std::weak_ptr<EventLoop> weak = loop;
	PostInOrder(loop, [weak]() {
		if (std::shared_ptr<EventLoop> target = weak.lock())
			target->host().NotifyLifecycleObservers(LifecycleEvent::Hidden);
	});
}

void Host::LeftScreen() {
	if (webgpu::ShaderStore* store = webgpu::ShaderStore::ForProcess()) store->Stopped();
}

void Host::Resume() {
	const bool wasHidden = lifecycle_hidden_.exchange(false, std::memory_order_acq_rel);
	platform_.Resume();
	if (webgpu::ShaderStore* store = webgpu::ShaderStore::ForProcess()) store->Resumed();
	const bool platformHidden = platform_.LifecycleHidden();
	lifecycle_hidden_.store(platformHidden, std::memory_order_release);
	const bool notifyShown = wasHidden && !platformHidden;
	const std::shared_ptr<EventLoop> loop = SharedMainLoop();
	if (!loop) {
		if (frame_hub_) frame_hub_->RequestFrame();
		return;
	}
	std::weak_ptr<EventLoop> weak = loop;
	if (!PostInOrder(loop, [weak, notifyShown]() {
			std::shared_ptr<EventLoop> target = weak.lock();
			if (!target) return;
			if (notifyShown) target->host().NotifyLifecycleObservers(LifecycleEvent::Shown);
			target->host().RequestPlatformFrame();
		})) {
		if (frame_hub_) frame_hub_->RequestFrame();
	}
}

void* Host::JobWordPointer(uint32_t address, size_t bytes, size_t alignment) const {
	if (address == 0 || alignment == 0 || address % alignment != 0) return nullptr;
	const uint64_t size = null3d_memory_size();
	const uint64_t offset = address;
	if (size == 0 || offset > size || bytes > size - offset) return nullptr;
	uint8_t* base = null3d_memory_base();
	if (base == nullptr) return nullptr;
	return base + offset;
}

bool Host::SetJobWorkersYielded(bool yielded) {
	if (!engine_active_.load(std::memory_order_acquire)) return false;
	const uint32_t yield_address = null3d_jobsYieldAddress();
	const uint32_t wake_address = null3d_jobsWakeAddress();
	if (yield_address == 0 || wake_address == 0) return false;
	uint32_t* yield_pointer = static_cast<uint32_t*>(
		JobWordPointer(yield_address, sizeof(uint32_t), alignof(uint32_t)));
	if (yield_pointer == nullptr ||
		JobWordPointer(wake_address, sizeof(uint32_t), alignof(uint32_t)) == nullptr) {
		return false;
	}
	// The NDK's C++ library lacks std::atomic_ref, so the shared word uses the compiler's atomic
	// builtins on every platform.
	if (yielded) {
		__atomic_fetch_add(yield_pointer, 1u, __ATOMIC_SEQ_CST);
	} else {
		uint32_t current = __atomic_load_n(yield_pointer, __ATOMIC_SEQ_CST);
		while (current > 0 &&
			   !__atomic_compare_exchange_n(
				   yield_pointer, &current, current - 1, true, __ATOMIC_SEQ_CST,
				   __ATOMIC_SEQ_CST)) {
		}
	}
	WakeJobWorkers();
	return true;
}

bool Host::StopJobWorkersThroughControlBlock() {
	if (!engine_active_.load(std::memory_order_acquire)) return false;
	const uint32_t stop_address = null3d_jobsStopAddress();
	const uint32_t wake_address = null3d_jobsWakeAddress();
	if (stop_address == 0 || wake_address == 0) return false;
	uint8_t* stop_pointer = static_cast<uint8_t*>(
		JobWordPointer(stop_address, sizeof(uint8_t), alignof(uint8_t)));
	if (stop_pointer == nullptr ||
		JobWordPointer(wake_address, sizeof(uint32_t), alignof(uint32_t)) == nullptr) {
		return false;
	}
	__atomic_store_n(stop_pointer, static_cast<uint8_t>(1), __ATOMIC_SEQ_CST);
	WakeJobWorkers();
	return true;
}

void Host::WakeJobWorkers() {
	null3d_wake_job_workers();
}

void Host::SetJobWorkerCallHandler(JobWorkerCallHandler handler) {
	std::lock_guard<std::mutex> lock(call_handler_mutex_);
	call_handler_ = std::move(handler);
}

double Host::Now() const {
	return platform_.NowMs();
}

void Host::Report(const char* bytes, size_t length) const {
	platform_.Log(bytes, length);
}

void Host::ReportFault(std::string_view message) const {
	platform_.LogFault(message);
}

void Host::PrepareInitEngine() {
	if (!engine_active_.load(std::memory_order_acquire)) StopJobWorkers();
}

void Host::AfterInitEngine(uint32_t requested_workers, bool started) {
	if (started) {
		job_worker_count_.store(
			std::min(requested_workers, kMaxJobWorkers), std::memory_order_release);
		engine_active_.store(true, std::memory_order_release);
		StartJobWorkers();
	} else if (!engine_active_.load(std::memory_order_acquire)) {
		job_worker_count_.store(0, std::memory_order_relaxed);
		StopJobWorkers();
	}
}

void Host::BeforeDestroyEngine() {
	engine_active_.store(false, std::memory_order_release);
	StopJobWorkers();
}

void Host::AfterDestroyEngine() {
	engine_active_.store(false, std::memory_order_release);
	job_worker_count_.store(0, std::memory_order_relaxed);
}

bool Host::RefreshMemory(JSValueRef* exception) {
	if (memory_ == nullptr) {
		ThrowError(context_, exception, "the memory bridge is not installed");
		return false;
	}
	return memory_->Refresh(exception);
}

void Host::WorkerLoop(uint32_t index) {
	for (;;) {
		const uint32_t outcome = null3d_jobWorkerLoop(index);
		if (outcome == 0) break;
		if (outcome == 1) {
			JobWorkerCallHandler handler;
			{
				std::lock_guard<std::mutex> lock(call_handler_mutex_);
				handler = call_handler_;
			}
			if (handler) {
				try {
					handler(index);
				} catch (...) {
					ReportFault("null3D host job worker call failed");
				}
			}
			null3d_jobWorkerCallDone(index);
			worker_calls_completed_.fetch_add(1, std::memory_order_relaxed);
			continue;
		}
		if (outcome == 2) {
			worker_yields_.fetch_add(1, std::memory_order_relaxed);
			std::this_thread::sleep_for(std::chrono::milliseconds(1));
			continue;
		}
		break;
	}
	worker_threads_exited_.fetch_add(1, std::memory_order_relaxed);
}

void Host::StartJobWorkers() {
	std::vector<std::thread> failed;
	uint32_t count = 0;
	{
		std::lock_guard<std::mutex> lock(workers_mutex_);
		if (!engine_active_.load(std::memory_order_acquire) || stopping_workers_ ||
			job_worker_count_.load(std::memory_order_acquire) == 0 || !job_workers_.empty()) {
			return;
		}
		count = job_worker_count_.load(std::memory_order_acquire);
		try {
			job_workers_.reserve(count);
			for (uint32_t index = 0; index < count; ++index) {
				job_workers_.emplace_back([this, index] { WorkerLoop(index); });
				worker_threads_started_.fetch_add(1, std::memory_order_relaxed);
			}
		} catch (const std::system_error&) {
			failed.swap(job_workers_);
		}
		if (failed.empty()) {
			const uint32_t previous = peak_job_workers_.load(std::memory_order_relaxed);
			if (count > previous) peak_job_workers_.store(count, std::memory_order_relaxed);
		}
	}
	if (!failed.empty()) {
		null3d_stop_job_workers();
		for (std::thread& worker : failed) {
			if (worker.joinable()) worker.join();
		}
		ReportFault("null3D host could not start its job workers");
	}
}

void Host::StopJobWorkers() {
	std::vector<std::thread> joining;
	{
		std::lock_guard<std::mutex> lock(workers_mutex_);
		stopping_workers_ = true;
		joining.swap(job_workers_);
	}
	null3d_stop_job_workers();
	for (std::thread& worker : joining) {
		if (worker.joinable()) worker.join();
	}
	std::lock_guard<std::mutex> lock(workers_mutex_);
	stopping_workers_ = false;
}

size_t Host::job_threads() const {
	std::lock_guard<std::mutex> lock(workers_mutex_);
	return job_workers_.size();
}

} // namespace null3d::host
