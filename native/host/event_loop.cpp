#include "event_loop.h"

#include "host.h"
#include "js_util.h"
#include "platform.h"
#include "text.h"

#include <algorithm>
#include <system_error>
#include <utility>

namespace null3d::host {

namespace {

thread_local EventLoop* tls_loop = nullptr;

// A timer that this many timers led to waits at least the delay below, as in a browser. A page that
// sets a timer again and again without a delay then leaves the thread free in between.
constexpr int kTimerNestingLimit = 5;
constexpr double kNestedTimerMs = 4;

double NestedDelay(double delay_ms, int nesting) {
	return nesting >= kTimerNestingLimit ? std::max(delay_ms, kNestedTimerMs) : delay_ms;
}

// Keeps a JavaScript value alive while native code looks up or calls with it.
class ProtectedValue {
public:
	ProtectedValue(JSContextRef context, JSValueRef value) : context_(context), value_(value) {
		if (context_ != nullptr && value_ != nullptr) JSValueProtect(context_, value_);
	}
	~ProtectedValue() {
		if (context_ != nullptr && value_ != nullptr) JSValueUnprotect(context_, value_);
	}
	ProtectedValue(const ProtectedValue&) = delete;
	ProtectedValue& operator=(const ProtectedValue&) = delete;

private:
	JSContextRef context_;
	JSValueRef value_;
};

} // namespace

EventLoop::EventLoop(Host& host, std::string name)
	: host_(host), name_(std::move(name)) {}

EventLoop::~EventLoop() {
	Stop();
}

EventLoop* EventLoop::Current() {
	return ScriptMustEnd() ? nullptr : tls_loop;
}

bool EventLoop::Ended() const {
	return !cleaning_ && (abandoned_.load(std::memory_order_acquire) || host_.scripts_ended());
}

bool EventLoop::ScriptMustEnd() {
	EventLoop* loop = tls_loop;
	if (loop == nullptr || !loop->Ended()) return false;
	if (!std::exchange(loop->break_noted_, true)) {
		const std::string note = "a script was broken off, because its host ends: " + loop->name_;
		loop->host_.Report(note.data(), note.size());
	}
	return true;
}

bool EventLoop::WorkEnds() {
	const EventLoop* loop = tls_loop;
	if (loop == nullptr) return false;
	return loop->abandoned_.load(std::memory_order_acquire) || loop->host_.scripts_ended() ||
		loop->host_.leaving();
}

void EventLoop::Abandon() {
	abandoned_.store(true, std::memory_order_release);
	{
		std::lock_guard<std::mutex> lock(inline_mutex_);
		for (const std::weak_ptr<EventLoop>& weak : inline_loops_) {
			if (std::shared_ptr<EventLoop> loop = weak.lock()) {
				loop->abandoned_.store(true, std::memory_order_release);
			}
		}
	}
	RequestStop();
}

bool EventLoop::OnThread() const {
	return tls_loop == this;
}

bool EventLoop::Start(std::function<bool(std::string*)> setup, std::string* error) {
	std::lock_guard<std::mutex> thread_lock(thread_mutex_);
	if (thread_.joinable()) {
		if (error != nullptr) *error = "the event loop is already started";
		return false;
	}
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		stopping_state_ = false;
		stopping_flag_.store(false, std::memory_order_release);
		tasks_.clear();
		sync_tasks_.clear();
	}
	{
		std::lock_guard<std::mutex> lock(start_mutex_);
		started_ = false;
		start_error_.clear();
	}
	std::string thread_error;
	thread_ = host_.platform().StartHelperThread(
		[this, setup = std::move(setup)]() mutable { ThreadMain(std::move(setup)); },
		&thread_error);
	if (!thread_.joinable()) {
		if (error != nullptr) {
			*error = thread_error.empty() ? "cannot start the JavaScript thread" : thread_error;
		}
		return false;
	}
	std::unique_lock<std::mutex> lock(start_mutex_);
	start_condition_.wait(lock, [this] { return started_; });
	if (error != nullptr) *error = start_error_;
	return start_error_.empty();
}

