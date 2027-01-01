# D-556: Every preset below Ultra smooths edges with FXAA, on every device

Status: decided by the owner and built. It replaces the anti-aliasing rule of [D-498](D-498-msaa-on-low-phones.md) and the MSAA that Medium and High drew with. Open: the GPU time of both modes at Medium, at Medium and High on phones and tablets, and at one device pixel per CSS pixel, which no run has measured.

Summary: Low, Medium and High draw with FXAA on desktops, tablets and phones, and Ultra alone keeps MSAA 4x. In two heavy scenes at High on an M3 Max, MSAA made the opaque pass 1.6 to 1.8 times as long, which is 18 to 35 ms more. In light scenes it cost next to nothing. The price is the look: lines thinner than a pixel break into dots, more so in motion. A page with such lines asks for `antialias: 'msaa'`.

## Question

Medium and High drew with MSAA 4x, and so did Low on phones that keep the samples in tile memory. MSAA is close to free in a light scene. What does it cost in a heavy one, and which preset should pay for it?

## Rule

The presets that the engine picks by itself must hold the frame rate in most scenes that an app shows. That includes heavy scenes, on every kind of device. A loss in the picture is allowed where the owner has seen it and accepts it. The mode stays one row of the preset table, the same on every device, so an app sees one look and a later technique can take the row.

## Data

The opaque pass of one held view of each scene, at High, by day, on WebGPU in Chrome on a Mac with an M3 Max, 3024 x 1720 device pixels. GPU time in ms. Two values are the first and the last reading of one run.

| Scene and view | MSAA | FXAA | MSAA over FXAA |
| --- | ---: | ---: | ---: |
| Creek at 90 s | 45 to 46 | 27.5 | 1.7 |
| Creek without its soft shadows | 26.6 | 16.6 | 1.6 |
| Creek without its plants | 26.5 | 15.9 | 1.7 |
| Island at 49 s | 78.7, 79.3 | 43.8, 46.0 | 1.7 to 1.8 |
| Island without its soft shadows | 48.3 | 26.7 | 1.8 |
| Island with `cardThinning` at 24 | 60.4 | 36.2 | 1.7 |

The time between frames fell from 99 to 67.5 ms in Creek and from 118 to 82 or 83 ms in Island. The display ran at 60 Hz, so these times move in steps of about 17 ms, and the pass is the better figure.

In light scenes the two modes cost about the same on a Mac: S4, the town, took 1.9 ms with MSAA and 1.8 ms without on WebGPU at Medium ([D-89](D-89-webgl2-texture-units.md)). The thin test scene took 1.84 ms both ways ([D-129](D-129-temporal-anti-aliasing.md)). On phones at Low, MSAA changed S4 by -0.33 to +0.56 ms. It cost Creek 17 to 21 ms on a Pixel 9 ([D-498](D-498-msaa-on-low-phones.md)).

So MSAA is a factor on the light of a scene, not a fixed price. The more light each pixel takes, the more it costs. The factor stays near 1.7 without soft shadows and without plants, so no one effect is to blame.

How the data was produced: `bun bench/route-cost.ts` at commits 4d386ff29 (Creek) and b81986ecd (Island), with `?aa=msaa` and `?aa=fxaa`. Each page held its camera and its clock.

What the figures do not show:

- The runs used the examples' shader list, which a desktop at High had never drawn with FXAA. Three pages of the two scenes, with every warning printed, named no missing shader.
- Medium's opaque pass took 48.6 ms in Creek with MSAA. It was not timed with FXAA.
- No phone or tablet was timed at Medium or High.

## Look

MSAA looks better. FXAA has one sample in each pixel and smooths the finished picture, so it cannot restore what that sample missed:

- **Lines thinner than a pixel break into dots:** wires, clothes lines, railings, fences, masts, thin twigs, and small text that stands in the scene. The dots crawl when the camera moves, so the loss is larger in motion than in a still.
- **Cut-out leaves lose their soft edges.** Alpha to coverage needs several samples. With one, a leaf's pixel is whole or empty, so far crowns look thinner and noisier.
- **A plant can change its weight where it swaps to its far card.** FXAA draws the thin leaves of the mesh thinner than the card shows them. The picture tests that compare a plant with its card draw with MSAA, so no test sees this step. Its size has not been measured.
- **Long edges that are almost level keep small steps**, because the engine's FXAA reads only the nearest pixels.
- **A transparent canvas can show stepped outlines.** FXAA compares colors and not the alpha.
- **The textures of scene passes and reflections get no smoothing.** They draw with the scene's samples, now one, and FXAA runs in the canvas's final pass alone. So a minimap keeps stepped edges, and so does a flat mirror. Water that bends its reflection hides them. FXAA for these textures needs a pass of its own for each of them, in linear color, which the final pass does not write. No picture has shown that a scene needs it.
- **The line around outlined objects shows steps.** Its mask has the scene's samples, and the final pass draws the line after FXAA, as sharp as the mask's own edges.

