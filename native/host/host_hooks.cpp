#include "host_hooks.h"

#include "event_loop.h"
#include "host.h"
#include "js_util.h"
#include "platform.h"
#include "text.h"

#include <cmath>
#include <cstdint>
#include <exception>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

constexpr const char* kHelperScript = R"JS((function () {
  return {
    objectKeys: function (value) { return Object.keys(value); },
    arrayHas: function (array, index) { return Object.prototype.hasOwnProperty.call(array, index); },
    classify: function (value) {
      if (value instanceof DataView) return 'dataview';
      if (value instanceof RegExp) return 'regexp';
      if (value instanceof Map) return 'map';
      if (value instanceof Set) return 'set';
      if (value instanceof Error) return 'error';
      if (typeof Float16Array === 'function' && value instanceof Float16Array) {
        return 'Float16Array';
      }
      if (typeof Promise === 'function' && value instanceof Promise) return 'promise';
      if (typeof WeakMap === 'function' && value instanceof WeakMap) return 'weakmap';
      if (typeof WeakSet === 'function' && value instanceof WeakSet) return 'weakset';
      return '';
    },
    mapEntries: function (map) { return Array.from(map.entries()); },
    newMap: function () { return new Map(); },
    mapSet: function (map, key, value) { map.set(key, value); },
    setValues: function (set) { return Array.from(set.values()); },
    newSet: function () { return new Set(); },
    newSetFromArray: function (values) { return new Set(values); },
    setAdd: function (set, value) { set.add(value); },
    regexpInfo: function (value) { return [value.source, value.flags]; },
    errorInfo: function (value) { return [value.name, value.message, value.stack]; },
    newError: function (name, message, stack) {
      var names = {
        Error: Error, TypeError: TypeError, RangeError: RangeError,
        ReferenceError: ReferenceError, SyntaxError: SyntaxError,
        EvalError: EvalError, URIError: URIError
      };
      var Ctor = Object.prototype.hasOwnProperty.call(names, name) ? names[name] : Error;
      var error = new Ctor(message);
      if (typeof name === 'string' && name !== 'Error') {
        try { error.name = name; } catch (_) {}
      }
      if (typeof stack === 'string') {
        try { error.stack = stack; } catch (_) {}
      }
      return error;
    },
    dataViewInfo: function (value) {
      return [value.buffer, value.byteOffset, value.byteLength];
    },
    newDataView: function (buffer, offset, length) {
      return new DataView(buffer, offset, length);
    },
    typedArrayInfo: function (value) {
      return [value.buffer, value.byteOffset, value.length];
    },
    newTypedArray: function (name, buffer, offset, length) {
      if (name === 'Float16Array' && typeof Float16Array === 'function') {
        return new Float16Array(buffer, offset, length);
      }
      return null;
    },
    dateTime: function (value) { return value.getTime(); },
    newDate: function (ms) { return new Date(ms); },
    newRegExp: function (source, flags) { return new RegExp(source, flags); },
    makeBigInt: function (text) { return BigInt(text); },
    queueMicrotask: function (callback) { Promise.resolve().then(callback); },
    copyBuffer: function (buffer) { return buffer.slice(0); },
    sourceElementSize: function (value) {
      if (value && typeof value === 'object' && ArrayBuffer.isView(value) &&
          typeof value.BYTES_PER_ELEMENT === 'number') {
        return value.BYTES_PER_ELEMENT;
      }
      return 1;
    },
    copyBytes: function (value) {
      if (value instanceof ArrayBuffer) return value.slice(0);
      if (ArrayBuffer.isView(value)) {
        return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
      }
      if (typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer) {
        return new Uint8Array(value).slice().buffer;
      }
      return null;
    },
    detachMove: function (buffer) { return buffer.transfer(); }
  };
})())JS";

JSValueRef Arg(JSContextRef context, size_t argc, const JSValueRef argv[], size_t index) {
	if (index < argc) return argv[index];
	return JSValueMakeUndefined(context);
}

EventLoop* CurrentLoop(JSContextRef context, JSValueRef* exception) {
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return nullptr;
	}
	return loop;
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

bool ReadIndex(JSContextRef context, JSValueRef value, const char* name, uint64_t* out,
	JSValueRef* exception) {
	double number = 0;
	if (!ReadNumber(context, value, &number, exception)) return false;
	if (!std::isfinite(number) || number < 0 || number != std::floor(number) ||
		number > 9007199254740991.0) {
		ThrowError(context, exception, std::string(name) + " must be a non-negative integer");
		return false;
	}
	*out = static_cast<uint64_t>(number);
	return true;
}

