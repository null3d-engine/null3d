# D-440: Texture priority and progressive mip upload

Status: decided and built. A load takes a `priority`, and a progressive first map that holds back one to three mip levels. The core orders uploads by group, first map before full chain, priority and arrival.

The first frame draws the reduced chains, and the full chains follow. `engine.resident(group, { full: true })` and `engine.texturesResident` mean full detail. The hold is kept apart from the memory budget's drops, and the memory gate waits on the full count. The tests cover an sRGB cutout and a linear normal map against the GPU's level 1, and a KTX2 page's engine-memory peak.

Summary: On the 438-texture page, the first frame drew every first-view map from a reduced chain. A progressive load downloaded each file once. The full chains arrived later, and the fully resident picture matched a run that uploaded every map whole. The queue and progressive uploads are tested in Rust, and the page in the browser on both GPU paths and in the production build.

## Question

The first frame waits for the first view's texels, but a full-resolution chain of a large texture takes many frames of the upload budget. The game asks to show a reduced level of detail sooner, and to order the essential textures ahead of the rest. The page wants the reverse of the queue's arrival order, and a signal for when full detail has arrived, separate from the first maps.

## Rule

- The core orders the upload queue on insertion by four keys. They are the texture's residency group, its first map before a hidden full chain, the load's `priority` with higher first, and arrival. No frame sorts the queue.
- A progressive texture's first map uploads a chain without its largest `holdBackLevels` levels. A hidden full-chain texture uploads behind it and swaps in as a memory reload does. It reads the data already held, never a second download.
- A first map and its full chain are one download and one decode. An image's reduced copy is made while the load runs, never in a frame.
- The first-map count leaves hidden full chains out. So the first frame and `engine.resident(group)` do not wait for detail.
- The full count includes them, and it includes the hidden texture of a memory budget's load again. `engine.texturesResident` and `engine.resident(group, { full: true })` wait for every full chain.
- A progressive data texture keeps its engine-memory copy until the full chain swaps in. The copy is freed after the swap, unless the device keeps recovery copies.
- The budget's drops and the progressive hold are separate. The budget never restores a held level, and never truncates or reloads the shared copy while the first map and the full chain read it.
- After the setup, and outside hold mode, a later group's load waits for earlier groups. It waits until no earlier group has a load that runs or a texture whose full chain is not up. So the peak engine memory follows the largest group, not the whole scene. It bounds the engine's WebAssembly memory, not the page's or a worker's heap.
- A stalled earlier upload fails a later group's waiting load with the engine's E1109 stall error, rather than holding it for ever.

## Data

The test is `tests/image/texture-progressive.spec.ts` on `tests/pages/texture-groups.ts`. The scene has 438 textures, 60 in the first view's group, each 64 x 64 texels. Its upload budget takes about 64 KiB a frame.

The page runs the same scene with progressive upload off, with `holdBackLevels: 1`, and with `holdBackLevels: 2`. A hash of the final capture compares the pictures.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| First frame: first-view maps drawn from reduced chains | 60 of 60 | 60 of 60 |
| `holdBackLevels: 1`: levels held at the first frame, per first-view texture | 1 | 1 |
| `holdBackLevels: 2`: levels held at the first frame, per first-view texture | 2 | 2 |
| File requests for the whole scene, each file once | 438 of 438 | 438 of 438 |
| Full chains later than the first maps, and first maps later than the full chains | yes | yes |
| The final picture equals a run without progressive | yes | yes |

The Rust tests in `crates/null3d-render/src/textures.rs` show the queue order and the reduced chain. They show that it reads past the held levels, and that the hidden full chain waits a frame. So the first drawn frame shows the reduced chain.

They also show the swap, and the copy freed after it. A tight memory budget leaves the hold and the shared copy alone.

The residency tests in `packages/engine/src/scene/residency.test.ts` show the engine-memory gate. A later group's load waits while an earlier group loads or uploads its full chains, and goes when it is idle. The gate tests cover the first view's bypass, a scene swap, a GPU restart and a stalled earlier upload. The runner tests show the two counts per group and the two marks in one frame and in a progressive start.

The allocation check passes after the fix. The control is a historical run of the branch's base at 03:14, not a rerun with the current tool flags. That run used `bun run bench:allocation --groups --gpu webgpu` on the production build under load 19, where `growJobs` allocated 29.9 bytes a frame against a budget of 4.

