#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

// Makes a JavaScriptCore string from UTF-8 bytes, keeping zero bytes.
JSStringRef MakeJsString(const char* bytes, size_t length);

// Makes a JavaScript value holding the UTF-8 bytes as a string, keeping zero bytes.
JSValueRef MakeJsStringValue(JSContextRef context, const char* bytes, size_t length);

// Makes a JavaScript string value from UTF-16 code units.
JSValueRef MakeJsStringValueFromUnits(JSContextRef context, const JSChar* units, size_t length);

// Converts a JavaScript value to UTF-8, as JavaScript's ToString does.
bool JsValueToUtf8(
	JSContextRef context, JSValueRef value, std::string& out, JSValueRef* exception);

// Decodes UTF-8 bytes to UTF-16 code units. Invalid sequences become U+FFFD unless fatal is true,
// in which case the function returns false. With strip_bom, one leading UTF-8 BOM is removed.
bool DecodeUtf8ToUnits(
	const uint8_t* bytes, size_t length, bool fatal, std::vector<JSChar>& out,
	bool strip_bom = false);

// Encodes UTF-16 code units as UTF-8, keeping zero code units and replacing unpaired surrogates.
std::string Utf8FromUtf16(const uint16_t* units, size_t length);

// Encodes UTF-16 code units as UTF-8, keeping zero code units and returning false on an unpaired
// surrogate.
bool EncodeUtf16ToUtf8Strict(const uint16_t* units, size_t length, std::string& out);

// Sets an exception with a message. Leaves an existing exception in place.
JSValueRef ThrowError(JSContextRef context, JSValueRef* exception, const std::string& message);

// Sets a TypeError exception with a message. Falls back to Error when the constructor is absent.
JSValueRef ThrowTypeError(
	JSContextRef context, JSValueRef* exception, const std::string& message);

// Sets a named property on an object, reporting any exception.
bool SetJsProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef value,
	JSValueRef* exception);

} // namespace null3d::host
