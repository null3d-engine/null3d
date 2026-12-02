# H2 binding v2 schema

Status: interface for `nativeObjects` and `nativePacked`. The v1 `nativeHook` contract and its
numbers are unchanged. Version 1 of this schema, matching replay bundle behaviour at commit
`3b83250` and the workload described below.

## 1. Modes and hooks

| Mode | Hook | Call shape |
| --- | --- | --- |
| `nativeHook` (v1) | `globalThis.__h2NativeCall(op, a, b, c)` | Four integers, unchanged |
| `nativeObjects` | `globalThis.__h2NativeCallObject(op, ...args)` | The method's real arguments in their original positions, up to 8 |
| `nativePacked` | `globalThis.__h2NativeCallPacked(op, view)` | One `Uint32Array` over a shared buffer |

Rules for both v2 hooks:

- The call is synchronous on the evaluating thread. The host must not keep any `JSValue`, object
  reference or view after it returns.
- The return value is a number and feeds the harness sink. For v2, return the number of logical
  bytes the host read; the harness reports the sink as bytes read.
- The host reads the fields in the tables below. It must not skip fields or read a smaller set.
- `op` is the numeric id in `Null3DReplayBench.nativeOps` and in this note.

The object mode passes the real argument list. It does not pass wrappers, arrays of numbers or
reused objects. Examples: `createBuffer(descriptor)`, `writeBuffer(buffer, bufferOffset, data,
dataOffset, size)`, `setViewport(x, y, width, height, minDepth, maxDepth)`.

## 2. Resource shapes the host reads

The mock device gives these objects fields that the real WebGPU objects carry:

- Buffer: `size` (number), `usage` (number), `label` (string or undefined).
- Texture: `width`, `height`, `depthOrArrayLayers`, `sampleCount`, `mipLevelCount` (numbers),
  `format` (string), `usage` (number), `label` (string or undefined).
- Texture view (from `texture.createView`): `width`, `height`, `format`, `sampleCount`,
  `dimension`, `label`.
- Sampler: `label` only. The mock sampler has no other readable field.
- Pipeline: `label` only. The descriptor that made it carries the entry points and formats.
- Bind group: no readable fields. Its descriptor and entries carry the schema.

An undefined optional field is `undefined`. A boolean is `true` or `false`.

## 3. The ops

The steady frame issues 23 op ids. The setup issues the create ops. Every op in the replay's switch
is listed, including the ones the steady frame does not issue, so a host can implement the full
surface.

### Device: 1 to 13

| id | Method | Arguments (positions) | Fields the host reads | Strings |
| ---: | --- | --- | --- | --- |
| 1 | `createBuffer(descriptor)` | 0: descriptor | `size` u32, `usage` u32, `mappedAtCreation` bool, `label` | `label` |
| 2 | `createTexture(descriptor)` | 0: descriptor | `size[0]`, `size[1]`, `size[2]`, `format`, `usage`, `sampleCount`, `mipLevelCount`, `dimension`, `textureBindingViewDimension`, `label` | `format`, `dimension`, `textureBindingViewDimension`, `label` |
| 3 | `createSampler(descriptor)` | 0: descriptor | `addressModeU`, `addressModeV`, `addressModeW`, `magFilter`, `minFilter`, `mipmapFilter`, `lodMinClamp` f64, `lodMaxClamp` f64, `compare`, `maxAnisotropy`, `label` | all three address modes, three filters, `compare`, `label` |
| 4 | `createBindGroup(descriptor)` | 0: descriptor | `layout` (no fields), `entries.length`, and per entry: `binding`, resource kind, `offset`, `size`; buffer `size`, `usage`, `label`; view `width`, `height`, `format`, `sampleCount`, `dimension`, `label`; sampler `label` | buffer `label`, view `format`, `dimension`, `label`, sampler `label`. Every entry writes all three label slots; the slots that do not match the entry's kind carry presence 0. |
| 5 | `createBindGroupLayout(descriptor)` | 0: descriptor | `entries.length`, and per entry: `binding`, `visibility`, buffer `type`, texture `sampleType`, `viewDimension`, `multisampled`, sampler `type`, storage texture `format`, `access`, `label` | `type`, `sampleType`, `viewDimension`, `format`, `access`, `label` |
| 6 | `createPipelineLayout(descriptor)` | 0: descriptor | `bindGroupLayouts.length`, `pushConstantRanges.length`, `label` | `label` |
| 7 | `createShaderModule(descriptor)` | 0: descriptor | `code.length`, `code` bytes, `label` | `code`, `label` |
| 8 | `createRenderPipeline(descriptor)` | 0: descriptor | `label`, `layout` (no fields), `vertex.entryPoint`, `vertex.buffers.length`, per buffer `arrayStride`, `stepMode`, `attributes.length`, per attribute `format`, `offset`, `shaderLocation`; `fragment.entryPoint`, `fragment.targets.length`, per target `format`, `writeMask`, blend presence and its fields; `primitive.topology`, `cullMode`, `frontFace`, `stripIndexFormat`; `depthStencil.format`, `depthWriteEnabled`, `depthCompare`, `depthBias`, `depthBiasSlopeScale`, `depthBiasClamp`; `multisample.count`, `alphaToCoverageEnabled` | `label`, both entry points, attribute `format`, target `format`, `topology`, `cullMode`, `frontFace`, `stripIndexFormat`, depth `format`, `depthCompare` |
| 9 | `createRenderPipelineAsync(descriptor)` | 0: descriptor | Same as 8 | Same as 8 |
| 10 | `createComputePipeline(descriptor)` | 0: descriptor | `label`, `layout`, `compute.entryPoint`, `compute.constants` keys and number values | `label`, `compute.entryPoint`, constant keys |
| 11 | `createComputePipelineAsync(descriptor)` | 0: descriptor | Same as 10 | Same as 10 |
| 12 | `createCommandEncoder(descriptor?)` | none | No fields | None |
| 13 | `destroy()` | none | No fields | None |