On the merged head the sketch worker allocates 222.8 bytes a frame. The job-growth place allocates 0.0 of its 4-byte budget, with 4.7 as the most. The runner's job tests keep the 30-frame window, the 2-second deadline and the 4.5-second pause. They run at the same sketch times with the whole-millisecond clock.

The resize test is `tests/image/texture-resize.spec.ts` on `tests/pages/texture-resize.ts`. It draws a 64 x 64 sRGB cutout and a 64 x 64 linear normal map. Each appears once whole and once as a progressive first map, on a 32 x 32 quad. The whole texture's quad samples its level 1, and the progressive quad samples the reduced first map at level 0.

The smallest upload budget that the quality setting takes is 64 KiB. It uploads the first maps in one frame. The capture follows the first frame, before the progressive full chains swap in. The report states the held levels at the first frame and whether all four textures uploaded.

| GPU | Held at the first frame, cutout and normal | sRGB cutout difference: largest, mean | Linear normal difference: largest, mean | Allowed: largest and mean |
| --- | --- | --- | --- | --- |
| WebGPU | 1, 1 | 3, 0.5 | 5, 0.6 | sRGB 64 and 6; linear 8 and 2 |
| WebGL2 | 1, 1 | 61, 4.8 | 5, 0.5 | sRGB 64 and 6; linear 8 and 2 |

On WebGPU the resize matches the level 1 closely. On WebGL2 the sRGB cutout differs at its soft edge, by up to 61 of 255, while the mean is 4.8. The two filters handle the encoded color differently at that high-contrast edge; the linear normal map agrees to 5 on both. The first map is a stand-in for detail, and the edge difference is stated rather than hidden.

The memory test is `tests/image/texture-memory-gate.spec.ts` on the KTX2 mode of `tests/pages/texture-groups.ts`. Each texture's transcoded data waits in engine memory until its upload, so the peak is the page's shared WebAssembly memory after residency. That memory keeps the size that it grew to.

The whole-scene run starts every load in the setup. The gated run starts the later group after the first frame. The gate holds its loads until the first view's full chains are up and their copies are freed.

The test passes `?load-frames=off`. The whole-scene run then uploads no texels before the first drawn frame and holds every map at once. Upload-only frames let a setup publish frames that upload and free the waiting texels in steps. The whole-scene peak then falls to 43.6 MiB on WebGPU and 76.8 MiB on WebGL2, below the gated run's peak. The comparison would no longer measure the gate.

| GPU | Recovery copies | Whole scene, MiB | Later group gated, MiB | Progressive first view, gated, MiB | Progressive whole scene, MiB |
| --- | --- | --- | --- | --- | --- |
| WebGPU | off | 94.5 | 72.3 | 72.5 | 82.8 |
| WebGL2 | off | 169.7 | 139.3 | 141.3 | 157.8 |
| WebGPU | on | | 82.2 | | |

The figures come from one run of the memory test. The WebAssembly memory's capacity varies between runs. A later run can report other values while the order holds. The gate lowers the peak by 22.2 MiB on WebGPU and 30.4 MiB on WebGL2.

The progressive first view sits between the gated run and the whole scene. Its gated run uses the smallest upload budget that the quality setting takes. The first view's full chains then wait in engine memory for many frames. A gate that lets the later group in during those frames holds both groups' texels at once. It reaches the whole-scene figure and fails the test, which requires a save of at least a twentieth of that peak.

With recovery copies kept, the gate's peak rises to 82.2 MiB from 72.3 MiB. The kept copies raise it, and it stays below the whole scene's 94.5 MiB.

### The Creek showcase

The showcase's garden loads after the first frame under `LATER = { group: 'detail', progressive: true }`. Its picture tests passed on the three paths at this head: `creek-render-scale-opening` (hold 0.5 s) and `creek-render-scale-route` (hold 17 s), 6 of 6. That run took 4.2 minutes against the real-GPU reference set.

The opening capture shows the garden's trees and the Buddha, which arrive from the later group's first maps after the first frame. The route capture shows the bank garden at full detail. The reduced maps live only between the first frame and the full chains' swap, and no held capture falls in that window.

The start was measured with a cold browser at `http://localhost:7361/examples/index.html?demo=creek&gpu=webgpu` on the real GPU. The load average was 2.5 over the minute of the run.

