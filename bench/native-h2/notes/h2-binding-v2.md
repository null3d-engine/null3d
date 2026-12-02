# H2 binding v2: interface and Node proof

This note states the interface a native host implements for the two descriptor-consuming replay
modes, the bundle that carries it, the Node results, and the points where the implementation
deviates from `h2-binding-schema.md` or needs a host's care.

Bundle: `bench/native-h2/replay/replay-bench.js`, 652,067 bytes, SHA-256
`798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2`. It is a classic IIFE with no
dynamic import, no `import.meta` and no Node globals. The v1 `js` and `nativeHook` paths keep their
previous code and figures.

## 1. What a host implements

The host installs these functions on the global object before it calls the bundle.

| Mode | Hook | Call |
| --- | --- | --- |
| `nativeObjects` | `globalThis.__h2NativeCallObject` | `(op, ...args)` with the method's real arguments, in their original positions, up to 8 |
| `nativePacked` | `globalThis.__h2NativeCallPacked` | `(op, view)` with one reused `Uint32Array` over one shared buffer |

Rules:

- The call is synchronous. The host must not keep a `JSValue`, an object reference or the view
  after it returns.
- The return value is a number and is the logical bytes the host read. The harness adds it to the
  sink. The mode reports the sink as bytes per frame.
- The host reads the fields in the schema's section 3 tables, in the order the bundle exports in
  `Null3DReplayBench.nativeFields`. It must not skip a field.
- `op` is in `Null3DReplayBench.nativeOps`. The ids group as device 1 to 13, queue 20 to 24,
  encoder 30 to 37, render pass 40 to 50 and compute pass 60 to 63.
- The packed layout is section 5 of `h2-binding-schema.md`: word 0 is the op, word 1 the payload
  word count, then the op's fields in order. One reused view serves every call; the host reads word
  1 and only that many further words. The harness writes word 0 on every call, and its built-in
  reader fails when word 0 does not equal the op argument. `verifyPackedContract()` runs that check
  and a doctored-word-0 check; the Node proof asserts both.
- The bundle exports the op ids and field tables so a host can build against them:

```js
const bench = globalThis.Null3DReplayBench;
bench.nativeOps.createTexture; // 2
bench.nativeFields[2].fields; // the ordered field list
```

Ops 9, 11 and 61 carry the full field lists of ops 8, 10 and 41, so a host can build from every
entry without special-casing an alias.

The object mode passes the real argument objects, not wrappers. Examples:
`createBuffer(descriptor)`, `writeBuffer(buffer, bufferOffset, data, dataOffset, size)`,
`setViewport(x, y, width, height, minDepth, maxDepth)`. The packed mode is the only caller of
`__h2NativeCallPacked`; the harness builds the view contents.

When no v2 hook is installed, the bundle uses a JavaScript reader that reads every field. The result
says `nativeHost: "javascript"`; an installed host gives `"external"`. The steady-frame result also
carries `nativeBytesPerFrame` and `nativeFieldCount`. An external object host reports a field count
of 0, because the bundle does not see which fields the host read; the packed mode counts fields
while it builds the payload.

`runModes` and `runModesJSON` run `js`, `nativeHook`, `nativeObjects` and `nativePacked`, then the
corpus. They still require `globalThis.__h2NativeCall` for the v1 mode. Run a single mode with
`run({ mode: "nativeObjects" })` or `run({ mode: "nativePacked" })`.

## 2. Node proof

Host: Apple M5 Max, Darwin `25.6.0`, Node 22.19.0. Bundle `798e3d93`. One process per runtime and
mode, started 3 times; the lowest median is recorded. Each process runs 30 warm-up frames, 300
measured frames and 3 repeats. Figures are milliseconds per frame.

