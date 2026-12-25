#include "host.h"

#include "event_loop.h"
#include "host_hooks.h"
#include "js_util.h"
#include "structured_clone.h"
#include "text.h"

#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

constexpr const char* kWorkerScript = "worker.js";

bool ReadBroadcastId(
	JSContextRef context, JSValueRef value, uint64_t* id, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsNumber(context, value)) {
		ThrowTypeError(context, exception, "a broadcast channel id must be a number");
		return false;
	}
	JSValueRef failure = nullptr;
	const double number = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	if (!std::isfinite(number) || number < 1 || number != std::floor(number) ||
		number > 9007199254740991.0) {
		ThrowTypeError(context, exception, "a broadcast channel id must be a positive integer");
		return false;
	}
	*id = static_cast<uint64_t>(number);
	return true;
}

// Reads the test-only switch that runs a helper worker's tasks on the main loop's thread.
bool InlineWorkersEnabled(JSContextRef context, EventLoop& loop) {
	JSValueRef failure = nullptr;
	JSStringRef key = JSStringCreateWithUTF8CString("__null3dTestInlineWorkers");
	if (key == nullptr) return false;
	JSValueRef value = JSObjectGetProperty(context, loop.global(), key, &failure);
	JSStringRelease(key);
	if (failure != nullptr || value == nullptr) return false;
	return JSValueIsBoolean(context, value) && JSValueToBoolean(context, value);
}

bool ReadWorkerId(
	JSContextRef context, JSValueRef value, uint64_t* id, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsNumber(context, value)) {
		ThrowTypeError(context, exception, "a worker id must be a number");
		return false;
	}
	JSValueRef failure = nullptr;
	const double number = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	if (!std::isfinite(number) || number < 1 || number != std::floor(number) ||
		number > 9007199254740991.0) {
		ThrowTypeError(context, exception, "a worker id must be a positive integer");
		return false;
	}
	*id = static_cast<uint64_t>(number);
	return true;
}

class WorkerRuntime : public std::enable_shared_from_this<WorkerRuntime> {
public:
	WorkerRuntime(
		Host& host, uint64_t id, std::string key, bool has_start_options,
		std::string start_options)
		: host_(host),
		  id_(id),
		  key_(std::move(key)),
		  has_start_options_(has_start_options),
		  start_options_(std::move(start_options)) {}

	~WorkerRuntime() {
		if (loop_) loop_->Stop();
	}

	uint64_t id() const { return id_; }
	bool failed() const { return failed_.load(std::memory_order_acquire); }

	bool Start(bool inline_mode, std::string* error) {
		loop_ = std::make_shared<EventLoop>(host_, "worker " + key_);
		loop_->set_attachment(this);
		auto setup = [this](std::string* setup_error) -> bool {
			EventLoop& loop = *loop_;
			JSContextRef context = loop.context();
			JSValueRef exception = nullptr;
			auto fail = [&](const std::string& message) {
				if (setup_error != nullptr) *setup_error = message;
				return false;
			};
			if (!InstallRuntimeHelpers(loop, &exception)) {
				return fail("cannot install the worker helpers: " +
					JsExceptionText(context, exception));
			}
			JSObjectRef controls = JSObjectMake(context, nullptr, nullptr);
			if (controls == nullptr) return fail("cannot create the worker host controls");
			if (!InstallCommonHostHooks(loop, controls, &exception)) {
				return fail("cannot bind the worker services: " +
					JsExceptionText(context, exception));
			}
			if (!InstallWorkerHooks(loop, controls, &exception)) {
				return fail("cannot bind the worker controls: " +
					JsExceptionText(context, exception));
			}
			if (!SetJsProperty(context, loop.global(), "__null3dHost", controls, &exception)) {
				return fail("cannot bind the worker host controls: " +
					JsExceptionText(context, exception));
			}
			if (!SetJsProperty(
					context, loop.global(), "__null3dWorkerName",
					MakeJsStringValue(context, key_.data(), key_.size()), &exception)) {
				return fail("cannot set the worker name: " +
					JsExceptionText(context, exception));
			}
			if (has_start_options_ &&
				!SetJsProperty(
					context, loop.global(), "__null3dStartOptions",
					MakeJsStringValue(
						context, start_options_.data(), start_options_.size()),
					&exception)) {
				return fail("cannot set the worker start options: " +
					JsExceptionText(context, exception));
			}
			loop.SetUncaughtHandler(
				[this](const std::string& message) { NotifyError(message); });
			loop.SetCleanup([this] {
				host_.CloseBroadcastEndpointsForLoop(*loop_);
				host_.ClearNetworkRequestsForLoop(*loop_);
			});
			return true;
		};
		if (inline_mode) {
			EventLoop* driver = host_.main_loop();
			if (driver == nullptr) {
				if (error != nullptr) *error = "the main event loop is not available";
				return false;
			}
			loop_->SetInlineDriver(driver->weak_from_this());
			if (!loop_->StartInline(std::move(setup), error)) return false;
			driver->AddInlineLoop(loop_);
		} else {
			if (!loop_->Start(std::move(setup), error)) return false;
		}
		host_.RegisterFrameLoop(loop_);
		std::weak_ptr<WorkerRuntime> weak = weak_from_this();
		if (!loop_->Post([weak] {
				if (std::shared_ptr<WorkerRuntime> runtime = weak.lock()) runtime->Boot();
			})) {
			if (error != nullptr) *error = "cannot start the worker event loop";
			return false;
		}
		return true;
	}

