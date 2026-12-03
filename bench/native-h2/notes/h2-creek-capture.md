# Creek's WebGPU command mix, captured

Date: 2026-12-03. Worktree: `h2-native-spike` at `7d4fce03a`. Branch `hiddentao/h2-native-spike`.

Purpose: replace the caveat that the H2 replay workload is synthesized with a measured steady frame of
the real Creek scene. The capture records every WebGPU call that the engine makes in one frame, counts
the mix, and compares it with the synthetic frame in `bench/native-h2/replay/`.

## 1. Result

The synthetic frame is a fair proxy for total command count on the engine's direct draw path and a poor
proxy for the mix on either path. Its largest errors are instancing, triangle volume, render-pass count
and compute dispatches:

| Measure | Synthetic | Creek, indirect path | Creek, direct path |
| --- | ---: | ---: | ---: |
| Recorded calls per frame | 1,425 | 2,415 | 1,620 |
| Draw calls | 614 | 1,009 | 420 |
| Indexed draws | 590 | 10 | 372 |
| Vertex draws | 1 | 48 | 48 |
| Indirect draws | 8 | 951 | 0 |
| Draws in bundles | 15 | 0 | 0 |
| Instance rows in the calls | 606 | 2,154 visible, 951 draws unknown | 16,536 |
| Triangles in the calls | 7,261 | 56,140 visible, 951 draws unknown | 5,316,779 |
| Render passes | 5 | 34 | 34 |
| Compute passes | 2 | 1 | 1 |
| Compute dispatches | 4 | 30 | 26 |
| `setPipeline` | 9 | 111 | 106 |
| `setBindGroup` | 164 | 246 | 222 |
| `createBindGroup` | 6 | 0 | 0 |
| `createRenderPipeline` | 0 | 0 | 0 |
| `setVertexBuffer` | 604 | 822 | 394 |
| `setIndexBuffer` | 6 | 29 | 28 |
| `setViewport` and `setScissorRect` | 2 each | 16 each | 16 each |
| Upload calls | 15 | 62 | 318 |
| Upload bytes | 171,940 | 79,116 | 593,600 |

The synthetic figures come from `bench/native-h2/replay/workload.json` and the `gpuCallsPerFrame` block
of `results-node-v2.json`. Its first row counts draw-list commands; its mock GPU answers 1,455 method
calls, because a bundle replays its draws and a skipped draw still reaches the mock. The Creek rows
count GPU method calls, including the encoder finish and the submit. One recorded call can cover more
than one draw-list command, so compare the state and draw rows more closely than the call total.

The indirect path is the default on this machine. The direct path is forced with `?direct=on` so each
draw carries its instance count. The two paths differ because the indirect path issues one draw per
visible culling bucket, and the buckets are finer than the engine's batches: it makes 1,009 draws where
the direct path makes 420. The iPhone's WebKit may choose the direct path; a desktop Chrome chooses
indirect.

## 2. Method

The capture runs the real example page, not a reconstructed scene:

```
/examples/index.html?demo=creek&preset=high&grown&gpu=webgpu&threads=off&render=main&bench&stats=off
```

- `preset=high` builds the High detail table, and `grown` waits for the finished garden in setup.
- `gpu=webgpu` requires the WebGPU path, so no WebGL2 fallback can change the mix.
- `threads=off&render=main` puts the sketch and the renderer on the page's thread, so one injected
  script sees every GPU call. The default threaded build was measured separately and matches; see
  section 7.
- `bench` publishes the running engine as `window.__null3dEngine`. The tool uses it to wait for the
  first frame and to read the engine's own `measure()` after the capture.

The page is loaded in headless Chrome 157 on an Apple M5 Max, with WebGPU on Metal 3
(`vendor: apple`, `architecture: metal-3`). Playwright injects `bench/native-h2/creek-capture/recorder.js`
before any page script. The recorder patches the methods of the real adapter, device, queue, command
encoder and pass encoders in place. It does not wrap the objects in proxies: WebGPU brand-checks every
resource that reaches a call, and a proxy device breaks `canvas.configure({ device })`.

The recorder is idle during setup. After 12 seconds of steady drawing it arms, then keeps exactly one
frame: from the end of one `queue.submit` to the end of the next. Setup and warm-up work are counted
separately. After the frame, the tool calls `engine.measure(3)` and stores the engine's own draw,
triangle and upload figures, which agree with the capture:

| Path | Captured draws | `measure` median draws | Captured upload bytes | `measure` median upload bytes |
| --- | ---: | ---: | ---: | ---: |
| Indirect | 1,009 | 1,000 (p95 1,127) | 79,116 | 79,180 (p95 631,912) |
| Direct | 420 | 411 (p95 418) | 593,600 | 595,168 (p95 1,147,838) |

The engine has no command-list capture hook. `engine.captureFrame()` draws the frame again offscreen and
reads pixels; `?hold` stops the loop at a sketch time; `?record` records input and frame steps. None
records GPU calls, so the recorder is bench-side and the engine is unchanged.

