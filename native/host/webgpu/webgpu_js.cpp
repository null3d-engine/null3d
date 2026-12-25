#include "webgpu_js.h"

#include "event_loop.h"
#include "js_util.h"
#include "text.h"
#include "replay_bridge.h"
#include "webgpu_bridge.h"

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

using namespace null3d::host::webgpu;

enum class HolderKind : uint8_t {
	Gpu,
	Adapter,
	Device,
	Buffer,
	Texture,
	TextureView,
	QuerySet,
	ShaderModule,
	RenderPipeline,
	Queue,
	CanvasContext,
	CanvasFactory,
	BindGroupLayout,
	PipelineLayout,
	Sampler,
	BindGroup,
	ComputePipeline,
	CommandEncoder,
	CommandBuffer,
	RenderPassEncoder,
	ComputePassEncoder,
	ReplaySession,
};

struct JsHolder {
	explicit JsHolder(HolderKind k) : kind(k) {}
	virtual ~JsHolder() = default;
	HolderKind kind;
};

template <typename T>
struct ObjectHolder final : JsHolder {
	ObjectHolder(HolderKind k, T item) : JsHolder(k), value(std::move(item)) {}
	T value;
};

struct LostPromise {
	EventLoop* loop = nullptr;
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	bool settled = false;
};

struct CanvasContextHolder;

struct GpuHolder {
	std::shared_ptr<Bridge> bridge;
	EventLoop* loop = nullptr;
};

struct AdapterHolder {
	std::shared_ptr<Adapter> adapter;
	EventLoop* loop = nullptr;
};

struct DeviceHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Device> device;
	std::shared_ptr<LostPromise> lost;
	JSObjectRef on_uncaptured_error = nullptr;
	~DeviceHolder();
};

struct PendingJsBufferMap;

struct BufferHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Buffer> buffer;
	std::vector<JSObjectRef> mapped_buffers;
	std::shared_ptr<PendingJsBufferMap> pending_map;
	~BufferHolder();
};

void DetachMappedRanges(BufferHolder& holder);

struct TextureHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Texture> texture;
};

struct TextureViewHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<TextureView> view;
};

struct QuerySetHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<QuerySet> query_set;
};

struct ShaderModuleHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<ShaderModule> module;
};

struct RenderPipelineHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<RenderPipeline> pipeline;
};

struct QueueHolder : public std::enable_shared_from_this<QueueHolder> {
	EventLoop* loop = nullptr;
	std::shared_ptr<Device> device;
	JSObjectRef work_done_callback = nullptr;

	~QueueHolder() {
		if (loop != nullptr && work_done_callback != nullptr) {
			loop->UnprotectTracked(work_done_callback);
		}
		work_done_callback = nullptr;
		if (device) device->SetWorkDoneHandler({});
	}

	/** Runs on the event loop thread. */
	void NotifyWorkDone() {
		if (loop != nullptr && work_done_callback != nullptr) {
			loop->InvokeCallback(work_done_callback, 0, nullptr, "queue completion");
		}
	}
};

struct CanvasContextHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<CanvasContext> context;
	JSObjectRef device_object = nullptr;
	JSObjectRef current_texture = nullptr;
	uint64_t current_texture_generation = 0;
	~CanvasContextHolder() {
		if (loop != nullptr) {
			if (device_object != nullptr) loop->UnprotectTracked(device_object);
			if (current_texture != nullptr) loop->UnprotectTracked(current_texture);
		}
	}
};

void ClearCanvasTextureCache(CanvasContextHolder& holder) {
	if (holder.current_texture != nullptr) {
		if (holder.loop != nullptr) holder.loop->UnprotectTracked(holder.current_texture);
		holder.current_texture = nullptr;
	}
	holder.current_texture_generation = 0;
}

struct ComputePipelineHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<ComputePipeline> pipeline;
};

struct CommandEncoderHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<CommandEncoder> encoder;
};

struct RenderPassEncoderHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<RenderPassEncoder> pass;
};

struct ComputePassEncoderHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<ComputePassEncoder> pass;
};

void DetachMappedRanges(BufferHolder& holder) {
	if (holder.loop != nullptr) {
		for (JSObjectRef object : holder.mapped_buffers) {
			JSValueRef argument = object;
			JSValueRef ignored = nullptr;
			holder.loop->CallHelper("detachArrayBuffer", 1, &argument, &ignored);
			holder.loop->UnprotectTracked(object);
		}
	}
	holder.mapped_buffers.clear();
}

BufferHolder::~BufferHolder() {
	DetachMappedRanges(*this);
}

struct PromiseRefs {
	EventLoop* loop = nullptr;
	JSObjectRef promise = nullptr;
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	bool settled = false;
};

struct PendingJsBufferMap {
	std::shared_ptr<PromiseRefs> promise;
	bool settled = false;
};

void FinalizeObject(JSObjectRef object) {
	void* data = JSObjectGetPrivate(object);
	if (data != nullptr) delete static_cast<JsHolder*>(data);
}

bool IsUndefinedOrNull(JSContextRef context, JSValueRef value) {
	return value == nullptr || JSValueIsUndefined(context, value) || JSValueIsNull(context, value);
}

JSValueRef Arg(JSContextRef context, size_t argc, const JSValueRef argv[], size_t index) {
	return index < argc ? argv[index] : JSValueMakeUndefined(context);
}

bool ReadString(JSContextRef context, JSValueRef value, std::string* out, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsString(context, value)) {
		ThrowTypeError(context, exception, "expected a string");
		return false;
	}
	return JsValueToUtf8(context, value, *out, exception);
}

bool ReadNumber(JSContextRef context, JSValueRef value, double* out, JSValueRef* exception) {
	JSValueRef failure = nullptr;
	const double number = JSValueToNumber(context, value, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	*out = number;
	return true;
}

bool ReadUnsigned(
	JSContextRef context, JSValueRef value, const char* label, uint64_t* out,
	JSValueRef* exception) {
	double number = 0;
	if (!ReadNumber(context, value, &number, exception)) return false;
	if (!std::isfinite(number) || number < 0 || number != std::floor(number) ||
		number > 9007199254740991.0) {
		ThrowTypeError(context, exception, std::string(label) + " must be a non-negative integer");
		return false;
	}
	*out = static_cast<uint64_t>(number);
	return true;
}

bool ReadUint32(
	JSContextRef context, JSValueRef value, const char* label, uint32_t* out,
	JSValueRef* exception) {
	uint64_t number = 0;
	if (!ReadUnsigned(context, value, label, &number, exception)) return false;
	if (number > 0xffffffffull) {
		ThrowTypeError(context, exception, std::string(label) + " is too large");
		return false;
	}
	*out = static_cast<uint32_t>(number);
	return true;
}

bool GetProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef* out,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make a property name");
		return false;
	}
	JSValueRef value = JSObjectGetProperty(context, object, key, exception);
	JSStringRelease(key);
	if (value == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	*out = value;
	return true;
}

bool ReadPropertyString(
	JSContextRef context, JSObjectRef object, const char* name, std::string* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (IsUndefinedOrNull(context, value)) {
		out->clear();
		return true;
	}
	return ReadString(context, value, out, exception);
}

bool ReadPropertyStringDefault(
	JSContextRef context, JSObjectRef object, const char* name, std::string* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (value == nullptr || JSValueIsUndefined(context, value)) return true;
	return ReadString(context, value, out, exception);
}

JSObjectRef ToObject(
	JSContextRef context, JSValueRef value, const char* what, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, std::string("expected a ") + what + " descriptor");
		return nullptr;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return nullptr;
	return object;
}

JSObjectRef MakeErrorObject(
	JSContextRef context, const std::string& message, const char* name, JSValueRef* exception) {
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSObjectRef error = JSObjectMakeError(context, 1, &argument, exception);
	if (error != nullptr && name != nullptr) {
		JSValueRef ignored = nullptr;
		SetJsProperty(
			context, error, "name", MakeJsStringValue(context, name, std::strlen(name)), &ignored);
	}
	return error;
}

JSObjectRef MakeTypeErrorObject(JSContextRef context, const std::string& message) {
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSObjectRef global = JSContextGetGlobalObject(context);
	JSValueRef failure = nullptr;
	JSObjectRef constructor = nullptr;
	JSStringRef key = JSStringCreateWithUTF8CString("TypeError");
	if (key != nullptr) {
		JSValueRef value = JSObjectGetProperty(context, global, key, &failure);
		JSStringRelease(key);
		if (value != nullptr && JSValueIsObject(context, value)) {
			constructor = JSValueToObject(context, value, &failure);
		}
	}
	if (constructor != nullptr && JSObjectIsConstructor(context, constructor)) {
		JSObjectRef error = JSObjectCallAsConstructor(
			context, constructor, 1, &argument, &failure);
		if (error != nullptr) return error;
	}
	JSObjectRef error = JSObjectMakeError(context, 1, &argument, &failure);
	if (error != nullptr) {
		JSValueRef ignored = nullptr;
		SetJsProperty(
			context, error, "name", MakeJsStringValue(context, "TypeError", 9), &ignored);
	}
	return error;
}

JSValueRef ErrorValue(JSContextRef context, const std::string& message) {
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSValueRef failure = nullptr;
	JSObjectRef error = JSObjectMakeError(context, 1, &argument, &failure);
	return error != nullptr ? error : MakeJsStringValue(context, message.data(), message.size());
}

JSObjectRef MakePipelineError(
	JSContextRef context, WGPUCreatePipelineAsyncStatus status, const std::string& message) {
	const char* reason =
		status == WGPUCreatePipelineAsyncStatus_InternalError ? "internal" : "validation";
	EventLoop* loop = EventLoop::Current();
	if (loop != nullptr) {
		JSValueRef args[2] = {
			MakeJsStringValue(context, message.data(), message.size()),
			MakeJsStringValue(context, reason, std::strlen(reason))};
		JSValueRef failure = nullptr;
		JSValueRef value = loop->CallHelper("makeGpuPipelineError", 2, args, &failure);
		if (value != nullptr && failure == nullptr && JSValueIsObject(context, value)) {
			return JSValueToObject(context, value, nullptr);
		}
	}
	JSValueRef failure = nullptr;
	JSObjectRef error = MakeErrorObject(context, message, "GPUPipelineError", &failure);
	if (error != nullptr) {
		JSValueRef ignored = nullptr;
		SetJsProperty(context, error, "reason", MakeJsStringValue(context, reason, std::strlen(reason)), &ignored);
	}
	return error;
}

void ThrowNamedError(
	JSContextRef context, JSValueRef* exception, const std::string& name,
	const std::string& message) {
	if (exception == nullptr || *exception != nullptr) return;
	JSValueRef failure = nullptr;
	JSObjectRef error = MakeErrorObject(context, message, name.c_str(), &failure);
	if (error != nullptr) *exception = error;
}

JSObjectRef MakeGpuError(JSContextRef context, WGPUErrorType type, const std::string& message) {
	const char* name = "GPUValidationError";
	switch (type) {
	case WGPUErrorType_OutOfMemory: name = "GPUOutOfMemoryError"; break;
	case WGPUErrorType_Internal: name = "GPUInternalError"; break;
	case WGPUErrorType_Validation: name = "GPUValidationError"; break;
	default: name = "GPUError"; break;
	}
	EventLoop* loop = EventLoop::Current();
	if (loop != nullptr && std::strcmp(name, "GPUError") != 0) {
		JSValueRef args[2] = {
			MakeJsStringValue(context, name, std::strlen(name)),
			MakeJsStringValue(context, message.data(), message.size())};
		JSValueRef failure = nullptr;
		JSValueRef value = loop->CallHelper("makeGpuNamedError", 2, args, &failure);
		if (value != nullptr && failure == nullptr && JSValueIsObject(context, value)) {
			return JSValueToObject(context, value, nullptr);
		}
	}
	JSValueRef failure = nullptr;
	JSObjectRef error = MakeErrorObject(context, message, name, &failure);
	return error;
}

std::shared_ptr<PromiseRefs> MakePromise(EventLoop& loop, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise =
		JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
	if (promise == nullptr || resolve == nullptr || reject == nullptr ||
		(exception != nullptr && *exception != nullptr)) {
		if (exception != nullptr && *exception == nullptr) {
			ThrowError(context, exception, "cannot create a WebGPU promise");
		}
		return nullptr;
	}
	auto refs = std::make_shared<PromiseRefs>();
	refs->loop = &loop;
	refs->promise = promise;
	refs->resolve = resolve;
	refs->reject = reject;
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	return refs;
}

void SettlePromise(
	EventLoop& loop, const std::shared_ptr<PromiseRefs>& refs, bool ok, JSValueRef value) {
	if (!refs || refs->settled) return;
	refs->settled = true;
	JSContextRef context = loop.context();
	JSValueRef exception = nullptr;
	JSObjectCallAsFunction(
		context, ok ? refs->resolve : refs->reject, nullptr, 1, &value, &exception);
	if (exception != nullptr) loop.ReportException(context, exception, "WebGPU promise");
	loop.UnprotectTracked(refs->resolve);
	loop.UnprotectTracked(refs->reject);
	refs->resolve = nullptr;
	refs->reject = nullptr;
}

void RejectPromise(
	EventLoop& loop, const std::shared_ptr<PromiseRefs>& refs, const std::string& message) {
	if (!refs || refs->settled) return;
	SettlePromise(loop, refs, false, ErrorValue(loop.context(), message));
}

void RejectPromiseType(
	EventLoop& loop, const std::shared_ptr<PromiseRefs>& refs, const std::string& message) {
	if (!refs || refs->settled) return;
	JSContextRef context = loop.context();
	JSObjectRef error = MakeTypeErrorObject(context, message);
	JSValueRef value = error != nullptr ? error : ErrorValue(context, message);
	SettlePromise(loop, refs, false, value);
}

void RejectPromiseNamed(
	EventLoop& loop, const std::shared_ptr<PromiseRefs>& refs, const std::string& message,
	const char* name) {
	if (!refs || refs->settled) return;
	JSContextRef context = loop.context();
	JSValueRef failure = nullptr;
	JSObjectRef error = MakeErrorObject(context, message, name, &failure);
	JSValueRef value = error != nullptr ? error : ErrorValue(context, message);
	SettlePromise(loop, refs, false, value);
}

bool SetStringProperty(
	JSContextRef context, JSObjectRef object, const char* name, const std::string& text,
	JSValueRef* exception) {
	return SetJsProperty(
		context, object, name, MakeJsStringValue(context, text.data(), text.size()), exception);
}

bool SetNumberProperty(
	JSContextRef context, JSObjectRef object, const char* name, double value,
	JSValueRef* exception) {
	return SetJsProperty(context, object, name, JSValueMakeNumber(context, value), exception);
}

JSObjectRef MakeStringSet(
	EventLoop& loop, const std::vector<std::string>& values, JSValueRef* exception) {
	JSContextRef context = loop.context();
	std::vector<JSValueRef> items;
	items.reserve(values.size());
	for (const std::string& value : values) {
		items.push_back(MakeJsStringValue(context, value.data(), value.size()));
	}
	JSObjectRef array = JSObjectMakeArray(context, items.size(), items.empty() ? nullptr : items.data(), exception);
	if (array == nullptr || (exception != nullptr && *exception != nullptr)) return nullptr;
	JSValueRef argument = array;
	JSValueRef set = loop.CallHelper("newSetFromArray", 1, &argument, exception);
	if (set == nullptr || (exception != nullptr && *exception != nullptr)) return nullptr;
	if (!JSValueIsObject(context, set)) {
		ThrowError(context, exception, "the set helper returned no object");
		return nullptr;
	}
	return JSValueToObject(context, set, exception);
}

struct LimitField {
	const char* name;
	size_t offset;
	bool is_u64;
};

const std::vector<LimitField>& LimitFields() {
	static const std::vector<LimitField> fields = {
		{"maxTextureDimension1D", offsetof(WGPULimits, maxTextureDimension1D), false},
		{"maxTextureDimension2D", offsetof(WGPULimits, maxTextureDimension2D), false},
		{"maxTextureDimension3D", offsetof(WGPULimits, maxTextureDimension3D), false},
		{"maxTextureArrayLayers", offsetof(WGPULimits, maxTextureArrayLayers), false},
		{"maxBindGroups", offsetof(WGPULimits, maxBindGroups), false},
		{"maxBindGroupsPlusVertexBuffers", offsetof(WGPULimits, maxBindGroupsPlusVertexBuffers), false},
		{"maxBindingsPerBindGroup", offsetof(WGPULimits, maxBindingsPerBindGroup), false},
		{"maxDynamicUniformBuffersPerPipelineLayout",
		 offsetof(WGPULimits, maxDynamicUniformBuffersPerPipelineLayout), false},
		{"maxDynamicStorageBuffersPerPipelineLayout",
		 offsetof(WGPULimits, maxDynamicStorageBuffersPerPipelineLayout), false},
		{"maxSampledTexturesPerShaderStage",
		 offsetof(WGPULimits, maxSampledTexturesPerShaderStage), false},
		{"maxSamplersPerShaderStage", offsetof(WGPULimits, maxSamplersPerShaderStage), false},
		{"maxStorageBuffersPerShaderStage", offsetof(WGPULimits, maxStorageBuffersPerShaderStage), false},
		{"maxStorageTexturesPerShaderStage", offsetof(WGPULimits, maxStorageTexturesPerShaderStage), false},
		{"maxUniformBuffersPerShaderStage", offsetof(WGPULimits, maxUniformBuffersPerShaderStage), false},
		{"maxUniformBufferBindingSize", offsetof(WGPULimits, maxUniformBufferBindingSize), true},
		{"maxStorageBufferBindingSize", offsetof(WGPULimits, maxStorageBufferBindingSize), true},
		{"minUniformBufferOffsetAlignment", offsetof(WGPULimits, minUniformBufferOffsetAlignment), false},
		{"minStorageBufferOffsetAlignment", offsetof(WGPULimits, minStorageBufferOffsetAlignment), false},
		{"maxVertexBuffers", offsetof(WGPULimits, maxVertexBuffers), false},
		{"maxBufferSize", offsetof(WGPULimits, maxBufferSize), true},
		{"maxVertexAttributes", offsetof(WGPULimits, maxVertexAttributes), false},
		{"maxVertexBufferArrayStride", offsetof(WGPULimits, maxVertexBufferArrayStride), false},
		{"maxInterStageShaderVariables", offsetof(WGPULimits, maxInterStageShaderVariables), false},
		{"maxColorAttachments", offsetof(WGPULimits, maxColorAttachments), false},
		{"maxColorAttachmentBytesPerSample", offsetof(WGPULimits, maxColorAttachmentBytesPerSample), false},
		{"maxComputeWorkgroupStorageSize", offsetof(WGPULimits, maxComputeWorkgroupStorageSize), false},
		{"maxComputeInvocationsPerWorkgroup", offsetof(WGPULimits, maxComputeInvocationsPerWorkgroup), false},
		{"maxComputeWorkgroupSizeX", offsetof(WGPULimits, maxComputeWorkgroupSizeX), false},
		{"maxComputeWorkgroupSizeY", offsetof(WGPULimits, maxComputeWorkgroupSizeY), false},
		{"maxComputeWorkgroupSizeZ", offsetof(WGPULimits, maxComputeWorkgroupSizeZ), false},
		{"maxComputeWorkgroupsPerDimension", offsetof(WGPULimits, maxComputeWorkgroupsPerDimension), false},
		{"maxImmediateSize", offsetof(WGPULimits, maxImmediateSize), false},
	};
	return fields;
}

const std::vector<LimitField>& CompatibilityLimitFields() {
	static const std::vector<LimitField> fields = {
		{"maxStorageBuffersInVertexStage",
		 offsetof(CompatibilityLimits, max_storage_buffers_in_vertex_stage), false},
		{"maxStorageTexturesInVertexStage",
		 offsetof(CompatibilityLimits, max_storage_textures_in_vertex_stage), false},
		{"maxStorageBuffersInFragmentStage",
		 offsetof(CompatibilityLimits, max_storage_buffers_in_fragment_stage), false},
		{"maxStorageTexturesInFragmentStage",
		 offsetof(CompatibilityLimits, max_storage_textures_in_fragment_stage), false},
	};
	return fields;
}

JSObjectRef MakeLimitsObject(
	JSContextRef context, const WGPULimits& limits,
	const CompatibilityLimits& compatibility_limits, JSValueRef* exception) {
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create a limits object");
		return nullptr;
	}
	const auto* base = reinterpret_cast<const uint8_t*>(&limits);
	for (const LimitField& field : LimitFields()) {
		if (field.is_u64) {
			uint64_t value = 0;
			std::memcpy(&value, base + field.offset, sizeof(value));
			if (value == WGPU_LIMIT_U64_UNDEFINED) continue;
			if (!SetNumberProperty(context, object, field.name, static_cast<double>(value), exception)) {
				return nullptr;
			}
		} else {
			uint32_t value = 0;
			std::memcpy(&value, base + field.offset, sizeof(value));
			if (value == WGPU_LIMIT_U32_UNDEFINED) continue;
			if (!SetNumberProperty(context, object, field.name, static_cast<double>(value), exception)) {
				return nullptr;
			}
		}
	}
	const auto* compat_base = reinterpret_cast<const uint8_t*>(&compatibility_limits);
	for (const LimitField& field : CompatibilityLimitFields()) {
		uint32_t value = 0;
		std::memcpy(&value, compat_base + field.offset, sizeof(value));
		if (value == WGPU_LIMIT_U32_UNDEFINED) continue;
		if (!SetNumberProperty(context, object, field.name, static_cast<double>(value), exception)) {
			return nullptr;
		}
	}
	return object;
}

bool ParseRequiredLimits(
	JSContextRef context, JSObjectRef object, WGPULimits* limits,
	CompatibilityLimits* compatibility_limits, JSValueRef* exception) {
	*limits = WGPU_LIMITS_INIT;
	*compatibility_limits = CompatibilityLimits{};
	for (const LimitField& field : LimitFields()) {
		JSValueRef value = nullptr;
		if (!GetProperty(context, object, field.name, &value, exception)) return false;
		if (IsUndefinedOrNull(context, value)) continue;
		uint64_t number = 0;
		if (!ReadUnsigned(context, value, field.name, &number, exception)) return false;
		uint8_t* base = reinterpret_cast<uint8_t*>(limits);
		if (field.is_u64) {
			std::memcpy(base + field.offset, &number, sizeof(number));
		} else {
			if (number > 0xffffffffull) {
				ThrowTypeError(context, exception, std::string(field.name) + " is too large");
				return false;
			}
			const uint32_t narrow = static_cast<uint32_t>(number);
			std::memcpy(base + field.offset, &narrow, sizeof(narrow));
		}
	}
	uint8_t* compat_base = reinterpret_cast<uint8_t*>(compatibility_limits);
	for (const LimitField& field : CompatibilityLimitFields()) {
		JSValueRef value = nullptr;
		if (!GetProperty(context, object, field.name, &value, exception)) return false;
		if (IsUndefinedOrNull(context, value)) continue;
		uint64_t number = 0;
		if (!ReadUnsigned(context, value, field.name, &number, exception)) return false;
		if (number > 0xffffffffull) {
			ThrowTypeError(context, exception, std::string(field.name) + " is too large");
			return false;
		}
		const uint32_t narrow = static_cast<uint32_t>(number);
		std::memcpy(compat_base + field.offset, &narrow, sizeof(narrow));
	}
	return true;
}

std::vector<std::string> FeatureStrings(const std::vector<WGPUFeatureName>& features) {
	std::vector<std::string> names;
	names.reserve(features.size());
	for (WGPUFeatureName feature : features) {
		if (const char* name = FeatureNameString(feature)) names.emplace_back(name);
	}
	return names;
}

JSObjectRef MakeObject(JSContextRef context, JSClassRef cls, JsHolder* holder) {
	JSObjectRef object = JSObjectMake(context, cls, holder);
	if (object == nullptr) delete holder;
	return object;
}

template <typename T>
bool GetHolder(
	JSContextRef context, JSObjectRef object, HolderKind kind,
	std::shared_ptr<T>* out, JSValueRef* exception) {
	out->reset();
	if (EventLoop::ScriptMustEnd()) {
		ThrowError(context, exception, "the null3D host is not active");
		return false;
	}
	if (object == nullptr) {
		ThrowTypeError(context, exception, "the method requires a WebGPU object");
		return false;
	}
	void* data = JSObjectGetPrivate(object);
	if (data == nullptr) {
		ThrowTypeError(context, exception, "the receiver is not a WebGPU object");
		return false;
	}
	JsHolder* base = static_cast<JsHolder*>(data);
	if (base->kind != kind) {
		ThrowTypeError(context, exception, "the receiver is the wrong kind of WebGPU object");
		return false;
	}
	auto* holder = static_cast<ObjectHolder<std::shared_ptr<T>>*>(base);
	*out = holder->value;
	return true;
}

