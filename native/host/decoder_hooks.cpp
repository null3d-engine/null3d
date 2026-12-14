#include "decoder_hooks.h"

#include "decoders.h"
#include "event_loop.h"
#include "js_util.h"
#include "meshopt_levels.h"
#include "text.h"

#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <new>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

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

bool ReadNumber(
	JSContextRef context, JSValueRef value, const char* name, double* out,
	JSValueRef* exception) {
	if (value == nullptr || !JSValueIsNumber(context, value)) {
		ThrowTypeError(context, exception, std::string(name) + " must be a number");
		return false;
	}
	*out = JSValueToNumber(context, value, nullptr);
	return true;
}

bool ReadUint32(
	JSContextRef context, JSValueRef value, const char* name, uint32_t* out,
	JSValueRef* exception) {
	double number = 0;
	if (!ReadNumber(context, value, name, &number, exception)) return false;
	if (!std::isfinite(number) || number < 0 || number != std::floor(number) ||
		number > std::numeric_limits<uint32_t>::max()) {
		ThrowTypeError(context, exception, std::string(name) + " must be a non-negative integer");
		return false;
	}
	*out = static_cast<uint32_t>(number);
	return true;
}

bool ReadFloat(
	JSContextRef context, JSValueRef value, const char* name, float* out,
	JSValueRef* exception) {
	double number = 0;
	if (!ReadNumber(context, value, name, &number, exception)) return false;
	*out = static_cast<float>(number);
	return true;
}

