import Foundation
import JavaScriptCore

/// The packed field types the bundle's descriptor table uses.
enum PackedType {
    case u32
    case i32
    case f32
    case f64
    case bool
    case string
    case optionalString
    case bytes
    case noFields

    init?(_ text: String) {
        switch text {
        case "u32": self = .u32
        case "i32": self = .i32
        case "f32": self = .f32
        case "f64": self = .f64
        case "bool": self = .bool
        case "string": self = .string
        case "?string": self = .optionalString
        case "bytes": self = .bytes
        case "no-fields": self = .noFields
        default: return nil
        }
    }
}

enum PackedDecodeError: Error, CustomStringConvertible {
    case missingHeader
    case unknownOp(Int)
    case missingFields
    case truncatedPayload(declared: Int, available: Int)
    case opMismatch(expected: Int, found: UInt32)
    case outOfBounds(needed: Int, remaining: Int)
    case unknownField(String)
    case wrongType(String, PackedType)
    case countTooLarge(String, Int)
    case unconsumed(expected: Int, consumed: Int)
    case notTypedArray

    var description: String {
        switch self {
        case .missingHeader:
            return "packed view has no header"
        case .unknownOp(let op):
            return "op \(op) has no field table"
        case .missingFields:
            return "Null3DReplayBench.nativeFields is not readable"
        case .truncatedPayload(let declared, let available):
            return "op declares \(declared) payload words but the view holds \(available)"
        case .opMismatch(let expected, let found):
            return "the packed view names op \(found) but the call is op \(expected)"
        case .outOfBounds(let needed, let remaining):
            return "a field needs \(needed) words but \(remaining) remain"
        case .unknownField(let name):
            return "the field table has no entry for \(name)"
        case .wrongType(let name, let type):
            return "field \(name) has an unexpected type (\(type))"
        case .countTooLarge(let name, let value):
            return "field \(name) declares \(value) elements, past the payload"
        case .unconsumed(let expected, let consumed):
            return "the payload declares \(expected) words but the fields read \(consumed)"
        case .notTypedArray:
            return "the packed view is not a Uint32Array"
        }
    }
}

/// The field table that the bundle exports in `Null3DReplayBench.nativeFields`, keyed by op id.
/// Each op maps a field name to its packed type. The async aliases reuse their base op's table.
final class PackedSchema {
    private let tables: [Int: [String: PackedType]]
    private let aliases: [Int: Int]

    init(tables: [Int: [String: PackedType]], aliases: [Int: Int]) {
        self.tables = tables
        self.aliases = aliases
    }

    func table(for op: Int) -> [String: PackedType]? {
        if let base = aliases[op] { return tables[base] }
        return tables[op]
    }

    /// Reads the exported table from the bundle. Every field descriptor carries its type after the
    /// last colon; an entry that only names another op becomes an alias.
    static func load(context: JSContextRef) -> PackedSchema? {
        guard let global = JSContextGetGlobalObject(context),
              let benchValue = property(context, global, "Null3DReplayBench"),
              let bench = object(context, benchValue),
              let fieldsValue = property(context, bench, "nativeFields"),
              let fields = object(context, fieldsValue),
              let names = JSObjectCopyPropertyNames(context, fields) else {
            return nil
        }
        defer { JSPropertyNameArrayRelease(names) }

        var tables: [Int: [String: PackedType]] = [:]
        var aliases: [Int: Int] = [:]
        let count = JSPropertyNameArrayGetCount(names)
        for index in 0..<count {
            guard let key = JSPropertyNameArrayGetNameAtIndex(names, index),
                  let op = Int(string(key)) else { continue }
            guard let entryValue = JSObjectGetProperty(context, fields, key, nil),
                  let entry = object(context, entryValue),
                  let arrayValue = property(context, entry, "fields"),
                  let array = object(context, arrayValue) else { continue }
            let length = arrayLength(context, array)
            if length == 1, let first = JSObjectGetPropertyAtIndex(context, array, 0, nil) {
                let descriptor = string(context, first)
                if descriptor.hasPrefix("Same as op "),
                   let base = Int(descriptor.dropFirst("Same as op ".count)) {
                    aliases[op] = base
                    continue
                }
            }
            var types: [String: PackedType] = [:]
            for fieldIndex in 0..<max(0, length) {
                guard let value = JSObjectGetPropertyAtIndex(context, array, UInt32(fieldIndex), nil) else {
                    continue
                }
                let descriptor = string(context, value)
                guard let colon = descriptor.lastIndex(of: ":") else { continue }
                let name = String(descriptor[..<colon])
                let typeName = String(descriptor[descriptor.index(after: colon)...])
                if let type = PackedType(typeName) { types[name] = type }
            }
            tables[op] = types
        }
        return PackedSchema(tables: tables, aliases: aliases)
    }

