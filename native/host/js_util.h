#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

class EventLoop;

// Makes an ArrayBuffer that copies `bytes`.
JSValueRef MakeArrayBufferFromBytes(
	JSContextRef context, const uint8_t* bytes, size_t length, JSValueRef* exception);

// Makes an ArrayBuffer that takes ownership of `bytes`.
JSValueRef MakeArrayBufferOwned(
	JSContextRef context, std::vector<uint8_t>&& bytes, JSValueRef* exception);

// Reads an ArrayBuffer's bytes. Returns false and sets an exception for other values. This
// accesses the buffer's backing store, which makes that buffer undetachable.
bool ReadArrayBufferBytes(
	JSContextRef context, JSValueRef value, const uint8_t** bytes, size_t* length,
	JSValueRef* exception);

// Copies an ArrayBuffer's bytes through JavaScript so the source buffer stays detachable.
bool CopyArrayBufferBytes(
	EventLoop& loop, JSValueRef value, std::vector<uint8_t>* bytes, JSValueRef* exception);

// The text of a JavaScript exception value.
std::string JsExceptionText(JSContextRef context, JSValueRef exception);

// Returns the value as a callable object, or sets a TypeError and returns null.
JSObjectRef ToCallable(JSContextRef context, JSValueRef value, JSValueRef* exception);

// Adds a native function with the given name to an object.
bool InstallJsFunction(
	JSContextRef context, JSObjectRef object, const char* name,
	JSObjectCallAsFunctionCallback callback, JSValueRef* exception);

} // namespace null3d::host