bool ReadProperty(
	JSContextRef context, JSObjectRef object, const char* name, JSValueRef* out,
	JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make a property name");
		return false;
	}
	*out = JSObjectGetProperty(context, object, key, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

// Copies an ArrayBuffer or any ArrayBufferView, keeping the source buffer detachable.
bool CopyInput(
	EventLoop& loop, JSValueRef value, const char* what, std::vector<uint8_t>* out,
	JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSValueRef copy = loop.CallHelper("copyBytes", 1, &value, exception);
	if (copy == nullptr || (exception != nullptr && *exception != nullptr)) return false;
	if (JSValueIsNull(context, copy)) {
		ThrowTypeError(
			context, exception,
			std::string("expected an ArrayBuffer or typed array for ") + what);
		return false;
	}
	const uint8_t* bytes = nullptr;
	size_t length = 0;
	if (!ReadArrayBufferBytes(context, copy, &bytes, &length, exception)) return false;
	out->clear();
	if (length == 0) return true;
	if (bytes == nullptr) {
		ThrowError(context, exception, std::string("cannot read the bytes of ") + what);
		return false;
	}
	out->assign(bytes, bytes + length);
	return true;
}

bool ReadWords(
	EventLoop& loop, JSValueRef value, const char* what, std::vector<uint32_t>* out,
	JSValueRef* exception) {
	std::vector<uint8_t> bytes;
	if (!CopyInput(loop, value, what, &bytes, exception)) return false;
	if (bytes.size() % sizeof(uint32_t) != 0) {
		ThrowTypeError(
			loop.context(), exception, std::string(what) + " must hold 32-bit words");
		return false;
	}
	out->resize(bytes.size() / sizeof(uint32_t));
	if (!bytes.empty()) std::memcpy(out->data(), bytes.data(), bytes.size());
	return true;
}

bool ReadFloats(
	EventLoop& loop, JSValueRef value, const char* what, std::vector<float>* out,
	JSValueRef* exception) {
	std::vector<uint8_t> bytes;
	if (!CopyInput(loop, value, what, &bytes, exception)) return false;
	if (bytes.size() % sizeof(float) != 0) {
		ThrowTypeError(
			loop.context(), exception, std::string(what) + " must hold 32-bit floats");
		return false;
	}
	out->resize(bytes.size() / sizeof(float));
	if (!bytes.empty()) std::memcpy(out->data(), bytes.data(), bytes.size());
	return true;
}

JSValueRef MakeWordsBuffer(
	JSContextRef context, const std::vector<uint32_t>& words, JSValueRef* exception) {
	std::vector<uint8_t> bytes(words.size() * sizeof(uint32_t));
	if (!words.empty()) std::memcpy(bytes.data(), words.data(), bytes.size());
	return MakeArrayBufferOwned(context, std::move(bytes), exception);
}

bool ReadVertexCount(
	JSContextRef context, size_t position_floats, uint32_t position_stride, const char* what,
	size_t* vertex_count, JSValueRef* exception) {
	if (position_stride == 0) {
		ThrowError(
			context, exception,
			"the position stride must be a multiple of four bytes from 12 to 256");
		return false;
	}
	if (position_floats % position_stride != 0) {
		ThrowError(context, exception, std::string(what) + " does not match the position stride");
		return false;
	}
	*vertex_count = position_floats / position_stride;
	return true;
}

bool ReadLock(
	EventLoop& loop, JSValueRef value, size_t vertex_count, std::vector<uint8_t>* lock,
	bool* present, JSValueRef* exception) {
	*present = false;
	lock->clear();
	if (value == nullptr || JSValueIsUndefined(loop.context(), value) ||
		JSValueIsNull(loop.context(), value)) {
		return true;
	}
	if (!CopyInput(loop, value, "meshopt vertex lock", lock, exception)) return false;
	*present = true;
	if (vertex_count > 0 && lock->size() < vertex_count) {
		ThrowError(
			loop.context(), exception,
			"the vertex lock does not hold one byte for each vertex");
		return false;
	}
	return true;
}

bool ReadTrySize(size_t a, size_t b, size_t* out) {
	if (a != 0 && b > std::numeric_limits<size_t>::max() / a) return false;
	*out = a * b;
	return true;
}

JSValueRef HostMeshoptDecode(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint8_t> source;
	if (!CopyInput(*loop, Arg(context, argc, argv, 0), "meshopt source", &source, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t count = 0;
	uint32_t stride = 0;
	if (!ReadUint32(context, Arg(context, argc, argv, 1), "count", &count, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 2), "stride", &stride, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string mode_text;
	if (!ReadString(context, Arg(context, argc, argv, 3), &mode_text, exception)) {
		return JSValueMakeUndefined(context);
	}
	MeshoptMode mode{};
	if (!ParseMeshoptMode(mode_text, &mode)) {
		ThrowError(context, exception, "Unknown meshopt mode " + mode_text);
		return JSValueMakeUndefined(context);
	}
	MeshoptFilter filter = MeshoptFilter::None;
	JSValueRef filter_value = Arg(context, argc, argv, 4);
	if (!JSValueIsUndefined(context, filter_value) && !JSValueIsNull(context, filter_value)) {
		std::string filter_text;
		if (!ReadString(context, filter_value, &filter_text, exception)) {
			return JSValueMakeUndefined(context);
		}
		if (!filter_text.empty() && !ParseMeshoptFilter(filter_text, &filter)) {
			ThrowError(context, exception, "Unknown meshopt filter " + filter_text);
			return JSValueMakeUndefined(context);
		}
	}
	std::vector<uint8_t> output;
	std::string error;
	if (!DecodeMeshopt(
			source.empty() ? nullptr : source.data(), source.size(), count, stride, mode, filter,
			&output, &error)) {
		ThrowError(context, exception, error.empty() ? "meshopt decoding failed" : error);
		return JSValueMakeUndefined(context);
	}
	return MakeArrayBufferOwned(context, std::move(output), exception);
}

JSValueRef HostMeshoptSimplify(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint32_t> indices;
	std::vector<float> positions;
	std::vector<float> attributes;
	std::vector<float> weights;
	if (!ReadWords(*loop, Arg(context, argc, argv, 0), "meshopt indices", &indices, exception) ||
		!ReadFloats(*loop, Arg(context, argc, argv, 1), "meshopt positions", &positions, exception) ||
		!ReadFloats(*loop, Arg(context, argc, argv, 3), "meshopt attributes", &attributes, exception) ||
		!ReadFloats(*loop, Arg(context, argc, argv, 5), "meshopt weights", &weights, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t position_stride = 0;
	uint32_t attribute_stride = 0;
	if (!ReadUint32(
			context, Arg(context, argc, argv, 2), "positions stride", &position_stride, exception) ||
		!ReadUint32(
			context, Arg(context, argc, argv, 4), "attributes stride", &attribute_stride,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	size_t vertex_count = 0;
	if (!ReadVertexCount(
			context, positions.size(), position_stride, "the positions buffer", &vertex_count,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint8_t> lock;
	bool has_lock = false;
	if (!ReadLock(
			*loop, Arg(context, argc, argv, 6), vertex_count, &lock, &has_lock, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t target_index_count = 0;
	uint32_t options = 0;
	float target_error = 0;
	if (!ReadUint32(
			context, Arg(context, argc, argv, 7), "target index count", &target_index_count,
			exception) ||
		!ReadFloat(context, Arg(context, argc, argv, 8), "target error", &target_error, exception) ||
		!ReadUint32(context, Arg(context, argc, argv, 9), "options", &options, exception)) {
		return JSValueMakeUndefined(context);
	}
	size_t expected_attributes = 0;
	if (!ReadTrySize(vertex_count, attribute_stride, &expected_attributes)) {
		ThrowError(context, exception, "the attributes buffer size is too large");
		return JSValueMakeUndefined(context);
	}
	if (!attributes.empty() && attributes.size() < expected_attributes) {
		ThrowError(context, exception, "the attributes buffer does not hold the vertex stride");
		return JSValueMakeUndefined(context);
	}
	std::vector<uint32_t> output;
	float result_error = 0;
	std::string error;
	if (!SimplifyWithAttributes(
			indices.empty() ? nullptr : indices.data(), indices.size(),
			positions.empty() ? nullptr : positions.data(), vertex_count, position_stride,
			attributes.empty() ? nullptr : attributes.data(), attribute_stride,
			weights.empty() ? nullptr : weights.data(), weights.size(),
			has_lock && !lock.empty() ? lock.data() : nullptr, target_index_count, target_error,
			options, &output, &result_error, &error)) {
		ThrowError(context, exception, error.empty() ? "meshopt simplification failed" : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot make the simplification result object");
		return JSValueMakeUndefined(context);
	}
	JSValueRef indices_buffer = MakeWordsBuffer(context, output, exception);
	if (indices_buffer == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	if (!SetJsProperty(context, result, "indices", indices_buffer, exception) ||
		!SetJsProperty(
			context, result, "error", JSValueMakeNumber(context, result_error), exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

JSValueRef HostMeshoptCacheOrder(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint32_t> indices;
	if (!ReadWords(*loop, Arg(context, argc, argv, 0), "meshopt indices", &indices, exception)) {
		return JSValueMakeUndefined(context);
	}
	size_t vertex_count = 0;
	for (uint32_t index : indices) {
		if (static_cast<size_t>(index) + 1 > vertex_count) vertex_count = index + 1u;
	}
	std::vector<uint32_t> output;
	std::string error;
	if (!OptimizeVertexCache(
			indices.empty() ? nullptr : indices.data(), indices.size(), vertex_count, &output,
			&error)) {
		ThrowError(context, exception, error.empty() ? "meshopt cache ordering failed" : error);
		return JSValueMakeUndefined(context);
	}
	return MakeWordsBuffer(context, output, exception);
}

JSValueRef HostMeshoptBuildMeshlets(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint32_t> indices;
	std::vector<float> positions;
	if (!ReadWords(*loop, Arg(context, argc, argv, 0), "meshopt indices", &indices, exception) ||
		!ReadFloats(*loop, Arg(context, argc, argv, 1), "meshopt positions", &positions, exception)) {
		return JSValueMakeUndefined(context);
	}
	uint32_t position_stride = 0;
	uint32_t max_vertices = 0;
	uint32_t min_triangles = 0;
	uint32_t max_triangles = 0;
	float cone_weight = 0;
	float split_factor = 0;
	if (!ReadUint32(
			context, Arg(context, argc, argv, 2), "positions stride", &position_stride, exception) ||
		!ReadUint32(
			context, Arg(context, argc, argv, 3), "maximum meshlet vertices", &max_vertices,
			exception) ||
		!ReadUint32(
			context, Arg(context, argc, argv, 4), "minimum meshlet triangles", &min_triangles,
			exception) ||
		!ReadUint32(
			context, Arg(context, argc, argv, 5), "maximum meshlet triangles", &max_triangles,
			exception) ||
		!ReadFloat(context, Arg(context, argc, argv, 6), "cone weight", &cone_weight, exception) ||
		!ReadFloat(context, Arg(context, argc, argv, 7), "split factor", &split_factor, exception)) {
		return JSValueMakeUndefined(context);
	}
	size_t vertex_count = 0;
	if (!ReadVertexCount(
			context, positions.size(), position_stride, "the positions buffer", &vertex_count,
			exception)) {
		return JSValueMakeUndefined(context);
	}
	std::vector<uint32_t> meshlets;
	std::vector<uint32_t> vertices;
	std::vector<uint8_t> triangles;
	std::string error;
	if (!BuildMeshletsFlex(
			indices.empty() ? nullptr : indices.data(), indices.size(),
			positions.empty() ? nullptr : positions.data(), vertex_count, position_stride,
			max_vertices, min_triangles, max_triangles, cone_weight, split_factor, &meshlets,
			&vertices, &triangles, &error)) {
		ThrowError(context, exception, error.empty() ? "meshlet building failed" : error);
		return JSValueMakeUndefined(context);
	}
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr) {
		ThrowError(context, exception, "cannot make the meshlet result object");
		return JSValueMakeUndefined(context);
	}
	JSValueRef meshlets_buffer = MakeWordsBuffer(context, meshlets, exception);
	if (meshlets_buffer == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef vertices_buffer = MakeWordsBuffer(context, vertices, exception);
	if (vertices_buffer == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef triangles_buffer = MakeArrayBufferOwned(context, std::move(triangles), exception);
	if (triangles_buffer == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	if (!SetJsProperty(context, result, "meshlets", meshlets_buffer, exception) ||
		!SetJsProperty(context, result, "vertices", vertices_buffer, exception) ||
		!SetJsProperty(context, result, "triangles", triangles_buffer, exception)) {
		return JSValueMakeUndefined(context);
	}
	return result;
}

JSValueRef HostKtx2Transcode(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = CurrentLoop(context, exception);
	if (loop == nullptr) return JSValueMakeUndefined(context);
	std::vector<uint8_t> file;
	if (!CopyInput(*loop, Arg(context, argc, argv, 0), "the KTX2 file", &file, exception)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef options_value = Arg(context, argc, argv, 1);
	if (!JSValueIsObject(context, options_value) || JSValueIsNull(context, options_value)) {
		ThrowTypeError(context, exception, "ktx2Transcode options must be an object");
		return JSValueMakeUndefined(context);
	}
	JSObjectRef options = JSValueToObject(context, options_value, exception);
	if (options == nullptr || (exception != nullptr && *exception != nullptr)) {
		return JSValueMakeUndefined(context);
	}
	JSValueRef format_value = nullptr;
	if (!ReadProperty(context, options, "format", &format_value, exception)) {
		return JSValueMakeUndefined(context);
	}
	std::string format_text;
	if (!ReadString(context, format_value, &format_text, exception)) {
		return JSValueMakeUndefined(context);
	}
	Ktx2Format format{};
	if (!ParseKtx2Format(format_text, &format)) {
		ThrowError(context, exception, "the engine has no KTX2 format " + format_text);
		return JSValueMakeUndefined(context);
	}
	uint32_t levels = 0;
	uint32_t layers = 0;
	uint32_t max_size = 4096;
	const auto read_optional = [&](const char* name, uint32_t* out) -> bool {
		JSValueRef value = nullptr;
		if (!ReadProperty(context, options, name, &value, exception)) return false;
		if (JSValueIsUndefined(context, value)) return true;
		return ReadUint32(context, value, name, out, exception);
	};
	if (!read_optional("levels", &levels) || !read_optional("layers", &layers) ||
		!read_optional("maxSize", &max_size)) {
		return JSValueMakeUndefined(context);
	}
	if (max_size == 0) {
		ThrowTypeError(context, exception, "maxSize must be a positive integer");
		return JSValueMakeUndefined(context);
	}
	Ktx2Limits limits;
	limits.maxSize = max_size;
	std::vector<uint8_t> output;
	std::string error;
	if (!TranscodeKtx2(
			file.empty() ? nullptr : file.data(), file.size(), format, levels, layers, &output,
			&error, &limits)) {
		ThrowError(context, exception, error.empty() ? "KTX2 transcoding failed" : error);
		return JSValueMakeUndefined(context);
	}
	return MakeArrayBufferOwned(context, std::move(output), exception);
}

JSValueRef HostDecoderHeapBytes(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	(void)argc;
	(void)argv;
	if (CurrentLoop(context, exception) == nullptr) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, 0);
}

template <JSObjectCallAsFunctionCallback Callback>
JSValueRef SafeCall(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	try {
		return Callback(context, function, this_object, argc, argv, exception);
	} catch (const std::bad_alloc&) {
		ThrowError(context, exception, "the decoder ran out of memory");
		return JSValueMakeUndefined(context);
	} catch (const std::exception& failure) {
		ThrowError(context, exception, failure.what());
		return JSValueMakeUndefined(context);
	} catch (...) {
		ThrowError(context, exception, "the decoder failed");
		return JSValueMakeUndefined(context);
	}
}

} // namespace

bool InstallDecoderHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	const struct {
		const char* name;
		JSObjectCallAsFunctionCallback callback;
	} entries[] = {
		{"meshoptDecode", &SafeCall<HostMeshoptDecode>},
		{"meshoptSimplify", &SafeCall<HostMeshoptSimplify>},
		{"meshoptCacheOrder", &SafeCall<HostMeshoptCacheOrder>},
		{"meshoptBuildMeshlets", &SafeCall<HostMeshoptBuildMeshlets>},
		{"ktx2Transcode", &SafeCall<HostKtx2Transcode>},
		{"heapBytes", &SafeCall<HostDecoderHeapBytes>},
	};
	for (const auto& entry : entries) {
		if (!InstallJsFunction(context, controls, entry.name, entry.callback, exception)) {
			return false;
		}
	}
	return true;
}

} // namespace null3d::host
