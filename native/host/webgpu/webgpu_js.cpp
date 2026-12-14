#include "webgpu_js.h"

#include "event_loop.h"
#include "js_util.h"
#include "text.h"
#include "webgpu_bridge.h"

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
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
	ShaderModule,
	RenderPipeline,
	Queue,
	CanvasContext,
	CanvasFactory,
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
	JSObjectRef canvas_context = nullptr;
	~GpuHolder();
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

struct BufferHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Buffer> buffer;
};

struct TextureHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Texture> texture;
};

struct TextureViewHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<TextureView> view;
};

struct ShaderModuleHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<ShaderModule> module;
};

struct RenderPipelineHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<RenderPipeline> pipeline;
};

struct QueueHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<Device> device;
};

struct CanvasContextHolder {
	EventLoop* loop = nullptr;
	std::shared_ptr<CanvasContext> context;
};

GpuHolder::~GpuHolder() {
	if (canvas_context != nullptr && loop != nullptr) {
		loop->UnprotectTracked(canvas_context);
		canvas_context = nullptr;
	}
}

struct PromiseRefs {
	EventLoop* loop = nullptr;
	JSObjectRef promise = nullptr;
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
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
	JSValueRef failure = nullptr;
	JSObjectRef error = MakeErrorObject(context, message, "GPUPipelineError", &failure);
	if (error != nullptr) {
		JSValueRef ignored = nullptr;
		SetJsProperty(context, error, "reason", MakeJsStringValue(context, reason, std::strlen(reason)), &ignored);
	}
	return error;
}

