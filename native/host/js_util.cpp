#include "js_util.h"

#include "event_loop.h"
#include "text.h"

#include <cstdlib>
#include <cstring>
#include <new>

namespace null3d::host {

namespace {

void FreeBytes(void* bytes, void* context) {
	(void)context;
	std::free(bytes);
}

void DeleteOwnedBytes(void* bytes, void* context) {
	(void)bytes;
	delete static_cast<std::vector<uint8_t>*>(context);
}

JSValueRef MakeEmptyArrayBuffer(JSContextRef context, JSValueRef* exception) {
	JSValueRef failure = nullptr;
	JSObjectRef view =
		JSObjectMakeTypedArray(context, kJSTypedArrayTypeUint8Array, 0, &failure);
	if (view != nullptr && failure == nullptr) {
		JSValueRef buffer = JSObjectGetTypedArrayBuffer(context, view, &failure);
		if (buffer != nullptr && failure == nullptr) return buffer;
	}
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return JSValueMakeUndefined(context);
	}
	void* data = std::malloc(1);
	if (data == nullptr) {
		return ThrowError(context, exception, "out of memory for an ArrayBuffer");
	}
	JSObjectRef buffer =
		JSObjectMakeArrayBufferWithBytesNoCopy(context, data, 0, &FreeBytes, nullptr, exception);
	return buffer != nullptr ? buffer : JSValueMakeUndefined(context);
}

} // namespace

JSValueRef MakeArrayBufferFromBytes(
	JSContextRef context, const uint8_t* bytes, size_t length, JSValueRef* exception) {
	if (length == 0) return MakeEmptyArrayBuffer(context, exception);
	void* data = std::malloc(length);
	if (data == nullptr) {
		return ThrowError(context, exception, "out of memory for an ArrayBuffer");
	}
	if (bytes != nullptr) std::memcpy(data, bytes, length);
	JSObjectRef buffer =
		JSObjectMakeArrayBufferWithBytesNoCopy(context, data, length, &FreeBytes, nullptr, exception);
	return buffer != nullptr ? buffer : JSValueMakeUndefined(context);
}

JSValueRef MakeArrayBufferOwned(
	JSContextRef context, std::vector<uint8_t>&& bytes, JSValueRef* exception) {
	if (bytes.empty()) return MakeEmptyArrayBuffer(context, exception);
	auto* owner = new (std::nothrow) std::vector<uint8_t>(std::move(bytes));
	if (owner == nullptr) {
		return ThrowError(context, exception, "out of memory for an ArrayBuffer");
	}
	const size_t length = owner->size();
	JSObjectRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
		context, owner->data(), length, &DeleteOwnedBytes, owner, exception);
	return buffer != nullptr ? buffer : JSValueMakeUndefined(context);
}

bool ReadArrayBufferBytes(
	JSContextRef context, JSValueRef value, const uint8_t** bytes, size_t* length,
	JSValueRef* exception) {
	if (bytes != nullptr) *bytes = nullptr;
	if (length != nullptr) *length = 0;
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer");
		return false;
	}
	JSValueRef type_exception = nullptr;
	const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, &type_exception);
	if (type_exception != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = type_exception;
		return false;
	}
	if (type != kJSTypedArrayTypeArrayBuffer) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	JSValueRef failure = nullptr;
	const size_t byte_length = JSObjectGetArrayBufferByteLength(context, object, &failure);
	if (failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = failure;
		return false;
	}
	const uint8_t* data = nullptr;
	if (byte_length > 0) {
		void* pointer = JSObjectGetArrayBufferBytesPtr(context, object, &failure);
		if (failure != nullptr) {
			if (exception != nullptr && *exception == nullptr) *exception = failure;
			return false;
		}
		data = static_cast<const uint8_t*>(pointer);
		if (data == nullptr) {
			ThrowError(context, exception, "cannot read the ArrayBuffer bytes");
			return false;
		}
	}
	if (bytes != nullptr) *bytes = data;
	if (length != nullptr) *length = byte_length;
	return true;
}

bool CopyArrayBufferBytes(
	EventLoop& loop, JSValueRef value, std::vector<uint8_t>* bytes, JSValueRef* exception) {
	if (bytes == nullptr) {
		ThrowError(loop.context(), exception, "buffer output is null");
		return false;
	}
	bytes->clear();
	JSContextRef context = loop.context();
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer");
		return false;
	}
	JSValueRef type_exception = nullptr;
	const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, &type_exception);
	if (type_exception != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = type_exception;
		return false;
	}
	if (type != kJSTypedArrayTypeArrayBuffer) {
		ThrowTypeError(context, exception, "expected an ArrayBuffer");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	JSValueRef length_failure = nullptr;
	const size_t byte_length = JSObjectGetArrayBufferByteLength(context, object, &length_failure);
	if (length_failure != nullptr) {
		if (exception != nullptr && *exception == nullptr) *exception = length_failure;
		return false;
	}
	if (byte_length == 0) return true;
	JSValueRef copy = loop.CallHelper("copyBuffer", 1, &value, exception);
	if (copy == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	const uint8_t* data = nullptr;
	size_t copy_length = 0;
	if (!ReadArrayBufferBytes(context, copy, &data, &copy_length, exception)) return false;
	if (copy_length != byte_length) {
		ThrowError(context, exception, "the ArrayBuffer copy changed size");
		return false;
	}
	if (data == nullptr) {
		ThrowError(context, exception, "cannot read the ArrayBuffer copy");
		return false;
	}
	bytes->assign(data, data + copy_length);
	return true;
}

std::string JsExceptionText(JSContextRef context, JSValueRef exception) {
	if (exception == nullptr) return "unknown JavaScript exception";
	std::string text;
	JSValueRef ignored = nullptr;
	if (!JsValueToUtf8(context, exception, text, &ignored) || text.empty()) {
		return "JavaScript exception";
	}
	return text;
}

JSObjectRef ToCallable(JSContextRef context, JSValueRef value, JSValueRef* exception) {
	if (value == nullptr || !JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "a callback must be a function");
		return nullptr;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return nullptr;
	if (!JSObjectIsFunction(context, object)) {
		ThrowTypeError(context, exception, "a callback must be a function");
		return nullptr;
	}
	return object;
}

bool InstallJsFunction(
	JSContextRef context, JSObjectRef object, const char* name,
	JSObjectCallAsFunctionCallback callback, JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, std::string("cannot make the name ") + name);
		return false;
	}
	JSObjectRef function = JSObjectMakeFunctionWithCallback(context, key, callback);
	if (function == nullptr) {
		JSStringRelease(key);
		ThrowError(context, exception, std::string("cannot make the function ") + name);
		return false;
	}
	JSObjectSetProperty(context, object, key, function, kJSPropertyAttributeNone, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

} // namespace null3d::host
