# D-523: A start names its pipelines by content, and draws each WebGL2 program once before the first frame

Status: decided and built.

Summary: a WebGL2 driver finishes a program's shader at its first draw, not when it links, so a large scene waits in its first frames. A start now draws one hidden pixel with each program before the first frame, on a target that matches the pipeline. The stored pipeline list names a custom material's template by the content key of its shader and the template's place in the group, so a list holds when the materials load in another order. A page can ship a pipeline list for its first visit, recorded with its shader permutation list in one run. Where builds ahead stall the page ([D-489](D-489-calibration-at-first-run.md)), nothing builds or draws ahead.

## Question

A first visit on a WebGL2 device spends seconds in the first frames while the driver finishes each program's shader at its first draw. The engine already stores the pipeline list of the last start, so a repeat visit builds its pipelines during the load. What shortens the wait for the first draw, and works on WebGPU and its compatibility mode too, without changing a picture?

## Rule

- WebGL2, and WebGL2 alone, draws one hidden pixel with each program that a start builds before its first frame. WebGPU and compatibility mode draw no hidden pixels; their ahead builds obey the stall rule below.
- The hidden draw uses the pipeline's target formats, sample count, blend and write masks, depth and vertex layout, so the driver builds the pipeline that the scene's first draw uses.
- A fence waits between two hidden draws, so they do not hold up the page.
- The hidden-draw code is a module of its own that loads on demand, apart from the start download. There is no setting.
- The hidden draws stop and free every GL object that they made once the scene shows its first frame.
- On every GPU path, nothing builds or draws ahead on a lost context, or where `Slot.BuildsAheadStall` says builds ahead stall the page ([D-489](D-489-calibration-at-first-run.md)). On such devices, such as iPhones with Safari, WebGPU and compatibility mode build nothing ahead, and WebGL2 builds and draws nothing ahead: the first frame stays as it was.
- A stored or shipped pipeline list names a custom template by the content key of its compiled shader and its place in that key's group, not by its template number, which follows the order in which the materials finish loading.
- A stale, broken or missing pipeline list never stops a scene. Unknown entries are skipped without a message in production, and missing pipelines build as today.
- The build takes an optional pipeline list file only when it is there. No build starts a browser. One recording run writes the shader permutation list and the pipeline list.

## Data

The trial on branch `hiddentao/aaa-warm-up` ran on WebGL2, High, a production build of Creek, in Chrome on an Apple GPU, with shader text that no cache knew. Middle of four starts, in seconds; the computer was busy, so read the order, not the exact numbers:

| Start | First frame | Loading card gone |
| --- | --- | --- |
| No list | 10.7 | 21.7 |
| List alone | 11.0 | 20.4 |
| Hidden draws alone | 8.7 | 18.1 |
| List and hidden draws | 8.2 | 13.9 |

With both, the loading card left 2.2 to 8.8 seconds earlier in every round. No draw failed and no GL error came. The stored list named a custom material's template by its number: in 2 of 5 starts two numbers were swapped, and 36 pipelines were not on the list. The same fault applied to WebGPU, though it was not measured there.

On an iPhone 13 with Safari on WebGL2, [D-500](D-500-first-visit-on-a-phone.md) measured that drawing each program as it became ready saved nothing per program, and that every program's first draw cost once in a session. That device's builds stall, so it takes the no-builds-ahead rule and runs no hidden draws.

The built hidden-draw chunk is 2,164 bytes after Brotli on the page and 2,178 to 2,182 bytes in the workers that draw, about 2.2 KB. An earlier GPU check beside another busy process failed s4 High with 23% noise; the rerun passed with 3.0% noise. The hidden draws were not tried on Direct3D 11, Vulkan, Mali or Adreno. The examples' recorded list for Creek and Island holds 3,027 pipelines in ten condition lists: 247,367 bytes, 5,381 bytes after Brotli. Against the shared branch, the engine's page script grows by 402 bytes after Brotli, its WebGPU drawing files by 103 to 202 bytes, and its WebGL2 drawing files by 994 to 1,129 bytes. The four WebAssembly cores are unchanged. A recording of both scenes on WebGPU, compatibility mode and WebGL2 drew no GL error.

## Look

No picture changes. The hidden draws draw into a target of their own before the first frame and stop before the first frame shows. A stale list only builds pipelines that no frame takes, never a wrong picture.

## Decision

1. **WebGL2 hidden draws.** The WebGL2 backend loads `gpu/webgl2/warm-draws.ts` on demand. It draws one hidden pixel for each program that the last start's list names, and for each render pipeline that the frames create before the first frame, as soon as its program can draw. It stops at the first drawn frame, on `destroy`, on `stopBuilds`, on a lost context and where builds ahead stall. On every GPU path, the early builds stop on a stall of builds ahead.
2. **Content-keyed list.** Each command of a pipeline list names its template either by an engine template number or by `{ key, place }`. `ShaderTemplates` gives every template its compiled shader's content key and its place in the key's group, and sends both to the thread that draws. Both backends resolve a key and place to the template that this start gave it, and list a custom template by its key and place when the first frame has drawn.
3. **Shipped list file.** `null3d({ pipelineList: 'pipeline-lists.json' })` ships a file of lists by start conditions with the page. `bunx @null3d/cli shaders record --pipelines pipeline-lists.json` writes it in the same run as the shader permutation list. A start uses its stored list when it has one for its conditions, else the shipped list for those conditions.
4. **No new size limit.** The WebAssembly cores are unchanged. The hidden draws add an on-demand JavaScript chunk; the list and its reader add a small part to the engine's script.

## Consequences

- `docs/guides/shader-builds.md` gives the recording command and the `pipelineList` option.
- `docs/guides/start-time.md` and `docs/guides/loading-screens.md` describe the hidden draws, the content-keyed list and the shipped list.
- `docs/cli/null3d.md` gives the `--pipelines` option and the `bench start` pipeline fields.
- `null3d-develop`'s performance reference names the shipped list.
- [D-500](D-500-first-visit-on-a-phone.md) no longer lists drawing each program ahead as not built.
