#include "memory_bridge.h"

#include "null3d.h"
#include "text.h"

#include <limits>

namespace null3d::host {

MemoryBridge::MemoryBridge(JSContextRef context, JSObjectRef memory_object)
	: context_(context), memory_object_(memory_object) {
	JSValueProtect(context_, memory_object_);
}

MemoryBridge::~MemoryBridge() {
	JSValueUnprotect(context_, memory_object_);
}

void MemoryBridge::NoopDeallocator(void* bytes, void* context) {
	// The core owns the reserved range for the whole process. Old buffers stay valid over the same
	// base, so a collected buffer releases nothing and no dropped-buffer list is needed. JSC may
	// call this from a collector thread while the JavaScript thread waits inside a JSC call: this
	// callback allocates nothing, takes no lock, and makes no core call.
	(void)bytes;
	(void)context;
}

bool MemoryBridge::SetBuffer(JSValueRef buffer, JSValueRef* exception) {
	return SetJsProperty(context_, memory_object_, "buffer", buffer, exception);
}

bool MemoryBridge::Refresh(JSValueRef* exception) {
	const uint64_t raw_size = null3d_memory_size();
	const void* base = nullptr;
	if (raw_size > 0) {
		if (raw_size > std::numeric_limits<size_t>::max()) {
			ThrowError(context_, exception, "null3D memory range exceeds this host's address size");
			return false;
		}
		base = null3d_memory_base();
		if (base == nullptr) {
			ThrowError(context_, exception, "null3D memory has a usable size but no base");
			return false;
		}
	}
	const size_t size = static_cast<size_t>(raw_size);
	if (wrapped_ && base == base_ && size == size_) return true;

	JSValueRef buffer = nullptr;
	if (size == 0) {
		JSObjectRef view =
			JSObjectMakeTypedArray(context_, kJSTypedArrayTypeUint8Array, 0, exception);
		if (view != nullptr) buffer = JSObjectGetTypedArrayBuffer(context_, view, exception);
	} else {
		buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
			context_, const_cast<void*>(base), size, &MemoryBridge::NoopDeallocator, nullptr,
			exception);
	}
	if (buffer == nullptr) {
		if (exception != nullptr && *exception == nullptr) {
			ThrowError(context_, exception, "cannot wrap the null3D memory range");
		}
		return false;
	}
	if (exception != nullptr && *exception != nullptr) return false;
	if (!SetBuffer(buffer, exception)) return false;

	base_ = base;
	size_ = size;
	wrapped_ = true;
	++wrap_count_;
	return true;
}

bool MemoryBridge::Verify(std::string* error) const {
	JSValueRef exception = nullptr;
	JSStringRef key = JSStringCreateWithUTF8CString("buffer");
	if (key == nullptr) {
		if (error != nullptr) *error = "cannot make the buffer property name";
		return false;
	}
	JSValueRef value = JSObjectGetProperty(context_, memory_object_, key, &exception);
	JSStringRelease(key);
	if (exception != nullptr || value == nullptr || !JSValueIsObject(context_, value)) {
		if (error != nullptr) *error = "memory.buffer is missing or is not an object";
		return false;
	}
	JSObjectRef buffer = JSValueToObject(context_, value, &exception);
	if (buffer == nullptr || exception != nullptr) {
		if (error != nullptr) *error = "memory.buffer is not an ArrayBuffer";
		return false;
	}
	void* bytes = JSObjectGetArrayBufferBytesPtr(context_, buffer, &exception);
	if (exception != nullptr) {
		if (error != nullptr) *error = "cannot read the memory.buffer pointer";
		return false;
	}
	const size_t length = JSObjectGetArrayBufferByteLength(context_, buffer, &exception);
	if (exception != nullptr) {
		if (error != nullptr) *error = "cannot read the memory.buffer length";
		return false;
	}
	const uint64_t core_size = null3d_memory_size();
	if (static_cast<uint64_t>(length) != core_size) {
		if (error != nullptr) {
			*error = "memory.buffer length " + std::to_string(length) +
				" differs from the core memory size " + std::to_string(core_size);
		}
		return false;
	}
	if (core_size > 0 && bytes != null3d_memory_base()) {
		if (error != nullptr) *error = "memory.buffer pointer differs from the core memory base";
		return false;
	}
	return true;
}

} // namespace null3d::host