Large edges look smooth in both modes. The loss shows least on a dense screen, where a line covers more device pixels.

This record departs from hard rule 40, which takes the better look, by the owner's word. The owner compared stills and moving pictures of both modes in the two heavy scenes at High and accepted FXAA. The owner also asked for it on phones and tablets, for their frame rate.

## Decision

- **Low, Medium and High draw with FXAA, and Ultra with MSAA 4x**, on every kind of device and every GPU path. The engine never picks Ultra by itself, so only a page or a player that asks for quality first pays for MSAA.
- **The page's `antialias` option and the `?aa=` switch win**, as before.
- **A page asks for `antialias: 'msaa'`** where thin lines carry the picture: wires, fences, railings, thin twigs or text in the scene.
- **The memory rule stays** ([D-450](D-450-mobile-fxaa-without-transient-attachments.md)). A phone or tablet on WebGPU without transient attachments draws FXAA where Ultra or the page asks for MSAA. On WebGL2, the engine cannot tell, and Ultra keeps MSAA there.
- **The lowest quality tier keeps the mode of its preset.**
- **FXAA checks the hue of its blend, and not only the brightness.** Where an edge ends at a post of another color, the taps along the edge reach the post. A hue of about the same brightness passed FXAA's own test, so a red post drew red lines up to 4 pixels into the gray edges behind it. Now a blend may show no hue that the pixel and its four diagonal neighbors lack: the wide blend steps back to the narrow one, and the narrow one to the pixel's own color. The margin is 2% of the brightest of the five, so the rounding of the packed HDR format and a smooth change of hue do not count. The check reads no more texels. Its GPU time has not been measured.
- **In compatibility mode the presets stop at Medium, so MSAA comes only from the page.** The mode then starts in HDR color. The move from the 8-bit path to HDR color, and the bounce light's measure that can move it back ([D-499](D-499-every-preset-on-every-path.md)), serve a page that asks for MSAA.

What else changes with the mode:

- The scene's color and depth have one sample in place of four, on the screen and in mirrors, so the frame needs less GPU memory.
- Water, soft particles and decals read the true depth of a pixel, and not the first of four samples.

Rejected:

- **MSAA at Low on phones with tile memory, until a frame copies its scene (D-498).** Its cost was small in the phone town and large in Creek, and the owner wants the frame rate first there too. The switch in the middle of a run also gave one page two looks.
- **FXAA only in the scenes that need it.** Each heavy app would first be slow, and its developer would have to find the setting.
- **A choice by measure at the start.** One computer could show two looks from one day to the next, and a scene that grows heavy later is judged wrong.
- **A fixed margin for the hue.** A script ran the shader's steps on a CPU. A margin of 0.004 changed 5.2% of the edge pixels between noisy colors by more than 4 levels, and 0.02 let red posts color the edges again in a dark scene. The margin that grows with the brightness changed 1.9%, and its posts stayed clean in both scenes.
- **MSAA kept at one device pixel per CSS pixel.** Its breaks show most there. It is one more rule to explain, and no picture has shown the need.

## Consequences

- `packages/engine/src/quality/presets.ts` holds the row. `antialiasChoice` in the chooser, the switch in the middle of a run (`watchSceneCopy`) and the core's `sceneSamplesLeaveTiles` are gone.
- The picture references keep MSAA. `tests/pages/image.ts` asks for it, and `REFERENCE_ANTIALIAS_SWITCH` in `bench/lib/parity.ts` does for the pages of their own, the parity pages and the comparisons of two builds. The `preset-mode-` tests draw the mode of the preset itself ([image tests](../image-tests.md)).
- The GPU check keeps MSAA, because the fault it was made for shows only there. One more row runs S4 at High with the mode that High ships, so the check times FXAA too ([D-109](D-109-gpu-time-guard.md)).
- three.js draws four samples in the comparisons, so null3D's benchmark pages ask for MSAA themselves, at every preset ([D-52](D-52-intent-parity.md)). `antialias=preset` leaves the mode to the preset, and the runs that measure a preset add it. The example comparisons ask for MSAA already.
- A held recording of a shader list runs Low, High and Ultra, so it holds the words of both modes. The examples' list must be recorded again: a desktop now draws at High words that only Low drew before.