	// Breaks off the script of the worker and does not wait for it.
	void EndScript() {
		if (loop_) loop_->Abandon();
	}

	void Stop() {
		if (loop_) loop_->Stop();
	}

	void PostMessage(std::shared_ptr<SerializedMessage> message) {
		if (!loop_ || failed()) return;
		std::weak_ptr<WorkerRuntime> weak = weak_from_this();
		loop_->Post([weak, message = std::move(message)]() mutable {
			if (std::shared_ptr<WorkerRuntime> runtime = weak.lock()) {
				runtime->DeliverMessage(std::move(message));
			}
		});
	}

	// Keeps a hold until the worker has handled each message that it has now, and the main script
	// each answer that the worker sent to them. A loop that has ended drops the hold with its tasks.
	void KeepBehindMessages(std::shared_ptr<void> hold) {
		if (!loop_ || failed()) return;
		loop_->Post([host = &host_, hold = std::move(hold)]() mutable {
			host->ReleaseBehindMessages(std::move(hold));
		});
	}

private:
	static WorkerRuntime* FromLoop(EventLoop& loop) {
		return static_cast<WorkerRuntime*>(loop.attachment());
	}

	void NotifyError(const std::string& message) {
		host_.PostWorkerErrorFromWorker(id_, message);
	}

	void FailBoot(const std::string& message) {
		failed_.store(true, std::memory_order_release);
		NotifyError(message);
		if (loop_) loop_->RequestStop();
	}

	void Boot() {
		if (failed() || !loop_) return;
		EventLoop& loop = *loop_;
		std::vector<uint8_t> bytes;
		std::string error;
		if (!host_.platform().ReadAsset(kWorkerScript, &bytes, &error)) {
			FailBoot(error);
			return;
		}
		JSContextRef context = loop.context();
		JSStringRef script =
			MakeJsString(reinterpret_cast<const char*>(bytes.data()), bytes.size());
		JSStringRef filename = MakeJsString(kWorkerScript, std::char_traits<char>::length(kWorkerScript));
		if (script == nullptr || filename == nullptr) {
			if (script != nullptr) JSStringRelease(script);
			if (filename != nullptr) JSStringRelease(filename);
			FailBoot("cannot encode worker.js");
			return;
		}
		JSValueRef exception = nullptr;
		JSEvaluateScript(context, script, loop.global(), filename, 1, &exception);
		JSStringRelease(script);
		JSStringRelease(filename);
		if (exception != nullptr) {
			FailBoot("worker.js: " + JsExceptionText(context, exception));
		}
	}

	void DeliverMessage(std::shared_ptr<SerializedMessage> message) {
		if (failed() || !loop_ || message == nullptr) return;
		EventLoop& loop = *loop_;
		if (handler_ == nullptr) {
			pending_messages_.push_back(std::move(message));
			return;
		}
		DeliverOne(loop, std::move(message));
	}

	void DeliverOne(EventLoop& loop, std::shared_ptr<SerializedMessage> message) {
		JSValueRef value = nullptr;
		JSValueRef exception = nullptr;
		if (!DeserializeMessage(loop, *message, &value, &exception)) {
			NotifyError(
				"worker message: " + JsExceptionText(loop.context(), exception));
			return;
		}
		loop.ProtectTracked(value);
		JSValueRef argument = value;
		loop.InvokeCallback(handler_, 1, &argument, "worker message handler");
		loop.UnprotectTracked(value);
	}