bool EventLoop::CreateContext(
	std::function<bool(std::string*)>& setup, std::string* error) {
	group_ = JSContextGroupCreate();
	if (group_ != nullptr) {
		context_ = JSGlobalContextCreateInGroup(group_, nullptr);
	}
	std::string message;
	bool ok = context_ != nullptr;
	if (ok) {
		JSStringRef name = MakeJsString(name_.data(), name_.size());
		if (name != nullptr) {
			JSGlobalContextSetName(context_, name);
			JSStringRelease(name);
		}
		global_ = JSContextGetGlobalObject(context_);
		if (setup) ok = setup(&message);
	}
	if (!ok && message.empty()) message = "cannot create the JavaScriptCore context";
	if (!ok) {
		if (error != nullptr) *error = message;
		return false;
	}
	return true;
}

void EventLoop::ThreadMain(std::function<bool(std::string*)> setup) {
	tls_loop = this;
	std::string error;
	const bool ok = CreateContext(setup, &error);
	{
		std::lock_guard<std::mutex> lock(start_mutex_);
		start_error_ = ok ? std::string() : error;
		started_ = true;
	}
	start_condition_.notify_all();
	if (ok) RunLoop();
	Cleanup();
	tls_loop = nullptr;
}

bool EventLoop::StartInline(std::function<bool(std::string*)> setup, std::string* error) {
	std::lock_guard<std::mutex> thread_lock(thread_mutex_);
	if (thread_.joinable() || inline_mode_ || context_ != nullptr) {
		if (error != nullptr) *error = "the event loop is already started";
		return false;
	}
	inline_mode_ = true;
	std::string message;
	EventLoop* previous = tls_loop;
	tls_loop = this;
	const bool ok = CreateContext(setup, &message);
	if (!ok) Cleanup();
	tls_loop = previous;
	if (!ok) {
		inline_mode_ = false;
		if (error != nullptr) *error = message;
		return false;
	}
	return true;
}

void EventLoop::Cleanup() {
	cleaning_ = true;
	// Nothing may post to this loop from here on, also on a setup that failed before a stop request.
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		stopping_state_ = true;
		stopping_flag_.store(true, std::memory_order_release);
	}
	state_condition_.notify_all();
	timers_.clear();
	frame_callbacks_.clear();
	if (cleanup_) {
		auto cleanup = std::move(cleanup_);
		cleanup_ = nullptr;
		try {
			cleanup();
		} catch (...) {
		}
	}
	if (context_ != nullptr) {
		for (const auto& entry : protected_values_) {
			for (size_t remaining = entry.second; remaining > 0; --remaining) {
				JSValueUnprotect(context_, entry.first);
			}
		}
	}
	protected_values_.clear();
	helpers_ = nullptr;
	global_ = nullptr;
	if (context_ != nullptr) {
		JSGlobalContextRelease(context_);
		context_ = nullptr;
	}
	if (group_ != nullptr) {
		JSContextGroupRelease(group_);
		group_ = nullptr;
	}
	// Runs once, after the context and its objects are gone or when none was ever made. Inline worker
	// loops never call it: only the main loop gives the GPU bridge its turn.
	auto released = std::move(context_released_);
	context_released_ = nullptr;
	if (released && !inline_mode_) {
		try {
			released();
		} catch (...) {
		}
	}
}

void EventLoop::RequestStop() {
	std::vector<std::shared_ptr<SyncTask>> pending;
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		stopping_state_ = true;
		stopping_flag_.store(true, std::memory_order_release);
		tasks_.clear();
		pending.swap(sync_tasks_);
	}
	for (const std::shared_ptr<SyncTask>& state : pending) {
		bool cancelled = false;
		{
			std::lock_guard<std::mutex> lock(state->mutex);
			if (!state->started && !state->done) {
				state->cancelled = true;
				state->done = true;
				state->ran = false;
				cancelled = true;
			}
		}
		if (cancelled) state->condition.notify_all();
	}
	state_condition_.notify_all();
	if (inline_mode_) {
		if (std::shared_ptr<EventLoop> driver = inline_driver_.lock()) driver->WakeInline();
	}
}

