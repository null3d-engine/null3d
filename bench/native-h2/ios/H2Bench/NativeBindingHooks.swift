import Foundation
import JavaScriptCore

/// Counters for one binding hook. Calls, fields and bytes accumulate over every invocation in the
/// current context, so the runner can report what the host actually read.
final class BindingCounters {
    var calls = 0
    var fields = 0
    var words = 0
    var bytes = 0
    var checksum: UInt64 = 0
}

/// State that the two v2 callbacks share: per-hook counters and cached property-name atoms.
/// The callbacks run on the context's evaluating thread only.
final class NativeBindingState {
    let object = BindingCounters()
    let packed = BindingCounters()
    private var names: [String: JSStringRef] = [:]

    /// Returns a cached property-name atom, creating it on first use.
    func name(_ text: String) -> JSStringRef {
        if let cached = names[text] { return cached }
        let created = JSStringCreateWithUTF8CString(text)!
        names[text] = created
        return created
    }

    deinit {
        for value in names.values { JSStringRelease(value) }
    }
}

/// Reads the fields of a mock GPU call from JavaScriptCore objects. The field order, the optional
/// markers and the logical byte sizes match the bundle's binding contract: a scalar is four bytes,
/// an f64 is eight, a string is its length word plus two bytes per UTF-16 unit, an optional string
/// costs a presence word, and a data sample costs a length word plus its 32-bit words.
private struct BindingReader {
    let context: JSContextRef
    let state: NativeBindingState
    var fields = 0
    var bytes = 0
    private var sampleChecksum: UInt32 = 0

    init(context: JSContextRef, state: NativeBindingState) {
        self.context = context
        self.state = state
    }

    var consumedSampleChecksum: UInt32 { sampleChecksum }

    // MARK: - Primitives

    func property(_ object: JSObjectRef?, _ name: String) -> JSValueRef? {
        guard let object else { return nil }
        return JSObjectGetProperty(context, object, state.name(name), nil)
    }

    func propertyObject(_ object: JSObjectRef?, _ name: String) -> JSObjectRef? {
        guard let raw = property(object, name), JSValueIsObject(context, raw) else { return nil }
        return JSValueToObject(context, raw, nil)
    }

    func isPresent(_ object: JSObjectRef?, _ name: String) -> Bool {
        guard object != nil else { return false }
        guard let raw = property(object, name) else { return false }
        return !JSValueIsUndefined(context, raw)
    }

    func numberValue(_ object: JSObjectRef?, _ name: String) -> Double {
        guard let raw = property(object, name), !JSValueIsUndefined(context, raw) else { return 0 }
        return JSValueToNumber(context, raw, nil)
    }

    static func toU32(_ value: Double) -> UInt32 {
        guard value.isFinite else { return 0 }
        let truncated = value.rounded(.towardZero)
        let modulo = truncated.truncatingRemainder(dividingBy: 4_294_967_296)
        let positive = modulo < 0 ? modulo + 4_294_967_296 : modulo
        return UInt32(positive)
    }

    static func toI32(_ value: Double) -> Int32 {
        return Int32(bitPattern: toU32(value))
    }

    static func safeInt(_ value: Double) -> Int {
        guard value.isFinite else { return 0 }
        if value >= Double(Int.max) { return Int.max }
        if value <= Double(Int.min) { return Int.min }
        return Int(value)
    }

    mutating func u32(_ object: JSObjectRef?, _ name: String) -> UInt32 {
        fields += 1
        bytes += 4
        guard let raw = property(object, name), !JSValueIsUndefined(context, raw) else { return 0 }
        return Self.toU32(JSValueToNumber(context, raw, nil))
    }

    mutating func i32(_ object: JSObjectRef?, _ name: String) -> Int32 {
        fields += 1
        bytes += 4
        guard let raw = property(object, name), !JSValueIsUndefined(context, raw) else { return 0 }
        return Self.toI32(JSValueToNumber(context, raw, nil))
    }

    mutating func f32(_ object: JSObjectRef?, _ name: String) -> Double {
        fields += 1
        bytes += 4
        return numberValue(object, name)
    }

    mutating func f64(_ object: JSObjectRef?, _ name: String) -> Double {
        fields += 1
        bytes += 8
        return numberValue(object, name)
    }

