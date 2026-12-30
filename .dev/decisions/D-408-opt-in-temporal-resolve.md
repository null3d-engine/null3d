# D-408: Temporal anti-aliasing as an opt-in render option

Status: decided by the owner for the Falmouth boathouse client. The resolve is built and public through `post.set({ taa })`. It is off by default, and no quality preset turns it on. D-206's ruling against a preset's use stands; this record adds the opt-in case that a client asks for. Task: Falmouth boathouse AAA fixes.

Summary: A sketch may turn on the temporal resolve that D-206 measured and left out of the presets. On a detailed floor under a slow drag, it at least halves the mean change between frames that follow one another: 4.29 to 1.63 8-bit luma levels on WebGPU, and 4.28 to 1.52 on WebGL2, at a feedback of 0.98. The first still frame after the drag lies within 1.36 and 1.87 levels of the settled one, and a still frame is byte-identical in two runs.

## Question

D-206 dropped temporal anti-aliasing because it lost the quality bar at every preset, and the owner ruled that the engine carries on without it. A client on a moving camera sees a polished stone surface shimmer, and the still-camera accumulation cannot help a moving view. Does the resolve ship as an option that a sketch turns on for itself?

## Rule

It ships only as an opt-in with these properties:

- Off by default, and no preset or demo turns it on. While it is off, it declares no pass, makes no texture and downloads no shader.
- On both GPU paths, a moving camera's mean frame-to-frame change at least halves against the same scene without it.
- A still frame after the camera stops stays within 3 levels of the settled frame, and a still frame is byte-identical between two runs of the same frames.

## Data

The scene is 480 x 270, drawn without MSAA or FXAA, with a 128 x 128 noise map repeated across a floor without mip levels. The camera turns 0.002 radians a frame for 21 frames and then holds, and the page draws at two frames a second. The drag pins each step and captures the next frame. The still run hashes frames 60 and 70 and averages one frame per jitter offset for its settled view, in `tests/image/taa-motion.spec.ts`.

| Measure | Without the resolve | With the resolve | GPU path |
| --- | --- | --- | --- |
| Mean change between frames of the drag, in 8-bit luma levels | 4.29 | 1.63 | WebGPU |
| Mean change between frames of the drag, in 8-bit luma levels | 4.28 | 1.52 | WebGL2 |
| Change from the first still frame to the settled one, in levels | | 1.36 | WebGPU |
| Change from the first still frame to the settled one, in levels | | 1.87 | WebGL2 |
| Two runs of frames 60 and 70, held camera | | byte-identical | both |

The runs were headless in Chrome for Testing on this checkout, with the pinned preset High, on a Mac's GPU. The figures are behaviour measures, not timings, so a busy machine changes no row. The test prints each figure to its run's log.

D-206 holds the resolve's quality against a 64-sample reference and its cost, and those figures stand. The resolve stays softer at rest than MSAA, which the presets from Medium up drew then and Ultra draws now ([D-556](D-556-fxaa-below-ultra.md)).

## Look

At rest, the still-camera accumulation and MSAA draw the sharper, cleaner picture, which is why no preset turns the resolve on. On a moving camera, the alternatives are the frame's own samples, which shimmer, or the resolve, which smooths them and leaves a short trail. The resolve looks better there. Rule 40 takes the better look for each use, so the option exists and the default keeps the better resting look.

## Decision

Ship the resolve as `post.set({ taa })`, off by default, with the settings that the prototype already had. The option is rejected on by default: D-206 measured it softer than the presets, and with more smear while the camera moves. A preset that turns it on anywhere is rejected for the same reason, and because a resting scene already gets a sharper picture from the accumulation.

## Consequences

- `TaaSettings` is public, and `PostSettings.taa` takes it. The docs describe the resolve and its limits, and the three.js mapping no longer says the engine has none.
- Its shaders stay first-use files, so a page that never turns it on downloads none of them.
- The tests are `tests/image/taa-motion.spec.ts`, with the page `tests/pages/taa-motion.ts` and its sketch.
- A demo that shows the resolve, and its picture references, are not built in this branch.