### Queue: 20 to 24

| id | Method | Arguments (positions) | Fields the host reads | Strings |
| ---: | --- | --- | --- | --- |
| 20 | `submit(commandBuffers)` | 0: array | `length` | None |
| 21 | `writeBuffer(buffer, bufferOffset, data, dataOffset, size)` | 0 buffer, 1 number, 2 data, 3 number, 4 number | buffer `size`, `usage`, `label`; `bufferOffset`; `data.byteLength`; `dataOffset`; `size`; 64-byte sample of `data` at `dataOffset` | buffer `label` |
| 22 | `writeTexture(destination, data, dataLayout, size)` | 0 destination, 1 data, 2 layout, 3 size | destination texture `width`, `height`, `format`, `mipLevel`, origin `x`, `y`, `z`, `label`; `data.byteLength`; layout `offset`, `bytesPerRow`, `rowsPerImage`; size `width`, `height`, `depthOrArrayLayers`; 64-byte sample at layout `offset` | `format`, `label` |
| 23 | `copyExternalImageToTexture(source, destination, copySize)` | 0 source, 1 destination, 2 size | destination texture `width`, `height`, `format`, `sampleCount`, `label`; `copySize.width`, `height`, `depthOrArrayLayers`; source present | `format`, `label` |
| 24 | `onSubmittedWorkDone()` | none | No fields | None |

### Encoder: 30 to 37

| id | Method | Arguments (positions) | Fields the host reads | Strings |
| ---: | --- | --- | --- | --- |
| 30 | `beginRenderPass(descriptor)` | 0: descriptor | `colorAttachments.length`, per attachment: view `width`, `height`, `format`, `sampleCount`, resolve present, `loadOp`, `storeOp`, `clearValue.r/g/b/a` f64; `depthStencilAttachment` present, view fields, `depthLoadOp`, `depthStoreOp`, `depthClearValue` f64, `stencilLoadOp`, `stencilStoreOp`, `stencilClearValue`; `timestampWrites` present and its three numbers; `label`; `occlusionQuerySet` present | attachment `format`, `loadOp`, `storeOp`, depth ops, stencil ops, `label` |
| 31 | `beginComputePass(descriptor)` | 0: descriptor | `timestampWrites` present and its three numbers; `label` | `label` |
| 32 | `copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size)` | 0 buffer, 1 number, 2 buffer, 3 number, 4 number | both buffers' `size`, `usage`, `label`; both offsets; `size` | both labels |
| 33 | `copyTextureToBuffer(source, destination, size)` | 0 source, 1 destination, 2 size | source texture `width`, `height`, `format`, `mipLevel`, origin `x/y/z`, `label`; destination buffer `size`, `usage`, `offset`, `bytesPerRow`, `rowsPerImage`; size `width`, `height`, `depthOrArrayLayers` | source `format`, `label` |
| 34 | `copyTextureToTexture(source, destination, size)` | 0 source, 1 destination, 2 size | both texture locations as in 33; size as in 33 | both `format` and `label` |
| 35 | `copyBufferToTexture(source, destination, size)` | 0 source, 1 destination, 2 size | source buffer `size`, `usage`, `offset`, `bytesPerRow`, `rowsPerImage`; destination texture location as in 33; size as in 33 | destination `format`, `label` |
| 36 | `clearBuffer(buffer, offset, size)` | 0 buffer, 1 number, 2 number | buffer `size`, `usage`, `label`; `offset`; `size` | `label` |
| 37 | `finish()` | none | No fields | None |