    private static func property(_ context: JSContextRef, _ object: JSObjectRef, _ name: String) -> JSValueRef? {
        let atom = JSStringCreateWithUTF8CString(name)
        defer { JSStringRelease(atom) }
        return JSObjectGetProperty(context, object, atom, nil)
    }

    private static func object(_ context: JSContextRef, _ value: JSValueRef) -> JSObjectRef? {
        guard JSValueIsObject(context, value) else { return nil }
        return JSValueToObject(context, value, nil)
    }

    private static func arrayLength(_ context: JSContextRef, _ array: JSObjectRef) -> Int {
        guard let raw = property(context, array, "length") else { return 0 }
        let value = JSValueToNumber(context, raw, nil)
        guard value.isFinite, value > 0 else { return 0 }
        return Int(value)
    }

    private static func string(_ context: JSContextRef, _ value: JSValueRef) -> String {
        guard let jsString = JSValueToStringCopy(context, value, nil) else { return "" }
        defer { JSStringRelease(jsString) }
        return string(jsString)
    }

    private static func string(_ string: JSStringRef) -> String {
        var buffer = [CChar](repeating: 0, count: JSStringGetMaximumUTF8CStringSize(string))
        JSStringGetUTF8CString(string, &buffer, buffer.count)
        return String(cString: buffer)
    }
}

/// Walks one packed payload field by field. It verifies the op word first, reads only within the
/// declared payload, and fails when the fields do not consume exactly the declared words.
struct PackedDecoder {
    private let table: [String: PackedType]
    private let words: UnsafePointer<UInt32>
    private let limit: Int
    private(set) var at = 2
    private(set) var fields = 0
    private(set) var checksum: UInt32

    init(op: Int, words: UnsafePointer<UInt32>, wordCount: Int, schema: PackedSchema) throws {
        guard wordCount >= 2 else { throw PackedDecodeError.missingHeader }
        guard let table = schema.table(for: op) else { throw PackedDecodeError.unknownOp(op) }
        let payload = Int(words[1])
        guard payload >= 0, payload <= wordCount - 2 else {
            throw PackedDecodeError.truncatedPayload(declared: payload, available: wordCount - 2)
        }
        let found = words[0]
        guard Int(found) == op else {
            throw PackedDecodeError.opMismatch(expected: op, found: found)
        }
        self.table = table
        self.words = words
        self.limit = 2 + payload
        self.checksum = words[0] ^ words[1]
    }