| Runtime | Mode | Median | p95 | Mean | Hook calls | Fields | Bytes/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 JIT | `js` | 0.017 | 0.102 | 0.030 | 0 | - | - |
| V8 JIT | `nativeHook` | 0.020 | 0.100 | 0.033 | 1,455 | - | - |
| V8 JIT | `nativeObjects` | 0.133 | 0.182 | 0.150 | 1,455 | 9,647 | 40,898 |
| V8 JIT | `nativePacked` | 0.251 | 0.273 | 0.245 | 1,455 | 9,647 | 54,876 |
| `--jitless` | `js` | 0.343 | 0.358 | 0.344 | 0 | - | - |
| `--jitless` | `nativeHook` | 0.425 | 0.454 | 0.430 | 1,455 | - | - |
| `--jitless` | `nativeObjects` | 1.598 | 1.662 | 1.604 | 1,455 | 9,647 | 40,898 |
| `--jitless` | `nativePacked` | 3.219 | 3.296 | 3.221 | 1,455 | 9,647 | 54,876 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws and a per-method call sum of 1,455.
The v2 sinks are non-zero and equal the bytes read: 12,269,400 for `nativeObjects` and 16,462,800
for `nativePacked` over the 300 measured frames of the last repeat.

The v1 figures did not move. The `js` median is the frozen 0.017 and `nativeHook` fires 1,455
calls; a direct old/new comparison on this host gave the same figure. The v2 modes add no branch to
the `js` and `nativeHook` method paths: they wrap the mock objects in a proxy only when a v2 mode is
active.

The v2 figures include the bundle's JavaScript reader and the proxy. They prove the interface, the
counters and the data volume. They do not measure a native host's conversion.

## 3. Descriptor corpus

The corpus is a separate repeat set in the same bundle. Each pass makes 257 calls. Descriptors and
arrays are fresh every pass; resource objects and the write data buffers are reused.

| Group | Calls |
| --- | ---: |
| `createTexture` | 64 |
| `createBindGroup` | 64 |
| `beginRenderPass` | 32 |
| `createRenderPipeline` | 32 |
| `createShaderModule` | 1 |
| `writeBuffer` | 32 |
| Numeric (viewport, scissor, draw, drawIndexed, dispatch, indirect) | 32 |

Each pass reads 15,839 fields and transfers 96,226 logical bytes in object mode and 140,196 in
packed mode. The packed figure is larger because one UTF-16 code unit takes one 32-bit word. The
shader module carries a realistic scene-material WGSL string of about 1 KB.

| Runtime | Mode | Cold | Warm median | Warm p95 | Warm samples |
| --- | --- | ---: | ---: | ---: | ---: |
| V8 JIT | `nativeObjects` | 2.301 | 0.298 | 0.493 | 20 |
| V8 JIT | `nativePacked` | 1.751 | 0.541 | 0.729 | 20 |
| `--jitless` | `nativeObjects` | 2.364 | 1.131 | 1.169 | 20 |
| `--jitless` | `nativePacked` | 4.224 | 4.087 | 4.178 | 20 |

Cold is the first timed pass of a mode in this process. The packed pass runs after the object pass,
so its descriptor construction is warm and only its pack and read path is cold. Warm is the median
of the next 20 passes. Each pass includes building fresh descriptors; resource objects and the
write data buffers are reused. The corpus measures descriptor allocation and polymorphic shape cost
as well as the hook.

## 4. Deviations and risks

- **`vertex.constants` is not in the schema.** The engine's render-pipeline descriptor carries
  `vertex.constants`, an object of string keys to numbers for integer-attribute scaling. Schema
  section 3 does not list it, so neither v2 mode reads it. A host that needs it must add it to the
  schema and the packed layout before it relies on the pipeline path.
- **`premultipliedAlpha` is not read.** The engine's write-texture destination object also carries
  `premultipliedAlpha`. The schema does not list it; the packed mode writes the listed destination
  fields only.
- **Layout entries carry more than the schema reads.** The engine can pass `minBindingSize` on a
  buffer layout entry and `hasDynamicOffset` on a group entry. The replay workload does not call
  `createBindGroupLayout`, so the Node corpus does not exercise these, but the host surface should
  decide whether to add them.