The stages were: engine start 71.0 ms, core ready 117.5 ms, setup start 3585.5 ms and setup end 4470.9 ms. The first frame came at 4959.1 ms, and textures resident at 8396.9 ms. The first frame is 4.96 s from navigation, within the ten-second bar. The garden's full residency is 8.40 s.

## Look

The first frame draws a chain at level `holdBackLevels` for every first-view texture. It is a little softer than the full picture, and the page chooses this to draw sooner. The full chain swaps in with no change to the draw tables other than the layer. The fully resident picture is the same as without progressive.

## Decision

The queue's key is `(group, first map or full chain, priority high first, arrival)`. A texture's group or priority moves it in the queue at once. The first view's first maps therefore upload before every later group and every full chain.

Progressive upload is a load option. `loadTexture`, `loadGltf` and every texture made in code take `progressive` and `holdBackLevels`, from 1 to 3. An image's first map is a resize of the decoded image, made once during the load. A KTX2 or data texture's first map reads the levels past the held ones. The hidden full chain later reads the same engine-memory copy whole.

The core makes two waiting counts per group: the textures whose first map waits, and those whose full chain is not up. The first-frame hold and upload-only frames read the first count. `engine.resident(group)` reads it too. `engine.resident(group, { full: true })`, `engine.texturesResident` and the textures-resident mark read the second. The upload-done mark stays at the first view's first maps.

A progressive hold is not a budget drop. The store keeps the held levels in a field of their own, and the budget's drop and restore candidates skip a texture that holds them. So `texture.droppedLevels` and `quality.textureMemory` keep counting the budget's drops alone. The budget never restores a hold, and it never truncates or reloads the shared copy while the first map and the full chain read it.

A hidden full chain waits until its first map uploaded in an earlier frame. So the frame that follows a first map's landing draws the reduced chain. It swaps in the frame after it uploads.

After the setup, a later group's load waits for the earlier groups' loads and full chains before it reads files. The gate does not apply to the setup's loads or to hold mode, where waiting for frames would deadlock. A stalled earlier upload rejects the waiting turn with the engine's E1109 stall error.

The growJobs fault: the job-worker growth check read the sketch clock's fraction from fields each frame, which allocates a number object on some browsers. The clock keeps whole milliseconds now, and the check compares whole numbers.

Rejected:

- Reusing the memory budget's skip path for the first map. It deletes the largest levels from the engine's copy, so the full chain could come only from a second download.
- Counting the hidden full chain in the first-map count. The first frame would then wait for full detail.
- Letting the hidden full chain upload in the frame that its first map lands. The swap then happens before the first drawn frame, and the first frame draws full detail.
- Uploading a PNG or JPEG whole, as the first design allowed. The page's 438-texture acceptance is made of PNGs, so its first frame could not draw reduced chains.
- A separate reload path for progressive textures. The budget's hidden texture and swap already give one.

## Consequences

- Public options: `priority`, `progressive` and `holdBackLevels` in `TextureOptions`. `priority` is in `LoadGroupOptions`. `progressive` and `holdBackLevels` are in `LoadGltfOptions`.
- Public reads: `texture.heldBackLevels` gives the levels that the first map leaves out. `texture.droppedLevels` keeps its meaning of the memory budget's drops.
- Public waits: `ResidentOptions.full` and `engine.resident(group, { full: true })` are on the page and in the sketch.
- Unchanged: `engine.resident(group)` and the upload-done mark mean first maps; `engine.texturesResident` and the textures-resident mark now mean full chains everywhere. A hidden budget reload counts in the full count, so `resident(full)` waits for its swap and the first-map wait does not. The two marks share one timestamp when they fall in the same frame.
- The makers that act: `loadTexture`, `loadGltf` and `textures.fromDataLevels`. `textures.fromData` brings one level, and `fromImageBitmap`, `fromCanvas` and `fromVideo` make one whole image or follow a live source, so the option does nothing there. One-level data holds no level, even when the GPU makes its mips.
- The core: `Source::ReducedData` reads the kept levels past the held ones. A hidden texture's source owns the copy. `set_progressive` moves the visible texture to the smaller array and links the hidden chain. The store keeps two counts per group, and the queue orders by the key.
- Docs: [Page API: createEngine](../../docs/api/engine.md#residency-groups) and [Textures](../../docs/api/textures.md) hold the rules. The skill's quick reference names the options and the full wait.
- The Creek showcase loads its garden after the first frame with `progressive: true`, so each model that stands shows its reduced map sooner.