### Render pass: 40 to 50

| id | Method | Arguments (positions) | Fields the host reads | Strings |
| ---: | --- | --- | --- | --- |
| 40 | `setPipeline(pipeline)` | 0: pipeline | `label` | `label` |
| 41 | `setBindGroup(index, bindGroup, offsets, start, count)` | 0 index, 1 group, 2 offsets, 3 start, 4 count | `index`, bind group `label`, `count`, `start`; the `count` words from `start` | `label` |
| 42 | `setVertexBuffer(slot, buffer, offset, size)` | 0 slot, 1 buffer, 2 offset, 3 size | `slot`; buffer `size`, `usage`, `label`; `offset`; `size` | `label` |
| 43 | `setIndexBuffer(buffer, format, offset, size)` | 0 buffer, 1 format, 2 offset, 3 size | buffer `size`, `usage`, `label`; `format`; `offset`; `size` | `format`, `label` |
| 44 | `setViewport(x, y, width, height, minDepth, maxDepth)` | 6 numbers | All six, `minDepth` and `maxDepth` f64 | None |
| 45 | `setScissorRect(x, y, width, height)` | 4 numbers | All four | None |
| 46 | `draw(vertexCount, instanceCount, firstVertex, firstInstance)` | 4 numbers | All four | None |
| 47 | `drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance)` | 5 numbers | All five, `baseVertex` signed | None |
| 48 | `drawIndexedIndirect(buffer, offset)` | 0 buffer, 1 number | buffer `size`, `usage`, `label`; `offset` | `label` |
| 49 | `executeBundles(bundles)` | 0: array | `length`; each bundle `label` | `label` |
| 50 | `endRenderPass()` | none | No fields | None |

### Compute pass: 60 to 63

| id | Method | Arguments (positions) | Fields the host reads | Strings |
| ---: | --- | --- | --- | --- |
| 60 | `setPipeline(pipeline)` | 0: pipeline | `label` | `label` |
| 61 | `setBindGroup(index, bindGroup, offsets, start, count)` | 0 index, 1 group, 2 offsets, 3 start, 4 count | Same as 41 | `label` |
| 62 | `dispatchWorkgroups(x, y, z)` | 3 numbers | All three | None |
| 63 | `endComputePass()` | none | No fields | None |

## 4. Strings to convert

| Where | Field | Typical values |
| --- | --- | --- |
| `createBuffer`, `createTexture`, `createSampler`, `createBindGroup`, `createShaderModule`, all pipelines and layouts | `label` | short labels, often undefined |
| `createTexture` | `format`, `dimension`, `textureBindingViewDimension` | `rgba8unorm`, `depth32float`, `2d`, `2d-array`, `cube`, `3d` |
| `createSampler` | `addressModeU/V/W`, `magFilter`, `minFilter`, `mipmapFilter`, `compare` | `clamp-to-edge`, `repeat`, `linear`, `nearest`, `less-equal` |
| `createRenderPipeline` | `vertex.entryPoint`, `fragment.entryPoint`, target `format`, `primitive.topology`, `cullMode`, `frontFace`, `stripIndexFormat`, `depthStencil.format`, `depthCompare` | `vs`, `fs`, `rgba8unorm`, `triangle-list`, `back`, `ccw` |
| `createComputePipeline` | `compute.entryPoint`, constant keys | `main`, `cull` |
| `createShaderModule` | `code` | large WGSL text |
| `beginRenderPass` | `loadOp`, `storeOp`, depth and stencil ops | `clear`, `load`, `store`, `discard` |
| `setIndexBuffer` | `format` | `uint16`, `uint32` |
| Buffer and view `label` | `label` | short labels |

The steady frame converts `loadOp`, `storeOp`, the index format and the labels the mock exposes.
The descriptor corpus adds labels, entry points, formats and a shader code string of varied lengths.

## 5. Packed layout (`nativePacked`)

