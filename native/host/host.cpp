#include "host.h"

#include "jsc_glue.h"
#include "null3d.h"
#include "text.h"

#include <algorithm>
#include <chrono>
#include <system_error>
#include <utility>

namespace null3d::host {

namespace {

std::atomic<Host*> g_host{nullptr};
thread_local Host* tls_host = nullptr;

void ClearHostPointer(Host* host) {
	Host* expected = host;
	g_host.compare_exchange_strong(expected, nullptr, std::memory_order_acq_rel);
}

std::string ExceptionText(JSContextRef context, JSValueRef exception) {
	if (exception == nullptr) return "unknown JavaScript exception";
	std::string text;
	JSValueRef ignored = nullptr;
	if (!JsValueToUtf8(context, exception, text, &ignored) || text.empty()) {
		return "JavaScript exception";
	}
	return text;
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

bool InstallHostControls(JSContextRef context, JSObjectRef global, JSValueRef* exception) {
	JSObjectRef controls = JSObjectMake(context, nullptr, nullptr);
	if (controls == nullptr) {
		ThrowError(context, exception, "cannot create the native host controls");
		return false;
	}
	const struct {
		const char* name;
		JSObjectCallAsFunctionCallback callback;
	} entries[] = {
		{"setJobWorkersYielded", &HostSetJobWorkersYielded},
		{"stopJobWorkersThroughControlBlock", &HostStopJobWorkersThroughControlBlock},
		{"wakeJobWorkers", &HostWakeJobWorkers},
	};
	for (const auto& entry : entries) {
		JSStringRef key = JSStringCreateWithUTF8CString(entry.name);
		if (key == nullptr) {
			ThrowError(context, exception, "cannot make a native host control name");
			return false;
		}
		JSObjectRef function =
			JSObjectMakeFunctionWithCallback(context, key, entry.callback);
		if (function == nullptr) {
			JSStringRelease(key);
			ThrowError(
				context, exception,
				std::string("cannot make the native host control ") + entry.name);
			return false;
		}
		JSObjectSetProperty(
			context, controls, key, function, kJSPropertyAttributeNone, exception);
		JSStringRelease(key);
		if (exception != nullptr && *exception != nullptr) return false;
	}
	return SetJsProperty(context, global, "__null3dHost", controls, exception);
}

} // namespace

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

Host::Host(Platform& platform) : platform_(platform) {}

Host::~Host() {
	if (core_host_set_) {
		const bool had_engine = engine_active_.exchange(false, std::memory_order_acq_rel);
		StopJobWorkers();
		if (had_engine) null3d_destroyEngine();
		job_worker_count_.store(0, std::memory_order_relaxed);
	}
	ReleaseContext();
	ClearHostPointer(this);
}

Host* Host::Current() {
	Host* host = tls_host;
	return host != nullptr ? host : g_host.load(std::memory_order_acquire);
}

void Host::ReleaseContext() {
	memory_.reset();
	memory_object_ = nullptr;
	glue_object_ = nullptr;
	if (context_ != nullptr) {
		JSGlobalContextRelease(context_);
		context_ = nullptr;
	}
}

bool Host::Initialize(std::string* error) {
	if (context_ != nullptr) {
		if (error != nullptr) *error = "the host is already initialized";
		return false;
	}
	if (g_host.load(std::memory_order_acquire) != nullptr) {
		if (error != nullptr) *error = "another host is active in this process";
		return false;
	}
	auto fail = [&](const std::string& message) {
		if (error != nullptr) *error = message;
		ReleaseContext();
		ClearHostPointer(this);
		return false;
	};
	g_host.store(this, std::memory_order_release);

	Null3dHost core_host{};
	core_host.now = &Null3dHostNowCallback;
	core_host.wantJobWorkers = &Null3dHostWantJobWorkersCallback;
	core_host.report = &Null3dHostReportCallback;
	if (!null3d_set_host(core_host)) return fail("the core already has a host");
	core_host_set_ = true;

	context_ = JSGlobalContextCreate(nullptr);
	if (context_ == nullptr) return fail("cannot create a JavaScriptCore context");

	JSValueRef exception = nullptr;
	JSObjectRef global = JSContextGetGlobalObject(context_);
	glue_object_ = JSObjectMake(context_, nullptr, nullptr);
	if (glue_object_ == nullptr) return fail("cannot create the glue object");
	if (!InstallGlue(context_, glue_object_, &glue_function_count_, &exception)) {
		return fail("cannot install the glue: " + ExceptionText(context_, exception));
	}
	if (!SetJsProperty(context_, global, "glue", glue_object_, &exception)) {
		return fail("cannot bind the glue object: " + ExceptionText(context_, exception));
	}

	JSObjectRef memory_object = JSObjectMake(context_, nullptr, nullptr);
	if (memory_object == nullptr) return fail("cannot create the memory object");
	memory_object_ = memory_object;
	memory_ = std::make_unique<MemoryBridge>(context_, memory_object);
	exception = nullptr;
	if (!memory_->Refresh(&exception)) {
		return fail("cannot wrap the core memory: " + ExceptionText(context_, exception));
	}
	if (!SetJsProperty(context_, global, "memory", memory_object, &exception)) {
		return fail("cannot bind the memory object: " + ExceptionText(context_, exception));
	}
	exception = nullptr;
	if (!InstallHostControls(context_, global, &exception)) {
		return fail("cannot bind the native host controls: " + ExceptionText(context_, exception));
	}
	return true;
}

bool Host::RunScript(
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
	struct CurrentGuard {
		Host* previous;
		explicit CurrentGuard(Host* host) : previous(tls_host) { tls_host = host; }
		~CurrentGuard() { tls_host = previous; }
	} guard(this);
	JSValueRef exception = nullptr;
	JSValueRef result =
		JSEvaluateScript(context_, script, JSContextGetGlobalObject(context_), url, 1, &exception);
	JSStringRelease(url);
	JSStringRelease(script);
	(void)result;
	if (exception != nullptr) {
		if (error != nullptr) {
			*error = filename + ": " + ExceptionText(context_, exception);
		}
		return false;
	}
	return true;
}

bool Host::CheckMemoryBridge(std::string* error) {
	if (memory_ == nullptr) {
		if (error != nullptr) *error = "the memory bridge is not installed";
		return false;
	}
	return memory_->Verify(error);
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
	if (chosen != nullptr) *chosen = selection.configuration;
	return true;
}

void Host::Pause() {
	platform_.Pause();
}

void Host::Resume() {
	platform_.Resume();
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
					constexpr char message[] = "null3D host job worker call failed";
					Report(message, sizeof(message) - 1);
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
			job_worker_count_.load(std::memory_order_acquire) == 0 || !workers_.empty()) {
			return;
		}
		count = job_worker_count_.load(std::memory_order_acquire);
		try {
			workers_.reserve(count);
			for (uint32_t index = 0; index < count; ++index) {
				workers_.emplace_back([this, index] { WorkerLoop(index); });
				worker_threads_started_.fetch_add(1, std::memory_order_relaxed);
			}
		} catch (const std::system_error&) {
			failed.swap(workers_);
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
		constexpr char message[] = "null3D host could not start its job workers";
		Report(message, sizeof(message) - 1);
	}
}

void Host::StopJobWorkers() {
	std::vector<std::thread> joining;
	{
		std::lock_guard<std::mutex> lock(workers_mutex_);
		stopping_workers_ = true;
		joining.swap(workers_);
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
	return workers_.size();
}

} // namespace null3d::host