void EventLoop::Stop() {
	if (inline_mode_) {
		RequestStop();
		if (std::shared_ptr<EventLoop> driver = inline_driver_.lock()) {
			driver->RemoveInlineLoop(this);
		}
		if (!OnThread()) {
			EventLoop* previous = tls_loop;
			tls_loop = this;
			Cleanup();
			tls_loop = previous;
		}
		return;
	}
	if (OnThread()) {
		RequestStop();
		return;
	}
	Abandon();
	std::lock_guard<std::mutex> lock(thread_mutex_);
	if (thread_.joinable()) thread_.join();
}

void EventLoop::SetInlineDriver(const std::weak_ptr<EventLoop>& driver) {
	inline_driver_ = driver;
}

void EventLoop::AddInlineLoop(const std::shared_ptr<EventLoop>& loop) {
	if (!loop) return;
	std::lock_guard<std::mutex> lock(inline_mutex_);
	inline_loops_.push_back(loop);
}

void EventLoop::RemoveInlineLoop(const EventLoop* loop) {
	std::lock_guard<std::mutex> lock(inline_mutex_);
	for (auto it = inline_loops_.begin(); it != inline_loops_.end();) {
		std::shared_ptr<EventLoop> current = it->lock();
		if (!current || current.get() == loop) it = inline_loops_.erase(it);
		else ++it;
	}
}

void EventLoop::WakeInline() {
	std::lock_guard<std::mutex> lock(state_mutex_);
	inline_wake_ = true;
	state_condition_.notify_all();
}

bool EventLoop::Post(std::function<void()> task) {
	if (!task) return false;
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		if (stopping_state_) return false;
		tasks_.push_back(std::move(task));
	}
	if (inline_mode_) {
		if (std::shared_ptr<EventLoop> driver = inline_driver_.lock()) driver->WakeInline();
	} else {
		state_condition_.notify_one();
	}
	return true;
}

bool EventLoop::PostFrame(double time_ms) {
	std::weak_ptr<EventLoop> weak = weak_from_this();
	return Post([weak, time_ms] {
		if (std::shared_ptr<EventLoop> loop = weak.lock()) {
			if (!loop->stopping()) loop->DeliverFrame(time_ms);
		}
	});
}

bool EventLoop::RunSync(const std::function<void()>& task) {
	if (!task) return true;
	if (OnThread()) {
		task();
		return true;
	}
	auto state = std::make_shared<SyncTask>();
	{
		std::lock_guard<std::mutex> lock(state_mutex_);
		if (stopping_state_) return false;
		tasks_.push_back([this, state, task] {
			{
				std::lock_guard<std::mutex> guard(state->mutex);
				if (state->cancelled) return;
				state->started = true;
			}
			bool ran = false;
			std::exception_ptr error;
			try {
				task();
				ran = true;
			} catch (...) {
				error = std::current_exception();
			}
			{
				std::lock_guard<std::mutex> guard(state->mutex);
				if (!state->done) {
					state->done = true;
					state->ran = ran;
					state->error = error;
				}
			}
			state->condition.notify_all();
			{
				std::lock_guard<std::mutex> guard(state_mutex_);
				sync_tasks_.erase(
					std::remove(sync_tasks_.begin(), sync_tasks_.end(), state),
					sync_tasks_.end());
			}
		});
		sync_tasks_.push_back(state);
	}
	if (inline_mode_) {
		if (std::shared_ptr<EventLoop> driver = inline_driver_.lock()) driver->WakeInline();
	} else {
		state_condition_.notify_one();
	}
	std::unique_lock<std::mutex> lock(state->mutex);
	state->condition.wait(lock, [&] { return state->done; });
	if (state->error) std::rethrow_exception(state->error);
	return state->ran;
}