    /// Reads every field for the op and returns the bytes consumed, including the two header words.
    mutating func decode(op: Int) throws -> Int {
        switch op {
        case 1: try createBuffer()
        case 2: try createTexture()
        case 3: try createSampler()
        case 4: try createBindGroup()
        case 5: try createBindGroupLayout()
        case 6: try createPipelineLayout()
        case 7: try createShaderModule()
        case 8, 9: try renderPipeline()
        case 10, 11: try computePipeline()
        case 12, 13, 24, 37, 50, 63: break
        case 20: _ = try count("commandBuffers.length")
        case 21: try writeBuffer()
        case 22: try writeTexture()
        case 23: try copyExternalImage()
        case 30: try beginRenderPass()
        case 31: try beginComputePass()
        case 32: try copyBufferToBuffer()
        case 33:
            try textureLocation("source")
            try bufferLocation("destination")
            try sizeFields()
        case 34:
            try textureLocation("source")
            try textureLocation("destination")
            try sizeFields()
        case 35:
            try bufferLocation("source")
            try textureLocation("destination")
            try sizeFields()
        case 36:
            _ = try scalar("buffer.size")
            _ = try scalar("buffer.usage")
            try string("buffer.label")
            _ = try scalar("offset")
            _ = try scalar("size")
        case 40, 60:
            try string("pipeline.label")
        case 41, 61:
            _ = try scalar("index")
            try string("bindGroup.label")
            let offsets = try count("offsetCount")
            _ = try scalar("start")
            try ensureElements(offsets, "offsetCount")
            for _ in 0..<offsets { _ = try scalar("offsets[]") }
        case 42:
            _ = try scalar("slot")
            _ = try scalar("buffer.size")
            _ = try scalar("buffer.usage")
            try string("buffer.label")
            _ = try scalar("offset")
            _ = try scalar("size")
        case 43:
            _ = try scalar("buffer.size")
            _ = try scalar("buffer.usage")
            try string("buffer.label")
            try string("format")
            _ = try scalar("offset")
            _ = try scalar("size")
        case 44:
            _ = try scalar("x")
            _ = try scalar("y")
            _ = try scalar("width")
            _ = try scalar("height")
            _ = try scalar("minDepth")
            _ = try scalar("maxDepth")
        case 45:
            _ = try scalar("x")
            _ = try scalar("y")
            _ = try scalar("width")
            _ = try scalar("height")
        case 46:
            _ = try scalar("vertexCount")
            _ = try scalar("instanceCount")
            _ = try scalar("firstVertex")
            _ = try scalar("firstInstance")
        case 47:
            _ = try scalar("indexCount")
            _ = try scalar("instanceCount")
            _ = try scalar("firstIndex")
            _ = try scalar("baseVertex")
            _ = try scalar("firstInstance")
        case 48:
            _ = try scalar("buffer.size")
            _ = try scalar("buffer.usage")
            try string("buffer.label")
            _ = try scalar("offset")
        case 49:
            let bundles = try count("bundles.length")
            try ensureElements(bundles, "bundles.length")
            for _ in 0..<bundles { try string("bundle[].label") }
        case 62:
            _ = try scalar("x")
            _ = try scalar("y")
            _ = try scalar("z")
        default:
            throw PackedDecodeError.unknownOp(op)
        }
        guard at == limit else {
            throw PackedDecodeError.unconsumed(expected: limit - 2, consumed: at - 2)
        }
        return at * 4
    }

    // MARK: - Primitive reads

    private func type(_ name: String) throws -> PackedType {
        guard let type = table[name] else { throw PackedDecodeError.unknownField(name) }
        return type
    }

    private mutating func takeWord() throws -> UInt32 {
        guard at < limit else {
            throw PackedDecodeError.outOfBounds(needed: 1, remaining: limit - at)
        }
        let word = words[at]
        at += 1
        checksum ^= word
        return word
    }

    private mutating func takeWords(_ count: Int) throws {
        guard count >= 0, count <= limit - at else {
            throw PackedDecodeError.outOfBounds(needed: count, remaining: limit - at)
        }
        for _ in 0..<count { _ = try takeWord() }
    }

    private mutating func scalar(_ name: String) throws -> UInt32 {
        switch try type(name) {
        case .u32, .i32, .f32, .bool:
            fields += 1
            return try takeWord()
        case .f64:
            fields += 1
            let low = try takeWord()
            let high = try takeWord()
            return low ^ high
        case .string, .optionalString, .bytes, .noFields:
            throw PackedDecodeError.wrongType(name, try type(name))
        }
    }

    private mutating func count(_ name: String) throws -> Int {
        return Int(try scalar(name))
    }

    /// An array element reads at least one word, so its count cannot exceed the words that remain.
    private func ensureElements(_ count: Int, _ name: String) throws {
        guard count >= 0, count <= limit - at else {
            throw PackedDecodeError.countTooLarge(name, count)
        }
    }

