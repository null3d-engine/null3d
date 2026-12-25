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

// Makes a JavaScript Error with the message.
JSValueRef MakeJsError(JSContextRef context, const std::string& message);

// Returns the value as a callable object, or sets a TypeError and returns null.
JSObjectRef ToCallable(JSContextRef context, JSValueRef value, JSValueRef* exception);

// Adds a native function with the given name to an object.
bool InstallJsFunction(
	JSContextRef context, JSObjectRef object, const char* name,
	JSObjectCallAsFunctionCallback callback, JSValueRef* exception);

// The argument at `index`, or undefined past the last one.
JSValueRef Arg(JSContextRef context, size_t argc, const JSValueRef argv[], size_t index);

// The loop of the JavaScript thread that calls, or null with an error set on any other thread.
EventLoop* CurrentLoop(JSContextRef context, JSValueRef* exception);

// Each reader sets a TypeError that names the value and returns false when the value does not fit.
bool ReadNumber(
	JSContextRef context, JSValueRef value, const char* name, double* out,
	JSValueRef* exception);
bool ReadUint32(
	JSContextRef context, JSValueRef value, const char* name, uint32_t* out,
	JSValueRef* exception);
bool ReadFloat(
	JSContextRef context, JSValueRef value, const char* name, float* out,
	JSValueRef* exception);

// Reads an object's property by name.
bool ReadProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef* out,
	JSValueRef* exception);

} // namespace null3d::host
