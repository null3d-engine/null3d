# D-594: Overlays draw over the finished picture

Status: decided and built. The GPU and CPU times are measured on a Mac with an Apple GPU, a Galaxy S25 and an iPad. The times on the phone are over the proposed budget, and the newest shaders are not timed yet.

Summary: `scene.createOverlay({ layers })` draws the objects on its layers after the tone curve and the upscale, in the render pass that writes the canvas. The colors and the texels come out as the sketch gave them, at every render scale. A page without an overlay records the same draw list as before and downloads no extra shader.

## Question

How does a sketch draw text, panels and icons with the engine, so that they keep their sRGB colors and stay sharp at every render scale?

## Rule

- An unlit color shows within 1 level of 255, for opaque and for blended surfaces, with every effect on.
- A quad whose texels lie on the canvas's pixels shows those texels unchanged, from the lowest render scale to 1.
- A frame that ends with the final pass stores the canvas once, and an overlay adds no full-size target.
- A page with no overlay pays nothing: no pass, no target, no extra shader download, and the same draw list.
- A change of the overlay alone shows in the next frame, and does not restart the still-camera accumulation.
- The proposed budget is 0.5 ms of GPU time on a Galaxy S25 class phone at its full pixel ratio, for 1,000 textured quads and 20 panels that cover half the canvas.

## Data

Text of 12, 16 and 24 CSS pixels, drawn white on a panel of `#14202e`. The device pixel ratio is 2, in Chromium with SwiftShader. The reference is the browser's own painting of the same text. "Edges" is the sum of the squared steps between neighbouring pixels, as a share of the reference's. "Largest difference" is over every channel of the panel, of 255.

| How the text is drawn | Edges, WebGPU | Largest difference | White shows as | Edges, WebGL2 | Largest difference | White shows as |
| --- | --- | --- | --- | --- | --- | --- |
| Opaque plane, scale 1, MSAA | 100.0% | 3 | 255 | 100.0% | 1 | 254 |
| Opaque plane, scale 1, FXAA | 63.8% | 185 | 255 | 64.1% | 186 | 254 |
| Opaque plane, scale 0.5, FXAA | 31.7% | 206 | 255 | 31.7% | 206 | 254 |
| Blended plane, scale 1, FXAA | 45.6% | 168 | 186 | 45.9% | 168 | 185 |
| Opaque plane, scale 0.5, FXAA, bloom of 0.2 | 38.6% | 174 | 250 | 38.7% | 174 | 249 |
| Overlay, scale 0.5 | 100.0% | 1 | 255 | 100.0% | 1 | 255 |
| Overlay, scale 0.5, bloom of 0.2 | 100.0% | 1 | 255 | not run | not run | not run |

WebGPU compatibility mode gives the overlay with bloom 100.0%, 1 and 255 too.

`tests/pages/overlay-text.html` measures these, and `tests/image/overlay.spec.ts` runs it. `tests/pages/overlay.html` checks the colors, a checkerboard of one-pixel squares, the order, the blending, two views, a resize, a new pixel ratio and a lost device. It compares the picture at scales of 1, 0.5 and 0.25 channel by channel. The dither of the black scene around the menu may differ by 2 levels.

Frames that a resting view draws before it rests again, on the same page:

| Change | WebGPU | WebGL2 |
| --- | --- | --- |
| An object of the overlay moves | 1 | 1 |
| An object of the scene moves | 66 | 67 |

`crates/null3d-render/tests/overlays.rs` replays the draw lists of both frame builders. An overlay adds no render pass after HDR color, and none after 8-bit color with FXAA. It adds one after the 8-bit path's MSAA resolve. That also holds for a resting view whose render scale can drop.

Sizes after Brotli, from `bun run build` on Linux:

| Core | With overlays | Budget |
| --- | --- | --- |
| Several threads, WebGPU | 583.0 KB | 584 KB |
| One thread, WebGPU | 582.5 KB | 584 KB |
| Several threads, WebGL2 | 567.9 KB | 569 KB |
| One thread, WebGL2 | 567.7 KB | 569 KB |

Two functions hold one copy for all their callers, to make this room. They are the layout of the sorted draws and, on WebGL2, the record of them. Code that runs at the start or when the scene's set-up changes is compiled for size. A native frame that rebuilds the WebGL2 layout of 20,000 objects takes 7.2 ms that way. It takes 7.1 ms compiled for speed.

`bun run bench:allocation --overlay` moves 600 letters over S1 and changes their colors in every frame. On WebGL2 with SwiftShader, the two workers allocate 232 and 177 bytes per frame. They allocate 237 and 179 without the menu, so the overlay adds none.

### GPU and CPU time

`tests/image/overlay-cost.spec.ts` and the `overlay` device plan turn a menu on and off in one run: 1,000 letters that all change in every frame, on 20 panels that cover half the canvas. The canvas has the screen's full pixel ratio. A second pair has no menu. It draws the same pixels of the scene on a canvas of half the width and height, and on the whole one. The table gives what the "on" side adds to a frame.

