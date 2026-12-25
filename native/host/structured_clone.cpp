#include "structured_clone.h"

#include "event_loop.h"
#include "js_util.h"
#include "text.h"

#include <cmath>
#include <cstring>
#include <limits>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

enum Tag : uint8_t {
	kUndefined = 0,
	kNull = 1,
	kFalse = 2,
	kTrue = 3,
	kNumber = 4,
	kString = 5,
	kBigInt = 6,
	kObject = 7,
	kArray = 8,
	kDate = 9,
	kRegExp = 10,
	kMap = 11,
	kSet = 12,
	kArrayBuffer = 13,
	kTransferRef = 14,
	kTypedArray = 15,
	kDataView = 16,
	kError = 17,
	kRef = 18,
	kNamedTypedArray = 19,
	kBoxedNumber = 20,
	kBoxedString = 21,
	kBoxedBoolean = 22,
	kBoxedBigInt = 23,
	kKept = 24,
};

constexpr size_t kMaxDepth = 512;

class TrackedRef {
public:
	TrackedRef(EventLoop& loop, JSValueRef value) : loop_(loop), value_(value) {
		if (value_ != nullptr) loop_.ProtectTracked(value_);
	}
	~TrackedRef() {
		if (value_ != nullptr) loop_.UnprotectTracked(value_);
	}
	TrackedRef(const TrackedRef&) = delete;
	TrackedRef& operator=(const TrackedRef&) = delete;

	JSValueRef get() const { return value_; }
	bool valid() const { return value_ != nullptr; }

private:
	EventLoop& loop_;
	JSValueRef value_ = nullptr;
};

bool GetLength(
	EventLoop& loop, JSContextRef context, JSObjectRef object, size_t* length,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString("length");
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make the length name");
		return false;
	}
	JSValueRef value = JSObjectGetProperty(context, object, key, exception);
	JSStringRelease(key);
	if (exception != nullptr && *exception != nullptr) return false;
	TrackedRef root(loop, value);
	const double number = JSValueToNumber(context, value, exception);
	if (exception != nullptr && *exception != nullptr) return false;
	if (!std::isfinite(number) || number < 0 || number > 4294967295.0) {
		ThrowError(context, exception, "invalid array length");
		return false;
	}
	*length = static_cast<size_t>(number);
	return true;
}


class Serializer {
public:
	Serializer(EventLoop& loop, JSValueRef* exception)
		: loop_(loop), context_(loop.context()), exception_(exception) {}

	bool Serialize(JSValueRef value, JSValueRef transfer, SerializedMessage* message) {
		bool ok = PrepareTransfers(transfer);
		if (ok) ok = WriteValue(value);
		if (!ok) return false;
		transfer_bytes_.reserve(transfer_objects_.size());
		for (JSObjectRef buffer : transfer_objects_) {
			JSValueRef argument = buffer;
			JSValueRef moved = loop_.CallHelper("detachMove", 1, &argument, exception_);
			if (exception_ != nullptr && *exception_ != nullptr) return false;
			TrackedRef moved_root(loop_, moved);
			const uint8_t* bytes = nullptr;
			size_t length = 0;
			if (!ReadArrayBufferBytes(context_, moved, &bytes, &length, exception_)) {
				if (CheckException()) {
					ThrowError(context_, exception_, "cannot read a transferred ArrayBuffer");
				}
				return false;
			}
			std::vector<uint8_t> copy;
			if (length > 0) {
				if (bytes == nullptr) {
					return Fail("cannot read a transferred ArrayBuffer");
				}
				copy.assign(bytes, bytes + length);
			}
			transfer_bytes_.push_back(std::move(copy));
		}
		message->payload = std::move(payload_);
		message->transfers = std::move(transfer_bytes_);
		return true;
	}

private:
	bool Fail(const std::string& text) {
		ThrowError(context_, exception_, text);
		return false;
	}

	bool CheckException() const {
		return exception_ == nullptr || *exception_ == nullptr;
	}

