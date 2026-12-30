# D-561: The temporal upscale is a trial that no preset turns on

Status: trial. Built and measured on one Mac with an Apple GPU. The owner decides if it becomes an option of a page. Task: none.

Summary: The engine can draw fewer pixels and rebuild the whole canvas over several frames. It saves a fifth to two fifths of the frame time, less than the marks that were set before the first run. At half the pixels it looks close to the full size, with more flicker in one of the two scenes. So no preset turns it on, and only a switch in the page's address does.

## Question

[D-206](D-206-temporal-resolve.md) dropped the temporal upscaler together with the temporal resolve, because the resolve lost to the presets in motion. Heavy scenes still miss 60 frames a second at High, and their cost follows the pixels. Does an upscaler that keeps the choices of the full size save enough time, and does it look good enough?

## Decision

1. The code stays as a trial behind the address word `?upscale`, which works where the page's switches do. No preset and no page option turns it on. This replaces rule 4 of D-206 for the trial alone.
2. The method is the two-pass form of Snapdragon GSR 2, with the length of the jitter and the map sharpness of AMD's FSR 2.
3. Levels of detail, leaf cards, grass, maps and cut-out edges follow the whole canvas, not the smaller picture.
4. High keeps its full size. A preset may take the upscale only after the owner accepts pairs of pictures and their times.
5. If the owner refuses it, the shaders, the address word and the code in the core go.

## Data

High at 3,024 x 1,720 pixels with FXAA, by day. Each ratio is a canvas pixel's side over a drawn pixel's. The marks were set before the first run.

| Ratio | Pixels drawn | Mark: least time saved | Saved, first scene | Saved, second scene in flight |
| --- | --- | --- | --- | --- |
| 1.41 | 50% | 38% | 33% | 18% |
| 1.63 | 38% | 48% | 39 to 43%, together with a ratio of 1.73 | 24% |

Look against a reference of many samples: a ratio of 1.41 meets every mark in the first scene. In the second it misses two: it is less sharp under a still camera, 0.78 of the reference against a mark of 0.85, and it flickers more.

## Rejected

- **The upscale at High for every scene.** It misses the marks for time, and two of the marks for the look in one of the two scenes.
- **A ratio of 1.73.** It draws a third of the pixels, and too much of the fine detail is lost.

## Limits

- Water and other blended surfaces write no motion, so they show the detail of the smaller picture.
- The trial makes some targets as large as the canvas. A version to ship would need less memory.
- No phone and no other GPU has timed it. Nobody has measured what it adds to the download.