JSValueRef MakeJsError(JSContextRef context, const std::string& message) {
	JSValueRef argument = MakeJsStringValue(context, message.data(), message.size());
	JSValueRef failure = nullptr;
	JSObjectRef error = JSObjectMakeError(
		context, argument != nullptr ? 1 : 0, argument != nullptr ? &argument : nullptr, &failure);
	if (error != nullptr && failure == nullptr) return error;
	return MakeJsStringValue(context, message.data(), message.size());
}

JSValueRef HostNow(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, loop->host().Now());
}

JSValueRef HostRequestFrame(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	JSObjectRef callback = ToCallable(context, Arg(context, argc, argv, 0), exception);
	if (callback == nullptr) return JSValueMakeUndefined(context);
	const uint64_t id = loop->AddFrameCallback(callback, exception);
	if (id == 0) return JSValueMakeUndefined(context);
	loop->host().RequestPlatformFrame();
	return JSValueMakeNumber(context, static_cast<double>(id));
}

JSValueRef HostCancelFrame(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	double number = 0;
	if (argc == 0 || JSValueIsUndefined(context, argv[0])) return JSValueMakeUndefined(context);
	if (!ReadNumber(context, argv[0], &number, exception)) return JSValueMakeUndefined(context);
	if (std::isfinite(number) && number >= 1 && number <= 9007199254740991.0 &&
		number == std::floor(number)) {
		loop->CancelFrame(static_cast<uint64_t>(number));
	}
	return JSValueMakeUndefined(context);
}

bool ReadDelay(
	JSContextRef context, size_t argc, const JSValueRef argv[], size_t index, double* out,
	JSValueRef* exception) {
	*out = 0;
	if (index >= argc || JSValueIsUndefined(context, argv[index])) return true;
	double number = 0;
	if (!ReadNumber(context, argv[index], &number, exception)) return false;
	if (!(number > 0) || number > 2147483647.0) number = 0;
	*out = number;
	return true;
}

JSValueRef HostSetTimer(
	JSContextRef context, size_t argc, const JSValueRef argv[], bool repeating,
	JSValueRef* exception) {
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	JSObjectRef callback = ToCallable(context, Arg(context, argc, argv, 0), exception);
	if (callback == nullptr) return JSValueMakeUndefined(context);
	double delay = 0;
	if (!ReadDelay(context, argc, argv, 1, &delay, exception)) {
		return JSValueMakeUndefined(context);
	}
	const uint64_t id = loop->AddTimer(callback, delay, delay, repeating, exception);
	if (id == 0) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, static_cast<double>(id));
}

JSValueRef HostSetTimeout(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	return HostSetTimer(context, argc, argv, false, exception);
}

JSValueRef HostSetInterval(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	return HostSetTimer(context, argc, argv, true, exception);
}

JSValueRef HostClearTimer(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	if (argc == 0 || JSValueIsUndefined(context, argv[0])) return JSValueMakeUndefined(context);
	double number = 0;
	if (!ReadNumber(context, argv[0], &number, exception)) return JSValueMakeUndefined(context);
	if (std::isfinite(number) && number >= 1 && number <= 9007199254740991.0 &&
		number == std::floor(number)) {
		loop->ClearTimer(static_cast<uint64_t>(number));
	}
	return JSValueMakeUndefined(context);
}

JSValueRef HostQueueMicrotask(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	JSObjectRef callback = ToCallable(context, Arg(context, argc, argv, 0), exception);
	if (callback == nullptr) return JSValueMakeUndefined(context);
	JSValueRef argument = callback;
	loop->CallHelper("queueMicrotask", 1, &argument, exception);
	return JSValueMakeUndefined(context);
}