// Class callbacks are declared before their tables.
JSValueRef GpuRequestAdapter(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuGetPreferredCanvasFormat(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuPresentStats(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuBuildStats(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuSetPresentAfterWork(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuSetReplayProfile(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GpuReplayProfile(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef AdapterRequestDevice(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GetDeviceOnUncapturedError(
	JSContextRef, JSObjectRef, JSStringRef, JSValueRef*);
bool SetDeviceOnUncapturedError(
	JSContextRef, JSObjectRef, JSStringRef, JSValueRef, JSValueRef*);
JSValueRef DeviceCreateBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateShaderModule(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateRenderPipeline(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateRenderPipelineAsync(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceDestroy(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef BufferMapAsync(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef BufferGetMappedRange(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef BufferUnmap(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef BufferDestroy(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef TextureCreateView(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef TextureDestroy(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef QueueWriteBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueWriteTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueSubmit(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef DeviceCreateBindGroupLayout(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreatePipelineLayout(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateSampler(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateBindGroup(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateComputePipeline(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DeviceCreateComputePipelineAsync(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);


JSValueRef DeviceCreateCommandEncoder(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DevicePushErrorScope(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef DevicePopErrorScope(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef GetRenderPipelineBindGroupLayout(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef GetComputePipelineBindGroupLayout(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);



JSValueRef EncoderBeginRenderPass(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderBeginComputePass(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderCopyBufferToBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderCopyBufferToTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderCopyTextureToBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderCopyTextureToTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderClearBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef EncoderFinish(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef RenderPassSetPipeline(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetBindGroup(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetVertexBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetIndexBuffer(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassDraw(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassDrawIndexed(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassDrawIndirect(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassDrawIndexedIndirect(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetViewport(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetScissorRect(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetBlendConstant(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassSetStencilReference(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef RenderPassEnd(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef ComputePassSetPipeline(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef ComputePassSetBindGroup(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef ComputePassDispatchWorkgroups(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef ComputePassDispatchWorkgroupsIndirect(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef ComputePassEnd(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef CanvasFactoryCall(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasConfigure(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasUnconfigure(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasGetCurrentTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasResize(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasSize(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef CanvasGetConfiguration(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSValueRef DeviceCreateQuerySet(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QuerySetDestroy(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueOnSubmittedWorkDone(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueObserveWorkDone(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueRequestWorkDone(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef QueueObserveWorkDone(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef callback =
		ToCallable(context, Arg(context, argc, argv, 0), exception);
	if (callback == nullptr) return JSValueMakeUndefined(context);
	EventLoop& loop = *holder->loop;
	if (holder->work_done_callback != nullptr) loop.UnprotectTracked(holder->work_done_callback);
	holder->work_done_callback = callback;
	loop.ProtectTracked(callback);
	std::weak_ptr<QueueHolder> weak = holder;
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	holder->device->SetWorkDoneHandler([weak, weak_loop]() {
		std::shared_ptr<EventLoop> target_loop = weak_loop.lock();
		if (!target_loop) return;
		if (target_loop->OnThread()) {
			if (std::shared_ptr<QueueHolder> target = weak.lock()) target->NotifyWorkDone();
			return;
		}
		target_loop->Post([weak]() {
			if (std::shared_ptr<QueueHolder> target = weak.lock()) target->NotifyWorkDone();
		});
	});
	return JSValueMakeUndefined(context);
}

JSValueRef QueueRequestWorkDone(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	std::string error;
	holder->device->RequestWorkDoneNotification(&error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef QueueCopyExternalImageToTexture(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);
JSValueRef EncoderResolveQuerySet(
	JSContextRef, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*);

JSClassRef GpuClass() {
	static const JSStaticFunction functions[] = {
		{"requestAdapter", &GpuRequestAdapter, kJSPropertyAttributeNone},
		{"getPreferredCanvasFormat", &GpuGetPreferredCanvasFormat, kJSPropertyAttributeNone},
		{"presentStats", &GpuPresentStats, kJSPropertyAttributeNone},
		{"buildStats", &GpuBuildStats, kJSPropertyAttributeNone},
		{"setPresentAfterWork", &GpuSetPresentAfterWork, kJSPropertyAttributeNone},
		{"setReplayProfile", &GpuSetReplayProfile, kJSPropertyAttributeNone},
		{"replayProfile", &GpuReplayProfile, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPU";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef AdapterClass() {
	static const JSStaticFunction functions[] = {
		{"requestDevice", &AdapterRequestDevice, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUAdapter";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef DeviceClass() {
	static const JSStaticFunction functions[] = {
		{"createBuffer", &DeviceCreateBuffer, kJSPropertyAttributeNone},
		{"createTexture", &DeviceCreateTexture, kJSPropertyAttributeNone},
		{"createShaderModule", &DeviceCreateShaderModule, kJSPropertyAttributeNone},
		{"createBindGroupLayout", &DeviceCreateBindGroupLayout, kJSPropertyAttributeNone},
		{"createPipelineLayout", &DeviceCreatePipelineLayout, kJSPropertyAttributeNone},
		{"createSampler", &DeviceCreateSampler, kJSPropertyAttributeNone},
		{"createBindGroup", &DeviceCreateBindGroup, kJSPropertyAttributeNone},
		{"createRenderPipeline", &DeviceCreateRenderPipeline, kJSPropertyAttributeNone},
		{"createRenderPipelineAsync", &DeviceCreateRenderPipelineAsync, kJSPropertyAttributeNone},
		{"createComputePipeline", &DeviceCreateComputePipeline, kJSPropertyAttributeNone},
		{"createComputePipelineAsync", &DeviceCreateComputePipelineAsync, kJSPropertyAttributeNone},
		{"createQuerySet", &DeviceCreateQuerySet, kJSPropertyAttributeNone},
		{"createCommandEncoder", &DeviceCreateCommandEncoder, kJSPropertyAttributeNone},
		{"pushErrorScope", &DevicePushErrorScope, kJSPropertyAttributeNone},
		{"popErrorScope", &DevicePopErrorScope, kJSPropertyAttributeNone},
		{"destroy", &DeviceDestroy, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static const JSStaticValue values[] = {
		{"onuncapturederror", &GetDeviceOnUncapturedError, &SetDeviceOnUncapturedError,
		 kJSPropertyAttributeNone},
		{nullptr, nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUDevice";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		definition.staticValues = values;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef BufferClass() {
	static const JSStaticFunction functions[] = {
		{"mapAsync", &BufferMapAsync, kJSPropertyAttributeNone},
		{"getMappedRange", &BufferGetMappedRange, kJSPropertyAttributeNone},
		{"unmap", &BufferUnmap, kJSPropertyAttributeNone},
		{"destroy", &BufferDestroy, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUBuffer";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef TextureClass() {
	static const JSStaticFunction functions[] = {
		{"createView", &TextureCreateView, kJSPropertyAttributeNone},
		{"destroy", &TextureDestroy, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUTexture";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef TextureViewClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUTextureView";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef QuerySetClass() {
	static const JSStaticFunction functions[] = {
		{"destroy", &QuerySetDestroy, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUQuerySet";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef ShaderModuleClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUShaderModule";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef RenderPipelineClass() {
	static const JSStaticFunction functions[] = {
		{"getBindGroupLayout", &GetRenderPipelineBindGroupLayout, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPURenderPipeline";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef QueueClass() {
	static const JSStaticFunction functions[] = {
		{"writeBuffer", &QueueWriteBuffer, kJSPropertyAttributeNone},
		{"writeTexture", &QueueWriteTexture, kJSPropertyAttributeNone},
		{"copyExternalImageToTexture", &QueueCopyExternalImageToTexture, kJSPropertyAttributeNone},
		{"onSubmittedWorkDone", &QueueOnSubmittedWorkDone, kJSPropertyAttributeNone},
		{"observeWorkDone", &QueueObserveWorkDone, kJSPropertyAttributeNone},
		{"requestWorkDone", &QueueRequestWorkDone, kJSPropertyAttributeNone},
		{"submit", &QueueSubmit, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUQueue";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef CanvasContextClass() {
	static const JSStaticFunction functions[] = {
		{"configure", &CanvasConfigure, kJSPropertyAttributeNone},
		{"unconfigure", &CanvasUnconfigure, kJSPropertyAttributeNone},
		{"getCurrentTexture", &CanvasGetCurrentTexture, kJSPropertyAttributeNone},
		{"resize", &CanvasResize, kJSPropertyAttributeNone},
		{"size", &CanvasSize, kJSPropertyAttributeNone},
		{"getConfiguration", &CanvasGetConfiguration, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUCanvasContext";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef CanvasFactoryClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "CanvasContextFactory";
		definition.finalize = &FinalizeObject;
		definition.callAsFunction = &CanvasFactoryCall;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef BindGroupLayoutClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUBindGroupLayout";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef PipelineLayoutClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUPipelineLayout";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef SamplerClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUSampler";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef BindGroupClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUBindGroup";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef ComputePipelineClass() {
	static const JSStaticFunction functions[] = {
		{"getBindGroupLayout", &GetComputePipelineBindGroupLayout, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUComputePipeline";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef CommandEncoderClass() {
	static const JSStaticFunction functions[] = {
		{"beginRenderPass", &EncoderBeginRenderPass, kJSPropertyAttributeNone},
		{"beginComputePass", &EncoderBeginComputePass, kJSPropertyAttributeNone},
		{"copyBufferToBuffer", &EncoderCopyBufferToBuffer, kJSPropertyAttributeNone},
		{"copyBufferToTexture", &EncoderCopyBufferToTexture, kJSPropertyAttributeNone},
		{"copyTextureToBuffer", &EncoderCopyTextureToBuffer, kJSPropertyAttributeNone},
		{"copyTextureToTexture", &EncoderCopyTextureToTexture, kJSPropertyAttributeNone},
		{"clearBuffer", &EncoderClearBuffer, kJSPropertyAttributeNone},
		{"resolveQuerySet", &EncoderResolveQuerySet, kJSPropertyAttributeNone},
		{"finish", &EncoderFinish, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUCommandEncoder";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef CommandBufferClass() {
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUCommandBuffer";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef RenderPassEncoderClass() {
	static const JSStaticFunction functions[] = {
		{"setPipeline", &RenderPassSetPipeline, kJSPropertyAttributeNone},
		{"setBindGroup", &RenderPassSetBindGroup, kJSPropertyAttributeNone},
		{"setVertexBuffer", &RenderPassSetVertexBuffer, kJSPropertyAttributeNone},
		{"setIndexBuffer", &RenderPassSetIndexBuffer, kJSPropertyAttributeNone},
		{"draw", &RenderPassDraw, kJSPropertyAttributeNone},
		{"drawIndexed", &RenderPassDrawIndexed, kJSPropertyAttributeNone},
		{"drawIndirect", &RenderPassDrawIndirect, kJSPropertyAttributeNone},
		{"drawIndexedIndirect", &RenderPassDrawIndexedIndirect, kJSPropertyAttributeNone},
		{"setViewport", &RenderPassSetViewport, kJSPropertyAttributeNone},
		{"setScissorRect", &RenderPassSetScissorRect, kJSPropertyAttributeNone},
		{"setBlendConstant", &RenderPassSetBlendConstant, kJSPropertyAttributeNone},
		{"setStencilReference", &RenderPassSetStencilReference, kJSPropertyAttributeNone},
		{"end", &RenderPassEnd, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPURenderPassEncoder";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef ComputePassEncoderClass() {
	static const JSStaticFunction functions[] = {
		{"setPipeline", &ComputePassSetPipeline, kJSPropertyAttributeNone},
		{"setBindGroup", &ComputePassSetBindGroup, kJSPropertyAttributeNone},
		{"dispatchWorkgroups", &ComputePassDispatchWorkgroups, kJSPropertyAttributeNone},
		{"dispatchWorkgroupsIndirect", &ComputePassDispatchWorkgroupsIndirect,
		 kJSPropertyAttributeNone},
		{"end", &ComputePassEnd, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPUComputePassEncoder";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

bool ReadByteData(
	EventLoop& loop, JSValueRef value, std::vector<uint8_t>* out, JSValueRef* exception) {
	JSContextRef context = loop.context();
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer or a view");
		return false;
	}
	JSValueRef copied = loop.CallHelper("copyBytes", 1, &value, exception);
	if (copied == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	if (IsUndefinedOrNull(context, copied)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer or a view");
		return false;
	}
	const uint8_t* bytes = nullptr;
	size_t length = 0;
	if (!ReadArrayBufferBytes(context, copied, &bytes, &length, exception)) return false;
	out->assign(bytes, bytes + length);
	return true;
}

// Reads an ArrayBuffer or typed-array view without copying it. Values that are not a typed array
// or ArrayBuffer fall back to a copy in fallback so the caller still sees contiguous bytes.
size_t TypedArrayElementSize(JSTypedArrayType type) {
	switch (type) {
	case kJSTypedArrayTypeInt16Array:
	case kJSTypedArrayTypeUint16Array:
		return 2;
	case kJSTypedArrayTypeInt32Array:
	case kJSTypedArrayTypeUint32Array:
	case kJSTypedArrayTypeFloat32Array:
		return 4;
	case kJSTypedArrayTypeFloat64Array:
	case kJSTypedArrayTypeBigInt64Array:
	case kJSTypedArrayTypeBigUint64Array:
		return 8;
	default:
		return 1;
	}
}

bool ReadByteView(
	EventLoop& loop, JSValueRef value, const uint8_t** data, size_t* length,
	std::vector<uint8_t>* fallback, JSValueRef* exception) {
	JSContextRef context = loop.context();
	*data = nullptr;
	*length = 0;
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer or a view");
		return false;
	}
	JSValueRef type_exception = nullptr;
	const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, &type_exception);
	if (type_exception != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = type_exception;
		return false;
	}
	if (type == kJSTypedArrayTypeNone) {
		if (!ReadByteData(loop, value, fallback, exception)) return false;
		*data = fallback->empty() ? nullptr : fallback->data();
		*length = fallback->size();
		return true;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	JSValueRef failure = nullptr;
	if (type == kJSTypedArrayTypeArrayBuffer) {
		const size_t bytes = JSObjectGetArrayBufferByteLength(context, object, &failure);
		if (failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = failure;
			return false;
		}
		if (bytes > 0) {
			void* pointer = JSObjectGetArrayBufferBytesPtr(context, object, &failure);
			if (failure != nullptr) {
				if (exception != nullptr && *exception == nullptr) *exception = failure;
				return false;
			}
			if (pointer == nullptr) {
				ThrowError(context, exception, "cannot read the ArrayBuffer bytes");
				return false;
			}
			*data = static_cast<const uint8_t*>(pointer);
		}
		*length = bytes;
		return true;
	}
	const size_t element_size = TypedArrayElementSize(type);
	void* pointer = JSObjectGetTypedArrayBytesPtr(context, object, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	const size_t byte_offset = JSObjectGetTypedArrayByteOffset(context, object, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	const size_t elements = JSObjectGetTypedArrayLength(context, object, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	if (elements > std::numeric_limits<size_t>::max() / element_size) {
		ThrowError(context, exception, "the view is too large");
		return false;
	}
	const size_t bytes = elements * static_cast<size_t>(element_size);
	if (bytes > 0 && pointer == nullptr) {
		ThrowError(context, exception, "cannot read the view bytes");
		return false;
	}
	*data = bytes > 0 ? static_cast<const uint8_t*>(pointer) + byte_offset : nullptr;
	*length = bytes;
	return true;
}


bool ReadBoolProperty(
	JSContextRef context, JSObjectRef object, const char* name, bool fallback, bool* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	*out = IsUndefinedOrNull(context, value) ? fallback : JSValueToBoolean(context, value);
	return true;
}

bool ReadOptionalUint32Property(
	JSContextRef context, JSObjectRef object, const char* name, uint32_t* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (IsUndefinedOrNull(context, value)) return true;
	return ReadUint32(context, value, name, out, exception);
}

bool ReadOptionalUint64Property(
	JSContextRef context, JSObjectRef object, const char* name, uint64_t* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (IsUndefinedOrNull(context, value)) return true;
	return ReadUnsigned(context, value, name, out, exception);
}

bool ReadArrayItems(
	JSContextRef context, JSValueRef value, const char* label, std::vector<JSValueRef>* out,
	JSValueRef* exception) {
	out->clear();
	if (value == nullptr || !JSValueIsArray(context, value)) {
		ThrowTypeError(context, exception, std::string(label) + " must be an array");
		return false;
	}
	JSObjectRef array = JSValueToObject(context, value, exception);
	if (array == nullptr) return false;
	JSValueRef length_value = nullptr;
	if (!GetProperty(context, array, "length", &length_value, exception)) return false;
	uint32_t length = 0;
	if (!ReadUint32(context, length_value, label, &length, exception)) return false;
	out->reserve(length);
	for (uint32_t i = 0; i < length; ++i) {
		JSValueRef item = JSObjectGetPropertyAtIndex(context, array, i, exception);
		if (item == nullptr || (exception != nullptr && *exception != nullptr)) return false;
		out->push_back(item);
	}
	return true;
}

bool ReadColor(
	JSContextRef context, JSValueRef value, double* r, double* g, double* b, double* a,
	JSValueRef* exception) {
	*r = *g = *b = 0;
	*a = 1;
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a color object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (JSValueIsArray(context, value)) {
		std::vector<JSValueRef> items;
		if (!ReadArrayItems(context, value, "color", &items, exception)) return false;
		if (items.size() < 3) {
			ThrowTypeError(context, exception, "a color array needs at least three values");
			return false;
		}
		if (!ReadNumber(context, items[0], r, exception) ||
			!ReadNumber(context, items[1], g, exception) ||
			!ReadNumber(context, items[2], b, exception)) {
			return false;
		}
		if (items.size() > 3 && !ReadNumber(context, items[3], a, exception)) return false;
		return true;
	}
	JSValueRef component = nullptr;
	if (!GetProperty(context, object, "r", &component, exception)) return false;
	if (!IsUndefinedOrNull(context, component) && !ReadNumber(context, component, r, exception)) {
		return false;
	}
	if (!GetProperty(context, object, "g", &component, exception)) return false;
	if (!IsUndefinedOrNull(context, component) && !ReadNumber(context, component, g, exception)) {
		return false;
	}
	if (!GetProperty(context, object, "b", &component, exception)) return false;
	if (!IsUndefinedOrNull(context, component) && !ReadNumber(context, component, b, exception)) {
		return false;
	}
	if (!GetProperty(context, object, "a", &component, exception)) return false;
	if (!IsUndefinedOrNull(context, component) && !ReadNumber(context, component, a, exception)) {
		return false;
	}
	return true;
}

bool ReadOrigin3D(
	JSContextRef context, JSValueRef value, uint32_t* x, uint32_t* y, uint32_t* z,
	JSValueRef* exception) {
	*x = *y = *z = 0;
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a copy origin");
		return false;
	}
	if (JSValueIsArray(context, value)) {
		std::vector<JSValueRef> items;
		if (!ReadArrayItems(context, value, "copy origin", &items, exception)) return false;
		if (items.size() > 0 && !ReadUint32(context, items[0], "origin x", x, exception)) return false;
		if (items.size() > 1 && !ReadUint32(context, items[1], "origin y", y, exception)) return false;
		if (items.size() > 2 && !ReadUint32(context, items[2], "origin z", z, exception)) return false;
		return true;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	return ReadOptionalUint32Property(context, object, "x", x, exception) &&
		ReadOptionalUint32Property(context, object, "y", y, exception) &&
		ReadOptionalUint32Property(context, object, "z", z, exception);
}

bool ReadExtent3D(
	JSContextRef context, JSValueRef value, Extent3DDesc* out, JSValueRef* exception) {
	*out = Extent3DDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a copy size");
		return false;
	}
	if (JSValueIsArray(context, value)) {
		std::vector<JSValueRef> items;
		if (!ReadArrayItems(context, value, "copy size", &items, exception)) return false;
		if (items.empty() || items.size() > 3) {
			ThrowTypeError(context, exception, "a copy size holds one to three numbers");
			return false;
		}
		if (!ReadUint32(context, items[0], "copy width", &out->width, exception)) return false;
		out->height = 1;
		out->depth_or_array_layers = 1;
		if (items.size() > 1 && !ReadUint32(context, items[1], "copy height", &out->height, exception)) {
			return false;
		}
		if (items.size() > 2 &&
			!ReadUint32(
				context, items[2], "copy depthOrArrayLayers", &out->depth_or_array_layers,
				exception)) {
			return false;
		}
		return true;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef width = nullptr;
	if (!GetProperty(context, object, "width", &width, exception)) return false;
	if (IsUndefinedOrNull(context, width) ||
		!ReadUint32(context, width, "copy width", &out->width, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "copy size needs a width");
		}
		return false;
	}
	out->height = 1;
	out->depth_or_array_layers = 1;
	if (!ReadOptionalUint32Property(context, object, "height", &out->height, exception) ||
		!ReadOptionalUint32Property(
			context, object, "depthOrArrayLayers", &out->depth_or_array_layers, exception)) {
		return false;
	}
	return true;
}

bool ReadBufferObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<Buffer>* out, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUBuffer");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<BufferHolder> holder;
	if (!GetHolder(context, object, HolderKind::Buffer, &holder, exception)) return false;
	if (!holder->buffer) {
		ThrowError(context, exception, "the buffer is not active");
		return false;
	}
	*out = holder->buffer;
	return true;
}

bool ReadTextureObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<Texture>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUTexture");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<TextureHolder> holder;
	if (!GetHolder(context, object, HolderKind::Texture, &holder, exception)) return false;
	if (!holder->texture) {
		ThrowError(context, exception, "the texture is not active");
		return false;
	}
	*out = holder->texture;
	return true;
}

bool ReadTextureViewObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<TextureView>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUTextureView");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<TextureViewHolder> holder;
	if (!GetHolder(context, object, HolderKind::TextureView, &holder, exception)) return false;
	*out = holder->view;
	return true;
}

bool ReadQuerySetObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<QuerySet>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUQuerySet");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<QuerySetHolder> holder;
	if (!GetHolder(context, object, HolderKind::QuerySet, &holder, exception)) return false;
	if (!holder->query_set) {
		ThrowError(context, exception, "the query set is not active");
		return false;
	}
	*out = holder->query_set;
	return true;
}

bool ParseTimestampWrites(
	JSContextRef context, JSValueRef value,
	std::optional<PassTimestampWritesDesc>* out, JSValueRef* exception) {
	out->reset();
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "timestampWrites must be an object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	PassTimestampWritesDesc descriptor;
	JSValueRef query_set = nullptr;
	if (!GetProperty(context, object, "querySet", &query_set, exception)) return false;
	if (IsUndefinedOrNull(context, query_set)) {
		ThrowTypeError(context, exception, "timestampWrites needs a querySet");
		return false;
	}
	if (!ReadQuerySetObject(context, query_set, &descriptor.query_set, exception)) return false;
	for (const auto& field : {
			 std::pair<const char*, std::optional<uint32_t>*>{
				 "beginningOfPassWriteIndex", &descriptor.beginning_index},
			 std::pair<const char*, std::optional<uint32_t>*>{
				 "endOfPassWriteIndex", &descriptor.ending_index},
		 }) {
		JSValueRef index_value = nullptr;
		if (!GetProperty(context, object, field.first, &index_value, exception)) return false;
		if (IsUndefinedOrNull(context, index_value)) continue;
		uint32_t index = 0;
		if (!ReadUint32(context, index_value, field.first, &index, exception)) return false;
		*field.second = index;
	}
	*out = std::move(descriptor);
	return true;
}

bool ParseTexelCopyTextureInfo(
	JSContextRef context, JSValueRef value, TexelCopyTextureInfoDesc* out,
	JSValueRef* exception) {
	*out = TexelCopyTextureInfoDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a texture copy info object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef texture = nullptr;
	if (!GetProperty(context, object, "texture", &texture, exception)) return false;
	if (!ReadTextureObject(context, texture, &out->texture, exception)) return false;
	if (!ReadOptionalUint32Property(context, object, "mipLevel", &out->mip_level, exception)) {
		return false;
	}
	JSValueRef origin = nullptr;
	if (!GetProperty(context, object, "origin", &origin, exception)) return false;
	if (!ReadOrigin3D(
			context, origin, &out->origin_x, &out->origin_y, &out->origin_z, exception)) {
		return false;
	}
	JSValueRef aspect = nullptr;
	if (!GetProperty(context, object, "aspect", &aspect, exception)) return false;
	if (!IsUndefinedOrNull(context, aspect)) {
		std::string name;
		if (!ReadString(context, aspect, &name, exception)) return false;
		if (!TextureAspectFromString(name, &out->aspect)) {
			ThrowTypeError(context, exception, "unknown texture aspect " + name);
			return false;
		}
	}
	return true;
}

bool ReadTexelCopyBufferLayout(
	JSContextRef context, JSObjectRef object, TexelCopyBufferLayoutDesc* out,
	JSValueRef* exception) {
	if (!ReadOptionalUint64Property(context, object, "offset", &out->offset, exception)) {
		return false;
	}
	if (!ReadOptionalUint32Property(
			context, object, "bytesPerRow", &out->bytes_per_row, exception)) {
		return false;
	}
	if (!ReadOptionalUint32Property(
			context, object, "rowsPerImage", &out->rows_per_image, exception)) {
		return false;
	}
	return true;
}

bool ParseTexelCopyBufferInfo(
	JSContextRef context, JSValueRef value, TexelCopyBufferInfoDesc* out,
	JSValueRef* exception) {
	*out = TexelCopyBufferInfoDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a buffer copy info object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef buffer = nullptr;
	if (!GetProperty(context, object, "buffer", &buffer, exception)) return false;
	if (!ReadBufferObject(context, buffer, &out->buffer, exception)) return false;
	return ReadTexelCopyBufferLayout(context, object, &out->layout, exception);
}

std::string ReasonName(WGPUDeviceLostReason reason) {
	return reason == WGPUDeviceLostReason_Destroyed ? "destroyed" : "unknown";
}

bool ParseMapMode(
	JSContextRef context, JSValueRef value, WGPUMapMode* mode, JSValueRef* exception) {
	uint32_t raw = 0;
	if (!ReadUint32(context, value, "map mode", &raw, exception)) return false;
	if (raw == static_cast<uint32_t>(WGPUMapMode_Read)) {
		*mode = WGPUMapMode_Read;
		return true;
	}
	if (raw == static_cast<uint32_t>(WGPUMapMode_Write)) {
		*mode = WGPUMapMode_Write;
		return true;
	}
	ThrowTypeError(context, exception, "map mode must be GPUMapMode.READ or GPUMapMode.WRITE");
	return false;
}

bool ParseTextureSize(
	JSContextRef context, JSValueRef value, TextureDescriptor* descriptor, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "texture size must be an array or an object");
		return false;
	}
	if (JSValueIsArray(context, value)) {
		JSObjectRef array = JSValueToObject(context, value, exception);
		if (array == nullptr) return false;
		JSValueRef length_value = nullptr;
		if (!GetProperty(context, array, "length", &length_value, exception)) return false;
		uint32_t length = 0;
		if (!ReadUint32(context, length_value, "texture size length", &length, exception)) {
			return false;
		}
		if (length < 2 || length > 3) {
			ThrowTypeError(context, exception, "texture size must hold two or three numbers");
			return false;
		}
		JSValueRef x = nullptr;
		JSValueRef y = nullptr;
		if (!GetProperty(context, array, "0", &x, exception) ||
			!GetProperty(context, array, "1", &y, exception)) {
			return false;
		}
		if (!ReadUint32(context, x, "texture width", &descriptor->width, exception) ||
			!ReadUint32(context, y, "texture height", &descriptor->height, exception)) {
			return false;
		}
		if (length == 3) {
			JSValueRef z = nullptr;
			if (!GetProperty(context, array, "2", &z, exception)) return false;
			if (!IsUndefinedOrNull(context, z) &&
				!ReadUint32(
					context, z, "texture depthOrArrayLayers", &descriptor->depth_or_array_layers,
					exception)) {
				return false;
			}
		}
		return true;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef width = nullptr;
	if (!GetProperty(context, object, "width", &width, exception)) return false;
	if (IsUndefinedOrNull(context, width)) {
		ThrowTypeError(context, exception, "texture size needs a width");
		return false;
	}
	if (!ReadUint32(context, width, "texture width", &descriptor->width, exception)) return false;
	descriptor->height = 1;
	JSValueRef height = nullptr;
	if (!GetProperty(context, object, "height", &height, exception)) return false;
	if (!IsUndefinedOrNull(context, height) &&
		!ReadUint32(context, height, "texture height", &descriptor->height, exception)) {
		return false;
	}
	JSValueRef depth = nullptr;
	if (!GetProperty(context, object, "depthOrArrayLayers", &depth, exception)) return false;
	if (!IsUndefinedOrNull(context, depth) &&
		!ReadUint32(
			context, depth, "texture depthOrArrayLayers", &descriptor->depth_or_array_layers,
			exception)) {
		return false;
	}
	return true;
}

bool ParseDeviceOptions(
	EventLoop& loop, JSValueRef value, DeviceRequestOptions* options, JSValueRef* exception) {
	JSContextRef context = loop.context();
	if (IsUndefinedOrNull(context, value)) return true;
	JSObjectRef descriptor = ToObject(context, value, "device", exception);
	if (descriptor == nullptr) return false;
	JSValueRef features = nullptr;
	if (!GetProperty(context, descriptor, "requiredFeatures", &features, exception)) return false;
	if (!IsUndefinedOrNull(context, features)) {
		if (!JSValueIsArray(context, features)) {
			ThrowTypeError(context, exception, "requiredFeatures must be an array");
			return false;
		}
		JSObjectRef array = JSValueToObject(context, features, exception);
		if (array == nullptr) return false;
		JSValueRef length_value = nullptr;
		if (!GetProperty(context, array, "length", &length_value, exception)) return false;
		uint32_t length = 0;
		if (!ReadUint32(context, length_value, "requiredFeatures length", &length, exception)) {
			return false;
		}
		for (uint32_t index = 0; index < length; ++index) {
			JSValueRef item = JSObjectGetPropertyAtIndex(context, array, index, exception);
			if (item == nullptr || (exception != nullptr && *exception != nullptr)) return false;
			std::string name;
			if (!ReadString(context, item, &name, exception)) {
				ThrowTypeError(context, exception, "requiredFeatures entries must be strings");
				return false;
			}
			WGPUFeatureName feature = WGPUFeatureName_Force32;
			if (!FeatureNameFromString(name, &feature)) {
				ThrowTypeError(
					context, exception, "unknown WebGPU feature " + name);
				return false;
			}
			options->required_features.push_back(feature);
		}
	}
	JSValueRef limits = nullptr;
	if (!GetProperty(context, descriptor, "requiredLimits", &limits, exception)) return false;
	if (!IsUndefinedOrNull(context, limits)) {
		JSObjectRef object = ToObject(context, limits, "requiredLimits", exception);
		if (object == nullptr) return false;
		if (!ParseRequiredLimits(
				context, object, &options->required_limits, &options->compatibility_limits,
				exception)) {
			return false;
		}
		options->has_required_limits = true;
	}
	return true;
}

bool ParseBufferDescriptor(
	JSContextRef context, JSValueRef value, BufferDescriptor* descriptor,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createBuffer needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef size = nullptr;
	if (!GetProperty(context, object, "size", &size, exception)) return false;
	if (IsUndefinedOrNull(context, size)) {
		ThrowTypeError(context, exception, "buffer size is required");
		return false;
	}
	if (!ReadUnsigned(context, size, "buffer size", &descriptor->size, exception)) return false;
	JSValueRef usage = nullptr;
	if (!GetProperty(context, object, "usage", &usage, exception)) return false;
	if (IsUndefinedOrNull(context, usage)) {
		ThrowTypeError(context, exception, "buffer usage is required");
		return false;
	}
	uint32_t raw_usage = 0;
	if (!ReadUint32(context, usage, "buffer usage", &raw_usage, exception)) return false;
	descriptor->usage = static_cast<WGPUBufferUsage>(raw_usage);
	JSValueRef mapped = nullptr;
	if (!GetProperty(context, object, "mappedAtCreation", &mapped, exception)) return false;
	if (!IsUndefinedOrNull(context, mapped)) descriptor->mapped_at_creation = JSValueToBoolean(context, mapped);
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	return true;
}

bool ParseTextureDescriptor(
	JSContextRef context, JSValueRef value, TextureDescriptor* descriptor, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createTexture needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef size = nullptr;
	if (!GetProperty(context, object, "size", &size, exception)) return false;
	if (!ParseTextureSize(context, size, descriptor, exception)) return false;
	JSValueRef format = nullptr;
	if (!GetProperty(context, object, "format", &format, exception)) return false;
	std::string format_name;
	if (IsUndefinedOrNull(context, format) ||
		!ReadString(context, format, &format_name, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "texture format is required");
		}
		return false;
	}
	if (!TextureFormatFromString(format_name, &descriptor->format)) {
		ThrowTypeError(context, exception, "unknown texture format " + format_name);
		return false;
	}
	JSValueRef usage = nullptr;
	if (!GetProperty(context, object, "usage", &usage, exception)) return false;
	if (IsUndefinedOrNull(context, usage)) {
		ThrowTypeError(context, exception, "texture usage is required");
		return false;
	}
	uint32_t raw_usage = 0;
	if (!ReadUint32(context, usage, "texture usage", &raw_usage, exception)) return false;
	descriptor->usage = static_cast<WGPUTextureUsage>(raw_usage);
	JSValueRef mips = nullptr;
	if (!GetProperty(context, object, "mipLevelCount", &mips, exception)) return false;
	if (!IsUndefinedOrNull(context, mips) &&
		!ReadUint32(context, mips, "mipLevelCount", &descriptor->mip_level_count, exception)) {
		return false;
	}
	JSValueRef samples = nullptr;
	if (!GetProperty(context, object, "sampleCount", &samples, exception)) return false;
	if (!IsUndefinedOrNull(context, samples) &&
		!ReadUint32(context, samples, "sampleCount", &descriptor->sample_count, exception)) {
		return false;
	}
	JSValueRef dimension = nullptr;
	if (!GetProperty(context, object, "dimension", &dimension, exception)) return false;
	if (!IsUndefinedOrNull(context, dimension)) {
		std::string name;
		if (!ReadString(context, dimension, &name, exception)) return false;
		if (!TextureDimensionFromString(name, &descriptor->dimension)) {
			ThrowTypeError(context, exception, "unknown texture dimension " + name);
			return false;
		}
	}
	JSValueRef binding_dimension = nullptr;
	if (!GetProperty(context, object, "textureBindingViewDimension", &binding_dimension, exception)) {
		return false;
	}
	if (!IsUndefinedOrNull(context, binding_dimension)) {
		std::string name;
		if (!ReadString(context, binding_dimension, &name, exception)) return false;
		WGPUTextureViewDimension parsed = WGPUTextureViewDimension_Undefined;
		if (!TextureViewDimensionFromString(name, &parsed)) {
			ThrowTypeError(context, exception, "unknown texture binding view dimension " + name);
			return false;
		}
		descriptor->texture_binding_view_dimension = parsed;
	}
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	return true;
}

bool ParseTextureViewDescriptor(
	JSContextRef context, JSValueRef value, TextureViewDescriptor* descriptor,
	JSValueRef* exception) {
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createView needs a descriptor object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	JSValueRef format = nullptr;
	if (!GetProperty(context, object, "format", &format, exception)) return false;
	if (!IsUndefinedOrNull(context, format)) {
		std::string name;
		if (!ReadString(context, format, &name, exception)) return false;
		WGPUTextureFormat parsed = WGPUTextureFormat_Undefined;
		if (!TextureFormatFromString(name, &parsed)) {
			ThrowTypeError(context, exception, "unknown texture format " + name);
			return false;
		}
		descriptor->format = parsed;
	}
	JSValueRef dimension = nullptr;
	if (!GetProperty(context, object, "dimension", &dimension, exception)) return false;
	if (!IsUndefinedOrNull(context, dimension)) {
		std::string name;
		if (!ReadString(context, dimension, &name, exception)) return false;
		WGPUTextureViewDimension parsed = WGPUTextureViewDimension_Undefined;
		if (!TextureViewDimensionFromString(name, &parsed)) {
			ThrowTypeError(context, exception, "unknown texture view dimension " + name);
			return false;
		}
		descriptor->dimension = parsed;
	}
	JSValueRef base_mip = nullptr;
	if (!GetProperty(context, object, "baseMipLevel", &base_mip, exception)) return false;
	if (!IsUndefinedOrNull(context, base_mip) &&
		!ReadUint32(context, base_mip, "baseMipLevel", &descriptor->base_mip_level, exception)) {
		return false;
	}
	JSValueRef mip_count = nullptr;
	if (!GetProperty(context, object, "mipLevelCount", &mip_count, exception)) return false;
	if (!IsUndefinedOrNull(context, mip_count)) {
		uint32_t value = 0;
		if (!ReadUint32(context, mip_count, "mipLevelCount", &value, exception)) return false;
		descriptor->mip_level_count = value;
	}
	JSValueRef base_layer = nullptr;
	if (!GetProperty(context, object, "baseArrayLayer", &base_layer, exception)) return false;
	if (!IsUndefinedOrNull(context, base_layer) &&
		!ReadUint32(context, base_layer, "baseArrayLayer", &descriptor->base_array_layer, exception)) {
		return false;
	}
	JSValueRef array_count = nullptr;
	if (!GetProperty(context, object, "arrayLayerCount", &array_count, exception)) return false;
	if (!IsUndefinedOrNull(context, array_count)) {
		uint32_t value = 0;
		if (!ReadUint32(context, array_count, "arrayLayerCount", &value, exception)) return false;
		descriptor->array_layer_count = value;
	}
	JSValueRef aspect = nullptr;
	if (!GetProperty(context, object, "aspect", &aspect, exception)) return false;
	if (!IsUndefinedOrNull(context, aspect)) {
		std::string name;
		if (!ReadString(context, aspect, &name, exception)) return false;
		if (name == "all") descriptor->aspect = WGPUTextureAspect_All;
		else if (name == "stencil-only") descriptor->aspect = WGPUTextureAspect_StencilOnly;
		else if (name == "depth-only") descriptor->aspect = WGPUTextureAspect_DepthOnly;
		else {
			ThrowTypeError(context, exception, "unknown texture aspect " + name);
			return false;
		}
	}
	JSValueRef usage = nullptr;
	if (!GetProperty(context, object, "usage", &usage, exception)) return false;
	if (!IsUndefinedOrNull(context, usage)) {
		uint32_t value = 0;
		if (!ReadUint32(context, usage, "view usage", &value, exception)) return false;
		descriptor->usage = static_cast<WGPUTextureUsage>(value);
	}
	return true;
}

bool GetOptionalObjectProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSObjectRef* out,
	bool* present, JSValueRef* exception) {
	*present = false;
	*out = nullptr;
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, std::string(name) + " must be an object");
		return false;
	}
	JSObjectRef nested = JSValueToObject(context, value, exception);
	if (nested == nullptr) return false;
	*out = nested;
	*present = true;
	return true;
}

bool ParseShaderModule(
	JSContextRef context, JSValueRef value, std::shared_ptr<ShaderModule>* module,
	JSValueRef* exception);

bool ParseConstants(
	EventLoop& loop, JSContextRef context, JSValueRef value,
	std::vector<ConstantEntryDesc>* out, JSValueRef* exception) {
	out->clear();
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "pipeline constants must be an object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef keys_value = loop.CallHelper("objectKeys", 1, &value, exception);
	if (keys_value == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	loop.ProtectTracked(keys_value);
	std::vector<JSValueRef> keys;
	bool read_ok = ReadArrayItems(context, keys_value, "constant keys", &keys, exception);
	std::vector<std::string> names;
	if (read_ok) {
		for (JSValueRef key_value : keys) {
			std::string key;
			if (!ReadString(context, key_value, &key, exception)) {
				read_ok = false;
				break;
			}
			names.push_back(std::move(key));
		}
	}
	loop.UnprotectTracked(keys_value);
	if (!read_ok) return false;
	for (const std::string& key : names) {
		JSStringRef key_string = JSStringCreateWithUTF8CString(key.c_str());
		if (key_string == nullptr) {
			ThrowError(context, exception, "cannot make a constant name");
			return false;
		}
		JSValueRef constant = JSObjectGetProperty(context, object, key_string, exception);
		JSStringRelease(key_string);
		if (constant == nullptr || (exception != nullptr && *exception != nullptr)) return false;
		double number = 0;
		loop.ProtectTracked(constant);
		const bool ok = ReadNumber(context, constant, &number, exception);
		loop.UnprotectTracked(constant);
		if (!ok) return false;
		out->push_back(ConstantEntryDesc{key, number});
	}
	return true;
}

bool ParsePipelineLayoutChoice(
	JSContextRef context, JSValueRef value, std::shared_ptr<PipelineLayout>* layout,
	bool* auto_layout, JSValueRef* exception) {
	layout->reset();
	*auto_layout = true;
	if (IsUndefinedOrNull(context, value)) return true;
	if (JSValueIsString(context, value)) {
		std::string name;
		if (!ReadString(context, value, &name, exception)) return false;
		if (name == "auto") return true;
		ThrowTypeError(context, exception, "unknown pipeline layout " + name);
		return false;
	}
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "pipeline layout must be 'auto' or a GPUPipelineLayout");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<PipelineLayout> found;
	if (!GetHolder(context, object, HolderKind::PipelineLayout, &found, exception)) return false;
	if (!found) {
		ThrowError(context, exception, "the pipeline layout is not active");
		return false;
	}
	*layout = std::move(found);
	*auto_layout = false;
	return true;
}

bool ParseBindGroupLayoutEntry(
	JSContextRef context, JSValueRef value, BindGroupLayoutEntryDesc* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "bind group layout entries must be objects");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef binding = nullptr;
	if (!GetProperty(context, object, "binding", &binding, exception)) return false;
	if (IsUndefinedOrNull(context, binding) ||
		!ReadUint32(context, binding, "binding", &out->binding, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "a layout entry needs a binding");
		}
		return false;
	}
	JSValueRef visibility = nullptr;
	if (!GetProperty(context, object, "visibility", &visibility, exception)) return false;
	if (IsUndefinedOrNull(context, visibility)) {
		ThrowTypeError(context, exception, "a layout entry needs a visibility");
		return false;
	}
	uint32_t raw_visibility = 0;
	if (!ReadUint32(context, visibility, "visibility", &raw_visibility, exception)) return false;
	out->visibility = static_cast<WGPUShaderStage>(raw_visibility);
	if (!ReadOptionalUint32Property(
			context, object, "bindingArraySize", &out->binding_array_size, exception)) {
		return false;
	}
	JSObjectRef nested = nullptr;
	bool present = false;
	if (!GetOptionalObjectProperty(context, object, "buffer", &nested, &present, exception)) {
		return false;
	}
	if (present) {
		out->has_buffer = true;
		out->buffer = WGPU_BUFFER_BINDING_LAYOUT_INIT;
		std::string type_name = "uniform";
		if (!ReadPropertyStringDefault(context, nested, "type", &type_name, exception)) return false;
		if (!BufferBindingTypeFromString(type_name, &out->buffer.type)) {
			ThrowTypeError(context, exception, "unknown buffer binding type " + type_name);
			return false;
		}
		bool dynamic = false;
		if (!ReadBoolProperty(context, nested, "hasDynamicOffset", false, &dynamic, exception)) {
			return false;
		}
		out->buffer.hasDynamicOffset = dynamic ? WGPU_TRUE : WGPU_FALSE;
		if (!ReadOptionalUint64Property(
				context, nested, "minBindingSize", &out->buffer.minBindingSize, exception)) {
			return false;
		}
	}
	if (!GetOptionalObjectProperty(context, object, "sampler", &nested, &present, exception)) {
		return false;
	}
	if (present) {
		out->has_sampler = true;
		out->sampler = WGPU_SAMPLER_BINDING_LAYOUT_INIT;
		std::string type_name = "filtering";
		if (!ReadPropertyStringDefault(context, nested, "type", &type_name, exception)) return false;
		if (!SamplerBindingTypeFromString(type_name, &out->sampler.type)) {
			ThrowTypeError(context, exception, "unknown sampler binding type " + type_name);
			return false;
		}
	}
	if (!GetOptionalObjectProperty(context, object, "texture", &nested, &present, exception)) {
		return false;
	}
	if (present) {
		out->has_texture = true;
		out->texture = WGPU_TEXTURE_BINDING_LAYOUT_INIT;
		std::string sample_type = "float";
		if (!ReadPropertyStringDefault(context, nested, "sampleType", &sample_type, exception)) return false;
		if (!TextureSampleTypeFromString(sample_type, &out->texture.sampleType)) {
			ThrowTypeError(context, exception, "unknown texture sample type " + sample_type);
			return false;
		}
		std::string dimension = "2d";
		if (!ReadPropertyStringDefault(context, nested, "viewDimension", &dimension, exception)) {
			return false;
		}
		if (!TextureViewDimensionFromString(dimension, &out->texture.viewDimension)) {
			ThrowTypeError(context, exception, "unknown texture view dimension " + dimension);
			return false;
		}
		bool multisampled = false;
		if (!ReadBoolProperty(context, nested, "multisampled", false, &multisampled, exception)) {
			return false;
		}
		out->texture.multisampled = multisampled ? WGPU_TRUE : WGPU_FALSE;
	}
	if (!GetOptionalObjectProperty(
			context, object, "storageTexture", &nested, &present, exception)) {
		return false;
	}
	if (present) {
		out->has_storage_texture = true;
		out->storage_texture = WGPU_STORAGE_TEXTURE_BINDING_LAYOUT_INIT;
		std::string access = "write-only";
		if (!ReadPropertyStringDefault(context, nested, "access", &access, exception)) return false;
		if (!StorageTextureAccessFromString(access, &out->storage_texture.access)) {
			ThrowTypeError(context, exception, "unknown storage texture access " + access);
			return false;
		}
		std::string format_name;
		if (!ReadPropertyString(context, nested, "format", &format_name, exception)) return false;
		if (!TextureFormatFromString(format_name, &out->storage_texture.format)) {
			ThrowTypeError(context, exception, "unknown storage texture format " + format_name);
			return false;
		}
		std::string dimension = "2d";
		if (!ReadPropertyStringDefault(context, nested, "viewDimension", &dimension, exception)) {
			return false;
		}
		if (!TextureViewDimensionFromString(dimension, &out->storage_texture.viewDimension)) {
			ThrowTypeError(context, exception, "unknown texture view dimension " + dimension);
			return false;
		}
	}
	return true;
}

bool ParseBindGroupLayoutDesc(
	JSContextRef context, JSValueRef value, BindGroupLayoutDesc* out, JSValueRef* exception) {
	*out = BindGroupLayoutDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createBindGroupLayout needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &out->label, exception)) return false;
	JSValueRef entries = nullptr;
	if (!GetProperty(context, object, "entries", &entries, exception)) return false;
	std::vector<JSValueRef> items;
	if (!ReadArrayItems(context, entries, "bind group layout entries", &items, exception)) {
		return false;
	}
	out->entries.reserve(items.size());
	for (JSValueRef item : items) {
		BindGroupLayoutEntryDesc entry;
		if (!ParseBindGroupLayoutEntry(context, item, &entry, exception)) return false;
		out->entries.push_back(std::move(entry));
	}
	return true;
}

bool ParsePipelineLayoutDesc(
	JSContextRef context, JSValueRef value, PipelineLayoutDesc* out, JSValueRef* exception) {
	*out = PipelineLayoutDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createPipelineLayout needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &out->label, exception)) return false;
	JSValueRef layouts = nullptr;
	if (!GetProperty(context, object, "bindGroupLayouts", &layouts, exception)) return false;
	std::vector<JSValueRef> items;
	if (!ReadArrayItems(context, layouts, "bindGroupLayouts", &items, exception)) return false;
	for (JSValueRef item : items) {
		if (item == nullptr || !JSValueIsObject(context, item)) {
			ThrowTypeError(context, exception, "bindGroupLayouts entries must be layouts");
			return false;
		}
		JSObjectRef layout_object = JSValueToObject(context, item, exception);
		if (layout_object == nullptr) return false;
		std::shared_ptr<BindGroupLayout> layout;
		if (!GetHolder(
				context, layout_object, HolderKind::BindGroupLayout, &layout, exception)) {
			return false;
		}
		if (!layout) {
			ThrowError(context, exception, "the bind group layout is not active");
			return false;
		}
		out->layouts.push_back(std::move(layout));
	}
	return true;
}

bool ParseSamplerDesc(
	JSContextRef context, JSValueRef value, SamplerDesc* out, JSValueRef* exception) {
	*out = SamplerDesc{};
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createSampler needs a descriptor object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &out->label, exception)) return false;
	const struct {
		const char* name;
		WGPUAddressMode* target;
	} address_fields[] = {
		{"addressModeU", &out->address_mode_u},
		{"addressModeV", &out->address_mode_v},
		{"addressModeW", &out->address_mode_w},
	};
	for (const auto& field : address_fields) {
		std::string name;
		if (!ReadPropertyString(context, object, field.name, &name, exception)) return false;
		if (name.empty()) continue;
		if (!AddressModeFromString(name, field.target)) {
			ThrowTypeError(context, exception, std::string("unknown address mode ") + name);
			return false;
		}
	}
	const struct {
		const char* name;
		WGPUFilterMode* target;
	} filter_fields[] = {
		{"magFilter", &out->mag_filter},
		{"minFilter", &out->min_filter},
	};
	for (const auto& field : filter_fields) {
		std::string name;
		if (!ReadPropertyString(context, object, field.name, &name, exception)) return false;
		if (name.empty()) continue;
		if (!FilterModeFromString(name, field.target)) {
			ThrowTypeError(context, exception, std::string("unknown filter mode ") + name);
			return false;
		}
	}
	{
		std::string name;
		if (!ReadPropertyString(context, object, "mipmapFilter", &name, exception)) return false;
		if (!name.empty() && !MipmapFilterModeFromString(name, &out->mipmap_filter)) {
			ThrowTypeError(context, exception, "unknown mipmap filter mode " + name);
			return false;
		}
	}
	{
		std::string name;
		if (!ReadPropertyString(context, object, "compare", &name, exception)) return false;
		if (!name.empty() && !CompareFunctionFromString(name, &out->compare)) {
			ThrowTypeError(context, exception, "unknown compare function " + name);
			return false;
		}
	}
	JSValueRef value_ref = nullptr;
	if (!GetProperty(context, object, "lodMinClamp", &value_ref, exception)) return false;
	if (!IsUndefinedOrNull(context, value_ref)) {
		double number = 0;
		if (!ReadNumber(context, value_ref, &number, exception)) return false;
		out->lod_min_clamp = static_cast<float>(number);
	}
	if (!GetProperty(context, object, "lodMaxClamp", &value_ref, exception)) return false;
	if (!IsUndefinedOrNull(context, value_ref)) {
		double number = 0;
		if (!ReadNumber(context, value_ref, &number, exception)) return false;
		out->lod_max_clamp = static_cast<float>(number);
	}
	uint32_t anisotropy = 1;
	if (!ReadOptionalUint32Property(context, object, "maxAnisotropy", &anisotropy, exception)) {
		return false;
	}
	out->max_anisotropy = static_cast<uint16_t>(anisotropy > 65535 ? 65535 : anisotropy);
	return true;
}

bool ParseBindGroupDesc(
	JSContextRef context, JSValueRef value, BindGroupDesc* out, JSValueRef* exception) {
	*out = BindGroupDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "createBindGroup needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &out->label, exception)) return false;
	JSValueRef layout = nullptr;
	if (!GetProperty(context, object, "layout", &layout, exception)) return false;
	if (layout == nullptr || !JSValueIsObject(context, layout)) {
		ThrowTypeError(context, exception, "createBindGroup needs a layout");
		return false;
	}
	JSObjectRef layout_object = JSValueToObject(context, layout, exception);
	if (layout_object == nullptr) return false;
	if (!GetHolder(
			context, layout_object, HolderKind::BindGroupLayout, &out->layout, exception)) {
		return false;
	}
	if (!out->layout) {
		ThrowError(context, exception, "the bind group layout is not active");
		return false;
	}
	JSValueRef entries = nullptr;
	if (!GetProperty(context, object, "entries", &entries, exception)) return false;
	std::vector<JSValueRef> items;
	if (!ReadArrayItems(context, entries, "bind group entries", &items, exception)) return false;
	for (JSValueRef item : items) {
		if (item == nullptr || !JSValueIsObject(context, item)) {
			ThrowTypeError(context, exception, "bind group entries must be objects");
			return false;
		}
		JSObjectRef entry_object = JSValueToObject(context, item, exception);
		if (entry_object == nullptr) return false;
		BindGroupEntryDesc entry;
		JSValueRef binding = nullptr;
		if (!GetProperty(context, entry_object, "binding", &binding, exception)) return false;
		if (IsUndefinedOrNull(context, binding) ||
			!ReadUint32(context, binding, "binding", &entry.binding, exception)) {
			if (exception == nullptr || *exception == nullptr) {
				ThrowTypeError(context, exception, "a bind group entry needs a binding");
			}
			return false;
		}
		JSValueRef resource = nullptr;
		if (!GetProperty(context, entry_object, "resource", &resource, exception)) return false;
		if (resource == nullptr || !JSValueIsObject(context, resource)) {
			ThrowTypeError(context, exception, "a bind group entry needs a resource");
			return false;
		}
		JSObjectRef resource_object = JSValueToObject(context, resource, exception);
		if (resource_object == nullptr) return false;
		JsHolder* base = static_cast<JsHolder*>(JSObjectGetPrivate(resource_object));
		if (base != nullptr) {
			if (base->kind == HolderKind::Buffer) {
				std::shared_ptr<BufferHolder> holder;
				if (!GetHolder(context, resource_object, HolderKind::Buffer, &holder, exception)) {
					return false;
				}
				if (!holder->buffer) {
					ThrowError(context, exception, "the bind group buffer is not active");
					return false;
				}
				entry.kind = BindGroupEntryDesc::ResourceKind::Buffer;
				entry.buffer = holder->buffer;
				entry.offset = 0;
				entry.size = WGPU_WHOLE_SIZE;
				out->entries.push_back(std::move(entry));
				continue;
			}
			if (base->kind == HolderKind::Sampler) {
				std::shared_ptr<Sampler> holder;
				if (!GetHolder(context, resource_object, HolderKind::Sampler, &holder, exception)) {
					return false;
				}
				entry.kind = BindGroupEntryDesc::ResourceKind::Sampler;
				entry.sampler = std::move(holder);
				out->entries.push_back(std::move(entry));
				continue;
			}
			if (base->kind == HolderKind::TextureView) {
				std::shared_ptr<TextureViewHolder> holder;
				if (!GetHolder(
						context, resource_object, HolderKind::TextureView, &holder, exception)) {
					return false;
				}
				entry.kind = BindGroupEntryDesc::ResourceKind::TextureView;
				entry.view = holder->view;
				out->entries.push_back(std::move(entry));
				continue;
			}
		}
		JSValueRef buffer_value = nullptr;
		if (!GetProperty(context, resource_object, "buffer", &buffer_value, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, buffer_value)) {
			if (!ReadBufferObject(context, buffer_value, &entry.buffer, exception)) return false;
			entry.kind = BindGroupEntryDesc::ResourceKind::Buffer;
			entry.offset = 0;
			entry.size = WGPU_WHOLE_SIZE;
			if (!ReadOptionalUint64Property(context, resource_object, "offset", &entry.offset, exception)) {
				return false;
			}
			JSValueRef size = nullptr;
			if (!GetProperty(context, resource_object, "size", &size, exception)) return false;
			if (!IsUndefinedOrNull(context, size) &&
				!ReadUnsigned(context, size, "binding size", &entry.size, exception)) {
				return false;
			}
			out->entries.push_back(std::move(entry));
			continue;
		}
		ThrowTypeError(context, exception, "a bind group resource is not supported");
		return false;
	}
	return true;
}

bool ParseBlendComponent(
	JSContextRef context, JSValueRef value, BlendComponentDesc* out, JSValueRef* exception) {
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "blend components must be objects");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::string name;
	if (!ReadPropertyString(context, object, "operation", &name, exception)) return false;
	if (!name.empty() && !BlendOperationFromString(name, &out->operation)) {
		ThrowTypeError(context, exception, "unknown blend operation " + name);
		return false;
	}
	if (!ReadPropertyString(context, object, "srcFactor", &name, exception)) return false;
	if (!name.empty() && !BlendFactorFromString(name, &out->src_factor)) {
		ThrowTypeError(context, exception, "unknown blend factor " + name);
		return false;
	}
	if (!ReadPropertyString(context, object, "dstFactor", &name, exception)) return false;
	if (!name.empty() && !BlendFactorFromString(name, &out->dst_factor)) {
		ThrowTypeError(context, exception, "unknown blend factor " + name);
		return false;
	}
	return true;
}

bool ParseStencilFace(
	JSContextRef context, JSValueRef value, WGPUStencilFaceState* out, JSValueRef* exception) {
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "stencil face states must be objects");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::string name;
	if (!ReadPropertyString(context, object, "compare", &name, exception)) return false;
	if (!name.empty() && !CompareFunctionFromString(name, &out->compare)) {
		ThrowTypeError(context, exception, "unknown stencil compare function " + name);
		return false;
	}
	const struct {
		const char* name;
		WGPUStencilOperation* target;
	} fields[] = {
		{"failOp", &out->failOp},
		{"depthFailOp", &out->depthFailOp},
		{"passOp", &out->passOp},
	};
	for (const auto& field : fields) {
		if (!ReadPropertyString(context, object, field.name, &name, exception)) return false;
		if (!name.empty() && !StencilOperationFromString(name, field.target)) {
			ThrowTypeError(context, exception, "unknown stencil operation " + name);
			return false;
		}
	}
	return true;
}

bool ParseVertexBuffers(
	JSContextRef context, JSValueRef value,
	std::vector<VertexBufferLayoutDesc>* out, JSValueRef* exception) {
	out->clear();
	if (IsUndefinedOrNull(context, value)) return true;
	std::vector<JSValueRef> items;
	if (!ReadArrayItems(context, value, "vertex buffers", &items, exception)) return false;
	for (JSValueRef item : items) {
		if (item == nullptr || !JSValueIsObject(context, item)) {
			ThrowTypeError(context, exception, "vertex buffer layouts must be objects");
			return false;
		}
		JSObjectRef object = JSValueToObject(context, item, exception);
		if (object == nullptr) return false;
		VertexBufferLayoutDesc layout;
		if (!ReadOptionalUint64Property(
				context, object, "arrayStride", &layout.array_stride, exception)) {
			return false;
		}
		std::string step;
		if (!ReadPropertyString(context, object, "stepMode", &step, exception)) return false;
		if (!step.empty() && !VertexStepModeFromString(step, &layout.step_mode)) {
			ThrowTypeError(context, exception, "unknown vertex step mode " + step);
			return false;
		}
		JSValueRef attributes = nullptr;
		if (!GetProperty(context, object, "attributes", &attributes, exception)) return false;
		std::vector<JSValueRef> attribute_items;
		if (!ReadArrayItems(context, attributes, "vertex attributes", &attribute_items, exception)) {
			return false;
		}
		for (JSValueRef attribute_value : attribute_items) {
			if (attribute_value == nullptr || !JSValueIsObject(context, attribute_value)) {
				ThrowTypeError(context, exception, "vertex attributes must be objects");
				return false;
			}
			JSObjectRef attribute_object = JSValueToObject(context, attribute_value, exception);
			if (attribute_object == nullptr) return false;
			VertexAttributeDesc attribute;
			if (!ReadOptionalUint32Property(
					context, attribute_object, "shaderLocation", &attribute.shader_location,
					exception)) {
				return false;
			}
			if (!ReadOptionalUint64Property(
					context, attribute_object, "offset", &attribute.offset, exception)) {
				return false;
			}
			std::string format;
			if (!ReadPropertyString(context, attribute_object, "format", &format, exception)) {
				return false;
			}
			if (!VertexFormatFromString(format, &attribute.format)) {
				ThrowTypeError(context, exception, "unknown vertex format " + format);
				return false;
			}
			layout.attributes.push_back(attribute);
		}
		out->push_back(std::move(layout));
	}
	return true;
}

bool ParseRenderPipelineDescriptor(
	EventLoop& loop, JSContextRef context, JSValueRef value, RenderPipelineDesc* descriptor,
	JSValueRef* exception) {
	*descriptor = RenderPipelineDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "pipeline creation needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	JSValueRef layout = nullptr;
	if (!GetProperty(context, object, "layout", &layout, exception)) return false;
	if (!ParsePipelineLayoutChoice(
			context, layout, &descriptor->layout, &descriptor->auto_layout, exception)) {
		return false;
	}
	JSValueRef vertex = nullptr;
	if (!GetProperty(context, object, "vertex", &vertex, exception)) return false;
	if (IsUndefinedOrNull(context, vertex)) {
		ThrowTypeError(context, exception, "a render pipeline needs a vertex state");
		return false;
	}
	JSObjectRef vertex_object = ToObject(context, vertex, "vertex", exception);
	if (vertex_object == nullptr) return false;
	JSValueRef vertex_module = nullptr;
	if (!GetProperty(context, vertex_object, "module", &vertex_module, exception)) return false;
	if (!ParseShaderModule(context, vertex_module, &descriptor->vertex_module, exception)) {
		return false;
	}
	if (!ReadPropertyString(
			context, vertex_object, "entryPoint", &descriptor->vertex_entry, exception)) {
		return false;
	}
	JSValueRef constants = nullptr;
	if (!GetProperty(context, vertex_object, "constants", &constants, exception)) return false;
	if (!ParseConstants(loop, context, constants, &descriptor->vertex_constants, exception)) {
		return false;
	}
	JSValueRef buffers = nullptr;
	if (!GetProperty(context, vertex_object, "buffers", &buffers, exception)) return false;
	if (!ParseVertexBuffers(context, buffers, &descriptor->vertex_buffers, exception)) {
		return false;
	}
	JSValueRef fragment = nullptr;
	if (!GetProperty(context, object, "fragment", &fragment, exception)) return false;
	if (!IsUndefinedOrNull(context, fragment)) {
		JSObjectRef fragment_object = ToObject(context, fragment, "fragment", exception);
		if (fragment_object == nullptr) return false;
		JSValueRef fragment_module = nullptr;
		if (!GetProperty(context, fragment_object, "module", &fragment_module, exception)) {
			return false;
		}
		if (!ParseShaderModule(
				context, fragment_module, &descriptor->fragment_module, exception)) {
			return false;
		}
		if (!ReadPropertyString(
				context, fragment_object, "entryPoint", &descriptor->fragment_entry, exception)) {
			return false;
		}
		if (!GetProperty(context, fragment_object, "constants", &constants, exception)) return false;
		if (!ParseConstants(
				loop, context, constants, &descriptor->fragment_constants, exception)) {
			return false;
		}
		JSValueRef targets = nullptr;
		if (!GetProperty(context, fragment_object, "targets", &targets, exception)) return false;
		std::vector<JSValueRef> target_items;
		if (!ReadArrayItems(context, targets, "fragment targets", &target_items, exception)) {
			return false;
		}
		for (JSValueRef item : target_items) {
			JSObjectRef target = ToObject(context, item, "color target", exception);
			if (target == nullptr) return false;
			JSValueRef format = nullptr;
			if (!GetProperty(context, target, "format", &format, exception)) return false;
			std::string format_name;
			if (IsUndefinedOrNull(context, format) ||
				!ReadString(context, format, &format_name, exception)) {
				if (exception == nullptr || *exception == nullptr) {
					ThrowTypeError(context, exception, "a color target needs a format");
				}
				return false;
			}
			ColorTarget color;
			if (!TextureFormatFromString(format_name, &color.format)) {
				ThrowTypeError(context, exception, "unknown texture format " + format_name);
				return false;
			}
			JSValueRef blend = nullptr;
			if (!GetProperty(context, target, "blend", &blend, exception)) return false;
			if (!IsUndefinedOrNull(context, blend)) {
				JSObjectRef blend_object = ToObject(context, blend, "blend", exception);
				if (blend_object == nullptr) return false;
				color.has_blend = true;
				color.blend = BlendStateDesc{};
				JSValueRef part = nullptr;
				if (!GetProperty(context, blend_object, "color", &part, exception)) return false;
				if (!ParseBlendComponent(context, part, &color.blend.color, exception)) return false;
				if (!GetProperty(context, blend_object, "alpha", &part, exception)) return false;
				if (!ParseBlendComponent(context, part, &color.blend.alpha, exception)) return false;
			}
			JSValueRef write_mask = nullptr;
			if (!GetProperty(context, target, "writeMask", &write_mask, exception)) return false;
			if (!IsUndefinedOrNull(context, write_mask)) {
				uint32_t mask = 0;
				if (!ReadUint32(context, write_mask, "writeMask", &mask, exception)) return false;
				color.write_mask = static_cast<WGPUColorWriteMask>(mask);
			}
			descriptor->targets.push_back(color);
		}
	}
	JSValueRef primitive = nullptr;
	if (!GetProperty(context, object, "primitive", &primitive, exception)) return false;
	if (!IsUndefinedOrNull(context, primitive)) {
		JSObjectRef primitive_object = ToObject(context, primitive, "primitive", exception);
		if (primitive_object == nullptr) return false;
		std::string name;
		if (!ReadPropertyString(context, primitive_object, "topology", &name, exception)) {
			return false;
		}
		if (!name.empty() && !PrimitiveTopologyFromString(name, &descriptor->topology)) {
			ThrowTypeError(context, exception, "unknown primitive topology " + name);
			return false;
		}
		if (!ReadPropertyString(context, primitive_object, "frontFace", &name, exception)) {
			return false;
		}
		if (!name.empty() && !FrontFaceFromString(name, &descriptor->front_face)) {
			ThrowTypeError(context, exception, "unknown front face " + name);
			return false;
		}
		if (!ReadPropertyString(context, primitive_object, "cullMode", &name, exception)) {
			return false;
		}
		if (!name.empty() && !CullModeFromString(name, &descriptor->cull_mode)) {
			ThrowTypeError(context, exception, "unknown cull mode " + name);
			return false;
		}
		if (!ReadPropertyString(
				context, primitive_object, "stripIndexFormat", &name, exception)) {
			return false;
		}
		if (!name.empty() && !IndexFormatFromString(name, &descriptor->strip_index_format)) {
			ThrowTypeError(context, exception, "unknown strip index format " + name);
			return false;
		}
		if (!ReadBoolProperty(
				context, primitive_object, "unclippedDepth", false, &descriptor->unclipped_depth,
				exception)) {
			return false;
		}
	}
	JSValueRef depth = nullptr;
	if (!GetProperty(context, object, "depthStencil", &depth, exception)) return false;
	if (!IsUndefinedOrNull(context, depth)) {
		JSObjectRef depth_object = ToObject(context, depth, "depth stencil", exception);
		if (depth_object == nullptr) return false;
		descriptor->has_depth_stencil = true;
		descriptor->depth_stencil = DepthStencilDesc{};
		DepthStencilDesc& state = descriptor->depth_stencil;
		std::string format_name;
		if (!ReadPropertyString(context, depth_object, "format", &format_name, exception)) {
			return false;
		}
		if (!TextureFormatFromString(format_name, &state.format)) {
			ThrowTypeError(context, exception, "unknown depth stencil format " + format_name);
			return false;
		}
		bool write_enabled = false;
		if (!ReadBoolProperty(
				context, depth_object, "depthWriteEnabled", false, &write_enabled, exception)) {
			return false;
		}
		state.depth_write_enabled =
			write_enabled ? WGPUOptionalBool_True : WGPUOptionalBool_False;
		std::string compare;
		if (!ReadPropertyString(context, depth_object, "depthCompare", &compare, exception)) {
			return false;
		}
		if (!compare.empty() && !CompareFunctionFromString(compare, &state.depth_compare)) {
			ThrowTypeError(context, exception, "unknown depth compare function " + compare);
			return false;
		}
		JSValueRef number = nullptr;
		if (!GetProperty(context, depth_object, "depthBias", &number, exception)) return false;
		if (!IsUndefinedOrNull(context, number)) {
			double value = 0;
			if (!ReadNumber(context, number, &value, exception)) return false;
			state.depth_bias = static_cast<int32_t>(value);
		}
		if (!GetProperty(
				context, depth_object, "depthBiasSlopeScale", &number, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, number)) {
			double value = 0;
			if (!ReadNumber(context, number, &value, exception)) return false;
			state.depth_bias_slope_scale = static_cast<float>(value);
		}
		if (!GetProperty(context, depth_object, "depthBiasClamp", &number, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, number)) {
			double value = 0;
			if (!ReadNumber(context, number, &value, exception)) return false;
			state.depth_bias_clamp = static_cast<float>(value);
		}
		JSValueRef face = nullptr;
		if (!GetProperty(context, depth_object, "stencilFront", &face, exception)) return false;
		if (!ParseStencilFace(context, face, &state.stencil_front, exception)) return false;
		if (!GetProperty(context, depth_object, "stencilBack", &face, exception)) return false;
		if (!ParseStencilFace(context, face, &state.stencil_back, exception)) return false;
		if (!ReadOptionalUint32Property(
				context, depth_object, "stencilReadMask", &state.stencil_read_mask, exception) ||
			!ReadOptionalUint32Property(
				context, depth_object, "stencilWriteMask", &state.stencil_write_mask, exception)) {
			return false;
		}
	}
	JSValueRef multisample = nullptr;
	if (!GetProperty(context, object, "multisample", &multisample, exception)) return false;
	if (!IsUndefinedOrNull(context, multisample)) {
		JSObjectRef sample_object = ToObject(context, multisample, "multisample", exception);
		if (sample_object == nullptr) return false;
		if (!ReadOptionalUint32Property(
				context, sample_object, "count", &descriptor->sample_count, exception) ||
			!ReadOptionalUint32Property(
				context, sample_object, "mask", &descriptor->sample_mask, exception) ||
			!ReadBoolProperty(
				context, sample_object, "alphaToCoverageEnabled", false,
				&descriptor->alpha_to_coverage, exception)) {
			return false;
		}
	}
	return true;
}

bool ParseComputePipelineDescriptor(
	EventLoop& loop, JSContextRef context, JSValueRef value, ComputePipelineDesc* descriptor,
	JSValueRef* exception) {
	*descriptor = ComputePipelineDesc{};
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "compute pipeline creation needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	JSValueRef layout = nullptr;
	if (!GetProperty(context, object, "layout", &layout, exception)) return false;
	if (!ParsePipelineLayoutChoice(
			context, layout, &descriptor->layout, &descriptor->auto_layout, exception)) {
		return false;
	}
	JSValueRef compute = nullptr;
	if (!GetProperty(context, object, "compute", &compute, exception)) return false;
	if (IsUndefinedOrNull(context, compute)) {
		ThrowTypeError(context, exception, "a compute pipeline needs a compute state");
		return false;
	}
	JSObjectRef compute_object = ToObject(context, compute, "compute", exception);
	if (compute_object == nullptr) return false;
	JSValueRef module = nullptr;
	if (!GetProperty(context, compute_object, "module", &module, exception)) return false;
	if (!ParseShaderModule(context, module, &descriptor->module, exception)) return false;
	if (!ReadPropertyString(
			context, compute_object, "entryPoint", &descriptor->entry_point, exception)) {
		return false;
	}
	JSValueRef constants = nullptr;
	if (!GetProperty(context, compute_object, "constants", &constants, exception)) return false;
	if (!ParseConstants(loop, context, constants, &descriptor->constants, exception)) return false;
	return true;
}

bool ParseShaderModule(
	JSContextRef context, JSValueRef value, std::shared_ptr<ShaderModule>* module,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a shader module");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<ShaderModuleHolder> holder;
	if (!GetHolder(context, object, HolderKind::ShaderModule, &holder, exception)) return false;
	if (!holder->module) {
		ThrowError(context, exception, "the shader module is not active");
		return false;
	}
	*module = holder->module;
	return true;
}

JSObjectRef MakeAdapterObject(
	EventLoop& loop, const std::shared_ptr<Adapter>& adapter, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<AdapterHolder>();
	holder->loop = &loop;
	holder->adapter = adapter;
	JSObjectRef object = MakeObject(
		context, AdapterClass(),
		new ObjectHolder<std::shared_ptr<AdapterHolder>>(HolderKind::Adapter, holder));
	if (object == nullptr) return nullptr;
	std::vector<std::string> features = FeatureStrings(adapter->features());
	JSObjectRef feature_set = MakeStringSet(loop, features, exception);
	if (feature_set == nullptr) return nullptr;
	JSObjectRef limits = MakeLimitsObject(context, adapter->limits(), adapter->compatibility_limits(), exception);
	if (limits == nullptr) return nullptr;
	JSObjectRef info = JSObjectMake(context, nullptr, nullptr);
	if (info == nullptr) {
		ThrowError(context, exception, "cannot create an adapter info object");
		return nullptr;
	}
	const AdapterInfoData& data = adapter->info();
	if (!SetStringProperty(context, info, "vendor", data.vendor, exception) ||
		!SetStringProperty(context, info, "architecture", data.architecture, exception) ||
		!SetStringProperty(context, info, "device", data.device, exception) ||
		!SetStringProperty(context, info, "description", data.description, exception)) {
		return nullptr;
	}
	if (!SetJsProperty(context, object, "features", feature_set, exception) ||
		!SetJsProperty(context, object, "limits", limits, exception) ||
		!SetJsProperty(context, object, "info", info, exception) ||
		!SetJsProperty(
			context, object, "isFallbackAdapter", JSValueMakeBoolean(context, false), exception)) {
		return nullptr;
	}
	return object;
}

JSObjectRef MakeQueueObject(
	EventLoop& loop, const std::shared_ptr<Device>& device, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<QueueHolder>();
	holder->loop = &loop;
	holder->device = device;
	JSObjectRef object = MakeObject(
		context, QueueClass(),
		new ObjectHolder<std::shared_ptr<QueueHolder>>(HolderKind::Queue, holder));
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create a queue object");
		return nullptr;
	}
	return object;
}

JSObjectRef MakeCanvasContextObject(
	EventLoop& loop, const std::shared_ptr<CanvasContext>& context, JSValueRef* exception) {
	JSContextRef ctx = loop.context();
	auto holder = std::make_shared<CanvasContextHolder>();
	holder->loop = &loop;
	holder->context = context;
	JSObjectRef object = MakeObject(
		ctx, CanvasContextClass(),
		new ObjectHolder<std::shared_ptr<CanvasContextHolder>>(
			HolderKind::CanvasContext, holder));
	if (object == nullptr) {
		ThrowError(ctx, exception, "cannot create a canvas context object");
		return nullptr;
	}
	return object;
}

void SettleLost(
	EventLoop& loop, const std::shared_ptr<LostPromise>& lost, WGPUDeviceLostReason reason,
	const std::string& message, bool read_old) {
	if (!lost || lost->settled) return;
	lost->settled = true;
	JSContextRef context = loop.context();
	const std::string reason_name = ReasonName(reason);
	const std::string text = message.empty()
		? (reason == WGPUDeviceLostReason_Destroyed ? std::string("Device was destroyed.")
													: std::string("Device was lost."))
		: message;
	JSObjectRef info = nullptr;
	JSValueRef args[3] = {
		MakeJsStringValue(context, text.data(), text.size()),
		MakeJsStringValue(context, reason_name.data(), reason_name.size()),
		JSValueMakeBoolean(context, read_old)};
	JSValueRef failure = nullptr;
	JSValueRef created = loop.CallHelper("makeGpuDeviceLostInfo", 3, args, &failure);
	if (created != nullptr && failure == nullptr && JSValueIsObject(context, created)) {
		info = JSValueToObject(context, created, nullptr);
	} else {
		info = JSObjectMake(context, nullptr, nullptr);
		if (info != nullptr) {
			JSValueRef ignored = nullptr;
			SetStringProperty(context, info, "reason", reason_name, &ignored);
			SetStringProperty(context, info, "message", text, &ignored);
			JSObjectSetProperty(context, info, MakeJsString("readOldPieces", 13),
				JSValueMakeBoolean(context, read_old), kJSPropertyAttributeNone, &ignored);
		}
	}
	JSValueRef value = info != nullptr ? info : JSValueMakeUndefined(context);
	JSValueRef exception = nullptr;
	JSObjectCallAsFunction(context, lost->resolve, nullptr, 1, &value, &exception);
	if (exception != nullptr) loop.ReportException(context, exception, "device lost promise");
	loop.UnprotectTracked(lost->resolve);
	loop.UnprotectTracked(lost->reject);
	lost->resolve = nullptr;
	lost->reject = nullptr;
}

DeviceHolder::~DeviceHolder() {
	if (on_uncaptured_error != nullptr && loop != nullptr) {
		loop->UnprotectTracked(on_uncaptured_error);
		on_uncaptured_error = nullptr;
	}
}

JSObjectRef MakeDeviceObject(
	EventLoop& loop, const std::shared_ptr<Device>& device, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise =
		JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
	if (promise == nullptr || resolve == nullptr || reject == nullptr ||
		(exception != nullptr && *exception != nullptr)) {
		if (exception != nullptr && *exception == nullptr) {
			ThrowError(context, exception, "cannot create the device lost promise");
		}
		return nullptr;
	}
	auto lost = std::make_shared<LostPromise>();
	lost->loop = &loop;
	lost->resolve = resolve;
	lost->reject = reject;
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	auto holder = std::make_shared<DeviceHolder>();
	holder->loop = &loop;
	holder->device = device;
	holder->lost = lost;
	JSObjectRef object = MakeObject(
		context, DeviceClass(),
		new ObjectHolder<std::shared_ptr<DeviceHolder>>(HolderKind::Device, holder));
	if (object == nullptr) return nullptr;

	std::weak_ptr<DeviceHolder> weak_holder = holder;
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	device->SetLostHandler(
		[weak_holder, weak_loop](WGPUDeviceLostReason reason, const std::string& message, bool read_old) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([weak_holder, reason, message, read_old] {
				std::shared_ptr<DeviceHolder> alive = weak_holder.lock();
				if (!alive || !alive->loop) return;
				SettleLost(*alive->loop, alive->lost, reason, message, read_old);
			});
		});
	device->SetErrorHandler(
		[weak_holder, weak_loop](WGPUErrorType type, const std::string& message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([weak_holder, type, message] {
				std::shared_ptr<DeviceHolder> alive = weak_holder.lock();
				if (!alive || !alive->loop || alive->on_uncaptured_error == nullptr) return;
				JSContextRef ctx = alive->loop->context();
				JSObjectRef error = MakeGpuError(ctx, type, message);
				if (error == nullptr) return;
				JSValueRef error_value = error;
				JSValueRef event_failure = nullptr;
				JSValueRef created_event = alive->loop->CallHelper(
					"makeGpuUncapturedErrorEvent", 1, &error_value, &event_failure);
				JSObjectRef event = nullptr;
				if (created_event != nullptr && event_failure == nullptr &&
					JSValueIsObject(ctx, created_event)) {
					event = JSValueToObject(ctx, created_event, nullptr);
				}
				if (event == nullptr) {
					event = JSObjectMake(ctx, nullptr, nullptr);
					if (event == nullptr) return;
					JSValueRef ignored = nullptr;
					SetJsProperty(ctx, event, "error", error, &ignored);
				}
				JSValueRef argument = event;
				JSValueRef failure = nullptr;
				JSObjectCallAsFunction(
					ctx, alive->on_uncaptured_error, nullptr, 1, &argument, &failure);
				if (failure != nullptr) {
					alive->loop->ReportException(ctx, failure, "device uncapturederror handler");
				}
			});
		});

	JSObjectRef queue = MakeQueueObject(loop, device, exception);
	if (queue == nullptr) return nullptr;
	JSObjectRef features =
		MakeStringSet(loop, FeatureStrings(device->features()), exception);
	if (features == nullptr) return nullptr;
	JSObjectRef limits = MakeLimitsObject(context, device->limits(), device->compatibility_limits(), exception);
	if (limits == nullptr) return nullptr;
	if (!SetJsProperty(context, object, "queue", queue, exception) ||
		!SetJsProperty(context, object, "features", features, exception) ||
		!SetJsProperty(context, object, "limits", limits, exception) ||
		!SetJsProperty(context, object, "lost", promise, exception)) {
		return nullptr;
	}
	return object;
}

JSObjectRef MakeBufferObject(
	EventLoop& loop, const std::shared_ptr<Buffer>& buffer, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<BufferHolder>();
	holder->loop = &loop;
	holder->buffer = buffer;
	JSObjectRef object = MakeObject(
		context, BufferClass(),
		new ObjectHolder<std::shared_ptr<BufferHolder>>(HolderKind::Buffer, holder));
	if (object == nullptr) return nullptr;
	if (!SetNumberProperty(context, object, "size", static_cast<double>(buffer->size()), exception) ||
		!SetNumberProperty(context, object, "usage", static_cast<double>(buffer->usage()), exception) ||
		!SetStringProperty(context, object, "label", buffer->label(), exception)) {
		return nullptr;
	}
	return object;
}

JSObjectRef MakeTextureObject(
	EventLoop& loop, const std::shared_ptr<Texture>& texture, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<TextureHolder>();
	holder->loop = &loop;
	holder->texture = texture;
	JSObjectRef object = MakeObject(
		context, TextureClass(),
		new ObjectHolder<std::shared_ptr<TextureHolder>>(HolderKind::Texture, holder));
	if (object == nullptr) return nullptr;
	const char* format = TextureFormatString(texture->format());
	const char* dimension = TextureDimensionString(texture->dimension());
	if (!SetNumberProperty(context, object, "width", texture->width(), exception) ||
		!SetNumberProperty(context, object, "height", texture->height(), exception) ||
		!SetNumberProperty(
			context, object, "depthOrArrayLayers", texture->depth_or_array_layers(), exception) ||
		!SetStringProperty(context, object, "format", format != nullptr ? format : "", exception) ||
		!SetNumberProperty(context, object, "usage", static_cast<double>(texture->usage()), exception) ||
		!SetNumberProperty(context, object, "sampleCount", texture->sample_count(), exception) ||
		!SetNumberProperty(context, object, "mipLevelCount", texture->mip_level_count(), exception) ||
		!SetStringProperty(
			context, object, "dimension", dimension != nullptr ? dimension : "2d", exception) ||
		!SetStringProperty(context, object, "label", texture->label(), exception)) {
		return nullptr;
	}
	return object;
}

JSObjectRef MakeTextureViewObject(
	EventLoop& loop, const std::shared_ptr<TextureView>& view, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<TextureViewHolder>();
	holder->loop = &loop;
	holder->view = view;
	JSObjectRef object = MakeObject(
		context, TextureViewClass(),
		new ObjectHolder<std::shared_ptr<TextureViewHolder>>(HolderKind::TextureView, holder));
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create a texture view object");
		return nullptr;
	}
	return object;
}

JSObjectRef MakeQuerySetObject(
	EventLoop& loop, const std::shared_ptr<QuerySet>& query_set, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<QuerySetHolder>();
	holder->loop = &loop;
	holder->query_set = query_set;
	JSObjectRef object = MakeObject(
		context, QuerySetClass(),
		new ObjectHolder<std::shared_ptr<QuerySetHolder>>(HolderKind::QuerySet, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", query_set->label(), exception) ||
		!SetStringProperty(
			context, object, "type",
			query_set->type() == WGPUQueryType_Timestamp ? "timestamp" : "occlusion", exception) ||
		!SetNumberProperty(context, object, "count", query_set->count(), exception)) {
		return nullptr;
	}
	return object;
}

JSObjectRef MakeShaderModuleObject(
	EventLoop& loop, const std::shared_ptr<ShaderModule>& module, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<ShaderModuleHolder>();
	holder->loop = &loop;
	holder->module = module;
	JSObjectRef object = MakeObject(
		context, ShaderModuleClass(),
		new ObjectHolder<std::shared_ptr<ShaderModuleHolder>>(HolderKind::ShaderModule, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", module->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeRenderPipelineObject(
	EventLoop& loop, const std::shared_ptr<RenderPipeline>& pipeline, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<RenderPipelineHolder>();
	holder->loop = &loop;
	holder->pipeline = pipeline;
	JSObjectRef object = MakeObject(
		context, RenderPipelineClass(),
		new ObjectHolder<std::shared_ptr<RenderPipelineHolder>>(HolderKind::RenderPipeline, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", pipeline->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeBindGroupLayoutObject(
	EventLoop& loop, const std::shared_ptr<BindGroupLayout>& layout, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef object = MakeObject(
		context, BindGroupLayoutClass(),
		new ObjectHolder<std::shared_ptr<BindGroupLayout>>(HolderKind::BindGroupLayout, layout));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", layout->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakePipelineLayoutObject(
	EventLoop& loop, const std::shared_ptr<PipelineLayout>& layout, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef object = MakeObject(
		context, PipelineLayoutClass(),
		new ObjectHolder<std::shared_ptr<PipelineLayout>>(HolderKind::PipelineLayout, layout));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", layout->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeSamplerObject(
	EventLoop& loop, const std::shared_ptr<Sampler>& sampler, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef object = MakeObject(
		context, SamplerClass(),
		new ObjectHolder<std::shared_ptr<Sampler>>(HolderKind::Sampler, sampler));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", sampler->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeBindGroupObject(
	EventLoop& loop, const std::shared_ptr<BindGroup>& group, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef object = MakeObject(
		context, BindGroupClass(),
		new ObjectHolder<std::shared_ptr<BindGroup>>(HolderKind::BindGroup, group));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", group->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeComputePipelineObject(
	EventLoop& loop, const std::shared_ptr<ComputePipeline>& pipeline, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<ComputePipelineHolder>();
	holder->loop = &loop;
	holder->pipeline = pipeline;
	JSObjectRef object = MakeObject(
		context, ComputePipelineClass(),
		new ObjectHolder<std::shared_ptr<ComputePipelineHolder>>(
			HolderKind::ComputePipeline, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", pipeline->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeCommandEncoderObject(
	EventLoop& loop, const std::shared_ptr<CommandEncoder>& encoder, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<CommandEncoderHolder>();
	holder->loop = &loop;
	holder->encoder = encoder;
	JSObjectRef object = MakeObject(
		context, CommandEncoderClass(),
		new ObjectHolder<std::shared_ptr<CommandEncoderHolder>>(
			HolderKind::CommandEncoder, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", encoder->label(), exception)) return nullptr;
	return object;
}

JSObjectRef MakeCommandBufferObject(
	EventLoop& loop, const std::shared_ptr<CommandBuffer>& buffer, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef object = MakeObject(
		context, CommandBufferClass(),
		new ObjectHolder<std::shared_ptr<CommandBuffer>>(HolderKind::CommandBuffer, buffer));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", "", exception)) return nullptr;
	return object;
}

JSObjectRef MakeRenderPassEncoderObject(
	EventLoop& loop, const std::shared_ptr<RenderPassEncoder>& pass, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<RenderPassEncoderHolder>();
	holder->loop = &loop;
	holder->pass = pass;
	JSObjectRef object = MakeObject(
		context, RenderPassEncoderClass(),
		new ObjectHolder<std::shared_ptr<RenderPassEncoderHolder>>(
			HolderKind::RenderPassEncoder, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", "", exception)) return nullptr;
	return object;
}

JSObjectRef MakeComputePassEncoderObject(
	EventLoop& loop, const std::shared_ptr<ComputePassEncoder>& pass, JSValueRef* exception) {
	JSContextRef context = loop.context();
	auto holder = std::make_shared<ComputePassEncoderHolder>();
	holder->loop = &loop;
	holder->pass = pass;
	JSObjectRef object = MakeObject(
		context, ComputePassEncoderClass(),
		new ObjectHolder<std::shared_ptr<ComputePassEncoderHolder>>(
			HolderKind::ComputePassEncoder, holder));
	if (object == nullptr) return nullptr;
	if (!SetStringProperty(context, object, "label", "", exception)) return nullptr;
	return object;
}

bool ReadRenderPipelineObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<RenderPipeline>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPURenderPipeline");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<RenderPipelineHolder> holder;
	if (!GetHolder(context, object, HolderKind::RenderPipeline, &holder, exception)) return false;
	if (!holder->pipeline) {
		ThrowError(context, exception, "the render pipeline is not active");
		return false;
	}
	*out = holder->pipeline;
	return true;
}

bool ReadComputePipelineObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<ComputePipeline>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUComputePipeline");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	std::shared_ptr<ComputePipelineHolder> holder;
	if (!GetHolder(context, object, HolderKind::ComputePipeline, &holder, exception)) return false;
	if (!holder->pipeline) {
		ThrowError(context, exception, "the compute pipeline is not active");
		return false;
	}
	*out = holder->pipeline;
	return true;
}

bool ReadBindGroupObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<BindGroup>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUBindGroup");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!GetHolder(context, object, HolderKind::BindGroup, out, exception)) return false;
	if (!*out) {
		ThrowError(context, exception, "the bind group is not active");
		return false;
	}
	return true;
}

bool ReadCommandBufferObject(
	JSContextRef context, JSValueRef value, std::shared_ptr<CommandBuffer>* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUCommandBuffer");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!GetHolder(context, object, HolderKind::CommandBuffer, out, exception)) return false;
	if (!*out) {
		ThrowError(context, exception, "the command buffer is not active");
		return false;
	}
	return true;
}

JSValueRef GpuRequestAdapter(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->bridge || !holder->loop) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	auto reject_failure = [&](JSValueRef failure) {
		RejectPromiseType(
			loop, promise,
			failure != nullptr ? JsExceptionText(context, failure)
							   : std::string("invalid adapter options"));
		return promise->promise;
	};
	AdapterOptions options;
	JSValueRef value = Arg(context, argc, argv, 0);
	if (!IsUndefinedOrNull(context, value)) {
		JSValueRef failure = nullptr;
		JSObjectRef object = ToObject(context, value, "adapter options", &failure);
		if (object == nullptr) return reject_failure(failure);
		JSValueRef feature_level = nullptr;
		if (!GetProperty(context, object, "featureLevel", &feature_level, &failure)) {
			return reject_failure(failure);
		}
		if (!IsUndefinedOrNull(context, feature_level)) {
			std::string name;
			if (!ReadString(context, feature_level, &name, &failure)) {
				return reject_failure(failure);
			}
			if (name == "compatibility") options.feature_level = WGPUFeatureLevel_Compatibility;
			else if (name == "core") options.feature_level = WGPUFeatureLevel_Core;
			else {
				SettlePromise(loop, promise, true, JSValueMakeNull(context));
				return promise->promise;
			}
		}
		JSValueRef power = nullptr;
		if (!GetProperty(context, object, "powerPreference", &power, &failure)) {
			return reject_failure(failure);
		}
		if (!IsUndefinedOrNull(context, power)) {
			std::string name;
			if (!ReadString(context, power, &name, &failure)) {
				return reject_failure(failure);
			}
			if (name == "low-power") options.power_preference = WGPUPowerPreference_LowPower;
			else if (name == "high-performance") {
				options.power_preference = WGPUPowerPreference_HighPerformance;
			} else {
				return reject_failure(nullptr);
			}
		}
	}
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	std::weak_ptr<Bridge> weak_bridge = holder->bridge;
	holder->bridge->RequestAdapter(
		options, [weak_loop, weak_bridge, promise](
					 std::shared_ptr<Adapter> adapter, std::string error) {
			// The script gets null whatever the reason, as on the web, so only the log holds it.
			if (std::shared_ptr<Bridge> bridge = adapter ? nullptr : weak_bridge.lock()) {
				if (!bridge->handedOff()) {
					const std::string line =
						"WebGPU: no adapter: " + (error.empty() ? "no reason given" : error);
					bridge->platform().Log(line.data(), line.size());
				}
			}
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, adapter, error] {
				if (adapter) {
					JSContextRef ctx = target->context();
					JSValueRef failure = nullptr;
					JSObjectRef object = MakeAdapterObject(*target, adapter, &failure);
					if (object == nullptr) {
						RejectPromiseType(
							*target, promise,
							failure != nullptr ? JsExceptionText(ctx, failure)
											   : std::string("cannot make an adapter object"));
						return;
					}
					SettlePromise(*target, promise, true, object);
				} else {
					SettlePromise(*target, promise, true, JSValueMakeNull(target->context()));
				}
			});
		});
	return promise->promise;
}
JSValueRef GpuGetPreferredCanvasFormat(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	const char* format = "rgba8unorm";
	return MakeJsStringValue(context, format, std::strlen(format));
}

JSValueRef GpuPresentStats(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->bridge) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the presentation stats object");
		return JSValueMakeUndefined(context);
	}
	if (!SetNumberProperty(
			context, result, "frames",
			static_cast<double>(holder->bridge->canvas_present_frames()), exception) ||
		!SetNumberProperty(
			context, result, "surfacePresents",
			static_cast<double>(holder->bridge->canvas_surface_present_calls()), exception) ||
		!SetNumberProperty(
			context, result, "surfacePresentFailures",
			static_cast<double>(holder->bridge->canvas_surface_present_failures()), exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

// Counts the background pipeline builds of every device: those that the library holds, and those that
// wait for their turn.
JSValueRef GpuBuildStats(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t, const JSValueRef[],
	JSValueRef* exception) {
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	size_t running = 0;
	size_t waiting = 0;
	if (holder->bridge) {
		for (const std::shared_ptr<Device>& device : holder->bridge->LiveDevices()) {
			running += device->builds().running();
			waiting += device->builds().waiting();
		}
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the build stats object");
		return JSValueMakeUndefined(context);
	}
	SetNumberProperty(context, result, "running", static_cast<double>(running), exception);
	SetNumberProperty(context, result, "waiting", static_cast<double>(waiting), exception);
	return result;
}

JSValueRef GpuSetPresentAfterWork(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->bridge) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	const bool enabled = argc > 0 && JSValueToBoolean(context, argv[0]);
	holder->bridge->SetPresentAfterWork(enabled);
	return JSValueMakeUndefined(context);
}

JSValueRef GpuSetReplayProfile(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->bridge) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	const bool enabled = argc > 0 && JSValueToBoolean(context, argv[0]);
	holder->bridge->SetReplayProfile(enabled);
	return JSValueMakeUndefined(context);
}

JSValueRef GpuReplayProfile(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Gpu, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->bridge) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	const Bridge::ReplayProfileStats stats = holder->bridge->ReplayProfile();
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the replay profile object");
		return JSValueMakeUndefined(context);
	}
	if (!SetNumberProperty(
			context, result, "submitCalls", static_cast<double>(stats.submit_calls), exception) ||
		!SetNumberProperty(context, result, "submitMs", stats.submit_ms, exception) ||
		!SetNumberProperty(
			context, result, "presentCalls", static_cast<double>(stats.present_calls), exception) ||
		!SetNumberProperty(context, result, "presentMs", stats.present_ms, exception) ||
		!SetNumberProperty(
			context, result, "processEventsCalls",
			static_cast<double>(stats.process_events_calls), exception) ||
		!SetNumberProperty(
			context, result, "processEventsMs", stats.process_events_ms, exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

JSValueRef AdapterRequestDevice(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<AdapterHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Adapter, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->adapter || !holder->loop) {
		ThrowError(context, exception, "the adapter is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	DeviceRequestOptions options;
	JSValueRef failure = nullptr;
	if (!ParseDeviceOptions(loop, Arg(context, argc, argv, 0), &options, &failure)) {
		RejectPromiseType(
			loop, promise,
			failure != nullptr ? JsExceptionText(context, failure)
							   : std::string("invalid device descriptor"));
		return promise->promise;
	}
	for (WGPUFeatureName feature : options.required_features) {
		if (!holder->adapter->HasFeature(feature)) {
			const char* name = FeatureNameString(feature);
			RejectPromiseType(
				loop, promise,
				std::string("the adapter does not support the feature ") +
					(name != nullptr ? name : ""));
			return promise->promise;
		}
	}
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	holder->adapter->RequestDevice(
		options, [weak_loop, promise](
					 std::shared_ptr<Device> device, std::string error) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, device, error] {
				if (device) {
					JSValueRef failure = nullptr;
					JSObjectRef object = MakeDeviceObject(*target, device, &failure);
					if (object == nullptr) {
						RejectPromiseType(
							*target, promise,
							failure != nullptr ? JsExceptionText(target->context(), failure)
											   : std::string("cannot make a device object"));
						return;
					}
					SettlePromise(*target, promise, true, object);
				} else {
					RejectPromise(
						*target, promise,
						error.empty() ? std::string("WebGPU adapter returned no device") : error);
				}
			});
		});
	return promise->promise;
}

JSValueRef GetDeviceOnUncapturedError(
	JSContextRef context, JSObjectRef object, JSStringRef, JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	return holder->on_uncaptured_error != nullptr ? holder->on_uncaptured_error
												   : JSValueMakeNull(context);
}

bool SetDeviceOnUncapturedError(
	JSContextRef context, JSObjectRef object, JSStringRef, JSValueRef value,
	JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, object, HolderKind::Device, &holder, exception)) return false;
	EventLoop* loop = holder->loop;
	if (IsUndefinedOrNull(context, value)) {
		if (holder->on_uncaptured_error != nullptr && loop != nullptr) {
			loop->UnprotectTracked(holder->on_uncaptured_error);
		}
		holder->on_uncaptured_error = nullptr;
		return true;
	}
	if (!JSValueIsObject(context, value) ||
		!JSObjectIsFunction(context, JSValueToObject(context, value, exception))) {
		ThrowTypeError(context, exception, "onuncapturederror must be a function or null");
		return false;
	}
	JSObjectRef callback = JSValueToObject(context, value, exception);
	if (callback == nullptr) return false;
	if (holder->on_uncaptured_error != nullptr && loop != nullptr) {
		loop->UnprotectTracked(holder->on_uncaptured_error);
	}
	holder->on_uncaptured_error = callback;
	if (loop != nullptr) loop->ProtectTracked(callback);
	return true;
}

JSValueRef DeviceCreateBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	BufferDescriptor descriptor;
	if (!ParseBufferDescriptor(context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto buffer = holder->device->CreateBuffer(descriptor, &error);
	if (!buffer) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeBufferObject(*holder->loop, buffer, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	TextureDescriptor descriptor;
	if (!ParseTextureDescriptor(context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto texture = holder->device->CreateTexture(descriptor, &error);
	if (!texture) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeTextureObject(*holder->loop, texture, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateShaderModule(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = ToObject(context, Arg(context, argc, argv, 0), "shader module", exception);
	if (object == nullptr) return JSValueMakeUndefined(context);
	std::string label;
	if (!ReadPropertyString(context, object, "label", &label, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef code = nullptr;
	if (!GetProperty(context, object, "code", &code, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string source;
	if (IsUndefinedOrNull(context, code) || !ReadString(context, code, &source, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "shader module code is required");
		}
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto module = holder->device->CreateShaderModule(label, source, &error);
	if (!module) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = MakeShaderModuleObject(*holder->loop, module, exception);
	return result != nullptr ? result : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateRenderPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	RenderPipelineDesc descriptor;
	if (!ParseRenderPipelineDescriptor(
			*holder->loop, context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto pipeline = holder->device->CreateRenderPipeline(descriptor, &error);
	if (!pipeline) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeRenderPipelineObject(*holder->loop, pipeline, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateRenderPipelineAsync(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	RenderPipelineDesc descriptor;
	JSValueRef failure = nullptr;
	if (!ParseRenderPipelineDescriptor(
			loop, context, Arg(context, argc, argv, 0), &descriptor, &failure)) {
		RejectPromiseType(
			loop, promise,
			failure != nullptr ? JsExceptionText(context, failure)
							   : std::string("invalid render pipeline descriptor"));
		return promise->promise;
	}
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	holder->device->CreateRenderPipelineAsync(
		descriptor,
		[weak_loop, promise](
			std::shared_ptr<RenderPipeline> pipeline, WGPUCreatePipelineAsyncStatus status,
			std::string error) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, pipeline, status, error] {
				if (pipeline) {
					JSValueRef failure = nullptr;
					JSObjectRef object =
						MakeRenderPipelineObject(*target, pipeline, &failure);
					if (object == nullptr) {
						RejectPromiseType(
							*target, promise,
							failure != nullptr
								? JsExceptionText(target->context(), failure)
								: std::string("cannot make a pipeline object"));
						return;
					}
					SettlePromise(*target, promise, true, object);
				} else if (status == WGPUCreatePipelineAsyncStatus_ValidationError ||
						   status == WGPUCreatePipelineAsyncStatus_InternalError) {
					JSObjectRef failure = MakePipelineError(
						target->context(), status,
						error.empty() ? std::string("the render pipeline failed") : error);
					JSValueRef value = failure != nullptr
						? failure
						: ErrorValue(
							  target->context(),
							  error.empty() ? std::string("the render pipeline failed") : error);
					SettlePromise(*target, promise, false, value);
				} else {
					RejectPromise(
						*target, promise,
						error.empty() ? std::string("the render pipeline failed") : error);
				}
			});
		});
	return promise->promise;
}

JSValueRef DeviceDestroy(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->device) holder->device->Destroy();
	return JSValueMakeUndefined(context);
}

JSValueRef BufferMapAsync(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<BufferHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Buffer, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->buffer || !holder->loop) {
		ThrowError(context, exception, "the buffer is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	WGPUMapMode mode = WGPUMapMode_Read;
	JSValueRef failure = nullptr;
	if (!ParseMapMode(context, Arg(context, argc, argv, 0), &mode, &failure)) {
		RejectPromiseType(
			loop, promise,
			failure != nullptr ? JsExceptionText(context, failure)
							   : std::string("invalid map mode"));
		return promise->promise;
	}
	uint64_t offset = 0;
	uint64_t size = holder->buffer->size();
	JSValueRef offset_value = Arg(context, argc, argv, 1);
	JSValueRef size_value = Arg(context, argc, argv, 2);
	if (!IsUndefinedOrNull(context, offset_value)) {
		if (!ReadUnsigned(context, offset_value, "map offset", &offset, &failure)) {
			RejectPromiseType(loop, promise, JsExceptionText(context, failure));
			return promise->promise;
		}
	}
	if (IsUndefinedOrNull(context, size_value)) {
		size = offset <= holder->buffer->size() ? holder->buffer->size() - offset : 0;
	} else if (!ReadUnsigned(context, size_value, "map size", &size, &failure)) {
		RejectPromiseType(loop, promise, JsExceptionText(context, failure));
		return promise->promise;
	}
	if (holder->pending_map && !holder->pending_map->settled) {
		RejectPromiseNamed(loop, promise, "the buffer is already mapping", "OperationError");
		return promise->promise;
	}
	auto map_state = std::make_shared<PendingJsBufferMap>();
	map_state->promise = promise;
	holder->pending_map = map_state;
	std::string error;
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	std::weak_ptr<BufferHolder> weak_holder = holder;
	holder->buffer->MapAsync(
		mode, offset, size,
		[weak_loop, weak_holder, map_state](WGPUMapAsyncStatus status, std::string message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, weak_holder, map_state, status, message] {
				if (map_state->settled) return;
				map_state->settled = true;
				std::shared_ptr<BufferHolder> owner = weak_holder.lock();
				if (owner && owner->pending_map == map_state) owner->pending_map.reset();
				if (status == WGPUMapAsyncStatus_Success) {
					SettlePromise(
						*target, map_state->promise, true,
						JSValueMakeUndefined(target->context()));
					return;
				}
				const bool aborted = status == WGPUMapAsyncStatus_Aborted ||
					status == WGPUMapAsyncStatus_CallbackCancelled;
				RejectPromiseNamed(
					*target, map_state->promise,
					message.empty()
						? (aborted ? std::string("the buffer mapping was aborted")
								   : std::string("buffer mapping failed"))
						: message,
					aborted ? "AbortError" : "OperationError");
			});
		},
		&error);
	if (!error.empty()) {
		map_state->settled = true;
		if (holder->pending_map == map_state) holder->pending_map.reset();
		RejectPromiseNamed(loop, promise, error, "OperationError");
	}
	return promise->promise;
}

JSValueRef BufferGetMappedRange(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<BufferHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Buffer, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->buffer || !holder->loop) {
		ThrowError(context, exception, "the buffer is not active");
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	uint64_t size = holder->buffer->size();
	if (!IsUndefinedOrNull(context, Arg(context, argc, argv, 0))) {
		if (!ReadUnsigned(
				context, Arg(context, argc, argv, 0), "mapped range offset", &offset, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	if (!IsUndefinedOrNull(context, Arg(context, argc, argv, 1))) {
		if (!ReadUnsigned(
				context, Arg(context, argc, argv, 1), "mapped range size", &size, exception)) {
			return JSValueMakeUndefined(context);
		}
	} else {
		size = offset <= holder->buffer->size() ? holder->buffer->size() - offset : 0;
	}
	std::string error;
	JSObjectRef result = nullptr;
	if (holder->buffer->mapped_for_write()) {
		void* pointer = holder->buffer->MappedRange(offset, size, &error);
		if (pointer == nullptr) {
			ThrowNamedError(
				context, exception, "OperationError",
				error.empty() ? std::string("the mapped range is unavailable") : error);
			return JSValueMakeUndefined(context);
		}
		JSValueRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
			context, pointer, static_cast<size_t>(size),
			[](void*, void*) {}, nullptr, exception);
		if (buffer == nullptr) return JSValueMakeUndefined(context);
		result = JSValueToObject(context, buffer, exception);
	} else {
		const void* pointer = holder->buffer->MappedConstRange(offset, size, &error);
		if (pointer == nullptr) {
			ThrowNamedError(
				context, exception, "OperationError",
				error.empty() ? std::string("the mapped range is unavailable") : error);
			return JSValueMakeUndefined(context);
		}
		JSValueRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
			context, const_cast<void*>(pointer), static_cast<size_t>(size),
			[](void*, void*) {}, nullptr, exception);
		if (buffer == nullptr) return JSValueMakeUndefined(context);
		result = JSValueToObject(context, buffer, exception);
	}
	if (result == nullptr) return JSValueMakeUndefined(context);
	holder->loop->ProtectTracked(result);
	holder->mapped_buffers.push_back(result);
	{
		JSValueRef argument = result;
		JSValueRef ignored = nullptr;
		holder->loop->CallHelper("markMappedRange", 1, &argument, &ignored);
	}
	return result;
}

JSValueRef BufferUnmap(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<BufferHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Buffer, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->pending_map && !holder->pending_map->settled) {
		holder->pending_map->settled = true;
		if (holder->loop) {
			RejectPromiseNamed(
				*holder->loop, holder->pending_map->promise,
				"the buffer mapping was aborted", "AbortError");
		}
	}
	holder->pending_map.reset();
	DetachMappedRanges(*holder);
	if (holder->buffer) holder->buffer->Unmap();
	return JSValueMakeUndefined(context);
}

JSValueRef BufferDestroy(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<BufferHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Buffer, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->pending_map && !holder->pending_map->settled) {
		holder->pending_map->settled = true;
		if (holder->loop) {
			RejectPromiseNamed(
				*holder->loop, holder->pending_map->promise,
				"the buffer was destroyed", "AbortError");
		}
	}
	holder->pending_map.reset();
	DetachMappedRanges(*holder);
	if (holder->buffer) holder->buffer->Destroy();
	return JSValueMakeUndefined(context);
}

JSValueRef TextureCreateView(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<TextureHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Texture, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->texture || !holder->loop) {
		ThrowError(context, exception, "the texture is not active");
		return JSValueMakeUndefined(context);
	}
	TextureViewDescriptor descriptor;
	if (!ParseTextureViewDescriptor(
			context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto view = holder->texture->CreateView(descriptor, &error);
	if (!view) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeTextureViewObject(*holder->loop, view, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef TextureDestroy(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<TextureHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Texture, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->texture) holder->texture->Destroy();
	return JSValueMakeUndefined(context);
}

JSValueRef QueueWriteBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	if (argc < 3) {
		ThrowTypeError(context, exception, "writeBuffer needs a buffer, offset and data");
		return JSValueMakeUndefined(context);
	}
	if (!JSValueIsObject(context, argv[0])) {
		ThrowTypeError(context, exception, "writeBuffer needs a GPUBuffer");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef buffer_object = JSValueToObject(context, argv[0], exception);
	if (buffer_object == nullptr) return JSValueMakeUndefined(context);
	std::shared_ptr<BufferHolder> buffer_holder;
	if (!GetHolder(
			context, buffer_object, HolderKind::Buffer, &buffer_holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!buffer_holder->buffer) {
		ThrowError(context, exception, "the buffer is not active");
		return JSValueMakeUndefined(context);
	}
	const std::shared_ptr<Buffer>& buffer = buffer_holder->buffer;
	uint64_t buffer_offset = 0;
	if (!ReadUnsigned(context, argv[1], "buffer offset", &buffer_offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> bytes;
	if (!ReadByteData(*holder->loop, argv[2], &bytes, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t data_offset_units = 0;
	if (argc > 3 && !IsUndefinedOrNull(context, argv[3])) {
		if (!ReadUnsigned(context, argv[3], "data offset", &data_offset_units, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	JSValueRef unit_value =
		holder->loop->CallHelper("sourceElementSize", 1, &argv[2], exception);
	if (unit_value == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t element_size = 1;
	if (!ReadUnsigned(context, unit_value, "element size", &element_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (element_size == 0) element_size = 1;
	if (data_offset_units > bytes.size() / element_size) {
		ThrowError(context, exception, "the data offset is outside the source data");
		return JSValueMakeUndefined(context);
	}
	const uint64_t data_offset = data_offset_units * element_size;
	const uint64_t available = bytes.size() - data_offset;
	uint64_t size = available;
	if (argc > 4 && !IsUndefinedOrNull(context, argv[4])) {
		uint64_t size_units = 0;
		if (!ReadUnsigned(context, argv[4], "write size", &size_units, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (size_units > available / element_size) {
			ThrowError(context, exception, "the write size is outside the source data");
			return JSValueMakeUndefined(context);
		}
		size = size_units * element_size;
	}
	std::string error;
	holder->device->WriteBuffer(
		buffer, buffer_offset, bytes.data() + data_offset, static_cast<size_t>(size), &error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef CanvasFactoryCall(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<GpuHolder> holder;
	if (!GetHolder(context, function, HolderKind::CanvasFactory, &holder, nullptr)) {
		if (!GetHolder(context, this_object, HolderKind::CanvasFactory, &holder, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	if (!holder->bridge || !holder->loop) {
		ThrowError(context, exception, "the WebGPU bridge is not active");
		return JSValueMakeUndefined(context);
	}
	auto canvas = std::make_shared<CanvasContext>(holder->bridge);
	JSObjectRef object = MakeCanvasContextObject(*holder->loop, canvas, exception);
	if (object == nullptr) return JSValueMakeUndefined(context);
	return object;
}

JSValueRef CanvasConfigure(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context || !holder->loop) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef descriptor =
		ToObject(context, Arg(context, argc, argv, 0), "canvas configuration", exception);
	if (descriptor == nullptr) return JSValueMakeUndefined(context);
	JSValueRef device_value = nullptr;
	if (!GetProperty(context, descriptor, "device", &device_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (device_value == nullptr || !JSValueIsObject(context, device_value)) {
		ThrowTypeError(context, exception, "canvas configure needs a GPUDevice");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef device_object = JSValueToObject(context, device_value, exception);
	if (device_object == nullptr) return JSValueMakeUndefined(context);
	std::shared_ptr<DeviceHolder> device_holder;
	if (!GetHolder(context, device_object, HolderKind::Device, &device_holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!device_holder->device) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	JSValueRef format_value = nullptr;
	if (!GetProperty(context, descriptor, "format", &format_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string format_name;
	if (IsUndefinedOrNull(context, format_value) ||
		!ReadString(context, format_value, &format_name, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "canvas configure needs a format");
		}
		return JSValueMakeUndefined(context);
	}
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!TextureFormatFromString(format_name, &format)) {
		ThrowTypeError(context, exception, "unknown canvas format " + format_name);
		return JSValueMakeUndefined(context);
	}
	AlphaMode alpha_mode = AlphaMode::Opaque;
	JSValueRef alpha_value = nullptr;
	if (!GetProperty(context, descriptor, "alphaMode", &alpha_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, alpha_value)) {
		std::string alpha_name;
		if (!ReadString(context, alpha_value, &alpha_name, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (alpha_name == "opaque") alpha_mode = AlphaMode::Opaque;
		else if (alpha_name == "premultiplied") alpha_mode = AlphaMode::Premultiplied;
		else {
			ThrowTypeError(context, exception, "unknown canvas alphaMode " + alpha_name);
			return JSValueMakeUndefined(context);
		}
	}
	WGPUTextureUsage usage = WGPUTextureUsage_RenderAttachment;
	JSValueRef usage_value = nullptr;
	if (!GetProperty(context, descriptor, "usage", &usage_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, usage_value)) {
		uint32_t raw_usage = 0;
		if (!ReadUint32(context, usage_value, "canvas usage", &raw_usage, exception)) {
			return JSValueMakeUndefined(context);
		}
		usage = static_cast<WGPUTextureUsage>(raw_usage);
	}
	std::vector<WGPUTextureFormat> view_formats;
	JSValueRef view_formats_value = nullptr;
	if (!GetProperty(context, descriptor, "viewFormats", &view_formats_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, view_formats_value)) {
		std::vector<JSValueRef> items;
		if (!ReadArrayItems(context, view_formats_value, "canvas viewFormats", &items, exception)) {
			return JSValueMakeUndefined(context);
		}
		for (JSValueRef item : items) {
			std::string view_name;
			if (!ReadString(context, item, &view_name, exception)) {
				ThrowTypeError(context, exception, "canvas viewFormats entries must be strings");
				return JSValueMakeUndefined(context);
			}
			WGPUTextureFormat view_format = WGPUTextureFormat_Undefined;
			if (!TextureFormatFromString(view_name, &view_format)) {
				ThrowTypeError(context, exception, "unknown canvas view format " + view_name);
				return JSValueMakeUndefined(context);
			}
			view_formats.push_back(view_format);
		}
	}
	JSValueRef color_space_value = nullptr;
	if (!GetProperty(context, descriptor, "colorSpace", &color_space_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, color_space_value)) {
		std::string color_space;
		if (!ReadString(context, color_space_value, &color_space, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (color_space != "srgb") {
			ThrowTypeError(
				context, exception,
				"canvas colorSpace " + color_space + " is not supported; only srgb is supported");
			return JSValueMakeUndefined(context);
		}
	}
	JSValueRef tone_mapping_value = nullptr;
	if (!GetProperty(context, descriptor, "toneMapping", &tone_mapping_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, tone_mapping_value)) {
		ThrowTypeError(context, exception, "canvas toneMapping is not supported");
		return JSValueMakeUndefined(context);
	}
	CanvasConfiguration configuration;
	configuration.device = device_holder->device;
	configuration.width = holder->context->width();
	configuration.height = holder->context->height();
	configuration.format = format;
	configuration.alpha_mode = alpha_mode;
	configuration.usage = usage;
	configuration.view_formats = std::move(view_formats);
	std::string error;
	if (!holder->context->Configure(configuration, &error)) {
		ThrowTypeError(context, exception,
			error.empty() ? std::string("cannot configure the canvas") : error);
		return JSValueMakeUndefined(context);
	}
	if (holder->device_object != device_object) {
		if (holder->device_object != nullptr) holder->loop->UnprotectTracked(holder->device_object);
		holder->device_object = device_object;
		holder->loop->ProtectTracked(holder->device_object);
	}
	ClearCanvasTextureCache(*holder);
	return JSValueMakeUndefined(context);
}

JSValueRef CanvasUnconfigure(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->context) holder->context->Unconfigure();
	ClearCanvasTextureCache(*holder);
	if (holder->device_object != nullptr) {
		if (holder->loop != nullptr) holder->loop->UnprotectTracked(holder->device_object);
		holder->device_object = nullptr;
	}
	return JSValueMakeUndefined(context);
}

JSValueRef CanvasGetCurrentTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context || !holder->loop) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto texture = holder->context->GetCurrentTexture(&error);
	if (!texture) {
		ThrowError(context, exception,
			error.empty() ? std::string("the canvas has no current texture") : error);
		return JSValueMakeUndefined(context);
	}
	const uint64_t generation = holder->context->texture_generation();
	if (holder->current_texture != nullptr && holder->current_texture_generation == generation) {
		return holder->current_texture;
	}
	ClearCanvasTextureCache(*holder);
	JSObjectRef object = MakeTextureObject(*holder->loop, texture, exception);
	if (object == nullptr) return JSValueMakeUndefined(context);
	holder->loop->ProtectTracked(object);
	holder->current_texture = object;
	holder->current_texture_generation = generation;
	return object;
}

JSValueRef CanvasResize(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context || !holder->loop) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	uint32_t width = 0;
	uint32_t height = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "canvas width", &width, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 1), "canvas height", &height, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->context->Resize(width, height, &error)) {
		ThrowError(context, exception,
			error.empty() ? std::string("cannot resize the canvas") : error);
		return JSValueMakeUndefined(context);
	}
	if (holder->current_texture != nullptr &&
		holder->current_texture_generation != holder->context->texture_generation()) {
		ClearCanvasTextureCache(*holder);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef CanvasSize(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the canvas size object");
		return JSValueMakeUndefined(context);
	}
	if (!SetNumberProperty(
			context, result, "width", static_cast<double>(holder->context->width()), exception) ||
		!SetNumberProperty(
			context, result, "height", static_cast<double>(holder->context->height()), exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

JSValueRef CanvasGetConfiguration(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	if (!holder->context->configured()) return JSValueMakeNull(context);
	const CanvasConfiguration& configuration = holder->context->configuration();
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the canvas configuration object");
		return JSValueMakeUndefined(context);
	}
	if (!SetJsProperty(
			context, result, "device",
			holder->device_object != nullptr ? holder->device_object
											 : JSValueMakeUndefined(context),
			exception)) {
		return JSValueMakeUndefined(context);
	}
	const char* format = TextureFormatString(configuration.format);
	if (!SetStringProperty(context, result, "format", format != nullptr ? format : "", exception) ||
		!SetNumberProperty(context, result, "usage", static_cast<double>(configuration.usage), exception) ||
		!SetStringProperty(
			context, result, "alphaMode",
			configuration.alpha_mode == AlphaMode::Opaque ? "opaque" : "premultiplied",
			exception) ||
		!SetStringProperty(context, result, "colorSpace", "srgb", exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<JSValueRef> view_values;
	view_values.reserve(configuration.view_formats.size());
	for (WGPUTextureFormat view_format : configuration.view_formats) {
		const char* name = TextureFormatString(view_format);
		const std::string text = name != nullptr ? name : "";
		view_values.push_back(MakeJsStringValue(context, text.data(), text.size()));
	}
	JSObjectRef view_array = JSObjectMakeArray(
		context, view_values.size(), view_values.empty() ? nullptr : view_values.data(),
		exception);
	if (view_array == nullptr) return JSValueMakeUndefined(context);
	if (!SetJsProperty(context, result, "viewFormats", view_array, exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

bool ReadOptionalUint32Arg(
	JSContextRef context, size_t argc, const JSValueRef argv[], size_t index,
	uint32_t fallback, const char* label, uint32_t* out, JSValueRef* exception) {
	JSValueRef value = Arg(context, argc, argv, index);
	if (IsUndefinedOrNull(context, value)) {
		*out = fallback;
		return true;
	}
	return ReadUint32(context, value, label, out, exception);
}

bool ReadOptionalNumberArg(
	JSContextRef context, size_t argc, const JSValueRef argv[], size_t index,
	double fallback, double* out, JSValueRef* exception) {
	JSValueRef value = Arg(context, argc, argv, index);
	if (IsUndefinedOrNull(context, value)) {
		*out = fallback;
		return true;
	}
	return ReadNumber(context, value, out, exception);
}

bool ReadOptionalUint64Arg(
	JSContextRef context, size_t argc, const JSValueRef argv[], size_t index,
	const char* label, std::optional<uint64_t>* out, JSValueRef* exception) {
	out->reset();
	JSValueRef value = Arg(context, argc, argv, index);
	if (IsUndefinedOrNull(context, value)) return true;
	uint64_t number = 0;
	if (!ReadUnsigned(context, value, label, &number, exception)) return false;
	*out = number;
	return true;
}

bool ReadDynamicOffsetItem(
	JSContextRef context, JSObjectRef object, uint32_t index, uint32_t* out,
	JSValueRef* exception) {
	JSValueRef item = JSObjectGetPropertyAtIndex(context, object, index, exception);
	if (item == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	return ReadUint32(context, item, "dynamic offset", out, exception);
}

constexpr uint64_t kMaxDynamicOffsets = 1024;

bool ReadDynamicOffsetsLength(
	JSContextRef context, JSObjectRef object, uint64_t* total, JSValueRef* exception) {
	JSValueRef length_value = nullptr;
	if (!GetProperty(context, object, "length", &length_value, exception)) return false;
	return ReadUnsigned(context, length_value, "dynamic offsets length", total, exception);
}

bool ReadDynamicOffsetsRange(
	JSContextRef context, JSValueRef value, uint64_t start, uint64_t count,
	std::vector<uint32_t>* out, JSValueRef* exception) {
	out->clear();
	if (IsUndefinedOrNull(context, value)) {
		if (count == 0) return true;
		ThrowTypeError(context, exception, "dynamic offsets must be an array");
		return false;
	}
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "dynamic offsets must be an array");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (count > kMaxDynamicOffsets) {
		ThrowTypeError(context, exception, "too many dynamic offsets");
		return false;
	}
	uint64_t total = 0;
	if (!ReadDynamicOffsetsLength(context, object, &total, exception)) return false;
	if (start > total || count > total - start) {
		ThrowTypeError(context, exception, "dynamic offsets range is out of bounds");
		return false;
	}
	if (start > std::numeric_limits<uint32_t>::max() ||
		(count > 0 && start + count - 1 > std::numeric_limits<uint32_t>::max())) {
		ThrowTypeError(context, exception, "dynamic offsets range is too large");
		return false;
	}
	out->reserve(static_cast<size_t>(count));
	for (uint64_t i = 0; i < count; ++i) {
		uint32_t offset = 0;
		if (!ReadDynamicOffsetItem(
				context, object, static_cast<uint32_t>(start + i), &offset, exception)) {
			return false;
		}
		out->push_back(offset);
	}
	return true;
}

bool ReadDynamicOffsets(
	JSContextRef context, JSValueRef value, std::vector<uint32_t>* out, JSValueRef* exception) {
	out->clear();
	if (IsUndefinedOrNull(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "dynamic offsets must be an array");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	uint64_t total = 0;
	if (!ReadDynamicOffsetsLength(context, object, &total, exception)) return false;
	if (total > kMaxDynamicOffsets) {
		ThrowTypeError(context, exception, "too many dynamic offsets");
		return false;
	}
	out->reserve(static_cast<size_t>(total));
	for (uint64_t i = 0; i < total; ++i) {
		uint32_t offset = 0;
		if (!ReadDynamicOffsetItem(
				context, object, static_cast<uint32_t>(i), &offset, exception)) {
			return false;
		}
		out->push_back(offset);
	}
	return true;
}

bool ReadDynamicOffsetsArgs(
	JSContextRef context, size_t argc, const JSValueRef argv[], std::vector<uint32_t>* out,
	JSValueRef* exception) {
	JSValueRef data = Arg(context, argc, argv, 2);
	if (argc <= 3) return ReadDynamicOffsets(context, data, out, exception);
	uint64_t start = 0;
	uint64_t count = 0;
	if (!ReadUnsigned(
			context, Arg(context, argc, argv, 3), "dynamic offsets start", &start, exception)) {
		return false;
	}
	if (!ReadUnsigned(
			context, Arg(context, argc, argv, 4), "dynamic offsets length", &count, exception)) {
		return false;
	}
	return ReadDynamicOffsetsRange(context, data, start, count, out, exception);
}

bool ParseErrorScopeFilter(
	JSContextRef context, JSValueRef value, WGPUErrorFilter* filter, JSValueRef* exception) {
	std::string name;
	if (!ReadString(context, value, &name, exception)) return false;
	if (name == "validation") {
		*filter = WGPUErrorFilter_Validation;
		return true;
	}
	if (name == "out-of-memory") {
		*filter = WGPUErrorFilter_OutOfMemory;
		return true;
	}
	if (name == "internal") {
		*filter = WGPUErrorFilter_Internal;
		return true;
	}
	ThrowTypeError(context, exception, "unknown error filter " + name);
	return false;
}

bool ReadOptionalLoadOp(
	JSContextRef context, JSObjectRef object, const char* name, WGPULoadOp* out,
	JSValueRef* exception) {
	std::string text;
	if (!ReadPropertyString(context, object, name, &text, exception)) return false;
	if (text.empty()) return true;
	if (!LoadOpFromString(text, out)) {
		ThrowTypeError(context, exception, std::string("unknown load operation ") + text);
		return false;
	}
	return true;
}

bool ReadOptionalStoreOp(
	JSContextRef context, JSObjectRef object, const char* name, WGPUStoreOp* out,
	JSValueRef* exception) {
	std::string text;
	if (!ReadPropertyString(context, object, name, &text, exception)) return false;
	if (text.empty()) return true;
	if (!StoreOpFromString(text, out)) {
		ThrowTypeError(context, exception, std::string("unknown store operation ") + text);
		return false;
	}
	return true;
}

bool ParseRenderPassDesc(
	JSContextRef context, JSValueRef value, RenderPassDesc* out, JSValueRef* exception) {
	*out = RenderPassDesc{};
	JSObjectRef object = ToObject(context, value, "render pass", exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &out->label, exception)) return false;
	JSValueRef attachments = nullptr;
	if (!GetProperty(context, object, "colorAttachments", &attachments, exception)) return false;
	if (IsUndefinedOrNull(context, attachments)) {
		ThrowTypeError(context, exception, "a render pass needs colorAttachments");
		return false;
	}
	std::vector<JSValueRef> items;
	if (!ReadArrayItems(context, attachments, "colorAttachments", &items, exception)) {
		return false;
	}
	for (JSValueRef item : items) {
		JSObjectRef attachment_object = ToObject(context, item, "color attachment", exception);
		if (attachment_object == nullptr) return false;
		RenderPassColorAttachmentDesc attachment;
		JSValueRef view = nullptr;
		if (!GetProperty(context, attachment_object, "view", &view, exception)) return false;
		if (view == nullptr || !JSValueIsObject(context, view)) {
			ThrowTypeError(context, exception, "a color attachment needs a view");
			return false;
		}
		if (!ReadTextureViewObject(context, view, &attachment.view, exception)) return false;
		JSValueRef resolve = nullptr;
		if (!GetProperty(context, attachment_object, "resolveTarget", &resolve, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, resolve) &&
			!ReadTextureViewObject(context, resolve, &attachment.resolve_target, exception)) {
			return false;
		}
		std::string load_name;
		if (!ReadPropertyString(context, attachment_object, "loadOp", &load_name, exception)) {
			return false;
		}
		if (load_name.empty() || !LoadOpFromString(load_name, &attachment.load_op)) {
			ThrowTypeError(context, exception, "unknown color load operation " + load_name);
			return false;
		}
		std::string store_name;
		if (!ReadPropertyString(context, attachment_object, "storeOp", &store_name, exception)) {
			return false;
		}
		if (store_name.empty() || !StoreOpFromString(store_name, &attachment.store_op)) {
			ThrowTypeError(context, exception, "unknown color store operation " + store_name);
			return false;
		}
		JSValueRef clear = nullptr;
		if (!GetProperty(context, attachment_object, "clearValue", &clear, exception)) return false;
		if (!ReadColor(
				context, clear, &attachment.clear_r, &attachment.clear_g, &attachment.clear_b,
				&attachment.clear_a, exception)) {
			return false;
		}
		uint32_t depth_slice = WGPU_DEPTH_SLICE_UNDEFINED;
		if (!ReadOptionalUint32Property(
				context, attachment_object, "depthSlice", &depth_slice, exception)) {
			return false;
		}
		attachment.depth_slice = depth_slice;
		if (!out->color_attachments.push_back(std::move(attachment))) {
			ThrowTypeError(context, exception, "a render pass has too many color attachments");
			return false;
		}
	}
	JSValueRef depth = nullptr;
	if (!GetProperty(context, object, "depthStencilAttachment", &depth, exception)) return false;
	if (!IsUndefinedOrNull(context, depth)) {
		JSObjectRef depth_object = ToObject(context, depth, "depth stencil attachment", exception);
		if (depth_object == nullptr) return false;
		RenderPassDepthStencilAttachmentDesc attachment;
		JSValueRef view = nullptr;
		if (!GetProperty(context, depth_object, "view", &view, exception)) return false;
		if (view == nullptr || !JSValueIsObject(context, view)) {
			ThrowTypeError(context, exception, "a depth stencil attachment needs a view");
			return false;
		}
		if (!ReadTextureViewObject(context, view, &attachment.view, exception)) return false;
		if (!ReadOptionalLoadOp(
				context, depth_object, "depthLoadOp", &attachment.depth_load_op, exception) ||
			!ReadOptionalStoreOp(
				context, depth_object, "depthStoreOp", &attachment.depth_store_op, exception) ||
			!ReadOptionalLoadOp(
				context, depth_object, "stencilLoadOp", &attachment.stencil_load_op, exception) ||
			!ReadOptionalStoreOp(
				context, depth_object, "stencilStoreOp", &attachment.stencil_store_op, exception)) {
			return false;
		}
		double depth_clear = 1.0;
		JSValueRef depth_clear_ref = nullptr;
		if (!GetProperty(context, depth_object, "depthClearValue", &depth_clear_ref, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, depth_clear_ref)) {
			if (!ReadNumber(context, depth_clear_ref, &depth_clear, exception)) return false;
		}
		attachment.depth_clear_value = static_cast<float>(depth_clear);
		uint32_t stencil_clear = 0;
		if (!ReadOptionalUint32Property(
				context, depth_object, "stencilClearValue", &stencil_clear, exception)) {
			return false;
		}
		attachment.stencil_clear_value = stencil_clear;
		if (!ReadBoolProperty(
				context, depth_object, "depthReadOnly", false, &attachment.depth_read_only,
				exception) ||
			!ReadBoolProperty(
				context, depth_object, "stencilReadOnly", false, &attachment.stencil_read_only,
				exception)) {
			return false;
		}
		out->depth_stencil = attachment;
	}
	JSValueRef timestamp_writes = nullptr;
	if (!GetProperty(context, object, "timestampWrites", &timestamp_writes, exception)) {
		return false;
	}
	if (!ParseTimestampWrites(context, timestamp_writes, &out->timestamp_writes, exception)) {
		return false;
	}
	return true;
}

JSValueRef DeviceCreateBindGroupLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	BindGroupLayoutDesc descriptor;
	if (!ParseBindGroupLayoutDesc(
			context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto layout = holder->device->CreateBindGroupLayout(descriptor, &error);
	if (!layout) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the bind group layout") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeBindGroupLayoutObject(*holder->loop, layout, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreatePipelineLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	PipelineLayoutDesc descriptor;
	if (!ParsePipelineLayoutDesc(
			context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto layout = holder->device->CreatePipelineLayout(descriptor, &error);
	if (!layout) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the pipeline layout") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakePipelineLayoutObject(*holder->loop, layout, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateSampler(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	SamplerDesc descriptor;
	if (!ParseSamplerDesc(context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto sampler = holder->device->CreateSampler(descriptor, &error);
	if (!sampler) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the sampler") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeSamplerObject(*holder->loop, sampler, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateBindGroup(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	BindGroupDesc descriptor;
	if (!ParseBindGroupDesc(context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto group = holder->device->CreateBindGroup(descriptor, &error);
	if (!group) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the bind group") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeBindGroupObject(*holder->loop, group, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateComputePipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	ComputePipelineDesc descriptor;
	if (!ParseComputePipelineDescriptor(
			*holder->loop, context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto pipeline = holder->device->CreateComputePipeline(descriptor, &error);
	if (!pipeline) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the compute pipeline") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeComputePipelineObject(*holder->loop, pipeline, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DeviceCreateComputePipelineAsync(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	ComputePipelineDesc descriptor;
	JSValueRef failure = nullptr;
	if (!ParseComputePipelineDescriptor(
			loop, context, Arg(context, argc, argv, 0), &descriptor, &failure)) {
		RejectPromiseType(
			loop, promise,
			failure != nullptr ? JsExceptionText(context, failure)
							   : std::string("invalid compute pipeline descriptor"));
		return promise->promise;
	}
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	holder->device->CreateComputePipelineAsync(
		descriptor,
		[weak_loop, promise](
			std::shared_ptr<ComputePipeline> pipeline, WGPUCreatePipelineAsyncStatus status,
			std::string error) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, pipeline, status, error] {
				if (pipeline) {
					JSValueRef failure = nullptr;
					JSObjectRef object =
						MakeComputePipelineObject(*target, pipeline, &failure);
					if (object == nullptr) {
						RejectPromiseType(
							*target, promise,
							failure != nullptr
								? JsExceptionText(target->context(), failure)
								: std::string("cannot make a compute pipeline object"));
						return;
					}
					SettlePromise(*target, promise, true, object);
				} else if (status == WGPUCreatePipelineAsyncStatus_ValidationError ||
						   status == WGPUCreatePipelineAsyncStatus_InternalError) {
					JSObjectRef failure = MakePipelineError(
						target->context(), status,
						error.empty() ? std::string("the compute pipeline failed") : error);
					JSValueRef value = failure != nullptr
						? failure
						: ErrorValue(
							  target->context(),
							  error.empty() ? std::string("the compute pipeline failed") : error);
					SettlePromise(*target, promise, false, value);
				} else {
					RejectPromise(
						*target, promise,
						error.empty() ? std::string("the compute pipeline failed") : error);
				}
			});
		});
	return promise->promise;
}

JSValueRef DeviceCreateQuerySet(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef descriptor = ToObject(context, Arg(context, argc, argv, 0), "query set", exception);
	if (descriptor == nullptr) return JSValueMakeUndefined(context);
	QuerySetDescriptor query_set;
	if (!ReadPropertyString(context, descriptor, "label", &query_set.label, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef type_value = nullptr;
	if (!GetProperty(context, descriptor, "type", &type_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string type_name;
	if (IsUndefinedOrNull(context, type_value) ||
		!ReadString(context, type_value, &type_name, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "a query set needs a type");
		}
		return JSValueMakeUndefined(context);
	}
	if (type_name == "timestamp") query_set.type = WGPUQueryType_Timestamp;
	else if (type_name == "occlusion") query_set.type = WGPUQueryType_Occlusion;
	else {
		ThrowTypeError(context, exception, "unknown query set type " + type_name);
		return JSValueMakeUndefined(context);
	}
	JSValueRef count_value = nullptr;
	if (!GetProperty(context, descriptor, "count", &count_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (IsUndefinedOrNull(context, count_value) ||
		!ReadUint32(context, count_value, "query count", &query_set.count, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "a query set needs a count");
		}
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto created = holder->device->CreateQuerySet(query_set, &error);
	if (!created) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the query set") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeQuerySetObject(*holder->loop, created, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}
JSValueRef QuerySetDestroy(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<QuerySetHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::QuerySet, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->query_set) holder->query_set->Destroy();
	return JSValueMakeUndefined(context);
}
JSValueRef DeviceCreateCommandEncoder(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	std::string label;
	JSValueRef value = Arg(context, argc, argv, 0);
	if (!IsUndefinedOrNull(context, value)) {
		JSObjectRef descriptor = ToObject(context, value, "command encoder", exception);
		if (descriptor == nullptr) return JSValueMakeUndefined(context);
		if (!ReadPropertyString(context, descriptor, "label", &label, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	std::string error;
	auto encoder = holder->device->CreateCommandEncoder(label, &error);
	if (!encoder) {
		ThrowError(context, exception, error.empty() ? std::string("cannot create the command encoder") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeCommandEncoderObject(*holder->loop, encoder, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef DevicePushErrorScope(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	WGPUErrorFilter filter = WGPUErrorFilter_Validation;
	if (!ParseErrorScopeFilter(context, Arg(context, argc, argv, 0), &filter, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	holder->device->PushErrorScope(filter, &error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef DevicePopErrorScope(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<DeviceHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Device, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	std::string error;
	holder->device->PopErrorScope(
		[weak_loop, promise](
			WGPUPopErrorScopeStatus status, WGPUErrorType type, std::string message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, status, type, message] {
				if (status != WGPUPopErrorScopeStatus_Success) {
					RejectPromise(
						*target, promise,
						message.empty() ? std::string("the error scope was cancelled") : message);
					return;
				}
				if (type == WGPUErrorType_NoError) {
					SettlePromise(*target, promise, true, JSValueMakeNull(target->context()));
					return;
				}
				JSContextRef ctx = target->context();
				JSObjectRef gpu_error = MakeGpuError(ctx, type, message);
				JSValueRef value = gpu_error != nullptr
					? gpu_error
					: ErrorValue(ctx, message.empty() ? std::string("WebGPU error") : message);
				SettlePromise(*target, promise, true, value);
			});
		},
		&error);
	if (!error.empty()) {
		RejectPromiseType(loop, promise, error);
	}
	return promise->promise;
}

JSValueRef GetRenderPipelineBindGroupLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPipelineHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::RenderPipeline, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->pipeline || !holder->loop) {
		ThrowError(context, exception, "the render pipeline is not active");
		return JSValueMakeUndefined(context);
	}
	uint32_t index = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "bind group index", &index, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto layout = holder->pipeline->GetBindGroupLayout(index, &error);
	if (!layout) {
		ThrowError(context, exception, error.empty() ? std::string("the render pipeline has no bind group layout") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeBindGroupLayoutObject(*holder->loop, layout, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef GetComputePipelineBindGroupLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ComputePipelineHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::ComputePipeline, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->pipeline || !holder->loop) {
		ThrowError(context, exception, "the compute pipeline is not active");
		return JSValueMakeUndefined(context);
	}
	uint32_t index = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "bind group index", &index, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto layout = holder->pipeline->GetBindGroupLayout(index, &error);
	if (!layout) {
		ThrowError(context, exception, error.empty() ? std::string("the compute pipeline has no bind group layout") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeBindGroupLayoutObject(*holder->loop, layout, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef QueueWriteTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	if (argc < 4) {
		ThrowTypeError(context, exception, "writeTexture needs a destination, data, layout and size");
		return JSValueMakeUndefined(context);
	}
	TexelCopyTextureInfoDesc destination;
	if (!ParseTexelCopyTextureInfo(context, argv[0], &destination, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> bytes;
	if (!ReadByteData(*holder->loop, argv[1], &bytes, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef layout_object = ToObject(context, argv[2], "data layout", exception);
	if (layout_object == nullptr) return JSValueMakeUndefined(context);
	TexelCopyBufferLayoutDesc layout;
	if (!ReadTexelCopyBufferLayout(context, layout_object, &layout, exception)) {
		return JSValueMakeUndefined(context);
	}
	Extent3DDesc write_size;
	if (!ReadExtent3D(context, argv[3], &write_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	holder->device->WriteTexture(
		destination.texture, destination, bytes.data(), bytes.size(), layout, write_size, &error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef QueueSubmit(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	std::vector<std::shared_ptr<CommandBuffer>> commands;
	if (argc > 0 && !IsUndefinedOrNull(context, argv[0])) {
		std::vector<JSValueRef> items;
		if (!ReadArrayItems(context, argv[0], "command buffers", &items, exception)) {
			return JSValueMakeUndefined(context);
		}
		for (JSValueRef item : items) {
			std::shared_ptr<CommandBuffer> command;
			if (!ReadCommandBufferObject(context, item, &command, exception)) {
				return JSValueMakeUndefined(context);
			}
			commands.push_back(std::move(command));
		}
	}
	std::string error;
	holder->device->Submit(commands, &error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef QueueOnSubmittedWorkDone(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	EventLoop& loop = *holder->loop;
	auto promise = MakePromise(loop, exception);
	if (!promise) return JSValueMakeUndefined(context);
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	std::string error;
	holder->device->OnSubmittedWorkDone(
		[weak_loop, promise](WGPUQueueWorkDoneStatus status, std::string message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise, status, message = std::move(message)]() mutable {
				if (status == WGPUQueueWorkDoneStatus_Success) {
					SettlePromise(*target, promise, true, JSValueMakeUndefined(target->context()));
					return;
				}
				RejectPromise(
					*target, promise,
					message.empty()
						? std::string(status == WGPUQueueWorkDoneStatus_CallbackCancelled
							  ? "the queue work was cancelled"
							  : "the queue work failed")
						: message);
			});
		},
		&error);
	if (!error.empty()) RejectPromiseType(loop, promise, error);
	return promise->promise;
}
JSValueRef QueueCopyExternalImageToTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<QueueHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::Queue, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->device || !holder->loop) {
		ThrowError(context, exception, "the queue is not active");
		return JSValueMakeUndefined(context);
	}
	if (argc < 3) {
		ThrowTypeError(
			context, exception,
			"copyExternalImageToTexture needs a source, destination and copy size");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef source_object = ToObject(context, argv[0], "external image", exception);
	if (source_object == nullptr) return JSValueMakeUndefined(context);
	JSValueRef image_value = nullptr;
	if (!GetProperty(context, source_object, "source", &image_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (IsUndefinedOrNull(context, image_value) || !JSValueIsObject(context, image_value)) {
		ThrowTypeError(context, exception, "copyExternalImageToTexture needs an image source");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef image = JSValueToObject(context, image_value, exception);
	if (image == nullptr) return JSValueMakeUndefined(context);
	uint32_t image_width = 0;
	uint32_t image_height = 0;
	JSValueRef width_value = nullptr;
	JSValueRef height_value = nullptr;
	if (!GetProperty(context, image, "width", &width_value, exception) ||
		!GetProperty(context, image, "height", &height_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (IsUndefinedOrNull(context, width_value) || IsUndefinedOrNull(context, height_value) ||
		!ReadUint32(context, width_value, "image width", &image_width, exception) ||
		!ReadUint32(context, height_value, "image height", &image_height, exception)) {
		if (exception == nullptr || *exception == nullptr) {
			ThrowTypeError(context, exception, "the image source needs a width and height");
		}
		return JSValueMakeUndefined(context);
	}
	if (image_width == 0 || image_height == 0) {
		ThrowError(context, exception, "the image source has no pixels");
		return JSValueMakeUndefined(context);
	}
	JSValueRef data_value = nullptr;
	if (!GetProperty(context, image, "data", &data_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string image_format = "rgba8";
	JSValueRef format_value = nullptr;
	if (!GetProperty(context, image, "format", &format_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!IsUndefinedOrNull(context, format_value)) {
		if (!ReadString(context, format_value, &image_format, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (image_format != "rgba8" && image_format != "rgba8-srgb" && image_format != "bgra8") {
			ThrowTypeError(context, exception, "unknown image format " + image_format);
			return JSValueMakeUndefined(context);
		}
	}
	const bool source_bgra = image_format == "bgra8";
	uint32_t source_x = 0;
	uint32_t source_y = 0;
	uint32_t source_z = 0;
	JSValueRef origin_value = nullptr;
	if (!GetProperty(context, source_object, "origin", &origin_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReadOrigin3D(
			context, origin_value, &source_x, &source_y, &source_z, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (source_z != 0) {
		ThrowTypeError(context, exception, "the external image origin z must be zero");
		return JSValueMakeUndefined(context);
	}
	bool flip_y = false;
	if (!ReadBoolProperty(context, source_object, "flipY", false, &flip_y, exception)) {
		return JSValueMakeUndefined(context);
	}
	TexelCopyTextureInfoDesc destination;
	if (!ParseTexelCopyTextureInfo(context, argv[1], &destination, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!destination.texture) {
		ThrowTypeError(context, exception, "the destination texture is missing");
		return JSValueMakeUndefined(context);
	}
	Extent3DDesc copy_size;
	if (!ReadExtent3D(context, argv[2], &copy_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (copy_size.width == 0 || copy_size.height == 0 || copy_size.depth_or_array_layers != 1) {
		ThrowTypeError(context, exception, "an external image copy must have a 2D size");
		return JSValueMakeUndefined(context);
	}
	const WGPUTextureFormat format = destination.texture->format();
	bool destination_bgra = false;
	if (format == WGPUTextureFormat_BGRA8Unorm || format == WGPUTextureFormat_BGRA8UnormSrgb) {
		destination_bgra = true;
	} else if (format != WGPUTextureFormat_RGBA8Unorm &&
			   format != WGPUTextureFormat_RGBA8UnormSrgb) {
		ThrowTypeError(
			context, exception,
			"the destination texture format is not supported for external image copies");
		return JSValueMakeUndefined(context);
	}
	if ((destination.texture->usage() & WGPUTextureUsage_CopyDst) == 0) {
		ThrowError(context, exception, "the destination texture lacks COPY_DST usage");
		return JSValueMakeUndefined(context);
	}
	if (destination.mip_level >= 32 ||
		destination.mip_level >= destination.texture->mip_level_count()) {
		ThrowError(context, exception, "the destination texture has no such mip level");
		return JSValueMakeUndefined(context);
	}
	const uint32_t mip_width =
		std::max<uint32_t>(1, destination.texture->width() >> destination.mip_level);
	const uint32_t mip_height =
		std::max<uint32_t>(1, destination.texture->height() >> destination.mip_level);
	if (static_cast<uint64_t>(destination.origin_x) + copy_size.width > mip_width ||
		static_cast<uint64_t>(destination.origin_y) + copy_size.height > mip_height ||
		destination.origin_z >= destination.texture->depth_or_array_layers()) {
		ThrowError(context, exception, "the external image copy is outside the texture");
		return JSValueMakeUndefined(context);
	}
	if (static_cast<uint64_t>(source_x) + copy_size.width > image_width ||
		static_cast<uint64_t>(source_y) + copy_size.height > image_height) {
		ThrowError(context, exception, "the external image copy is outside the image");
		return JSValueMakeUndefined(context);
	}
	const uint8_t* pixel_data = nullptr;
	size_t pixel_bytes = 0;
	std::vector<uint8_t> pixel_fallback;
	if (!ReadByteView(
			*holder->loop, data_value, &pixel_data, &pixel_bytes, &pixel_fallback, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (pixel_bytes % 4 != 0) {
		ThrowError(context, exception, "the image pixels do not match its size");
		return JSValueMakeUndefined(context);
	}
	const uint64_t pixel_count = pixel_bytes / 4;
	if (pixel_count % image_width != 0 || pixel_count / image_width != image_height) {
		ThrowError(context, exception, "the image pixels do not match its size");
		return JSValueMakeUndefined(context);
	}
	const uint64_t row_bytes = static_cast<uint64_t>(copy_size.width) * 4;
	if (row_bytes > 0xffffffffull ||
		static_cast<uint64_t>(copy_size.height) > 0xffffffffull / row_bytes) {
		ThrowError(context, exception, "the external image copy is too large");
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> rows(static_cast<size_t>(row_bytes * copy_size.height));
	for (uint32_t y = 0; y < copy_size.height; y++) {
		const uint32_t source_row =
			source_y + (flip_y ? copy_size.height - 1 - y : y);
		const uint8_t* source = pixel_data +
			(static_cast<size_t>(source_row) * image_width + source_x) * 4;
		uint8_t* target = rows.data() + static_cast<size_t>(y) * row_bytes;
		for (uint32_t x = 0; x < copy_size.width; x++) {
			const uint8_t* pixel = source + static_cast<size_t>(x) * 4;
			uint8_t* out = target + static_cast<size_t>(x) * 4;
			if (source_bgra != destination_bgra) {
				out[0] = pixel[2];
				out[1] = pixel[1];
				out[2] = pixel[0];
				out[3] = pixel[3];
			} else {
				std::memcpy(out, pixel, 4);
			}
		}
	}
	TexelCopyBufferLayoutDesc layout;
	layout.offset = 0;
	layout.bytes_per_row = static_cast<uint32_t>(row_bytes);
	layout.rows_per_image = copy_size.height;
	Extent3DDesc write_size;
	write_size.width = copy_size.width;
	write_size.height = copy_size.height;
	write_size.depth_or_array_layers = 1;
	std::string error;
	holder->device->WriteTexture(
		destination.texture, destination, rows.data(), rows.size(), layout, write_size, &error);
	if (!error.empty()) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}
JSValueRef EncoderBeginRenderPass(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder || !holder->loop) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	RenderPassDesc descriptor;
	if (!ParseRenderPassDesc(context, Arg(context, argc, argv, 0), &descriptor, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto pass = holder->encoder->BeginRenderPass(descriptor, &error);
	if (!pass) {
		ThrowError(context, exception, error.empty() ? std::string("cannot begin the render pass") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeRenderPassEncoderObject(*holder->loop, pass, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef EncoderBeginComputePass(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder || !holder->loop) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	std::string label;
	std::optional<PassTimestampWritesDesc> timestamp_writes;
	JSValueRef value = Arg(context, argc, argv, 0);
	if (!IsUndefinedOrNull(context, value)) {
		JSObjectRef descriptor = ToObject(context, value, "compute pass", exception);
		if (descriptor == nullptr) return JSValueMakeUndefined(context);
		if (!ReadPropertyString(context, descriptor, "label", &label, exception)) {
			return JSValueMakeUndefined(context);
		}
		JSValueRef writes = nullptr;
		if (!GetProperty(context, descriptor, "timestampWrites", &writes, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (!ParseTimestampWrites(context, writes, &timestamp_writes, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	std::string error;
	auto pass = holder->encoder->BeginComputePass(label, timestamp_writes, &error);
	if (!pass) {
		ThrowError(context, exception, error.empty() ? std::string("cannot begin the compute pass") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeComputePassEncoderObject(*holder->loop, pass, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef EncoderCopyBufferToBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> source;
	std::shared_ptr<Buffer> destination;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &source, exception) ||
		!ReadBufferObject(context, Arg(context, argc, argv, 2), &destination, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t source_offset = 0;
	uint64_t destination_offset = 0;
	uint64_t size = 0;
	if (!ReadUnsigned(context, Arg(context, argc, argv, 1), "source offset", &source_offset, exception) ||
		!ReadUnsigned(context, Arg(context, argc, argv, 3), "destination offset", &destination_offset, exception) ||
		!ReadUnsigned(context, Arg(context, argc, argv, 4), "copy size", &size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->encoder->CopyBufferToBuffer(
			source, source_offset, destination, destination_offset, size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef EncoderCopyBufferToTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	TexelCopyBufferInfoDesc source;
	TexelCopyTextureInfoDesc destination;
	Extent3DDesc copy_size;
	if (!ParseTexelCopyBufferInfo(context, Arg(context, argc, argv, 0), &source, exception) ||
		!ParseTexelCopyTextureInfo(context, Arg(context, argc, argv, 1), &destination, exception) ||
		!ReadExtent3D(context, Arg(context, argc, argv, 2), &copy_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->encoder->CopyBufferToTexture(source, destination, copy_size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef EncoderCopyTextureToBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	TexelCopyTextureInfoDesc source;
	TexelCopyBufferInfoDesc destination;
	Extent3DDesc copy_size;
	if (!ParseTexelCopyTextureInfo(context, Arg(context, argc, argv, 0), &source, exception) ||
		!ParseTexelCopyBufferInfo(context, Arg(context, argc, argv, 1), &destination, exception) ||
		!ReadExtent3D(context, Arg(context, argc, argv, 2), &copy_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->encoder->CopyTextureToBuffer(source, destination, copy_size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef EncoderCopyTextureToTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	TexelCopyTextureInfoDesc source;
	TexelCopyTextureInfoDesc destination;
	Extent3DDesc copy_size;
	if (!ParseTexelCopyTextureInfo(context, Arg(context, argc, argv, 0), &source, exception) ||
		!ParseTexelCopyTextureInfo(context, Arg(context, argc, argv, 1), &destination, exception) ||
		!ReadExtent3D(context, Arg(context, argc, argv, 2), &copy_size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->encoder->CopyTextureToTexture(source, destination, copy_size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef EncoderClearBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	if (!ReadUnsigned(context, Arg(context, argc, argv, 1), "clear offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::optional<uint64_t> size;
	if (!ReadOptionalUint64Arg(context, argc, argv, 2, "clear size", &size, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!size.has_value()) {
		ThrowTypeError(context, exception, "clearBuffer needs a size");
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->encoder->ClearBuffer(buffer, offset, *size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef EncoderResolveQuerySet(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<QuerySet> query_set;
	if (!ReadQuerySetObject(context, Arg(context, argc, argv, 0), &query_set, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t first_query = 0;
	uint32_t query_count = 0;
	if (!ReadUint32(
			context, Arg(context, argc, argv, 1), "first query", &first_query, exception) ||
		!ReadUint32(
			context, Arg(context, argc, argv, 2), "query count", &query_count, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> destination;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 3), &destination, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t destination_offset = 0;
	if (argc > 4 && !IsUndefinedOrNull(context, argv[4])) {
		if (!ReadUnsigned(
				context, argv[4], "query destination offset", &destination_offset, exception)) {
			return JSValueMakeUndefined(context);
		}
	}
	std::string error;
	if (!holder->encoder->ResolveQuerySet(
			query_set, first_query, query_count, destination, destination_offset, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}
JSValueRef EncoderFinish(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<CommandEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CommandEncoder, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->encoder || !holder->loop) {
		ThrowError(context, exception, "the command encoder is not active");
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto command = holder->encoder->Finish(&error);
	if (!command) {
		ThrowError(context, exception, error.empty() ? std::string("cannot finish the command encoder") : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeCommandBufferObject(*holder->loop, command, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

bool GetRenderPass(
	JSContextRef context, JSObjectRef this_object, std::shared_ptr<RenderPassEncoder>* out,
	JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoderHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::RenderPassEncoder, &holder, exception)) {
		return false;
	}
	if (!holder->pass) {
		ThrowError(context, exception, "the render pass is not active");
		return false;
	}
	*out = holder->pass;
	return true;
}

bool GetComputePass(
	JSContextRef context, JSObjectRef this_object, std::shared_ptr<ComputePassEncoder>* out,
	JSValueRef* exception) {
	std::shared_ptr<ComputePassEncoderHolder> holder;
	if (!GetHolder(
			context, this_object, HolderKind::ComputePassEncoder, &holder, exception)) {
		return false;
	}
	if (!holder->pass) {
		ThrowError(context, exception, "the compute pass is not active");
		return false;
	}
	*out = holder->pass;
	return true;
}

JSValueRef RenderPassSetPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<RenderPipeline> pipeline;
	if (!ReadRenderPipelineObject(context, Arg(context, argc, argv, 0), &pipeline, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetPipeline(pipeline, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetBindGroup(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t index = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "bind group index", &index, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<BindGroup> group;
	JSValueRef group_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, group_value) &&
		!ReadBindGroupObject(context, group_value, &group, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint32_t> offsets;
	if (!ReadDynamicOffsetsArgs(context, argc, argv, &offsets, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetBindGroup(
			index, group, offsets.empty() ? nullptr : offsets.data(),
			static_cast<uint32_t>(offsets.size()), &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetVertexBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t slot = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "vertex buffer slot", &slot, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	JSValueRef buffer_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, buffer_value) &&
		!ReadBufferObject(context, buffer_value, &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	JSValueRef offset_value = Arg(context, argc, argv, 2);
	if (!IsUndefinedOrNull(context, offset_value) &&
		!ReadUnsigned(context, offset_value, "vertex buffer offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::optional<uint64_t> size;
	if (!ReadOptionalUint64Arg(context, argc, argv, 3, "vertex buffer size", &size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetVertexBuffer(slot, buffer, offset, size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetIndexBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string format_name;
	if (!ReadString(context, Arg(context, argc, argv, 1), &format_name, exception)) {
		return JSValueMakeUndefined(context);
	}
	WGPUIndexFormat format = WGPUIndexFormat_Undefined;
	if (!IndexFormatFromString(format_name, &format)) {
		ThrowTypeError(context, exception, "unknown index format " + format_name);
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	JSValueRef offset_value = Arg(context, argc, argv, 2);
	if (!IsUndefinedOrNull(context, offset_value) &&
		!ReadUnsigned(context, offset_value, "index buffer offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::optional<uint64_t> size;
	if (!ReadOptionalUint64Arg(context, argc, argv, 3, "index buffer size", &size, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetIndexBuffer(buffer, format, offset, size, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassDraw(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t vertex_count = 0;
	uint32_t instance_count = 1;
	uint32_t first_vertex = 0;
	uint32_t first_instance = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "vertex count", &vertex_count, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 1, 1, "instance count", &instance_count, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 2, 0, "first vertex", &first_vertex, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 3, 0, "first instance", &first_instance, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->Draw(
			vertex_count, instance_count, first_vertex, first_instance, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassDrawIndexed(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t index_count = 0;
	uint32_t instance_count = 1;
	uint32_t first_index = 0;
	int32_t base_vertex = 0;
	uint32_t first_instance = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "index count", &index_count, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 1, 1, "instance count", &instance_count, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 2, 0, "first index", &first_index, exception)) {
		return JSValueMakeUndefined(context);
	}
	double base = 0;
	if (!ReadOptionalNumberArg(context, argc, argv, 3, 0, &base, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!std::isfinite(base) || base != std::floor(base) || base < -2147483648.0 ||
		base > 2147483647.0) {
		ThrowTypeError(context, exception, "base vertex must be a 32-bit integer");
		return JSValueMakeUndefined(context);
	}
	base_vertex = static_cast<int32_t>(base);
	if (!ReadOptionalUint32Arg(context, argc, argv, 4, 0, "first instance", &first_instance, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->DrawIndexed(
			index_count, instance_count, first_index, base_vertex, first_instance, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassDrawIndirect(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	JSValueRef offset_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, offset_value) &&
		!ReadUnsigned(context, offset_value, "indirect offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->DrawIndirect(buffer, offset, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassDrawIndexedIndirect(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	JSValueRef offset_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, offset_value) &&
		!ReadUnsigned(context, offset_value, "indirect offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->DrawIndexedIndirect(buffer, offset, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetViewport(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	double x = 0, y = 0, width = 0, height = 0, min_depth = 0, max_depth = 1;
	if (!ReadNumber(context, Arg(context, argc, argv, 0), &x, exception) ||
		!ReadNumber(context, Arg(context, argc, argv, 1), &y, exception) ||
		!ReadNumber(context, Arg(context, argc, argv, 2), &width, exception) ||
		!ReadNumber(context, Arg(context, argc, argv, 3), &height, exception) ||
		!ReadOptionalNumberArg(context, argc, argv, 4, 0, &min_depth, exception) ||
		!ReadOptionalNumberArg(context, argc, argv, 5, 1, &max_depth, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetViewport(
			static_cast<float>(x), static_cast<float>(y), static_cast<float>(width),
			static_cast<float>(height), static_cast<float>(min_depth),
			static_cast<float>(max_depth), &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetScissorRect(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t x = 0, y = 0, width = 0, height = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "scissor x", &x, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 1), "scissor y", &y, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 2), "scissor width", &width, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 3), "scissor height", &height, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetScissorRect(x, y, width, height, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetBlendConstant(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef value = Arg(context, argc, argv, 0);
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "setBlendConstant needs a color");
		return JSValueMakeUndefined(context);
	}
	double r = 0, g = 0, b = 0, a = 1;
	if (!ReadColor(context, value, &r, &g, &b, &a, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetBlendConstant(r, g, b, a, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassSetStencilReference(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t reference = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "stencil reference", &reference, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetStencilReference(reference, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef RenderPassEnd(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<RenderPassEncoder> pass;
	if (!GetRenderPass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	pass->End();
	return JSValueMakeUndefined(context);
}

JSValueRef ComputePassSetPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ComputePassEncoder> pass;
	if (!GetComputePass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<ComputePipeline> pipeline;
	if (!ReadComputePipelineObject(context, Arg(context, argc, argv, 0), &pipeline, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetPipeline(pipeline, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ComputePassSetBindGroup(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ComputePassEncoder> pass;
	if (!GetComputePass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t index = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "bind group index", &index, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<BindGroup> group;
	JSValueRef group_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, group_value) &&
		!ReadBindGroupObject(context, group_value, &group, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint32_t> offsets;
	if (!ReadDynamicOffsetsArgs(context, argc, argv, &offsets, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->SetBindGroup(
			index, group, offsets.empty() ? nullptr : offsets.data(),
			static_cast<uint32_t>(offsets.size()), &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ComputePassDispatchWorkgroups(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ComputePassEncoder> pass;
	if (!GetComputePass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t x = 0, y = 1, z = 1;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "workgroup count x", &x, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 1, 1, "workgroup count y", &y, exception) ||
		!ReadOptionalUint32Arg(context, argc, argv, 2, 1, "workgroup count z", &z, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->DispatchWorkgroups(x, y, z, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ComputePassDispatchWorkgroupsIndirect(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ComputePassEncoder> pass;
	if (!GetComputePass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<Buffer> buffer;
	if (!ReadBufferObject(context, Arg(context, argc, argv, 0), &buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	JSValueRef offset_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, offset_value) &&
		!ReadUnsigned(context, offset_value, "indirect offset", &offset, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!pass->DispatchWorkgroupsIndirect(buffer, offset, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ComputePassEnd(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)argc;
	(void)argv;
	std::shared_ptr<ComputePassEncoder> pass;
	if (!GetComputePass(context, this_object, &pass, exception)) {
		return JSValueMakeUndefined(context);
	}
	pass->End();
	return JSValueMakeUndefined(context);
}


struct ReplayHolder;
void ClearReplaySession(ReplayHolder& holder);

struct ReplayHolder : public std::enable_shared_from_this<ReplayHolder> {
	EventLoop* loop = nullptr;
	std::shared_ptr<ReplaySession> session;
	N3dReplayState* state = nullptr;
	JSObjectRef pipeline_callback = nullptr;
	JSObjectRef generator_callback = nullptr;
	JSObjectRef generator_setup_callback = nullptr;
	JSObjectRef image_resolver = nullptr;
	JSObjectRef image_release = nullptr;
	JSObjectRef layout_resolver = nullptr;
	JSObjectRef control_buffer = nullptr;
	/** True while a replay executes and JavaScript callbacks may reenter the session. */
	bool busy = false;
	/** True when a callback destroyed the session during a replay; cleanup waits for its return. */
	bool destroy_pending = false;

	~ReplayHolder() { ClearReplaySession(*this); }
};

bool GetReplayHolder(
	JSContextRef context, JSObjectRef object, std::shared_ptr<ReplayHolder>* out,
	JSValueRef* exception) {
	if (!GetHolder(context, object, HolderKind::ReplaySession, out, exception)) return false;
	if (!*out || !(*out)->session || (*out)->destroy_pending) {
		ThrowError(context, exception, "the replay session is destroyed");
		return false;
	}
	return true;
}

void ReplaceProtected(ReplayHolder& holder, JSObjectRef* field, JSObjectRef next) {
	if (field == nullptr) return;
	if (holder.loop != nullptr) {
		if (*field != nullptr) holder.loop->UnprotectTracked(*field);
		if (next != nullptr) holder.loop->ProtectTracked(next);
	}
	*field = next;
}

void ClearReplaySession(ReplayHolder& holder) {
	if (holder.session) {
		holder.session->SetPipelineCallback({});
		holder.session->SetGeneratorCallback({});
		holder.session->SetGeneratorSetupCallback({});
		holder.session->SetImageResolver({});
		holder.session->SetImageReleaseCallback({});
		holder.session->SetLayoutResolver({});
		holder.session.reset();
	}
	if (holder.state != nullptr) {
		null3d_replay_state_destroy(holder.state);
		holder.state = nullptr;
	}
	for (JSObjectRef* ref :
		 {&holder.pipeline_callback, &holder.generator_callback, &holder.generator_setup_callback,
		  &holder.image_resolver, &holder.image_release, &holder.layout_resolver,
		  &holder.control_buffer}) {
		ReplaceProtected(holder, ref, nullptr);
	}
}

bool ReplaceCallback(
	JSContextRef context, JSObjectRef object, const char* name, ReplayHolder& holder,
	JSObjectRef* field, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	JSObjectRef next = nullptr;
	if (!IsUndefinedOrNull(context, value)) {
		next = ToCallable(context, value, exception);
		if (next == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	}
	ReplaceProtected(holder, field, next);
	return true;
}

bool InvokeReplayCallback(
	ReplayHolder& holder, JSObjectRef callback, uint32_t op, const uint32_t* operands,
	uint32_t length, std::string* error) {
	if (callback == nullptr) {
		if (error != nullptr) *error = "no replay callback is set";
		return false;
	}
	if (holder.loop == nullptr) {
		if (error != nullptr) *error = "the replay session has no event loop";
		return false;
	}
	JSContextRef context = holder.loop->context();
	std::vector<JSValueRef> values;
	values.reserve(length);
	for (uint32_t index = 0; index < length; ++index) {
		values.push_back(JSValueMakeNumber(context, static_cast<double>(operands[index])));
	}
	JSValueRef array_exception = nullptr;
	JSObjectRef array = JSObjectMakeArray(
		context, values.size(), values.empty() ? nullptr : values.data(), &array_exception);
	if (array == nullptr || array_exception != nullptr) {
		if (error != nullptr) {
			*error = array_exception != nullptr
				? JsExceptionText(context, array_exception)
				: std::string("cannot build the replay operands");
		}
		return false;
	}
	JSValueRef arguments[2] = {JSValueMakeNumber(context, static_cast<double>(op)), array};
	JSValueRef exception = nullptr;
	JSValueProtect(context, callback);
	JSValueRef result = JSObjectCallAsFunction(context, callback, nullptr, 2, arguments, &exception);
	JSValueUnprotect(context, callback);
	if (exception != nullptr) {
		if (error != nullptr) *error = JsExceptionText(context, exception);
		return false;
	}
	if (result != nullptr && JSValueIsString(context, result)) {
		std::string message;
		JSValueRef ignored = nullptr;
		if (JsValueToUtf8(context, result, message, &ignored) && !message.empty()) {
			if (error != nullptr) *error = message;
			return false;
		}
	}
	if (result != nullptr && JSValueIsBoolean(context, result) && !JSValueToBoolean(context, result)) {
		if (error != nullptr) *error = "the replay callback refused the command";
		return false;
	}
	return true;
}

ReplaySession::GeneratorSetupResult InvokeGeneratorSetupCallback(
	ReplayHolder& holder, JSObjectRef callback, uint32_t op, const uint32_t* operands,
	uint32_t length, std::string* error) {
	if (callback == nullptr) {
		if (error != nullptr) *error = "no generator setup callback is set";
		return ReplaySession::GeneratorSetupResult::Error;
	}
	if (holder.loop == nullptr) {
		if (error != nullptr) *error = "the replay session has no event loop";
		return ReplaySession::GeneratorSetupResult::Error;
	}
	JSContextRef context = holder.loop->context();
	std::vector<JSValueRef> values;
	values.reserve(length);
	for (uint32_t index = 0; index < length; ++index)
		values.push_back(JSValueMakeNumber(context, static_cast<double>(operands[index])));
	JSValueRef array_exception = nullptr;
	JSObjectRef array = JSObjectMakeArray(
		context, values.size(), values.empty() ? nullptr : values.data(), &array_exception);
	if (array == nullptr || array_exception != nullptr) {
		if (error != nullptr) {
			*error = array_exception != nullptr
				? JsExceptionText(context, array_exception)
				: std::string("cannot build the replay operands");
		}
		return ReplaySession::GeneratorSetupResult::Error;
	}
	JSValueRef arguments[2] = {JSValueMakeNumber(context, static_cast<double>(op)), array};
	JSValueRef exception = nullptr;
	JSValueProtect(context, callback);
	JSValueRef result = JSObjectCallAsFunction(context, callback, nullptr, 2, arguments, &exception);
	JSValueUnprotect(context, callback);
	if (exception != nullptr) {
		if (error != nullptr) *error = JsExceptionText(context, exception);
		return ReplaySession::GeneratorSetupResult::Error;
	}
	if (result != nullptr && JSValueIsString(context, result)) {
		std::string message;
		JSValueRef ignored = nullptr;
		if (JsValueToUtf8(context, result, message, &ignored) && !message.empty()) {
			if (error != nullptr) *error = message;
			return ReplaySession::GeneratorSetupResult::Error;
		}
	}
	if (result != nullptr && JSValueIsBoolean(context, result) && !JSValueToBoolean(context, result))
		return ReplaySession::GeneratorSetupResult::Fallback;
	return ReplaySession::GeneratorSetupResult::Handled;
}

bool InvokeIdResolver(
	ReplayHolder& holder, JSObjectRef callback, uint32_t id, const char* missing,
	const char* refused, std::string* error) {
	if (callback == nullptr) {
		if (error != nullptr) *error = missing + std::to_string(id);
		return false;
	}
	if (holder.loop == nullptr) {
		if (error != nullptr) *error = "the replay session has no event loop";
		return false;
	}
	JSContextRef context = holder.loop->context();
	JSValueRef argument = JSValueMakeNumber(context, static_cast<double>(id));
	JSValueRef exception = nullptr;
	JSValueProtect(context, callback);
	JSValueRef result = JSObjectCallAsFunction(context, callback, nullptr, 1, &argument, &exception);
	JSValueUnprotect(context, callback);
	if (exception != nullptr) {
		if (error != nullptr) *error = JsExceptionText(context, exception);
		return false;
	}
	if (result != nullptr && JSValueIsString(context, result)) {
		std::string message;
		JSValueRef ignored = nullptr;
		if (JsValueToUtf8(context, result, message, &ignored) && !message.empty()) {
			if (error != nullptr) *error = message;
			return false;
		}
	}
	if (result != nullptr && JSValueIsBoolean(context, result) &&
		!JSValueToBoolean(context, result)) {
		if (error != nullptr) *error = refused + std::to_string(id);
		return false;
	}
	return true;
}

bool UnderlyingArrayBuffer(
	JSContextRef context, JSValueRef value, JSValueRef* out, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer or a typed array");
		return false;
	}
	JSValueRef type_exception = nullptr;
	const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, &type_exception);
	if (type_exception != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = type_exception;
		return false;
	}
	if (type == kJSTypedArrayTypeArrayBuffer) {
		*out = value;
		return true;
	}
	if (type == kJSTypedArrayTypeNone) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer or a typed array");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	JSValueRef buffer = JSObjectGetTypedArrayBuffer(context, object, exception);
	if (buffer == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	*out = buffer;
	return true;
}

JSValueRef ReplayRegisterLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "layout id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef layout_value = Arg(context, argc, argv, 1);
	if (layout_value == nullptr || !JSValueIsObject(context, layout_value)) {
		ThrowTypeError(context, exception, "expected a GPUBindGroupLayout");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef layout_object = JSValueToObject(context, layout_value, exception);
	if (layout_object == nullptr) return JSValueMakeUndefined(context);
	std::shared_ptr<BindGroupLayout> layout;
	if (!GetHolder(context, layout_object, HolderKind::BindGroupLayout, &layout, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!layout) {
		ThrowError(context, exception, "the bind group layout is not active");
		return JSValueMakeUndefined(context);
	}
	holder->session->RegisterLayout(id, std::move(layout));
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayClearLayout(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "layout id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->ClearLayout(id);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetGeneratorPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t kind = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "generator pipeline kind", &kind, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string format_name;
	if (!ReadString(context, Arg(context, argc, argv, 1), &format_name, exception))
		return JSValueMakeUndefined(context);
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (!TextureFormatFromString(format_name, &format)) {
		ThrowTypeError(context, exception, "unknown texture format " + format_name);
		return JSValueMakeUndefined(context);
	}
	JSValueRef pipeline_value = Arg(context, argc, argv, 2);
	if (IsUndefinedOrNull(context, pipeline_value)) {
		holder->session->SetGeneratorPipeline(kind, format, nullptr);
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<RenderPipeline> pipeline;
	if (!ReadRenderPipelineObject(context, pipeline_value, &pipeline, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->SetGeneratorPipeline(kind, format, std::move(pipeline));
	return JSValueMakeUndefined(context);
}

bool ReadObjectProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSObjectRef* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!GetProperty(context, object, name, &value, exception)) return false;
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, std::string("expected an object for ") + name);
		return false;
	}
	*out = JSValueToObject(context, value, exception);
	return *out != nullptr && (exception == nullptr || *exception == nullptr);
}

bool ReadResourceValue(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	JSValueRef* out, JSValueRef* exception) {
	if (!GetProperty(context, object, name, out, exception)) return false;
	if (IsUndefinedOrNull(context, *out)) {
		if (required) {
			ThrowTypeError(context, exception, std::string("missing sky map field ") + name);
			return false;
		}
		*out = nullptr;
	}
	return true;
}

bool ReadTextureField(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	std::shared_ptr<Texture>* out, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadResourceValue(context, object, name, required, &value, exception)) return false;
	if (value == nullptr) {
		out->reset();
		return true;
	}
	return ReadTextureObject(context, value, out, exception);
}

bool ReadBufferField(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	std::shared_ptr<Buffer>* out, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadResourceValue(context, object, name, required, &value, exception)) return false;
	if (value == nullptr) {
		out->reset();
		return true;
	}
	return ReadBufferObject(context, value, out, exception);
}

bool ReadPipelineField(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	std::shared_ptr<RenderPipeline>* out, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadResourceValue(context, object, name, required, &value, exception)) return false;
	if (value == nullptr) {
		out->reset();
		return true;
	}
	return ReadRenderPipelineObject(context, value, out, exception);
}

bool ReadTextureViewField(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	std::shared_ptr<TextureView>* out, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadResourceValue(context, object, name, required, &value, exception)) return false;
	if (value == nullptr) {
		out->reset();
		return true;
	}
	return ReadTextureViewObject(context, value, out, exception);
}

bool ReadGroupField(
	JSContextRef context, JSObjectRef object, const char* name, bool required,
	std::shared_ptr<BindGroup>* out, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadResourceValue(context, object, name, required, &value, exception)) return false;
	if (value == nullptr) {
		out->reset();
		return true;
	}
	return ReadBindGroupObject(context, value, out, exception);
}

JSValueRef ReplayGeneratorHandles(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t, const JSValueRef[],
	JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot create the generator handle counts");
		return JSValueMakeUndefined(context);
	}
	if (!SetNumberProperty(context, result, "skyMaps", holder->session->SkyMapCount(), exception) ||
		!SetNumberProperty(
			context, result, "mipChains", holder->session->MipChainCount(), exception) ||
		!SetNumberProperty(
			context, result, "probeFilters", holder->session->ProbeFilterCount(), exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

JSValueRef ReplayGeneratorSetupCalls(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t, const JSValueRef[],
	JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeNumber(
		context, static_cast<double>(holder->session->GeneratorSetupCalls()));
}

JSValueRef ReplaySetProbeFilter(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef draws_value = Arg(context, argc, argv, 0);
	if (draws_value == nullptr || !JSValueIsArray(context, draws_value)) {
		ThrowTypeError(context, exception, "setProbeFilter needs an array of draws");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef array = JSValueToObject(context, draws_value, exception);
	if (array == nullptr) return JSValueMakeUndefined(context);
	JSValueRef length_value = nullptr;
	if (!GetProperty(context, array, "length", &length_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t count = 0;
	if (!ReadUint32(context, length_value, "probe filter draw count", &count, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<ProbeDraw> draws;
	draws.reserve(count);
	for (uint32_t i = 0; i < count; i++) {
		JSValueRef item = JSObjectGetPropertyAtIndex(context, array, i, exception);
		if (item == nullptr || (exception != nullptr && *exception != nullptr)) {
			return JSValueMakeUndefined(context);
		}
		if (!JSValueIsObject(context, item)) {
			ThrowTypeError(context, exception, "expected a probe filter draw object");
			return JSValueMakeUndefined(context);
		}
		JSObjectRef draw_object = JSValueToObject(context, item, exception);
		if (draw_object == nullptr) return JSValueMakeUndefined(context);
		ProbeDraw draw;
		JSValueRef value = nullptr;
		if (!ReadTextureViewField(context, draw_object, "view", true, &draw.view, exception) ||
			!ReadPipelineField(context, draw_object, "pipeline", true, &draw.pipeline, exception) ||
			!ReadGroupField(context, draw_object, "group", true, &draw.group, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (!GetProperty(context, draw_object, "offset", &value, exception) ||
			!ReadUint32(context, value, "probe filter offset", &draw.offset, exception)) {
			return JSValueMakeUndefined(context);
		}
		draws.push_back(std::move(draw));
	}
	std::string error;
	if (!holder->session->SetProbeFilter(std::move(draws), &error)) {
		ThrowError(
			context, exception, error.empty() ? "the probe filter was not registered" : error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetSkyMap(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t target_id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "sky map target", &target_id, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef bundle = ToObject(
		context, Arg(context, argc, argv, 1), "sky map resources", exception);
	if (bundle == nullptr) return JSValueMakeUndefined(context);
	SkyMapResources resources;
	const auto read_number = [&](const char* name, uint32_t* out) -> bool {
		JSValueRef value = nullptr;
		if (!GetProperty(context, bundle, name, &value, exception)) return false;
		return ReadUint32(context, value, name, out, exception);
	};
	if (!read_number("panoramaId", &resources.panorama_id) ||
		!read_number("noiseId", &resources.noise_id) ||
		!read_number("layerId", &resources.layer_id) ||
		!read_number("lightId", &resources.light_id) ||
		!read_number("cloudSteps", &resources.cloud_steps)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReadTextureField(context, bundle, "chain", true, &resources.chain, exception) ||
		!ReadTextureField(context, bundle, "fresh", true, &resources.fresh, exception) ||
		!ReadTextureField(context, bundle, "staging", true, &resources.staging, exception) ||
		!ReadTextureField(context, bundle, "captureTarget", false, &resources.capture_target, exception) ||
		!ReadBufferField(context, bundle, "strip", true, &resources.strip, exception) ||
		!ReadBufferField(context, bundle, "finished", true, &resources.finished, exception) ||
		!ReadBufferField(context, bundle, "uniforms", true, &resources.uniforms, exception) ||
		!ReadBufferField(context, bundle, "sky", true, &resources.sky, exception) ||
		!ReadBufferField(context, bundle, "layerValues", true, &resources.layer_values, exception) ||
		!ReadBufferField(context, bundle, "captureStep", true, &resources.capture_step, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef pipelines = nullptr;
	JSObjectRef groups = nullptr;
	if (!ReadObjectProperty(context, bundle, "pipelines", &pipelines, exception) ||
		!ReadObjectProperty(context, bundle, "groups", &groups, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReadPipelineField(context, pipelines, "sky", true, &resources.pipeline_sky, exception) ||
		!ReadPipelineField(context, pipelines, "panorama", true, &resources.pipeline_panorama, exception) ||
		!ReadPipelineField(context, pipelines, "blend", true, &resources.pipeline_blend, exception) ||
		!ReadPipelineField(context, pipelines, "prefilter", true, &resources.pipeline_prefilter, exception) ||
		!ReadPipelineField(context, pipelines, "layerSky", false, &resources.pipeline_layer_sky, exception) ||
		!ReadPipelineField(context, pipelines, "layerPanorama", false, &resources.pipeline_layer_panorama, exception) ||
		!ReadPipelineField(context, pipelines, "feedback", false, &resources.pipeline_feedback, exception) ||
		!ReadPipelineField(context, pipelines, "cloudSky", false, &resources.pipeline_cloud_sky, exception) ||
		!ReadPipelineField(context, pipelines, "cloudPanorama", false, &resources.pipeline_cloud_panorama, exception) ||
		!ReadGroupField(context, groups, "sky", true, &resources.group_sky, exception) ||
		!ReadGroupField(context, groups, "chain", true, &resources.group_chain, exception) ||
		!ReadGroupField(context, groups, "blend", true, &resources.group_blend, exception) ||
		!ReadGroupField(context, groups, "layerSky", false, &resources.group_layer_sky, exception) ||
		!ReadGroupField(context, groups, "layerPanorama", false, &resources.group_layer_panorama, exception) ||
		!ReadGroupField(context, groups, "panorama", false, &resources.group_panorama, exception) ||
		!ReadGroupField(context, groups, "cloudSky", false, &resources.group_cloud_sky, exception) ||
		!ReadGroupField(context, groups, "cloudPanorama", false, &resources.group_cloud_panorama, exception) ||
		!ReadGroupField(context, groups, "noise", false, &resources.group_noise, exception) ||
		!ReadGroupField(context, groups, "capture", false, &resources.group_capture, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->session->SetSkyMap(target_id, std::move(resources), &error)) {
		ThrowError(context, exception, error.empty() ? "the sky map was not registered" : error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetRenderPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "pipeline id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef pipeline_value = Arg(context, argc, argv, 1);
	const bool lines = argc > 2 && JSValueToBoolean(context, argv[2]);
	if (IsUndefinedOrNull(context, pipeline_value)) {
		holder->session->SetRenderPipelineSlot(id, nullptr, lines);
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<RenderPipeline> pipeline;
	if (!ReadRenderPipelineObject(context, pipeline_value, &pipeline, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->SetRenderPipelineSlot(id, std::move(pipeline), lines);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayClearRenderPipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "pipeline id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->ClearRenderPipeline(id);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetComputePipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "pipeline id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef pipeline_value = Arg(context, argc, argv, 1);
	if (IsUndefinedOrNull(context, pipeline_value)) {
		holder->session->SetComputePipelineSlot(id, nullptr);
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<ComputePipeline> pipeline;
	if (!ReadComputePipelineObject(context, pipeline_value, &pipeline, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->SetComputePipelineSlot(id, std::move(pipeline));
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayClearComputePipeline(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "pipeline id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->ClearComputePipeline(id);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetImage(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	uint32_t width = 0;
	uint32_t height = 0;
	uint32_t format = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "image id", &id, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 1), "image width", &width, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 2), "image height", &height, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 3), "image format", &format, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (format != 2 && format != 3) {
		ThrowTypeError(context, exception, "the replay image format must be RGBA8 or BGRA8");
		return JSValueMakeUndefined(context);
	}
	if (width == 0 || height == 0) {
		ThrowTypeError(context, exception, "the replay image has no pixels");
		return JSValueMakeUndefined(context);
	}
	const uint64_t pixel_count = static_cast<uint64_t>(width) * height;
	if (pixel_count > std::numeric_limits<size_t>::max() / 4) {
		ThrowTypeError(context, exception, "the replay image is too large");
		return JSValueMakeUndefined(context);
	}
	const uint64_t expected = pixel_count * 4;
	std::vector<uint8_t> pixels;
	if (!ReadByteData(*holder->loop, Arg(context, argc, argv, 4), &pixels, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (pixels.size() != expected) {
		ThrowTypeError(context, exception, "the replay image pixels do not match its size");
		return JSValueMakeUndefined(context);
	}
	holder->session->SetImage(id, width, height, format, std::move(pixels));
	return JSValueMakeUndefined(context);
}

void InstallReplayCallbacks(ReplayHolder& holder) {
	std::weak_ptr<ReplayHolder> weak = holder.shared_from_this();
	holder.session->SetPipelineCallback(
		[weak](uint32_t op, const uint32_t* operands, uint32_t length, std::string* error) {
			auto alive = weak.lock();
			if (!alive) {
				if (error != nullptr) *error = "the replay session is inactive";
				return false;
			}
			return InvokeReplayCallback(*alive, alive->pipeline_callback, op, operands, length, error);
		});
	holder.session->SetGeneratorCallback(
		[weak](uint32_t op, const uint32_t* operands, uint32_t length, std::string* error) {
			auto alive = weak.lock();
			if (!alive) {
				if (error != nullptr) *error = "the replay session is inactive";
				return false;
			}
			return InvokeReplayCallback(*alive, alive->generator_callback, op, operands, length, error);
		});
	holder.session->SetImageResolver(
		[weak](uint32_t id, std::string* error) {
			auto alive = weak.lock();
			if (!alive) {
				if (error != nullptr) *error = "the replay session is inactive";
				return false;
			}
			return InvokeIdResolver(
				*alive, alive->image_resolver, id,
				"draw list names image ", "draw list image ", error);
		});
	holder.session->SetImageReleaseCallback(
		[weak](uint32_t id) {
			auto alive = weak.lock();
			if (!alive || alive->destroy_pending || alive->image_release == nullptr ||
				alive->loop == nullptr) {
				return;
			}
			JSContextRef ctx = alive->loop->context();
			JSValueRef argument = JSValueMakeNumber(ctx, static_cast<double>(id));
			JSValueRef failure = nullptr;
			JSObjectRef callback = alive->image_release;
			JSValueProtect(ctx, callback);
			JSObjectCallAsFunction(ctx, callback, nullptr, 1, &argument, &failure);
			JSValueUnprotect(ctx, callback);
			if (failure != nullptr) alive->loop->ReportException(ctx, failure, "replay image release");
		});
	holder.session->SetLayoutResolver(
		[weak](uint32_t id, std::string* error) {
			auto alive = weak.lock();
			if (!alive) {
				if (error != nullptr) *error = "the replay session is inactive";
				return false;
			}
			return InvokeIdResolver(
				*alive, alive->layout_resolver, id,
				"draw list names bind group layout ", "draw list bind group layout ", error);
		});
}

JSValueRef ReplayClearImage(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "image id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->ClearImage(id);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplaySetCallbacks(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef options = ToObject(context, Arg(context, argc, argv, 0), "callbacks", exception);
	if (options == nullptr) return JSValueMakeUndefined(context);
	if (!ReplaceCallback(
			context, options, "pipeline", *holder, &holder->pipeline_callback, exception) ||
		!ReplaceCallback(
			context, options, "generator", *holder, &holder->generator_callback, exception) ||
		!ReplaceCallback(
			context, options, "generatorSetup", *holder, &holder->generator_setup_callback,
			exception) ||
		!ReplaceCallback(
			context, options, "imageResolver", *holder, &holder->image_resolver, exception) ||
		!ReplaceCallback(
			context, options, "imageRelease", *holder, &holder->image_release, exception) ||
		!ReplaceCallback(
			context, options, "layoutResolver", *holder, &holder->layout_resolver, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->generator_setup_callback == nullptr) {
		holder->session->SetGeneratorSetupCallback({});
	} else {
		std::weak_ptr<ReplayHolder> weak = holder;
		holder->session->SetGeneratorSetupCallback(
			[weak](uint32_t op, const uint32_t* operands, uint32_t length,
				std::string* error) -> ReplaySession::GeneratorSetupResult {
				auto alive = weak.lock();
				if (!alive) {
					if (error != nullptr) *error = "the replay session is inactive";
					return ReplaySession::GeneratorSetupResult::Error;
				}
				return InvokeGeneratorSetupCallback(
					*alive, alive->generator_setup_callback, op, operands, length, error);
			});
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayTexture(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "texture id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	auto texture = holder->session->FindTexture(id);
	if (!texture) return JSValueMakeNull(context);
	JSObjectRef object = MakeTextureObject(*holder->loop, texture, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef ReplayTextureToken(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "texture id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeNumber(context, static_cast<double>(holder->session->TextureToken(id)));
}

JSValueRef ReplayBuffer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t id = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "buffer id", &id, exception)) {
		return JSValueMakeUndefined(context);
	}
	auto buffer = holder->session->FindBuffer(id);
	if (!buffer) return JSValueMakeNull(context);
	JSObjectRef object = MakeBufferObject(*holder->loop, buffer, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef ReplayEncoder(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	auto encoder = holder->session->GetEncoder(&error);
	if (!encoder) {
		ThrowError(context, exception, error.empty() ? "cannot open the replay encoder" : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = MakeCommandEncoderObject(*holder->loop, encoder, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef ReplaySetCaptureTarget(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef value = Arg(context, argc, argv, 0);
	if (IsUndefinedOrNull(context, value)) {
		holder->session->ClearCaptureTarget();
		return JSValueMakeUndefined(context);
	}
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected a GPUTexture or null");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return JSValueMakeUndefined(context);
	std::shared_ptr<TextureHolder> texture_holder;
	if (!GetHolder(context, object, HolderKind::Texture, &texture_holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!texture_holder->texture) {
		ThrowError(context, exception, "the capture texture is not active");
		return JSValueMakeUndefined(context);
	}
	holder->session->SetCaptureTarget(texture_holder->texture);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayClearCaptureTarget(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	holder->session->ClearCaptureTarget();
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayExecute(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->busy) {
		ThrowError(context, exception, "the replay session is already executing");
		return JSValueMakeUndefined(context);
	}
	if (!holder->state) {
		ThrowError(context, exception, "the replay state is missing");
		return JSValueMakeUndefined(context);
	}
	JSValueRef words_value = Arg(context, argc, argv, 0);
	JSValueRef memory_value = Arg(context, argc, argv, 3);
	JSValueRef control_value = Arg(context, argc, argv, 4);
	if (words_value == nullptr || !JSValueIsObject(context, words_value)) {
		ThrowTypeError(context, exception, "expected a Uint32Array of draw list words");
		return JSValueMakeUndefined(context);
	}
	JSValueRef words_type_exception = nullptr;
	const JSTypedArrayType words_type =
		JSValueGetTypedArrayType(context, words_value, &words_type_exception);
	if (words_type_exception != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = words_type_exception;
		return JSValueMakeUndefined(context);
	}
	if (words_type != kJSTypedArrayTypeUint32Array) {
		ThrowTypeError(context, exception, "expected a Uint32Array of draw list words");
		return JSValueMakeUndefined(context);
	}
	const uint8_t* words_bytes = nullptr;
	size_t words_bytes_len = 0;
	std::vector<uint8_t> words_fallback;
	if (!ReadByteView(*holder->loop, words_value, &words_bytes, &words_bytes_len, &words_fallback,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	if (words_bytes_len % 4 != 0 || (words_bytes_len > 0 && words_bytes == nullptr)) {
		ThrowTypeError(context, exception, "the draw list words are not 32-bit aligned");
		return JSValueMakeUndefined(context);
	}
	uint64_t start = 0;
	uint64_t end = 0;
	if (!ReadUnsigned(context, Arg(context, argc, argv, 1), "start word", &start, exception) ||
		!ReadUnsigned(context, Arg(context, argc, argv, 2), "end word", &end, exception)) {
		return JSValueMakeUndefined(context);
	}
	const size_t words_len = words_bytes_len / 4;
	if (start > end || end > words_len || end > 0xffffffffull || start > 0xffffffffull) {
		ThrowTypeError(context, exception, "the replay word range is outside the draw list");
		return JSValueMakeUndefined(context);
	}
	const uint8_t* memory_bytes = nullptr;
	size_t memory_len = 0;
	std::vector<uint8_t> memory_fallback;
	if (!ReadByteView(*holder->loop, memory_value, &memory_bytes, &memory_len, &memory_fallback,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	if (memory_fallback.data() != nullptr && !memory_fallback.empty()) {
		ThrowTypeError(context, exception, "the engine memory must be an ArrayBuffer");
		return JSValueMakeUndefined(context);
	}
	const uint8_t* control_bytes = nullptr;
	size_t control_len = 0;
	std::vector<uint8_t> control_fallback;
	if (!ReadByteView(*holder->loop, control_value, &control_bytes, &control_len, &control_fallback,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!control_fallback.empty() || control_len % 4 != 0 ||
		(control_len > 0 && (control_bytes == nullptr ||
			reinterpret_cast<uintptr_t>(control_bytes) % alignof(int32_t) != 0))) {
		ThrowTypeError(context, exception, "the control slots are not a 32-bit buffer");
		return JSValueMakeUndefined(context);
	}
	JSValueRef control_buffer = nullptr;
	if (!UnderlyingArrayBuffer(context, control_value, &control_buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->control_buffer != control_buffer) {
		ReplaceProtected(*holder, &holder->control_buffer, nullptr);
		JSObjectRef buffer_object = JSValueToObject(context, control_buffer, exception);
		if (buffer_object == nullptr) return JSValueMakeUndefined(context);
		ReplaceProtected(*holder, &holder->control_buffer, buffer_object);
	}
	const bool draws =
		argc <= 5 || IsUndefinedOrNull(context, argv[5]) || JSValueToBoolean(context, argv[5]);
	const bool capture = argc > 6 && JSValueToBoolean(context, argv[6]);
	holder->session->BeginFrame();
	const bool drawn_frame = draws && !capture;
	holder->session->SetFrameDraws(drawn_frame);
	N3dReplayStats stats{};
	holder->busy = true;
	const uint32_t status = null3d_replay_execute(
		holder->state, holder->session.get(),
		words_bytes != nullptr ? reinterpret_cast<const uint32_t*>(words_bytes) : nullptr,
		static_cast<uint32_t>(words_len), static_cast<uint32_t>(start),
		static_cast<uint32_t>(end), memory_bytes, static_cast<uint64_t>(memory_len),
		control_bytes != nullptr ? reinterpret_cast<int32_t*>(const_cast<uint8_t*>(control_bytes))
								 : nullptr,
		static_cast<uint32_t>(control_len / 4), draws ? 1 : 0, capture ? 1 : 0, &stats);
	holder->session->SetFrameDraws(false);
	std::string message;
	if (status != 0) {
		if (holder->state != nullptr) {
			const char* last = null3d_replay_last_error(holder->state);
			if (last != nullptr) message = last;
		}
		if (message.empty() && holder->session) message = holder->session->error();
		if (message.empty()) message = "the replay failed";
		if (holder->state != nullptr) {
			const uint32_t op = null3d_replay_last_error_op(holder->state);
			const uint32_t word = null3d_replay_last_error_word(holder->state);
			if (op != 0 || word != 0) {
				message +=
					" (command " + std::to_string(op) + " at word " + std::to_string(word) + ")";
			}
		}
	}
	const bool destroy = holder->destroy_pending;
	holder->destroy_pending = false;
	holder->busy = false;
	if (destroy) ClearReplaySession(*holder);
	if (status != 0) {
		ThrowError(context, exception, message);
		return JSValueMakeUndefined(context);
	}
	(void)stats;
	return JSValueMakeUndefined(context);
}

bool ReplayTimerAllowed(
	JSContextRef context, const std::shared_ptr<ReplayHolder>& holder, JSValueRef* exception) {
	if (!holder->busy) return true;
	ThrowError(context, exception, "the replay session is executing");
	return false;
}

JSValueRef ReplayStartTimer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception) ||
		!ReplayTimerAllowed(context, holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string error;
	if (!holder->session->StartTimer(&error)) {
		ThrowError(context, exception, error.empty() ? "the replay timer did not start" : error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayBeginTimerFrame(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception) ||
		!ReplayTimerAllowed(context, holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t frame = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 0), "timer frame", &frame, exception)) {
		return JSValueMakeUndefined(context);
	}
	bool ring_full = false;
	std::string error;
	if (!holder->session->BeginTimerFrame(frame, &ring_full, &error)) {
		if (ring_full) return JSValueMakeBoolean(context, false);
		ThrowError(
			context, exception,
			error.empty() ? "cannot begin the replay timer frame" : error);
		return JSValueMakeUndefined(context);
	}
	return JSValueMakeBoolean(context, true);
}

JSValueRef ReplayTimerReady(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReplayTimerAllowed(context, holder, exception)) return JSValueMakeUndefined(context);
	return JSValueMakeBoolean(context, holder->session->TimerReady());
}

JSValueRef ReplayTimerReadyCount(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReplayTimerAllowed(context, holder, exception)) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(
		context, static_cast<double>(holder->session->TimerReadyCount()));
}

JSValueRef ReplayTimerResult(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReplayTimerAllowed(context, holder, exception)) return JSValueMakeUndefined(context);
	if (!holder->session->TimerReady()) return JSValueMakeNull(context);
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create the replay timer result object");
		return JSValueMakeUndefined(context);
	}
	const auto make_numbers = [&](const std::vector<double>& values) -> JSObjectRef {
		std::vector<JSValueRef> items;
		items.reserve(values.size());
		for (double value : values) items.push_back(JSValueMakeNumber(context, value));
		return JSObjectMakeArray(
			context, items.size(), items.empty() ? nullptr : items.data(), exception);
	};
	const auto make_words = [&](const std::vector<uint32_t>& values) -> JSObjectRef {
		std::vector<JSValueRef> items;
		items.reserve(values.size());
		for (uint32_t value : values)
			items.push_back(JSValueMakeNumber(context, static_cast<double>(value)));
		return JSObjectMakeArray(
			context, items.size(), items.empty() ? nullptr : items.data(), exception);
	};
	JSObjectRef times = make_numbers(holder->session->TimerTimes());
	JSObjectRef labels = make_words(holder->session->TimerPassLabels());
	JSObjectRef scopes = make_words(holder->session->TimerPassScopes());
	if (times == nullptr || labels == nullptr || scopes == nullptr ||
		(exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	if (!SetNumberProperty(
			context, object, "frame", holder->session->TimerResultFrame(), exception) ||
		!SetNumberProperty(
			context, object, "slot", holder->session->TimerResultSlot(), exception) ||
		!SetNumberProperty(
			context, object, "passCount", holder->session->TimerPassCount(), exception) ||
		!SetNumberProperty(
			context, object, "renderMask", holder->session->TimerRenderMask(), exception) ||
		!SetJsProperty(context, object, "times", times, exception) ||
		!SetJsProperty(context, object, "passLabels", labels, exception) ||
		!SetJsProperty(context, object, "passScopes", scopes, exception)) {
		return JSValueMakeUndefined(context);
	}
	return object;
}

JSValueRef ReplayConsumeTimer(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReplayTimerAllowed(context, holder, exception)) return JSValueMakeUndefined(context);
	holder->session->TimerConsume();
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayCancelTimerFrame(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!ReplayTimerAllowed(context, holder, exception)) return JSValueMakeUndefined(context);
	holder->session->CancelTimerFrame();
	return JSValueMakeUndefined(context);
}

bool WriteReplayStats(
	JSContextRef context, const std::shared_ptr<ReplayHolder>& holder, JSObjectRef object,
	JSValueRef* exception) {
	N3dReplayStats stats{};
	null3d_replay_state_stats(holder->state, &stats);
	const struct {
		const char* name;
		double value;
	} fields[] = {
		{"uploadBytes", static_cast<double>(stats.upload_bytes)},
		{"drawCalls", static_cast<double>(stats.draw_calls)},
		{"dispatches", static_cast<double>(stats.dispatches)},
		{"pipelines", static_cast<double>(stats.pipelines)},
		{"objects", static_cast<double>(stats.objects)},
		{"skippedDraws", static_cast<double>(stats.skipped_draws)},
		{"triangles", static_cast<double>(stats.triangles)},
		{"instances", static_cast<double>(stats.instances)},
		{"submits", static_cast<double>(stats.submits)},
		{"bufferBytes", static_cast<double>(holder->session->BufferBytes())},
		{"textureBytes", static_cast<double>(holder->session->TextureBytes())},
	};
	for (const auto& field : fields) {
		if (!SetNumberProperty(context, object, field.name, field.value, exception)) return false;
	}
	return true;
}

JSValueRef ReplayStats(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->busy) {
		ThrowError(context, exception, "the replay session is executing");
		return JSValueMakeUndefined(context);
	}
	if (holder->state == nullptr) {
		ThrowError(context, exception, "the replay state is missing");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create the replay statistics object");
		return JSValueMakeUndefined(context);
	}
	if (!WriteReplayStats(context, holder, object, exception)) return JSValueMakeUndefined(context);
	return object;
}

JSValueRef ReplayStatsInto(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->busy) {
		ThrowError(context, exception, "the replay session is executing");
		return JSValueMakeUndefined(context);
	}
	if (holder->state == nullptr) {
		ThrowError(context, exception, "the replay state is missing");
		return JSValueMakeUndefined(context);
	}
	JSValueRef target_value = Arg(context, argc, argv, 0);
	if (target_value == nullptr || !JSValueIsObject(context, target_value)) {
		ThrowTypeError(context, exception, "expected an object for the replay statistics");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef object = JSValueToObject(context, target_value, exception);
	if (object == nullptr) return JSValueMakeUndefined(context);
	if (!WriteReplayStats(context, holder, object, exception)) return JSValueMakeUndefined(context);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayResetStats(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetReplayHolder(context, this_object, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (holder->busy) {
		ThrowError(context, exception, "the replay session is executing");
		return JSValueMakeUndefined(context);
	}
	if (holder->state == nullptr) {
		ThrowError(context, exception, "the replay state is missing");
		return JSValueMakeUndefined(context);
	}
	null3d_replay_state_reset_stats(holder->state);
	return JSValueMakeUndefined(context);
}

JSValueRef ReplayDestroy(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t,
	const JSValueRef[], JSValueRef* exception) {
	std::shared_ptr<ReplayHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::ReplaySession, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder) return JSValueMakeUndefined(context);
	if (holder->busy) {
		holder->destroy_pending = true;
		return JSValueMakeUndefined(context);
	}
	ClearReplaySession(*holder);
	return JSValueMakeUndefined(context);
}

JSClassRef ReplaySessionClass() {
	static const JSStaticFunction functions[] = {
		{"registerLayout", &ReplayRegisterLayout, kJSPropertyAttributeNone},
		{"clearLayout", &ReplayClearLayout, kJSPropertyAttributeNone},
		{"setGeneratorPipeline", &ReplaySetGeneratorPipeline, kJSPropertyAttributeNone},
		{"setSkyMap", &ReplaySetSkyMap, kJSPropertyAttributeNone},
		{"setProbeFilter", &ReplaySetProbeFilter, kJSPropertyAttributeNone},
		{"generatorSetupCalls", &ReplayGeneratorSetupCalls, kJSPropertyAttributeNone},
		{"generatorHandles", &ReplayGeneratorHandles, kJSPropertyAttributeNone},
		{"setRenderPipeline", &ReplaySetRenderPipeline, kJSPropertyAttributeNone},
		{"clearRenderPipeline", &ReplayClearRenderPipeline, kJSPropertyAttributeNone},
		{"setComputePipeline", &ReplaySetComputePipeline, kJSPropertyAttributeNone},
		{"clearComputePipeline", &ReplayClearComputePipeline, kJSPropertyAttributeNone},
		{"setImage", &ReplaySetImage, kJSPropertyAttributeNone},
		{"clearImage", &ReplayClearImage, kJSPropertyAttributeNone},
		{"setCallbacks", &ReplaySetCallbacks, kJSPropertyAttributeNone},
		{"texture", &ReplayTexture, kJSPropertyAttributeNone},
		{"textureToken", &ReplayTextureToken, kJSPropertyAttributeNone},
		{"buffer", &ReplayBuffer, kJSPropertyAttributeNone},
		{"encoder", &ReplayEncoder, kJSPropertyAttributeNone},
		{"setCaptureTarget", &ReplaySetCaptureTarget, kJSPropertyAttributeNone},
		{"clearCaptureTarget", &ReplayClearCaptureTarget, kJSPropertyAttributeNone},
		{"execute", &ReplayExecute, kJSPropertyAttributeNone},
		{"stats", &ReplayStats, kJSPropertyAttributeNone},
		{"statsInto", &ReplayStatsInto, kJSPropertyAttributeNone},
		{"resetStats", &ReplayResetStats, kJSPropertyAttributeNone},
		{"startTimer", &ReplayStartTimer, kJSPropertyAttributeNone},
		{"beginTimerFrame", &ReplayBeginTimerFrame, kJSPropertyAttributeNone},
		{"timerReady", &ReplayTimerReady, kJSPropertyAttributeNone},
		{"timerReadyCount", &ReplayTimerReadyCount, kJSPropertyAttributeNone},
		{"timerResult", &ReplayTimerResult, kJSPropertyAttributeNone},
		{"consumeTimer", &ReplayConsumeTimer, kJSPropertyAttributeNone},
		{"cancelTimerFrame", &ReplayCancelTimerFrame, kJSPropertyAttributeNone},
		{"destroy", &ReplayDestroy, kJSPropertyAttributeNone},
		{nullptr, nullptr, 0},
	};
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "Null3dReplaySession";
		definition.finalize = &FinalizeObject;
		definition.staticFunctions = functions;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSValueRef GpuReplayCreate(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	if (argc < 3) {
		ThrowTypeError(context, exception, "gpuReplay.create needs a device, context and format");
		return JSValueMakeUndefined(context);
	}
	JSValueRef device_value = Arg(context, argc, argv, 0);
	if (device_value == nullptr || !JSValueIsObject(context, device_value)) {
		ThrowTypeError(context, exception, "gpuReplay.create needs a GPUDevice");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef device_object = JSValueToObject(context, device_value, exception);
	if (device_object == nullptr) return JSValueMakeUndefined(context);
	std::shared_ptr<DeviceHolder> device_holder;
	if (!GetHolder(context, device_object, HolderKind::Device, &device_holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!device_holder->device || !device_holder->loop) {
		ThrowError(context, exception, "the device is not active");
		return JSValueMakeUndefined(context);
	}
	std::shared_ptr<CanvasContext> canvas;
	JSValueRef context_value = Arg(context, argc, argv, 1);
	if (!IsUndefinedOrNull(context, context_value)) {
		if (!JSValueIsObject(context, context_value)) {
			ThrowTypeError(context, exception, "gpuReplay.create needs a GPUCanvasContext or null");
			return JSValueMakeUndefined(context);
		}
		JSObjectRef context_object = JSValueToObject(context, context_value, exception);
		if (context_object == nullptr) return JSValueMakeUndefined(context);
		std::shared_ptr<CanvasContextHolder> canvas_holder;
		if (!GetHolder(context, context_object, HolderKind::CanvasContext, &canvas_holder, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (!canvas_holder->context) {
			ThrowError(context, exception, "the canvas context is not active");
			return JSValueMakeUndefined(context);
		}
		canvas = canvas_holder->context;
	}
	std::string format_name;
	if (!ReadString(context, Arg(context, argc, argv, 2), &format_name, exception)) {
		return JSValueMakeUndefined(context);
	}
	WGPUTextureFormat format = WGPUTextureFormat_Undefined;
	if (format_name.empty() || !TextureFormatFromString(format_name, &format)) {
		ThrowTypeError(context, exception, "unknown canvas format " + format_name);
		return JSValueMakeUndefined(context);
	}
	auto holder = std::make_shared<ReplayHolder>();
	holder->loop = device_holder->loop;
	holder->session = std::make_shared<ReplaySession>(device_holder->device, canvas, format);
	holder->state = null3d_replay_state_create();
	if (holder->state == nullptr) {
		ThrowError(context, exception, "cannot create the replay state");
		return JSValueMakeUndefined(context);
	}
	InstallReplayCallbacks(*holder);
	JSObjectRef object = MakeObject(
		context, ReplaySessionClass(),
		new ObjectHolder<std::shared_ptr<ReplayHolder>>(HolderKind::ReplaySession, holder));
	if (object == nullptr) {
		ThrowError(context, exception, "cannot create the replay session object");
		return JSValueMakeUndefined(context);
	}
	return object;
}

bool InstallConstants(JSContextRef context, JSValueRef* exception) {
	const struct {
		const char* name;
		std::vector<std::pair<const char*, double>> values;
	} groups[] = {
		{"GPUBufferUsage",
		 {
			 {"MAP_READ", 1},
			 {"MAP_WRITE", 2},
			 {"COPY_SRC", 4},
			 {"COPY_DST", 8},
			 {"INDEX", 16},
			 {"VERTEX", 32},
			 {"UNIFORM", 64},
			 {"STORAGE", 128},
			 {"INDIRECT", 256},
			 {"QUERY_RESOLVE", 512},
		 }},
		{"GPUTextureUsage",
		 {
			 {"COPY_SRC", 1},
			 {"COPY_DST", 2},
			 {"TEXTURE_BINDING", 4},
			 {"STORAGE_BINDING", 8},
			 {"RENDER_ATTACHMENT", 16},
			 {"TRANSIENT_ATTACHMENT", 32},
		 }},
		{"GPUShaderStage", {{"VERTEX", 1}, {"FRAGMENT", 2}, {"COMPUTE", 4}}},
		{"GPUMapMode", {{"READ", 1}, {"WRITE", 2}}},
	};
	JSObjectRef global = JSContextGetGlobalObject(context);
	for (const auto& group : groups) {
		JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
		if (object == nullptr) {
			ThrowError(context, exception, "cannot create a WebGPU constants object");
			return false;
		}
		for (const auto& entry : group.values) {
			if (!SetNumberProperty(context, object, entry.first, entry.second, exception)) {
				return false;
			}
		}
		if (!SetJsProperty(context, global, group.name, object, exception)) return false;
	}
	return true;
}

} // namespace

bool InstallWebGpuHooks(
	EventLoop& loop, JSObjectRef controls, std::shared_ptr<Bridge> bridge,
	JSValueRef* exception) {
	JSContextRef context = loop.context();
	if (!bridge) {
		ThrowError(context, exception, "the WebGPU bridge is missing");
		return false;
	}
	if (!InstallConstants(context, exception)) return false;
	{
		JSObjectRef global = JSContextGetGlobalObject(context);
		JSValueRef argument = global;
		JSValueRef failure = nullptr;
		loop.CallHelper("installGpuErrorGlobals", 1, &argument, &failure);
		if (failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = failure;
			return false;
		}
	}
	auto holder = std::make_shared<GpuHolder>();
	holder->bridge = std::move(bridge);
	holder->loop = &loop;
	JSObjectRef gpu = MakeObject(
		context, GpuClass(),
		new ObjectHolder<std::shared_ptr<GpuHolder>>(HolderKind::Gpu, holder));
	if (gpu == nullptr) {
		ThrowError(context, exception, "cannot create the WebGPU object");
		return false;
	}
	JSValueRef wgsl_features = nullptr;
	JSObjectRef feature_set = MakeStringSet(loop, {}, &wgsl_features);
	if (feature_set == nullptr) {
		if (exception != nullptr && *exception == nullptr && wgsl_features != nullptr) {
			*exception = wgsl_features;
		}
		return false;
	}
	if (!SetJsProperty(context, gpu, "wgslLanguageFeatures", feature_set, exception)) {
		return false;
	}
	if (!SetJsProperty(context, controls, "gpu", gpu, exception)) return false;
	JSObjectRef replay = JSObjectMake(context, nullptr, nullptr);
	if (replay == nullptr) {
		ThrowError(context, exception, "cannot create the WebGPU replay hook");
		return false;
	}
	if (!SetNumberProperty(context, replay, "abi", 1, exception) ||
		!InstallJsFunction(context, replay, "create", &GpuReplayCreate, exception) ||
		!SetJsProperty(context, controls, "gpuReplay", replay, exception)) {
		return false;
	}
	JSObjectRef factory = MakeObject(
		context, CanvasFactoryClass(),
		new ObjectHolder<std::shared_ptr<GpuHolder>>(HolderKind::CanvasFactory, holder));
	if (factory == nullptr) {
		ThrowError(context, exception, "cannot create the canvas context factory");
		return false;
	}
	if (!SetJsProperty(context, controls, "createCanvasContext", factory, exception)) return false;
	JSObjectRef global = JSContextGetGlobalObject(context);
	JSValueRef existing_navigator = nullptr;
	if (!GetProperty(context, global, "navigator", &existing_navigator, exception)) return false;
	if (existing_navigator != nullptr && JSValueIsObject(context, existing_navigator)) {
		JSObjectRef navigator = JSValueToObject(context, existing_navigator, exception);
		if (navigator == nullptr) return false;
		JSValueRef existing_gpu = nullptr;
		if (!GetProperty(context, navigator, "gpu", &existing_gpu, exception)) return false;
		if (IsUndefinedOrNull(context, existing_gpu)) {
			if (!SetJsProperty(context, navigator, "gpu", gpu, exception)) return false;
		}
	} else {
		JSObjectRef navigator = JSObjectMake(context, nullptr, nullptr);
		if (navigator == nullptr) {
			ThrowError(context, exception, "cannot create navigator");
			return false;
		}
		if (!SetJsProperty(context, navigator, "gpu", gpu, exception)) return false;
		if (!SetJsProperty(context, global, "navigator", navigator, exception)) return false;
	}
	return true;
}

} // namespace null3d::host
