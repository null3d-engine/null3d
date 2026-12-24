#include "host_hooks.h"

#include "blob_urls.h"
#include "decoder_hooks.h"
#include "event_loop.h"
#include "host.h"
#include "image_decode.h"
#include "js_util.h"
#include "platform.h"
#include "save_hooks.h"
#include "text.h"

#include <cctype>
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
  var ObjectCtor = Object;
  var ObjectKeys = Object.keys;
  var hasOwn = Object.prototype.hasOwnProperty;
  var objectToString = Object.prototype.toString;
  var defineProperty = Object.defineProperty;
  var getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  var getPrototypeOf = Object.getPrototypeOf;
  var from = Array.from;
  var mathFloor = Math.floor;
  var NumberCtor = Number;
  var StringCtor = String;
  var BooleanCtor = Boolean;
  var BigIntCtor = typeof BigInt === 'function' ? BigInt : null;
  var NumberValueOf = Number.prototype.valueOf;
  var StringValueOf = String.prototype.valueOf;
  var BooleanValueOf = Boolean.prototype.valueOf;
  var BigIntValueOf = BigIntCtor ? BigIntCtor.prototype.valueOf : null;
  var MapCtor = Map;
  var SetCtor = Set;
  var WeakMapCtor = typeof WeakMap === 'function' ? WeakMap : null;
  var WeakSetCtor = typeof WeakSet === 'function' ? WeakSet : null;
  var mappedRangeBuffers = WeakSetCtor ? new WeakSetCtor() : null;
  var keptPrototypes = [];
  var MoveOnlyCtor = null;
  var setPrototypeOf = ObjectCtor.setPrototypeOf;
  function keptIndexOf(value) {
    var prototype = getPrototypeOf(value);
    for (var i = 0; i < keptPrototypes.length; i++)
      if (keptPrototypes[i] === prototype) return i;
    return -1;
  }
  function assertTransferable(buffer) {
    if (mappedRangeBuffers && mappedRangeBuffers.has(buffer)) {
      throw new TypeError('A mapped GPUBuffer range cannot be transferred');
    }
  }
  var mapEntriesMethod = Map.prototype.entries;
  var mapSetMethod = Map.prototype.set;
  var setValuesMethod = Set.prototype.values;
  var setAddMethod = Set.prototype.add;
  var DateCtor = Date;
  var dateGetTime = Date.prototype.getTime;
  var RegExpCtor = RegExp;
  var regexpSourceGet = getOwnPropertyDescriptor(RegExpCtor.prototype, 'source').get;
  var regexpFlagsGet = getOwnPropertyDescriptor(RegExpCtor.prototype, 'flags').get;
  var ErrorCtors = {
    Error: Error, TypeError: TypeError, RangeError: RangeError,
    ReferenceError: ReferenceError, SyntaxError: SyntaxError,
    EvalError: EvalError, URIError: URIError
  };
  var DataViewCtor = DataView;
  var dvBufferGet = getOwnPropertyDescriptor(DataViewCtor.prototype, 'buffer').get;
  var dvByteOffsetGet = getOwnPropertyDescriptor(DataViewCtor.prototype, 'byteOffset').get;
  var dvByteLengthGet = getOwnPropertyDescriptor(DataViewCtor.prototype, 'byteLength').get;
  var ArrayBufferCtor = ArrayBuffer;
  var arrayBufferSlice = ArrayBufferCtor.prototype.slice;
  var arrayBufferTransfer = ArrayBufferCtor.prototype.transfer;
  var arrayBufferTransferToFixed = ArrayBufferCtor.prototype.transferToFixedLength;
  var ArrayBufferIsView = ArrayBufferCtor.isView;
  if (typeof arrayBufferTransfer === 'function') {
    ArrayBufferCtor.prototype.transfer = function () {
      assertTransferable(this);
      return arrayBufferTransfer.apply(this, arguments);
    };
  }
  if (typeof arrayBufferTransferToFixed === 'function') {
    ArrayBufferCtor.prototype.transferToFixedLength = function () {
      assertTransferable(this);
      return arrayBufferTransferToFixed.apply(this, arguments);
    };
  }
  var SharedArrayBufferCtor = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : null;
  var WebAssemblyNs = typeof WebAssembly === 'object' && WebAssembly !== null ? WebAssembly : null;
  var webAssemblyCtors = WebAssemblyNs
    ? ['Module', 'Instance', 'Memory', 'Table', 'Global', 'Tag'].map(function (name) {
        return WebAssemblyNs[name];
      }).filter(function (ctor) { return typeof ctor === 'function'; })
    : [];
  var Uint8ArrayCtor = Uint8Array;
  var uint8Slice = Uint8ArrayCtor.prototype.slice;
  var typedArrayProto = getPrototypeOf(Uint8ArrayCtor.prototype);
  var taBufferGet = getOwnPropertyDescriptor(typedArrayProto, 'buffer').get;
  var taByteOffsetGet = getOwnPropertyDescriptor(typedArrayProto, 'byteOffset').get;
  var taByteLengthGet = getOwnPropertyDescriptor(typedArrayProto, 'byteLength').get;
  var taLengthGet = getOwnPropertyDescriptor(typedArrayProto, 'length').get;
  var Float16ArrayCtor = typeof Float16Array === 'function' ? Float16Array : null;
  var PromiseCtor = Promise;
  var promiseResolve = PromiseCtor.resolve;
  var promiseThen = PromiseCtor.prototype.then;
  class GPUValidationError extends Error {
    constructor(message) { super(String(message ?? '')); this.name = 'GPUValidationError'; }
  }
  class GPUOutOfMemoryError extends Error {
    constructor(message) { super(String(message ?? '')); this.name = 'GPUOutOfMemoryError'; }
  }
  class GPUInternalError extends Error {
    constructor(message) { super(String(message ?? '')); this.name = 'GPUInternalError'; }
  }
  class GPUPipelineError extends Error {
    constructor(message, options) {
      super(String(message ?? ''));
      this.name = 'GPUPipelineError';
      this.reason = options && options.reason === 'internal' ? 'internal' : 'validation';
    }
  }
  class GPUDeviceLostInfo {
    constructor(message, reason, readOldPieces) {
      this.message = String(message ?? '');
      this.reason = reason || 'unknown';
      this.readOldPieces = readOldPieces === true;
    }
  }
  class GPUUncapturedErrorEvent {
    constructor(type, init) {
      this.type = String(type ?? '');
      this.error = init && init.error ? init.error : null;
    }
  }
  function arrayBufferOf(view) {
    var copy = uint8Slice.call(view);
    return taBufferGet.call(copy);
  }
  return {
    objectKeys: function (value) { return ObjectKeys(value); },
    arrayExtraKeys: function (array) {
      var keys = ObjectKeys(array);
      var extra = [];
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var number = NumberCtor(key);
        var isIndex = key !== '' && StringCtor(number) === key && number >= 0 &&
          number < 4294967295 && mathFloor(number) === number;
        if (!isIndex) extra[extra.length] = key;
      }
      return extra;
    },
    arrayHas: function (array, index) { return hasOwn.call(array, index); },
    isSharedBuffer: function (value) { return objectToString.call(value) === '[object SharedArrayBuffer]'; },
    setMessageClasses: function (kept, moveOnly) {
      var prototypes = [];
      for (var i = 0; i < kept.length; i++) prototypes[i] = kept[i].prototype;
      keptPrototypes = prototypes;
      MoveOnlyCtor = moveOnly;
    },
    keptIndex: function (value) { return keptIndexOf(value); },
    keptFields: function (value) {
      return typeof value.messageFields === 'function' ? value.messageFields() : value;
    },
    adoptKept: function (fields, index) {
      if (index < keptPrototypes.length) setPrototypeOf(fields, keptPrototypes[index]);
    },
    defineField: function (target, key, value) {
      defineProperty(target, key, {
        value: value, writable: true, configurable: true, enumerable: true
      });
    },
    classify: function (value) {
      if (keptIndexOf(value) >= 0) return 'kept';
      if (MoveOnlyCtor && value instanceof MoveOnlyCtor) return 'move-only';
      if (value instanceof DataViewCtor) return 'dataview';
      if (value instanceof RegExpCtor) return 'regexp';
      if (value instanceof MapCtor) return 'map';
      if (value instanceof SetCtor) return 'set';
      if (value instanceof ErrorCtors.Error) return 'error';
      if (Float16ArrayCtor && value instanceof Float16ArrayCtor) return 'Float16Array';
      if (value instanceof PromiseCtor) return 'promise';
      if (WeakMapCtor && value instanceof WeakMapCtor) return 'weakmap';
      if (WeakSetCtor && value instanceof WeakSetCtor) return 'weakset';
      if (value instanceof NumberCtor) return 'boxed-number';
      if (value instanceof StringCtor) return 'boxed-string';
      if (value instanceof BooleanCtor) return 'boxed-boolean';
      var tag = objectToString.call(value);
      if (tag === '[object BigInt]') return 'boxed-bigint';
      if (tag === '[object Symbol]') return 'boxed-symbol';
      if (tag === '[object SharedArrayBuffer]') return 'shared-buffer';
      for (var k = 0; k < webAssemblyCtors.length; k++) {
        if (value instanceof webAssemblyCtors[k]) return 'webassembly';
      }
      return '';
    },
    unboxNumber: function (value) { return NumberValueOf.call(value); },
    unboxString: function (value) { return StringValueOf.call(value); },
    unboxBoolean: function (value) { return BooleanValueOf.call(value); },
    unboxBigInt: function (value) { return BigIntValueOf.call(value); },
    boxValue: function (value) { return ObjectCtor(value); },
    mapEntries: function (map) { return from(mapEntriesMethod.call(map)); },
    newMap: function () { return new MapCtor(); },
    mapSet: function (map, key, value) { mapSetMethod.call(map, key, value); },
    setValues: function (set) { return from(setValuesMethod.call(set)); },
    newSet: function () { return new SetCtor(); },
    newSetFromArray: function (values) { return new SetCtor(values); },
    setAdd: function (set, value) { setAddMethod.call(set, value); },
    regexpInfo: function (value) {
      return [regexpSourceGet.call(value), regexpFlagsGet.call(value)];
    },
    errorInfo: function (value) { return [value.name, value.message, value.stack]; },
    errorCause: function (value) {
      if (!hasOwn.call(value, 'cause')) return [];
      return [value.cause];
    },
    setErrorCause: function (error, cause) {
      defineProperty(error, 'cause', {
        value: cause, writable: true, configurable: true, enumerable: false
      });
    },
    newError: function (name, message, stack) {
      var Ctor = hasOwn.call(ErrorCtors, name) ? ErrorCtors[name] : ErrorCtors.Error;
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
      return [dvBufferGet.call(value), dvByteOffsetGet.call(value), dvByteLengthGet.call(value)];
    },
    newDataView: function (buffer, offset, length) {
      return new DataViewCtor(buffer, offset, length);
    },
    typedArrayInfo: function (value) {
      return [taBufferGet.call(value), taByteOffsetGet.call(value), taLengthGet.call(value)];
    },
    newTypedArray: function (name, buffer, offset, length) {
      if (name === 'Float16Array' && Float16ArrayCtor) {
        return new Float16ArrayCtor(buffer, offset, length);
      }
      return null;
    },
    dateTime: function (value) { return dateGetTime.call(value); },
    newDate: function (ms) { return new DateCtor(ms); },
    newRegExp: function (source, flags) { return new RegExpCtor(source, flags); },
    makeBigInt: function (text) { return BigIntCtor(text); },
    queueMicrotask: function (callback) {
      promiseThen.call(promiseResolve.call(PromiseCtor), callback);
    },
    copyBuffer: function (buffer) { return arrayBufferSlice.call(buffer, 0); },
    sourceElementSize: function (value) {
      if (value && typeof value === 'object' && ArrayBufferIsView(value) &&
          !(value instanceof DataViewCtor) && typeof value.BYTES_PER_ELEMENT === 'number') {
        return value.BYTES_PER_ELEMENT;
      }
      return 1;
    },
    copyBytes: function (value) {
      if (value instanceof ArrayBufferCtor) return arrayBufferSlice.call(value, 0);
      if (ArrayBufferIsView(value)) {
        var isView = value instanceof DataViewCtor;
        var buffer = isView ? dvBufferGet.call(value) : taBufferGet.call(value);
        var offset = isView ? dvByteOffsetGet.call(value) : taByteOffsetGet.call(value);
        var length = isView ? dvByteLengthGet.call(value) : taByteLengthGet.call(value);
        return arrayBufferOf(new Uint8ArrayCtor(buffer, offset, length));
      }
      if (SharedArrayBufferCtor && value instanceof SharedArrayBufferCtor) {
        return arrayBufferOf(new Uint8ArrayCtor(value));
      }
      return null;
    },
    detachMove: function (buffer) {
      assertTransferable(buffer);
      return arrayBufferTransfer.call(buffer);
    },
    markMappedRange: function (buffer) {
      if (mappedRangeBuffers) mappedRangeBuffers.add(buffer);
    },
    detachArrayBuffer: function (buffer) {
      try {
        if (arrayBufferTransfer) arrayBufferTransfer.call(buffer);
      } catch (error) {}
    },
    installGpuErrorGlobals: function (global) {
      global.GPUValidationError = GPUValidationError;
      global.GPUOutOfMemoryError = GPUOutOfMemoryError;
      global.GPUInternalError = GPUInternalError;
      global.GPUPipelineError = GPUPipelineError;
      global.GPUDeviceLostInfo = GPUDeviceLostInfo;
      global.GPUUncapturedErrorEvent = GPUUncapturedErrorEvent;
    },
    makeGpuNamedError: function (name, message) {
      if (name === 'GPUValidationError') return new GPUValidationError(message);
      if (name === 'GPUOutOfMemoryError') return new GPUOutOfMemoryError(message);
      if (name === 'GPUInternalError') return new GPUInternalError(message);
      return new Error(String(message ?? ''));
    },
    makeGpuPipelineError: function (message, reason) {
      return new GPUPipelineError(message, { reason: reason });
    },
    makeGpuDeviceLostInfo: function (message, reason, readOldPieces) {
      return new GPUDeviceLostInfo(message, reason, readOldPieces);
    },
    makeGpuUncapturedErrorEvent: function (error) {
      return new GPUUncapturedErrorEvent('uncapturederror', { error: error });
    }
  };
})())JS";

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
	loop->RequestPlatformFrame();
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

