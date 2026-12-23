# D-511: Local exposure

Status: proposed. Built: the setting, its steps and their shaders, on all three GPU paths. The GPU cost is still to be measured, and the owner's ruling is pending. Gap 2 of the [image guide](../aaa-image.md).

Summary: `post.set({ localExposure })` lifts the dark places of one picture and dims the bright ones, and keeps the contrast inside each place. Three small steps of a fixed size measure the brightness around each pixel, with a bilateral grid that keeps edges. The final pass applies one gain per pixel, before bloom's glow and the tone curve. By default dark places keep 70% of their distance from middle gray and bright ones 85%. It is off by default.

## Question

One exposure cannot show a shaded lane and the bright sky above it. Automatic exposure ([D-148](D-148-automatic-exposure.md)) picks the better one for the whole picture, and the other place still turns black or white. Which method brings the two closer without a halo, a flat look or a flicker? Where does it run, and how does a sketch keep a night dark?

## Rule

- The better look wins ([hard rule 40](../../AGENTS.md#hard-rules)), within the frame budget of each preset.
- The contrast inside a place stays: a wall's texture must not fade.
- No glow along a dark edge in front of a bright sky, and no flicker where thin leaves cross it.
- Black stays black, and a night can stay a night.
- Off, it changes no pixel, and adds no step, no texture and no shader download.

## Options

### How to find the brightness around a pixel

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a wide blur of the brightness | One value for each place, over every edge | Rejected alone. A soft glow of about 35 of 255 levels ran along Creek's skyline |
| B: a bilateral grid | A few cells across the picture times 16 slices of brightness. A dark leaf reads other dark places near it, not the sky | Rejected alone. It keeps edges, and it turns the shade and the light toward the same gray |
| C: 40% of B and 60% of A, as Ghost of Tsushima mixes them | Edges stay, and each side keeps some of its own light | Chosen. At the default shares, the glow is about 4 of 255 levels |
| D: exposure fusion over a pyramid | Blends three exposures of the picture at each scale | Rejected. It needs a chain of full-size passes, and its strength is harder to tell a sketch |

### Where the gain applies

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a full-screen pass of its own | Reads and writes the whole picture once more | Rejected. A phone pays for the whole picture's bytes twice |
| B: inside the final pass | Three more reads for each pixel | Chosen |

### How a night stays dark

A night view and a shaded lane by day hold the same light, five to six stops under middle gray. A limit on the lift, or a lift that fades with depth, treats both the same. Island's night square and its tree tunnel showed this. The picture's mean does not tell them apart either, since the night with its lamps was the brighter of the two. So the sketch says it: `shadows: 1` leaves dark places alone, and bright places still dim.

## Decision

Three full-screen steps, in `local_exposure.rs` and `local_exposure.wgsl`:

1. **Light**, 240 x 140: the mean stops of the picture under each texel, after automatic exposure's factor. Each texel reads 16 filtered taps close together, so a thin leaf that moves changes the mean smoothly. The color's coverage is its weight, so the empty part of a transparent canvas counts for nothing.
2. **Grid**, 96 x 56: 24 x 14 cells times 16 slices of one stop, as four by four tiles.
3. **Atlas**, 96 x 84: the grid blurred over cells and slices, and beside it a wide blur of the light image. One texture holds both, so the final pass takes one more binding.

A tall picture takes the same sizes turned. The final pass reads two slices of the grid and the wide blur. Where few pixels nearby have the pixel's brightness, the wide blur takes over.

- **Order.** The steps read the color that the final pass reads: after MSAA's resolve, temporal anti-aliasing, custom effects and depth of field. The gain comes after automatic exposure and FXAA. It comes before bloom's glow, the vignette, the tone curve and the grading.
- **Automatic exposure** meters the picture without the gain, so the two cannot drive each other.
- **Bloom** reads the light without the gain, so a lamp's glow keeps its size.
- **No history.** A frame depends on nothing before it. A cut needs no reset, and nothing pumps.
- **Views.** The canvas counts as one picture. In a split screen, a bright view changes a dark one near their shared edge.
- **Fold.** Custom effects do not fold into the final pass while local exposure is on, because the steps must measure the picture that they leave.
- **Presets.** Every preset draws it alike, since its size is fixed.
- **8-bit color** draws none, as with bloom and automatic exposure.

## Data

The cost is counted, and no GPU time is measured yet. The steps read about 1.8 million texels a frame, 1.2 for each pixel at 1600 x 900. The final pass reads 3 more for each pixel. The textures take 377 KB.

Levels of the picture, from 0 to 255, on WebGPU at 1600 x 900 on an Apple Silicon Mac. "Darkest" is the level that the darkest 1% of the pixels stay under.

| View | Darkest, off to on | Median, off to on | Mean, off to on |
| --- | --- | --- | --- |
| Island's lane, golden hour | 1 to 3 | 53 to 66 | 58 to 68 |
| Island's lane, midday | 6 to 10 | 94 to 97 | 100 to 101 |
| Island's tree tunnel, golden hour | 0 to 1 | 6 to 21 | 16 to 30 |
| Creek, morning | 11 to 19 | 170 to 160 | 135 to 131 |
| Creek, golden hour | 2 to 9 | 119 to 116 | 94 to 96 |
| Island's church square at night | 0 to 0 | 22 to 39 | 46 to 56 |
| The same night with `shadows: 1` | 0 to 0 | 22 to 22 | 46 to 46 |

Flicker, from frames one sixtieth of a second apart. "Back and forth" is the mean size of a change that the next frame reverses, in levels. In the tree tunnel, leaves that were black become visible, so a fair control raises the exposure until the picture is as bright.

| Scene | Picture | Back and forth | Pixels over 10 levels |
| --- | --- | --- | --- |
| Tree tunnel, 24 frames | Local exposure | 3.03 | 7.0% |
| Tree tunnel, 24 frames | Exposure 2.1 times as high, as bright as the row above | 2.95 | 6.7% |
| Dark room with thin bars before a bright street, 40 frames | Local exposure | 0.02 | 0.02% |
| Dark room with thin bars before a bright street, 40 frames | Without it | 0.06 | 0.07% |

- In the tunnel, pixels at the edge of the sky go back and forth by 4.29 levels with local exposure. With the raised exposure, it is 4.62.
- In the dark room, places where the plain picture holds still change by 0.06 levels a frame. Of their pixels, 99.9% change by less than 1.
- With the feature off, 412 pictures of the image tests, on the three paths, match a build without it byte for byte.
- A turn from a dark road to the sky, over 24 pictures, raises the mean in every step, from 48 to 77. Without local exposure, it goes from 31 to 70. So the picture does not pump.

How the data was produced: held frames and stepped live frames of the two demos and of `local-exposure-sketch.ts`. The browser was the pinned Chrome for Testing, and the shares were the defaults.

## Look

Walls, roads and leaves in the shade show their texture, and the sky keeps its color. At the default shares, no glow shows along the skylines of Creek and Island. In the test scene, a soft dark rim shows on the wall around the bright opening, and at `shadows: 0.4` it is plain to see. The three paths draw the same look.

A night at the default shares looks like dusk: the whole church square lifts. With `shadows: 1` it stays a night, and only the lamps' light dims a little. The tree tunnel is as dark as that night, and there the lift is what a viewer wants.

## Consequences

- `post.set` takes `localExposure`, with `shadows` and `highlights`.
- The shader feature `local_exposure` downloads on first use, and `preload` takes it.
- [The post page](../../docs/api/post.md#local-exposure) and [the post-processing chain](../../docs/concepts/post-processing.md#local-exposure) describe the setting, the order and the limits.
- The picture tests `local-exposure-*` hold the look, and `local-exposure.spec.ts` checks that bloom and automatic exposure read the uncorrected light.