bool EventLoop::PopTask(std::function<void()>& task) {
	std::lock_guard<std::mutex> lock(state_mutex_);
	if (tasks_.empty()) return false;
	task = std::move(tasks_.front());
	tasks_.pop_front();
	return true;
}

bool EventLoop::RunOneTask() {
	std::function<void()> task;
	if (!PopTask(task)) return false;
	if (task) RunGuarded("event loop task", task);
	return true;
}

void EventLoop::RunGuarded(const char* what, const std::function<void()>& work) {
	try {
		work();
	} catch (const std::exception& failure) {
		ReportUncaught(std::string(what) + " failed: " + failure.what());
	} catch (...) {
		ReportUncaught(std::string(what) + " failed");
	}
}

void EventLoop::SetPoller(std::function<void()> poller, std::chrono::milliseconds interval) {
	poller_ = std::move(poller);
	if (poller_) {
		poller_interval_ = interval.count() > 0 ? interval : std::chrono::milliseconds(1);
		next_poll_ = std::chrono::steady_clock::now();
	}
}

bool EventLoop::RunTurn() {
	bool ran = false;
	for (const auto step :
		 {&EventLoop::RunDueTimer, &EventLoop::RunDuePoller, &EventLoop::RunOneTask}) {
		if (stopping_flag_.load(std::memory_order_acquire)) break;
		// A script whose player has left hears of it before any timer, message or frame that waits.
		RunGuarded("event delivery", [this] { host_.DeliverLeave(*this); });
		if (stopping_flag_.load(std::memory_order_acquire)) break;
		if ((this->*step)()) ran = true;
	}
	return ran;
}

bool EventLoop::RunDuePoller() {
	if (!poller_ || std::chrono::steady_clock::now() < next_poll_) return false;
	RunGuarded("event loop poller", poller_);
	next_poll_ = std::chrono::steady_clock::now() + poller_interval_;
	return true;
}

void EventLoop::RunLoop() {
	for (;;) {
		if (stopping_flag_.load(std::memory_order_acquire)) return;
		const bool ran = RunTurn();
		if (PumpInline() || ran) continue;
		std::unique_lock<std::mutex> lock(state_mutex_);
		if (stopping_state_ || !tasks_.empty()) continue;
		if (inline_wake_) {
			inline_wake_ = false;
			continue;
		}
		auto deadline = NextTimerDeadline();
		if (poller_) {
			if (deadline == std::chrono::steady_clock::time_point::max() ||
				next_poll_ < deadline) {
				deadline = next_poll_;
			}
		}
		const auto inline_deadline = NextInlineDeadline();
		if (inline_deadline < deadline) deadline = inline_deadline;
		if (deadline != std::chrono::steady_clock::time_point::max()) {
			state_condition_.wait_until(lock, deadline, [this] {
				return stopping_state_ || !tasks_.empty() || inline_wake_;
			});
		} else {
			state_condition_.wait(lock, [this] {
				return stopping_state_ || !tasks_.empty() || inline_wake_;
			});
		}
	}
}

bool EventLoop::PumpInline() {
	std::vector<std::shared_ptr<EventLoop>> loops;
	{
		std::lock_guard<std::mutex> lock(inline_mutex_);
		std::vector<std::weak_ptr<EventLoop>> kept;
		kept.reserve(inline_loops_.size());
		for (const std::weak_ptr<EventLoop>& weak : inline_loops_) {
			if (std::shared_ptr<EventLoop> loop = weak.lock()) {
				kept.push_back(loop);
				loops.push_back(std::move(loop));
			}
		}
		inline_loops_.swap(kept);
	}
	// Every inline loop gets a turn, so a busy one cannot hold back the next.
	bool any = false;
	for (const std::shared_ptr<EventLoop>& loop : loops) {
		if (!loop) continue;
		if (loop->stopping()) {
			loop->Stop();
			continue;
		}
		EventLoop* previous = tls_loop;
		tls_loop = loop.get();
		const bool ran = loop->RunTurn();
		tls_loop = previous;
		if (!ran) continue;
		any = true;
		if (loop->stopping()) loop->Stop();
	}
	return any;
}