JSValueRef HostSetMessageClasses(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	JSValueRef types[2] = {Arg(context, argc, argv, 0), Arg(context, argc, argv, 1)};
	if (ToCallable(context, types[1], exception) == nullptr) return JSValueMakeUndefined(context);
	loop->CallHelper("setMessageClasses", 2, types, exception);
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
	loop->NoteHostLog();
	loop->host().Report(line.data(), line.size());
	return JSValueMakeUndefined(context);
}

bool HasUrlScheme(const std::string& path) {
	if (path.empty() || !std::isalpha(static_cast<unsigned char>(path[0]))) return false;
	for (size_t i = 1; i < path.size(); ++i) {
		const unsigned char byte = static_cast<unsigned char>(path[i]);
		if (byte == ':') return true;
		if (!(std::isalnum(byte) || byte == '+' || byte == '-' || byte == '.')) return false;
	}
	return false;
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
	if (HasUrlScheme(path)) {
		ThrowError(context, exception, "URL scheme is not available in the app assets: " + path);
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
	if (HasUrlScheme(path)) {
		ThrowError(context, exception, "URL scheme is not available in the app assets: " + path);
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
	if (!DecodeUtf8ToUnits(bytes.data(), bytes.size(), fatal, units, true)) {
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
	if (!set("pointerCoarse", JSValueMakeBoolean(context, facts.pointer_coarse)) ||
		!set("prefersReducedMotion", JSValueMakeBoolean(context, facts.prefers_reduced_motion))) {
		return JSValueMakeUndefined(context);
	}
	const std::string color_scheme = facts.color_scheme == "dark" ? "dark" : "light";
	if (!set(
			"colorScheme",
			MakeJsStringValue(context, color_scheme.data(), color_scheme.size()))) {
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
	JSValueRef input_value = Arg(context, argc, argv, 0);
	if (JSValueIsObject(context, input_value)) {
		JSValueRef type_failure = nullptr;
		if (JSValueGetTypedArrayType(context, input_value, &type_failure) ==
				kJSTypedArrayTypeArrayBuffer &&
			type_failure == nullptr) {
			JSObjectRef object = JSValueToObject(context, input_value, nullptr);
			JSValueRef failure = nullptr;
			const size_t length = object != nullptr
				? JSObjectGetArrayBufferByteLength(context, object, &failure)
				: 0;
			if (failure == nullptr && length > kMaxImageInputBytes) {
				JSObjectRef resolve = nullptr;
				JSObjectRef reject = nullptr;
				JSObjectRef promise =
					JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
				if (promise != nullptr && reject != nullptr) {
					JSValueRef argument =
						MakeJsError(context, "the image input exceeds the host byte limit");
					JSObjectCallAsFunction(context, reject, nullptr, 1, &argument, nullptr);
					return promise;
				}
			}
		}
	}
	std::vector<uint8_t> input;
	if (!CopyArrayBufferBytes(*loop, input_value, &input, exception)) {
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

JSValueRef HostBroadcastOpen(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().BroadcastOpenHook(*loop, context, argc, argv, exception);
}

JSValueRef HostBroadcastPost(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().BroadcastPostHook(*loop, context, argc, argv, exception);
}

JSValueRef HostBroadcastClose(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().BroadcastCloseHook(*loop, context, argc, argv, exception);
}

JSValueRef HostViewInfo(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().ViewInfoHook(context, argc, argv, exception);
}

JSValueRef HostViewToken(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().ViewTokenHook(context, argc, argv, exception);
}

JSValueRef HostViewObserve(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().ViewObserveHook(*loop, context, argc, argv, exception);
}

JSValueRef HostLifecycleHidden(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().LifecycleHiddenHook(context);
}

JSValueRef HostLifecycleLeaving(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[], JSValueRef*) {
	return JSValueMakeBoolean(context, EventLoop::WorkEnds());
}

JSValueRef HostLifecycleUnheard(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
	JSValueRef* exception) {
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	const Host& host = loop->host();
	return JSValueMakeBoolean(context, host.leaving() && !host.close_heard());
}

JSValueRef HostLifecycleBeginSave(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
	JSValueRef* exception) {
	if (EventLoop* loop = CurrentLoop(context, exception)) loop->host().BeginScriptSave();
	return JSValueMakeUndefined(context);
}

JSValueRef HostLifecycleEndSave(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
	JSValueRef* exception) {
	if (EventLoop* loop = CurrentLoop(context, exception)) loop->host().EndScriptSave();
	return JSValueMakeUndefined(context);
}

JSValueRef HostLifecycleObserve(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().LifecycleObserveHook(*loop, context, argc, argv, exception);
}

JSValueRef HostInputObserveScene(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputObserveSceneHook(*loop, context, argc, argv, exception);
}

JSValueRef HostInputRequestPointerLock(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputRequestPointerLockHook(*loop, context, argc, argv, exception);
}

JSValueRef HostInputExitPointerLock(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputExitPointerLockHook(context, argc, argv, exception);
}

JSValueRef HostInputPointerLocked(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputPointerLockedHook(context, argc, argv, exception);
}

JSValueRef HostInputObservePointerLock(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputObservePointerLockHook(*loop, context, argc, argv, exception);
}

JSValueRef HostInputGamepads(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputGamepadsHook(context, exception);
}

JSValueRef HostInputObserveGamepads(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().InputObserveGamepadsHook(*loop, context, argc, argv, exception);
}

JSValueRef HostReportStart(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().ReportStartHook(context, argc, argv, exception);
}

JSValueRef HostReportSketchStopped(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().ReportSketchStoppedHook(context, argc, argv, exception);
}

JSValueRef HostUiSendMessage(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiSendMessageHook(context, argc, argv, exception);
}

JSValueRef HostUiOnMessage(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiOnMessageHook(*loop, context, argc, argv, exception);
}

JSValueRef HostUiObserveLabelBindings(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiObserveLabelBindingsHook(*loop, context, argc, argv, exception);
}

JSValueRef HostUiSendLabelFrame(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiSendLabelFrameHook(*loop, context, argc, argv, exception);
}

JSValueRef HostUiClearLabels(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiClearLabelsHook(context, argc, argv, exception);
}

JSValueRef HostUiStats(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().UiStatsHook(context, exception);
}

JSValueRef HostNetworkFetch(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().NetworkFetchHook(*loop, context, argc, argv, exception);
}

JSValueRef HostNetworkCancel(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return loop->host().NetworkCancelHook(*loop, context, argc, argv, exception);
}

JSValueRef HostSceneCanvasToken(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, static_cast<double>(loop->host().scene_canvas_token()));
}

JSValueRef HostDisplayIntervalMs(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, loop->host().platform().DisplayIntervalMs());
}

JSValueRef HostThermal(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	const char* label = "nominal";
	switch (loop->host().platform().Thermal()) {
	case ThermalState::Nominal: label = "nominal"; break;
	case ThermalState::Fair: label = "fair"; break;
	case ThermalState::Serious: label = "serious"; break;
	case ThermalState::Critical: label = "critical"; break;
	}
	return MakeJsStringValue(context, label, std::char_traits<char>::length(label));
}

JSValueRef HostShaderStoreStartReadOldPieces(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	(void)exception;
	const webgpu::ShaderStore* store = webgpu::ShaderStore::ForProcess();
	return JSValueMakeBoolean(context, store != nullptr && store->StartReadOldPieces());
}

JSValueRef HostShaderStoreReadNothing(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	(void)exception;
	if (webgpu::ShaderStore* store = webgpu::ShaderStore::ForProcess()) store->ReadNothing();
	return JSValueMakeUndefined(context);
}

JSValueRef HostStorageGetItem(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string kind;
	std::string key;
	if (!ReadString(context, Arg(context, argc, argv, 0), &kind, exception) ||
		!ReadString(context, Arg(context, argc, argv, 1), &key, exception))
		return JSValueMakeUndefined(context);
	WebStorage* storage = loop->host().storage();
	if (storage == nullptr) return JSValueMakeNull(context);
	const std::optional<std::string> value = storage->Get(kind, key);
	if (!value) return JSValueMakeNull(context);
	return MakeJsStringValue(context, value->data(), value->size());
}

JSValueRef HostStorageSetItem(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string kind;
	std::string key;
	std::string value;
	if (!ReadString(context, Arg(context, argc, argv, 0), &kind, exception) ||
		!ReadString(context, Arg(context, argc, argv, 1), &key, exception) ||
		!ReadString(context, Arg(context, argc, argv, 2), &value, exception))
		return JSValueMakeUndefined(context);
	WebStorage* storage = loop->host().storage();
	if (storage == nullptr || !storage->Set(kind, key, value)) {
		ThrowError(context, exception, "the native storage could not be written");
	}
	return JSValueMakeUndefined(context);
}

JSValueRef HostStorageRemoveItem(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string kind;
	std::string key;
	if (!ReadString(context, Arg(context, argc, argv, 0), &kind, exception) ||
		!ReadString(context, Arg(context, argc, argv, 1), &key, exception))
		return JSValueMakeUndefined(context);
	WebStorage* storage = loop->host().storage();
	if (storage == nullptr || !storage->Remove(kind, key)) {
		ThrowError(context, exception, "the native storage could not be written");
	}
	return JSValueMakeUndefined(context);
}

JSValueRef HostStorageClear(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string kind;
	if (!ReadString(context, Arg(context, argc, argv, 0), &kind, exception))
		return JSValueMakeUndefined(context);
	WebStorage* storage = loop->host().storage();
	if (storage == nullptr || !storage->Clear(kind)) {
		ThrowError(context, exception, "the native storage could not be cleared");
	}
	return JSValueMakeUndefined(context);
}

JSValueRef HostStorageKeys(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::string kind;
	if (!ReadString(context, Arg(context, argc, argv, 0), &kind, exception))
		return JSValueMakeUndefined(context);
	WebStorage* storage = loop->host().storage();
	const std::vector<std::string> keys =
		storage == nullptr ? std::vector<std::string>{} : storage->Keys(kind);
	JSObjectRef array = JSObjectMakeArray(context, 0, nullptr, exception);
	if (array == nullptr) return JSValueMakeUndefined(context);
	for (size_t i = 0; i < keys.size(); ++i) {
		JSValueRef value = MakeJsStringValue(context, keys[i].data(), keys[i].size());
		if (value == nullptr) return JSValueMakeUndefined(context);
		JSObjectSetPropertyAtIndex(context, array, static_cast<unsigned>(i), value, exception);
		if (exception != nullptr && *exception != nullptr) return JSValueMakeUndefined(context);
	}
	return array;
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
		{"setMessageClasses", &HostSetMessageClasses},
		{"log", &HostLog},
		{"readAsset", &HostReadAsset},
		{"readAssetRange", &HostReadAssetRange},
		{"utf8Encode", &HostUtf8Encode},
		{"utf8Decode", &HostUtf8Decode},
		{"deviceFacts", &HostDeviceFacts},
		{"decodeImage", &HostDecodeImage},
		{"broadcastOpen", &HostBroadcastOpen},
		{"broadcastPost", &HostBroadcastPost},
		{"broadcastClose", &HostBroadcastClose},
		{"sceneCanvasToken", &HostSceneCanvasToken},
		{"reportStart", &HostReportStart},
		{"reportSketchStopped", &HostReportSketchStopped},
		{"displayIntervalMs", &HostDisplayIntervalMs},
		{"thermal", &HostThermal},
		{"shaderStoreStartReadOldPieces", &HostShaderStoreStartReadOldPieces},
		{"shaderStoreReadNothing", &HostShaderStoreReadNothing},
	};
	for (const auto& entry : entries) {
		if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
			return false;
		}
	}
	if (WebStorage* storage = loop.host().storage(); storage != nullptr && storage->available()) {
		const struct {
			const char* name;
			JSObjectCallAsFunctionCallback callback;
		} storage_entries[] = {
			{"storageGetItem", &HostStorageGetItem},
			{"storageSetItem", &HostStorageSetItem},
			{"storageRemoveItem", &HostStorageRemoveItem},
			{"storageClear", &HostStorageClear},
			{"storageKeys", &HostStorageKeys},
		};
		for (const auto& entry : storage_entries) {
			if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
				return false;
			}
		}
	}
	JSObjectRef view = JSObjectMake(context, nullptr, nullptr);
	if (view == nullptr) {
		ThrowError(context, exception, "cannot make the view hooks object");
		return false;
	}
	if (!InstallJsFunction(context, view, "info", &HostViewInfo, exception) ||
		!InstallJsFunction(context, view, "viewToken", &HostViewToken, exception) ||
		!InstallJsFunction(context, view, "observe", &HostViewObserve, exception) ||
		!SetJsProperty(context, controls, "view", view, exception)) {
		return false;
	}
	JSObjectRef lifecycle = JSObjectMake(context, nullptr, nullptr);
	if (lifecycle == nullptr) {
		ThrowError(context, exception, "cannot make the lifecycle hooks object");
		return false;
	}
	if (!InstallJsFunction(context, lifecycle, "hidden", &HostLifecycleHidden, exception) ||
		!InstallJsFunction(context, lifecycle, "leaving", &HostLifecycleLeaving, exception) ||
		!InstallJsFunction(context, lifecycle, "unheard", &HostLifecycleUnheard, exception) ||
		!InstallJsFunction(context, lifecycle, "observe", &HostLifecycleObserve, exception) ||
		!SetJsProperty(context, controls, "lifecycle", lifecycle, exception)) {
		return false;
	}
	// The host counts these saves on the main thread alone.
	if (loop.host().main_loop() == &loop &&
		(!InstallJsFunction(context, lifecycle, "beginSave", &HostLifecycleBeginSave, exception) ||
			!InstallJsFunction(context, lifecycle, "endSave", &HostLifecycleEndSave, exception))) {
		return false;
	}
	JSObjectRef input = JSObjectMake(context, nullptr, nullptr);
	if (input == nullptr) {
		ThrowError(context, exception, "cannot make the input hooks object");
		return false;
	}
	if (!InstallJsFunction(context, input, "observeScene", &HostInputObserveScene, exception) ||
		!InstallJsFunction(
			context, input, "requestPointerLock", &HostInputRequestPointerLock, exception) ||
		!InstallJsFunction(
			context, input, "exitPointerLock", &HostInputExitPointerLock, exception) ||
		!InstallJsFunction(context, input, "pointerLocked", &HostInputPointerLocked, exception) ||
		!InstallJsFunction(
			context, input, "observePointerLock", &HostInputObservePointerLock, exception) ||
		!InstallJsFunction(context, input, "gamepads", &HostInputGamepads, exception) ||
		!InstallJsFunction(
			context, input, "observeGamepads", &HostInputObserveGamepads, exception) ||
		!SetJsProperty(context, controls, "input", input, exception)) {
		return false;
	}
	JSObjectRef ui = JSObjectMake(context, nullptr, nullptr);
	if (ui == nullptr) {
		ThrowError(context, exception, "cannot make the UI hooks object");
		return false;
	}
	if (!InstallJsFunction(context, ui, "sendMessage", &HostUiSendMessage, exception) ||
		!InstallJsFunction(context, ui, "onMessage", &HostUiOnMessage, exception) ||
		!InstallJsFunction(
			context, ui, "observeLabelBindings", &HostUiObserveLabelBindings, exception) ||
		!InstallJsFunction(context, ui, "sendLabelFrame", &HostUiSendLabelFrame, exception) ||
		!InstallJsFunction(context, ui, "clearLabels", &HostUiClearLabels, exception) ||
		!InstallJsFunction(context, ui, "stats", &HostUiStats, exception) ||
		!SetJsProperty(context, controls, "ui", ui, exception)) {
		return false;
	}
	JSObjectRef network = JSObjectMake(context, nullptr, nullptr);
	if (network == nullptr) {
		ThrowError(context, exception, "cannot make the network hooks object");
		return false;
	}
	if (!InstallJsFunction(context, network, "networkFetch", &HostNetworkFetch, exception) ||
		!InstallJsFunction(context, network, "networkCancel", &HostNetworkCancel, exception) ||
		!SetJsProperty(context, controls, "network", network, exception)) {
		return false;
	}
	return InstallDecoderHooks(loop, controls, exception) &&
		InstallBlobUrlHooks(loop, controls, exception) &&
		InstallSaveHooks(loop, controls, exception);
}

} // namespace null3d::host