JSValueRef HostLog(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string level;
	if (!ReadString(context, Arg(context, argc, argv, 0), &level, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (level != "debug" && level != "info" && level != "warn" && level != "error") {
		ThrowTypeError(context, exception, "log level must be debug, info, warn or error");
		return JSValueMakeUndefined(context);
	}
	std::string message;
	if (!JsValueToUtf8(context, Arg(context, argc, argv, 1), message, exception)) {
		return JSValueMakeUndefined(context);
	}
	const std::string line = "[" + level + "] " + message;
	loop->host().Report(line.data(), line.size());
	return JSValueMakeUndefined(context);
}

bool IsNetworkUrl(const std::string& path) {
	return path.find("://") != std::string::npos;
}

JSValueRef HostReadAsset(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string path;
	if (!JsValueToUtf8(context, Arg(context, argc, argv, 0), path, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (IsNetworkUrl(path)) {
		ThrowError(context, exception, "network URL is not available in the app assets: " + path);
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> bytes;
	std::string error;
	if (!loop->host().platform().ReadAsset(path, &bytes, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return MakeArrayBufferOwned(context, std::move(bytes), exception);
}

JSValueRef HostReadAssetRange(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string path;
	if (!JsValueToUtf8(context, Arg(context, argc, argv, 0), path, exception)) {
		return JSValueMakeUndefined(context);
	}
	if (IsNetworkUrl(path)) {
		ThrowError(context, exception, "network URL is not available in the app assets: " + path);
		return JSValueMakeUndefined(context);
	}
	uint64_t offset = 0;
	uint64_t length = 0;
	if (!ReadIndex(context, Arg(context, argc, argv, 1), "asset range offset", &offset, exception) ||
		!ReadIndex(context, Arg(context, argc, argv, 2), "asset range length", &length, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> bytes;
	std::string error;
	if (!loop->host().platform().ReadAssetRange(path, offset, length, &bytes, &error)) {
		ThrowError(context, exception, error);
		return JSValueMakeUndefined(context);
	}
	return MakeArrayBufferOwned(context, std::move(bytes), exception);
}

JSValueRef HostUtf8Encode(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	if (argc == 0 || JSValueIsUndefined(context, argv[0])) {
		return MakeArrayBufferFromBytes(context, nullptr, 0, exception);
	}
	std::string text;
	if (!JsValueToUtf8(context, argv[0], text, exception)) {
		return JSValueMakeUndefined(context);
	}
	return MakeArrayBufferFromBytes(
		context, reinterpret_cast<const uint8_t*>(text.data()), text.size(), exception);
}

JSValueRef HostUtf8Decode(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint8_t> bytes;
	if (!CopyArrayBufferBytes(*loop, Arg(context, argc, argv, 0), &bytes, exception)) {
		return JSValueMakeUndefined(context);
	}
	const bool fatal = argc > 1 && JSValueToBoolean(context, argv[1]);
	std::vector<JSChar> units;
	if (!DecodeUtf8ToUnits(bytes.data(), bytes.size(), fatal, units)) {
		ThrowTypeError(context, exception, "The encoded data was not valid UTF-8");
		return JSValueMakeUndefined(context);
	}
	JSValueRef value = MakeJsStringValueFromUnits(context, units.data(), units.size());
	if (value == nullptr) {
		ThrowError(context, exception, "cannot make the decoded string");
		return JSValueMakeUndefined(context);
	}
	return value;
}

JSValueRef HostDeviceFacts(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	const DeviceFacts facts = loop->host().platform().DeviceInfo();
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot make the device facts object");
		return JSValueMakeUndefined(context);
	}
	auto set = [&](const char* name, JSValueRef value) -> bool {
		return SetJsProperty(context, result, name, value, exception);
	};
	if (!set("userAgent", MakeJsStringValue(context, facts.user_agent.data(), facts.user_agent.size())) ||
		!set("hardwareConcurrency", JSValueMakeNumber(context, facts.hardware_concurrency)) ||
		!set("devicePixelRatio", JSValueMakeNumber(context, facts.device_pixel_ratio)) ||
		!set("screenWidth", JSValueMakeNumber(context, facts.screen_width)) ||
		!set("screenHeight", JSValueMakeNumber(context, facts.screen_height)) ||
		!set("locationHref", MakeJsStringValue(context, facts.location_href.data(), facts.location_href.size())) ||
		!set("crossOriginIsolated", JSValueMakeBoolean(context, facts.cross_origin_isolated))) {
		return JSValueMakeUndefined(context);
	}
	if (facts.has_device_memory &&
		!set("deviceMemory", JSValueMakeNumber(context, facts.device_memory_gb))) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

bool ReadOptionProperty(
	JSContextRef context, JSObjectRef options, const char* name, JSValueRef* out,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make an option name");
		return false;
	}
	*out = JSObjectGetProperty(context, options, key, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

bool ReadEnumOption(
	JSContextRef context, JSObjectRef options, const char* name,
	const char* const* allowed, size_t allowed_count, size_t* chosen, JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadOptionProperty(context, options, name, &value, exception)) return false;
	if (value == nullptr || JSValueIsUndefined(context, value)) return false;
	std::string text;
	if (!ReadString(context, value, &text, exception)) return false;
	for (size_t i = 0; i < allowed_count; ++i) {
		if (text == allowed[i]) {
			*chosen = i;
			return true;
		}
	}
	ThrowTypeError(context, exception, std::string("invalid ") + name + " value");
	return false;
}

bool ReadResizeOption(
	JSContextRef context, JSObjectRef options, const char* name, uint32_t* out,
	JSValueRef* exception) {
	JSValueRef value = nullptr;
	if (!ReadOptionProperty(context, options, name, &value, exception)) return false;
	if (value == nullptr || JSValueIsUndefined(context, value) || JSValueIsNull(context, value)) {
		*out = 0;
		return true;
	}
	double number = 0;
	if (!ReadNumber(context, value, &number, exception)) return false;
	if (!std::isfinite(number) || number <= 0 || number > static_cast<double>(std::numeric_limits<uint32_t>::max())) {
		ThrowTypeError(context, exception, std::string(name) + " must be a positive number");
		return false;
	}
	*out = static_cast<uint32_t>(number);
	return true;
}

bool ReadDecodeOptions(
	JSContextRef context, JSValueRef value, ImageDecodeOptions* options, JSValueRef* exception) {
	if (value == nullptr || JSValueIsUndefined(context, value)) return true;
	if (!JSValueIsObject(context, value)) {
		ThrowTypeError(context, exception, "decodeImage options must be an object");
		return false;
	}
	JSObjectRef object = JSValueToObject(context, value, exception);
	if (object == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	static const char* const premultiply[] = {"none", "premultiply"};
	static const char* const color_space[] = {"none", "default"};
	static const char* const orientation[] = {"from-image", "flipY"};
	static const char* const quality[] = {"low", "medium", "high"};
	size_t chosen = 0;
	if (ReadEnumOption(context, object, "premultiplyAlpha", premultiply, 2, &chosen, exception)) {
		options->premultiply_alpha = chosen == 0 ? PremultiplyAlpha::None : PremultiplyAlpha::Premultiply;
	} else if (exception != nullptr && *exception != nullptr) return false;
	if (ReadEnumOption(context, object, "colorSpaceConversion", color_space, 2, &chosen, exception)) {
		options->color_space_conversion =
			chosen == 0 ? ColorSpaceConversion::None : ColorSpaceConversion::Default;
	} else if (exception != nullptr && *exception != nullptr) return false;
	if (ReadEnumOption(context, object, "imageOrientation", orientation, 2, &chosen, exception)) {
		options->image_orientation = chosen == 0 ? ImageOrientation::FromImage : ImageOrientation::FlipY;
	} else if (exception != nullptr && *exception != nullptr) return false;
	if (ReadEnumOption(context, object, "resizeQuality", quality, 3, &chosen, exception)) {
		options->resize_quality = static_cast<ResizeQuality>(chosen);
	} else if (exception != nullptr && *exception != nullptr) return false;
	if (!ReadResizeOption(context, object, "resizeWidth", &options->resize_width, exception) ||
		!ReadResizeOption(context, object, "resizeHeight", &options->resize_height, exception)) {
		return false;
	}
	return true;
}

JSValueRef HostDecodeImage(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint8_t> input;
	if (!CopyArrayBufferBytes(*loop, Arg(context, argc, argv, 0), &input, exception)) {
		return JSValueMakeUndefined(context);
	}
	ImageDecodeOptions options;
	if (!ReadDecodeOptions(context, Arg(context, argc, argv, 1), &options, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise =
		JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
	if (promise == nullptr || resolve == nullptr || reject == nullptr ||
		(exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	loop->ProtectTracked(resolve);
	loop->ProtectTracked(reject);
	struct PromiseState {
		JSObjectRef resolve = nullptr;
		JSObjectRef reject = nullptr;
	};
	auto state = std::make_shared<PromiseState>(PromiseState{resolve, reject});
	std::weak_ptr<EventLoop> weak = loop->weak_from_this();
	auto done = [weak, state](bool ok, DecodedImage image, std::string error) {
		std::shared_ptr<EventLoop> loop = weak.lock();
		if (!loop) return;
		loop->Post([weak, state, ok, image = std::move(image), error = std::move(error)]() mutable {
			std::shared_ptr<EventLoop> loop = weak.lock();
			if (!loop || loop->stopping()) return;
			JSObjectRef resolve = state->resolve;
			JSObjectRef reject = state->reject;
			state->resolve = nullptr;
			state->reject = nullptr;
			JSContextRef ctx = loop->context();
			JSObjectRef result = nullptr;
			auto finish = [&](bool resolved, JSValueRef value) {
				JSObjectRef target = resolved ? resolve : reject;
				if (target != nullptr) {
					JSValueRef argument = value;
					JSObjectCallAsFunction(ctx, target, nullptr, 1, &argument, nullptr);
				}
				loop->UnprotectTracked(resolve);
				loop->UnprotectTracked(reject);
				loop->UnprotectTracked(result);
			};
			if (!ok) {
				finish(false, MakeJsError(ctx, error.empty() ? "image decoding failed" : error));
				return;
			}
			result = JSObjectMake(ctx, nullptr, nullptr);
			if (result == nullptr) {
				finish(false, MakeJsError(ctx, "cannot make the decoded image object"));
				return;
			}
			loop->ProtectTracked(result);
			JSValueRef failure = nullptr;
			static const char* formats[] = {"rgba8", "rgba8-srgb", "bgra8"};
			size_t format_index = 0;
			switch (image.format) {
			case DecodedImage::Format::Rgba8Unorm: format_index = 0; break;
			case DecodedImage::Format::Rgba8UnormSrgb: format_index = 1; break;
			case DecodedImage::Format::Bgra8Unorm: format_index = 2; break;
			}
			JSValueRef pixels = MakeArrayBufferOwned(ctx, std::move(image.pixels), &failure);
			const bool protect_pixels = failure == nullptr && pixels != nullptr;
			if (protect_pixels) loop->ProtectTracked(pixels);
			if (failure == nullptr) {
				SetJsProperty(ctx, result, "width", JSValueMakeNumber(ctx, image.width), &failure);
			}
			if (failure == nullptr) {
				SetJsProperty(ctx, result, "height", JSValueMakeNumber(ctx, image.height), &failure);
			}
			if (failure == nullptr) {
				SetJsProperty(
					ctx, result, "format",
					MakeJsStringValue(
						ctx, formats[format_index],
						std::char_traits<char>::length(formats[format_index])),
					&failure);
			}
			if (failure == nullptr) {
				SetJsProperty(ctx, result, "pixels", pixels, &failure);
			}
			if (protect_pixels) loop->UnprotectTracked(pixels);
			if (failure != nullptr) {
				finish(false, failure);
				return;
			}
			finish(true, result);
		});
	};
	try {
		loop->host().platform().DecodeImage(std::move(input), options, done);
	} catch (const std::exception& failure) {
		done(false, DecodedImage{}, failure.what());
	} catch (...) {
		done(false, DecodedImage{}, "image decoding failed");
	}
	return promise;
}

} // namespace

bool InstallRuntimeHelpers(EventLoop& loop, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSStringRef script = JSStringCreateWithUTF8CString(kHelperScript);
	JSStringRef filename = JSStringCreateWithUTF8CString("<null3d helpers>");
	if (script == nullptr || filename == nullptr) {
		if (script != nullptr) JSStringRelease(script);
		if (filename != nullptr) JSStringRelease(filename);
		ThrowError(context, exception, "cannot make the host helper script");
		return false;
	}
	JSValueRef value =
		JSEvaluateScript(context, script, nullptr, filename, 1, exception);
	JSStringRelease(script);
	JSStringRelease(filename);
	if (value == nullptr || (exception != nullptr && *exception != nullptr)) {
		if (exception != nullptr && *exception == nullptr) {
			ThrowError(context, exception, "cannot install the host helpers");
		}
		return false;
	}
	if (!JSValueIsObject(context, value)) {
		ThrowError(context, exception, "the host helpers script returned no object");
		return false;
	}
	JSObjectRef helpers = JSValueToObject(context, value, exception);
	if (helpers == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	loop.SetHelpers(helpers);
	return true;
}

bool InstallCommonHostHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	const struct {
		const char* name;
		JSObjectCallAsFunctionCallback callback;
	} entries[] = {
		{"now", &HostNow},
		{"requestFrame", &HostRequestFrame},
		{"cancelFrame", &HostCancelFrame},
		{"setTimeout", &HostSetTimeout},
		{"clearTimeout", &HostClearTimer},
		{"setInterval", &HostSetInterval},
		{"clearInterval", &HostClearTimer},
		{"queueMicrotask", &HostQueueMicrotask},
		{"log", &HostLog},
		{"readAsset", &HostReadAsset},
		{"readAssetRange", &HostReadAssetRange},
		{"utf8Encode", &HostUtf8Encode},
		{"utf8Decode", &HostUtf8Decode},
		{"deviceFacts", &HostDeviceFacts},
		{"decodeImage", &HostDecodeImage},
	};
	for (const auto& entry : entries) {
		if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
			return false;
		}
	}
	return true;
}

} // namespace null3d::host
