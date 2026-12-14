#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstddef>
#include <string>

namespace null3d::host {

// Makes a JavaScriptCore string from UTF-8 bytes, keeping zero bytes.
JSStringRef MakeJsString(const char* bytes, size_t length);

// Makes a JavaScript value holding the UTF-8 bytes as a string, keeping zero bytes.
JSValueRef MakeJsStringValue(JSContextRef context, const char* bytes, size_t length);

// Converts a JavaScript value to UTF-8, as JavaScript's ToString does.
bool JsValueToUtf8(
	JSContextRef context, JSValueRef value, std::string& out, JSValueRef* exception);

// Sets an exception with a message. Leaves an existing exception in place.
JSValueRef ThrowError(JSContextRef context, JSValueRef* exception, const std::string& message);

// Sets a named property on an object, reporting any exception.
bool SetJsProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef value,
	JSValueRef* exception);

} // namespace null3d::host