- **Absent optional values use one presence word.** This follows schema section 5. For a string,
  presence is a word, then the length word, then one word per code unit. The object mode reads the
  property and counts its logical UTF-16 size, so object and packed sinks are not equal; each sink
  equals its own mode's bytes read.
- **A clear value can be absent.** When a color attachment loads, the engine leaves `clearValue`
  undefined. The v2 walk still encodes the four `f64` parts, reading zeros. A host must treat that
  case as zero.
- **The timestamp block is three numbers.** The schema says three numbers and does not name them.
  The walk encodes the query-set presence as one number, then the beginning and end write indices.
- **A bind group's buffer `size` can be absent**, meaning the rest of the buffer. The walk encodes
  zero.
- **`setBindGroup` offset count.** The packed layout encodes the dynamic offset count (the fifth
  argument), the start, then that many words from the offsets array. Object mode reads the same
  count argument; it does not read the offsets array length.
- **Bind-group label slots.** Every entry writes the buffer label, view label and sampler label
  slots. The two slots that do not match the entry's kind carry presence 0. The schema's three
  names are the three slots, not conditional variants.
- **`setVertexBuffer` and `setIndexBuffer` can omit `size`.** The walk encodes zero and the host
  reads it as the rest of the buffer.
- **The v2 instrumentation is a proxy.** The descriptor modes wrap the mock device, encoder, passes
  and queue so the hook sees the real arguments. The proxy cost is inside the v2 figures and
  outside `js` and `nativeHook`.
- **Mode order is fixed and the process is shared.** A device launch runs the four modes in a fixed
  order (`js`, `nativeHook`, `nativeObjects`, `nativePacked`) in one process. The Node orchestrator
  runs each mode in its own process but in a fixed order. Later modes benefit from warm interpreter
  and inline caches. The per-repeat medians are not paired same-process deltas, and differences
  between modes must not be read as interface costs.
- **The corpus calls the hooks directly.** It builds the same descriptor shapes and runs the same
  field walk, but it does not drive the engine replay or the mock device. Its counters are its own
  and never enter a frame total.
- **The Node packed reader is not independent.** It shares the packer's field walk, so a symmetric
  encoding mistake would pass both. The Android host is an independent decoder; its matching sink
  and field count are the cross-check. The Node packed times are JavaScript pack-and-read figures,
  not a native read rate.
- **The replay still omits the map and unmap calls.** As in v1, `mapAsync`, `getMappedRange`,
  `unmap` and `createView` are not hooked, so 1,455 is the hooked device, queue, encoder and pass
  surface, not every JavaScript-to-native call in a frame.
- **The JavaScript host is not a native host.** The Node figures bound the data volume and prove
  the interface. They are not a conversion-rate estimate for the iOS or Android binding.

## 5. Verification

The Node results are in `bench/native-h2/replay/results-node-v2.json`. The frozen v1 results in
`results-node.json` were not touched. The checks in `run-node-v2.ts` fail the run when a mode
reports the wrong command count, draw count, skipped count, hook-call count or per-method call sum.
For object mode the sink must equal 40,898 bytes times the measured frame count and the field count
must be 9,647; for packed mode the sink must equal 54,876 bytes times the frame count and the field
count must be 9,647. The built-in packed reader also fails when a call's fields do not consume
exactly the payload `view[1]` declares, and when word 0 does not equal the op argument.
`verifyPackedContract()` checks that a clean header is accepted and a doctored word 0 is rejected;
the orchestrator asserts both for both runtimes and records them under `checks.packedContract`.

## 6. Host alignment

This section states the conventions the bundle uses, so a host can match them exactly.

### Field counts

The walk adds one field for each scalar it reads: `u32`, `i32`, `f32`, boolean, optional presence
word, array count word, record count word and derived scalar. An `f64` field adds one, not two.

- A present string adds two: one for the string field and one for its length word. The code-unit
  count does not change the field count.
- An absent optional string adds one, the presence word.
- A data sample adds one. Its length word and sample words are not counted one by one.
- A container with no fields, such as a render pipeline's `layout`, adds nothing.
- An array adds one for its count word, then the fields of each element.

