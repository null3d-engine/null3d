#include "text.h"

#include <cstdint>
#include <vector>

namespace null3d::host {

namespace {

static_assert(sizeof(JSChar) == 2, "JavaScriptCore strings use 16-bit code units");

void AppendUtf8(std::string& out, char32_t code) {
	if (code <= 0x7f) {
		out.push_back(static_cast<char>(code));
	} else if (code <= 0x7ff) {
		out.push_back(static_cast<char>(0xc0 | (code >> 6)));
		out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
	} else if (code <= 0xffff) {
		out.push_back(static_cast<char>(0xe0 | (code >> 12)));
		out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3f)));
		out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
	} else {
		out.push_back(static_cast<char>(0xf0 | (code >> 18)));
		out.push_back(static_cast<char>(0x80 | ((code >> 12) & 0x3f)));
		out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3f)));
		out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
	}
}

void Utf16ToUtf8(const JSChar* units, size_t length, std::string& out) {
	out.clear();
	out.reserve(length);
	for (size_t i = 0; i < length; ++i) {
		const uint32_t unit = static_cast<uint16_t>(units[i]);
		if (unit >= 0xd800 && unit <= 0xdbff) {
			if (i + 1 < length) {
				const uint32_t next = static_cast<uint16_t>(units[i + 1]);
				if (next >= 0xdc00 && next <= 0xdfff) {
					const char32_t code =
						0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
					AppendUtf8(out, code);
					++i;
					continue;
				}
			}
			AppendUtf8(out, 0xfffd);
		} else if (unit >= 0xdc00 && unit <= 0xdfff) {
			AppendUtf8(out, 0xfffd);
		} else {
			AppendUtf8(out, unit);
		}
	}
}

void AppendUtf16(std::vector<JSChar>& out, char32_t code) {
	if (code <= 0xffff) {
		out.push_back(static_cast<JSChar>(code));
		return;
	}
	code -= 0x10000;
	out.push_back(static_cast<JSChar>(0xd800 + (code >> 10)));
	out.push_back(static_cast<JSChar>(0xdc00 + (code & 0x3ff)));
}

void Utf8ToUtf16(const char* bytes, size_t length, std::vector<JSChar>& out) {
	out.clear();
	out.reserve(length);
	size_t at = 0;
	while (at < length) {
		const uint8_t lead = static_cast<uint8_t>(bytes[at]);
		if (lead < 0x80) {
			out.push_back(static_cast<JSChar>(lead));
			++at;
			continue;
		}
		int extra = 0;
		char32_t code = 0;
		char32_t least = 0;
		if ((lead & 0xe0) == 0xc0) {
			extra = 1;
			code = lead & 0x1f;
			least = 0x80;
		} else if ((lead & 0xf0) == 0xe0) {
			extra = 2;
			code = lead & 0x0f;
			least = 0x800;
		} else if ((lead & 0xf8) == 0xf0) {
			extra = 3;
			code = lead & 0x07;
			least = 0x10000;
		} else {
			AppendUtf16(out, 0xfffd);
			++at;
			continue;
		}
		bool valid = at + static_cast<size_t>(extra) < length;
		for (int k = 1; valid && k <= extra; ++k) {
			const uint8_t next = static_cast<uint8_t>(bytes[at + static_cast<size_t>(k)]);
			if ((next & 0xc0) != 0x80) {
				valid = false;
				break;
			}
			code = (code << 6) | (next & 0x3f);
		}
		if (!valid || code < least || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
			AppendUtf16(out, 0xfffd);
			++at;
			continue;
		}
		AppendUtf16(out, code);
		at += static_cast<size_t>(extra) + 1;
	}
}

} // namespace

JSStringRef MakeJsString(const char* bytes, size_t length) {
	std::vector<JSChar> units;
	if (bytes != nullptr && length > 0) {
		Utf8ToUtf16(bytes, length, units);
	}
	static const JSChar empty = 0;
	return JSStringCreateWithCharacters(units.empty() ? &empty : units.data(), units.size());
}

JSValueRef MakeJsStringValue(JSContextRef context, const char* bytes, size_t length) {
	JSStringRef string = MakeJsString(bytes, length);
	if (string == nullptr) return nullptr;
	JSValueRef value = JSValueMakeString(context, string);
	JSStringRelease(string);
	return value;
}

JSValueRef MakeJsStringValueFromUnits(JSContextRef context, const JSChar* units, size_t length) {
	static const JSChar empty = 0;
	JSStringRef string = JSStringCreateWithCharacters(
		units != nullptr && length > 0 ? units : &empty, units != nullptr ? length : 0);
	if (string == nullptr) return nullptr;
	JSValueRef value = JSValueMakeString(context, string);
	JSStringRelease(string);
	return value;
}

std::string Utf8FromUtf16(const uint16_t* units, size_t length) {
	std::string out;
	if (units != nullptr && length > 0) {
		Utf16ToUtf8(reinterpret_cast<const JSChar*>(units), length, out);
	}
	return out;
}

bool EncodeUtf16ToUtf8Strict(const uint16_t* units, size_t length, std::string& out) {
	out.clear();
	if (units == nullptr || length == 0) return true;
	out.reserve(length);
	for (size_t i = 0; i < length; ++i) {
		const uint32_t unit = units[i];
		if (unit >= 0xd800 && unit <= 0xdbff) {
			if (i + 1 >= length) {
				out.clear();
				return false;
			}
			const uint32_t next = units[i + 1];
			if (next < 0xdc00 || next > 0xdfff) {
				out.clear();
				return false;
			}
			const char32_t code =
				0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
			AppendUtf8(out, code);
			++i;
			continue;
		}
		if (unit >= 0xdc00 && unit <= 0xdfff) {
			out.clear();
			return false;
		}
		AppendUtf8(out, unit);
	}
	return true;
}

