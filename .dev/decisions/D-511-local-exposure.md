# D-511: Local exposure

Status: decided and built. The owner approved local exposure as one of the AAA look features. The setting, its steps, their shaders and the tests are in place on all three GPU paths. The GPU cost is counted, not measured; no GPU time figure exists yet.

Summary: `post.set({ localExposure })` lifts the dark places of one picture and dims the bright ones, and keeps the contrast inside each place. Three small steps of a fixed size measure the brightness around each pixel, with a bilateral grid that keeps edges. The final pass applies one gain per pixel, before bloom's glow and the tone curve. By default dark places keep 70% of their distance from middle gray and bright ones 85%. It is off by default.

## Question

One exposure cannot show a shaded lane and the bright sky above it. Automatic exposure ([D-148](D-148-automatic-exposure.md)) picks the better one for the whole picture, and the other place still turns black or white. Which method brings the two closer without a halo, a flat look or a flicker? Where does it run, and how does a sketch keep a night dark?

## Rule

- The better look wins ([hard rule 40](../../AGENTS.md#hard-rules)), within the frame budget of each preset.
- The contrast inside a place stays: a wall's texture must not fade.
- No glow along a dark edge in front of a bright sky, and no flicker where thin leaves cross it.
- Black stays black, and a night can stay a night.
- Off, it changes nothing that a viewer can see, and adds no step, no texture and no shader download.

## Options

### How to find the brightness around a pixel

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a wide blur of the brightness | One value for each place, over every edge | Rejected alone. A soft glow of about 35 of 255 levels ran along Creek's skyline |
| B: a bilateral grid | A few cells across the picture times 16 slices of brightness. A dark leaf reads other dark places near it, not the sky | Rejected alone. Where few pixels nearby have a pixel's brightness, it knows too little |
| C: 40% of B and 60% of A, as Ghost of Tsushima mixes them | Edges stay, and each side keeps some of its own light | Rejected. A flat dark wall got 19% darker beside a bright opening |
| D: 90% of B and 10% of A | Edges stay, and most walls keep an even light up to a window | Rejected. A very dark wall got up to 8% darker beside a very bright opening |
| E: 95% of B and 5% of A | As D, also on a very dark wall | Chosen. The wall gets 1.5% to 4% darker beside the opening |
| F: C, with a limit on how far A may pull the value away from B | As D, with one more setting inside the shader | Rejected. It drew a ring of 3% to 6%, so it gains nothing |
| G: exposure fusion over a pyramid | Blends three exposures of the picture at each scale | Rejected. It needs a chain of full-size passes, and its strength is harder to tell a sketch |

### Where the gain applies

| Option | What it does | Verdict |
| --- | --- | --- |
| A: a full-screen pass of its own | Reads and writes the whole picture once more | Rejected. A phone pays for the whole picture's bytes twice |
| B: inside the final pass | Three more reads for each pixel | Chosen |

### How a night stays dark

A night view and a shaded lane by day hold the same light, five to six stops under middle gray. A limit on the lift, or a lift that fades with depth, treats both the same. Island's night square and its tree tunnel showed this. The picture's mean does not tell them apart either, since the night with its lamps was the brighter of the two. So the engine lifts both. A lit night gains from the lift: at the default shares, trees and roofs in Island's newer night show their shape, and it still reads as night. A scene whose black should stay black says so itself: `shadows: 1` leaves dark places alone, and bright places still dim.

## Decision

Three full-screen steps, in `local_exposure.rs` and `local_exposure.wgsl`:

1. **Light**, 240 x 140: the mean stops of the picture under each texel, after automatic exposure's factor. Each texel reads 16 filtered taps close together, so a thin leaf that moves changes the mean smoothly. The color's coverage is its weight, so the empty part of a transparent canvas counts for nothing.
2. **Grid**, 96 x 56: 24 x 14 cells times 16 slices of one stop, as four by four tiles.
3. **Atlas**, 96 x 84: the grid blurred over cells and slices, and beside it a wide blur of the light image. One texture holds both, so the final pass takes one more binding.

A tall picture takes the same sizes turned. The final pass reads two slices of the grid and the wide blur. Where few pixels nearby have the pixel's brightness, the wide blur takes over.

- **Order.** The steps read the color that the final pass reads: after MSAA's resolve, temporal anti-aliasing, custom effects, depth of field and motion blur. The gain comes after automatic exposure and FXAA. It comes before bloom's glow, the vignette, the tone curve and the grading.
- **Automatic exposure** meters the picture without the gain, so the two cannot drive each other.
- **Bloom** reads the light without the gain, so a lamp's glow keeps its size.
- **`toneMapped: false`.** A surface that keeps its display color takes no gain, so a heads-up display stays as its author drew it.
- **No history.** A frame depends on nothing before it. A cut needs no reset, and nothing pumps.
- **Views.** The canvas counts as one picture. In a split screen, a bright view changes a dark one near their shared edge.
- **Fold.** Custom effects do not fold into the final pass while local exposure is on, because the steps must measure the picture that they leave.
- **Presets.** Every preset draws it alike, since its size is fixed.
- **8-bit color** draws none, as with bloom and automatic exposure.

## Data

The cost is counted, and no GPU time is measured yet. The steps read about 1.65 million texels a frame, 1.1 for each pixel at 1600 x 900. The final pass reads 3 more for each pixel. The textures take 376 KB.

Levels of the picture, from 0 to 255, on WebGPU at 1600 x 900 on an Apple Silicon Mac. "Darkest" is the level that the darkest 1% of the pixels stay under.

| View | Darkest, off to on | Median, off to on | Mean, off to on |
| --- | --- | --- | --- |
| Island's lane, golden hour | 1 to 7 | 53 to 65 | 58 to 68 |
| Island's lane, midday | 6 to 17 | 94 to 97 | 100 to 101 |
| Island's tree tunnel, golden hour | 0 to 1 | 6 to 22 | 16 to 29 |
| Creek, morning | 11 to 24 | 170 to 160 | 135 to 132 |
| Creek, golden hour | 2 to 11 | 119 to 116 | 94 to 97 |
| Island's church square at night | 0 to 1 | 36 to 50 | 39 to 50 |
| The same night with `shadows: 1` | 0 to 0 | 36 to 36 | 39 to 39 |

The night rows show Island's rebuilt town, with its lamps and lit windows. The other Island rows show the town before that. In both night pictures, no pixel under level 60 gets darker by more than 1 level. Only places in the lamps' light dim, by 11 levels at most.

Edges, on the test scene and on Creek's skyline in the morning. The three paths draw the wall within 0.1% of each other.

| Measure | 40% of the grid | 70% | 90% | 95%, chosen |
| --- | --- | --- | --- | --- |
| A flat dark wall beside a bright opening, default shares | 19% darker | 10% | 3% | 1.5% |
| The same at `shadows: 0.4`, `highlights: 0.5` | 30% darker | 15% | 5% | 2.5% |
| Creek's sky, brighter close to the plants than higher up. Without local exposure: 13 levels | 15 levels | 14 | 13 | 13 |

A darker wall and a brighter opening draw a stronger ring. The lights are in stops from middle gray.

| Wall and opening | 90%, default shares | 90%, strong shares | 95%, default shares | 95%, strong shares |
| --- | --- | --- | --- | --- |
| -3.5 and 2.6 | 3.1% | 5.2% | 1.7% | 2.8% |
| -5.5 and 2.6 | 6.0% | 8.4% | 3.2% | 4.3% |
| -5.5 and 6 | 7.9% | 10.8% | 3.9% | 5.5% |

A thin bright slit in a flat dark wall draws faint copies of itself where the wide blur's taps lie. They are about half a level at most, at the strong shares, so nobody can see them.

Flicker, from frames one sixtieth of a second apart. "Back and forth" is the mean size of a change that the next frame reverses, in levels. In the tree tunnel, leaves that were black become visible, so a fair control raises the exposure until the picture is as bright.

| Scene | Picture | Back and forth | Pixels over 10 levels |
| --- | --- | --- | --- |
| Tree tunnel, 24 frames | Local exposure | 2.86 | 6.3% |
| Tree tunnel, 24 frames | Exposure 2.1 times as high, as bright as the row above | 2.95 | 6.7% |
| Dark room with thin bars before a bright street, 40 frames | Local exposure | 0.03 | 0.02% |
| Dark room with thin bars before a bright street, 40 frames | Without it | 0.06 | 0.07% |

- In the tunnel, pixels at the edge of the sky go back and forth by 3.81 levels with local exposure. With the raised exposure, it is 4.62.
- In the dark room, places where the plain picture holds still change by 0.03 levels a frame. Of their pixels, 99.9% change by less than 1.
- With the feature off, a picture differs from a build without it by one level in at most 2 pixels, and in most scenes by none. One build draws the same picture each time. Taking only the unused gain out of the final pass's shader moves the same number of pixels, so the driver rounds a longer shader a little differently.
- A turn from a dark road to the sky, over 24 pictures, raises the mean in every step, from 47 to 77. Without local exposure, it goes from 31 to 70. So the picture does not pump.

How the data was produced: held frames and stepped live frames of the two demos and of `local-exposure-sketch.ts`. The browser was the pinned Chrome for Testing, and the shares were the defaults.

## Look

Walls, roads and leaves in the shade show their texture, and the sky keeps its color. No glow shows along the skylines of Creek and Island, and no dark ring around the bright opening of the test scene. A bare tree and a roof edge in front of a bright sky have clean edges. The three paths draw the same look.

Island's night keeps the default shares: the olive tree shows its leaves and bark, the far roofs show their shape, and the lamps still make the light. With `shadows: 1` the shade stays black, and only the lamps' light dims a little. That suits a scene whose black should stay black.

## Consequences

- `post.set` takes `localExposure`, with `shadows` and `highlights`.
- The shader feature `local_exposure` downloads on first use, and `preload` takes it.
- [The post page](../../docs/api/post.md#local-exposure) and [the post-processing chain](../../docs/concepts/post-processing.md#local-exposure) describe the setting, the order and the limits.
- The picture tests `local-exposure-*` hold the look, with one after depth of field.
- `local-exposure.spec.ts` runs on the three paths. Bloom and automatic exposure read the uncorrected light. A dark wall and a very dark one stay even beside a bright opening. A sign with `toneMapped: false` keeps its color. The picture is the same after a resize and after a lost GPU.