	bool PrepareTransfers(JSValueRef transfer) {
		if (transfer == nullptr || JSValueIsUndefined(context_, transfer) ||
			JSValueIsNull(context_, transfer)) {
			return true;
		}
		if (!JSValueIsObject(context_, transfer) || !JSValueIsArray(context_, transfer)) {
			return Fail("the transfer list must be an array of ArrayBuffers");
		}
		JSObjectRef array = JSValueToObject(context_, transfer, exception_);
		if (array == nullptr || !CheckException()) return false;
		size_t count = 0;
		if (!GetLength(loop_, context_, array, &count, exception_)) return false;
		transfer_objects_.reserve(count);
		for (size_t i = 0; i < count; ++i) {
			JSValueRef item = JSObjectGetPropertyAtIndex(context_, array, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			if (item == nullptr || !JSValueIsObject(context_, item)) {
				ThrowTypeError(context_, exception_, "transfer list entries must be ArrayBuffers");
				return false;
			}
			JSValueRef type_exception = nullptr;
			const JSTypedArrayType type = JSValueGetTypedArrayType(context_, item, &type_exception);
			if (type_exception != nullptr) {
				if (exception_ != nullptr && *exception_ == nullptr) *exception_ = type_exception;
				return false;
			}
			if (type != kJSTypedArrayTypeArrayBuffer) {
				ThrowTypeError(context_, exception_, "transfer list entries must be ArrayBuffers");
				return false;
			}
			JSObjectRef object = JSValueToObject(context_, item, exception_);
			if (object == nullptr || !CheckException()) return false;
			for (JSObjectRef existing : transfer_objects_) {
				if (JSValueIsStrictEqual(context_, existing, object)) {
					return Fail("an ArrayBuffer appears more than once in the transfer list");
				}
			}
			transfer_objects_.push_back(object);
		}
		return true;
	}

	bool FindTransfer(JSObjectRef object, size_t* index) const {
		for (size_t i = 0; i < transfer_objects_.size(); ++i) {
			if (JSValueIsStrictEqual(context_, object, transfer_objects_[i])) {
				*index = i;
				return true;
			}
		}
		return false;
	}

	void WriteU8(uint8_t value) { payload_.push_back(value); }
	void WriteU32(uint32_t value) {
		const size_t at = payload_.size();
		payload_.resize(at + sizeof(value));
		std::memcpy(payload_.data() + at, &value, sizeof(value));
	}
	void WriteU64(uint64_t value) {
		const size_t at = payload_.size();
		payload_.resize(at + sizeof(value));
		std::memcpy(payload_.data() + at, &value, sizeof(value));
	}
	void WriteDouble(double value) {
		const size_t at = payload_.size();
		payload_.resize(at + sizeof(value));
		std::memcpy(payload_.data() + at, &value, sizeof(value));
	}
	void WriteBytes(const uint8_t* bytes, size_t length) {
		if (length == 0) return;
		const size_t at = payload_.size();
		payload_.resize(at + length);
		std::memcpy(payload_.data() + at, bytes, length);
	}
	bool WriteString(JSStringRef string) {
		const size_t length = JSStringGetLength(string);
		const JSChar* units = JSStringGetCharactersPtr(string);
		WriteU64(static_cast<uint64_t>(length));
		if (length > 0) {
			if (units == nullptr) return Fail("cannot read a JavaScript string");
			WriteBytes(reinterpret_cast<const uint8_t*>(units), length * sizeof(JSChar));
		}
		return true;
	}
	bool WriteStringValue(JSValueRef value) {
		JSStringRef string = JSValueToStringCopy(context_, value, exception_);
		if (string == nullptr || !CheckException()) return false;
		const bool ok = WriteString(string);
		JSStringRelease(string);
		return ok;
	}

	uint32_t AssignId(JSObjectRef object) {
		const uint32_t id = next_id_++;
		object_ids_[object] = id;
		return id;
	}

	bool WriteValue(JSValueRef value) {
		if (!CheckException()) return false;
		TrackedRef value_root(loop_, value);
		if (depth_ >= kMaxDepth) return Fail("the message is nested too deeply");
		++depth_;
		struct DepthGuard {
			size_t& depth;
			~DepthGuard() { --depth; }
		} guard{depth_};
		if (value == nullptr || JSValueIsUndefined(context_, value)) {
			WriteU8(kUndefined);
			return true;
		}
		if (JSValueIsNull(context_, value)) {
			WriteU8(kNull);
			return true;
		}
		if (JSValueIsBoolean(context_, value)) {
			WriteU8(JSValueToBoolean(context_, value) ? kTrue : kFalse);
			return true;
		}
		if (JSValueIsNumber(context_, value)) {
			WriteU8(kNumber);
			WriteDouble(JSValueToNumber(context_, value, exception_));
			return CheckException();
		}
		if (JSValueIsString(context_, value)) {
			WriteU8(kString);
			return WriteStringValue(value);
		}
		if (JSValueIsSymbol(context_, value)) {
			return Fail("a Symbol cannot be cloned");
		}
		if (JSValueIsBigInt(context_, value)) {
			WriteU8(kBigInt);
			return WriteStringValue(value);
		}
		if (!JSValueIsObject(context_, value)) return Fail("the value cannot be cloned");
		JSObjectRef object = JSValueToObject(context_, value, exception_);
		if (object == nullptr || !CheckException()) return false;

		size_t transfer_index = 0;
		if (FindTransfer(object, &transfer_index)) {
			WriteU8(kTransferRef);
			WriteU32(static_cast<uint32_t>(transfer_index));
			return true;
		}
		const auto existing = object_ids_.find(object);
		if (existing != object_ids_.end()) {
			WriteU8(kRef);
			WriteU32(existing->second);
			return true;
		}
		if (JSObjectIsFunction(context_, object)) return Fail("a function cannot be cloned");

		if (JSValueIsArray(context_, value)) return WriteArray(object);
		JSValueRef type_exception = nullptr;
		const JSTypedArrayType type = JSValueGetTypedArrayType(context_, value, &type_exception);
		if (type_exception != nullptr) {
			if (exception_ != nullptr && *exception_ == nullptr) *exception_ = type_exception;
			return false;
		}
		if (type == kJSTypedArrayTypeArrayBuffer) {
			// Some JavaScriptCore builds report shared memory as an ArrayBuffer.
			JSValueRef shared = loop_.CallHelper("isSharedBuffer", 1, &value, exception_);
			if (!CheckException()) return false;
			if (JSValueToBoolean(context_, shared))
				return Fail("DataCloneError: the native host shares no memory between threads");
			return WriteArrayBuffer(object);
		}
		if (type != kJSTypedArrayTypeNone) return WriteTypedArray(object, type);
		JSValueRef kind_value = loop_.CallHelper("classify", 1, &value, exception_);
		if (!CheckException()) return false;
		TrackedRef kind_root(loop_, kind_value);
		std::string kind;
		if (kind_value != nullptr && !JSValueIsUndefined(context_, kind_value) &&
			!JSValueIsNull(context_, kind_value)) {
			if (!JsValueToUtf8(context_, kind_value, kind, exception_)) return false;
		}
		if (kind == "boxed-number") return WriteBoxedNumber(object);
		if (kind == "boxed-string") return WriteBoxedString(object);
		if (kind == "boxed-boolean") return WriteBoxedBoolean(object);
		if (kind == "boxed-bigint") return WriteBoxedBigInt(object);
		if (kind == "boxed-symbol") return Fail("a Symbol cannot be cloned");
		if (kind == "dataview") return WriteDataView(object);
		if (kind == "regexp") return WriteRegExp(object);
		if (kind == "map") return WriteMap(object);
		if (kind == "set") return WriteSet(object);
		if (kind == "error") return WriteError(object);
		if (kind == "Float16Array") {
			JSValueRef name = MakeJsStringValue(context_, kind.data(), kind.size());
			if (name == nullptr) return Fail("cannot encode the typed array name");
			return WriteNamedTypedArray(object, name);
		}
		if (kind == "kept") return WriteKept(object);
		if (kind == "move-only")
			return Fail("DataCloneError: a MessagePort must be listed in the transfer list");
		if (kind == "promise") return Fail("a Promise cannot be cloned");
		if (kind == "weakmap") return Fail("a WeakMap cannot be cloned");
		if (kind == "weakset") return Fail("a WeakSet cannot be cloned");
		// The native host's contexts share no memory, so shared memory and WebAssembly objects are
		// refused, as a browser refuses them on a page without cross-origin isolation.
		if (kind == "shared-buffer")
			return Fail("DataCloneError: the native host shares no memory between threads");
		if (kind == "webassembly")
			return Fail("DataCloneError: a WebAssembly object cannot be cloned on the native host; send its bytes");
		if (JSValueIsDate(context_, value)) return WriteDate(object);
		const uint32_t id = AssignId(object);
		WriteU8(kObject);
		WriteU32(id);
		return WriteFields(object);
	}

	// Writes an object of a class that the receiver also has: the place of the class in the list that
	// both sides gave, and the fields that the object sends.
	bool WriteKept(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef index = loop_.CallHelper("keptIndex", 1, args, exception_);
		if (!CheckException()) return false;
		const double place = JSValueToNumber(context_, index, exception_);
		JSValueRef fields = loop_.CallHelper("keptFields", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef fields_root(loop_, fields);
		JSObjectRef fields_object = JSValueToObject(context_, fields, exception_);
		if (fields_object == nullptr || !CheckException()) return false;
		WriteU8(kKept);
		WriteU32(id);
		WriteU8(static_cast<uint8_t>(place));
		return WriteFields(fields_object);
	}

	bool WriteArray(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		WriteU8(kArray);
		WriteU32(id);
		size_t length = 0;
		if (!GetLength(loop_, context_, object, &length, exception_)) return false;
		WriteU64(static_cast<uint64_t>(length));
		JSValueRef undefined = JSValueMakeUndefined(context_);
		for (size_t i = 0; i < length; ++i) {
			JSValueRef item =
				JSObjectGetPropertyAtIndex(context_, object, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			TrackedRef item_root(loop_, item);
			if (item == undefined || JSValueIsUndefined(context_, item)) {
				JSValueRef args[2] = {
					object, JSValueMakeNumber(context_, static_cast<double>(i)),
				};
				JSValueRef has = loop_.CallHelper("arrayHas", 2, args, exception_);
				if (!CheckException()) return false;
				if (!JSValueToBoolean(context_, has)) {
					WriteU8(0);
					continue;
				}
			}
			WriteU8(1);
			if (!WriteValue(item)) return false;
		}
		JSValueRef args[1] = {object};
		JSValueRef extra_value = loop_.CallHelper("arrayExtraKeys", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef extra_root(loop_, extra_value);
		if (!JSValueIsArray(context_, extra_value)) {
			return Fail("cannot read the array properties");
		}
		JSObjectRef extra = JSValueToObject(context_, extra_value, exception_);
		if (extra == nullptr || !CheckException()) return false;
		size_t extra_count = 0;
		if (!GetLength(loop_, context_, extra, &extra_count, exception_)) return false;
		WriteU64(static_cast<uint64_t>(extra_count));
		for (size_t i = 0; i < extra_count; ++i) {
			JSValueRef key =
				JSObjectGetPropertyAtIndex(context_, extra, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			TrackedRef key_root(loop_, key);
			if (!WriteStringValue(key)) return false;
			JSValueRef item = JSObjectGetPropertyForKey(context_, object, key, exception_);
			if (!CheckException()) return false;
			TrackedRef item_root(loop_, item);
			if (!WriteValue(item)) return false;
		}
		return true;
	}

	bool WriteBoxedNumber(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef primitive = loop_.CallHelper("unboxNumber", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef root(loop_, primitive);
		const double number = JSValueToNumber(context_, primitive, exception_);
		if (!CheckException()) return false;
		WriteU8(kBoxedNumber);
		WriteU32(id);
		WriteDouble(number);
		return true;
	}

	bool WriteBoxedString(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef primitive = loop_.CallHelper("unboxString", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef root(loop_, primitive);
		WriteU8(kBoxedString);
		WriteU32(id);
		return WriteStringValue(primitive);
	}

	bool WriteBoxedBoolean(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef primitive = loop_.CallHelper("unboxBoolean", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef root(loop_, primitive);
		WriteU8(kBoxedBoolean);
		WriteU32(id);
		WriteU8(JSValueToBoolean(context_, primitive) ? 1 : 0);
		return true;
	}

	bool WriteBoxedBigInt(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef primitive = loop_.CallHelper("unboxBigInt", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef root(loop_, primitive);
		WriteU8(kBoxedBigInt);
		WriteU32(id);
		return WriteStringValue(primitive);
	}

	bool WriteArrayBuffer(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		WriteU8(kArrayBuffer);
		WriteU32(id);
		std::vector<uint8_t> bytes;
		if (!CopyArrayBufferBytes(loop_, object, &bytes, exception_)) return false;
		WriteU64(static_cast<uint64_t>(bytes.size()));
		WriteBytes(bytes.data(), bytes.size());
		return true;
	}

	bool WriteTypedArray(JSObjectRef object, JSTypedArrayType type) {
		const uint32_t id = AssignId(object);
		WriteU8(kTypedArray);
		WriteU32(id);
		WriteU8(static_cast<uint8_t>(type));
		JSValueRef failure = nullptr;
		JSObjectRef buffer = JSObjectGetTypedArrayBuffer(context_, object, &failure);
		if (buffer == nullptr || failure != nullptr) {
			if (exception_ != nullptr && *exception_ == nullptr && failure != nullptr) {
				*exception_ = failure;
			}
			if (CheckException()) ThrowError(context_, exception_, "cannot read a typed array");
			return false;
		}
		if (!WriteValue(buffer)) return false;
		const size_t offset = JSObjectGetTypedArrayByteOffset(context_, object, &failure);
		if (failure != nullptr) {
			if (exception_ != nullptr && *exception_ == nullptr) *exception_ = failure;
			return false;
		}
		const size_t length = JSObjectGetTypedArrayLength(context_, object, &failure);
		if (failure != nullptr) {
			if (exception_ != nullptr && *exception_ == nullptr) *exception_ = failure;
			return false;
		}
		WriteU64(static_cast<uint64_t>(offset));
		WriteU64(static_cast<uint64_t>(length));
		return true;
	}

	bool WriteNamedTypedArray(JSObjectRef object, JSValueRef name) {
		const uint32_t id = AssignId(object);
		TrackedRef name_root(loop_, name);
		JSValueRef args[1] = {object};
		JSValueRef info = loop_.CallHelper("typedArrayInfo", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, info);
		if (!JSValueIsArray(context_, info)) return Fail("cannot read a typed array");
		JSObjectRef array = JSValueToObject(context_, info, exception_);
		if (array == nullptr || !CheckException()) return false;
		JSValueRef buffer = JSObjectGetPropertyAtIndex(context_, array, 0, exception_);
		if (!CheckException()) return false;
		TrackedRef buffer_root(loop_, buffer);
		JSValueRef offset_value = JSObjectGetPropertyAtIndex(context_, array, 1, exception_);
		if (!CheckException()) return false;
		TrackedRef offset_root(loop_, offset_value);
		JSValueRef length_value = JSObjectGetPropertyAtIndex(context_, array, 2, exception_);
		if (!CheckException()) return false;
		TrackedRef length_root(loop_, length_value);
		const double offset = JSValueToNumber(context_, offset_value, exception_);
		const double length = JSValueToNumber(context_, length_value, exception_);
		if (!CheckException() || !std::isfinite(offset) || !std::isfinite(length) || offset < 0 ||
			length < 0) {
			return Fail("cannot read a typed array");
		}
		WriteU8(kNamedTypedArray);
		WriteU32(id);
		if (!WriteStringValue(name)) return false;
		if (!WriteValue(buffer)) return false;
		WriteU64(static_cast<uint64_t>(offset));
		WriteU64(static_cast<uint64_t>(length));
		return true;
	}

	bool WriteDataView(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef info = loop_.CallHelper("dataViewInfo", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, info);
		if (!JSValueIsObject(context_, info) || !JSValueIsArray(context_, info)) {
			return Fail("cannot read a DataView");
		}
		JSObjectRef array = JSValueToObject(context_, info, exception_);
		if (array == nullptr || !CheckException()) return false;
		JSValueRef buffer = JSObjectGetPropertyAtIndex(context_, array, 0, exception_);
		if (!CheckException()) return false;
		TrackedRef buffer_root(loop_, buffer);
		JSValueRef offset_value = JSObjectGetPropertyAtIndex(context_, array, 1, exception_);
		if (!CheckException()) return false;
		TrackedRef offset_root(loop_, offset_value);
		JSValueRef length_value = JSObjectGetPropertyAtIndex(context_, array, 2, exception_);
		if (!CheckException()) return false;
		TrackedRef length_root(loop_, length_value);
		const double offset = JSValueToNumber(context_, offset_value, exception_);
		const double length = JSValueToNumber(context_, length_value, exception_);
		if (!CheckException() || !std::isfinite(offset) || !std::isfinite(length) || offset < 0 ||
			length < 0) {
			return Fail("cannot read a DataView");
		}
		WriteU8(kDataView);
		WriteU32(id);
		if (!WriteValue(buffer)) return false;
		WriteU64(static_cast<uint64_t>(offset));
		WriteU64(static_cast<uint64_t>(length));
		return true;
	}

	bool WriteDate(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef time = loop_.CallHelper("dateTime", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef root(loop_, time);
		const double ms = JSValueToNumber(context_, time, exception_);
		if (!CheckException()) return false;
		WriteU8(kDate);
		WriteU32(id);
		WriteDouble(ms);
		return true;
	}

	bool WriteRegExp(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef info = loop_.CallHelper("regexpInfo", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, info);
		if (!JSValueIsArray(context_, info)) return Fail("cannot read a RegExp");
		JSObjectRef array = JSValueToObject(context_, info, exception_);
		if (array == nullptr || !CheckException()) return false;
		JSValueRef source = JSObjectGetPropertyAtIndex(context_, array, 0, exception_);
		if (!CheckException()) return false;
		TrackedRef source_root(loop_, source);
		JSValueRef flags = JSObjectGetPropertyAtIndex(context_, array, 1, exception_);
		if (!CheckException()) return false;
		TrackedRef flags_root(loop_, flags);
		WriteU8(kRegExp);
		WriteU32(id);
		if (!WriteStringValue(source)) return false;
		return WriteStringValue(flags);
	}

	bool WriteMap(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef entries = loop_.CallHelper("mapEntries", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, entries);
		JSObjectRef array = JSValueToObject(context_, entries, exception_);
		if (array == nullptr || !CheckException()) return false;
		size_t count = 0;
		if (!GetLength(loop_, context_, array, &count, exception_)) return false;
		WriteU8(kMap);
		WriteU32(id);
		WriteU64(static_cast<uint64_t>(count));
		for (size_t i = 0; i < count; ++i) {
			JSValueRef pair = JSObjectGetPropertyAtIndex(context_, array, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			TrackedRef pair_root(loop_, pair);
			JSObjectRef pair_array = JSValueToObject(context_, pair, exception_);
			if (pair_array == nullptr || !CheckException()) return false;
			JSValueRef key = JSObjectGetPropertyAtIndex(context_, pair_array, 0, exception_);
			if (!CheckException()) return false;
			TrackedRef key_root(loop_, key);
			JSValueRef item = JSObjectGetPropertyAtIndex(context_, pair_array, 1, exception_);
			if (!CheckException()) return false;
			TrackedRef item_root(loop_, item);
			if (!WriteValue(key) || !WriteValue(item)) return false;
		}
		return true;
	}

	bool WriteSet(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef entries = loop_.CallHelper("setValues", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, entries);
		JSObjectRef array = JSValueToObject(context_, entries, exception_);
		if (array == nullptr || !CheckException()) return false;
		size_t count = 0;
		if (!GetLength(loop_, context_, array, &count, exception_)) return false;
		WriteU8(kSet);
		WriteU32(id);
		WriteU64(static_cast<uint64_t>(count));
		for (size_t i = 0; i < count; ++i) {
			JSValueRef item = JSObjectGetPropertyAtIndex(context_, array, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			TrackedRef item_root(loop_, item);
			if (!WriteValue(item)) return false;
		}
		return true;
	}

	bool WriteError(JSObjectRef object) {
		const uint32_t id = AssignId(object);
		JSValueRef args[1] = {object};
		JSValueRef info = loop_.CallHelper("errorInfo", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, info);
		if (!JSValueIsArray(context_, info)) return Fail("cannot read an Error");
		JSObjectRef array = JSValueToObject(context_, info, exception_);
		if (array == nullptr || !CheckException()) return false;
		JSValueRef name = JSObjectGetPropertyAtIndex(context_, array, 0, exception_);
		if (!CheckException()) return false;
		TrackedRef name_root(loop_, name);
		JSValueRef message = JSObjectGetPropertyAtIndex(context_, array, 1, exception_);
		if (!CheckException()) return false;
		TrackedRef message_root(loop_, message);
		JSValueRef stack = JSObjectGetPropertyAtIndex(context_, array, 2, exception_);
		if (!CheckException()) return false;
		TrackedRef stack_root(loop_, stack);
		WriteU8(kError);
		WriteU32(id);
		if (!WriteStringValue(name) || !WriteStringValue(message) || !WriteStringValue(stack)) {
			return false;
		}
		JSValueRef cause_info = loop_.CallHelper("errorCause", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef cause_tracked(loop_, cause_info);
		if (!JSValueIsArray(context_, cause_info)) return Fail("cannot read an Error");
		JSObjectRef cause_array = JSValueToObject(context_, cause_info, exception_);
		if (cause_array == nullptr || !CheckException()) return false;
		size_t cause_count = 0;
		if (!GetLength(loop_, context_, cause_array, &cause_count, exception_)) return false;
		if (cause_count == 0) {
			WriteU8(0);
			return true;
		}
		if (cause_count != 1) return Fail("cannot read an Error");
		WriteU8(1);
		JSValueRef cause = JSObjectGetPropertyAtIndex(context_, cause_array, 0, exception_);
		if (!CheckException()) return false;
		TrackedRef cause_root(loop_, cause);
		return WriteValue(cause);
	}

	// Writes the number of own fields of an object, and then each key and value.
	bool WriteFields(JSObjectRef object) {
		JSValueRef args[1] = {object};
		JSValueRef keys = loop_.CallHelper("objectKeys", 1, args, exception_);
		if (!CheckException()) return false;
		TrackedRef tracked(loop_, keys);
		JSObjectRef key_array = JSValueToObject(context_, keys, exception_);
		if (key_array == nullptr || !CheckException()) return false;
		size_t count = 0;
		if (!GetLength(loop_, context_, key_array, &count, exception_)) return false;
		WriteU64(static_cast<uint64_t>(count));
		for (size_t i = 0; i < count; ++i) {
			JSValueRef key = JSObjectGetPropertyAtIndex(context_, key_array, static_cast<unsigned>(i), exception_);
			if (!CheckException()) return false;
			TrackedRef key_root(loop_, key);
			if (!WriteStringValue(key)) return false;
			JSValueRef item = JSObjectGetPropertyForKey(context_, object, key, exception_);
			if (!CheckException()) return false;
			TrackedRef item_root(loop_, item);
			if (!WriteValue(item)) return false;
		}
		return true;
	}

	EventLoop& loop_;
	JSContextRef context_;
	JSValueRef* exception_;
	std::vector<uint8_t> payload_;
	std::vector<JSObjectRef> transfer_objects_;
	std::vector<std::vector<uint8_t>> transfer_bytes_;
	std::unordered_map<JSObjectRef, uint32_t> object_ids_;
	uint32_t next_id_ = 1;
	size_t depth_ = 0;
};

class Deserializer {
public:
	Deserializer(EventLoop& loop, const SerializedMessage& message, JSValueRef* exception)
		: loop_(loop), context_(loop.context()), message_(message), exception_(exception) {
		transfer_objects_.assign(message.transfers.size(), nullptr);
	}

	bool Deserialize(JSValueRef* result) {
		if (!ReadValue(result)) return false;
		if (offset_ != message_.payload.size()) {
			ThrowError(context_, exception_, "invalid worker message");
			return false;
		}
		return true;
	}

	~Deserializer() {
		for (JSValueRef value : created_) loop_.UnprotectTracked(value);
	}

private:
	bool CheckException() const { return exception_ == nullptr || *exception_ == nullptr; }

	bool Fail(const std::string& text) {
		ThrowError(context_, exception_, text);
		return false;
	}

	bool ReadBytes(size_t length, const uint8_t** out) {
		if (length > message_.payload.size() - offset_) {
			return Fail("invalid worker message");
		}
		*out = message_.payload.data() + offset_;
		offset_ += length;
		return true;
	}

	bool ReadU8(uint8_t* value) {
		const uint8_t* bytes = nullptr;
		if (!ReadBytes(1, &bytes)) return false;
		*value = bytes[0];
		return true;
	}

	bool ReadU32(uint32_t* value) {
		const uint8_t* bytes = nullptr;
		if (!ReadBytes(sizeof(*value), &bytes)) return false;
		std::memcpy(value, bytes, sizeof(*value));
		return true;
	}

	bool ReadU64(uint64_t* value) {
		const uint8_t* bytes = nullptr;
		if (!ReadBytes(sizeof(*value), &bytes)) return false;
		std::memcpy(value, bytes, sizeof(*value));
		return true;
	}

	bool ReadDouble(double* value) {
		const uint8_t* bytes = nullptr;
		if (!ReadBytes(sizeof(*value), &bytes)) return false;
		std::memcpy(value, bytes, sizeof(*value));
		return true;
	}

	bool ReadStringValue(JSValueRef* value) {
		uint64_t length = 0;
		if (!ReadU64(&length)) return false;
		if (length > (std::numeric_limits<size_t>::max() / sizeof(JSChar))) {
			return Fail("invalid worker message");
		}
		const uint8_t* bytes = nullptr;
		if (!ReadBytes(static_cast<size_t>(length) * sizeof(JSChar), &bytes)) return false;
		static const JSChar empty = 0;
		JSStringRef string = JSStringCreateWithCharacters(
			length > 0 ? reinterpret_cast<const JSChar*>(bytes) : &empty,
			static_cast<size_t>(length));
		if (string == nullptr) return Fail("cannot make a message string");
		JSValueRef result = JSValueMakeString(context_, string);
		JSStringRelease(string);
		if (result == nullptr) return Fail("cannot make a message string");
		*value = Track(result);
		return true;
	}

	// Sets an own field. A field named __proto__ is defined, because a set would change the prototype.
	bool SetField(JSObjectRef object, JSValueRef key, JSValueRef item) {
		if (proto_key_ == nullptr) {
			proto_key_ = Track(MakeJsStringValue(context_, "__proto__", 9));
			if (proto_key_ == nullptr) return Fail("cannot make a message string");
		}
		if (JSValueIsStrictEqual(context_, key, proto_key_)) {
			JSValueRef args[3] = {object, key, item};
			loop_.CallHelper("defineField", 3, args, exception_);
		} else {
			JSObjectSetPropertyForKey(
				context_, object, key, item, kJSPropertyAttributeNone, exception_);
		}
		return CheckException();
	}

	JSValueRef Track(JSValueRef value) {
		if (value != nullptr) {
			loop_.ProtectTracked(value);
			created_.push_back(value);
		}
		return value;
	}

	bool StoreObject(uint32_t id, JSValueRef value, JSValueRef* out) {
		if (id == 0) return Fail("invalid worker message");
		if (objects_.size() <= id) objects_.resize(id + 1, nullptr);
		if (objects_[id] != nullptr) return Fail("invalid worker message");
		objects_[id] = value;
		Track(value);
		*out = value;
		return true;
	}

	JSValueRef ObjectById(uint32_t id) const {
		if (id == 0 || id >= objects_.size()) return nullptr;
		return objects_[id];
	}

	bool ReadValue(JSValueRef* value) {
		if (!CheckException()) return false;
		if (depth_ >= kMaxDepth) return Fail("the message is nested too deeply");
		++depth_;
		struct DepthGuard {
			size_t& depth;
			~DepthGuard() { --depth; }
		} guard{depth_};
		uint8_t tag = 0;
		if (!ReadU8(&tag)) return false;
		switch (tag) {
		case kUndefined:
			*value = JSValueMakeUndefined(context_);
			return true;
		case kNull:
			*value = JSValueMakeNull(context_);
			return true;
		case kFalse:
			*value = JSValueMakeBoolean(context_, false);
			return true;
		case kTrue:
			*value = JSValueMakeBoolean(context_, true);
			return true;
		case kNumber: {
			double number = 0;
			if (!ReadDouble(&number)) return false;
			*value = JSValueMakeNumber(context_, number);
			return true;
		}
		case kString:
			return ReadStringValue(value);
		case kBigInt: {
			JSValueRef text = nullptr;
			if (!ReadStringValue(&text)) return false;
			JSValueRef argument = text;
			JSValueRef big = loop_.CallHelper("makeBigInt", 1, &argument, exception_);
			if (!CheckException()) return false;
			*value = Track(big);
			return true;
		}
		case kRef: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef object = ObjectById(id);
			if (object == nullptr) return Fail("invalid worker message");
			*value = object;
			return true;
		}
		case kTransferRef: {
			uint32_t index = 0;
			if (!ReadU32(&index)) return false;
			if (index >= message_.transfers.size()) return Fail("invalid worker message");
			if (transfer_objects_[index] == nullptr) {
				const std::vector<uint8_t>& bytes = message_.transfers[index];
				JSValueRef buffer = MakeArrayBufferFromBytes(
					context_, bytes.empty() ? nullptr : bytes.data(), bytes.size(), exception_);
				if (!CheckException()) return false;
				transfer_objects_[index] = Track(buffer);
			}
			*value = transfer_objects_[index];
			return true;
		}
		case kArrayBuffer: {
			uint32_t id = 0;
			uint64_t length = 0;
			if (!ReadU32(&id) || !ReadU64(&length)) return false;
			if (length > static_cast<uint64_t>(std::numeric_limits<size_t>::max())) {
				return Fail("invalid worker message");
			}
			const uint8_t* bytes = nullptr;
			if (!ReadBytes(static_cast<size_t>(length), &bytes)) return false;
			JSValueRef buffer = MakeArrayBufferFromBytes(context_, bytes, static_cast<size_t>(length), exception_);
			if (!CheckException()) return false;
			return StoreObject(id, buffer, value);
		}
		case kTypedArray: {
			uint32_t id = 0;
			uint8_t type_byte = 0;
			if (!ReadU32(&id) || !ReadU8(&type_byte)) return false;
			const JSTypedArrayType type = static_cast<JSTypedArrayType>(type_byte);
			if (type == kJSTypedArrayTypeNone || type == kJSTypedArrayTypeArrayBuffer) {
				return Fail("invalid worker message");
			}
			JSValueRef buffer_value = nullptr;
			if (!ReadValue(&buffer_value)) return false;
			if (!JSValueIsObject(context_, buffer_value)) return Fail("invalid worker message");
			JSObjectRef buffer = JSValueToObject(context_, buffer_value, exception_);
			if (buffer == nullptr || !CheckException()) return false;
			uint64_t offset = 0;
			uint64_t length = 0;
			if (!ReadU64(&offset) || !ReadU64(&length)) return false;
			if (offset > std::numeric_limits<size_t>::max() ||
				length > std::numeric_limits<size_t>::max()) {
				return Fail("invalid worker message");
			}
			JSObjectRef view = JSObjectMakeTypedArrayWithArrayBufferAndOffset(
				context_, type, buffer, static_cast<size_t>(offset), static_cast<size_t>(length),
				exception_);
			if (view == nullptr || !CheckException()) return false;
			return StoreObject(id, view, value);
		}
		case kNamedTypedArray: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef name = nullptr;
			if (!ReadStringValue(&name)) return false;
			JSValueRef buffer_value = nullptr;
			if (!ReadValue(&buffer_value)) return false;
			uint64_t offset = 0;
			uint64_t length = 0;
			if (!ReadU64(&offset) || !ReadU64(&length)) return false;
			JSValueRef args[4] = {
				name, buffer_value, JSValueMakeNumber(context_, static_cast<double>(offset)),
				JSValueMakeNumber(context_, static_cast<double>(length)),
			};
			JSValueRef view = loop_.CallHelper("newTypedArray", 4, args, exception_);
			if (!CheckException()) return false;
			if (view == nullptr || JSValueIsNull(context_, view)) {
				return Fail("the worker message names an unsupported typed array");
			}
			return StoreObject(id, view, value);
		}
		case kDataView: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef buffer_value = nullptr;
			if (!ReadValue(&buffer_value)) return false;
			uint64_t offset = 0;
			uint64_t length = 0;
			if (!ReadU64(&offset) || !ReadU64(&length)) return false;
			JSValueRef args[3] = {
				buffer_value, JSValueMakeNumber(context_, static_cast<double>(offset)),
				JSValueMakeNumber(context_, static_cast<double>(length)),
			};
			JSValueRef view = loop_.CallHelper("newDataView", 3, args, exception_);
			if (!CheckException()) return false;
			return StoreObject(id, view, value);
		}
		case kDate: {
			uint32_t id = 0;
			double ms = 0;
			if (!ReadU32(&id) || !ReadDouble(&ms)) return false;
			JSValueRef argument = JSValueMakeNumber(context_, ms);
			JSObjectRef date = JSObjectMakeDate(context_, 1, &argument, exception_);
			if (date == nullptr || !CheckException()) return false;
			return StoreObject(id, date, value);
		}
		case kRegExp: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef source = nullptr;
			JSValueRef flags = nullptr;
			if (!ReadStringValue(&source) || !ReadStringValue(&flags)) return false;
			JSValueRef args[2] = {source, flags};
			JSObjectRef regexp = JSObjectMakeRegExp(context_, 2, args, exception_);
			if (regexp == nullptr || !CheckException()) return false;
			return StoreObject(id, regexp, value);
		}
		case kMap: {
			uint32_t id = 0;
			uint64_t count = 0;
			if (!ReadU32(&id) || !ReadU64(&count)) return false;
			JSValueRef map = loop_.CallHelper("newMap", 0, nullptr, exception_);
			if (!CheckException()) return false;
			if (!StoreObject(id, map, value)) return false;
			for (uint64_t i = 0; i < count; ++i) {
				JSValueRef key = nullptr;
				JSValueRef item = nullptr;
				if (!ReadValue(&key) || !ReadValue(&item)) return false;
				JSValueRef args[3] = {map, key, item};
				loop_.CallHelper("mapSet", 3, args, exception_);
				if (!CheckException()) return false;
			}
			return true;
		}
		case kSet: {
			uint32_t id = 0;
			uint64_t count = 0;
			if (!ReadU32(&id) || !ReadU64(&count)) return false;
			JSValueRef set = loop_.CallHelper("newSet", 0, nullptr, exception_);
			if (!CheckException()) return false;
			if (!StoreObject(id, set, value)) return false;
			for (uint64_t i = 0; i < count; ++i) {
				JSValueRef item = nullptr;
				if (!ReadValue(&item)) return false;
				JSValueRef args[2] = {set, item};
				loop_.CallHelper("setAdd", 2, args, exception_);
				if (!CheckException()) return false;
			}
			return true;
		}
		case kError: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef name = nullptr;
			JSValueRef message = nullptr;
			JSValueRef stack = nullptr;
			if (!ReadStringValue(&name) || !ReadStringValue(&message) ||
				!ReadStringValue(&stack)) {
				return false;
			}
			uint8_t has_cause = 0;
			if (!ReadU8(&has_cause) || has_cause > 1) return Fail("invalid worker message");
			JSValueRef args[3] = {name, message, stack};
			JSValueRef error = loop_.CallHelper("newError", 3, args, exception_);
			if (!CheckException()) return false;
			if (!StoreObject(id, error, value)) return false;
			if (has_cause != 0) {
				JSValueRef cause = nullptr;
				if (!ReadValue(&cause)) return false;
				JSObjectRef error_object = JSValueToObject(context_, error, exception_);
				if (error_object == nullptr || !CheckException()) return false;
				JSValueRef cause_args[2] = {error, cause};
				loop_.CallHelper("setErrorCause", 2, cause_args, exception_);
				if (!CheckException()) return false;
			}
			return true;
		}
		case kBoxedNumber: {
			uint32_t id = 0;
			double number = 0;
			if (!ReadU32(&id) || !ReadDouble(&number)) return false;
			JSValueRef primitive = JSValueMakeNumber(context_, number);
			JSValueRef args[1] = {primitive};
			JSValueRef boxed = loop_.CallHelper("boxValue", 1, args, exception_);
			if (!CheckException()) return false;
			return StoreObject(id, boxed, value);
		}
		case kBoxedString: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef primitive = nullptr;
			if (!ReadStringValue(&primitive)) return false;
			JSValueRef args[1] = {primitive};
			JSValueRef boxed = loop_.CallHelper("boxValue", 1, args, exception_);
			if (!CheckException()) return false;
			return StoreObject(id, boxed, value);
		}
		case kBoxedBoolean: {
			uint32_t id = 0;
			uint8_t flag = 0;
			if (!ReadU32(&id) || !ReadU8(&flag) || flag > 1) {
				return Fail("invalid worker message");
			}
			JSValueRef primitive = JSValueMakeBoolean(context_, flag != 0);
			JSValueRef args[1] = {primitive};
			JSValueRef boxed = loop_.CallHelper("boxValue", 1, args, exception_);
			if (!CheckException()) return false;
			return StoreObject(id, boxed, value);
		}
		case kBoxedBigInt: {
			uint32_t id = 0;
			if (!ReadU32(&id)) return false;
			JSValueRef text = nullptr;
			if (!ReadStringValue(&text)) return false;
			JSValueRef big_args[1] = {text};
			JSValueRef big = loop_.CallHelper("makeBigInt", 1, big_args, exception_);
			if (!CheckException()) return false;
			Track(big);
			JSValueRef box_args[1] = {big};
			JSValueRef boxed = loop_.CallHelper("boxValue", 1, box_args, exception_);
			if (!CheckException()) return false;
			return StoreObject(id, boxed, value);
		}
		case kObject:
		case kKept: {
			uint32_t id = 0;
			uint8_t place = 0;
			uint64_t count = 0;
			if (!ReadU32(&id) || (tag == kKept && !ReadU8(&place)) || !ReadU64(&count)) return false;
			JSObjectRef object = JSObjectMake(context_, nullptr, nullptr);
			if (object == nullptr) return Fail("cannot make a message object");
			if (!StoreObject(id, object, value)) return false;
			for (uint64_t i = 0; i < count; ++i) {
				JSValueRef key = nullptr;
				JSValueRef item = nullptr;
				if (!ReadStringValue(&key) || !ReadValue(&item)) return false;
				if (!SetField(object, key, item)) return false;
			}
			if (tag != kKept) return true;
			JSValueRef args[2] = {object, JSValueMakeNumber(context_, place)};
			loop_.CallHelper("adoptKept", 2, args, exception_);
			return CheckException();
		}
		case kArray: {
			uint32_t id = 0;
			uint64_t length = 0;
			if (!ReadU32(&id) || !ReadU64(&length)) return false;
			if (length > 4294967295.0) return Fail("invalid worker message");
			JSObjectRef array = JSObjectMakeArray(context_, 0, nullptr, exception_);
			if (array == nullptr || !CheckException()) return false;
			if (!StoreObject(id, array, value)) return false;
			if (length > 0) {
				JSStringRef length_key = JSStringCreateWithUTF8CString("length");
				if (length_key != nullptr) {
					JSObjectSetProperty(
						context_, array, length_key,
						JSValueMakeNumber(context_, static_cast<double>(length)),
						kJSPropertyAttributeNone, exception_);
					JSStringRelease(length_key);
				}
				if (!CheckException()) return false;
			}
			for (uint64_t i = 0; i < length; ++i) {
				uint8_t present = 0;
				if (!ReadU8(&present)) return false;
				if (present > 1) return Fail("invalid worker message");
				if (present == 0) continue;
				JSValueRef item = nullptr;
				if (!ReadValue(&item)) return false;
				JSObjectSetPropertyAtIndex(
					context_, array, static_cast<unsigned>(i), item, exception_);
				if (!CheckException()) return false;
			}
			uint64_t extra_count = 0;
			if (!ReadU64(&extra_count)) return false;
			if (extra_count > message_.payload.size() - offset_) {
				return Fail("invalid worker message");
			}
			for (uint64_t i = 0; i < extra_count; ++i) {
				JSValueRef key = nullptr;
				JSValueRef item = nullptr;
				if (!ReadStringValue(&key) || !ReadValue(&item)) return false;
				if (!SetField(array, key, item)) return false;
			}
			return true;
		}
		default:
			return Fail("invalid worker message");
		}
	}

	EventLoop& loop_;
	JSContextRef context_;
	const SerializedMessage& message_;
	JSValueRef* exception_;
	size_t offset_ = 0;
	std::vector<JSValueRef> objects_;
	std::vector<JSValueRef> transfer_objects_;
	std::vector<JSValueRef> created_;
	JSValueRef proto_key_ = nullptr;
	size_t depth_ = 0;
};

} // namespace

bool SerializeMessage(
	EventLoop& loop, JSValueRef value, JSValueRef transfer, SerializedMessage* message,
	JSValueRef* exception) {
	if (message == nullptr) {
		ThrowError(loop.context(), exception, "message output is null");
		return false;
	}
	TrackedRef root(loop, value);
	TrackedRef transfer_root(loop, transfer);
	Serializer serializer(loop, exception);
	return serializer.Serialize(value, transfer, message);
}

bool DeserializeMessage(
	EventLoop& loop, const SerializedMessage& message, JSValueRef* value,
	JSValueRef* exception) {
	Deserializer deserializer(loop, message, exception);
	return deserializer.Deserialize(value);
}

} // namespace null3d::host