std::chrono::steady_clock::time_point EventLoop::NextInlineDeadline() {
	std::vector<std::shared_ptr<EventLoop>> loops;
	{
		std::lock_guard<std::mutex> lock(inline_mutex_);
		std::vector<std::weak_ptr<EventLoop>> kept;
		kept.reserve(inline_loops_.size());
		for (const std::weak_ptr<EventLoop>& weak : inline_loops_) {
			if (std::shared_ptr<EventLoop> loop = weak.lock()) {
				kept.push_back(loop);
				loops.push_back(std::move(loop));
			}
		}
		inline_loops_.swap(kept);
	}
	auto earliest = std::chrono::steady_clock::time_point::max();
	for (const std::shared_ptr<EventLoop>& loop : loops) {
		if (!loop || loop->stopping()) continue;
		const auto deadline = loop->NextTimerDeadline();
		if (deadline < earliest) earliest = deadline;
	}
	return earliest;
}

std::chrono::steady_clock::time_point EventLoop::NextTimerDeadline() const {
	bool any = false;
	std::chrono::steady_clock::time_point earliest{};
	for (const auto& entry : timers_) {
		const Timer& timer = entry.second;
		if (timer.firing || timer.cancelled) continue;
		if (!any || timer.due < earliest) {
			earliest = timer.due;
			any = true;
		}
	}
	return any ? earliest : std::chrono::steady_clock::time_point::max();
}

bool EventLoop::RunDueTimer() {
	const auto now = std::chrono::steady_clock::now();
	uint64_t chosen = 0;
	std::chrono::steady_clock::time_point earliest{};
	for (const auto& entry : timers_) {
		const Timer& timer = entry.second;
		if (timer.firing || timer.cancelled || timer.due > now) continue;
		if (chosen == 0 || timer.due < earliest || (timer.due == earliest && entry.first < chosen)) {
			chosen = entry.first;
			earliest = timer.due;
		}
	}
	if (chosen == 0) return false;
	auto it = timers_.find(chosen);
	if (it == timers_.end()) return false;
	JSObjectRef callback = it->second.callback;
	const bool repeating = it->second.repeating;
	const double interval_ms = it->second.interval_ms;
	it->second.firing = true;
	const int outer = std::exchange(timer_nesting_, it->second.nesting);
	InvokeCallback(callback, 0, nullptr, "timer callback");
	timer_nesting_ = outer;
	it = timers_.find(chosen);
	if (it == timers_.end()) return true;
	if (it->second.cancelled || !repeating) {
		JSObjectRef old = it->second.callback;
		timers_.erase(it);
		UnprotectTracked(old);
	} else {
		it->second.firing = false;
		const double wait_ms = NestedDelay(interval_ms > 0 ? interval_ms : 1.0, it->second.nesting);
		if (it->second.nesting < kTimerNestingLimit) ++it->second.nesting;
		it->second.due = std::chrono::steady_clock::now() +
			std::chrono::duration_cast<std::chrono::steady_clock::duration>(
				std::chrono::duration<double, std::milli>(wait_ms));
	}
	return true;
}

void EventLoop::InvokeCallback(
	JSObjectRef function, size_t argc, const JSValueRef argv[], const std::string& label) {
	if (function == nullptr || context_ == nullptr || Ended()) return;
	JSValueRef exception = nullptr;
	try {
		JSObjectCallAsFunction(context_, function, nullptr, argc, argv, &exception);
	} catch (...) {
		ReportException(context_, nullptr, label);
		return;
	}
	if (exception != nullptr) ReportException(context_, exception, label);
}

void EventLoop::ReportException(
	JSContextRef context, JSValueRef exception, const std::string& label) {
	std::string text = JsExceptionText(context != nullptr ? context : context_, exception);
	if (!label.empty()) text = label + ": " + text;
	ReportUncaught(text);
}