    private mutating func presence(_ name: String) throws -> Bool {
        guard try type(name) == .bool else { throw PackedDecodeError.wrongType(name, try type(name)) }
        return try scalar(name) != 0
    }

    private mutating func string(_ name: String) throws {
        switch try type(name) {
        case .string:
            fields += 2
            try takeWords(Int(try takeWord()))
        case .optionalString:
            fields += 1
            guard try takeWord() != 0 else { return }
            fields += 2
            try takeWords(Int(try takeWord()))
        default:
            throw PackedDecodeError.wrongType(name, try type(name))
        }
    }

    private mutating func sample(_ name: String) throws {
        guard try type(name) == .bytes else { throw PackedDecodeError.wrongType(name, try type(name)) }
        fields += 1
        try takeWords(Int(try takeWord()))
    }

    private mutating func noFields(_ name: String) throws {
        guard try type(name) == .noFields else { throw PackedDecodeError.wrongType(name, try type(name)) }
    }

    // MARK: - Ops

    private mutating func createBuffer() throws {
        _ = try scalar("size")
        _ = try scalar("usage")
        _ = try scalar("mappedAtCreation")
        try string("label")
    }

    private mutating func createTexture() throws {
        _ = try scalar("size[0]")
        _ = try scalar("size[1]")
        _ = try scalar("size[2]")
        try string("format")
        _ = try scalar("usage")
        _ = try scalar("sampleCount")
        _ = try scalar("mipLevelCount")
        try string("dimension")
        try string("textureBindingViewDimension")
        try string("label")
    }

    private mutating func createSampler() throws {
        try string("addressModeU")
        try string("addressModeV")
        try string("addressModeW")
        try string("magFilter")
        try string("minFilter")
        try string("mipmapFilter")
        _ = try scalar("lodMinClamp")
        _ = try scalar("lodMaxClamp")
        try string("compare")
        _ = try scalar("maxAnisotropy")
        try string("label")
    }

    private mutating func createBindGroup() throws {
        let entries = try count("entries.length")
        try ensureElements(entries, "entries.length")
        for _ in 0..<entries {
            _ = try scalar("entry[].binding")
            _ = try scalar("entry[].kind")
            _ = try scalar("entry[].offset")
            _ = try scalar("entry[].size")
            _ = try scalar("entry[].buffer.size")
            _ = try scalar("entry[].buffer.usage")
            try string("entry[].buffer.label")
            _ = try scalar("entry[].view.width")
            _ = try scalar("entry[].view.height")
            try string("entry[].view.format")
            _ = try scalar("entry[].view.sampleCount")
            try string("entry[].view.dimension")
            try string("entry[].view.label")
            try string("entry[].sampler.label")
        }
    }

    private mutating func createBindGroupLayout() throws {
        let entries = try count("entries.length")
        try ensureElements(entries, "entries.length")
        for _ in 0..<entries {
            _ = try scalar("entry[].binding")
            _ = try scalar("entry[].visibility")
            try string("entry[].buffer.type")
            try string("entry[].texture.sampleType")
            try string("entry[].texture.viewDimension")
            _ = try scalar("entry[].texture.multisampled")
            try string("entry[].sampler.type")
            try string("entry[].storageTexture.format")
            try string("entry[].storageTexture.access")
            try string("entry[].label")
        }
    }

    private mutating func createPipelineLayout() throws {
        _ = try count("bindGroupLayouts.length")
        _ = try count("pushConstantRanges.length")
        try string("label")
    }

    private mutating func createShaderModule() throws {
        try string("code")
        try string("label")
    }