The recordings are `bench/native-h2/creek-capture/creek-steady-frame.json` for the default indirect
path and `creek-steady-frame-direct.json` for the forced direct path. Each holds the full per-call list,
a per-pass summary, the adapter and engine metadata, and the 3-second engine measurement.

## 3. Pass mix

The direct path exposes the instance count of every draw, so the rows below use it. The indirect column
shows the same pass on the default path. Pass roles are inferred from the pipeline labels in the
capture (`mesh shadow depth`, `background atmosphere`, `particles map`, `mipmaps`, `bloom`,
`custom tone curve`) and from the scene profile in `notes/h2-creek-profile.md`.

| Pass | Direct draws | Indirect draws | Instance rows | Triangles |
| --- | ---: | ---: | ---: | ---: |
| Cull compute | 0 | 0 | 0 | 0 |
| Shadow cascade 1 | 21 | 145 | 31 | 339,165 |
| Shadow cascade 2 | 56 | 145 | 1,197 | 1,018,660 |
| Water reflection | 86 | 234 | 1,232 | 954,186 |
| Depth prepass | 93 | 187 | 5,949 | 1,466,604 |
| Opaque | 112 | 246 | 5,979 | 1,486,488 |
| Particles and transparent | 24 | 24 | 2,120 | 51,648 |
| 28 fullscreen passes | 28 | 28 | 28 | 28 |
| **Total** | **420** | **1,009** | **16,536** | **5,316,779** |

The 28 fullscreen passes are one draw each: three ambient-occlusion passes, one transmission copy, a
nine-level mip chain, one particle depth pass, thirteen bloom passes and one tone curve. The synthetic
frame has five render passes in total and none of these.

The cull pass is one compute pass with 30 dispatches on the indirect path and 26 on the direct path.
The synthetic frame has two compute passes and four dispatches.

The main opaque pass submits 5,979 instance rows and the depth prepass submits 5,949. The static
profile counts 5,990 active rows. The difference is the rows that culling hides in this camera pose,
which supports the profile's row count.

## 4. Comparison with the synthetic frame

What is close:

- The recorded call total of the direct path, 1,620, is 14 per cent above the synthetic 1,425. The
  indirect path is 69 per cent above.
- `setBindGroup` is 222 to 246 against 164, and `setVertexBuffer` is 394 to 822 against 604. Both
  paths stay within a factor of two.
- Upload bytes on the direct path, 593,600, are 3.5 times the synthetic 171,940; the indirect path's
  79,116 is 2.2 times below. The byte volume is the least wrong part of the upload mix.
- Neither frame creates a render pipeline, as the synthetic expects.

What is off:

- **Instancing.** The synthetic submits 606 instance rows, about one row per indexed draw. Creek's
  opaque pass alone submits 5,979 rows and the frame submits 16,536 across passes. That is 10 times
  and 27 times the synthetic. The synthetic does not exercise instanced batch draws.
- **Triangles.** The synthetic draws 7,261 triangles. The direct capture draws 5,316,779 over all
  passes, and the engine's median is 5,287,480. The main opaque pass alone draws 1,486,488. The
  synthetic is two orders of magnitude light.
- **Render passes.** The synthetic has 5 against Creek's 34, a factor of 6.8. Most of the missing
  passes are fullscreen post steps.
- **Compute dispatches.** The synthetic has 4 against 26 to 30, a factor of 6.5 to 7.5. It has more
  compute passes than Creek but far fewer dispatches.
- **Pipeline switches.** The synthetic sets 9 pipelines against 106 to 111, about 12 times fewer.
  Materials and effect passes switch pipelines often in the real frame.
- **Upload calls.** The synthetic makes 15 uploads. Creek makes 62 on the indirect path and 318 on
  the direct path. The direct path writes many small buffers, 64 to 1,216 bytes each.
- **Index buffers and viewports.** The synthetic sets 6 index buffers and 2 viewport/scissor pairs;
  Creek sets 28 to 29 and 16 of each.
- **Bind-group creation.** The synthetic creates 6 bind groups in the frame. The captured frame
  creates none; the engine's 336 groups already exist from setup. A frame that recreates a group
  after a texture change would differ.
- **Draws.** The synthetic 614 sits between the direct 420 and the indirect 1,009. The replay README's
  claim that the synthetic is pessimistic on draws holds only against the direct path. Against the
  indirect path it is optimistic by 39 per cent.

## 5. What it means for the budget

The final report's per-frame figures rest on the 1,425-command, 614-draw synthetic and its five render
passes. A real Creek frame on this machine changes each of those in a direction that matters:

- **Pass begins.** The S24+ breakdown puts 39 to 45 per cent of the frame in render-pass begin. That
  measurement was taken on a five-pass synthetic. Creek has 34 passes. The 28 fullscreen passes have
  a single draw and a light attachment set, so they are not equal to a scene pass, but the budget
  must count 34 pass begins, not 5. The pass cache removes most of this cost; the unoptimized figure
  is not a Creek figure.