One `Uint32Array` view over a shared buffer, reused for every call. The host must read synchronously.
The harness writes the op id into word 0 on every call. Its built-in reader rejects a view whose
word 0 names a different op, and the Node proof checks that a doctored word 0 is rejected.

| Word | Meaning |
| ---: | --- |
| 0 | op id |
| 1 | payload word count, including all fields after word 1 |
| 2.. | fields, in the order of the op's table |

Conventions:

- `u32` numbers take one word. Signed numbers are two's complement. Booleans are 0 or 1.
- `f32` values take one word as their IEEE-754 bits. `f64` values take two words, low word first,
  then high word, little-endian.
- A string takes one length word (UTF-16 code units) and then one word per code unit.
- An absent optional field takes one presence word, 0 for absent and 1 for present; present
  fields follow. An optional object that is absent takes only the 0 word.
- An array takes one count word and then its elements. An element's fields follow its own order.
- A data view takes its `byteLength`, its offset and size where the call has them, and a 64-byte
  sample. The sample is not a copy of the whole payload.

Fixed layouts for the common ops, from word 2:

| Op | Words |
| ---: | --- |
| 1 createBuffer | `size`, `usage`, `mapped`, `labelLen`, label units |
| 2 createTexture | `size0`, `size1`, `size2`, `formatLen`, format units, `usage`, `sampleCount`, `mipLevelCount`, `dimensionLen`, dimension units, `viewDimPresent`, `viewDimLen`, viewDim units, `labelPresent`, `labelLen`, label units |
| 3 createSampler | `addressU` string, `addressV` string, `addressW` string, `mag` string, `min` string, `mipmap` string, `lodMin` f64 (2), `lodMax` f64 (2), `comparePresent` + string, `maxAnisotropy`, `labelPresent` + string |
| 4 createBindGroup | `entryCount`, per entry: `binding`, `kind` (0 buffer, 1 texture, 2 sampler), `offset`, `size`, buffer `size`, buffer `usage`, buffer label (presence + string), view `width`, `height`, view format string, view `sampleCount`, view dimension string, view label (presence + string), sampler label (presence + string) |
| 20 submit | `count` |
| 21 writeBuffer | buffer `size`, buffer `usage`, buffer label (presence + string), `bufferOffset`, `dataByteLength`, `dataOffset`, `size`, sample length, sample words |
| 22 writeTexture | destination `width`, `height`, origin `x`, `y`, `z`, `mipLevel`, format string, label (presence + string), `dataByteLength`, layout `offset`, `bytesPerRow`, `rowsPerImage`, size `width`, `height`, `depthOrArrayLayers`, sample length, sample words |
| 30 beginRenderPass | `colorCount`, per attachment: view `width`, `height`, format string, `sampleCount`, `resolvePresent`, `loadOp` string, `storeOp` string, `clearR` f64 (2), `clearG` f64 (2), `clearB` f64 (2), `clearA` f64 (2); `depthPresent`, depth view fields, `depthLoadOp` string, `depthStoreOp` string, `depthClear` f64 (2), stencil presence and fields; `timestampPresent` + three numbers; `labelPresent` + string; `occlusionPresent` |
| 31 beginComputePass | `timestampPresent` + three numbers, `labelPresent` + string |
| 32 copyBufferToBuffer | source `size`, `usage`, label (presence + string), `sourceOffset`, destination `size`, `usage`, label, `destinationOffset`, `size` |
| 33 copyTextureToBuffer | source texture width, height, mipLevel, origin x/y/z, format string, label; destination buffer size, usage, label, offset, bytesPerRow, rowsPerImage; size width, height, depth |
| 41 setBindGroup | `index`, group label (presence + string), `offsetCount`, `start`, offsets words |
| 42 setVertexBuffer | `slot`, buffer `size`, `usage`, label, `offset`, `size` |
| 43 setIndexBuffer | buffer `size`, `usage`, label, `formatLen`, format units, `offset`, `size` |
| 44 setViewport | `x`, `y`, `width`, `height` (u32 or f32 as the call passes them), `minDepth` f64 (2), `maxDepth` f64 (2) |
| 45 setScissorRect | `x`, `y`, `width`, `height` |
| 46 draw | four numbers |
| 47 drawIndexed | five numbers, `baseVertex` signed |
| 48 drawIndexedIndirect | buffer `size`, `usage`, label, `offset` |
| 49 executeBundles | `count`, per bundle label (presence + string) |
| 60, 61, 62 | pipeline label; bind group as 41; three dispatch numbers |
| 12, 13, 24, 37, 50, 63 | no fields; payload count 0 |

