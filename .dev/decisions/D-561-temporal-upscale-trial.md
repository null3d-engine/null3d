# D-561: The temporal upscale is a trial that no preset turns on

Status: trial. Built and measured on one Mac with an Apple GPU. The owner decides if it becomes an option of a page. Task: none.

Summary: The engine can draw fewer pixels and rebuild the whole canvas over several frames, but only a switch in the page's address turns it on, and no preset does. In flight it saves a third to two fifths of the frame time at Creek and a fifth to a quarter at the Island, where a held camera gains about 1 ms, and it misses every time mark set before the first run. At half the pixels it looks close to the full size at Creek, and less sharp with more flicker at the Island.

## Question

[D-206](D-206-temporal-resolve.md) dropped the temporal upscaler together with the temporal resolve, because the resolve lost to the presets in motion. Heavy scenes still miss 60 frames a second at High, and their cost follows the pixels. Does an upscaler that keeps the choices of the full size save enough time, and does it look good enough?

## Decision

1. The code stays as a trial behind the address word `?upscale`, which works where the page's switches do. No preset and no page option turns it on. This replaces rule 4 of D-206 for the trial alone.
2. The method is the two-pass form of Snapdragon GSR 2, with the length of the jitter and the map sharpness of AMD's FSR 2.
3. Levels of detail, leaf cards, grass, maps and cut-out edges follow the whole canvas, not the smaller picture.
4. High keeps its full size. A preset may take the upscale only after the owner accepts pairs of pictures and their times.
5. If the owner refuses it, the shaders, the address word and the code in the core go.

## Data

An M3 Max at High, 3,024 x 1,720 pixels, FXAA, by day, on a display of 60 Hz. `bun bench/route-cost.ts --preset high --query upscale=<ratio>` timed Creek at second 90 of its route and the Island at second 49. The Island ran alone on 311886223, with two flights for each row, and the full size ran before and after. Creek ran on the joined branch of that night, 3464dc4b8. A ratio is the side of a drawn pixel over the side of a canvas pixel. The marks were set before the first run.

| Ratio | Pixels drawn | Mark: time left | Creek held | Creek in flight | Island held | Island in flight |
| --- | --- | --- | --- | --- | --- | --- |
| 1, the full size | 100% | - | 49.9 ms | 52.0 ms | 34.4 and 33.9 ms | 49.1 ms |
| 1.41 | 50% | 62% | 33.3 ms, 67% | 34.7 ms, 67% | 33.3 ms | 40.4 ms, 82% |
| 1.63 | 38% | 52% | 33.3 ms, 67% | 31.6 ms, 61% | 33.2 ms | 36.8 ms, 75% |
| 1.73 | 33% | 48% | 33.0 ms, 66% | 29.7 ms, 57% | no steady reading | no steady reading |

A held camera waits for the display, so its times move in steps of 16.7 ms and are coarse. The upscaler's own passes took 3.3 to 6.2 ms at the Island, against a mark of 2 ms.

## Look

Each figure compares with a picture of four times the size. A figure of 1 is as sharp as that picture.

| Figure | Mark | Creek at 1, 1.41 and 1.73 | Island at 1, 1.41 and 1.73 |
| --- | --- | --- | --- |
| Sharp, held | at least 0.85 | 1.06, 0.89, 0.80 | 0.96, 0.78, 0.72 |
| Sharp, in flight | at least 0.85 | 1.05, 0.91, 0.83 | 0.96, 0.90, 0.84 |
| Flicker in flight | at most 0.75 of the full size | 2.36, 1.70, 1.54 | 3.03, 3.21, 3.09 |

Nobody measured the look at 1.63.

## Rejected

- **The upscale at High for every scene.** It misses the marks for time, and two of the marks for the look at the Island.
- **A ratio of 1.73.** It misses the marks for sharp detail in both scenes, held and in flight.

## Limits

- Water and other blended surfaces write no motion, so they show the detail of the smaller picture.
- The trial makes some targets as large as the canvas. A version to ship would need less memory.
- No phone and no other GPU has timed it. Nobody has measured what it adds to the download.
