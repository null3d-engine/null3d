#include <jni.h>
#include <android/log.h>

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

constexpr const char* kTag = "H2JSC";

std::atomic<uint64_t> gNativeCalls{0};
std::atomic<uint64_t> gPackedMismatches{0};
std::atomic<uint64_t> gPackedHeaderMismatches{0};

// Property names are interned once and shared by every call, so the object reader does not make
// a fresh string for each field it looks up.
JSStringRef interned(const char* name) {
    static std::unordered_map<std::string, JSStringRef> cache;
    const auto found = cache.find(name);
    if (found != cache.end()) {
        return found->second;
    }
    JSStringRef string = JSStringCreateWithUTF8CString(name);
    cache.emplace(name, string);
    return string;
}

std::string jsToUtf8(JSContextRef context, JSValueRef value) {
    if (value == nullptr) {
        return {};
    }

    JSValueRef exception = nullptr;
    JSStringRef string = JSValueToStringCopy(context, value, &exception);
    if (string == nullptr) {
        return {};
    }

    const size_t maxSize = JSStringGetMaximumUTF8CStringSize(string);
    std::string result(maxSize, '\0');
    const size_t written = JSStringGetUTF8CString(string, result.data(), maxSize);
    JSStringRelease(string);

    if (written > 0) {
        result.resize(written - 1);
    } else {
        result.clear();
    }
    return result;
}

JSValueRef hostLog(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                   const JSValueRef arguments[], JSValueRef*) {
    std::string line;
    for (size_t index = 0; index < count; ++index) {
        if (index > 0) {
            line += ' ';
        }
        line += jsToUtf8(context, arguments[index]);
    }
    __android_log_print(ANDROID_LOG_INFO, "H2JS", "%s", line.c_str());
    return JSValueMakeUndefined(context);
}

JSValueRef hostNow(JSContextRef context, JSObjectRef, JSObjectRef, size_t,
                   const JSValueRef[], JSValueRef*) {
    timespec time{};
    clock_gettime(CLOCK_MONOTONIC, &time);
    const double milliseconds =
        static_cast<double>(time.tv_sec) * 1000.0 + static_cast<double>(time.tv_nsec) / 1.0e6;
    return JSValueMakeNumber(context, milliseconds);
}

// A stand-in for one native GPU method: it converts up to four numeric arguments, counts the
// call and returns a number. It does no work that a real device would do.
JSValueRef hostNativeCall(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                          const JSValueRef arguments[], JSValueRef*) {
    double total = 0.0;
    for (size_t index = 0; index < count && index < 4; ++index) {
        JSValueRef exception = nullptr;
        total += JSValueToNumber(context, arguments[index], &exception);
    }
    gNativeCalls.fetch_add(1, std::memory_order_relaxed);
    return JSValueMakeNumber(context, total);
}

// ---------------------------------------------------------------- object-mode reader

constexpr size_t kMaxMethodArgs = 8;

struct TypedView {
    const uint8_t* bytes = nullptr;
    size_t byteLength = 0;
};

TypedView typedViewOf(JSContextRef context, JSValueRef value) {
    TypedView view;
    if (value == nullptr || !JSValueIsObject(context, value)) {
        return view;
    }
    const JSTypedArrayType type = JSValueGetTypedArrayType(context, value, nullptr);
    JSObjectRef object = JSValueToObject(context, value, nullptr);
    if (object == nullptr) {
        return view;
    }
    if (type == kJSTypedArrayTypeArrayBuffer) {
        view.bytes = static_cast<const uint8_t*>(
            JSObjectGetArrayBufferBytesPtr(context, object, nullptr));
        view.byteLength = JSObjectGetArrayBufferByteLength(context, object, nullptr);
        return view;
    }
    if (type != kJSTypedArrayTypeNone) {
        view.bytes = static_cast<const uint8_t*>(
            JSObjectGetTypedArrayBytesPtr(context, object, nullptr));
        view.byteLength = JSObjectGetTypedArrayByteLength(context, object, nullptr);
        return view;
    }
    // A DataView and a view over a buffer both carry their buffer and offset as ordinary fields.
    JSValueRef buffer = JSObjectGetProperty(context, object, interned("buffer"), nullptr);
    if (buffer == nullptr || JSValueGetTypedArrayType(context, buffer, nullptr) !=
                                  kJSTypedArrayTypeArrayBuffer) {
        return view;
    }
    JSObjectRef arrayBuffer = JSValueToObject(context, buffer, nullptr);
    JSValueRef lengthValue =
        JSObjectGetProperty(context, object, interned("byteLength"), nullptr);
    JSValueRef offsetValue =
        JSObjectGetProperty(context, object, interned("byteOffset"), nullptr);
    const size_t length =
        lengthValue == nullptr ? 0 : static_cast<size_t>(JSValueToNumber(context, lengthValue,
                                                                        nullptr));
    const size_t offset =
        offsetValue == nullptr ? 0 : static_cast<size_t>(JSValueToNumber(context, offsetValue,
                                                                        nullptr));
    const uint8_t* base = static_cast<const uint8_t*>(
        JSObjectGetArrayBufferBytesPtr(context, arrayBuffer, nullptr));
    if (base != nullptr) {
        view.bytes = base + offset;
        view.byteLength = length;
    }
    return view;
}

