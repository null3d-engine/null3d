# D-423: A texture upload stall fails the residency signal

Status: decided and built. A texture that waits to upload while every frame fails for engine memory for 10 seconds of the scene's time rejects `engine.texturesResident` with E1109. The engine keeps running, and the uploads finish when memory frees.

Summary: A full engine heap can stop every frame before it uploads the textures that wait. A page that waits for its maps then waited for ever, and the scene drew as base colors with no error. The runner now watches the waiting count and the frames' memory failures, reports the stall once, and the page rejects the residency signal with E1109. The supported memory maximum is 1024 MiB; each value above it is a measurement on one device.

## Question

The engine spreads texture uploads over frames, within the upload budget. A texture holds its texels in engine memory until a frame uploads them. When the heap is full, each frame fails with E1109 in `cullFrame` or `recordFrame`. No frame then publishes a draw list, and the renderer uploads nothing.

The texture waits, the next frame fails the same way, and the scene stays on base colors. A page that awaits `engine.texturesResident` never hears of it. The promise neither resolves nor rejects, and the loading screen never leaves.

How does the engine report a stall that no single frame can see?

## Rule

- A stall is at least one texture waiting to upload, and every frame failing for engine memory, for 10 seconds of the scene's time.
- A frame that records, a change in the count of waiting textures, or no waiting texture ends the stall and restarts its clock. The next stall reports again.
- The engine reports a stall once through the sketch core, at once. The page logs the error and rejects `engine.texturesResident`, the waits of each residency group and `engine.sceneBuilt` with it. A later `reached` changes nothing. The frames' own failure for memory reaches `onSketchError` at once too.
- `engine.settled` rejects with the stall too, by the rule for named work that fails ([D-494](D-494-named-work-failure-reaches-the-page.md)). While a preset check or a calibration measures, that rejection waits until it ends. Thus, a loading screen that leaves at the rejection does not show a preset change.
- A check or a calibration that still waits for the scene stops at the stall, with no result, and `engine.settled` rejects at once. The check would otherwise hold that rejection, and the frames fail for memory, so it has no play to measure.
- For the page's signals, a stalled scene never settles: each signal that the stall rejected stays rejected. The engine keeps drawing, and once memory frees, the uploads finish.
- The engine can then find the scene settled. It ends its record of the stall, and the canvas takes `data-null3d-scene-built` and `data-null3d-settled` where it lacks them. A calibration that the game starts after that measures the whole scene, as before the stall.
- A stall that a frame finds after the page stopped the engine reports nothing.
- The engine keeps running. Uploads resume when memory frees, and the frames draw again.
- The supported maximum is 1024 MiB. The `memory` option accepts 256 to 4096 MiB, but a value above 1024 is a measurement on one device.

## Data

The measured memory points come from D-12's tab-memory plan. An 11-inch iPad Pro ran Safari to 2592 MiB and closed its tab at 2624 MiB. A Galaxy S24+ filled the 4096 MiB cap in Chrome and in Brave.

A software renderer can refuse memory earlier. The maximum of every preset stays at 1024 MiB, under half the iPad's lowest failure point.

The browser test is `tests/image/memory-limit.spec.ts`, on the page `tests/pages/texture-stall.ts` and the sketch `tests/pages/sketches/texture-stall-sketch.ts`. The scene makes two 2048 x 2048 data textures with an upload budget of 512 KiB a frame, so many texels wait. The sketch fills the heap after the first frames.

The test expects `engine.texturesResident` to reject with E1109. It also expects the frame count to keep rising. The textures' pending uploads must reach zero once the page frees the heap. A second run frees the heap at 2 seconds, under the threshold, and the signal resolves as usual.

The runner's unit tests are in `packages/engine/src/sketch/runner.test.ts`, and the signal's in `packages/engine/src/page/first-frame.test.ts`. They run with the engine running, as a page that started it, so a stall after a stop reports nothing. They cover a stall with no check, and a stall during the check during play and during a calibration. Each case runs while the check waits for the scene and while it measures.

One more unit test lets the scene settle after the stall, then calibrates it on the game's call.

## Decision

Add a stall detector to the sketch runner. It reads the waiting count that the residency check already reads, and a memory flag that `reportFrameFailure` sets for E1109. It starts a clock on the first failing frame with a texture waiting, and reports once when 10 seconds of the scene's time pass.

The report travels to the page as a `texture-stall` message, from the worker or from a runner on the page. The page rejects the residency signal with the error.

Rejected: stopping the engine at the stall. A full heap often frees, and the frames and uploads recover. A stop would lose a scene that could draw.

Rejected: a page poll of `textures.pendingUploads`. It needs work in every frame from the page, and it still cannot tell a slow upload from one that never comes.

Rejected: reporting from a single frame. A full heap can recover between frames, and the stall is the run of failures.

## Consequences

- `SketchCore` has one more callback, `textureStall`, and the worker protocol one more message, `texture-stall`. The page-drawn runner is wired too.
- E1109's cause, details and fix name the stall, and the fix names the choices: free memory, lower `textureMemoryMiB`, or swap to a smaller scene.
- The engine pages, the loading-screen, performance and phone guides, and the backends and texture pages state the stall and the supported maximum. The develop skill's references state them too.
- The stall allocates nothing in a frame. It makes an error only when it reports.
