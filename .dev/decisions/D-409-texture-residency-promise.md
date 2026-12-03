# D-409: A promise for when a start's textures are on the GPU

Status: decided and built. `engine.texturesResident` resolves when every texture of the start holds its texels on the GPU, and rejects when the engine stops drawing first. It also rejects when a texture waits to upload while every frame fails for memory for 10 seconds, as [D-423](D-423-texture-upload-stall.md) says. Task: Falmouth boathouse AAA fixes.

Summary: A cold start that loads several KTX2 maps can draw its first frames with base colors while the large maps upload. `engine.texturesResident` names the frame after which every map is on the GPU: with a 4096 x 4096 map at a 1 MiB budget, it resolved 320 ms after `engine.firstFrame` on WebGPU and 315 ms on WebGL2, 19 sketch frames later. A start with no texture resolves it at its first frame.

## Question

`engine.firstFrame` resolves when the GPU finishes the first frame. Textures upload a band of rows per frame within the upload budget, so a large compressed map can take many frames more. A page that removes its loading screen at the first frame then shows plain materials. How does the host learn that the scene's maps are in place?

## Rule

- The signal is a promise on the engine, and the first frame's meaning does not change.
- A scene whose materials load no texture gets the signal with its first frame, so the wait adds nothing there.
- The signal rejects when the engine stops before it, with the failure that ended the frames.
- The signal also rejects on a sustained upload stall. At least one texture waits to upload, and every frame fails for engine memory for 10 seconds of the scene's time, as [D-423](D-423-texture-upload-stall.md) says.

## Data

The test is `tests/image/texture-residency.spec.ts`, on the page `tests/pages/texture-residency.ts`. The scene loads a 4096 x 4096 KTX2 map beside two 64 x 64 maps, with the upload budget set to 1 MiB a frame and the canvas at 480 x 270.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| Time from `firstFrame` to residency | 320 ms | 315 ms |
| Sketch frames between the capture at `firstFrame` and the capture after residency | 19 | 19 |
| The large map in the frame at `firstFrame` | magenta base color | magenta base color |
| The large map in the frame after residency | the map's picture | the map's picture |
| Pending upload count when residency reported | 0 | 0 |
| A scene with no texture: frames between the first frame and residency | 1 | 1 |

The runs were headless in Chrome for Testing on this checkout, on a Mac's GPU. Their figures are behaviour measures rather than timings.

## Look

A frame that draws before a map uploads shows the material's base color in place of its detail. A frame that draws after it shows the map. The promise is how a page hides the earlier frames behind its loading screen, so the first picture a visitor sees holds every map.

## Decision

Add `engine.texturesResident`, and keep `engine.firstFrame` as it is. The sketch thread reports once, after the setup has returned and every load has decoded and uploaded. Rejected: making `firstFrame` wait for the uploads, because the promise's documented meaning and the tests of its failure case depend on the first frame alone, and because a page that does not show textures would pay a wait it does not need. A host poll of the pending count is rejected: it needs a message each frame, and a host that waits for a value repeats work that the engine already polls.

## Consequences

- `Engine.texturesResident` is public. The loading-screen guide and the content-page guide tell a page to await it with `firstFrame`; `docs/api/textures.md` links it to the upload counts.
- The sketch core's host interface carries one more callback, and the worker protocol one more reply.
- `TextureLoadProgress` reports when its loads and uploads have settled, with a unit test.
- A scene swap keeps its own first-frame promise; this promise covers the start's textures.
