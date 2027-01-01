# Driver bug reports

Faults of GPU drivers and browsers that the engine works around, written up to report upstream. Each report names the device, the driver and the browser, and gives the smallest known case. It also says where the engine's workaround and evidence are. [Browser faults](implementation-notes.md#browser-faults) holds the full story of each.

## WebKit on iOS and iPadOS: Creek at Low and Medium wedges WebGPU after its first frame

Status: not reported yet. The fault is in WebKit's WebGPU path on iOS and iPadOS. A capture of the frame on the device is still owed before a report goes upstream, and no engine change is made first.

- Devices: iPhone 17 in Safari 26.1 on iOS 26, and iPad Pro 13 2025 in Safari 26.6.1 on iPadOS 26, both in BrowserStack's device cloud.
- Seen in: Creek, `examples/showcase/creek/sketch.ts`, at the Low and Medium presets, at commit `5aea95fd1`. The task branch `feat/m3-v1-creek-webgpu-bisect` holds the diagnostic switches that the bisect used.
- What happens: the first frame draws. The page's thread then stops. Its own 12 second timer never fires, and WebDriver's script calls time out. Safari reloads the tab 15 to 26 seconds after the first frame.
- What runs: the same page and scene at Low in Safari 26 on macOS. Its WebKit draws the scene and posts 719 page frames in 12 seconds. Chrome 155 on macOS draws it too, with the engine's measurement on. The forest demo draws at every preset on the iPad's WebGPU. Creek at Low on WebGL2 draws 30 frames a second on the iPad. Creek at **High** on the iPad's WebGPU runs, with 720 page frames in 12 seconds.

The bisect ran eleven sessions on the iPad Pro 13, one per pass. Each page fixed the preset and the GPU path, turned the measurement and the overlay off, and counted its own frame callbacks for 12 seconds. A pass whose page posted that count kept its thread free. A pass whose page posted no count, and whose tab reloaded, wedged it.

| Pass | Page | Result |
| --- | --- | --- |
| 1 | Low, no measure, no overlay | Wedged |
| 2 | High, the same | Ran |
| 3 | Medium, the same | Wedged |
| 4 | Low, the reflection drawn in every frame | Wedged |
| 5 | Low, the reflection every frame at the whole render size | Wedged |
| 6 | Low, without the water | Wedged |
| 7 | Low, without the grass | Wedged |
| 8 | Low, with the sky, the environment light, the shadows and the bloom off | Wedged |
| 9 | Low, in compatibility mode | Wedged |
| 10 | Low, without the engine's mobile texture copies | Wedged |
| 11 | Low, in Safari on a Mac | Ran |

What the bisect shows:

- The measurement, the stats overlay, the GPU timings and the page's heap walk are not the cause. Pass 1 ran with none of them.
- The water's reflection is not the cause: not its cadence (pass 4), not its target's size (pass 5), and not the water itself (pass 6).
- The grass is not the cause (pass 7). Neither are the sky, the environment light, the shadows or the bloom (pass 8).
- The mobile path that keeps CPU copies of textures is not the cause (pass 10).
- The fault follows the preset. Low and Medium wedge. High runs the same scene with more content and the reflection in every frame.
- Compatibility mode wedges too (pass 9). So the fault is not a feature of core WebGPU alone.
- The same page and engine run in WebKit on macOS (pass 11) and in Chromium. So the fault is WebKit on iOS and iPadOS, not WebKit in general and not the scene's data as another engine sees it.

Where it blocks: the page's own main thread. Its timer never fires, and the engine's JavaScript there is idle while the render worker keeps drawing. So the block is a wait in WebKit's presentation path for the GPU, not a wait in the engine's code. Whether the engine's GPU work is malformed in a way that only Apple's iOS driver mishandles is not known.

Still owed: a capture of the frame on the device. BrowserStack does not offer one, because WebKit's WebGPU inspector needs a Mac with Safari's Develop menu over a cable.