std::string utf16ToUtf8(const uint16_t* units, size_t length) {
    std::string out;
    out.reserve(length);
    for (size_t index = 0; index < length; ++index) {
        uint32_t point = units[index];
        if (point >= 0xd800 && point <= 0xdbff && index + 1 < length) {
            const uint32_t low = units[index + 1];
            if (low >= 0xdc00 && low <= 0xdfff) {
                point = 0x10000 + ((point - 0xd800) << 10) + (low - 0xdc00);
                ++index;
            }
        }
        if (point < 0x80) {
            out.push_back(static_cast<char>(point));
        } else if (point < 0x800) {
            out.push_back(static_cast<char>(0xc0 | (point >> 6)));
            out.push_back(static_cast<char>(0x80 | (point & 0x3f)));
        } else if (point < 0x10000) {
            out.push_back(static_cast<char>(0xe0 | (point >> 12)));
            out.push_back(static_cast<char>(0x80 | ((point >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (point & 0x3f)));
        } else {
            out.push_back(static_cast<char>(0xf0 | (point >> 18)));
            out.push_back(static_cast<char>(0x80 | ((point >> 12) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | ((point >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (point & 0x3f)));
        }
    }
    return out;
}

volatile uint32_t gSampleSink = 0;

// Reads one object-mode call and records the fields and bytes it consumed. The ledger follows the
// benchmark's own codec: a scalar costs one field and four bytes, a double costs eight, a required
// string costs two fields and its length word plus two bytes per UTF-16 unit, an optional string
// adds a presence field, and a sample costs its length word plus one word per four sampled bytes.
struct Reader {
    JSContextRef context;
    uint64_t fields = 0;
    uint64_t bytes = 0;

    static bool absent(JSContextRef context, JSValueRef value) {
        return value == nullptr || JSValueIsUndefined(context, value) ||
               JSValueIsNull(context, value);
    }

    JSValueRef raw(JSObjectRef object, const char* name) const {
        if (object == nullptr) {
            return JSValueMakeUndefined(context);
        }
        JSValueRef value = JSObjectGetProperty(context, object, interned(name), nullptr);
        return value == nullptr ? JSValueMakeUndefined(context) : value;
    }

    JSObjectRef asObject(JSValueRef value) const {
        if (absent(context, value) || !JSValueIsObject(context, value)) {
            return nullptr;
        }
        return JSValueToObject(context, value, nullptr);
    }

    JSObjectRef subObject(JSObjectRef object, const char* name) const {
        return asObject(raw(object, name));
    }

    double rawNumber(JSObjectRef object, const char* name) const {
        JSValueRef value = raw(object, name);
        return absent(context, value) ? 0.0 : JSValueToNumber(context, value, nullptr);
    }

    uint32_t u32(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 4;
        return static_cast<uint32_t>(rawNumber(object, name));
    }

    int32_t i32(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 4;
        return static_cast<int32_t>(rawNumber(object, name));
    }

    double f32(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 4;
        return rawNumber(object, name);
    }

    double f64(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 8;
        return rawNumber(object, name);
    }

    bool boolean(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 4;
        JSValueRef value = raw(object, name);
        if (absent(context, value)) {
            return false;
        }
        return JSValueToBoolean(context, value);
    }

    bool presence(JSObjectRef object, const char* name) {
        fields += 1;
        bytes += 4;
        JSValueRef value = raw(object, name);
        return !absent(context, value);
    }

    uint32_t stringValue(JSValueRef value) {
        fields += 2;
        bytes += 4;
        return convertAndCount(value);
    }

    uint32_t requiredString(JSObjectRef object, const char* name) {
        return stringValue(raw(object, name));
    }

    uint32_t stringFromJSString(JSStringRef string) {
        fields += 2;
        const size_t units = string == nullptr ? 0 : JSStringGetLength(string);
        bytes += 4 + static_cast<uint64_t>(units) * 2;
        return static_cast<uint32_t>(units);
    }

    void optionalStringValue(JSValueRef value) {
        fields += 1;
        bytes += 4;
        if (absent(context, value)) {
            return;
        }
        stringValue(value);
    }

    void optionalString(JSObjectRef object, const char* name) {
        optionalStringValue(raw(object, name));
    }

    uint32_t convertAndCount(JSValueRef value) {
        if (absent(context, value)) {
            return 0;
        }
        JSStringRef string = JSValueToStringCopy(context, value, nullptr);
        if (string == nullptr) {
            return 0;
        }
        const size_t units = JSStringGetLength(string);
        bytes += static_cast<uint64_t>(units) * 2;
        JSStringRelease(string);
        return static_cast<uint32_t>(units);
    }

    size_t count(JSObjectRef array) {
        fields += 1;
        bytes += 4;
        if (array == nullptr) {
            return 0;
        }
        JSValueRef value = raw(array, "length");
        if (absent(context, value)) {
            return 0;
        }
        return static_cast<size_t>(JSValueToNumber(context, value, nullptr));
    }

    size_t recordCount(JSObjectRef record) const {
        if (record == nullptr) {
            return 0;
        }
        JSPropertyNameArrayRef names = JSObjectCopyPropertyNames(context, record);
        const size_t length = JSPropertyNameArrayGetCount(names);
        JSPropertyNameArrayRelease(names);
        return length;
    }

    JSObjectRef element(JSObjectRef array, size_t index) const {
        if (array == nullptr) {
            return nullptr;
        }
        return asObject(JSObjectGetPropertyAtIndex(context, array, static_cast<unsigned>(index),
                                                   nullptr));
    }

    uint32_t elementU32(JSObjectRef array, size_t index) {
        fields += 1;
        bytes += 4;
        if (array == nullptr) {
            return 0;
        }
        JSValueRef value =
            JSObjectGetPropertyAtIndex(context, array, static_cast<unsigned>(index), nullptr);
        return absent(context, value) ? 0
                                      : static_cast<uint32_t>(JSValueToNumber(context, value,
                                                                              nullptr));
    }

    JSValueRef argument(const JSValueRef* arguments, size_t count, size_t index) const {
        return index < count ? arguments[index] : nullptr;
    }

    JSObjectRef argumentObject(const JSValueRef* arguments, size_t count, size_t index) const {
        return asObject(argument(arguments, count, index));
    }

    uint32_t argU32(const JSValueRef* arguments, size_t count, size_t index) {
        fields += 1;
        bytes += 4;
        JSValueRef value = argument(arguments, count, index);
        return absent(context, value) ? 0
                                      : static_cast<uint32_t>(JSValueToNumber(context, value,
                                                                              nullptr));
    }

    int32_t argI32(const JSValueRef* arguments, size_t count, size_t index) {
        fields += 1;
        bytes += 4;
        JSValueRef value = argument(arguments, count, index);
        return absent(context, value) ? 0
                                      : static_cast<int32_t>(JSValueToNumber(context, value,
                                                                             nullptr));
    }

    double argF64(const JSValueRef* arguments, size_t count, size_t index) {
        fields += 1;
        bytes += 8;
        JSValueRef value = argument(arguments, count, index);
        return absent(context, value) ? 0.0 : JSValueToNumber(context, value, nullptr);
    }

    uint32_t argString(const JSValueRef* arguments, size_t count, size_t index) {
        fields += 2;
        bytes += 4;
        return convertAndCount(argument(arguments, count, index));
    }

    void byteLengthField(JSValueRef data) {
        fields += 1;
        bytes += 4;
        JSObjectRef object = asObject(data);
        if (object != nullptr) {
            raw(object, "byteLength");
        }
    }

    void sample(JSValueRef data, double offset) {
        fields += 1;
        bytes += 4;
        TypedView view = typedViewOf(context, data);
        if (!view.bytes || view.byteLength == 0) {
            return;
        }
        double start = offset;
        if (start < 0.0) {
            start = 0.0;
        }
        if (start > static_cast<double>(view.byteLength)) {
            start = static_cast<double>(view.byteLength);
        }
        const size_t begin = static_cast<size_t>(start);
        size_t take = view.byteLength - begin;
        if (take > 64) {
            take = 64;
        }
        const size_t words = (take + 3) / 4;
        bytes += static_cast<uint64_t>(words) * 4;
        uint32_t sum = 0;
        for (size_t index = 0; index < take; ++index) {
            sum += view.bytes[begin + index];
        }
        gSampleSink = gSampleSink + sum;
    }

    // Charges one derived scalar that the benchmark's codec writes without reading a descriptor
    // field, and keeps the value live so the read cannot be removed.
    uint32_t derivedU32(double value) {
        fields += 1;
        bytes += 4;
        const uint32_t word = static_cast<uint32_t>(value);
        gSampleSink = gSampleSink + word;
        return word;
    }
};

void readBufferFields(Reader& reader, JSObjectRef buffer) {
    reader.u32(buffer, "size");
    reader.u32(buffer, "usage");
    reader.optionalString(buffer, "label");
}

void readTextureLocation(Reader& reader, JSObjectRef location) {
    JSObjectRef texture = reader.subObject(location, "texture");
    reader.u32(texture, "width");
    reader.u32(texture, "height");
    reader.u32(location, "mipLevel");
    JSObjectRef origin = reader.subObject(location, "origin");
    reader.u32(origin, "x");
    reader.u32(origin, "y");
    reader.u32(origin, "z");
    reader.requiredString(texture, "format");
    reader.optionalString(texture, "label");
}

void readBufferLocation(Reader& reader, JSObjectRef location) {
    readBufferFields(reader, reader.subObject(location, "buffer"));
    reader.u32(location, "offset");
    reader.u32(location, "bytesPerRow");
    reader.u32(location, "rowsPerImage");
}

void readSize(Reader& reader, JSObjectRef size) {
    reader.u32(size, "width");
    reader.u32(size, "height");
    reader.u32(size, "depthOrArrayLayers");
}

void readPipelineDescriptor(Reader& reader, JSObjectRef descriptor) {
    reader.optionalString(descriptor, "label");
    JSObjectRef vertex = reader.subObject(descriptor, "vertex");
    reader.optionalString(vertex, "entryPoint");
    JSObjectRef buffers = reader.subObject(vertex, "buffers");
    const size_t bufferCount = reader.count(buffers);
    for (size_t bufferIndex = 0; bufferIndex < bufferCount; ++bufferIndex) {
        JSObjectRef buffer = reader.element(buffers, bufferIndex);
        reader.u32(buffer, "arrayStride");
        reader.requiredString(buffer, "stepMode");
        JSObjectRef attributes = reader.subObject(buffer, "attributes");
        const size_t attributeCount = reader.count(attributes);
        for (size_t attributeIndex = 0; attributeIndex < attributeCount; ++attributeIndex) {
            JSObjectRef attribute = reader.element(attributes, attributeIndex);
            reader.requiredString(attribute, "format");
            reader.u32(attribute, "offset");
            reader.u32(attribute, "shaderLocation");
        }
    }
    if (reader.presence(descriptor, "fragment")) {
        JSObjectRef fragment = reader.subObject(descriptor, "fragment");
        reader.optionalString(fragment, "entryPoint");
        JSObjectRef targets = reader.subObject(fragment, "targets");
        const size_t targetCount = reader.count(targets);
        for (size_t targetIndex = 0; targetIndex < targetCount; ++targetIndex) {
            JSObjectRef target = reader.element(targets, targetIndex);
            reader.requiredString(target, "format");
            reader.u32(target, "writeMask");
            if (reader.presence(target, "blend")) {
                JSObjectRef blend = reader.subObject(target, "blend");
                JSObjectRef color = reader.subObject(blend, "color");
                reader.optionalString(color, "operation");
                reader.requiredString(color, "srcFactor");
                reader.requiredString(color, "dstFactor");
                JSObjectRef alpha = reader.subObject(blend, "alpha");
                reader.optionalString(alpha, "operation");
                reader.requiredString(alpha, "srcFactor");
                reader.requiredString(alpha, "dstFactor");
            }
        }
    }
    if (reader.presence(descriptor, "primitive")) {
        JSObjectRef primitive = reader.subObject(descriptor, "primitive");
        reader.requiredString(primitive, "topology");
        reader.optionalString(primitive, "cullMode");
        reader.requiredString(primitive, "frontFace");
        reader.optionalString(primitive, "stripIndexFormat");
    }
    if (reader.presence(descriptor, "depthStencil")) {
        JSObjectRef depth = reader.subObject(descriptor, "depthStencil");
        reader.requiredString(depth, "format");
        reader.boolean(depth, "depthWriteEnabled");
        reader.optionalString(depth, "depthCompare");
        reader.i32(depth, "depthBias");
        reader.f32(depth, "depthBiasSlopeScale");
        reader.f32(depth, "depthBiasClamp");
    }
    if (reader.presence(descriptor, "multisample")) {
        JSObjectRef multisample = reader.subObject(descriptor, "multisample");
        reader.u32(multisample, "count");
        reader.boolean(multisample, "alphaToCoverageEnabled");
    }
}

void readComputePipelineDescriptor(Reader& reader, JSObjectRef descriptor) {
    reader.optionalString(descriptor, "label");
    JSObjectRef compute = reader.subObject(descriptor, "compute");
    reader.optionalString(compute, "entryPoint");
    JSObjectRef constants = reader.subObject(compute, "constants");
    const size_t constantCount = reader.recordCount(constants);
    reader.fields += 1;
    reader.bytes += 4;
    if (constants == nullptr) {
        return;
    }
    JSPropertyNameArrayRef names = JSObjectCopyPropertyNames(reader.context, constants);
    const size_t available = JSPropertyNameArrayGetCount(names);
    const size_t read = constantCount < available ? constantCount : available;
    for (size_t index = 0; index < read; ++index) {
        JSStringRef key = JSPropertyNameArrayGetNameAtIndex(names, index);
        reader.stringFromJSString(key);
        JSValueRef value = JSObjectGetProperty(reader.context, constants, key, nullptr);
        reader.fields += 1;
        reader.bytes += 8;
        if (!Reader::absent(reader.context, value)) {
            JSValueToNumber(reader.context, value, nullptr);
        }
    }
    JSPropertyNameArrayRelease(names);
}

int resourceKind(Reader& reader, JSObjectRef resource) {
    if (resource == nullptr) {
        return 2;
    }
    if (!Reader::absent(reader.context, reader.raw(resource, "buffer"))) {
        return 0;
    }
    if (!Reader::absent(reader.context, reader.raw(resource, "width"))) {
        return 1;
    }
    JSValueRef viewMarker = reader.raw(resource, "__view");
    if (JSValueIsBoolean(reader.context, viewMarker) &&
        JSValueToBoolean(reader.context, viewMarker)) {
        return 1;
    }
    return 2;
}

void readBindGroupDescriptor(Reader& reader, JSObjectRef descriptor) {
    JSObjectRef entries = reader.subObject(descriptor, "entries");
    const size_t entryCount = reader.count(entries);
    for (size_t index = 0; index < entryCount; ++index) {
        JSObjectRef entry = reader.element(entries, index);
        reader.u32(entry, "binding");
        JSObjectRef resource = reader.subObject(entry, "resource");
        const int kind = resourceKind(reader, resource);
        JSObjectRef buffer = reader.subObject(resource, "buffer");
        reader.derivedU32(static_cast<double>(kind));
        reader.derivedU32(kind == 0 ? reader.rawNumber(resource, "offset") : 0.0);
        reader.derivedU32(kind == 0 ? reader.rawNumber(resource, "size") : 0.0);
        reader.derivedU32(kind == 0 ? reader.rawNumber(buffer, "size") : 0.0);
        reader.derivedU32(kind == 0 ? reader.rawNumber(buffer, "usage") : 0.0);
        reader.optionalStringValue(kind == 0 ? reader.raw(buffer, "label")
                                             : reader.raw(resource, "label"));
        reader.derivedU32(kind == 1 ? reader.rawNumber(resource, "width") : 0.0);
        reader.derivedU32(kind == 1 ? reader.rawNumber(resource, "height") : 0.0);
        reader.stringValue(kind == 1 ? reader.raw(resource, "format") : nullptr);
        reader.derivedU32(kind == 1 ? reader.rawNumber(resource, "sampleCount") : 0.0);
        reader.stringValue(kind == 1 ? reader.raw(resource, "dimension") : nullptr);
        reader.optionalStringValue(kind == 1 ? reader.raw(resource, "label") : nullptr);
        reader.optionalStringValue(kind == 2 ? reader.raw(resource, "label") : nullptr);
    }
}

void readBindGroupLayoutDescriptor(Reader& reader, JSObjectRef descriptor) {
    JSObjectRef entries = reader.subObject(descriptor, "entries");
    const size_t entryCount = reader.count(entries);
    for (size_t index = 0; index < entryCount; ++index) {
        JSObjectRef entry = reader.element(entries, index);
        reader.u32(entry, "binding");
        reader.u32(entry, "visibility");
        reader.stringValue(reader.raw(reader.subObject(entry, "buffer"), "type"));
        JSObjectRef texture = reader.subObject(entry, "texture");
        reader.stringValue(reader.raw(texture, "sampleType"));
        reader.stringValue(reader.raw(texture, "viewDimension"));
        reader.boolean(texture, "multisampled");
        reader.stringValue(reader.raw(reader.subObject(entry, "sampler"), "type"));
        JSObjectRef storage = reader.subObject(entry, "storageTexture");
        reader.stringValue(reader.raw(storage, "format"));
        reader.stringValue(reader.raw(storage, "access"));
        reader.optionalString(entry, "label");
    }
}

void readRenderPassDescriptor(Reader& reader, JSObjectRef descriptor) {
    JSObjectRef colors = reader.subObject(descriptor, "colorAttachments");
    const size_t colorCount = reader.count(colors);
    for (size_t index = 0; index < colorCount; ++index) {
        JSObjectRef attachment = reader.element(colors, index);
        JSObjectRef view = reader.subObject(attachment, "view");
        reader.u32(view, "width");
        reader.u32(view, "height");
        reader.requiredString(view, "format");
        reader.u32(view, "sampleCount");
        reader.presence(attachment, "resolveTarget");
        reader.requiredString(attachment, "loadOp");
        reader.requiredString(attachment, "storeOp");
        JSObjectRef clear = reader.subObject(attachment, "clearValue");
        reader.f64(clear, "r");
        reader.f64(clear, "g");
        reader.f64(clear, "b");
        reader.f64(clear, "a");
    }
    if (reader.presence(descriptor, "depthStencilAttachment")) {
        JSObjectRef depth = reader.subObject(descriptor, "depthStencilAttachment");
        JSObjectRef view = reader.subObject(depth, "view");
        reader.u32(view, "width");
        reader.u32(view, "height");
        reader.requiredString(view, "format");
        reader.u32(view, "sampleCount");
        reader.requiredString(depth, "depthLoadOp");
        reader.requiredString(depth, "depthStoreOp");
        reader.f64(depth, "depthClearValue");
        reader.optionalString(depth, "stencilLoadOp");
        reader.optionalString(depth, "stencilStoreOp");
        reader.u32(depth, "stencilClearValue");
    }
    if (reader.presence(descriptor, "timestampWrites")) {
        JSObjectRef writes = reader.subObject(descriptor, "timestampWrites");
        reader.presence(writes, "querySet");
        reader.u32(writes, "beginningOfPassWriteIndex");
        reader.u32(writes, "endOfPassWriteIndex");
    }
    reader.optionalString(descriptor, "label");
    reader.presence(descriptor, "occlusionQuerySet");
}

void readComputePassDescriptor(Reader& reader, JSObjectRef descriptor) {
    if (reader.presence(descriptor, "timestampWrites")) {
        JSObjectRef writes = reader.subObject(descriptor, "timestampWrites");
        reader.presence(writes, "querySet");
        reader.u32(writes, "beginningOfPassWriteIndex");
        reader.u32(writes, "endOfPassWriteIndex");
    }
    reader.optionalString(descriptor, "label");
}

void readSetBindGroup(Reader& reader, const JSValueRef* arguments, size_t count) {
    reader.argU32(arguments, count, 1);
    JSObjectRef group = reader.argumentObject(arguments, count, 2);
    reader.optionalString(group, "label");
    JSObjectRef offsets = reader.argumentObject(arguments, count, 3);
    const uint32_t offsetCount = reader.argU32(arguments, count, 5);
    const uint32_t start = reader.argU32(arguments, count, 4);
    for (uint32_t index = 0; index < offsetCount; ++index) {
        reader.elementU32(offsets, static_cast<size_t>(start) + index);
    }
}

void readObjectCall(Reader& reader, int op, const JSValueRef* arguments, size_t count) {
    switch (op) {
        case 1: {
            JSObjectRef descriptor = reader.argumentObject(arguments, count, 1);
            reader.u32(descriptor, "size");
            reader.u32(descriptor, "usage");
            reader.boolean(descriptor, "mappedAtCreation");
            reader.optionalString(descriptor, "label");
            break;
        }
        case 2: {
            JSObjectRef descriptor = reader.argumentObject(arguments, count, 1);
            JSObjectRef size = reader.subObject(descriptor, "size");
            reader.elementU32(size, 0);
            reader.elementU32(size, 1);
            reader.elementU32(size, 2);
            reader.requiredString(descriptor, "format");
            reader.u32(descriptor, "usage");
            reader.u32(descriptor, "sampleCount");
            reader.u32(descriptor, "mipLevelCount");
            reader.requiredString(descriptor, "dimension");
            reader.optionalString(descriptor, "textureBindingViewDimension");
            reader.optionalString(descriptor, "label");
            break;
        }
        case 3: {
            JSObjectRef descriptor = reader.argumentObject(arguments, count, 1);
            reader.requiredString(descriptor, "addressModeU");
            reader.requiredString(descriptor, "addressModeV");
            reader.requiredString(descriptor, "addressModeW");
            reader.requiredString(descriptor, "magFilter");
            reader.requiredString(descriptor, "minFilter");
            reader.requiredString(descriptor, "mipmapFilter");
            reader.f64(descriptor, "lodMinClamp");
            reader.f64(descriptor, "lodMaxClamp");
            reader.optionalString(descriptor, "compare");
            reader.u32(descriptor, "maxAnisotropy");
            reader.optionalString(descriptor, "label");
            break;
        }
        case 4:
            readBindGroupDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 5:
            readBindGroupLayoutDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 6: {
            JSObjectRef descriptor = reader.argumentObject(arguments, count, 1);
            reader.count(reader.subObject(descriptor, "bindGroupLayouts"));
            reader.count(reader.subObject(descriptor, "pushConstantRanges"));
            reader.optionalString(descriptor, "label");
            break;
        }
        case 7: {
            JSObjectRef descriptor = reader.argumentObject(arguments, count, 1);
            reader.requiredString(descriptor, "code");
            reader.optionalString(descriptor, "label");
            break;
        }
        case 8:
        case 9:
            readPipelineDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 10:
        case 11:
            readComputePipelineDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 12:
        case 13:
        case 24:
        case 37:
        case 50:
        case 63:
            break;
        case 20: {
            reader.count(reader.argumentObject(arguments, count, 1));
            break;
        }
        case 21: {
            JSObjectRef buffer = reader.argumentObject(arguments, count, 1);
            reader.u32(buffer, "size");
            reader.u32(buffer, "usage");
            reader.optionalString(buffer, "label");
            reader.argU32(arguments, count, 2);
            JSValueRef data = reader.argument(arguments, count, 3);
            reader.byteLengthField(data);
            const uint32_t dataOffset = reader.argU32(arguments, count, 4);
            reader.argU32(arguments, count, 5);
            reader.sample(data, dataOffset);
            break;
        }
        case 22: {
            JSObjectRef destination = reader.argumentObject(arguments, count, 1);
            JSValueRef data = reader.argument(arguments, count, 2);
            JSObjectRef layout = reader.argumentObject(arguments, count, 3);
            JSObjectRef size = reader.argumentObject(arguments, count, 4);
            JSObjectRef texture = reader.subObject(destination, "texture");
            reader.u32(texture, "width");
            reader.u32(texture, "height");
            JSObjectRef origin = reader.subObject(destination, "origin");
            reader.u32(origin, "x");
            reader.u32(origin, "y");
            reader.u32(origin, "z");
            reader.u32(destination, "mipLevel");
            reader.requiredString(texture, "format");
            reader.optionalString(texture, "label");
            reader.byteLengthField(data);
            const uint32_t layoutOffset = reader.u32(layout, "offset");
            reader.u32(layout, "bytesPerRow");
            reader.u32(layout, "rowsPerImage");
            readSize(reader, size);
            reader.sample(data, layoutOffset);
            break;
        }
        case 23: {
            JSValueRef source = reader.argument(arguments, count, 1);
            JSObjectRef destination = reader.argumentObject(arguments, count, 2);
            JSObjectRef size = reader.argumentObject(arguments, count, 3);
            JSObjectRef texture = reader.subObject(destination, "texture");
            reader.u32(texture, "width");
            reader.u32(texture, "height");
            reader.requiredString(texture, "format");
            reader.u32(texture, "sampleCount");
            reader.optionalString(texture, "label");
            readSize(reader, size);
            reader.fields += 1;
            reader.bytes += 4;
            if (source != nullptr && !JSValueIsUndefined(reader.context, source)) {
                JSValueToBoolean(reader.context, source);
            }
            break;
        }
        case 30:
            readRenderPassDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 31:
            readComputePassDescriptor(reader, reader.argumentObject(arguments, count, 1));
            break;
        case 32: {
            JSObjectRef source = reader.argumentObject(arguments, count, 1);
            reader.u32(source, "size");
            reader.u32(source, "usage");
            reader.optionalString(source, "label");
            reader.argU32(arguments, count, 2);
            JSObjectRef destination = reader.argumentObject(arguments, count, 3);
            reader.u32(destination, "size");
            reader.u32(destination, "usage");
            reader.optionalString(destination, "label");
            reader.argU32(arguments, count, 4);
            reader.argU32(arguments, count, 5);
            break;
        }
        case 33: {
            readTextureLocation(reader, reader.argumentObject(arguments, count, 1));
            readBufferLocation(reader, reader.argumentObject(arguments, count, 2));
            readSize(reader, reader.argumentObject(arguments, count, 3));
            break;
        }
        case 34: {
            readTextureLocation(reader, reader.argumentObject(arguments, count, 1));
            readTextureLocation(reader, reader.argumentObject(arguments, count, 2));
            readSize(reader, reader.argumentObject(arguments, count, 3));
            break;
        }
        case 35: {
            readBufferLocation(reader, reader.argumentObject(arguments, count, 1));
            readTextureLocation(reader, reader.argumentObject(arguments, count, 2));
            readSize(reader, reader.argumentObject(arguments, count, 3));
            break;
        }
        case 36: {
            JSObjectRef buffer = reader.argumentObject(arguments, count, 1);
            reader.u32(buffer, "size");
            reader.u32(buffer, "usage");
            reader.optionalString(buffer, "label");
            reader.argU32(arguments, count, 2);
            reader.argU32(arguments, count, 3);
            break;
        }
        case 40: {
            reader.optionalString(reader.argumentObject(arguments, count, 1), "label");
            break;
        }
        case 41:
        case 61:
            readSetBindGroup(reader, arguments, count);
            break;
        case 42: {
            reader.argU32(arguments, count, 1);
            JSObjectRef buffer = reader.argumentObject(arguments, count, 2);
            reader.u32(buffer, "size");
            reader.u32(buffer, "usage");
            reader.optionalString(buffer, "label");
            reader.argU32(arguments, count, 3);
            reader.argU32(arguments, count, 4);
            break;
        }
        case 43: {
            JSObjectRef buffer = reader.argumentObject(arguments, count, 1);
            reader.u32(buffer, "size");
            reader.u32(buffer, "usage");
            reader.optionalString(buffer, "label");
            reader.argString(arguments, count, 2);
            reader.argU32(arguments, count, 3);
            reader.argU32(arguments, count, 4);
            break;
        }
        case 44:
            reader.argU32(arguments, count, 1);
            reader.argU32(arguments, count, 2);
            reader.argU32(arguments, count, 3);
            reader.argU32(arguments, count, 4);
            reader.argF64(arguments, count, 5);
            reader.argF64(arguments, count, 6);
            break;
        case 45:
        case 46:
            for (size_t index = 1; index <= 4; ++index) {
                reader.argU32(arguments, count, index);
            }
            break;
        case 47:
            reader.argU32(arguments, count, 1);
            reader.argU32(arguments, count, 2);
            reader.argU32(arguments, count, 3);
            reader.argI32(arguments, count, 4);
            reader.argU32(arguments, count, 5);
            break;
        case 48: {
            JSObjectRef buffer = reader.argumentObject(arguments, count, 1);
            reader.u32(buffer, "size");
            reader.u32(buffer, "usage");
            reader.optionalString(buffer, "label");
            reader.argU32(arguments, count, 2);
            break;
        }
        case 49: {
            JSObjectRef bundles = reader.argumentObject(arguments, count, 1);
            const size_t bundleCount = reader.count(bundles);
            for (size_t index = 0; index < bundleCount; ++index) {
                reader.optionalString(reader.element(bundles, index), "label");
            }
            break;
        }
        case 60: {
            reader.optionalString(reader.argumentObject(arguments, count, 1), "label");
            break;
        }
        case 62:
            reader.argU32(arguments, count, 1);
            reader.argU32(arguments, count, 2);
            reader.argU32(arguments, count, 3);
            break;
        default:
            break;
    }
}

JSValueRef hostNativeCallObject(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                                const JSValueRef arguments[], JSValueRef*) {
    Reader reader{context};
    if (count < 1) {
        return JSValueMakeNumber(context, 0);
    }
    const int op = static_cast<int>(JSValueToNumber(context, arguments[0], nullptr));
    reader.fields += 1;  // the op id
    if (count > kMaxMethodArgs + 1) {
        count = kMaxMethodArgs + 1;
    }
    readObjectCall(reader, op, arguments, count);
    return JSValueMakeNumber(context, static_cast<double>(reader.bytes));
}

// ---------------------------------------------------------------- packed-mode reader

// Reads one packed call from the reused view, in the field order that the packer writes. The
// callback returns the whole view it consumed: the op word, the payload count and the payload.
struct PackedReader {
    const uint32_t* words;
    size_t wordCount;
    size_t at = 2;
    uint64_t fields = 0;

    bool has(size_t needed = 1) const { return at + needed <= wordCount; }

    uint32_t scalar() {
        fields += 1;
        if (!has()) {
            return 0;
        }
        return words[at++];
    }

    int32_t i32() { return static_cast<int32_t>(scalar()); }

    bool boolean() { return scalar() != 0; }

    float f32() {
        const uint32_t bits = scalar();
        float value = 0.0f;
        std::memcpy(&value, &bits, sizeof(value));
        return value;
    }

    double f64() {
        fields += 1;
        if (!has(2)) {
            at = wordCount;
            return 0.0;
        }
        const uint32_t low = words[at++];
        const uint32_t high = words[at++];
        const uint64_t bits = (static_cast<uint64_t>(high) << 32) | low;
        double value = 0.0;
        std::memcpy(&value, &bits, sizeof(value));
        return value;
    }

    void requiredString() {
        fields += 2;
        if (!has()) {
            return;
        }
        const uint32_t units = words[at++];
        const size_t room = wordCount - at;
        at += units < room ? units : room;
    }

    void optionalString() {
        fields += 1;
        if (scalar() != 0) {
            requiredString();
        }
    }

    void sample() {
        fields += 1;
        if (!has()) {
            return;
        }
        const uint32_t units = words[at++];
        const size_t room = wordCount - at;
        at += units < room ? units : room;
    }
};

void readPackedTextureLocation(PackedReader& reader) {
    reader.scalar();  // width
    reader.scalar();  // height
    reader.scalar();  // mip level
    reader.scalar();  // origin x
    reader.scalar();  // origin y
    reader.scalar();  // origin z
    reader.requiredString();  // format
    reader.optionalString();  // label
}

void readPackedBufferLocation(PackedReader& reader) {
    reader.scalar();  // buffer size
    reader.scalar();  // buffer usage
    reader.optionalString();  // label
    reader.scalar();  // offset
    reader.scalar();  // bytes per row
    reader.scalar();  // rows per image
}

void readPackedPipeline(PackedReader& reader) {
    reader.optionalString();  // label
    reader.optionalString();  // vertex entry point
    const uint32_t buffers = reader.scalar();
    for (uint32_t b = 0; b < buffers; ++b) {
        reader.scalar();  // array stride
        reader.requiredString();  // step mode
        const uint32_t attributes = reader.scalar();
        for (uint32_t a = 0; a < attributes; ++a) {
            reader.requiredString();  // format
            reader.scalar();  // offset
            reader.scalar();  // shader location
        }
    }
    if (reader.boolean()) {  // fragment present
        reader.optionalString();  // entry point
        const uint32_t targets = reader.scalar();
        for (uint32_t t = 0; t < targets; ++t) {
            reader.requiredString();  // format
            reader.scalar();  // write mask
            if (reader.boolean()) {  // blend present
                reader.optionalString();  // color operation
                reader.requiredString();  // color source factor
                reader.requiredString();  // color destination factor
                reader.optionalString();  // alpha operation
                reader.requiredString();  // alpha source factor
                reader.requiredString();  // alpha destination factor
            }
        }
    }
    if (reader.boolean()) {  // primitive present
        reader.requiredString();  // topology
        reader.optionalString();  // cull mode
        reader.requiredString();  // front face
        reader.optionalString();  // strip index format
    }
    if (reader.boolean()) {  // depth stencil present
        reader.requiredString();  // format
        reader.scalar();  // depth write enabled
        reader.optionalString();  // depth compare
        reader.i32();  // depth bias
        reader.f32();  // depth bias slope scale
        reader.f32();  // depth bias clamp
    }
    if (reader.boolean()) {  // multisample present
        reader.scalar();  // count
        reader.scalar();  // alpha to coverage
    }
}

void readPackedBindGroup(PackedReader& reader) {
    const uint32_t entries = reader.scalar();
    for (uint32_t index = 0; index < entries; ++index) {
        reader.scalar();  // binding
        reader.scalar();  // kind
        reader.scalar();  // offset
        reader.scalar();  // size
        reader.scalar();  // buffer size
        reader.scalar();  // buffer usage
        reader.optionalString();  // buffer or sampler label
        reader.scalar();  // view width
        reader.scalar();  // view height
        reader.requiredString();  // view format
        reader.scalar();  // view sample count
        reader.requiredString();  // view dimension
        reader.optionalString();  // view label
        reader.optionalString();  // sampler label
    }
}

void readPackedBindGroupLayout(PackedReader& reader) {
    const uint32_t entries = reader.scalar();
    for (uint32_t index = 0; index < entries; ++index) {
        reader.scalar();  // binding
        reader.scalar();  // visibility
        reader.requiredString();  // buffer type
        reader.requiredString();  // texture sample type
        reader.requiredString();  // texture view dimension
        reader.scalar();  // texture multisampled
        reader.requiredString();  // sampler type
        reader.requiredString();  // storage texture format
        reader.requiredString();  // storage texture access
        reader.optionalString();  // label
    }
}

void readPackedRenderPass(PackedReader& reader) {
    const uint32_t colors = reader.scalar();
    for (uint32_t index = 0; index < colors; ++index) {
        reader.scalar();  // view width
        reader.scalar();  // view height
        reader.requiredString();  // format
        reader.scalar();  // sample count
        reader.scalar();  // resolve present
        reader.requiredString();  // load op
        reader.requiredString();  // store op
        reader.f64();  // clear r
        reader.f64();  // clear g
        reader.f64();  // clear b
        reader.f64();  // clear a
    }
    if (reader.boolean()) {  // depth present
        reader.scalar();  // width
        reader.scalar();  // height
        reader.requiredString();  // format
        reader.scalar();  // sample count
        reader.requiredString();  // depth load op
        reader.requiredString();  // depth store op
        reader.f64();  // depth clear
        reader.optionalString();  // stencil load op
        reader.optionalString();  // stencil store op
        reader.scalar();  // stencil clear value
    }
    if (reader.boolean()) {  // timestamp writes present
        reader.scalar();  // query set present
        reader.scalar();  // beginning
        reader.scalar();  // end
    }
    reader.optionalString();  // label
    reader.scalar();  // occlusion query set present
}

void readPackedSetBindGroup(PackedReader& reader) {
    reader.scalar();  // index
    reader.optionalString();  // group label
    const uint32_t offsets = reader.scalar();
    reader.scalar();  // start
    for (uint32_t index = 0; index < offsets; ++index) {
        reader.scalar();
    }
}

void readPackedCall(PackedReader& reader, int op) {
    switch (op) {
        case 1:
            reader.scalar();  // size
            reader.scalar();  // usage
            reader.scalar();  // mapped at creation
            reader.optionalString();  // label
            break;
        case 2:
            reader.scalar();
            reader.scalar();
            reader.scalar();
            reader.requiredString();  // format
            reader.scalar();  // usage
            reader.scalar();  // sample count
            reader.scalar();  // mip level count
            reader.requiredString();  // dimension
            reader.optionalString();  // binding view dimension
            reader.optionalString();  // label
            break;
        case 3:
            reader.requiredString();  // address U
            reader.requiredString();  // address V
            reader.requiredString();  // address W
            reader.requiredString();  // mag filter
            reader.requiredString();  // min filter
            reader.requiredString();  // mipmap filter
            reader.f64();  // lod min
            reader.f64();  // lod max
            reader.optionalString();  // compare
            reader.scalar();  // max anisotropy
            reader.optionalString();  // label
            break;
        case 4:
            readPackedBindGroup(reader);
            break;
        case 5:
            readPackedBindGroupLayout(reader);
            break;
        case 6:
            reader.scalar();  // layout count
            reader.scalar();  // push constant range count
            reader.optionalString();  // label
            break;
        case 7:
            reader.requiredString();  // code
            reader.optionalString();  // label
            break;
        case 8:
        case 9:
            readPackedPipeline(reader);
            break;
        case 10:
        case 11:
            reader.optionalString();  // label
            reader.optionalString();  // compute entry point
            if (true) {
                const uint32_t constants = reader.scalar();
                for (uint32_t index = 0; index < constants; ++index) {
                    reader.requiredString();  // key
                    reader.f64();  // value
                }
            }
            break;
        case 12:
        case 13:
        case 24:
        case 37:
        case 50:
        case 63:
            break;
        case 20:
            reader.scalar();  // array length
            break;
        case 21:
            reader.scalar();  // buffer size
            reader.scalar();  // buffer usage
            reader.optionalString();  // buffer label
            reader.scalar();  // buffer offset
            reader.scalar();  // data byte length
            reader.scalar();  // data offset
            reader.scalar();  // size
            reader.sample();
            break;
        case 22:
            reader.scalar();  // destination width
            reader.scalar();  // destination height
            reader.scalar();  // origin x
            reader.scalar();  // origin y
            reader.scalar();  // origin z
            reader.scalar();  // mip level
            reader.requiredString();  // format
            reader.optionalString();  // label
            reader.scalar();  // data byte length
            reader.scalar();  // layout offset
            reader.scalar();  // bytes per row
            reader.scalar();  // rows per image
            reader.scalar();  // size width
            reader.scalar();  // size height
            reader.scalar();  // size depth
            reader.sample();
            break;
        case 23:
            reader.scalar();  // destination width
            reader.scalar();  // destination height
            reader.requiredString();  // format
            reader.scalar();  // sample count
            reader.optionalString();  // label
            reader.scalar();  // size width
            reader.scalar();  // size height
            reader.scalar();  // size depth
            reader.scalar();  // source present
            break;
        case 30:
            readPackedRenderPass(reader);
            break;
        case 31:
            if (reader.boolean()) {  // timestamp present
                reader.scalar();  // query set present
                reader.scalar();  // beginning
                reader.scalar();  // end
            }
            reader.optionalString();  // label
            break;
        case 32:
            reader.scalar();  // source size
            reader.scalar();  // source usage
            reader.optionalString();  // source label
            reader.scalar();  // source offset
            reader.scalar();  // destination size
            reader.scalar();  // destination usage
            reader.optionalString();  // destination label
            reader.scalar();  // destination offset
            reader.scalar();  // size
            break;
        case 33:
            readPackedTextureLocation(reader);
            readPackedBufferLocation(reader);
            reader.scalar();  // width
            reader.scalar();  // height
            reader.scalar();  // depth
            break;
        case 34:
            readPackedTextureLocation(reader);
            readPackedTextureLocation(reader);
            reader.scalar();
            reader.scalar();
            reader.scalar();
            break;
        case 35:
            readPackedBufferLocation(reader);
            readPackedTextureLocation(reader);
            reader.scalar();
            reader.scalar();
            reader.scalar();
            break;
        case 36:
            reader.scalar();  // buffer size
            reader.scalar();  // buffer usage
            reader.optionalString();  // label
            reader.scalar();  // offset
            reader.scalar();  // size
            break;
        case 40:
        case 60:
            reader.optionalString();  // pipeline label
            break;
        case 41:
        case 61:
            readPackedSetBindGroup(reader);
            break;
        case 42:
            reader.scalar();  // slot
            reader.scalar();  // buffer size
            reader.scalar();  // buffer usage
            reader.optionalString();  // label
            reader.scalar();  // offset
            reader.scalar();  // size
            break;
        case 43:
            reader.scalar();  // buffer size
            reader.scalar();  // buffer usage
            reader.optionalString();  // label
            reader.requiredString();  // format
            reader.scalar();  // offset
            reader.scalar();  // size
            break;
        case 44:
            reader.scalar();  // x
            reader.scalar();  // y
            reader.scalar();  // width
            reader.scalar();  // height
            reader.f64();  // min depth
            reader.f64();  // max depth
            break;
        case 45:
        case 46:
            reader.scalar();
            reader.scalar();
            reader.scalar();
            reader.scalar();
            break;
        case 47:
            reader.scalar();
            reader.scalar();
            reader.scalar();
            reader.i32();  // base vertex, signed
            reader.scalar();
            break;
        case 48:
            reader.scalar();  // buffer size
            reader.scalar();  // buffer usage
            reader.optionalString();  // label
            reader.scalar();  // offset
            break;
        case 49: {
            const uint32_t bundles = reader.scalar();
            for (uint32_t index = 0; index < bundles; ++index) {
                reader.optionalString();  // label
            }
            break;
        }
        case 62:
            reader.scalar();
            reader.scalar();
            reader.scalar();
            break;
        default:
            break;
    }
}

JSValueRef hostNativeCallPacked(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                                const JSValueRef arguments[], JSValueRef* exception) {
    if (count < 2) {
        return JSValueMakeNumber(context, 0);
    }
    const int op = static_cast<int>(JSValueToNumber(context, arguments[0], nullptr));
    TypedView view = typedViewOf(context, arguments[1]);
    if (!view.bytes || view.byteLength < 8) {
        return JSValueMakeNumber(context, 0);
    }
    const size_t wordCount = view.byteLength / sizeof(uint32_t);
    const uint32_t* words = reinterpret_cast<const uint32_t*>(view.bytes);
    const uint32_t payload = words[1];
    const uint32_t declaredOp = words[0];
    if (declaredOp != static_cast<uint32_t>(op)) {
        const uint64_t seen = gPackedHeaderMismatches.fetch_add(1, std::memory_order_relaxed) + 1;
        if (seen <= 8) {
            __android_log_print(ANDROID_LOG_WARN, kTag,
                                "packed header op %u does not match op %d", declaredOp, op);
        }
        if (exception != nullptr) {
            const std::string text = "packed header op " + std::to_string(declaredOp) +
                                     " does not match the op argument " + std::to_string(op);
            JSStringRef message = JSStringCreateWithUTF8CString(text.c_str());
            JSValueRef messageValue = JSValueMakeString(context, message);
            *exception = JSObjectMakeError(context, 1, &messageValue, nullptr);
            JSStringRelease(message);
        }
        return JSValueMakeUndefined(context);
    }
    const size_t available = wordCount - 2;
    const size_t declared = payload < available ? payload : available;
    PackedReader reader{words, 2 + declared};
    readPackedCall(reader, op);
    // A host that reads the fields in the bundle's order consumes exactly the payload. A mismatch
    // means this host's field walk and the packer disagree.
    if (reader.at != reader.wordCount) {
        const uint64_t seen = gPackedMismatches.fetch_add(1, std::memory_order_relaxed) + 1;
        if (seen <= 8) {
            __android_log_print(ANDROID_LOG_WARN, kTag,
                                "packed op %d consumed %zu of %zu payload words", op, reader.at,
                                reader.wordCount);
        }
    }
    // The proxy writes the op word, the payload count and the payload itself, so the bytes read
    // are the whole view that the call filled.
    return JSValueMakeNumber(context, static_cast<double>(declared + 2) * 4.0);
}

// ---------------------------------------------------------------- host setup

void defineFunction(JSContextRef context, JSObjectRef target, const char* name,
                    JSObjectCallAsFunctionCallback callback) {
    JSStringRef property = JSStringCreateWithUTF8CString(name);
    JSObjectRef function = JSObjectMakeFunctionWithCallback(context, property, callback);
    JSObjectSetProperty(context, target, property, function, kJSPropertyAttributeNone, nullptr);
    JSStringRelease(property);
}

void defineObject(JSContextRef context, JSObjectRef global, const char* name, JSObjectRef object) {
    JSStringRef property = JSStringCreateWithUTF8CString(name);
    JSObjectSetProperty(context, global, property, object, kJSPropertyAttributeNone, nullptr);
    JSStringRelease(property);
}

void installHostObjects(JSContextRef context) {
    JSObjectRef global = JSContextGetGlobalObject(context);

    JSObjectRef console = JSObjectMake(context, nullptr, nullptr);
    defineFunction(context, console, "log", hostLog);
    defineFunction(context, console, "info", hostLog);
    defineFunction(context, console, "warn", hostLog);
    defineFunction(context, console, "error", hostLog);
    defineFunction(context, console, "debug", hostLog);
    defineObject(context, global, "console", console);

    defineFunction(context, global, "print", hostLog);
    defineFunction(context, global, "__h2NativeCall", hostNativeCall);
    defineFunction(context, global, "__h2NativeCallObject", hostNativeCallObject);
    defineFunction(context, global, "__h2NativeCallPacked", hostNativeCallPacked);

    JSObjectRef performance = JSObjectMake(context, nullptr, nullptr);
    defineFunction(context, performance, "now", hostNow);
    defineObject(context, global, "performance", performance);
}

void throwJavaException(JNIEnv* environment, const std::string& message) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "JavaScript error: %s", message.c_str());

    jclass exceptionClass = environment->FindClass("java/lang/IllegalStateException");
    if (exceptionClass != nullptr) {
        environment->ThrowNew(exceptionClass, message.c_str());
    }
}

}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeCreateContext(JNIEnv*, jclass, jboolean useJit,
                                                         jboolean scene) {
    // JSC reads these overrides while it initializes the VM. They must be set before the
    // first JavaScriptCore call in this process, and they cannot be changed afterwards.
    setenv("JSC_useJIT", useJit ? "true" : "false", 1);
    if (!useJit) {
        setenv("JSC_useDFGJIT", "false", 1);
        setenv("JSC_useFTLJIT", "false", 1);
    }
    if (scene) {
        // The scene harness uses Atomics on its control slots, which JSC exposes only when the
        // shared-array-buffer option is on. The binding path leaves the option at its default.
        setenv("JSC_useSharedArrayBuffer", "true", 1);
    }

    JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
    if (context == nullptr) {
        __android_log_print(ANDROID_LOG_ERROR, kTag, "JSGlobalContextCreate returned null");
        return 0;
    }

    installHostObjects(context);
    return reinterpret_cast<jlong>(context);
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeEvaluate(JNIEnv* environment, jclass, jlong handle,
                                                    jstring source, jstring sourceName) {
    if (handle == 0) {
        throwJavaException(environment, "JavaScript context is not initialized");
        return nullptr;
    }

    auto context = reinterpret_cast<JSGlobalContextRef>(handle);

    const char* sourceChars = environment->GetStringUTFChars(source, nullptr);
    const char* nameChars = environment->GetStringUTFChars(sourceName, nullptr);
    if (sourceChars == nullptr || nameChars == nullptr) {
        throwJavaException(environment, "Could not read the script text");
        return nullptr;
    }

    JSStringRef script = JSStringCreateWithUTF8CString(sourceChars);
    JSStringRef name = JSStringCreateWithUTF8CString(nameChars);

    JSValueRef exception = nullptr;
    JSValueRef value = JSEvaluateScript(context, script, nullptr, name, 1, &exception);

    JSStringRelease(script);
    JSStringRelease(name);
    environment->ReleaseStringUTFChars(source, sourceChars);
    environment->ReleaseStringUTFChars(sourceName, nameChars);

    if (exception != nullptr) {
        throwJavaException(environment, jsToUtf8(context, exception));
        return nullptr;
    }

    const std::string result = jsToUtf8(context, value);
    return environment->NewStringUTF(result.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeDispose(JNIEnv*, jclass, jlong handle) {
    if (handle != 0) {
        JSGlobalContextRelease(reinterpret_cast<JSGlobalContextRef>(handle));
    }
}

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeNativeCallCount(JNIEnv*, jclass) {
    return static_cast<jlong>(gNativeCalls.load(std::memory_order_relaxed));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeResetNativeCalls(JNIEnv*, jclass) {
    gNativeCalls.store(0, std::memory_order_relaxed);
    gPackedMismatches.store(0, std::memory_order_relaxed);
    gPackedHeaderMismatches.store(0, std::memory_order_relaxed);
}

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativePackedMismatchCount(JNIEnv*, jclass) {
    return static_cast<jlong>(gPackedMismatches.load(std::memory_order_relaxed));
}

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativePackedHeaderMismatchCount(JNIEnv*, jclass) {
    return static_cast<jlong>(gPackedHeaderMismatches.load(std::memory_order_relaxed));
}