// Calls the JavaScript host log hook, which the page bootstrap wraps with its source-map
// remapper. Returns false when the hook is missing or throws, so the caller logs the raw text.
bool EventLoop::ReportThroughLogHook(const std::string& text) {
	if (context_ == nullptr || global_ == nullptr) return false;
	JSValueRef failure = nullptr;
	JSStringRef host_name = MakeJsString("__null3dHost", 12);
	if (host_name == nullptr) return false;
	JSValueRef hooks_value = JSObjectGetProperty(context_, global_, host_name, &failure);
	JSStringRelease(host_name);
	if (failure != nullptr || hooks_value == nullptr || !JSValueIsObject(context_, hooks_value))
		return false;
	ProtectedValue hooks_guard(context_, hooks_value);
	JSObjectRef hooks = JSValueToObject(context_, hooks_value, &failure);
	if (failure != nullptr || hooks == nullptr) return false;

	JSStringRef log_name = MakeJsString("log", 3);
	if (log_name == nullptr) return false;
	JSValueRef log_value = JSObjectGetProperty(context_, hooks, log_name, &failure);
	JSStringRelease(log_name);
	if (failure != nullptr || log_value == nullptr || !JSValueIsObject(context_, log_value))
		return false;
	ProtectedValue log_guard(context_, log_value);
	JSObjectRef log_fn = JSValueToObject(context_, log_value, &failure);
	if (failure != nullptr || log_fn == nullptr || !JSObjectIsFunction(context_, log_fn))
		return false;

	JSValueRef level = MakeJsStringValue(context_, "error", 5);
	if (level == nullptr) return false;
	ProtectedValue level_guard(context_, level);
	JSValueRef message = MakeJsStringValue(context_, text.data(), text.size());
	if (message == nullptr) return false;
	ProtectedValue message_guard(context_, message);

	JSValueRef arguments[2] = {level, message};
	JSValueRef call_failure = nullptr;
	log_hook_active_ = true;
	log_hook_logged_ = false;
	bool threw = false;
	try {
		JSObjectCallAsFunction(context_, log_fn, hooks, 2, arguments, &call_failure);
	} catch (...) {
		threw = true;
	}
	log_hook_active_ = false;
	const bool logged = log_hook_logged_;
	log_hook_logged_ = false;
	return logged || (!threw && call_failure == nullptr);
}

void EventLoop::NoteHostLog() {
	if (log_hook_active_) log_hook_logged_ = true;
}

void EventLoop::ReportUncaught(const std::string& text) {
	// An abandoned script fails by design, and no one may take that for a fault of the game.
	if (ScriptMustEnd()) return;
	const bool logged = ReportThroughLogHook(text);
	if (uncaught_handler_) {
		uncaught_handler_(text);
		return;
	}
	if (!logged) host_.ReportFault(text);
}

void EventLoop::SetUncaughtHandler(std::function<void(const std::string&)> handler) {
	uncaught_handler_ = std::move(handler);
}

void EventLoop::SetHelpers(JSObjectRef helpers) {
	if (helpers_ != nullptr) UnprotectTracked(helpers_);
	helpers_ = helpers;
	if (helpers_ != nullptr) ProtectTracked(helpers_);
}

void EventLoop::ProtectTracked(JSValueRef value) {
	if (value == nullptr || context_ == nullptr) return;
	JSValueProtect(context_, value);
	++protected_values_[value];
}

void EventLoop::UnprotectTracked(JSValueRef value) {
	if (value == nullptr || context_ == nullptr) return;
	auto it = protected_values_.find(value);
	if (it == protected_values_.end()) return;
	JSValueUnprotect(context_, value);
	if (--it->second == 0) protected_values_.erase(it);
}