    mutating func bool(_ object: JSObjectRef?, _ name: String) -> Bool {
        fields += 1
        bytes += 4
        guard let raw = property(object, name) else { return false }
        return JSValueIsBoolean(context, raw) && JSValueToBoolean(context, raw)
    }

    mutating func string(_ object: JSObjectRef?, _ name: String) {
        fields += 2
        guard let raw = property(object, name), !JSValueIsUndefined(context, raw), !JSValueIsNull(context, raw) else {
            bytes += 4
            return
        }
        bytes += 4 + 2 * utf16Length(of: raw)
    }

    mutating func optionalString(_ object: JSObjectRef?, _ name: String) {
        optionalStringValue(property(object, name))
    }

    mutating func optionalStringValue(_ raw: JSValueRef?) {
        fields += 1
        bytes += 4
        guard let raw, !JSValueIsUndefined(context, raw), !JSValueIsNull(context, raw) else { return }
        fields += 2
        bytes += 4 + 2 * utf16Length(of: raw)
    }

    /// A string the bundle synthesises from a resource field, such as a format or a constant key.
    mutating func literalString(_ raw: JSValueRef?) {
        fields += 2
        guard let raw, !JSValueIsUndefined(context, raw), !JSValueIsNull(context, raw) else {
            bytes += 4
            return
        }
        bytes += 4 + 2 * utf16Length(of: raw)
    }

    mutating func literalKey(_ raw: JSStringRef?) {
        fields += 2
        guard let raw else {
            bytes += 4
            return
        }
        bytes += 4 + 2 * JSStringGetLength(raw)
    }

    mutating func presence(_ object: JSObjectRef?, _ name: String) -> Bool {
        fields += 1
        bytes += 4
        return isPresent(object, name)
    }

    mutating func derivedPresence(_ value: Bool) -> Bool {
        fields += 1
        bytes += 4
        return value
    }

    mutating func count(_ list: JSObjectRef?) -> Int {
        fields += 1
        bytes += 4
        guard let list, let raw = property(list, "length") else { return 0 }
        let count = JSValueToNumber(context, raw, nil)
        guard count.isFinite, count > 0 else { return 0 }
        return min(1_000_000, Self.safeInt(count))
    }

    mutating func recordCount(_ record: JSObjectRef?) -> Int {
        fields += 1
        bytes += 4
        guard let record, let names = JSObjectCopyPropertyNames(context, record) else { return 0 }
        defer { JSPropertyNameArrayRelease(names) }
        return JSPropertyNameArrayGetCount(names)
    }

    func propertyNames(_ record: JSObjectRef?) -> JSPropertyNameArrayRef? {
        guard let record else { return nil }
        return JSObjectCopyPropertyNames(context, record)
    }

    func element(_ list: JSObjectRef?, _ index: Int) -> JSObjectRef? {
        guard let list, index >= 0, index <= Int(UInt32.max) else { return nil }
        guard let raw = JSObjectGetPropertyAtIndex(context, list, UInt32(index), nil) else { return nil }
        guard JSValueIsObject(context, raw) else { return nil }
        return JSValueToObject(context, raw, nil)
    }

    mutating func u32At(_ list: JSObjectRef?, _ index: Int) -> UInt32 {
        fields += 1
        bytes += 4
        guard let list, index >= 0, index <= Int(UInt32.max) else { return 0 }
        guard let raw = JSObjectGetPropertyAtIndex(context, list, UInt32(index), nil),
              !JSValueIsUndefined(context, raw) else { return 0 }
        return Self.toU32(JSValueToNumber(context, raw, nil))
    }

    mutating func derivedU32(_ value: Double) -> UInt32 {
        fields += 1
        bytes += 4
        return Self.toU32(value)
    }

    // MARK: - Arguments