The packed mode never allocates a new view. It writes the header and fields into the same buffer
for each call and passes the same `Uint32Array`. The host reads word 1 and only that many words.

## 6. Read ledger and expected totals

Per op, the host increments a counter for each field it reads, including one per array element
field and one per string code unit or one per string (choose one convention and keep it; the
schema uses one per field, with a string counted once plus its length word). The harness computes
the expected count from the same op tables and reports both.

The steady frame:

| Figure | Value | Basis |
| --- | ---: | --- |
| Hook calls | 1,455 | Every hooked mock GPU method call, measured |
| Bind group entries | 114 | 6 groups x 19 entries |
| Upload bytes | 171,940 | Backend upload counter |
| Top-level descriptor calls | 16 | 6 createBindGroup, 5 beginRenderPass, 2 beginComputePass, 2 writeTexture, 1 copyTextureToBuffer |
| Descriptor objects passed | 32 | The 16 calls plus 5 color attachments, 5 depth attachments, 2 writeTexture layouts, 2 writeTexture sizes, 1 copy source, 1 copy destination, 1 copy size |
| Strings in the steady frame | 5 passes x (loadOp, storeOp) + 6 index formats + exposed labels | Converted by the host |
| Packed transfer | 54,876 bytes | Measured per frame in Node; headers plus payload by the layout above |

The setup list makes 41 descriptor-bearing create calls after the three leading render-pipeline
builds: 20 buffers, 14 textures, 3 samplers, 3 bind groups and 1 compute pipeline. The three
render pipelines are built by the harness's prepare step before them. The corpus below adds the
remaining descriptor shapes and strings.

The per-method call sum must equal 1,455. The per-op counts are in
`bench/native-h2/replay/workload.json` and in the result's `gpuCallsPerFrame`.

## 7. Descriptor corpus

A separate repeat set, in the same v2 bundle, reported separately and labelled cold and warm. 257
calls per pass:

- 64 `createTexture` calls with formats `rgba8unorm`, `rgba8unorm-srgb`, `rgba16float`,
  `rg32float`, `depth24plus`, `depth32float`, `r32uint`, `rgba32float`; sizes from 1 to 2048; mip
  and sample counts 1, 2, 4, 8; labels of lengths 0, 8, 32 and 64.
- 64 `createBindGroup` calls with 0, 1, 4, 8, 19 and 32 entries, and buffer, texture and sampler
  resources in varied positions.
- 32 `beginRenderPass` calls with 0, 1 and 2 color attachments, depth present and absent, each
  load/store op, clear values, timestamp writes present and absent, and labels.
- 32 `createRenderPipeline` calls with vertex and fragment entry points, target formats, vertex
  buffer attributes, depth states and labels of varied lengths.
- 1 `createShaderModule` call with a realistic scene-material WGSL string of about 1 KB and a label.
- 32 `writeBuffer` calls with varied sizes and offsets, using reused data buffers.
- 32 numeric calls with varied counts, viewports and dispatch sizes.

Descriptors and arrays are fresh every pass; resource objects (buffers, views, samplers) and the
`writeBuffer` data buffers are reused. Cold is the first timed pass of a mode in the process. The
packed cold pass follows the object pass, so its descriptor construction is warm and only its pack
and read path is cold. The frame keeps its reused pass descriptors, so both reuse patterns are
measured.

## 8. Checks

- `nativeCallsPerFrame` equals 1,455 in every mode.
- The per-method sum equals 1,455.
- `skippedDrawsPerFrame` is 0 and `drawCallsPerFrame` is 614.
- The sink is non-zero in each v2 mode and equals the bytes read the host returned.
- `nativePacked` payload sizes match the proxy's computed bytes for every op.
- The packed view's word 0 equals the op argument on every call, and a doctored word 0 is rejected.
- The corpus reports its own call count, field count and bytes.
- The modes run in a fixed order (`js`, `nativeHook`, `nativeObjects`, `nativePacked`) in one
  process. This bundle does not alternate the order, so cross-mode figures are not paired deltas.

## 9. Outside v2

- Buffer `mapAsync`, `getMappedRange` and `unmap` are not hooked, as in v1.
- The batched command buffer is a separate architecture and is not a fourth mode.
- The real binding's validation, GPU resource creation, submission and GPU time.
- The scene update and its core calls, which the scene benchmark covers separately.