    private mutating func renderPipeline() throws {
        try string("label")
        try noFields("layout")
        try string("vertex.entryPoint")
        let buffers = try count("vertex.buffers.length")
        try ensureElements(buffers, "vertex.buffers.length")
        for _ in 0..<buffers {
            _ = try scalar("buffer[].arrayStride")
            try string("buffer[].stepMode")
            let attributes = try count("buffer[].attributes.length")
            try ensureElements(attributes, "buffer[].attributes.length")
            for _ in 0..<attributes {
                try string("attribute[].format")
                _ = try scalar("attribute[].offset")
                _ = try scalar("attribute[].shaderLocation")
            }
        }
        if try presence("fragment.present") {
            try string("fragment.entryPoint")
            let targets = try count("fragment.targets.length")
            try ensureElements(targets, "fragment.targets.length")
            for _ in 0..<targets {
                try string("target[].format")
                _ = try scalar("target[].writeMask")
                if try presence("target[].blend.present") {
                    try string("blend.color.operation")
                    try string("blend.color.srcFactor")
                    try string("blend.color.dstFactor")
                    try string("blend.alpha.operation")
                    try string("blend.alpha.srcFactor")
                    try string("blend.alpha.dstFactor")
                }
            }
        }
        if try presence("primitive.present") {
            try string("primitive.topology")
            try string("primitive.cullMode")
            try string("primitive.frontFace")
            try string("primitive.stripIndexFormat")
        }
        if try presence("depthStencil.present") {
            try string("depthStencil.format")
            _ = try scalar("depthStencil.depthWriteEnabled")
            try string("depthStencil.depthCompare")
            _ = try scalar("depthStencil.depthBias")
            _ = try scalar("depthStencil.depthBiasSlopeScale")
            _ = try scalar("depthStencil.depthBiasClamp")
        }
        if try presence("multisample.present") {
            _ = try scalar("multisample.count")
            _ = try scalar("multisample.alphaToCoverageEnabled")
        }
    }

    private mutating func computePipeline() throws {
        try string("label")
        try noFields("layout")
        try string("compute.entryPoint")
        let constants = try count("compute.constants.length")
        try ensureElements(constants, "compute.constants.length")
        for _ in 0..<constants {
            try string("constant[].key")
            _ = try scalar("constant[].value")
        }
    }

    private mutating func writeBuffer() throws {
        _ = try scalar("buffer.size")
        _ = try scalar("buffer.usage")
        try string("buffer.label")
        _ = try scalar("bufferOffset")
        _ = try scalar("data.byteLength")
        _ = try scalar("dataOffset")
        _ = try scalar("size")
        try sample("data.sample")
    }

    private mutating func writeTexture() throws {
        _ = try scalar("destination.texture.width")
        _ = try scalar("destination.texture.height")
        _ = try scalar("destination.origin.x")
        _ = try scalar("destination.origin.y")
        _ = try scalar("destination.origin.z")
        _ = try scalar("destination.mipLevel")
        try string("destination.texture.format")
        try string("destination.texture.label")
        _ = try scalar("data.byteLength")
        _ = try scalar("layout.offset")
        _ = try scalar("layout.bytesPerRow")
        _ = try scalar("layout.rowsPerImage")
        _ = try scalar("size.width")
        _ = try scalar("size.height")
        _ = try scalar("size.depthOrArrayLayers")
        try sample("data.sample")
    }

    private mutating func copyExternalImage() throws {
        _ = try scalar("destination.texture.width")
        _ = try scalar("destination.texture.height")
        try string("destination.texture.format")
        _ = try scalar("destination.texture.sampleCount")
        try string("destination.texture.label")
        _ = try scalar("copySize.width")
        _ = try scalar("copySize.height")
        _ = try scalar("copySize.depthOrArrayLayers")
        _ = try presence("source.present")
    }

    private mutating func beginRenderPass() throws {
        let attachments = try count("colorAttachments.length")
        try ensureElements(attachments, "colorAttachments.length")
        for _ in 0..<attachments {
            _ = try scalar("attachment[].view.width")
            _ = try scalar("attachment[].view.height")
            try string("attachment[].view.format")
            _ = try scalar("attachment[].view.sampleCount")
            _ = try presence("attachment[].resolveTarget.present")
            try string("attachment[].loadOp")
            try string("attachment[].storeOp")
            _ = try scalar("attachment[].clearValue.r")
            _ = try scalar("attachment[].clearValue.g")
            _ = try scalar("attachment[].clearValue.b")
            _ = try scalar("attachment[].clearValue.a")
        }
        if try presence("depthStencilAttachment.present") {
            _ = try scalar("depth.view.width")
            _ = try scalar("depth.view.height")
            try string("depth.view.format")
            _ = try scalar("depth.view.sampleCount")
            try string("depth.depthLoadOp")
            try string("depth.depthStoreOp")
            _ = try scalar("depth.depthClearValue")
            try string("depth.stencilLoadOp")
            try string("depth.stencilStoreOp")
            _ = try scalar("depth.stencilClearValue")
        }
        if try presence("timestampWrites.present") {
            _ = try presence("timestampWrites.querySet.present")
            _ = try scalar("timestampWrites.beginningOfPassWriteIndex")
            _ = try scalar("timestampWrites.endOfPassWriteIndex")
        }
        try string("label")
        _ = try presence("occlusionQuerySet.present")
    }