- **Render bundles.** One bundle per pass becomes 34 candidates, not 5. The post passes may stay
  unbundled, but the scene passes alone are six, not five, and the bundle record cost scales with
  their draw lists.
- **Replay calls.** The JavaScript replay cost follows the call count. The measured replay of 1,425
  commands becomes about 1.7 times that on the indirect path and about 1.14 times on the direct path.
  The iPhone replay share of the 4 ms budget, 11 to 12 per cent, becomes about 19 to 20 per cent
  (indirect) or 13 to 14 per cent (direct).
- **Binding calls.** A real binding sees 1,620 to 2,415 method calls per frame, not 1,455. The
  number-only lower bound of 346 ns per call on the iPhone gives 0.56 to 0.84 ms per frame instead of
  0.50 ms.
- **Instancing.** A binding that uploads or binds instance data must handle about 6,000 rows in each
  of the depth prepass and opaque pass, plus about 1,200 in the reflection and shadow passes. The
  synthetic's 606 rows leave that path untested.
- **Compute.** The cull pass makes 26 to 30 dispatches, not 4. A native binding that allocates for
  four dispatches underestimates the dispatch overhead and the culling work.
- **Uploads.** The indirect path is 62 calls and 79 KB; the direct path is 318 calls and 594 KB. The
  synthetic's 15 calls understate per-call overhead by 4 to 21 times, while its 172 KB sits inside
  the range of the two paths.
- **Triangles.** The desktop High frame draws 5.3 million triangles over all passes, with 1.49
  million in the main opaque pass. The S25 record's 2.07 million remains a phone figure and may count
  a narrower set of passes. It should not size the synthetic's geometry until the passes it counts
  are named.

A Creek-shaped synthetic frame would have 34 render passes, about 1,000 indirect draws or 420 direct
draws, 16,536 instance rows across the passes, 26 to 30 dispatches, 62 to 318 uploads, and about 5.3
million triangles. The existing frame can stay as a low-instance variant; the replay should report
both shapes, as the scene benchmark already reports still and moving variants.

## 6. Limits

- **Not a phone.** The capture is headless Chrome with Metal on an Apple M5 Max, not the target
  phones. GPU time, driver time and presentation are outside it. The command mix is the part that
  transfers; the timings do not.
- **One frame per path.** The camera moves, so counts vary a little. The 3-second engine measurement
  covers 180 frames and gives the medians in section 2. The captured frames match those medians.
- **Single-thread build.** The page's thread draws so the injected recorder can see the calls. The
  default threaded build measured 1,001 median draws, 5,116,771 median triangles and 79,212 median
  upload bytes on the indirect path, which matches the single-thread capture. Threading is not the
  cause of the mix.
- **Pass roles are inferred.** The engine does not label its pass descriptors. The roles come from
  the pipeline labels and the static profile, not from the engine.
- **The direct path is forced.** Chrome on this machine would otherwise use indirect draws. Both are
  recorded because the iPhone's WebKit may choose either.
- **Setup counts span warm-up.** The 78 render pipelines and 17 compute pipelines counted before the
  frame were built lazily over 726 warm-up frames. Only the in-frame creation count is a steady-frame
  figure, and it is zero on both paths.
- **The frame was not timed.** The engine times one frame in eleven. The captured frame had no
  timestamp writes, which is the common case.

## 7. Reproducing

The tool needs the dev server for this checkout, with its WebAssembly core built and its shaders
generated:

```
bun tools/build-wasm.ts --pages-only
bun tools/shaders.ts
NULL3D_HTTPS=0 NULL3D_PORT=5190 bun run dev
PLAYWRIGHT_CORE=<playwright-core> node bench/native-h2/creek-capture/capture.mjs \
  --warmup 12 --measure 3 --label indirect
PLAYWRIGHT_CORE=<playwright-core> node bench/native-h2/creek-capture/capture.mjs \
  --url '<the same page plus &direct=on>' --warmup 12 --measure 3 --label direct \
  --out bench/native-h2/creek-capture/creek-steady-frame-direct.json
```

`capture.mjs` reads `CHROME_PATH` for the browser and `PLAYWRIGHT_CORE` for the automation module.

## 8. Files

| File | What it is |
| --- | --- |
| `bench/native-h2/creek-capture/recorder.js` | The in-page WebGPU method patcher and frame recorder. |
| `bench/native-h2/creek-capture/capture.mjs` | The Playwright runner, page waits, and JSON writer. |
| `bench/native-h2/creek-capture/creek-steady-frame.json` | The default indirect-path frame, 2,415 calls. |
| `bench/native-h2/creek-capture/creek-steady-frame-direct.json` | The forced direct-path frame, 1,620 calls, with instance counts. |