    func argument(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> JSValueRef? {
        guard index >= 0, index < count else { return nil }
        return arguments[index]
    }

    mutating func argU32(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> UInt32 {
        fields += 1
        bytes += 4
        guard let raw = argument(arguments, count, index), !JSValueIsUndefined(context, raw) else { return 0 }
        return Self.toU32(JSValueToNumber(context, raw, nil))
    }

    mutating func argI32(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> Int32 {
        fields += 1
        bytes += 4
        guard let raw = argument(arguments, count, index), !JSValueIsUndefined(context, raw) else { return 0 }
        return Self.toI32(JSValueToNumber(context, raw, nil))
    }

    mutating func argF64(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> Double {
        fields += 1
        bytes += 8
        guard let raw = argument(arguments, count, index), !JSValueIsUndefined(context, raw) else { return 0 }
        return JSValueToNumber(context, raw, nil)
    }

    mutating func argString(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) {
        fields += 2
        guard let raw = argument(arguments, count, index), !JSValueIsUndefined(context, raw), !JSValueIsNull(context, raw) else {
            bytes += 4
            return
        }
        bytes += 4 + 2 * utf16Length(of: raw)
    }

    /// Charges the 64-byte window of a data source at `offset`: one length word, then its words.
    mutating func sample(_ data: JSValueRef?, offset: Int) -> UInt32 {
        fields += 1
        let total = max(0, Self.safeInt(Self.byteLength(context: context, value: data)))
        let start = max(0, min(total, offset))
        let take = min(64, max(0, total - start))
        let words = (take + 3) / 4
        bytes += 4 + words * 4
        guard take > 0, let data, let source = Self.dataBytes(context: context, value: data) else {
            return 0
        }
        let readable = min(take, max(0, source.length - start))
        guard readable > 0 else { return 0 }
        let pointer = source.pointer.assumingMemoryBound(to: UInt8.self)
        var sum: UInt32 = 0
        for index in 0..<readable { sum = sum &+ UInt32(pointer[start + index]) }
        sampleChecksum = sampleChecksum &+ sum
        return sum
    }

    // MARK: - Shared groups

    mutating func textureLocation(_ location: JSObjectRef?) {
        let texture = propertyObject(location, "texture")
        _ = u32(texture, "width")
        _ = u32(texture, "height")
        _ = u32(location, "mipLevel")
        let origin = propertyObject(location, "origin")
        _ = u32(origin, "x")
        _ = u32(origin, "y")
        _ = u32(origin, "z")
        string(texture, "format")
        optionalString(texture, "label")
    }

    mutating func bufferLocation(_ location: JSObjectRef?) {
        let buffer = propertyObject(location, "buffer")
        _ = u32(buffer, "size")
        _ = u32(buffer, "usage")
        optionalString(buffer, "label")
        _ = u32(location, "offset")
        _ = u32(location, "bytesPerRow")
        _ = u32(location, "rowsPerImage")
    }

    mutating func sizeFields(_ size: JSObjectRef?) {
        _ = u32(size, "width")
        _ = u32(size, "height")
        _ = u32(size, "depthOrArrayLayers")
    }

    // MARK: - Ops

    mutating func read(op: Int, arguments: UnsafePointer<JSValueRef?>, argumentCount: Int) {
        switch op {
        case 1:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            _ = u32(descriptor, "size")
            _ = u32(descriptor, "usage")
            _ = bool(descriptor, "mappedAtCreation")
            optionalString(descriptor, "label")

        case 2:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            let size = propertyObject(descriptor, "size")
            _ = u32At(size, 0)
            _ = u32At(size, 1)
            _ = u32At(size, 2)
            string(descriptor, "format")
            _ = u32(descriptor, "usage")
            _ = u32(descriptor, "sampleCount")
            _ = u32(descriptor, "mipLevelCount")
            string(descriptor, "dimension")
            optionalString(descriptor, "textureBindingViewDimension")
            optionalString(descriptor, "label")

        case 3:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            string(descriptor, "addressModeU")
            string(descriptor, "addressModeV")
            string(descriptor, "addressModeW")
            string(descriptor, "magFilter")
            string(descriptor, "minFilter")
            string(descriptor, "mipmapFilter")
            _ = f64(descriptor, "lodMinClamp")
            _ = f64(descriptor, "lodMaxClamp")
            optionalString(descriptor, "compare")
            _ = u32(descriptor, "maxAnisotropy")
            optionalString(descriptor, "label")

        case 4:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            let entries = propertyObject(descriptor, "entries")
            let entryCount = count(entries)
            for index in 0..<entryCount {
                let entry = element(entries, index)
                _ = u32(entry, "binding")
                let resource = propertyObject(entry, "resource")
                let kind = Self.resourceKind(context: context, state: state, resource: resource)
                _ = derivedU32(Double(kind))
                let offset = kind == 0 ? u32(resource, "offset") : derivedU32(0)
                _ = offset
                if kind == 0 {
                    _ = u32(resource, "size")
                } else {
                    _ = derivedU32(0)
                }
                let buffer = propertyObject(resource, "buffer")
                let bufferSize = kind == 0 ? u32(buffer, "size") : derivedU32(0)
                _ = bufferSize
                let bufferUsage = kind == 0 ? u32(buffer, "usage") : derivedU32(0)
                _ = bufferUsage
                let label: JSValueRef? = kind == 0
                    ? property(buffer, "label")
                    : property(resource, "label")
                optionalStringValue(label)
                let texture = kind == 1 ? resource : nil
                let width = kind == 1 ? u32(texture, "width") : derivedU32(0)
                _ = width
                let height = kind == 1 ? u32(texture, "height") : derivedU32(0)
                _ = height
                literalString(kind == 1 ? property(texture, "format") : nil)
                let sampleCount = kind == 1 ? u32(texture, "sampleCount") : derivedU32(0)
                _ = sampleCount
                literalString(kind == 1 ? property(texture, "dimension") : nil)
                optionalStringValue(kind == 1 ? property(texture, "label") : nil)
                optionalStringValue(kind == 2 ? property(resource, "label") : nil)
            }

        case 5:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            let entries = propertyObject(descriptor, "entries")
            let entryCount = count(entries)
            for index in 0..<entryCount {
                let entry = element(entries, index)
                _ = u32(entry, "binding")
                _ = u32(entry, "visibility")
                let buffer = propertyObject(entry, "buffer")
                let texture = propertyObject(entry, "texture")
                let sampler = propertyObject(entry, "sampler")
                let storage = propertyObject(entry, "storageTexture")
                literalString(property(buffer, "type"))
                literalString(property(texture, "sampleType"))
                literalString(property(texture, "viewDimension"))
                _ = bool(texture, "multisampled")
                literalString(property(sampler, "type"))
                literalString(property(storage, "format"))
                literalString(property(storage, "access"))
                optionalString(entry, "label")
            }

        case 6:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            _ = count(propertyObject(descriptor, "bindGroupLayouts"))
            _ = count(propertyObject(descriptor, "pushConstantRanges"))
            optionalString(descriptor, "label")

        case 7:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            string(descriptor, "code")
            optionalString(descriptor, "label")

        case 8, 9:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            optionalString(descriptor, "label")
            let vertex = propertyObject(descriptor, "vertex")
            optionalString(vertex, "entryPoint")
            let buffers = propertyObject(vertex, "buffers")
            let bufferCount = count(buffers)
            for bufferIndex in 0..<bufferCount {
                let buffer = element(buffers, bufferIndex)
                _ = u32(buffer, "arrayStride")
                string(buffer, "stepMode")
                let attributes = propertyObject(buffer, "attributes")
                let attributeCount = count(attributes)
                for attributeIndex in 0..<attributeCount {
                    let attribute = element(attributes, attributeIndex)
                    string(attribute, "format")
                    _ = u32(attribute, "offset")
                    _ = u32(attribute, "shaderLocation")
                }
            }
            if presence(descriptor, "fragment") {
                let fragment = propertyObject(descriptor, "fragment")
                optionalString(fragment, "entryPoint")
                let targets = propertyObject(fragment, "targets")
                let targetCount = count(targets)
                for targetIndex in 0..<targetCount {
                    let target = element(targets, targetIndex)
                    string(target, "format")
                    _ = u32(target, "writeMask")
                    if presence(target, "blend") {
                        let blend = propertyObject(target, "blend")
                        let color = propertyObject(blend, "color")
                        optionalString(color, "operation")
                        string(color, "srcFactor")
                        string(color, "dstFactor")
                        let alpha = propertyObject(blend, "alpha")
                        optionalString(alpha, "operation")
                        string(alpha, "srcFactor")
                        string(alpha, "dstFactor")
                    }
                }
            }
            if presence(descriptor, "primitive") {
                let primitive = propertyObject(descriptor, "primitive")
                string(primitive, "topology")
                optionalString(primitive, "cullMode")
                string(primitive, "frontFace")
                optionalString(primitive, "stripIndexFormat")
            }
            if presence(descriptor, "depthStencil") {
                let depth = propertyObject(descriptor, "depthStencil")
                string(depth, "format")
                _ = bool(depth, "depthWriteEnabled")
                optionalString(depth, "depthCompare")
                _ = i32(depth, "depthBias")
                _ = f32(depth, "depthBiasSlopeScale")
                _ = f32(depth, "depthBiasClamp")
            }
            if presence(descriptor, "multisample") {
                let multisample = propertyObject(descriptor, "multisample")
                _ = u32(multisample, "count")
                _ = bool(multisample, "alphaToCoverageEnabled")
            }

        case 10, 11:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            optionalString(descriptor, "label")
            let compute = propertyObject(descriptor, "compute")
            optionalString(compute, "entryPoint")
            let constants = propertyObject(compute, "constants")
            let constantCount = recordCount(constants)
            if let names = propertyNames(constants) {
                defer { JSPropertyNameArrayRelease(names) }
                for index in 0..<constantCount {
                    guard let key = JSPropertyNameArrayGetNameAtIndex(names, index) else { continue }
                    literalKey(key)
                    _ = f64(constants, String(jsString: key))
                }
            }

        case 12, 13, 24, 37, 50, 63:
            break

        case 20:
            _ = count(argumentObject(arguments, argumentCount, 1))

        case 21:
            let buffer = argumentObject(arguments, argumentCount, 1)
            _ = u32(buffer, "size")
            _ = u32(buffer, "usage")
            optionalString(buffer, "label")
            _ = argU32(arguments, argumentCount, 2)
            let data = argument(arguments, argumentCount, 3)
            let dataLength = derivedU32(Self.byteLength(context: context, value: data))
            _ = dataLength
            let dataOffset = argU32(arguments, argumentCount, 4)
            _ = argU32(arguments, argumentCount, 5)
            _ = sample(data, offset: Int(dataOffset))

        case 22:
            let destination = argumentObject(arguments, argumentCount, 1)
            let data = argument(arguments, argumentCount, 2)
            let layout = argumentObject(arguments, argumentCount, 3)
            let size = argumentObject(arguments, argumentCount, 4)
            let texture = propertyObject(destination, "texture")
            _ = u32(texture, "width")
            _ = u32(texture, "height")
            let origin = propertyObject(destination, "origin")
            _ = u32(origin, "x")
            _ = u32(origin, "y")
            _ = u32(origin, "z")
            _ = u32(destination, "mipLevel")
            string(texture, "format")
            optionalString(texture, "label")
            _ = derivedU32(Self.byteLength(context: context, value: data))
            let layoutOffset = u32(layout, "offset")
            _ = u32(layout, "bytesPerRow")
            _ = u32(layout, "rowsPerImage")
            _ = u32(size, "width")
            _ = u32(size, "height")
            _ = u32(size, "depthOrArrayLayers")
            _ = sample(data, offset: Int(layoutOffset))

        case 23:
            let source = argument(arguments, argumentCount, 1)
            let destination = argumentObject(arguments, argumentCount, 2)
            let copySize = argumentObject(arguments, argumentCount, 3)
            let texture = propertyObject(destination, "texture")
            _ = u32(texture, "width")
            _ = u32(texture, "height")
            string(texture, "format")
            _ = u32(texture, "sampleCount")
            optionalString(texture, "label")
            _ = u32(copySize, "width")
            _ = u32(copySize, "height")
            _ = u32(copySize, "depthOrArrayLayers")
            _ = derivedPresence(source.map { !JSValueIsUndefined(context, $0) } ?? false)

        case 30:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            let attachments = propertyObject(descriptor, "colorAttachments")
            let attachmentCount = count(attachments)
            for index in 0..<attachmentCount {
                let attachment = element(attachments, index)
                let view = propertyObject(attachment, "view")
                _ = u32(view, "width")
                _ = u32(view, "height")
                string(view, "format")
                _ = u32(view, "sampleCount")
                _ = presence(attachment, "resolveTarget")
                string(attachment, "loadOp")
                string(attachment, "storeOp")
                let clear = propertyObject(attachment, "clearValue")
                _ = f64(clear, "r")
                _ = f64(clear, "g")
                _ = f64(clear, "b")
                _ = f64(clear, "a")
            }
            if presence(descriptor, "depthStencilAttachment") {
                let depth = propertyObject(descriptor, "depthStencilAttachment")
                let view = propertyObject(depth, "view")
                _ = u32(view, "width")
                _ = u32(view, "height")
                string(view, "format")
                _ = u32(view, "sampleCount")
                string(depth, "depthLoadOp")
                string(depth, "depthStoreOp")
                _ = f64(depth, "depthClearValue")
                optionalString(depth, "stencilLoadOp")
                optionalString(depth, "stencilStoreOp")
                _ = u32(depth, "stencilClearValue")
            }
            if presence(descriptor, "timestampWrites") {
                let timestamps = propertyObject(descriptor, "timestampWrites")
                _ = presence(timestamps, "querySet")
                _ = u32(timestamps, "beginningOfPassWriteIndex")
                _ = u32(timestamps, "endOfPassWriteIndex")
            }
            optionalString(descriptor, "label")
            _ = presence(descriptor, "occlusionQuerySet")

        case 31:
            let descriptor = argumentObject(arguments, argumentCount, 1)
            if presence(descriptor, "timestampWrites") {
                let timestamps = propertyObject(descriptor, "timestampWrites")
                _ = presence(timestamps, "querySet")
                _ = u32(timestamps, "beginningOfPassWriteIndex")
                _ = u32(timestamps, "endOfPassWriteIndex")
            }
            optionalString(descriptor, "label")

        case 32:
            let source = argumentObject(arguments, argumentCount, 1)
            _ = u32(source, "size")
            _ = u32(source, "usage")
            optionalString(source, "label")
            _ = argU32(arguments, argumentCount, 2)
            let destination = argumentObject(arguments, argumentCount, 3)
            _ = u32(destination, "size")
            _ = u32(destination, "usage")
            optionalString(destination, "label")
            _ = argU32(arguments, argumentCount, 4)
            _ = argU32(arguments, argumentCount, 5)

        case 33:
            textureLocation(argumentObject(arguments, argumentCount, 1))
            bufferLocation(argumentObject(arguments, argumentCount, 2))
            sizeFields(argumentObject(arguments, argumentCount, 3))

        case 34:
            textureLocation(argumentObject(arguments, argumentCount, 1))
            textureLocation(argumentObject(arguments, argumentCount, 2))
            sizeFields(argumentObject(arguments, argumentCount, 3))

        case 35:
            bufferLocation(argumentObject(arguments, argumentCount, 1))
            textureLocation(argumentObject(arguments, argumentCount, 2))
            sizeFields(argumentObject(arguments, argumentCount, 3))

        case 36:
            let buffer = argumentObject(arguments, argumentCount, 1)
            _ = u32(buffer, "size")
            _ = u32(buffer, "usage")
            optionalString(buffer, "label")
            _ = argU32(arguments, argumentCount, 2)
            _ = argU32(arguments, argumentCount, 3)

        case 40, 60:
            optionalString(argumentObject(arguments, argumentCount, 1), "label")

        case 41, 61:
            _ = argU32(arguments, argumentCount, 1)
            optionalString(argumentObject(arguments, argumentCount, 2), "label")
            let offsets = argumentObject(arguments, argumentCount, 3)
            let offsetCount = argU32(arguments, argumentCount, 5)
            let start = argU32(arguments, argumentCount, 4)
            if offsetCount > 0, offsetCount < 1_000_000 {
                for index in 0..<Int(offsetCount) {
                    _ = u32At(offsets, Int(start) + index)
                }
            }

        case 42:
            _ = argU32(arguments, argumentCount, 1)
            let buffer = argumentObject(arguments, argumentCount, 2)
            _ = u32(buffer, "size")
            _ = u32(buffer, "usage")
            optionalString(buffer, "label")
            _ = argU32(arguments, argumentCount, 3)
            _ = derivedU32(argumentValueNumber(arguments, argumentCount, 4) ?? 0)

        case 43:
            let buffer = argumentObject(arguments, argumentCount, 1)
            _ = u32(buffer, "size")
            _ = u32(buffer, "usage")
            optionalString(buffer, "label")
            argString(arguments, argumentCount, 2)
            _ = argU32(arguments, argumentCount, 3)
            _ = derivedU32(argumentValueNumber(arguments, argumentCount, 4) ?? 0)

        case 44:
            _ = argU32(arguments, argumentCount, 1)
            _ = argU32(arguments, argumentCount, 2)
            _ = argU32(arguments, argumentCount, 3)
            _ = argU32(arguments, argumentCount, 4)
            _ = argF64(arguments, argumentCount, 5)
            _ = argF64(arguments, argumentCount, 6)

        case 45, 46:
            for index in 1...4 { _ = argU32(arguments, argumentCount, index) }

        case 47:
            _ = argU32(arguments, argumentCount, 1)
            _ = argU32(arguments, argumentCount, 2)
            _ = argU32(arguments, argumentCount, 3)
            _ = argI32(arguments, argumentCount, 4)
            _ = argU32(arguments, argumentCount, 5)

        case 48:
            let buffer = argumentObject(arguments, argumentCount, 1)
            _ = u32(buffer, "size")
            _ = u32(buffer, "usage")
            optionalString(buffer, "label")
            _ = argU32(arguments, argumentCount, 2)

        case 49:
            let bundles = argumentObject(arguments, argumentCount, 1)
            let bundleCount = count(bundles)
            for index in 0..<bundleCount {
                optionalString(element(bundles, index), "label")
            }

        case 62:
            _ = argU32(arguments, argumentCount, 1)
            _ = argU32(arguments, argumentCount, 2)
            _ = argU32(arguments, argumentCount, 3)

        default:
            break
        }
    }

    func argumentObject(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> JSObjectRef? {
        guard let raw = argument(arguments, count, index), JSValueIsObject(context, raw) else { return nil }
        return JSValueToObject(context, raw, nil)
    }

    /// The numeric value of an argument, or nil when the argument is absent or undefined.
    func argumentValueNumber(_ arguments: UnsafePointer<JSValueRef?>, _ count: Int, _ index: Int) -> Double? {
        guard let raw = argument(arguments, count, index), !JSValueIsUndefined(context, raw) else { return nil }
        return JSValueToNumber(context, raw, nil)
    }

    // MARK: - Conversions

    func utf16Length(of value: JSValueRef) -> Int {
        guard let string = JSValueToStringCopy(context, value, nil) else { return 0 }
        defer { JSStringRelease(string) }
        return JSStringGetLength(string)
    }

    static func byteLength(context: JSContextRef, value raw: JSValueRef?) -> Double {
        guard let raw, let object = JSValueToObject(context, raw, nil) else { return 0 }
        let name = JSStringCreateWithUTF8CString("byteLength")
        defer { JSStringRelease(name) }
        guard let lengthRaw = JSObjectGetProperty(context, object, name, nil) else { return 0 }
        return JSValueToNumber(context, lengthRaw, nil)
    }

    /// Returns a pointer and length for an ArrayBuffer, typed array or DataView.
    static func dataBytes(context: JSContextRef, value: JSValueRef) -> (pointer: UnsafeMutableRawPointer, length: Int)? {
        guard let object = JSValueToObject(context, value, nil) else { return nil }
        let type = JSValueGetTypedArrayType(context, value, nil)
        if type == kJSTypedArrayTypeArrayBuffer {
            guard let pointer = JSObjectGetArrayBufferBytesPtr(context, object, nil) else { return nil }
            return (pointer, JSObjectGetArrayBufferByteLength(context, object, nil))
        }
        if type != kJSTypedArrayTypeNone {
            guard let pointer = JSObjectGetTypedArrayBytesPtr(context, object, nil) else { return nil }
            return (pointer, JSObjectGetTypedArrayByteLength(context, object, nil))
        }
        let lengthName = JSStringCreateWithUTF8CString("byteLength")
        guard let lengthRaw = JSObjectGetProperty(context, object, lengthName, nil) else {
            JSStringRelease(lengthName)
            return nil
        }
        JSStringRelease(lengthName)
        let length = safeInt(JSValueToNumber(context, lengthRaw, nil))
        let bufferName = JSStringCreateWithUTF8CString("buffer")
        defer { JSStringRelease(bufferName) }
        guard let bufferValue = JSObjectGetProperty(context, object, bufferName, nil),
              JSValueGetTypedArrayType(context, bufferValue, nil) == kJSTypedArrayTypeArrayBuffer,
              let buffer = JSValueToObject(context, bufferValue, nil),
              let pointer = JSObjectGetArrayBufferBytesPtr(context, buffer, nil) else {
            return nil
        }
        let offsetName = JSStringCreateWithUTF8CString("byteOffset")
        defer { JSStringRelease(offsetName) }
        let offsetRaw = JSObjectGetProperty(context, object, offsetName, nil)
        let offset = offsetRaw.map { safeInt(JSValueToNumber(context, $0, nil)) } ?? 0
        return (pointer.advanced(by: offset), max(0, length))
    }

    static func resourceKind(context: JSContextRef, state: NativeBindingState, resource: JSObjectRef?) -> Int {
        guard let resource else { return 2 }
        if let buffer = JSObjectGetProperty(context, resource, state.name("buffer"), nil),
           !JSValueIsUndefined(context, buffer) {
            return 0
        }
        if let width = JSObjectGetProperty(context, resource, state.name("width"), nil),
           !JSValueIsUndefined(context, width) {
            return 1
        }
        if let view = JSObjectGetProperty(context, resource, state.name("__view"), nil),
           JSValueIsBoolean(context, view), JSValueToBoolean(context, view) {
            return 1
        }
        return 2
    }
}

private extension String {
    init(jsString: JSStringRef) {
        var buffer = [CChar](repeating: 0, count: JSStringGetMaximumUTF8CStringSize(jsString))
        JSStringGetUTF8CString(jsString, &buffer, buffer.count)
        self.init(cString: buffer)
    }
}

private var fallbackBindingState: NativeBindingState?

private func bindingState(_ context: JSContextRef) -> NativeBindingState? {
    if let global = JSContextGetGlobalObject(context), let raw = JSObjectGetPrivate(global) {
        return Unmanaged<NativeBindingState>.fromOpaque(raw).takeUnretainedValue()
    }
    return fallbackBindingState
}

private let objectCallCallback: JSObjectCallAsFunctionCallback = { context, _, _, argumentCount, arguments, _ in
    guard let context else { return nil }
    guard let arguments, argumentCount >= 1, let state = bindingState(context) else {
        return JSValueMakeNumber(context, 0)
    }
    let op = Int(JSValueToNumber(context, arguments[0], nil))
    var reader = BindingReader(context: context, state: state)
    reader.read(op: op, arguments: arguments, argumentCount: argumentCount)
    state.object.calls += 1
    state.object.fields += reader.fields
    state.object.bytes += reader.bytes
    state.object.checksum &+= UInt64(reader.consumedSampleChecksum)
    return JSValueMakeNumber(context, Double(reader.bytes))
}

private let packedCallCallback: JSObjectCallAsFunctionCallback = { context, _, _, argumentCount, arguments, _ in
    guard let context else { return nil }
    guard let arguments, argumentCount >= 2, let state = bindingState(context) else {
        return JSValueMakeNumber(context, 0)
    }
    guard let viewValue = arguments[1], let object = JSValueToObject(context, viewValue, nil) else {
        return JSValueMakeNumber(context, 0)
    }
    let type = JSValueGetTypedArrayType(context, viewValue, nil)
    guard type != kJSTypedArrayTypeNone, type != kJSTypedArrayTypeArrayBuffer else {
        return JSValueMakeNumber(context, 0)
    }
    let byteLength = JSObjectGetTypedArrayByteLength(context, object, nil)
    guard byteLength >= 8, let raw = JSObjectGetTypedArrayBytesPtr(context, object, nil) else {
        return JSValueMakeNumber(context, 0)
    }
    let wordCount = byteLength / 4
    let words = raw.assumingMemoryBound(to: UInt32.self)
    let payload = Int(words[1])
    let total = min(2 + payload, wordCount)
    var checksum: UInt32 = 0
    var index = 0
    while index < total {
        checksum = checksum &+ words[index]
        index += 1
    }
    let bytes = total * 4
    state.packed.calls += 1
    state.packed.words += total
    state.packed.bytes += bytes
    state.packed.checksum &+= UInt64(checksum)
    return JSValueMakeNumber(context, Double(bytes))
}

enum NativeBindingHooks {
    /// Installs both v2 callbacks on the context. The v1 block is installed separately and is not
    /// touched here.
    static func install(in context: JSContext, state: NativeBindingState) {
        guard let contextRef = context.jsGlobalContextRef else { return }
        fallbackBindingState = state
        if let global = JSContextGetGlobalObject(contextRef) {
            _ = JSObjectSetPrivate(global, Unmanaged.passUnretained(state).toOpaque())
        }
        if let objectFunction = JSObjectMakeFunctionWithCallback(contextRef, nil, objectCallCallback) {
            context.setObject(
                JSValue(jsValueRef: objectFunction, in: context),
                forKeyedSubscript: "__h2NativeCallObject" as NSString
            )
        }
        if let packedFunction = JSObjectMakeFunctionWithCallback(contextRef, nil, packedCallCallback) {
            context.setObject(
                JSValue(jsValueRef: packedFunction, in: context),
                forKeyedSubscript: "__h2NativeCallPacked" as NSString
            )
        }
    }
}
