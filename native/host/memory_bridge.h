#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstddef>
#include <cstdint>
#include <string>

namespace null3d::host {

// Wraps the core's native memory range in a JS ArrayBuffer without copying.
//
// The core owns the reserved range for the life of the process. A buffer wraps the usable prefix
// of that range with a deallocator that never frees it. When the core grows the range inside a
// native call, Refresh wraps the new length and replaces the buffer property before returning.
// Old ArrayBuffers keep their old, smaller lengths over the same base, so views made from them
// stay valid. The bridge never reads or writes memory bytes and never gives a raw pointer to JS.
class MemoryBridge {
public:
	MemoryBridge(JSContextRef context, JSObjectRef memory_object);
	~MemoryBridge();

	MemoryBridge(const MemoryBridge&) = delete;
	MemoryBridge& operator=(const MemoryBridge&) = delete;

	// Makes memory.buffer match the core's current range, or replaces it when the range grew.
	bool Refresh(JSValueRef* exception);

	// Checks that memory.buffer wraps exactly the core's current base and usable length.
	bool Verify(std::string* error) const;

	JSObjectRef memory_object() const { return memory_object_; }
	size_t wrap_count() const { return wrap_count_; }

private:
	static void NoopDeallocator(void* bytes, void* context);
	bool SetBuffer(JSValueRef buffer, JSValueRef* exception);

	JSContextRef context_;
	JSObjectRef memory_object_;
	const void* base_ = nullptr;
	size_t size_ = 0;
	bool wrapped_ = false;
	size_t wrap_count_ = 0;
};

} // namespace null3d::host