| Device and canvas | GPU path | Menu, scene at scale 1 | Menu, scene at scale 0.5 | Full-size canvas, no menu |
| --- | --- | --- | --- | --- |
| MacBook Pro, M5 Max, 2880 by 1800 | WebGPU | 0.72 to 0.75 ms | 0.62 to 0.67 ms | 0.98 to 0.99 ms |
| MacBook Pro, M5 Max, 2880 by 1800 | compatibility | 0.69 to 0.71 ms | 0.66 to 0.68 ms | 0.76 to 0.78 ms |
| MacBook Pro, M5 Max, 2880 by 1800 | WebGL2 | 0.73 ms, one run | 0.68 to 0.69 ms | 1.02 ms |

On the M5 Max the menu adds 0.05 to 0.22 ms of CPU time on the busiest thread, for the write and the upload of 1,000 rows. The frames held 60 Hz, a light load for that GPU, so its clock can be low and its times long. The run is in [the record](../tested-devices/macbook-pro-chrome/20270102-152717-overlay-cost.md). Its canvas has about 2.6 times the pixels of a Galaxy S25's.

On a Galaxy S25 with WebGPU, at 1080 by 1864 pixels, the menu added 1.25 ms of GPU time at a render scale of 1 and 2.23 ms at 0.5 ([record](../tested-devices/galaxy-s25-sm-s931b-chrome/20270102-154857-overlay.md)). That is over the proposed budget. The full-size canvas with no menu added 1.20 ms. On an iPad of the 10th generation, the pass that holds the menu took 2.53 and 2.14 ms longer ([record](../tested-devices/ipad-10th-generation-safari/20270102-155436-overlay.md)). WebGL2 has no GPU timer on either.

All of these times are from before a change to the shaders. An unlit custom material on an overlay computed the scene's fog, tone curve and vignette for every pixel, and then wrote the overlay's color in place of the result. It now takes one branch or the other.

S1 with a menu of 600 letters (`?overlay`) cannot give this cost. Its runs with and without the menu are separate, and on the same computer the GPU time of a run without it went from 2.51 to 3.89 ms.

## Look

The overlay's text equals the browser's own painting to the eye and within 1 level. The same text in a scene at half the render scale has gray, blurred letters. `docs/images/api/overlays/text-in-scene-and-overlay.webp` shows both, enlarged. In the paint shop demo the car gets softer at a render scale of 25%, and the menu over it does not change.

## Decision

Objects on the layers of an overlay leave the scene, and the overlay draws them inside the final pass's render pass.

- **API.** `scene.createOverlay({ layers, camera })` returns an `Overlay` with `setEnabled`, `setCamera` and `destroy`. A scene takes up to 4, and a later one covers an earlier one. The mask cannot include layer 0, where every object starts.
- **Units.** Without a camera, one unit is one CSS pixel. The origin is the canvas's top-left corner, x points right and y points up, as in the scene. The engine makes the camera from the canvas's size in each frame, so a resize needs no code.
- **Order.** `setRenderOrder` orders the objects, lower first. Instance, sprite, point and line batches have the call too. Objects of one order draw as single objects, then batches, and the rows of a batch draw in row order. There is no depth test.
- **Colors.** The shaders write display sRGB, and the GPU blends those values, as a browser blends HTML over a canvas. Custom materials with `fn unlit` use their tone-mapping builds with a tone mapping of their own that leaves the color alone. The engine's unlit and sprite materials have small templates of their own, which load when a page makes its first overlay.
- **The pass.** The frame graph joins the overlay to the final pass's render pass. The still build is declared right before the final pass, so a resting view keeps the one render pass too. The 8-bit path with MSAA ends with a resolve, so there the overlay takes one more pass, which loads the canvas.
- **Still views.** The overlay's uploads have an arena of their own and marked words in the draw list. The comparison that finds a still view skips them. An overlay that changed draws the next frame from the kept history. A group or a camera has no mesh, so its move alone does not count as a change of the scene either.
- **What it refuses.** Lit materials, lines, particles and posed meshes draw nothing in an overlay, and development builds report E1227. Raycasts, picks and the bounce light's view check leave the overlay's objects out.

Options rejected:

| Option | Reason |
| --- | --- |
| `frame: 'post'` for `scene.addFeatureDraw` | A sketch would write its own draws for textured quads, and could not use its meshes, batches, sprites and materials |
| A render order that puts an object after the final pass, with no overlay object | It gives no place for a camera, and hiding a whole menu needs a loop in the sketch |
| A transparent target at the canvas's size, blended over the picture | It needs a second full-size target, and a phone's GPU writes and reads it in each frame |
| The scene's own HDR shaders with a mask that the final pass reads | The mask holds one surface per pixel, so blended text takes the curve ([D-200](D-200-tone-mapped-flag.md)). The text also draws at the render scale |
| y pointing down, as in HTML | The textures and the planes of the engine point up, so each quad would need a flip |
| Lit objects in an overlay | They need lights, shadows and depth of their own. A render target shows a lit object in a menu |

## Consequences

- An object that moves between a layer of the scene and a layer of an overlay rebuilds the engine's tables. An overlay that comes or goes does too. `setEnabled` and `setVisible` rebuild nothing.
- A material or a texture that the overlay shares with the scene counts as a change of the scene, so the accumulation starts again when it changes.
- On WebGL2 a batch made with `dynamic: true` uploads every row in each frame, on an overlay too.
- The canvas must have the screen's full pixel ratio for sharp text on a phone. Every page that uses this pays for the full-size final pass, with an overlay or without one.
- A text add-on can draw its quads in an overlay with no change of the engine.
