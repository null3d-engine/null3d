# D-462: Ambient occlusion's denoise at the shapes' edges

Status: decided and built: the denoise of ambient occlusion reads the 5 x 5 texels around each texel, and keeps its taps on a surface within 1% of the surface's distance from the camera. Found by the look review of the AO test scene. A texel that stands alone, such as a thin blade of grass, takes the occlusion of the surfaces around it.

Summary: The denoise left a comb of dark dots on the wall beside the AO test scene's blue bar, and a dotted line above the boxes' tops. Its disk turned by three.js's matrix, which is no rotation and squeezes the disk toward a line, and it took taps up to 2 world units from a surface's plane, so a box's front took the wall's occlusion. A dense 5 x 5 blur, which holds each of the horizon step's 25 turns once, and a tolerance of 1% of the distance remove both: 14 dots to 0, and the bar's front 2.9 levels darker at its sides to none. It keeps the contact shadows' strength, and matches three.js as closely as before.

## Question

The AO test scene (`bench/scenes/ao.ts`, drawn by `tests/pages/sketches/ao-sketch.ts`) showed dark dots on the wall along both long sides of the blue bar, one texel each, about 5 texels apart. A dotted dark line ran above the top edges of the green box and the bar. Both were in the pictures before and after D-463. What makes them, and what removes them without weakening the occlusion?

## What causes it

- The horizon step does not. A model of the steps on the CPU (the scene's depth by ray casting, then the copy, the horizon search, the denoise and the opaque pass's read) puts the dots at the same pixels as the GPU picture: rows 130, 140, 146 and 156 beside the bar. In the model, the horizon step's output down the wall column next to the bar is even (46% to 49% open). The dots appear in the denoise.
- The denoise turned its disk of 16 taps at each texel by `mat2x2f(swing.x, -swing.y, swing.x, swing.y)`, as three.js's `PoissonDenoiseShader` builds its matrix from its noise. That matrix is no rotation. It maps the disk onto an ellipse whose width runs from the whole disk to a line, in a direction that changes from texel to texel. Beside an edge, a line across the edge loses half its taps to the other surface, and a line along it keeps all of them on the wall, where the occlusion is darkest. So the texels next to the edge alternate between dark and light. A true rotation alone removes the comb on the GPU (14 dots to 0).
- The denoise also took a tap when its distance from the surface's plane was under 2, three.js's `depthPhi`, in world units. The bar's front faces the same way as the wall and stands 0.55 m in front of it, and the green box's front 0.85 m. Their taps passed with weights of 0.72 and 0.57. The wall's occlusion spread onto the bar's front, and the front's openness onto the wall's dark strip beside it.
- Above the green box, the box's top is one pixel tall. Where the copy's texel row samples the wall there, its pixels take the nearest texel, the wall's, so the line above the box shows the wall's dots. With the dots gone, that line is even.

## Rule

- No dots beside the shapes' edges, and no occlusion from one surface on another.
- Keep the contact occlusion at every crease and base, and the denoise's smoothing on open and curved surfaces. The closer to a drawing without noise, the better.
- Stay within three.js's parity limit for ambient occlusion (1% of the pixels).
- No new pass.

## Data