The harness has no separate expected-count key. `nativeFieldCount` is the count its own walk adds:
the JavaScript object reader while it reads, or the packer while it packs. With an external object
host it is 0 because the bundle cannot see that host's reads. The host's counter should match the
same walk; on the steady frame that is 9,647.

### Return values

The harness sums each hook's return value into the sink and requires the sink to be non-zero. It
does not compare the sink to a constant.

- Object mode: the logical bytes read. The built-in reader counts four bytes per scalar, eight per
  `f64`, four plus two per UTF-16 code unit for a string, four for an absent optional string, and
  four plus four per sample word for a data sample. It has no header.
- Packed mode: `(payloadWords + 2) * 4`, including the op and count words. The built-in reader
  returns this value and checks that the walk consumed exactly `2 + view[1]` words.
- The Node reference sinks per frame are 40,898 for object mode and 54,876 for packed mode.

### Packed conventions

Word 0 is the op. Word 1 is the payload word count, all words after word 1. Then the op's fields.
The packer writes word 0 from the op argument on every call; the built-in reader rejects a view
whose word 0 names a different op.

- `u32` and boolean take one word; boolean is 0 or 1.
- `i32` takes one word in two's complement.
- `f32` takes one word of IEEE-754 bits.
- `f64` takes two words, low word first, then high word.
- A string takes its length in UTF-16 code units, then one word per code unit.
- An optional string takes a presence word; if present, the length and units follow. An absent one
  is the single 0 word.
- An optional object takes a presence word; absent objects take only that word.
- An array takes a count word, then its elements in order.
- A data sample takes a word count, then that many words. The sample covers up to 64 bytes from the
  given offset, little-endian, with the last word zero-padded; the count is in 4-byte words, not
  bytes.

### Packed encodings for ops not in schema section 5

`?` marks an optional string or object with its presence word.

Op 5 `createBindGroupLayout`:
`entries count`, then per entry `binding u32`, `visibility u32`, `buffer.type str`,
`texture.sampleType str`, `texture.viewDimension str`, `texture.multisampled bool`,
`sampler.type str`, `storageTexture.format str`, `storageTexture.access str`, `label ?str`.
There is no kind word; an absent sub-object gives an empty string or false.

Op 6 `createPipelineLayout`: `bindGroupLayouts count`, `pushConstantRanges count`, `label ?str`.

Op 7 `createShaderModule`: `code str`, `label ?str`.

Ops 8 and 9 `createRenderPipeline` and its async form:

1. `label ?str`.
2. `layout` has no fields and writes nothing.
3. `vertex.entryPoint ?str`.
4. `vertex.buffers count`; per buffer `arrayStride u32`, `stepMode str`, `attributes count`; per
   attribute `format str`, `offset u32`, `shaderLocation u32`.
5. `fragment ?`; if present `entryPoint ?str`, `targets count`; per target `format str`,
   `writeMask u32`, `blend ?`; if blend is present `color.operation ?str`, `color.srcFactor str`,
   `color.dstFactor str`, `alpha.operation ?str`, `alpha.srcFactor str`, `alpha.dstFactor str`.
6. `primitive ?`; if present `topology str`, `cullMode ?str`, `frontFace str`,
   `stripIndexFormat ?str`.
7. `depthStencil ?`; if present `format str`, `depthWriteEnabled bool`, `depthCompare ?str`,
   `depthBias i32`, `depthBiasSlopeScale f32`, `depthBiasClamp f32`.
8. `multisample ?`; if present `count u32`, `alphaToCoverageEnabled bool`.

`vertex` has no presence word; the engine always sets it. `vertex.constants` is not encoded.

Ops 10 and 11 `createComputePipeline` and its async form: `label ?str`, `layout` has no fields,
`compute.entryPoint ?str`, `compute.constants count`, then per key `key str`, `value f64` in the
object's key order.