JSValueRef EventLoop::CallHelper(
	const char* name, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
	if (helpers_ == nullptr || context_ == nullptr) {
		return ThrowError(context_, exception, "the JavaScript host helpers are not installed");
	}
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		return ThrowError(context_, exception, "cannot make a JavaScript helper name");
	}
	JSValueRef function_value = JSObjectGetProperty(context_, helpers_, key, exception);
	JSStringRelease(key);
	if (exception != nullptr && *exception != nullptr) return JSValueMakeUndefined(context_);
	if (function_value == nullptr || !JSValueIsObject(context_, function_value)) {
		return ThrowError(context_, exception, std::string("missing helper ") + name);
	}
	JSObjectRef function = JSValueToObject(context_, function_value, exception);
	if (function == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context_);
	}
	return JSObjectCallAsFunction(context_, function, helpers_, argc, argv, exception);
}

uint64_t EventLoop::AddTimer(
	JSObjectRef callback, double delay_ms, double interval_ms, bool repeating,
	JSValueRef* exception) {
	if (callback == nullptr || !JSObjectIsFunction(context_, callback)) {
		ThrowTypeError(context_, exception, "a timer callback must be a function");
		return 0;
	}
	if (!(delay_ms > 0) || delay_ms > 2147483647.0) delay_ms = 0;
	if (!(interval_ms > 0) || interval_ms > 2147483647.0) interval_ms = 0;
	delay_ms = NestedDelay(delay_ms, timer_nesting_);
	const uint64_t id = next_id_++;
	Timer timer;
	timer.callback = callback;
	timer.nesting = std::min(timer_nesting_ + 1, kTimerNestingLimit);
	timer.due = std::chrono::steady_clock::now() +
		std::chrono::duration_cast<std::chrono::steady_clock::duration>(
			std::chrono::duration<double, std::milli>(delay_ms));
	timer.interval_ms = interval_ms;
	timer.repeating = repeating;
	ProtectTracked(callback);
	timers_[id] = timer;
	return id;
}

bool EventLoop::ClearTimer(uint64_t id) {
	auto it = timers_.find(id);
	if (it == timers_.end()) return false;
	if (it->second.firing) {
		it->second.cancelled = true;
		return true;
	}
	JSObjectRef callback = it->second.callback;
	timers_.erase(it);
	UnprotectTracked(callback);
	return true;
}

uint64_t EventLoop::AddFrameCallback(JSObjectRef callback, JSValueRef* exception) {
	if (callback == nullptr || !JSObjectIsFunction(context_, callback)) {
		ThrowTypeError(context_, exception, "a frame callback must be a function");
		return 0;
	}
	const uint64_t id = next_id_++;
	ProtectTracked(callback);
	frame_callbacks_[id] = callback;
	return id;
}

bool EventLoop::CancelFrame(uint64_t id) {
	auto it = frame_callbacks_.find(id);
	if (it == frame_callbacks_.end()) return false;
	JSObjectRef callback = it->second;
	frame_callbacks_.erase(it);
	UnprotectTracked(callback);
	return true;
}

void EventLoop::RequestPlatformFrame() {
	if (frame_requests_.Request()) host_.RequestPlatformFrame();
}

void EventLoop::EndFrameDelivery() {
	if (frame_requests_.EndDelivery(!frame_callbacks_.empty()) && !host_.leaving()) {
		host_.RequestPlatformFrame();
	}
}

void EventLoop::DeliverFrame(double time_ms) {
	struct DeliveryGuard {
		EventLoop& loop;
		~DeliveryGuard() { loop.EndFrameDelivery(); }
	} guard{*this};
	frame_requests_.BeginDelivery();
	std::vector<uint64_t> ids;
	ids.reserve(frame_callbacks_.size());
	for (const auto& entry : frame_callbacks_) ids.push_back(entry.first);
	for (uint64_t id : ids) {
		// A player who has left sees no frame, and the script must soon hear of it.
		if (host_.leaving()) return;
		auto it = frame_callbacks_.find(id);
		if (it == frame_callbacks_.end()) continue;
		JSObjectRef callback = it->second;
		frame_callbacks_.erase(it);
		JSValueRef argument = JSValueMakeNumber(context_, time_ms);
		InvokeCallback(callback, 1, &argument, "frame callback");
		UnprotectTracked(callback);
	}
}

} // namespace null3d::host