    private mutating func beginComputePass() throws {
        if try presence("timestampWrites.present") {
            _ = try presence("timestampWrites.querySet.present")
            _ = try scalar("timestampWrites.beginningOfPassWriteIndex")
            _ = try scalar("timestampWrites.endOfPassWriteIndex")
        }
        try string("label")
    }

    private mutating func copyBufferToBuffer() throws {
        _ = try scalar("source.size")
        _ = try scalar("source.usage")
        try string("source.label")
        _ = try scalar("sourceOffset")
        _ = try scalar("destination.size")
        _ = try scalar("destination.usage")
        try string("destination.label")
        _ = try scalar("destinationOffset")
        _ = try scalar("size")
    }

    private mutating func textureLocation(_ prefix: String) throws {
        _ = try scalar("\(prefix).texture.width")
        _ = try scalar("\(prefix).texture.height")
        _ = try scalar("\(prefix).mipLevel")
        _ = try scalar("\(prefix).origin.x")
        _ = try scalar("\(prefix).origin.y")
        _ = try scalar("\(prefix).origin.z")
        try string("\(prefix).texture.format")
        try string("\(prefix).texture.label")
    }

    private mutating func bufferLocation(_ prefix: String) throws {
        _ = try scalar("\(prefix).buffer.size")
        _ = try scalar("\(prefix).buffer.usage")
        try string("\(prefix).buffer.label")
        _ = try scalar("\(prefix).offset")
        _ = try scalar("\(prefix).bytesPerRow")
        _ = try scalar("\(prefix).rowsPerImage")
    }

    private mutating func sizeFields() throws {
        _ = try scalar("size.width")
        _ = try scalar("size.height")
        _ = try scalar("size.depthOrArrayLayers")
    }
}

enum PackedHost {
    /// Decodes one packed call from the reused view and updates the host counters.
    static func decode(
        op: Int,
        view value: JSValueRef,
        context: JSContextRef,
        state: NativeBindingState
    ) throws -> Int {
        guard let object = JSValueToObject(context, value, nil) else {
            throw PackedDecodeError.notTypedArray
        }
        let type = JSValueGetTypedArrayType(context, value, nil)
        guard type != kJSTypedArrayTypeNone, type != kJSTypedArrayTypeArrayBuffer else {
            throw PackedDecodeError.notTypedArray
        }
        let byteLength = JSObjectGetTypedArrayByteLength(context, object, nil)
        guard byteLength >= 8, let raw = JSObjectGetTypedArrayBytesPtr(context, object, nil) else {
            throw PackedDecodeError.missingHeader
        }
        let wordCount = byteLength / 4
        let words = raw.assumingMemoryBound(to: UInt32.self)

        let schema: PackedSchema
        if let cached = state.packedSchema {
            schema = cached
        } else {
            guard let loaded = PackedSchema.load(context: context) else {
                throw PackedDecodeError.missingFields
            }
            state.packedSchema = loaded
            schema = loaded
        }

        var decoder = try PackedDecoder(op: op, words: words, wordCount: wordCount, schema: schema)
        let bytes = try decoder.decode(op: op)
        state.packed.calls += 1
        state.packed.fields += decoder.fields
        state.packed.words += decoder.at
        state.packed.bytes += bytes
        state.packed.checksum &+= UInt64(decoder.checksum)
        return bytes
    }
}
