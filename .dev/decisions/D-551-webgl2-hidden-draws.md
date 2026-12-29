# D-551: A start names its pipelines by content, and draws each WebGL2 program once before the first frame

Status: decided and built.

Summary: A WebGL2 driver finishes a program at its first draw, not when it links, so a large scene waits in its first frames. A start draws one hidden pixel with each program before the first frame, on a target that matches the pipeline. A pipeline list names a custom material by its shader's content key, so it holds when the materials load in another order. A build can ship a list for each sketch's first visit. Where builds ahead stall the page ([D-489](D-489-calibration-at-first-run.md)), nothing builds or draws ahead.

## Question

A first visit on a WebGL2 device spends seconds in the first frames while the driver finishes each program's shader at its first draw. The engine already stores the pipeline list of the last start, so a repeat visit builds its pipelines during the load. What shortens the wait for the first draw, and works on WebGPU and its compatibility mode too, without changing a picture?

## Rule

- WebGL2, and WebGL2 alone, draws one hidden pixel with each program that a start builds before its first frame. WebGPU and compatibility mode draw no hidden pixels; their ahead builds obey the stall rule below.
- The hidden draw uses the pipeline's target formats, sample count, blend and write masks, depth and vertex layout, so the driver builds the pipeline that the scene's first draw uses.
- A pipeline of the weighted layer draws into both of the layer's color targets, as the scene's draw does.
- A fence waits between two hidden draws, so they do not hold up the page.
- A frame that only uploads leaves each hidden draw to come. A real draw with a pipeline cancels its hidden one.
- The probe that times the GPU's queue before the first frame waits until no hidden draw is on its way, and holds the next ones back. A driver that takes seconds for a first draw would otherwise count as one whose builds stall the page, and later starts would build nothing ahead. The hidden draws keep 100 ms between two timings. A pipeline list can put a hidden draw on its way before the first timing. Where a driver's builds hold the queue and end together with that draw, no timing runs, and the watch on the frames' gaps finds the stall during the calibration instead.
- A program that a hidden draw cannot link reports nothing. The scene's own draw links it once more and reports the refusal.
- The hidden-draw code is a module of its own that loads on demand, apart from the start download. There is no setting.
- The hidden draws stop and free every GL object that they made once the scene shows its first frame.
- On every GPU path, nothing builds or draws ahead on a lost context, or where `Slot.BuildsAheadStall` says builds ahead stall the page ([D-489](D-489-calibration-at-first-run.md)). On such devices, such as iPhones with Safari, WebGPU and compatibility mode build nothing ahead, and WebGL2 builds and draws nothing ahead: the first frame stays as it was.
- A stored or shipped pipeline list names a custom template by the content key of its shader and its place in that key's group. The key is a hash of the WGSL and of the shared modules that it reaches. A template's number would follow the order in which the materials finish loading.
- A stale, broken or missing pipeline list never stops a scene. Unknown entries are skipped without a message in production, and a missing pipeline builds when its command comes.
- A shipped list belongs to one sketch. A start reads the list of its own sketch, GPU path, fixed shader bits and preset, and no other. So a small sketch never builds the pipelines of a large one. A sketch goes by the name that the build gives its source file, without its address's query.
- The build takes an optional pipeline list file only when it is there. No build starts a browser. One recording run writes the shader permutation list and the pipeline list.

## Data

A trial build ran Creek on WebGL2 at High, as a production build, in Chrome on an Apple GPU, with shader text that no cache knew. Middle of four starts, in seconds; the computer was busy, so read the order, not the exact numbers:

| Start | First frame | Loading card gone |
| --- | --- | --- |
| No list | 10.7 | 21.7 |
| List alone | 11.0 | 20.4 |
| Hidden draws alone | 8.7 | 18.1 |
| List and hidden draws | 8.2 | 13.9 |

With both, the loading card left 2.2 to 8.8 seconds earlier in every round. No draw failed and no GL error came. The stored list named a custom material's template by its number: in 2 of 5 starts two numbers were swapped, and 36 pipelines were not on the list. The same fault applied to WebGPU, though it was not measured there.

On an iPhone 13 with Safari on WebGL2, [D-500](D-500-first-visit-on-a-phone.md) measured that drawing each program as it became ready saved nothing per program, and that every program's first draw cost once in a session. That device's builds stall, so it takes the no-builds-ahead rule and runs no hidden draws.

The hidden draws are not tried on Direct3D 11, Vulkan, Mali or Adreno. What the hidden draws cost or save at each quality preset is not measured. They end before the first drawn frame, so no later frame pays for them.

The download after Brotli, against the engine without this work:

| File | Without | With |
| --- | --- | --- |
| The page script | 45,053 bytes | 45,489 bytes |
| The WebGL2 drawing file of the page | 21,301 bytes | 22,537 bytes |
| The WebGL2 drawing file of the sketch worker | 21,184 bytes | 22,275 bytes |
| The WebGL2 drawing file of the render worker | 21,236 bytes | 22,339 bytes |
| The WebGPU drawing files | 26,351 to 26,657 bytes | 26,520 to 26,842 bytes |
| The hidden draws, which load on demand on WebGL2 | none | 2,341 to 2,357 bytes |

The WebAssembly cores are the same.

## Look

No picture changes. The hidden draws draw into a target of their own before the first frame and stop before the first frame shows. A stale list only builds pipelines that no frame takes, never a wrong picture.

## Decision

1. **WebGL2 hidden draws.** The WebGL2 backend loads `gpu/webgl2/warm-draws.ts` on demand. It draws one hidden pixel for each program that the last start's list names, and for each render pipeline that the frames create before the first frame, as soon as its program can draw. It stops at the first drawn frame, on `destroy`, on `stopBuilds`, on a lost context and where builds ahead stall. On every GPU path, the early builds stop on a stall of builds ahead.
2. **Content-keyed list.** Each command of a pipeline list names its template either by an engine template number or by `{ key, place }`. `ShaderTemplates` gives every template its compiled shader's content key and its place in the key's group, and sends both to the thread that draws. Both backends resolve a key and place to the template that this start gave it, and list a custom template by its key and place when the first frame has drawn.
3. **Shipped list file.** `null3d({ pipelineList: 'pipeline-lists.json' })` ships a file of lists, by sketch and start conditions, with the page. `bunx @null3d/cli shaders record --pipelines pipeline-lists.json` writes it in the same run as the shader permutation list. A start uses its stored list when it has one for its conditions, else the list shipped for its sketch and conditions. The shipped conditions leave the canvas's format out: a list names that format by one code on every device, so a list recorded on a computer whose canvas takes `bgra8unorm` fits a phone whose canvas takes `rgba8unorm`.
4. **The examples' recording keeps the showcases' lists alone.** The examples build ships `examples/pipeline-lists.json` when a recording wrote it. The engine's page script holds the whole file, so every page of a build downloads it. The showcases build the most pipelines, and a small demo gains little from a list.
5. **No new size limit.** Every file stays within its budget.

## Consequences

- `docs/guides/shader-builds.md` gives the recording command and the `pipelineList` option.
- `docs/guides/start-time.md` and `docs/guides/loading-screens.md` describe the hidden draws, the content-keyed list and the shipped list.
- `docs/cli/null3d.md` gives the `--pipelines` option and the `bench start` pipeline fields.
- `null3d-develop`'s performance reference names the shipped list.
- [D-500](D-500-first-visit-on-a-phone.md) no longer lists drawing each program ahead as not built.