The AO test scene on a Mac with an Apple GPU (Apple M-series, `apple metal-3`), the pinned Chrome for Testing through the picture tests on WebGPU, 640 x 360, `ao-wide` against `ao-off` drawn in the same run. Base: `84467cabc` (D-463's branch). Each change of `ao.wgsl` was drawn alone, at a 5-minute load of 5 to 17.

- Dots: the pixels of the wall beside the bar and above the tops that the picture spec finds darker by more than 5 levels than their own surface two pixels away on every line.
- Spread: how much darker the three pixels at each side of a row of the bar's front are than its middle, in levels.
- Off: the mean absolute difference of the darkening from a drawing without noise (25 turns per texel, no denoise), in percent, over the whole frame and over the floor around each of the three spheres.
- Floor: the mean darkening in the floor's darkest strip under the big sphere, in percent.
- Noise: the RMS of the darkening minus its 5 x 5 mean on the big sphere, in levels.

| `ao.wgsl` | Dots | Spread | Off, frame | Off, spheres | Floor | Noise |
| --- | --- | --- | --- | --- | --- | --- |
| Base | 14 | 2.94 | 0.14 | 1.85, 2.51, 2.70 | 10.0 | 0.298 |
| True rotation alone | 0 | 4.02 | 0.16 | 2.11, 2.81, 3.09 | 8.8 | 0.265 |
| 2% tolerance alone | 25 | -0.03 | 0.12 | 1.82, 2.45, 2.65 | 10.0 | |
| True rotation, 1% tolerance | 0 | -0.03 | 0.14 | 2.06, 2.71, 2.99 | 8.8 | 0.259 |
| 5 x 5 texels, 1% tolerance (chosen) | 0 | -0.03 | 0.12 | 1.85, 2.65, 2.64 | 9.7 | 0.245 |

Against three.js's `GTAOPass` (`bun run parity -- --scene ao-default,ao-wide`, same machine, 5-minute load 25 to 28), the share of pixels that differ:

| `ao.wgsl` | Default: WebGPU, compat, WebGL2 | Wide: WebGPU, compat, WebGL2 |
| --- | --- | --- |
| Base | 0.020%, 0.003%, 0.020% | 0.059%, 0.021%, 0.058% |
| True rotation, 1% tolerance | 0.026%, 0.004%, 0.025% | 0.066%, 0.027%, 0.063% |
| 5 x 5 texels, 1% tolerance | 0.020%, 0.003%, 0.020% | 0.060%, 0.026%, 0.059% |

## Look

The 5 x 5 blur looks best. The wall beside the bar and above the boxes shades evenly, the bar's front keeps its own color up to its edges, and the dark strip where the wall meets each shape is stronger, closer to the drawing without noise. A fresh look reviewer judged the true rotation better than the base in every AO picture. The one loss the reviewer found, the floor's contact shadow under the spheres 10% to 15% weaker, comes from the rotated disk's wider blur. The 5 x 5 blur keeps that shadow at the base's strength.

A second fresh reviewer judged the 5 x 5 blur against the base in every picture that moved: better in the eight AO pictures, the same or a little better in the grass and plant scenes, worse in none, and no grid or block pattern. At a quarter of the render size (`ao-quarter`), the soft floor shadow around the spheres is 15% to 30% lighter. There the base's tolerance of 2 world units took the taps of the spheres' dark lower sides into the floor's blur, and the share of the distance keeps them apart.

## Decision

- Read the 5 x 5 texels around each texel. The horizon step turns its slices by three.js's 5 x 5 magic square, so these texels hold each turn once, and on an even surface its noise averages out whole. Every texel blurs over the same square, so no direction is favored at an edge.
- Take a tap within 1% of the surface's distance from the camera from its plane, the share that the contact shadows' blur already used. One weight now serves both blurs, and the settings drop the depth tolerance and the disk's radius. A share holds at every scale of scene, where a tolerance in world units passes the faces of a small scene and splits a large one's surfaces.
- It reads 24 texels where the disk read 16. The texels lie side by side, so the reads share the texture cache.
- Rejected: the true rotation of three.js's disk, which removes the dots but blurs the contact shadows wider and weaker, and moves further from three.js; the tolerance alone, which leaves the comb.
- The prototype page's copy of three.js's denoise (`proto_s3_ao.wgsl`) keeps three.js's disk and tolerance. It reproduces three.js's technique for the figures of D-280.

## Texels that stand alone

The horizon step rebuilds each texel's normal from the depth beside it. A blade of grass far off covers a texel or two, so its depth holds no slope and its normal comes out false and steep. The blade then hides itself, and a dark dot stands on open ground. True normals on such texels remove 86% of the darkness in a model of the steps on the CPU, which matches the GPU's picture at a correlation of 0.87.

- **The mark.** A texel stands alone when, along the screen's x or y, no two texels in a row on either side continue its surface within 0.2% of its distance. That covers surfaces up to two texels wide, and the middle of one three wide. The horizon step marks the texel with a negative occlusion.
- **The lenders.** The denoise takes the mean occlusion of the unmarked taps within 3% of the texel's distance. A tap lends only where the texel does not lie behind the tap's own surface by more than 0.2% of the distance. Ground between two blades lies on the ground around it, so it takes that ground's light. The floor of a gap between tiles or planks lies below them, so it takes nothing.
- **It only brightens.** The texel takes the lent mean where that is brighter than its own value. One tap with a false normal cannot darken the texels around it.
- **No new pass, target, texture read or setting.** The mark travels in the sign of a value that the target already holds.

The test draws thin blades on flat ground, in the ground's own color, and a thick field of long blades (`tests/pages/sketches/ao-blades-sketch.ts`, 1600 x 900, on a Mac with an Apple GPU, `apple metal-3`). A dot is a pixel more than 5 levels darker than the same picture without occlusion. A blot is one more than 60 levels darker, through a lens of 25 degrees with a radius of 0.25. The gaps are 3 to 6 pixels wide and 4 cm deep, 5 m from the camera (`ao-gaps-sketch.ts`). The figures read WebGPU, compat, WebGL2.

| | Dots under thin blades | Thick field's shade | Blots | Least shade of a gap |
| --- | --- | --- | --- | --- |
| Every texel keeps its own occlusion | 35,321, 33,438, 32,715 | 0.430, 0.433, 0.433 | not drawn | not drawn |
| Any near tap lends, darker or brighter | 2,600, 2,349, 2,495 | 0.430, 0.434, 0.434 | 200, 199, 165 | 0.00, 0.00, 0.00 |
| The rule | 2,315, 2,114, 2,263 | 0.424, 0.428, 0.428 | 2, 2, 10 | 0.24, 0.24, 0.24 |

In a second scene of such gaps, 1 to 14 pixels wide, the rule gives the same shade as a shader where every texel keeps its own. A deck of planks with gaps 1 cm wide and 3 cm deep keeps 86% of its shade. The limit grows with the distance, so gaps this shallow lose their shade past about 15 m, where each is less than a pixel wide.

A camera that moves 8 mm a frame over the thin blades changes the picture by a mean of 1.01 levels a frame on WebGPU where every texel keeps its own occlusion, and 0.34 with the rule, at a radius of 0.25. On WebGL2 the figures are 0.97 and 0.33.

Rejected:

- Such a texel stays open, with no occlusion. The thick field then loses nearly all its shade, since most of its texels stand alone.
- Such a texel faces the camera. More dots show than with the false normal.
- The mark leaves out texels that lie behind their neighbors. The ground between two blades then keeps its false normal, and 9,113 dots show on WebGPU.

The GPU time of the mark and the mean has no measurement yet.

## Consequences

- `crates/null3d-shaders/wgsl/ao.wgsl`: the 5 x 5 blur and the shared plane weight. `crates/null3d-render/src/ao.rs`: the denoise's settings hold the luma and normal tolerances.
- `tests/image/ao-shade.spec.ts` checks the dots and the spread on every tier. The base shader fails it on all three, and the fix passes. It checks the thin blades, the thick field, the long lens and the narrow gaps there too. The pictures with ambient occlusion are drawn again.
- `docs/concepts/post-processing.md` says how the blur keeps to a surface, and `.dev/image-tests.md` holds the parity figures.