	void SetHandler(JSObjectRef handler, JSValueRef* exception) {
		if (handler == nullptr || !JSObjectIsFunction(loop_->context(), handler)) {
			ThrowTypeError(loop_->context(), exception, "a worker message handler must be a function");
			return;
		}
		if (handler_ != nullptr) {
			const JSObjectRef previous = handler_;
			loop_->UnprotectTracked(previous);
		}
		handler_ = handler;
		loop_->ProtectTracked(handler_);
		if (pending_messages_.empty()) return;
		std::vector<std::shared_ptr<SerializedMessage>> pending;
		pending.swap(pending_messages_);
		for (std::shared_ptr<SerializedMessage>& message : pending) {
			if (failed()) break;
			DeliverOne(*loop_, std::move(message));
		}
	}

	JSValueRef PostToMain(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
		auto message = std::make_shared<SerializedMessage>();
		JSValueRef data = Arg(context, argc, argv, 0);
		JSValueRef transfer = Arg(context, argc, argv, 1);
		if (!SerializeMessage(*loop_, data, transfer, message.get(), exception)) {
			return JSValueMakeUndefined(context);
		}
		host_.PostToMainFromWorker(id_, std::move(message));
		return JSValueMakeUndefined(context);
	}

	JSValueRef SetMessageHandler(
		JSContextRef context, size_t argc, const JSValueRef argv[], JSValueRef* exception) {
		JSObjectRef handler = ToCallable(context, Arg(context, argc, argv, 0), exception);
		if (handler == nullptr) return JSValueMakeUndefined(context);
		SetHandler(handler, exception);
		return JSValueMakeUndefined(context);
	}

	static JSValueRef HookPostToMain(
		JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
		const JSValueRef argv[], JSValueRef* exception) {
		(void)function;
		(void)this_object;
		EventLoop* loop = EventLoop::Current();
		if (loop == nullptr) {
			return ThrowError(context, exception, "the worker JavaScript thread is not active");
		}
		WorkerRuntime* runtime = FromLoop(*loop);
		if (runtime == nullptr) {
			return ThrowError(context, exception, "the worker runtime is not active");
		}
		return runtime->PostToMain(context, argc, argv, exception);
	}

	static JSValueRef HookSetMessageHandler(
		JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
		const JSValueRef argv[], JSValueRef* exception) {
		(void)function;
		(void)this_object;
		EventLoop* loop = EventLoop::Current();
		if (loop == nullptr) {
			return ThrowError(context, exception, "the worker JavaScript thread is not active");
		}
		WorkerRuntime* runtime = FromLoop(*loop);
		if (runtime == nullptr) {
			return ThrowError(context, exception, "the worker runtime is not active");
		}
		return runtime->SetMessageHandler(context, argc, argv, exception);
	}

	bool InstallWorkerHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
		JSContextRef context = loop.context();
		if (!InstallJsFunction(
				context, controls, "postToMain", &WorkerRuntime::HookPostToMain, exception)) {
			return false;
		}
		return InstallJsFunction(
			context, controls, "setWorkerMessageHandler",
			&WorkerRuntime::HookSetMessageHandler, exception);
	}

	Host& host_;
	uint64_t id_;
	std::string key_;
	bool has_start_options_;
	std::string start_options_;
	std::shared_ptr<EventLoop> loop_;
	std::atomic<bool> failed_{false};
	JSObjectRef handler_ = nullptr;
	std::vector<std::shared_ptr<SerializedMessage>> pending_messages_;
};

} // namespace

struct WorkerHandle {
	uint64_t id = 0;
	std::shared_ptr<WorkerRuntime> runtime;
	// Whether the worker may save for the game. The engine's own workers never do.
	bool may_save = true;
	JSObjectRef on_message = nullptr;
	JSObjectRef on_error = nullptr;
};

namespace {

JSValueRef MainStartWorkerHook(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		return ThrowError(context, exception, "the host JavaScript thread is not active");
	}
	return loop->host().StartWorkerHook(context, nullptr, argc, argv, exception);
}

JSValueRef MainPostToWorkerHook(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		return ThrowError(context, exception, "the host JavaScript thread is not active");
	}
	return loop->host().PostToWorkerHook(context, nullptr, argc, argv, exception);
}

