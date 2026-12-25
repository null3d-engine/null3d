#pragma once

#include "app_sound.h"
#include "memory_bridge.h"
#include "platform.h"
#include "web_storage.h"

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace null3d::host {

namespace webgpu {
class Bridge;
}

class EventLoop;
class FrameHub;
struct SerializedMessage;
struct WorkerHandle;
struct BroadcastEndpoint;

// The core's MAX_WORKERS. The host starts no more threads than the core can name.
inline constexpr uint32_t kMaxJobWorkers = 255;

struct PendingUiMessage {
	uint32_t view_token = 0;
	std::string name;
	std::string json;
};

// One JavaScriptCore context that runs the core's calls through the glue object and wraps the core's
// memory as the memory object's buffer. A process holds one host at a time: Initialize fails while
// another host lives, and works again once that host is destroyed. The platform must outlive the
// host.
//
// The glue holds the 322 calls from null3d.h and no WebAssembly loader export (`initSync`). A native
// TypeScript host replaces the WebAssembly loader and its required-export check with these calls.
class CloseLog;

class Host {
public:
	// The log of the close is optional. It must outlive the host.
	explicit Host(Platform& platform, CloseLog* close_log = nullptr);
	~Host();

	Host(const Host&) = delete;
	Host& operator=(const Host&) = delete;

	// Creates the context, installs the host callbacks, the glue object and the memory object.
	bool Initialize(std::string* error);

	// Runs a classic JavaScript script in this host's context.
	bool RunScript(const std::string& source, const std::string& filename, std::string* error);

	// Checks that memory.buffer still wraps exactly the core's current base and usable length.
	bool CheckMemoryBridge(std::string* error);

	// Surface configuration uses the platform's offers and the shared selector.
	bool ConfigureSurface(
		uint32_t width, uint32_t height, bool transparent,
		SurfaceConfiguration* chosen = nullptr, std::string* error = nullptr);
	// Lifecycle: pause stops the frame clock and releases the surface; memory stays intact.
	void Pause();
	void Resume();
	// The app is out of sight after a pause, and the system may stop it soon.
	void LeftScreen();
	bool paused() const { return platform_.paused(); }

	// Job control words in the core's native memory, as the page's control block writes them.
	// SetJobWorkersYielded adds or removes one yield request and wakes native workers.
	bool SetJobWorkersYielded(bool yielded);
	// Writes the stop flag and wakes native workers, without joining the threads.
	bool StopJobWorkersThroughControlBlock();
	// Wakes every native job worker that waits for work.
	void WakeJobWorkers();
	// Gives the action that a job worker thread runs when the core asks it to leave its loop for a
	// host task. The host calls null3d_jobWorkerCallDone(index) after the handler returns. The
	// handler runs on the worker thread and must not call it itself.
	using JobWorkerCallHandler = std::function<void(uint32_t index)>;
	void SetJobWorkerCallHandler(JobWorkerCallHandler handler);

	Platform& platform() { return platform_; }
	const Platform& platform() const { return platform_; }

	// The app's sound, which a script context opens and the host closes with that context.
	AppSound& sound() { return sound_; }

	// The page's local and session storage for this host.
	WebStorage* storage() { return storage_.get(); }

	JSContextRef context() const { return context_; }
	JSObjectRef glue_object() const { return glue_object_; }
	JSObjectRef memory_object() const { return memory_object_; }
	size_t glue_function_count() const { return glue_function_count_; }
	size_t memory_wrap_count() const { return memory_ != nullptr ? memory_->wrap_count() : 0; }
	uint32_t peak_job_workers() const {
		return peak_job_workers_.load(std::memory_order_relaxed);
	}
	uint32_t worker_threads_started() const {
		return worker_threads_started_.load(std::memory_order_relaxed);
	}
	uint32_t worker_threads_exited() const {
		return worker_threads_exited_.load(std::memory_order_relaxed);
	}
	uint32_t worker_yields() const {
		return worker_yields_.load(std::memory_order_relaxed);
	}
	uint32_t worker_calls_completed() const {
		return worker_calls_completed_.load(std::memory_order_relaxed);
	}
	bool engine_active() const { return engine_active_.load(std::memory_order_acquire); }
	// The stable scene canvas token of the current script context. The first context uses 1; a
	// restarted script context will take the next value.
	uint32_t scene_canvas_token() const { return scene_canvas_token_; }

	// The active host for callback entries.
	static Host* Current();

	// A2 view, lifecycle and display hooks (section 3.3 of the platform design).
	JSValueRef ViewInfoHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef ViewTokenHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef ViewObserveHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef ViewUnsubscribeHook(
		EventLoop& loop, JSObjectRef function, JSContextRef context);
	JSValueRef LifecycleHiddenHook(JSContextRef context);
	JSValueRef LifecycleObserveHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef LifecycleUnsubscribeHook(
		EventLoop& loop, JSObjectRef function, JSContextRef context);
	void NotifyViewObservers(const ViewInfo& info);
	void NotifyLifecycleObservers(LifecycleEvent event);
	// A2 input, pointer lock and gamepad hooks.
	JSValueRef InputObserveSceneHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef InputRequestPointerLockHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef InputExitPointerLockHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef InputPointerLockedHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef InputObservePointerLockHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef InputGamepadsHook(JSContextRef context, JSValueRef* exception);
	JSValueRef InputObserveGamepadsHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef InputUnsubscribeHook(EventLoop& loop, JSObjectRef function, JSContextRef context);
	// A2 UI message and label hooks (section 3.3 of the platform design).
	JSValueRef UiSendMessageHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef UiOnMessageHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef UiObserveLabelBindingsHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef UiUnsubscribeHook(EventLoop& loop, JSObjectRef function, JSContextRef context);
	JSValueRef UiSendLabelFrameHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef UiClearLabelsHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef UiStatsHook(JSContextRef context, JSValueRef* exception);
	// A2 network hooks (section 6.3 of the platform design).
	JSValueRef NetworkFetchHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef NetworkCancelHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef ReportStartHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	JSValueRef ReportSketchStoppedHook(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception);
	void DeliverUiMessage(
		uint32_t view_token, const std::string& name, const std::string& json);
	void FlushPendingUiMessages();
	void ClearPendingUiMessages();
	void DropPendingUiMessagesExcept(uint32_t view_token);
	bool EnqueueLabelBinding(
		const std::shared_ptr<EventLoop>& loop, const LabelBindCommand& command);
	void FlushPendingLabelBindings();
	void ClearPendingLabelBindings();
	uint32_t DropPendingLabelBindingsForCurrent();
	void NotifyLabelBindingOnMain(const LabelBindCommand& command);
	void FlushPendingLabelFrame(uint32_t view_token);
	void ClearPendingLabelFrames();
	void DropPendingLabelFramesExcept(uint32_t view_token);
	void NotifyUiMessageObservers(const std::string& name, const std::string& json);
	void NotifyLabelBindingObservers(const LabelBindCommand& command);
	void StartSketchOnMain(
		uint32_t token, const std::string& entry, const std::string& start_options,
		const std::string& preset, bool input, const std::string& start_script);
	void RecordUiMessageError(uint64_t count = 1);
	void RecordMessageDroppedPreStart(uint64_t count = 1);
	void RecordLabelMalformed(uint64_t count = 1);
	void RecordLabelBindingStale(uint64_t count = 1);
	void RecordLabelBindingEarlyDropped(uint64_t count = 1);
	void RecordLabelBindingCapacityDropped(uint64_t count = 1);
	void RecordLabelSnapshotsDropped(uint64_t count = 1);
	void RecordLabelSnapshotsStale(uint64_t count = 1);

	// Updates lifecycle hidden state from a platform callback before its posted task runs.
	void ApplyLifecycleHidden(LifecycleEvent event);

	// Replaces the JavaScript context and its host hooks for a new script context generation.
	// Must run outside the main JavaScript thread. The core host registration and platform live on.
	bool RestartScriptContext(std::string* error);
	// Notes that the script is about to end, and starts the clock of its end. The engine's own work stops
	// from now on, while the game may still save. With `closes` the host closes, so no other script starts
	// after this one. Any thread may call it, and it waits for nothing.
	void Leave(bool closes);
	// Whether the script is about to end. Any thread may ask.
	bool leaving() const { return leaving_.load(std::memory_order_acquire); }
	// Once the player has left, gives the main script the input and changes that wait, in their order.
	// The main loop asks before each timer, poll and task, so the close overtakes all that waits.
	void DeliverLeave(EventLoop& loop);
	// Breaks off the script that runs, so a close or a restart that follows need not wait for the
	// rest of a load. Only those two may follow. Any thread but the script's own may call it.
	void EndScripts();
	// Holds a close open for a save, up to the limit of the close's caller, until the last copy of
	// the answer is gone. Any thread may call this and may let go, also after the host has ended.
	std::shared_ptr<void> HoldForSave();
	// The same for a save that the main script counts itself. Its context takes them along.
	void BeginScriptSave();
	void EndScriptSave();
	// Lets go of a hold once the main script has handled the messages that it has now.
	void ReleaseBehindMessages(std::shared_ptr<void> hold);
	// Whether the script has heard that its host closes, the game's workers have handled what it sent
	// them, and no save is open.
	bool saves_ended() const {
		return close_heard() && open_saves_->load(std::memory_order_acquire) == 0;
	}
	// Whether the script has heard that its host closes. A script in a long step hears nothing.
	// The first listener that runs after the close has begun hears of it, also one for a page that
	// hides, because a listener can save while it runs.
	bool close_heard() const { return close_heard_.load(std::memory_order_acquire); }
	// True from EndScripts until a new script context starts. The scripts of the workers end too.
	bool scripts_ended() const { return scripts_ended_.load(std::memory_order_acquire); }

	// Evaluates a native sketch entry on the main loop and starts its engine. The result arrives
	// later through the reportStart hook and Platform::ReportStartResult.
	bool StartSketchAsync(
		uint32_t token, const std::string& entry, const std::string& start_options,
		const std::string& preset, bool input, const std::string& start_script,
		std::string* error);
#ifdef NULL3D_HOST_TEST_FAILURE
	// Test builds can make the next main-loop start fail to exercise restart recovery.
	void FailNextScriptStartForTest(std::string reason) {
		next_start_failure_ = std::move(reason);
	}
	// Test builds can make the next start fail after the GPU bridge is made, when the close already
	// gave its devices and instance to the reaper thread.
	void FailSetupAfterBridgeForTest(std::string reason) {
		setup_failure_after_bridge_ = std::move(reason);
	}
#endif

	// Posts a frame request to the platform frame clock.
	void RequestPlatformFrame();
	// The main JavaScript loop, for its own thread.
	EventLoop* main_loop() const { return main_loop_.get(); }

	// Worker hooks for the main JavaScript context.
	bool InstallWorkerMainHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);
	// Worker messaging, called on the main JavaScript thread by the worker hooks.
	JSValueRef StartWorkerHook(
		JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef PostToWorkerHook(
		JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef TerminateWorkerHook(
		JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	// BroadcastChannel hooks, called on the context that owns the channel.
	JSValueRef BroadcastOpenHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef BroadcastPostHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	JSValueRef BroadcastCloseHook(
		EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
		JSValueRef* exception);
	// Removes the channels and pending network requests of one context. Runs on that context's
	// JavaScript thread.
	void CloseBroadcastEndpointsForLoop(EventLoop& loop);
	void ClearNetworkRequestsForLoop(EventLoop& loop);
	// Worker runtime entries, called from a worker thread.
	void PostToMainFromWorker(uint64_t id, std::shared_ptr<SerializedMessage> message);
	void PostWorkerErrorFromWorker(uint64_t id, std::string message);
	void RegisterFrameLoop(const std::shared_ptr<EventLoop>& loop);
	// Number of worker JavaScript threads that are still registered.
	size_t active_workers() const { return active_workers_.load(std::memory_order_acquire); }

	// The glue calls these around core calls that control the engine's workers and memory.
	void PrepareInitEngine();
	void AfterInitEngine(uint32_t requested_workers, bool started);
	void BeforeDestroyEngine();
	void AfterDestroyEngine();
	bool RefreshMemory(JSValueRef* exception);

	// The platform callbacks and the job worker lifecycle.
	double Now() const;
	void Report(const char* bytes, size_t length) const;
	void ReportFault(std::string_view message) const;
	void StartJobWorkers();
	void StopJobWorkers();
	size_t job_threads() const;

private:
	struct ObserverEntry {
		JSObjectRef handler = nullptr;
		JSObjectRef unsubscribe = nullptr;
	};
	struct PointerLockWaiter {
		JSObjectRef resolve = nullptr;
		JSObjectRef reject = nullptr;
		std::atomic<bool> settled{false};
		uint64_t id = 0;
	};
	struct NetworkWaiter {
		JSObjectRef resolve = nullptr;
		JSObjectRef reject = nullptr;
		std::atomic<bool> settled{false};
		uint64_t id = 0;
		uint64_t platform_id = 0;
		std::string url;
		std::shared_ptr<void> hold;
	};
	JSValueRef MakeViewInfoValue(
		JSContextRef context, const ViewInfo& info, JSValueRef* exception);
	JSValueRef MakeInputEventValue(
		JSContextRef context, const InputEvent& event, JSValueRef* exception);
	bool EnsureGamepadCache(JSContextRef context, JSValueRef* exception);
	void ClearGamepadCache();
	// Runs a view or lifecycle change on the main JavaScript thread, after the input that arrived
	// before it and before the input that arrives later. Any thread may call this, and it never
	// waits for a script. Returns false when the loop is stopping.
	bool PostInOrder(const std::shared_ptr<EventLoop>& loop, std::function<void()> change);
	// Takes the oldest input event or change. Returns false when none waits.
	bool TakeEvent(InputEvent* input, std::function<void()>* change);
	void DeliverEvents(EventLoop& loop);
	void DrainInput(const std::weak_ptr<EventLoop>& weak_loop,
		const std::shared_ptr<std::atomic<bool>>& pending);
	void DeliverInputEvent(EventLoop& loop, const InputEvent& event);
	void SetPointerLock(EventLoop& loop, bool locked);
	void NotifyGamepadObservers();
	void FinishPointerLock(
		EventLoop& loop, const std::shared_ptr<PointerLockWaiter>& waiter, bool locked,
		bool ok, const std::string& error);
	void ClearPointerLockWaiters();
	void CompleteNetworkRequest(
		EventLoop& loop, const std::shared_ptr<NetworkWaiter>& waiter,
		NetworkResult result);
	bool ValidateSceneToken(
		JSContextRef context, size_t argc, const JSValueRef argv[], size_t index, bool optional,
		JSValueRef* exception);
	void ClearObservers();
	bool RunScriptOnMain(
		const std::string& source, const std::string& filename, std::string* error);
	// Names the next step of a close in its log.
	void CloseStep(std::string_view name);
	void CleanupMainJs();
	// Lets go of the GPU library once the script context has ended, and reports a device that stays.
	void FreeGpu();
	// Ends the script context and all that belongs to it, as the first half of a restart.
	bool EndScriptContext(std::string* error);
	bool StartMainLoop(std::string* error);
	void ShutdownWorkersOnMainThread();
	// Holds a close open until each worker of the game has handled the messages that it has now.
	void HoldForWorkerMessages();
	void WorkerLoop(uint32_t index);
	void* JobWordPointer(uint32_t address, size_t bytes, size_t alignment) const;

	Platform& platform_;
	AppSound sound_;
	std::shared_ptr<FrameHub> frame_hub_;
	// The main JavaScript loop, for any thread. A restart replaces it while events arrive.
	std::shared_ptr<EventLoop> SharedMainLoop() const;
	void SetMainLoop(std::shared_ptr<EventLoop> loop);

	// One view or lifecycle change, and the input that arrived after the change before it.
	struct OrderedChange {
		std::deque<InputEvent> input;
		std::function<void()> change;
	};
	std::mutex changes_mutex_;
	std::deque<OrderedChange> changes_;

	mutable std::mutex main_loop_mutex_;
	std::shared_ptr<EventLoop> main_loop_;
	std::map<uint64_t, std::shared_ptr<WorkerHandle>> workers_;
	uint64_t next_worker_id_ = 1;
	std::atomic<size_t> active_workers_{0};
	JSContextRef context_ = nullptr;
	JSObjectRef glue_object_ = nullptr;
	JSObjectRef memory_object_ = nullptr;
	std::unique_ptr<MemoryBridge> memory_;
	std::unique_ptr<WebStorage> storage_;
	std::shared_ptr<webgpu::Bridge> webgpu_;
	CloseLog* const close_log_;
	std::atomic<bool> scripts_ended_{false};
	// One thread can leave while another starts a script. Each writes one of these marks and then reads
	// the other, so both keep the strict default order.
	std::atomic<bool> leaving_{false};
	std::atomic<bool> closes_{false};
	std::atomic<bool> close_heard_{false};
	// A hold can outlive the host, so each one shares the number.
	std::shared_ptr<std::atomic<int>> open_saves_ = std::make_shared<std::atomic<int>>(0);
	std::vector<std::shared_ptr<void>> script_saves_;
	size_t glue_function_count_ = 0;
	std::atomic<bool> engine_active_{false};
	std::atomic<uint32_t> job_worker_count_{0};
	mutable std::mutex workers_mutex_;
	mutable std::mutex broadcast_mutex_;
	std::map<uint64_t, std::shared_ptr<BroadcastEndpoint>> broadcast_endpoints_;
	uint64_t next_broadcast_id_ = 1;
	bool stopping_workers_ = false;
	std::vector<std::thread> job_workers_;
	mutable std::mutex call_handler_mutex_;
	JobWorkerCallHandler call_handler_;
	std::atomic<uint32_t> peak_job_workers_{0};
	std::atomic<uint32_t> worker_threads_started_{0};
	std::atomic<uint32_t> worker_threads_exited_{0};
	std::atomic<uint32_t> worker_yields_{0};
	std::atomic<uint32_t> worker_calls_completed_{0};
	std::map<uint32_t, ObserverEntry> view_observers_;
	std::map<uint32_t, ObserverEntry> lifecycle_observers_;
	std::map<uint32_t, ObserverEntry> input_observers_;
	std::map<uint32_t, ObserverEntry> pointer_lock_observers_;
	std::map<uint32_t, ObserverEntry> gamepad_observers_;
	std::map<uint32_t, ObserverEntry> ui_message_observers_;
	std::map<uint32_t, ObserverEntry> label_binding_observers_;
	std::deque<PendingUiMessage> pending_ui_messages_;
	bool ui_message_flush_scheduled_ = false;
	std::mutex label_binding_mutex_;
	std::deque<LabelBindCommand> pending_label_bindings_;
	bool label_binding_flush_scheduled_ = false;
	std::map<uint32_t, LabelFrame> pending_label_frames_;
	std::atomic<uint32_t> label_binding_observers_count_{0};
	std::atomic<uint32_t> configured_surface_width_{0};
	std::atomic<uint32_t> configured_surface_height_{0};
	std::map<JSObjectRef, uint32_t> view_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> lifecycle_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> input_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> pointer_lock_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> gamepad_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> ui_message_unsubscribe_ids_;
	std::map<JSObjectRef, uint32_t> label_binding_unsubscribe_ids_;
	uint32_t next_observer_id_ = 1;
	std::atomic<uint64_t> ui_message_errors_{0};
	std::atomic<uint64_t> ui_message_dropped_prestart_{0};
	std::atomic<uint64_t> ui_label_bindings_stale_{0};
	std::atomic<uint64_t> ui_label_bindings_early_dropped_{0};
	std::atomic<uint64_t> ui_label_bindings_capacity_dropped_{0};
	std::atomic<uint64_t> ui_label_snapshots_dropped_{0};
	std::atomic<uint64_t> ui_label_snapshots_stale_{0};
	std::atomic<uint64_t> ui_label_malformed_{0};
	std::atomic<bool> pointer_locked_{false};
	std::map<uint64_t, std::shared_ptr<PointerLockWaiter>> pointer_lock_waiters_;
	uint64_t next_pointer_lock_id_ = 1;
	mutable std::mutex network_mutex_;
	std::map<std::pair<const EventLoop*, uint64_t>, std::shared_ptr<NetworkWaiter>>
		network_waiters_;
	std::atomic<uint64_t> next_platform_network_id_{1};
	std::vector<GamepadReading> gamepad_readings_;
	JSObjectRef gamepads_cache_ = nullptr;
	JSObjectRef gamepad_objects_[4] = {};
	JSObjectRef gamepad_buttons_[4] = {};
	JSObjectRef gamepad_axes_[4] = {};
	JSStringRef gamepad_slot_key_ = nullptr;
	JSStringRef gamepad_connected_key_ = nullptr;
	JSStringRef gamepad_buttons_key_ = nullptr;
	JSStringRef gamepad_axes_key_ = nullptr;
	uint32_t scene_canvas_token_ = 1;
	std::atomic<bool> lifecycle_hidden_{false};
	std::atomic<bool> lifecycle_notified_hidden_{false};
#ifdef NULL3D_HOST_TEST_FAILURE
	std::string next_start_failure_;
	std::string setup_failure_after_bridge_;
#endif
};

} // namespace null3d::host