bool DecodeUtf8ToUnits(
	const uint8_t* bytes, size_t length, bool fatal, std::vector<JSChar>& out,
	bool strip_bom) {
	out.clear();
	out.reserve(length);
	size_t at = 0;
	if (strip_bom && length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf) {
		at = 3;
	}
	while (at < length) {
		const uint8_t lead = bytes[at];
		if (lead < 0x80) {
			out.push_back(static_cast<JSChar>(lead));
			++at;
			continue;
		}
		int extra = 0;
		uint32_t code = 0;
		uint8_t lower = 0x80;
		uint8_t upper = 0xbf;
		if (lead >= 0xc2 && lead <= 0xdf) {
			extra = 1;
			code = lead & 0x1f;
		} else if (lead == 0xe0) {
			extra = 2;
			code = lead & 0x0f;
			lower = 0xa0;
		} else if (lead >= 0xe1 && lead <= 0xec) {
			extra = 2;
			code = lead & 0x0f;
		} else if (lead == 0xed) {
			extra = 2;
			code = lead & 0x0f;
			upper = 0x9f;
		} else if (lead >= 0xee && lead <= 0xef) {
			extra = 2;
			code = lead & 0x0f;
		} else if (lead == 0xf0) {
			extra = 3;
			code = lead & 0x07;
			lower = 0x90;
		} else if (lead >= 0xf1 && lead <= 0xf3) {
			extra = 3;
			code = lead & 0x07;
		} else if (lead == 0xf4) {
			extra = 3;
			code = lead & 0x07;
			upper = 0x8f;
		} else {
			if (fatal) return false;
			out.push_back(0xfffd);
			++at;
			continue;
		}
		size_t next_at = at + 1;
		bool valid = true;
		uint32_t scalar = code;
		uint8_t min_byte = lower;
		uint8_t max_byte = upper;
		for (int k = 0; k < extra; ++k) {
			if (next_at >= length) {
				valid = false;
				break;
			}
			const uint8_t next = bytes[next_at];
			if (next < min_byte || next > max_byte) {
				valid = false;
				break;
			}
			scalar = (scalar << 6) | (next & 0x3f);
			min_byte = 0x80;
			max_byte = 0xbf;
			++next_at;
		}
		if (!valid) {
			if (fatal) return false;
			out.push_back(0xfffd);
			at = next_at;
			continue;
		}
		AppendUtf16(out, scalar);
		at = next_at;
	}
	return true;
}

bool JsValueToUtf8(
	JSContextRef context, JSValueRef value, std::string& out, JSValueRef* exception) {
	JSValueRef failure = nullptr;
	JSStringRef string = JSValueToStringCopy(context, value, &failure);
	if (string == nullptr) {
		if (failure != nullptr && exception != nullptr) *exception = failure;
		return false;
	}
	const JSChar* units = JSStringGetCharactersPtr(string);
	const size_t length = JSStringGetLength(string);
	Utf16ToUtf8(units, length, out);
	JSStringRelease(string);
	return true;
}

JSValueRef ThrowError(JSContextRef context, JSValueRef* exception, const std::string& message) {
	if (exception != nullptr && *exception != nullptr) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSValueRef failure = nullptr;
	JSObjectRef error = JSObjectMakeError(
		context, argument != nullptr ? 1 : 0, argument != nullptr ? &argument : nullptr, &failure);
	if (failure != nullptr) {
		if (exception != nullptr) *exception = failure;
	} else if (error != nullptr && exception != nullptr) {
		*exception = error;
	}
	return JSValueMakeUndefined(context);
}

JSValueRef ThrowTypeError(
	JSContextRef context, JSValueRef* exception, const std::string& message) {
	if (exception != nullptr && *exception != nullptr) {
		return JSValueMakeUndefined(context);
	}
	JSStringRef key = JSStringCreateWithUTF8CString("TypeError");
	if (key != nullptr) {
		JSValueRef failure = nullptr;
		JSObjectRef global = JSContextGetGlobalObject(context);
		JSValueRef constructor_value = JSObjectGetProperty(context, global, key, &failure);
		JSStringRelease(key);
		if (failure == nullptr && constructor_value != nullptr &&
			JSValueIsObject(context, constructor_value)) {
			JSObjectRef constructor = JSValueToObject(context, constructor_value, &failure);
			if (failure == nullptr && constructor != nullptr &&
				JSObjectIsConstructor(context, constructor)) {
				JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
				JSObjectRef error = JSObjectCallAsConstructor(
					context, constructor, argument != nullptr ? 1 : 0,
					argument != nullptr ? &argument : nullptr, &failure);
				if (failure == nullptr && error != nullptr && exception != nullptr) {
					*exception = error;
					return JSValueMakeUndefined(context);
				}
			}
		}
	}
	return ThrowError(context, exception, message);
}

bool SetJsProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef value,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make the property name");
		return false;
	}
	JSObjectSetProperty(
		context, object, key, value, kJSPropertyAttributeNone, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

} // namespace null3d::host