Workaround: none. The [vegetation measurements](tested-devices.md#vegetation-on-the-five-cloud-devices) report Creek on WebGL2 on Apple devices, and they name the WebGPU rows that this fault keeps from running.

The texture budget is not the mechanism. Creek at Low holds 120.6 MiB of GPU textures on the iPad, against Low's 256 MiB. So Low never fills its budget and never drops a mip level. The budget setting follows the preset only because every quality setting does. The 1024 and 2048 texel shadow map is the one such setting with a plausible mechanism, and pass 8 already excludes it. What remains in the engine is a short list of settings that change with the preset and have no named mechanism.

Compatibility mode wedges too, so the fault is not in a core WebGPU feature, such as a texture format, a higher limit or a query. It lies in what both modes share: WebKit's WebGPU on iOS and iPadOS, and the path that presents a canvas a worker draws.

The preset cut could point to pace rather than content. Low and Medium present fast frames, and High presents slow ones. Every piece that the bisect removed made the frames faster without lifting the wedge. But the forest demo at Low presents 60 frames a second on the same iPad and runs. Creek at High runs with the same passes too. A capped frame rate rules pace out. The Low page with `?fps=15` caps the rate that the drawing thread holds, and it still wedges on the iPad's WebGPU. It drew its first frame, never fired its own 12 second timer, and reloaded 29 seconds later. A second attempt did the same at 19 seconds. Neither attempt reached the page's own step that reports a drawn frame. So the fault does not follow how fast the drawing thread presents.

The next step is therefore a capture of the frame on a device, not another bisect in the cloud.

## Adreno 619: compatibility mode loses the Vulkan device on its first frame

Status: not reported yet.

- Device: Samsung Galaxy Tab A9+ (SM-X216B), Qualcomm Adreno 619, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152.0.7977.54, WebGPU through Dawn's Vulkan backend.
- Seen in: Creek at Low, in compatibility mode, in the vegetation run on four cloud devices ([tested devices](tested-devices.md#vegetation-on-the-five-cloud-devices), run 20261024-111020).
- What happens: the engine's capabilities page reports no compatibility adapter on this device. A page that asked for the mode anyway started, drew no scene, and its render worker lost the device. It reported E1302, `vkQueueSubmit failed with VK_ERROR_DEVICE_LOST` from Dawn. No adapter was left to start another. The engine's frame counter still advanced. So the page reported 3 frames in 5.5 s, and the runner counted a pass.
- What runs: Creek at Low on WebGL2 draws 0.8 frames a second on the same device.
- Not tried: whether the loss follows the first draw, a pipeline, or an allocation, and whether any shader triggers it. The engine's own choice never takes the mode there, so the loss comes only from a page that forces it.
- Workaround: none needed for users, because the engine picks the path from the capabilities report. A page that forces the mode can still hit it. The device page fails on any engine failure, so such a run cannot pass.

## Safari 27.0: `atomicCompareExchangeWeak` does not compile

Status: fixed in WebKit (commit 4f56cc248e8a, 321006@main, inside bug 323873), not yet in a Safari release. No bug names the fault. Not reported by null3D: a draft waits for the owner.

- Device: iPad in BrowserStack's device cloud, Safari 27.0, WebGPU. Any Apple device whose Metal compiler comes from the 27 releases should fail the same way.
- Seen in: null3D's culling compute shader, `crates/null3d-shaders/wgsl/cull.wgsl` at commit 2ed8971bc, which called `atomicCompareExchangeWeak` on an `array<atomic<u32>, 128>` in workgroup memory.

What happens: pipeline creation fails. The Metal compiler rejects WebKit's translation: "field may not be qualified with an address space ... in instantiation of template class `__atomic_compare_exchange_result<thread unsigned int>`". WebKit's helper for the call (`MetalFunctionWriter.cpp`, `emitNecessaryHelpers`) returns `__atomic_compare_exchange_result<decltype(compare)>`, and the newer compiler gives the by-value parameter `compare` the type `thread unsigned int`. So storage-buffer atomics fail too. WebKit's fix names the deduced template type instead.

Smallest known case: any compute shader with one `atomicCompareExchangeWeak` call.

Workaround in the engine: no engine shader calls it, and the engine's shader build fails on it. Users' shaders build with a warning ([D-100](decisions/D-100-workgroup-counters.md), [Browser faults](implementation-notes.md#browser-faults)).

## Adreno 619: a pipeline fails to build with VK_ERROR_UNKNOWN when memory runs short

Status: not reported yet. The engine draws on without the refused pipeline ([D-390](decisions/D-390-refused-pipelines.md)).

- Device: Samsung Galaxy Tab A9+ (SM-X216B), Qualcomm Adreno 619, 4 GB, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152, core WebGPU through Dawn's Vulkan backend. The device reports an adapter, vendor qualcomm and architecture adreno-6xx.
- What happens: `createRenderPipelineAsync` rejects with "CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN", from Dawn's `CheckVkSuccessImpl`. Dawn gives that as an internal error. The device stays alive.
- Seen in: Creek at High in the vegetation run at `d822a8cc2` ([tested devices](tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261111-081454-vegetation.md)), and at `7140063b5`, before its first frame. Creek's first visit at `cbdd718e4`, before its first frame: the water add-on's material. The island showcase's repeat visits at `cbdd718e4`, 1.5 to 14 s after the first frame: the impostor add-on's card material.
- The island's visits, each session a fresh browser with a first visit and then the same address again after a wait on `about:blank`:

| Visit | Wait before it | Preset path | Result |
| --- | --- | --- | --- |
| First visit, 5 sessions | none | Medium, then the check's step to Low | draws |
| Repeat, 5 visits in 4 sessions | 3 s | Medium, then Low | refused, 5 of 5 |
| Repeat | 3 s | Low from the start (`?preset=low`) | draws |
| Repeat | 90 s | Low from the start (the stored check) | draws |
| Repeat | 90 s | Medium, then Low (`?check=fresh`) | refused |

- Why it points at memory: two unrelated shaders are refused, and the same pipeline of the island builds on every first visit. During a repeat visit, Chrome keeps the first visit's page in the back/forward cache, with its engine and its GPU device. That page's `pagehide` said `persisted: true`, and the page froze. Waiting 90 s does not free it. The repeat's setup starts 14 to 24 s later than a first visit's. A repeat that builds only Low's pipelines draws; one that builds Medium's and then Low's pipelines is refused. Creek's first visit holds more than the island on its own: 23.8 MB of files against 17.8 MB.
- With the engine's workaround: the island's first visit draws on without the refused card material and reports E1307. Its check then measures Low at 1.1 frames a second. Creek reports E1307 for its water at 69 s, and draws its first frame at 71 s. Its GPU process goes away 4 s later. Dawn says "A valid external Instance reference no longer exists", and no adapter is left for a new device (E1302). So the refusal is the first sign of a device out of memory. A page that holds as much as Creek loses its GPU process after it.
- Not measured: the driver's own memory figure. BrowserStack gives no shell on the device.
- Smallest known case: none yet. A page that fills most of the tablet's GPU memory and then builds a few dozen pipelines at once is the likely one.
- Workaround in the engine: a refused pipeline of the scene's objects builds once more, alone, once no other build runs. A second refusal leaves its draws out and reports E1307, and the frames go on ([Failures on the GPU](implementation-notes.md#failures-on-the-gpu)).

## Adreno 619: the water's grown surface fails to build its pipeline

Status: not reported yet. The engine draws on without the refused surface ([D-390](decisions/D-390-refused-pipelines.md)), and the lowest quality tier draws a lighter surface ([D-590](decisions/D-590-tablet-showcases-lighten-in-the-tier.md)).

- Device: Samsung Galaxy Tab A9 Plus (SM-X216B), Qualcomm Adreno 619, 4 GB, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152.0.7977.54, core WebGPU through Dawn's Vulkan backend.
- Seen in: the Creek and the Island showcases at `f17592adbd` and later main, in the `small-tablet` plan ([devices](devices.md#the-small-tablet-plan); the result files are under `tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/`).
- What happens: `createRenderPipelineAsync` rejects with "CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN" for the water add-on's custom material (`packages/water/src/water.wgsl`), twice, the second time alone. The engine reports E1307 and draws on without the water. The WebGL2 pages that follow in the same session drew at about 0.1 to 2 frames a second, and the session lost the GPU once.
- What runs: the same material built at `3f2ddf2ed9`, with 148,349 bytes of generated WGSL and a 193,973-byte GLSL fragment. At `f17592adbd` it grew to 203,465 bytes of WGSL and 252,042 of GLSL, and at later main to 209,121 and 265,165. The first AAA look added loops that sample the scene depth (the mirror's look-aside and the bent view of the bed), the white-water strands and the bubble lace. Only the water material was refused, while the other custom materials of both scenes built with the same standard material template, and the refusal repeated when the pipeline built alone. The Island held 414.4 MiB at the refusal in its own session at `f17592adbd`, more than the 348.4 MiB it held when the pipeline built at `3f2ddf2ed9`, so the fault is not the memory-short refusal above.
- Workaround in the engine: the add-on draws its lighter surface while the lowest quality tier applies ([D-590](decisions/D-590-tablet-showcases-lighten-in-the-tier.md)). Its generated shaders measure 154,355 bytes of WGSL and 187,915 bytes of GLSL fragment: the WGSL is 6,006 bytes (4.05%) larger than the build at `3f2ddf2ed9`, and the GLSL fragment is 3.1% smaller. The lighter surface drops the added loops and reads; the tablet runs at `b46617d14b` (run 20270101-115943) and `ef854a534e` (run 20270101-124528) are what show that it builds: both WebGPU pages built the pipeline and ran with no E1307.
- Not known: which construct or limit the driver refuses; naming it needs a bisect over several tablet sessions.

## Adreno 619 and 642L: a cut-out that also fades is refused when two discards follow each other after the light

Status: not reported yet.

- Devices: Samsung Galaxy Tab A9+ (SM-X216B, Adreno 619, driver of July 2023, Android 14), in Chrome 152.0.7977.54 and in the Android app. OnePlus Nord CE 3 (Adreno 642L, drivers V@0530.50 and V@0530.53, Android 14), in Chrome 149.0.7827.48, and with the first of the two drivers also in the app. In the app also the Honor X9a and the Vivo T1 5G (Adreno 619, driver V@0530.0). The Oppo A96 (Adreno 610, driver V@0502.0) builds the same pipeline. <!-- outside date -->
- Seen in: the plants' custom material in Creek at Low, in the build that cuts out leaves and fades between two levels of detail. Seven other builds of the material are accepted, among them the cut-out without the fade.
- It reaches further than Creek. The engine's own standard materials are refused in the same way when they cut out, fade and take area lights. In full precision, both chips refused all six forms that the trials tried, with and without texture maps, translucency and coat. So a game that uses the standard materials meets this fault too.
- What happens: `createRenderPipelineAsync` rejects with "CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN". The engine draws on without those surfaces and reports E1307.

The pixel part is at fault: without it, the pipeline builds. A page that builds only this pipeline, on a fresh device, is refused as well. So here the memory of a loaded scene is not the cause, unlike in the report above.

The shader dropped its pixels with two `discard`s, one right after the other, behind the code that lights the surface. One was for the mask and one for the fade. The trials changed one thing at a time in the refused shader, with the unchanged shader first and last. It was refused both times.

The number of `discard`s is not the cause. Their place is. Both chips gave the same answers:

| Where the `discard`s stand | Result |
| --- | --- |
| Two next to each other after the light, the mask's first | Refused |
| Two next to each other after the light, the fade's first | Refused |
| One `discard` for both tests after the light, and a second one right behind it | Refused |
| The mask's at the start of the shading, the fade's after the light | Builds |
| Both before the light | Builds |
| One for both tests after the light, and a second one at the start of the shading, before the light or after the fog | Builds |
| Three, not next to each other | Builds |
| One for both tests, in three ways of writing it | Builds |
| Only the mask's or only the fade's | Builds |

Other changes to the refused shader, with its two `discard`s kept, on the tablet:

| Change | Result |
| --- | --- |
| No code for area lights, or that code switched off by a pipeline constant | Builds |
| The branch for a light's image switched off | Builds |
| The function that reads a light's image emptied, the branch to it kept | Refused |
| No material textures, or a shadow filter of one sample | Refused |

In half precision, which the OnePlus offers and the tablet does not, the two `discard`s are refused in five of the six standard forms with area lights. The form without texture maps, translucency and coat builds. With one `discard` every form builds, on both chips in full precision, and on the OnePlus also in half precision.

Not known: what in the driver fails, and why the pair alone does it. The margin of the repaired shader is not known either. Load was added to it one thing at a time and then all together: a second sun shadow filter, a second read of a light's image, more `discard`s in other places. None of it brought the refusal back, so the trials found no limit. They do not show that the shader's length matters.

Workaround in the engine: on WebGPU, a cut-out of the lit templates or of a custom material that fades joins both tests and drops its pixels with one `discard` (`ONE_DISCARD` in `crates/null3d-shaders/src/manifest.rs`). With one there can be no pair. WebGL2's shaders keep two, and so do the two unlit templates, which have no light code. The phones' answers to those two stand in pull request #887. Tests in `crates/null3d-shaders/tests/` count the `discard`s of such builds ([Browser faults](implementation-notes.md#browser-faults)).

The `fading-leaves` page builds this shader alone and says "accepted" or "refused", with the driver's words. Run it on the Adreno 619 with `bun run devices:cloud --only bsgalaxytaba9plus-chrome --plan fading-leaves`. The shader compiler's test fails when the shader has more `discard`s or loops than the form that the phones last accepted (`ACCEPTED_LEAVES` in `tests/lib/fading-leaves.ts`). It names this page. The test is careful rather than exact: a second `discard` in another place can be harmless, and it costs one phone run to find out. The test cannot see a change that the driver refuses for another reason, so a phone must build a changed shader before one can trust it.

To report: Qualcomm, through Chromium's issue tracker (component Dawn), with the refused shader and the accepted one.

## Adreno 619: a program whose vertex shader reads a uniform array at the draw index fails to link

Status: not reported yet.

- Device: Samsung Galaxy Tab A9+ (SM-X216B), Qualcomm Adreno 619, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152.0.7977.54, WebGL2 on ANGLE over OpenGL ES 3.2. `WEBGL_multi_draw` is offered, `KHR_parallel_shader_compile` is not.
- Seen in: null3D's multi-draw mesh shaders (the `webgl2_draw_index` builds), at commit 3f8825965. Each read its draw's record from a uniform block of 256 `uvec4`s at `gl_DrawID`.

What happens: both shaders compile, and the link fails with an empty log. `getError` gives no error and the context is not lost. The page had made only 5 programs. In the shader check, 444 of the 557 multi-draw programs of its first three parts failed. No other program failed. Whether a program links also depends on its fragment shader. One vertex shader linked with a fragment shader that tone maps. It failed with the same fragment shader without tone mapping. The two fragment shaders read the same inputs. With a fragment shader that writes nothing, every vertex shader linked.

Many changes to the failing vertex shaders still failed:
- the index clamped or masked;
- the extension left out, with the index in a uniform of its own;
- a table of 64 or 16 records;
- a loop that picks the record;
- the index mixed with `gl_VertexID` or `gl_InstanceID`, so that it looks per vertex;
- no `invariant`, or the material set to a constant.

The plain builds read their one record at index 0 and link, but fail when they read it at a uniform. Changes that linked: the record read at a constant index, and the table read from an `RGBA32UI` texture with `texelFetch`. With the texture, all 557 programs linked. Small programs that read such a table at `gl_DrawID` linked. So a test program at start-up would not find the fault.

Smallest known case: the engine's `unlit` build `webgl2_draw_index`, with its own fragment shader.

Workaround in the engine: the multi-draw builds read their draw records from a texture (`crates/null3d-shaders/wgsl/lib/mesh.wgsl`). The renderer still binds the records as a uniform buffer range. The WebGL2 backend copies the range into a texture on the GPU, once for each write of the buffer ([Browser faults](implementation-notes.md#browser-faults)). A unit test fails when a multi-draw vertex shader reads a uniform array at the draw index. The texture costs no measurable time on a Pixel 9 or on a Mac ([D-154](decisions/D-154-webgl2-draw-records-texture.md)).

To report: Qualcomm, through Chromium's issue tracker (component Internals>GPU>ANGLE), with the failing program's two shaders.

## Adreno 619: the floats of a struct keep only half precision on WebGL2

Status: not reported yet.

- Device: Samsung Galaxy Tab A9+ (SM-X216B), Qualcomm Adreno 619, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152.0.7977.54, WebGL2. WebGPU and compatibility mode on the same tablet are right.
- Seen in: null3D's sky (`crates/null3d-shaders/wgsl/sky.wgsl` and `null3d::atmosphere`) at commit 3ed5e6c61. On WebGL2, 62% of the background-sky image's pixels differed, and 90% of S6's.

What happens: a fragment shader that keeps a float in a struct reads it back at half precision. Values below the smallest normal half-precision float read as zero. In a struct, the value 1234.567 read 1234. The value 0.123456 read 0.1234131. The value 1.0001 read 1, 70000 read 65504, and 1e-5 read 0. Writing `highp` on the member changes nothing. Nor does `highp` on every float declaration of the shader. These kinds of struct all lose precision:
- a struct local;
- a struct that a function returns or takes;
- a struct of scalars, and a struct with a whole number or an array in it;
- a stage's inputs gathered into a struct;
- a uniform block's struct copied into a local.

Whole numbers in a struct keep only their low 16 bits, also as `highp uvec4` members. The shader library page's write probe passes its whole numbers through a struct, so it read 0x0000cdef for 0x89abcdef. The struct probe, which multiplies its whole numbers by a uniform 1, read 0xffffcdef: the high half took the sign of the low half. A clear of the same target kept every bit.

Plain locals, plain arrays, function results that are not structs, and values passed between the stages keep all 32 bits. So does a uniform block's struct read in place. In the vertex stage, a struct in `main` kept all 32 bits, but a struct that a function returned did not. The sky's scattering coefficients per meter, about 1e-5, read as zero, except blue's Rayleigh coefficient. Red and green light then divided zero by zero, and the sky drew yellow-white.

Smallest known case, a fragment shader over an `RGBA32UI` target:

```glsl
#version 300 es
precision highp float;
precision highp int;
struct Held { highp vec4 value; };
uniform highp vec4 probe;
uniform highp float one;
layout(location = 0) out highp uvec4 color;
Held hold(highp vec4 value) { Held held; held.value = value * one; return held; }
void main() { color = floatBitsToUint(hold(probe).value); }
```

With `probe` (1234.567, 0.123456, 1e-5, 70000) and `one` 1, the bits read back as (1234, 0.1234131, 0, 65504).

Workaround in the engine: the sky keeps its scattering coefficients per million meters, within half precision's range (`null3d::atmosphere`). The shader library check page runs the case above and reports the fault as `structFault` ([Browser faults](implementation-notes.md#browser-faults)). The shader build also splits each structure into plain values, as [a value held in a GLSL structure](#adreno-619-a-value-held-in-a-glsl-structure-keeps-only-16-bits) describes.

To report: Qualcomm, through Chromium's issue tracker (component Internals>GPU>ANGLE), with the shader above.

## Adreno 830: a uniform array read at a per-thread index returns one thread's entry

Status: not reported yet.

- Device: Samsung Galaxy S25 (SM-S931B), Qualcomm Adreno 830, Android 15, in BrowserStack's device cloud.
- Browser: Chrome 149.0.7827.160, WebGPU and WebGPU compatibility mode. Both run on Vulkan: the compatibility adapter has `core-features-and-limits`. WebGL2 on the same phone is right.
- Seen in: null3D's culling compute shader, `crates/null3d-shaders/wgsl/cull.wgsl` at commit 74d5f4956.

What happens: the shader reads `params.cell_offsets[entry >> 23u]`. `params` is a uniform buffer of 12,416 bytes, and `entry` comes from a storage buffer at the thread's own index. Every thread of a group gets the same element: the one that the group's first thread asked for. Reads of storage buffers at an index from the same `entry` are right.

Smallest known case: the culling shader alone, with plain WebGPU, on 512 synthetic sources in 4 cells. Each source's cell differs from its neighbour's. 384 of 512 output rows held another cell's offset. The case differs from main's shader only in its inputs. A smaller uniform struct was right in the compute, vertex and fragment stages. It held an array of 512 `vec4f` after one `vec4f`, read at a per-thread index. So the fault needs more of the culling shader's shape. These changes did not help: a clamped index, the offset read before the first early return, and a plane loop with no early return. These did: the parameters in a storage buffer, and a copy of the whole array into a local variable before the read.

Workaround in the engine: the offsets live in a float texture read with `textureLoad` ([D-95](decisions/D-95-culling-cell-offsets.md)). The vertex shaders that read their instances by index read that texture too. They would otherwise index a table in the same uniform parameters per vertex, which is the shape of this fault.

To report: Qualcomm, through Chromium's issue tracker (component Internals>GPU>Dawn), with the culling shader and the probe page's inputs.

## Adreno 830: a multisampled texture first resolved into the canvas resolves nothing into other textures

Status: not reported yet.

- Device, driver and browser: as above, WebGPU and compatibility mode alike.
- Seen in: null3D's 8-bit path with MSAA, when the scene's render pass resolves its multisampled color straight into the canvas from the first frame.

What happens: take a multisampled color texture whose first render pass resolved into the canvas's current texture. A later render pass that resolves it into any other texture leaves that texture as it was. A texture cleared to green before the pass stayed green, and a new one stayed zero. The same pass with a new multisampled texture of the same descriptor resolves right. A new depth texture alone did not help. The canvas itself keeps showing the right frame. With the scene in its final pass, which resolves into a texture of its own and copies that into the canvas, the canvas reads black. A texture whose first resolve went into another texture resolves into the canvas and into others alike. No GPU error or device loss was reported.

Smallest known case, not yet written as a page of its own:

1. Create a 4-sample `rgba8unorm` texture with `RENDER_ATTACHMENT` usage, and a canvas context of `rgba8unorm`.
2. In frame 1, draw into it with `loadOp: 'clear'`, `storeOp: 'discard'`, and `resolveTarget` the canvas's current texture.
3. In a later frame, draw into it the same way with `resolveTarget` a new `rgba8unorm` texture with `RENDER_ATTACHMENT | COPY_SRC`, and read that texture back.

The engine's case also uses the transient attachment usage on the multisampled texture, but the fault stayed without it.

Workaround in the engine: the frame graph makes its multisampled targets again when the pass to the canvas changes. A capture draws such targets into textures of its own (see "Browser faults").

To report: as above, after a standalone page confirms the three steps.

## Adreno 830: a texture read in the impostor card material's vertex stage loses the device

Status: not reported yet.

- Device: Samsung Galaxy S25 (SM-S931B), Qualcomm Adreno 830, Android 15, in BrowserStack's device cloud, Chrome 152, WebGPU. The adapter reports vendor `qualcomm` and architecture `adreno-8xx`.
- Seen in: the Island demo at the Low preset, from the card-depth merge 7dec59a69f: `packages/impostors/src/cards.wgsl` has `vertexOffset` call `reliefAt`, which reads `impostorSurface` in the vertex stage.

What happens: the device is lost with `A valid external Instance reference no longer exists.` while the scene builds its pipelines. The first failure the engine hears is an engine template's pipeline that did not build, usually 83 (feature rows, a tiny compute pipeline); then the engine destroys the lost device and recovers, and the new device is lost again, or `requestAdapter` returns no adapter (E1302). The fragment stage may read the same textures with no trouble.

The fault was measured on the impostor card material's pipelines, which are large. On the same phone, other shipped shaders with vertex-stage texture reads lost no device with a cold cache (fresh BrowserStack session, each page under its own load path, and `?derived-cache=off`): the Island demo at Low (sea bands, pool air and wind, grass, sway), the impostors demo, the relief demo (`displacementMap`), the particles demo (wind field on its smoke) and the Creek demo (water, grass, sway). So the driver can compile those builds; the card material's vertex-stage read is what lost the device.

Smallest known cases, all on that phone with the Island cards' material:

- No vertex-stage texture read: the relief block is removed, or `reliefAt` computes its offset from the card's coordinates alone. All builds finish and the scene runs at 23 to 25 frames a second for over 1,700 frames.
- The sampling code left in the module but behind a branch that the uniforms never take (a uniform component the batch always sets to 0): the device is lost as above. So the fault is in compiling the pipeline, not in executing the vertex shader.
- `textureSampleLevel` alone, without `textureDimensions`, fails; `textureLoad` alone fails; `textureDimensions` and `textureLoad` fail. `log2` and arithmetic alone pass. So in this material any texture read in the vertex stage loses the device, even one that never runs.

Workaround in the engine: `EngineCapabilities.vertexTextures` is false where the WebGPU adapter's vendor, architecture or description names Qualcomm or Adreno ([`readsVertexTextures`](../packages/engine/src/page/limits.ts)); `?vertex-textures=off` forces it off for a test. The impostors package draws cards with `cards-flat.wgsl`, which holds no vertex-stage texture read, and a flat quad, where that is false; every other device keeps the relief that shapes the corners by the atlas's stored depth ([`batch.ts`](../packages/impostors/src/batch.ts)). A browser that hides the adapter's names leaves `vertexTextures` true, so cards keep the relief shader there. The tests are in `packages/engine/src/page/limits.test.ts`, `packages/impostors/src/batch.test.ts` (a call-graph check that no texture call is reachable from `vertexOffset`, and that `cards-flat.wgsl` is `cards.wgsl` without its relief blocks) and `tests/image/impostor-depth.spec.ts` (the flat path drawn with `?vertex-textures=off` on its near view, whose picture differs from the relief in over 500 pixels on SwiftShader).

To report: Qualcomm or Chromium (Internals>GPU>Dawn), with a custom material whose vertex offset samples the material's texture, the three variants above as the smallest cases, and the adapter names.

## Mali-G710: a resolve that keeps its samples leaves wrong tiles for a later write to the same texture

Status: not reported yet.

- Device, driver and browser: Pixel 7 (Mali-G710, driver r36p0, Android 13) in Chrome 152, WebGPU.
- Seen in: null3D's scenes with MSAA whose frame draws in two parts with a read of the color between them, such as bounce light, reflections or glass with see-through things in front. Squares of 16 by 16 pixels lack the see-through things.

What happens: a render pass resolves its multisampled color into a texture and keeps the samples, with `storeOp: 'store'`. A later pass draws more over the same samples, discards them, and resolves into the same texture. From the second frame on, some or all of the 16 by 16 tiles of the second resolve are missing. The texture keeps what the first resolve wrote.

The pattern fits Arm's transaction elimination, which keeps a checksum for each tile of a texture and leaves out a write whose checksum has not changed. It fits a first resolve that writes the tiles and not the checksums. The second resolve is then compared with the second resolve of the frame before. Where the two are equal, the tile stays unwritten. This is a conclusion from the cases below, not something that the driver says.

A page without the engine shows it in 20 of 20 rounds. It draws at 640 x 360 with 4 samples, and compares each result with the same scene in one pass. Changed pixels of 230,400:

| Passes of a frame, and the texture that each resolves into | 1 frame | 2 or 5 frames | 5 frames, the picture moves |
| --- | --- | --- | --- |
| One pass into A | 0 | 0 | 0 |
| First part into A, whole picture into A | 0 | 218,425 | 85,137 |
| The same with `rgba16float` in place of `rg11b10ufloat` | 0 | 218,425 | 84,627 |
| The same with `rgba8unorm` | 0 | 0 | 0 |
| First part into A, whole picture into A, and the second pass keeps its samples too | 0 | 0 | 0 |
| First part into A, whole picture into B | 0 | 0 | 0 |
| As the row above, then another multisampled picture into A | 0 | 218,425 | 85,137 |
| As two rows above, then a pass with one sample into A | 0 | 216,353 | 130,974 |

The last two rows judge the later picture in A. They show that the first texture must take no other write.

Smallest known case:

1. Create a 4-sample `rg11b10ufloat` texture M and a texture A of one sample, with `RENDER_ATTACHMENT | TEXTURE_BINDING`.
2. In each frame, draw a background into M with `loadOp: 'clear'`, `storeOp: 'store'` and `resolveTarget` A. Sample A in a pass that draws into any other texture.
3. In the same frame, draw more into M with `loadOp: 'load'`, `storeOp: 'discard'` and `resolveTarget` A.
4. After two frames, read A. It shows the background alone.

With one triangle over a cleared background of 256 x 256 pixels, the whole triangle is missing from the second frame on, in 5 of 5 rounds.

Other devices: a Pixel 6 (Mali-G78, Android 12), a Pixel 8 (Mali-G715, Android 14) and a Pixel 9 (Mali-G715, Android 17) in the same Chrome draw the smallest case right in 5 of 5 rounds each.

Workaround in the engine: the render graph gives the resolves that keep their samples a texture of their own, on every device. Nothing else shares that texture, in the same plan or a later one ([`PlannedTexture::resolved_from_kept`](../crates/null3d-render/src/graph/compile.rs)). It costs 4 bytes for each pixel of the render size in `rg11b10ufloat`, and only in a frame that draws in two parts. It adds no pass and no write. On the Pixel 7, the test scenes of wide lines, sprites and transparency at High had lost pixels in 25, 16 and 6 tiles before, and have them in none with it. Two other ways also gave the right picture on that page and were not taken. Keeping the samples on the last resolve writes 16 bytes more for each pixel to memory in every frame. A copy between the passes needs the same memory as the second texture, and the copy on top.

The driver decides, or the Android version. Two more Pixel 7 ran the report's page in TestMu's device cloud, both in Chrome 149. The one with Android 13 and driver r38p1 loses the same pixels. The one with Android 14 and driver r44p0 loses none.

To report: the four steps above, to Chromium with the driver's version.

## Mali-G710: a line with two discards leaves black gaps in the surface behind it

Status: not reported yet.

- Device, driver and browser: Pixel 7 (Mali-G710, driver r36p0, Android 13) in Chrome 152, WebGPU.
- Seen in: a dashed wide line in front of a wall, with MSAA. In the gaps between the dashes, the wall is missing, and the clear color shows.

What happens: the wall and the line draw in one pass, the wall first. The line's fragment shader discards the gaps between the dashes in one test and the corners outside its round ends in another. The line itself draws right, but the wall behind the discarded fragments never appears.

The cases below draw one line at 640 x 360 on the Low preset, with one part of the shader changed at a time:

| The line's fragment shader | Dark pixels |
| --- | --- |
| As it was: tests for the dashes, then for the round ends or the world width | 1,914 |
| Only the two tests for the dashes, both in one branch | 0 |
| A test for the dashes and one for the round ends | 1,880 |
| A test for the dashes and one for the world width | 1,910 |
| The reasons in two variables, and two discards in a row at the end | 1,914 |
| All tests, and the dash tests run whatever the row's flag says | 0 |
| All tests, and one fixed color as the result | 0 |
| The reasons in one variable, and one discard before the color | 0 |
| The reasons in one variable, and one discard at the end | 0 |

So two separate discards are part of the cause, and their place is not. They are not all of it: without the flag's branch, or with no work for the color, the wall is whole. Two discards in a row at the end failed in the line shader. The same form drew whole on this phone in lit and unlit surfaces with an alpha test and a fade between levels of detail. That was tried with fences that a map cuts out, and with nothing else.

A page without the engine shows it as well. It draws a wall and one square in one pass at 640 x 360. The square's shader reads a flag from a uniform, and under that flag it discards in two tests. A third test, inside a branch of its own, discards outside the round ends. Wall pixels that are missing:

| The square's shader, and the pass | Missing pixels |
| --- | --- |
| Two tests for the edges under the flag, then the round ends | 75,168 |
| A test for an edge and one for dashes under the flag, then the round ends | 60,192 |
| The same with 4 samples, or with the wall drawn after the square | 60,192 |
| The same with no depth texture | 0 |
| Only one test under the flag, then the round ends | 0 |
| Two tests under the flag, then a third that no branch holds | 0 |
| Two tests in a row with no flag | 0 |
| The same reasons in one variable, and one discard | 0 |

The first case came out the same in 5 of 5 rounds. A Pixel 6 (Mali-G78), a Pixel 8 and a Pixel 9 (Mali-G715) and a Galaxy Tab A9 Plus (Adreno 619) lose nothing in any round, in Chrome 152 too. Two more Pixel 7 lose nothing either, in Chrome 149 with the drivers r38p1 (Android 13) and r44p0 (Android 14). Driver and browser both differ there, so it is open which one decides.

The fragments that the shader discards seem to write their depth all the same. This fits both orders: a wall that draws later fails the depth test there, and a wall that drew before counts as hidden. This is a conclusion from the cases, not something that the driver says.

Workaround in the engine: the line shader gathers its reasons in one variable and discards once, before it works out the color. A check over every built shader counts inside each function, and refuses one function that discards in more than one test (`each_function_drops_fragments_in_one_test` in [build.rs](../crates/null3d-shaders/tests/build.rs)).

## Adreno 619: the first pass on a device that draws gets nothing from indirect draws

Status: not reported yet.

- Device: Samsung Galaxy Tab A9 Plus (SM-X216B), Qualcomm Adreno 619, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152.0.7977.54, WebGPU and WebGPU compatibility mode. Both fail the same way, so the fault is not in one of Chrome's two GPU backends alone.
- Seen in: the skinning pass page (`tests/pages/skin-pass.ts`). Its first case, the first draw on its device, read back none of its 120 points. Every later case was right. Main showed the same in run `20261012-074025-smoke`.

What happens: on a new device, take the first render pass that draws anything. Its indexed or plain indirect draws draw nothing when the CPU wrote their arguments. The pass clears its target, and no point lands. Every later pass on the device draws right. No WebGPU error is reported. A new device fails again.

These made no difference (run `20261012-183358-smoke`, a probe of 15 forms, each on a new device):

- a render bundle, plain indirect draws instead of indexed ones, and draws with one vertex buffer only;
- arguments written with `writeBuffer` or mapped at creation, and a wait for the queue after the writes;
- a pipeline built with `createRenderPipelineAsync`;
- an earlier render pass that only clears, and an earlier compute pass.

These drew right:

- direct draws, indexed or plain, as the first pass;
- the same indirect draws after an earlier pass that drew one point, by a direct or an indirect draw;
- arguments that a compute pass wrote in the same command encoder before the render pass.

Smallest known case: a new device, an index buffer and a vertex buffer, five `drawIndexedIndirect` calls whose arguments came from `writeBuffer`, in the device's first render pass. The first-draw page (`tests/pages/first-draw.ts`) draws it and reads it back.

Workaround in the engine: before a device's first frame, the WebGPU scene renderer draws one point into a 1x1 target (`gpu/webgpu/first-pass.ts`). Its pipeline builds in the background with the frame's own pipelines, and the first frame waits for it. The engine writes the arguments of its indirect draws from the CPU each frame, and culling then adds the counts on the GPU. So without the pass, the first frame after each device start could lose its indirect draws on such a device. An image test cannot see this, because a capture draws the frame a second time ([Image tests](image-tests.md#other-browsers-and-devices)).

The pass makes the first frame no later. The startup bench, `bun run bench:startup`, loaded the engine test page 8 times per case on a Mac (Apple M5 Max, Chrome 155). It took turns with and without the pass. Each figure is the median time from navigation until the GPU finished the first frame. Single loads spread by up to 400 ms.

| GPU path | Load | With the pass, ms | Without it, ms |
| --- | --- | --- | --- |
| WebGPU | cold | 552 | 620 |
| WebGPU | warm | 439 | 625 |
| Compatibility mode | cold | 630 | 662 |
| Compatibility mode | warm | 636 | 655 |

The GPU check found no change in the frame time of scenes S4 and S6.

To report: Qualcomm, through Chromium's issue tracker (component Internals>GPU>Dawn), with the first-draw page.

## Firefox: freeing a moved MessagePort's old object drops the unread messages that its new owner sent

Status: not reported yet.

- Browser: Firefox 156.0 on Linux (GitHub's Ubuntu 24.04 runner, x86-64, and an ARM container on a Mac), with a software renderer. The code below is the same on every platform, so Firefox on macOS and Windows should fail the same way.
- Seen in: null3D's image channel from the sketch worker to the render worker, and the merge queue run 37599350642 of pull request #346 (E1404).

What happens: a page makes a `MessageChannel`. It moves `port1` to worker A and `port2` to worker B, and lets the channel go. Worker A posts image bitmaps through its port while worker B is busy. When the page's garbage collector frees the old `port1` object, every message that A sent and B has not read yet is lost. B gets a `messageerror` event for each. Messages that can leave the process, such as array buffers, are not lost. Firefox keeps a message that must stay in the process in `RefMessageBodyService`, under the sending port's ID. The destructor and the cycle collector's unlink call `MessagePort::CloseInternal`. It runs `ForgetPort` with the object's own ID. A moved port keeps that ID in its new thread.

Smallest known case: a page and two workers of about 60 lines in all. One worker posts 20 image bitmaps, the other is busy for 6 s, and the page makes garbage meanwhile. 6 of 10 runs lost bitmaps when the page let the channel go, 0 of 10 when it kept it.

Workaround in the engine: the page keeps every channel that it makes for the engine's threads until the engine stops, and a thread that starts a glTF or panorama worker keeps the channel to it ([Browser faults](implementation-notes.md#browser-faults)).

To report: Mozilla's Bugzilla (Core, DOM: postMessage), with the test page.

## Adreno 619: a value held in a GLSL structure keeps only 16 bits

Status: not reported yet.

- Device: Samsung Galaxy Tab A9 Plus (SM-X216B), Qualcomm Adreno 619, Android 14, in BrowserStack's device cloud.
- Browser: Chrome 152 on WebGL2, which hands the GLSL to Qualcomm's driver directly, without ANGLE's own precision pass.
- Seen in: the shader library page (`tests/pages/shader-library.ts`) and a probe hooked into `tests/pages/shaders.ts` (run `20261012-184020-smoke`).

What happens: every value that a GLSL structure holds is stored at 16 bits. The precision that the shader declares does not matter. A float rounds to half precision with flush: `1234.567` reads `1234`, `0.123456` reads `0.12341`, and `1e-5` reads 0. A whole number keeps only its low 16 bits, with the sign of the low half. `0x89abcdef` reads `0xffffcdef`, even in a `highp uvec4` member.

Smallest known case: a fragment shader that builds a structure in any of these ways loses the bits. The ways are a constructor, a helper that returns one, a helper parameter, a structure of scalars, one with a `uint` or an array member, its own gathered stage inputs (`VertexOut in_ = VertexOut(gl_FragCoord, ...)`), and a copy of a uniform block's structure. A plain local, a local array, a helper's non-structure result, a varying, a structure member read in place (`block.field`), and a plain uniform member are exact.

Workaround in the engine: the shader build replaces each structure local, parameter and result with plain ones on naga's code model. It runs before the GLSL writer. A structure argument becomes one argument for each member, a helper's result becomes one `out` parameter for each member, and a structure or private global becomes one local or global for each member. A structure value is never given a variable of its own. The shader crate's test checks every built shader for a structure-typed local, parameter or result ([Browser faults](implementation-notes.md#browser-faults)).

Limitation: an array of structures keeps its shape. The build splits a structure's members, but not each element of an array. A WGSL `var values: array<Values, 2>` therefore builds as one GLSL array of structures. A device with this fault still stores its members at 16 bits. The engine's own shaders hold no such array. A custom material that holds one meets the fault on WebGL2 only.

Cost in text: a flattened shader names each member in place of the structure, so it is longer. The WebGL2 start's shader file is 40.0 KB after Brotli flattened, against 22.8 KB with structures. The start's budget and each first-use shader file's budget allow for the flattened text, and only the owner raises them ([D-14](decisions/D-14-js-budget.md)).

Consequence for the text the engine adds at run time: a shader the engine builds by joining text into a WebGL2 host holds the flattened form, so text written for that host must carry the members and not the structure. The joined custom effects' chain carries the members. A chain that carries the structure fails to compile on WebGL2, and the engine then draws those effects in a pass each. The shader crate's `check_glsl` refuses a call that does not fit the function it calls ([D-167](decisions/D-167-two-step-output.md)).

To report: Qualcomm, through Chromium's issue tracker, with the probe page.

## Safari 26.6: a fragment shader that returns only its depth is read as a color output

Status: not reported yet.

- Device: Mac, Safari 26.6.2, WebGPU in core mode and in compatibility mode.
- Seen in: null3D's weighted layer, the depth copy that the weighted pass tests against (`crates/null3d-shaders/wgsl/weighted_layer.wgsl`), at commit 33c0bbe0e. The image tests `weighted`, `weighted-compat`, `weighted-reverse`, `weighted-reverse-compat` and `demo-weighted-transparency` failed to build their pipelines, so the held frame could not be read back (E1408).

What happens: pipeline creation fails with `pipeline creation - color target pixel format(0) for location(115) is incompatible with shader output data type of 3`. WebKit swaps two numbers in that message: 0 is the index of the color target, and 115 is its Metal pixel format, `MTLPixelFormatRGBA16Float`. The method `ShaderModule::parseFragmentReturnType` in `Source/WebGPU/WebGPU/ShaderModule.cpp` records a fragment entry point that returns a primitive at color location 0, even when the primitive's attribute is `@builtin(frag_depth)`. A depth of `f32` becomes `MTLDataTypeFloat`, which is 3. The weighted pass declares two color targets, and the depth copy's pipeline declares both with a write mask of 0 so that its draws join that pass. The first target is `rgba16float`, which needs four floats, so WebKit rejects the pipeline. Chrome accepts it: WGSL gives a `frag_depth` output no color location.

Smallest known case: a WGSL fragment entry point that returns `@builtin(frag_depth) f32` alone, in a pipeline whose first color target is `rgba16float` with a write mask of 0.

Workaround in the engine: the WebGPU build of the depth copy returns a structure of its depth and a `@location(0) vec4f` that the target's zero write mask never writes. The WebGL2 build keeps its depth-only return, as GLSL needs no such output.

To report: WebKit's Bugzilla, with `parseFragmentReturnType` and the swapped arguments of the message in `RenderPipeline.mm`.