JSValueRef MainTerminateWorkerHook(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		return ThrowError(context, exception, "the host JavaScript thread is not active");
	}
	return loop->host().TerminateWorkerHook(context, nullptr, argc, argv, exception);
}

} // namespace

bool Host::InstallWorkerMainHooks(
	EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	const struct {
		const char* name;
		JSObjectCallAsFunctionCallback callback;
	} entries[] = {
		{"startWorker", &MainStartWorkerHook},
		{"postToWorker", &MainPostToWorkerHook},
		{"terminateWorker", &MainTerminateWorkerHook},
	};
	for (const auto& entry : entries) {
		if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
			return false;
		}
	}
	return true;
}

JSValueRef Host::StartWorkerHook(
	JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	(void)controls;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) return ThrowError(context, exception, "the host JavaScript thread is not active");
	std::string key;
	if (!JsValueToUtf8(context, Arg(context, argc, argv, 0), key, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef on_message = ToCallable(context, Arg(context, argc, argv, 1), exception);
	if (on_message == nullptr) return JSValueMakeUndefined(context);
	JSObjectRef on_error = ToCallable(context, Arg(context, argc, argv, 2), exception);
	if (on_error == nullptr) return JSValueMakeUndefined(context);

	bool has_start_options = false;
	std::string start_options;
	JSStringRef options_key = JSStringCreateWithUTF8CString("__null3dStartOptions");
	if (options_key != nullptr) {
		JSValueRef options_value = JSObjectGetProperty(context, loop->global(), options_key, exception);
		JSStringRelease(options_key);
		if (exception != nullptr && *exception != nullptr) return JSValueMakeUndefined(context);
		if (options_value != nullptr && JSValueIsString(context, options_value)) {
			if (!JsValueToUtf8(context, options_value, start_options, exception)) {
				return JSValueMakeUndefined(context);
			}
			has_start_options = true;
		}
	}

	const bool inline_mode = InlineWorkersEnabled(context, *loop);
	const uint64_t id = next_worker_id_++;
	auto handle = std::make_shared<WorkerHandle>();
	handle->id = id;
	handle->may_save = !JSValueToBoolean(context, Arg(context, argc, argv, 3));
	handle->on_message = on_message;
	handle->on_error = on_error;
	loop->ProtectTracked(on_message);
	loop->ProtectTracked(on_error);
	auto runtime = std::make_shared<WorkerRuntime>(
		*this, id, key, has_start_options, start_options);
	handle->runtime = runtime;
	workers_[id] = handle;
	active_workers_.fetch_add(1, std::memory_order_acq_rel);
	std::string error;
	if (!runtime->Start(inline_mode, &error)) {
		workers_.erase(id);
		active_workers_.fetch_sub(1, std::memory_order_acq_rel);
		loop->UnprotectTracked(on_message);
		loop->UnprotectTracked(on_error);
		ThrowError(context, exception, error.empty() ? "cannot start the worker" : error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeNumber(context, static_cast<double>(id));
}

JSValueRef Host::PostToWorkerHook(
	JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	(void)controls;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) return ThrowError(context, exception, "the host JavaScript thread is not active");
	uint64_t id = 0;
	if (!ReadWorkerId(context, Arg(context, argc, argv, 0), &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	auto it = workers_.find(id);
	if (it == workers_.end() || !it->second->runtime || it->second->runtime->failed()) {
		ThrowError(context, exception, "worker " + std::to_string(id) + " is not running");
		return JSValueMakeUndefined(context);
	}
	auto message = std::make_shared<SerializedMessage>();
	if (!SerializeMessage(
			*loop, Arg(context, argc, argv, 1), Arg(context, argc, argv, 2), message.get(),
			exception)) {
		return JSValueMakeUndefined(context);
	}
	it->second->runtime->PostMessage(std::move(message));
	return JSValueMakeUndefined(context);
}

JSValueRef Host::TerminateWorkerHook(
	JSContextRef context, JSObjectRef controls, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	(void)controls;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) return ThrowError(context, exception, "the host JavaScript thread is not active");
	if (argc == 0 || JSValueIsUndefined(context, argv[0])) return JSValueMakeUndefined(context);
	uint64_t id = 0;
	if (!ReadWorkerId(context, argv[0], &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	auto it = workers_.find(id);
	if (it == workers_.end()) return JSValueMakeUndefined(context);
	std::shared_ptr<WorkerHandle> handle = std::move(it->second);
	workers_.erase(it);
	active_workers_.fetch_sub(1, std::memory_order_acq_rel);
	if (handle->runtime) handle->runtime->Stop();
	loop->UnprotectTracked(handle->on_message);
	loop->UnprotectTracked(handle->on_error);
	return JSValueMakeUndefined(context);
}

struct BroadcastEndpoint {
	uint64_t id = 0;
	std::string name;
	EventLoop* loop = nullptr;
	std::weak_ptr<EventLoop> weak_loop;
	JSObjectRef callback = nullptr;
	std::atomic<bool> closed{false};
};

namespace {

bool BroadcastNameMatches(const std::string& a, const std::string& b) {
	return a == b;
}

} // namespace

JSValueRef Host::BroadcastOpenHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	JSValueRef name_value = Arg(context, argc, argv, 0);
	if (name_value == nullptr || !JSValueIsString(context, name_value)) {
		ThrowTypeError(context, exception, "a broadcast channel name must be a string");
		return JSValueMakeUndefined(context);
	}
	std::string name;
	if (!JsValueToUtf8(context, name_value, name, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef callback = ToCallable(context, Arg(context, argc, argv, 1), exception);
	if (callback == nullptr) return JSValueMakeUndefined(context);
	loop.ProtectTracked(callback);
	auto endpoint = std::make_shared<BroadcastEndpoint>();
	endpoint->name = std::move(name);
	endpoint->loop = &loop;
	endpoint->weak_loop = loop.weak_from_this();
	endpoint->callback = callback;
	uint64_t id = 0;
	{
		std::lock_guard<std::mutex> lock(broadcast_mutex_);
		id = next_broadcast_id_++;
		endpoint->id = id;
		broadcast_endpoints_[id] = endpoint;
	}
	return JSValueMakeNumber(context, static_cast<double>(id));
}

JSValueRef Host::BroadcastPostHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	uint64_t id = 0;
	if (!ReadBroadcastId(context, Arg(context, argc, argv, 0), &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<BroadcastEndpoint> sender;
	{
		std::lock_guard<std::mutex> lock(broadcast_mutex_);
		auto found = broadcast_endpoints_.find(id);
		if (found != broadcast_endpoints_.end() && found->second->loop == &loop) {
			sender = found->second;
		}
	}
	if (!sender || sender->closed) {
		ThrowError(context, exception, "the broadcast channel is not active in this context");
		return JSValueMakeUndefined(context);
	}
	auto message = std::make_shared<SerializedMessage>();
	if (!SerializeMessage(
			loop, Arg(context, argc, argv, 1), JSValueMakeUndefined(context), message.get(),
			exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<std::shared_ptr<BroadcastEndpoint>> targets;
	{
		std::lock_guard<std::mutex> lock(broadcast_mutex_);
		for (const auto& entry : broadcast_endpoints_) {
			const std::shared_ptr<BroadcastEndpoint>& endpoint = entry.second;
			if (endpoint->id == sender->id || endpoint->closed) continue;
			if (!BroadcastNameMatches(endpoint->name, sender->name)) continue;
			targets.push_back(endpoint);
		}
	}
	for (const std::shared_ptr<BroadcastEndpoint>& target : targets) {
		std::shared_ptr<EventLoop> target_loop = target->weak_loop.lock();
		if (!target_loop || target_loop->stopping()) continue;
		target_loop->Post([target, message]() {
			if (target->closed || target->callback == nullptr) return;
			EventLoop* current = EventLoop::Current();
			if (current == nullptr || current != target->loop) return;
			JSContextRef target_context = current->context();
			JSValueRef value = nullptr;
			JSValueRef failure = nullptr;
			if (!DeserializeMessage(*current, *message, &value, &failure)) {
				current->host().ReportFault(
					"broadcast channel message: " + JsExceptionText(target_context, failure));
				return;
			}
			current->ProtectTracked(value);
			JSValueRef argument = value;
			current->InvokeCallback(
				target->callback, 1, &argument, "broadcast channel message");
			current->UnprotectTracked(value);
		});
	}
	return JSValueMakeUndefined(context);
}

JSValueRef Host::BroadcastCloseHook(
	EventLoop& loop, JSContextRef context, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	uint64_t id = 0;
	if (!ReadBroadcastId(context, Arg(context, argc, argv, 0), &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<BroadcastEndpoint> endpoint;
	{
		std::lock_guard<std::mutex> lock(broadcast_mutex_);
		auto found = broadcast_endpoints_.find(id);
		if (found != broadcast_endpoints_.end() && found->second->loop == &loop) {
			endpoint = found->second;
			broadcast_endpoints_.erase(found);
		}
	}
	if (!endpoint) return JSValueMakeUndefined(context);
	endpoint->closed = true;
	if (endpoint->callback != nullptr) {
		loop.UnprotectTracked(endpoint->callback);
		endpoint->callback = nullptr;
	}
	return JSValueMakeUndefined(context);
}

void Host::CloseBroadcastEndpointsForLoop(EventLoop& loop) {
	std::vector<std::shared_ptr<BroadcastEndpoint>> removed;
	{
		std::lock_guard<std::mutex> lock(broadcast_mutex_);
		for (auto it = broadcast_endpoints_.begin(); it != broadcast_endpoints_.end();) {
			if (it->second->loop == &loop) {
				removed.push_back(it->second);
				it = broadcast_endpoints_.erase(it);
			} else {
				++it;
			}
		}
	}
	for (const std::shared_ptr<BroadcastEndpoint>& endpoint : removed) {
		endpoint->closed = true;
		if (endpoint->callback != nullptr) {
			loop.UnprotectTracked(endpoint->callback);
			endpoint->callback = nullptr;
		}
	}
}

void Host::PostToMainFromWorker(
	uint64_t id, std::shared_ptr<SerializedMessage> message) {
	if (!main_loop_) return;
	std::weak_ptr<EventLoop> weak = main_loop_;
	main_loop_->Post([this, weak, id, message = std::move(message)]() mutable {
		std::shared_ptr<EventLoop> loop = weak.lock();
		if (!loop || loop->stopping()) return;
		auto it = workers_.find(id);
		if (it == workers_.end() || it->second->runtime->failed()) return;
		WorkerHandle& handle = *it->second;
		if (handle.on_message == nullptr) return;
		JSValueRef value = nullptr;
		JSValueRef exception = nullptr;
		if (!DeserializeMessage(*loop, *message, &value, &exception)) {
			loop->host().ReportFault("worker message: " + JsExceptionText(loop->context(), exception));
			return;
		}
		loop->ProtectTracked(value);
		JSValueRef argument = value;
		loop->InvokeCallback(handle.on_message, 1, &argument, "worker message handler");
		loop->UnprotectTracked(value);
	});
}

void Host::HoldForWorkerMessages() {
	for (const auto& entry : workers_) {
		const WorkerHandle& worker = *entry.second;
		if (worker.runtime && worker.may_save) worker.runtime->KeepBehindMessages(HoldForSave());
	}
}

void Host::ReleaseBehindMessages(std::shared_ptr<void> hold) {
	if (main_loop_) main_loop_->Post([hold = std::move(hold)]() mutable { hold.reset(); });
}

void Host::PostWorkerErrorFromWorker(uint64_t id, std::string message) {
	if (!main_loop_) return;
	std::weak_ptr<EventLoop> weak = main_loop_;
	main_loop_->Post([this, weak, id, message = std::move(message)]() mutable {
		std::shared_ptr<EventLoop> loop = weak.lock();
		if (!loop || loop->stopping()) return;
		auto it = workers_.find(id);
		if (it == workers_.end() || it->second->on_error == nullptr) return;
		JSContextRef context = loop->context();
		JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
		if (argument == nullptr) return;
		loop->ProtectTracked(argument);
		loop->InvokeCallback(it->second->on_error, 1, &argument, "worker error handler");
		loop->UnprotectTracked(argument);
	});
}

void Host::ShutdownWorkersOnMainThread() {
	std::vector<std::shared_ptr<WorkerHandle>> handles;
	handles.reserve(workers_.size());
	for (const auto& entry : workers_) handles.push_back(entry.second);
	workers_.clear();
	if (!handles.empty()) active_workers_.fetch_sub(handles.size(), std::memory_order_acq_rel);
	// Every worker hears of the end before the first wait, so they all end at the same time.
	for (const std::shared_ptr<WorkerHandle>& handle : handles) {
		if (handle->runtime) handle->runtime->EndScript();
	}
	for (const std::shared_ptr<WorkerHandle>& handle : handles) {
		if (handle->runtime) handle->runtime->Stop();
		if (main_loop_) {
			main_loop_->UnprotectTracked(handle->on_message);
			main_loop_->UnprotectTracked(handle->on_error);
		}
	}
}

} // namespace null3d::host
