#pragma once

#include "frame_request_gate.h"

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <exception>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace null3d::host {

class Host;

// One JavaScriptCore context and the thread that owns it. All JavaScript runs on this thread:
// scripts, timers, frame callbacks, posted messages and promise continuations. Each context has
// its own JavaScriptCore group so worker contexts can run at the same time as the main context.
class EventLoop : public std::enable_shared_from_this<EventLoop> {
public:
	EventLoop(Host& host, std::string name);
	~EventLoop();

	EventLoop(const EventLoop&) = delete;
	EventLoop& operator=(const EventLoop&) = delete;

	// Starts the thread, creates the context and runs setup on the JavaScript thread. Returns once
	// the context is ready or setup failed.
	bool Start(std::function<bool(std::string*)> setup, std::string* error);
	// True when Start made a helper thread, also when its setup then failed. False when no thread was
	// made, so no Cleanup will run and no context release will come from a thread.
	bool HasThread() const { return thread_.joinable(); }
	// Creates the context on the calling thread and runs setup there. Tasks and timers run when the
	// driver loop pumps this loop, so work on an inline worker shares the driver's thread.
	bool StartInline(std::function<bool(std::string*)> setup, std::string* error);
	// Stops the loop and joins its thread. On the loop's own thread it only requests a stop.
	void Stop();
	// Requests a stop without joining.
	void RequestStop();
	// Requests a stop from another thread and breaks off the script that runs: each of its later
	// calls into the host, the core or the GPU throws.
	void Abandon();
	// Makes `driver` pump this inline loop and wakes it when work arrives.
	void SetInlineDriver(const std::weak_ptr<EventLoop>& driver);
	// Registers an inline loop that this loop pumps, or removes it again.
	void AddInlineLoop(const std::shared_ptr<EventLoop>& loop);
	void RemoveInlineLoop(const EventLoop* loop);
	// Wakes the driver loop so it pumps the inline loops.
	void WakeInline();
	bool inline_mode() const { return inline_mode_; }

	// Posts a task to run on the JavaScript thread. Returns false when the loop is stopping.
	bool Post(std::function<void()> task);
	// Runs a task on the JavaScript thread and waits for it. Returns false when the loop stopped
	// before the task ran.
	bool RunSync(const std::function<void()>& task);
	// Posts a frame tick to the JavaScript thread.
	bool PostFrame(double time_ms);
	// Requests the platform's next frame tick. A request made while frame callbacks run is held
	// until all callbacks of that frame have returned, so several callbacks that ask for a frame
	// share one tick and none requests the next frame before this frame's work ends.
	void RequestPlatformFrame();

	bool OnThread() const;
	bool stopping() const { return stopping_flag_.load(std::memory_order_acquire); }

	// The loop of this thread. It is null while an abandoned script still runs.
	static EventLoop* Current();
	// Whether the script on this thread must end, as its loop was abandoned. Each call that asks this
	// then refuses its work, so the first one notes in the log that the script did not end by itself.
	static bool ScriptMustEnd();
	// Whether the engine should stop its own work on this thread, because the player leaves or the
	// script context ends. A script may ask this at any time, also once the host refuses its calls.
	static bool WorkEnds();
	JSContextRef context() const { return context_; }
	JSObjectRef global() const { return global_; }
	Host& host() { return host_; }
	const Host& host() const { return host_; }
	const std::string& name() const { return name_; }

	// A worker runtime or other owner attached to this loop.
	void set_attachment(void* attachment) { attachment_ = attachment; }
	void* attachment() const { return attachment_; }

	// The helper functions object that the host installs in the context.
	void SetHelpers(JSObjectRef helpers);
	JSObjectRef helpers() const { return helpers_; }
	// Calls a helper function with `this` set to the helpers object.
	JSValueRef CallHelper(
		const char* name, size_t argc, const JSValueRef argv[], JSValueRef* exception);

	// Protects a value for as long as the context lives, unless it is unprotected first. These
	// calls run on the JavaScript thread.
	void ProtectTracked(JSValueRef value);
	void UnprotectTracked(JSValueRef value);

	// Calls a JavaScript function from the event loop and reports any exception. Does nothing once the
	// script of this loop has been broken off.
	void InvokeCallback(
		JSObjectRef function, size_t argc, const JSValueRef argv[], const std::string& label);
	// Reports an exception through the log hook and any installed uncaught handler.
	void ReportException(JSContextRef context, JSValueRef exception, const std::string& label);
	void SetUncaughtHandler(std::function<void(const std::string&)> handler);
	// Notes that the JavaScript log hook wrote a line while reporting an uncaught exception.
	void NoteHostLog();

	// Timers and frame callbacks. These calls run on the JavaScript thread.
	uint64_t AddTimer(
		JSObjectRef callback, double delay_ms, double interval_ms, bool repeating,
		JSValueRef* exception);
	bool ClearTimer(uint64_t id);
	uint64_t AddFrameCallback(JSObjectRef callback, JSValueRef* exception);
	bool CancelFrame(uint64_t id);
	bool HasPendingFrames() const { return !frame_callbacks_.empty(); }
	void DeliverFrame(double time_ms);

	// Runs on the JavaScript thread before the context is released.
	void SetCleanup(std::function<void()> cleanup) { cleanup_ = std::move(cleanup); }
	// Runs once on the JavaScript thread after the context is released, also when no context was made.
	// Only the main loop is given one; worker loops have none.
	void SetContextReleased(std::function<void()> released) {
		context_released_ = std::move(released);
	}

	// Runs a native poller on the JavaScript thread at the given interval while the loop waits.
	// Call with an empty function to remove it.
	void SetPoller(std::function<void()> poller, std::chrono::milliseconds interval);

private:
	// Whether the script of this loop is over. Asked on the JavaScript thread.
	bool Ended() const;

	struct Timer {
		JSObjectRef callback = nullptr;
		std::chrono::steady_clock::time_point due{};
		double interval_ms = 0;
		bool repeating = false;
		bool firing = false;
		// How many timers led to this one, each set by the one before it.
		int nesting = 0;
		bool cancelled = false;
	};

	struct SyncTask {
		std::mutex mutex;
		std::condition_variable condition;
		bool done = false;
		bool ran = false;
		bool started = false;
		bool cancelled = false;
		std::exception_ptr error;
	};

	void ThreadMain(std::function<bool(std::string*)> setup);
	void RunLoop();
	void Cleanup();
	bool CreateContext(std::function<bool(std::string*)>& setup, std::string* error);
	// One fair turn: one due timer, the native poller when it is due, and one posted task. Returns
	// false when nothing was waiting.
	bool RunTurn();
	bool RunDueTimer();
	bool RunDuePoller();
	bool PumpInline();
	std::chrono::steady_clock::time_point NextTimerDeadline() const;
	std::chrono::steady_clock::time_point NextInlineDeadline();
	bool PopTask(std::function<void()>& task);
	bool RunOneTask();
	void EndFrameDelivery();
	// Runs host work and reports an exception that leaves it.
	void RunGuarded(const char* what, const std::function<void()>& work);
	bool ReportThroughLogHook(const std::string& text);
	void ReportUncaught(const std::string& text);

	Host& host_;
	std::string name_;

	std::thread thread_;
	std::mutex thread_mutex_;
	std::mutex start_mutex_;
	std::condition_variable start_condition_;
	bool started_ = false;
	std::string start_error_;
	void* attachment_ = nullptr;

	JSContextGroupRef group_ = nullptr;
	JSGlobalContextRef context_ = nullptr;
	JSObjectRef global_ = nullptr;
	JSObjectRef helpers_ = nullptr;
	std::function<void()> cleanup_;
	std::function<void()> context_released_;
	std::function<void(const std::string&)> uncaught_handler_;
	bool log_hook_active_ = false;
	bool log_hook_logged_ = false;
	std::unordered_map<JSValueRef, size_t> protected_values_;

	std::atomic<bool> stopping_flag_{false};
	std::atomic<bool> abandoned_{false};
	bool cleaning_ = false;
	bool break_noted_ = false;
	std::mutex state_mutex_;
	std::condition_variable state_condition_;
	std::deque<std::function<void()>> tasks_;
	std::vector<std::shared_ptr<SyncTask>> sync_tasks_;
	bool stopping_state_ = false;
	bool inline_mode_ = false;
	bool inline_wake_ = false;
	std::weak_ptr<EventLoop> inline_driver_;
	std::mutex inline_mutex_;
	std::vector<std::weak_ptr<EventLoop>> inline_loops_;

	uint64_t next_id_ = 1;
	std::map<uint64_t, Timer> timers_;
	// The nesting of the timer whose callback runs, or zero outside a timer callback.
	int timer_nesting_ = 0;
	std::map<uint64_t, JSObjectRef> frame_callbacks_;
	FrameRequestGate frame_requests_;
	std::function<void()> poller_;
	std::chrono::milliseconds poller_interval_{4};
	std::chrono::steady_clock::time_point next_poll_{};
};

} // namespace null3d::host