JSObjectRef MakeGpuError(JSContextRef context, WGPUErrorType type, const std::string& message) {
	const char* name = "GPUValidationError";
	switch (type) {
	case WGPUErrorType_OutOfMemory: name = "GPUOutOfMemoryError"; break;
	case WGPUErrorType_Internal: name = "GPUInternalError"; break;
	case WGPUErrorType_Validation: name = "GPUValidationError"; break;
	default: name = "GPUError"; break;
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

JSObjectRef MakeLimitsObject(
	JSContextRef context, const WGPULimits& limits, JSValueRef* exception) {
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
	return object;
}

bool ParseRequiredLimits(
	JSContextRef context, JSObjectRef object, WGPULimits* limits, JSValueRef* exception) {
	*limits = WGPU_LIMITS_INIT;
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

JSClassRef GpuClass() {
	static const JSStaticFunction functions[] = {
		{"requestAdapter", &GpuRequestAdapter, kJSPropertyAttributeNone},
		{"getPreferredCanvasFormat", &GpuGetPreferredCanvasFormat, kJSPropertyAttributeNone},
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
		{"createRenderPipeline", &DeviceCreateRenderPipeline, kJSPropertyAttributeNone},
		{"createRenderPipelineAsync", &DeviceCreateRenderPipelineAsync, kJSPropertyAttributeNone},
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
	static JSClassRef cls = [] {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = "GPURenderPipeline";
		definition.finalize = &FinalizeObject;
		return JSClassCreate(&definition);
	}();
	return cls;
}

JSClassRef QueueClass() {
	static const JSStaticFunction functions[] = {
		{"writeBuffer", &QueueWriteBuffer, kJSPropertyAttributeNone},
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
		if (!ParseRequiredLimits(context, object, &options->required_limits, exception)) {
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

bool ParseRenderPipelineDescriptor(
	JSContextRef context, JSValueRef value, RenderPipelineDesc* descriptor,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "pipeline creation needs a descriptor");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr) return false;
	if (!ReadPropertyString(context, object, "label", &descriptor->label, exception)) return false;
	JSValueRef layout = nullptr;
	if (!GetProperty(context, object, "layout", &layout, exception)) return false;
	if (!IsUndefinedOrNull(context, layout)) {
		if (!JSValueIsString(context, layout)) {
			ThrowTypeError(
				context, exception,
				"pipeline layout objects are not supported in this WebGPU slice; use 'auto'");
			return false;
		}
		std::string layout_name;
		if (!ReadString(context, layout, &layout_name, exception)) return false;
		if (layout_name != "auto") {
			ThrowTypeError(context, exception, "unknown pipeline layout " + layout_name);
			return false;
		}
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
	JSValueRef buffers = nullptr;
	if (!GetProperty(context, vertex_object, "buffers", &buffers, exception)) return false;
	if (!IsUndefinedOrNull(context, buffers)) {
		if (!JSValueIsArray(context, buffers)) {
			ThrowTypeError(context, exception, "vertex buffers must be an array");
			return false;
		}
		JSValueRef length_value = nullptr;
		if (!GetProperty(
				context, JSValueToObject(context, buffers, exception), "length", &length_value,
				exception)) {
			return false;
		}
		uint32_t length = 0;
		if (!ReadUint32(context, length_value, "vertex buffers length", &length, exception)) {
			return false;
		}
		if (length != 0) {
			ThrowTypeError(
				context, exception,
				"vertex buffer layouts are not supported in this WebGPU slice");
			return false;
		}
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
		JSValueRef targets = nullptr;
		if (!GetProperty(context, fragment_object, "targets", &targets, exception)) return false;
		if (IsUndefinedOrNull(context, targets) || !JSValueIsArray(context, targets)) {
			ThrowTypeError(context, exception, "fragment targets must be an array");
			return false;
		}
		JSObjectRef target_array = JSValueToObject(context, targets, exception);
		if (target_array == nullptr) return false;
		JSValueRef length_value = nullptr;
		if (!GetProperty(context, target_array, "length", &length_value, exception)) return false;
		uint32_t length = 0;
		if (!ReadUint32(context, length_value, "fragment targets length", &length, exception)) {
			return false;
		}
		for (uint32_t index = 0; index < length; ++index) {
			JSValueRef item = JSObjectGetPropertyAtIndex(context, target_array, index, exception);
			if (item == nullptr || (exception != nullptr && *exception != nullptr)) return false;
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
				ThrowTypeError(
					context, exception,
					"blend state is not supported in this WebGPU slice");
				return false;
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
		JSValueRef topology = nullptr;
		if (!GetProperty(context, primitive_object, "topology", &topology, exception)) return false;
		if (!IsUndefinedOrNull(context, topology)) {
			std::string name;
			if (!ReadString(context, topology, &name, exception)) return false;
			if (!PrimitiveTopologyFromString(name, &descriptor->topology)) {
				ThrowTypeError(context, exception, "unknown primitive topology " + name);
				return false;
			}
		}
		JSValueRef front = nullptr;
		if (!GetProperty(context, primitive_object, "frontFace", &front, exception)) return false;
		if (!IsUndefinedOrNull(context, front)) {
			std::string name;
			if (!ReadString(context, front, &name, exception)) return false;
			if (!FrontFaceFromString(name, &descriptor->front_face)) {
				ThrowTypeError(context, exception, "unknown front face " + name);
				return false;
			}
		}
		JSValueRef cull = nullptr;
		if (!GetProperty(context, primitive_object, "cullMode", &cull, exception)) return false;
		if (!IsUndefinedOrNull(context, cull)) {
			std::string name;
			if (!ReadString(context, cull, &name, exception)) return false;
			if (!CullModeFromString(name, &descriptor->cull_mode)) {
				ThrowTypeError(context, exception, "unknown cull mode " + name);
				return false;
			}
		}
		JSValueRef strip = nullptr;
		if (!GetProperty(context, primitive_object, "stripIndexFormat", &strip, exception)) return false;
		JSValueRef unclipped = nullptr;
		if (!GetProperty(context, primitive_object, "unclippedDepth", &unclipped, exception)) return false;
		if (!IsUndefinedOrNull(context, strip) || !IsUndefinedOrNull(context, unclipped)) {
			ThrowTypeError(
				context, exception,
				"strip index format and unclipped depth are not supported in this WebGPU slice");
			return false;
		}
	}
	JSValueRef depth = nullptr;
	if (!GetProperty(context, object, "depthStencil", &depth, exception)) return false;
	if (!IsUndefinedOrNull(context, depth)) {
		ThrowTypeError(
			context, exception, "depth stencil state is not supported in this WebGPU slice");
		return false;
	}
	JSValueRef multisample = nullptr;
	if (!GetProperty(context, object, "multisample", &multisample, exception)) return false;
	if (!IsUndefinedOrNull(context, multisample)) {
		JSObjectRef sample_object = ToObject(context, multisample, "multisample", exception);
		if (sample_object == nullptr) return false;
		JSValueRef count = nullptr;
		if (!GetProperty(context, sample_object, "count", &count, exception)) return false;
		if (!IsUndefinedOrNull(context, count) &&
			!ReadUint32(context, count, "sample count", &descriptor->sample_count, exception)) {
			return false;
		}
		JSValueRef mask = nullptr;
		if (!GetProperty(context, sample_object, "mask", &mask, exception)) return false;
		if (!IsUndefinedOrNull(context, mask) &&
			!ReadUint32(context, mask, "sample mask", &descriptor->sample_mask, exception)) {
			return false;
		}
		JSValueRef alpha = nullptr;
		if (!GetProperty(
				context, sample_object, "alphaToCoverageEnabled", &alpha, exception)) {
			return false;
		}
		if (!IsUndefinedOrNull(context, alpha)) {
			descriptor->alpha_to_coverage = JSValueToBoolean(context, alpha);
		}
	}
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
	JSObjectRef limits = MakeLimitsObject(context, adapter->limits(), exception);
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
	const std::string& message) {
	if (!lost || lost->settled) return;
	lost->settled = true;
	JSContextRef context = loop.context();
	JSObjectRef info = JSObjectMake(context, nullptr, nullptr);
	if (info != nullptr) {
		JSValueRef ignored = nullptr;
		SetStringProperty(context, info, "reason", ReasonName(reason), &ignored);
		SetStringProperty(
			context, info, "message",
			message.empty() ? (reason == WGPUDeviceLostReason_Destroyed
								   ? std::string("Device was destroyed.")
								   : std::string("Device was lost."))
							: message,
			&ignored);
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
		[weak_holder, weak_loop](WGPUDeviceLostReason reason, const std::string& message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([weak_holder, reason, message] {
				std::shared_ptr<DeviceHolder> alive = weak_holder.lock();
				if (!alive || !alive->loop) return;
				SettleLost(*alive->loop, alive->lost, reason, message);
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
				JSObjectRef event = JSObjectMake(ctx, nullptr, nullptr);
				if (event == nullptr) return;
				JSValueRef ignored = nullptr;
				SetJsProperty(ctx, event, "error", error, &ignored);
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
	JSObjectRef limits = MakeLimitsObject(context, device->limits(), exception);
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
				return reject_failure(nullptr);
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
	holder->bridge->RequestAdapter(
		options, [weak_loop, promise](
					 std::shared_ptr<Adapter> adapter, std::string error) {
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
				} else if (!error.empty()) {
					RejectPromise(*target, promise, error);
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
	RenderPipelineDesc descriptor;
	if (!ParseRenderPipelineDescriptor(
			context, Arg(context, argc, argv, 0), &descriptor, exception)) {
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
			context, Arg(context, argc, argv, 0), &descriptor, &failure)) {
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
	std::string error;
	auto promise_ref = promise;
	std::weak_ptr<EventLoop> weak_loop = loop.weak_from_this();
	holder->buffer->MapAsync(
		mode, offset, size,
		[weak_loop, promise_ref](bool ok, std::string message) {
			std::shared_ptr<EventLoop> target = weak_loop.lock();
			if (!target) return;
			target->Post([target, promise_ref, ok, message] {
				if (ok) {
					SettlePromise(
						*target, promise_ref, true, JSValueMakeUndefined(target->context()));
				} else {
					RejectPromise(
						*target, promise_ref,
						message.empty() ? std::string("buffer mapping failed") : message);
				}
			});
		},
		&error);
	if (!error.empty()) {
		RejectPromise(loop, promise, error);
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
	if (holder->buffer->mapped_for_write()) {
		void* pointer = holder->buffer->MappedRange(offset, size, &error);
		if (pointer == nullptr) {
			ThrowError(context, exception,
				error.empty() ? std::string("the mapped range is unavailable") : error);
			return JSValueMakeUndefined(context);
		}
		JSValueRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
			context, pointer, static_cast<size_t>(size),
			[](void*, void*) {}, nullptr, exception);
		return buffer != nullptr ? buffer : JSValueMakeUndefined(context);
	}
	const void* pointer = holder->buffer->MappedConstRange(offset, size, &error);
	if (pointer == nullptr) {
		ThrowError(context, exception,
			error.empty() ? std::string("the mapped range is unavailable") : error);
		return JSValueMakeUndefined(context);
	}
	JSValueRef buffer = MakeArrayBufferFromBytes(
		context, static_cast<const uint8_t*>(pointer), static_cast<size_t>(size), exception);
	return buffer != nullptr ? buffer : JSValueMakeUndefined(context);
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
	if (holder->canvas_context == nullptr) {
		auto canvas = std::make_shared<CanvasContext>(holder->bridge);
		JSObjectRef object = MakeCanvasContextObject(*holder->loop, canvas, exception);
		if (object == nullptr) return JSValueMakeUndefined(context);
		holder->loop->ProtectTracked(object);
		holder->canvas_context = object;
	}
	return holder->canvas_context;
}

JSValueRef CanvasConfigure(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context) {
		ThrowError(context, exception, "the canvas context is not active");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef descriptor = ToObject(context, Arg(context, argc, argv, 0), "canvas configuration", exception);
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
	std::string error;
	if (!holder->context->Configure(
			device_holder->device, format, alpha_mode, usage, &error)) {
		ThrowError(context, exception,
			error.empty() ? std::string("cannot configure the canvas") : error);
		return JSValueMakeUndefined(context);
	}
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
	JSObjectRef object = MakeTextureObject(*holder->loop, texture, exception);
	return object != nullptr ? object : JSValueMakeUndefined(context);
}

JSValueRef CanvasResize(
	JSContextRef context, JSObjectRef, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	std::shared_ptr<CanvasContextHolder> holder;
	if (!GetHolder(context, this_object, HolderKind::CanvasContext, &holder, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (!holder->context) {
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
	return JSValueMakeUndefined(context);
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