Op 23 `copyExternalImageToTexture`: `destination.texture.width u32`, `height u32`, `format str`,
`sampleCount u32`, `label ?str`, `copySize.width u32`, `height u32`, `depthOrArrayLayers u32`,
`source present`.

Op 30 `beginRenderPass`:

1. `colorAttachments count`; per attachment `view.width u32`, `view.height u32`, `view.format str`,
   `view.sampleCount u32`, `resolveTarget present`, `loadOp str`, `storeOp str`, then four `f64`
   clear parts `r`, `g`, `b`, `a`.
2. `depthStencilAttachment ?`; if present `view.width u32`, `view.height u32`, `view.format str`,
   `view.sampleCount u32`, `depthLoadOp str`, `depthStoreOp str`, `depthClearValue f64`,
   `stencilLoadOp ?str`, `stencilStoreOp ?str`, `stencilClearValue u32`.
3. `timestampWrites ?`; if present `querySet present`, `beginningOfPassWriteIndex u32`,
   `endOfPassWriteIndex u32`.
4. `label ?str`.
5. `occlusionQuerySet present`.

There is no stencil-object presence word; the two stencil ops are optional strings and the stencil
clear value is always a `u32`. An absent `clearValue` still writes four zero `f64` parts.

Op 33 `copyTextureToBuffer`: source texture location `width u32`, `height u32`, `mipLevel u32`,
`origin.x u32`, `origin.y u32`, `origin.z u32`, `format str`, `label ?str`; destination buffer
location `buffer.size u32`, `buffer.usage u32`, `buffer.label ?str`, `offset u32`,
`bytesPerRow u32`, `rowsPerImage u32`; size `width u32`, `height u32`, `depthOrArrayLayers u32`.

Op 34 `copyTextureToTexture`: the same source texture location, the same destination texture
location, then the three size words.

Op 35 `copyBufferToTexture`: source buffer location `buffer.size u32`, `buffer.usage u32`,
`buffer.label ?str`, `offset u32`, `bytesPerRow u32`, `rowsPerImage u32`; then the destination
texture location as in op 33; then the three size words.

Op 36 `clearBuffer`: `buffer.size u32`, `buffer.usage u32`, `buffer.label ?str`, `offset u32`,
`size u32`.

Op 49 `executeBundles`: `bundles count`, then per bundle `label ?str`.

### Result keys

A `RunResult` keeps every v1 key and adds `mode`, `nativeHost` (`external` or `javascript`; absent
for `js`), `nativeBytesPerFrame` and `nativeFieldCount`. The v2 modes also carry the existing
`nativeCallsPerFrame` and `nativeCallSink`. There is no `nativeFieldsPerFrame`,
`nativeExpectedFieldsPerFrame` or `nativeFieldsTotal`.

`runModesJSON` returns the keys `js`, `nativeHook`, `nativeObjects`, `nativePacked` and `corpus`.
The corpus has this shape:

```json
{
  "callsPerPass": 257,
  "passes": 20,
  "object": {
    "cold": { "calls": 257, "fields": 15839, "bytes": 96226, "ms": 2.301 },
    "warm": { "calls": 257, "fields": 15839, "bytes": 96226,
              "medianMs": 0.298, "p95Ms": 0.493, "samples": 20 }
  },
  "packed": { "cold": { "...": 0 }, "warm": { "...": 0 } }
}
```

### Object-mode resource objects

Bind group entry kind is detected as: `resource.buffer` present means a buffer; otherwise
`resource.width` or `resource.__view` means a texture view; otherwise a sampler. The v2 mock gives
buffers `size`, `usage`, `label`; textures `width`, `height`, `depthOrArrayLayers`, `sampleCount`,
`mipLevelCount`, `format`, `usage`, `label`; views `width`, `height`, `format`, `sampleCount`,
`dimension`, `label` and `__view`; samplers and pipelines `label`; bind groups nothing.

The packed hook receives the same `Uint32Array` for every call of a run, including setup, warm-up
and measured frames. Word 0 is the op and word 1 the payload count.
