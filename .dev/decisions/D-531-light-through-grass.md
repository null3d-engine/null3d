# D-531: Light through the grass blades

Status: decided and built. The frame time is measured at High on a Mac's GPU; the Low preset on a
phone is not measured.

Summary: `@null3d/grass` lets a low sun shine through its blades, strongest at the tips and in the
blades' own color. The glow uses the engine's diffuse transmission, so the sun's shadow falls on it.
The surface field `diffuseTransmissionNormal` names the side of a blade that the glow shows on, and all
other light keeps the blade's leaning normal. The option `translucency` runs from 0 to 1, defaults to
0.8 and costs nothing at 0.

## Question

Real blades glow when the sun stands behind them, most of all near their tips. How should the grass
show that glow, how strong is it, what color does it take, and what does a share of 0 cost?

The grass leans its normals up, so that a field lights as one soft surface. The engine measures the
light from behind against the same normal. Under it, a sun more than about 17 degrees high never counts
as behind a blade.

## Rule

- The glow uses the engine's `diffuseTransmission` and `diffuseTransmissionColor`. The add-on's shader
  adds no light code and no texture read.
- The light that a blade sends back does not change: not from the sun, the sky, a lamp or a fill light,
  and not its gloss.
- The tip lets more light through than the root.
- The sun's shadow falls on the glow.
- The glow takes the blade's own color: neutral for a lawn, warmer for wild grass.
- A material that does not ask for any of this keeps its builds.

## Data

**The pairs.** Eight places at Golden or a low sun, each drawn on a Mac's GPU at 0 and at the
default. "Changed" counts the pixels whose linear light moves by more than 0.004. "Affected" is the
light of those pixels at the default over their light at 0, and "frame" is the same over the whole
picture. These are the WebGPU figures. WebGL2 matches them within 0.01 of the affected ratio and 0.001
of the frame ratio. They come from an earlier form of the shader, which sent the same light through the
blades. It gave them another gloss, and other light from lamps and fill lights, in both pictures of a
pair.

| Place and view | Changed | Affected | Frame |
| --- | --- | --- | --- |
| Island park lawns, toward the sun | 18.6% | 1.10 | 1.005 |
| Island park lawns, sun behind the camera | 12.0% | 1.08 | 1.007 |
| Island banks, toward the sun | 9.3% | 1.09 | 1.009 |
| Island banks, sun behind the camera | 9.4% | 1.07 | 1.006 |
| Creek bank, toward the sun | 2.2% | 1.16 | 1.001 |
| Creek bank, sun behind the camera | 2.2% | 1.18 | 1.003 |
| Plants in wind meadow, toward the sun | 28.6% | 2.23 | 1.034 |
| Plants in wind meadow, sun behind the camera | 15.7% | 1.75 | 1.047 |

Compatibility mode stops at Medium, which draws 0.6 of High's tufts. Its frame ratios are up to 0.017
higher there, and its affected ratios 0.05 to 0.34 lower on Creek and in the meadow.

With the sun behind the camera, the sky behind the blades still sends a little light through them.

**The white lawn.** The grass-view test gives a lawn white blades under ambient light. With one yellow
tint for every blade, the lawn's red light is 1.30 times its blue. With a neutral tint for a lawn it is
1.066 times, below the test's limit of 1.1 on all three paths. The rest comes from the few straw
blades, which the grass's own color warms. Wild grass stays above 2.

**Lights other than the sun.** A mown gray field in the grass's own tests' view, drawn on WebGL2 on
SwiftShader with one light and no tone curve. The figure is the frame's mean linear green:

| Light | No glow in the add-on | At 0 | At the default |
| --- | --- | --- | --- |
| Fill light from overhead | 0.0457 | 0.0457 | 0.0457 |
| Fill light behind the camera | 0.0369 | not drawn | 0.0369 |
| Fill light behind the grass | 0.0191 | not drawn | 0.0400 |
| Lamp 3 meters overhead | 0.1030 | 0.1030 | 0.1132 |
| Lamp behind the camera | 0.1652 | not drawn | 0.1652 |
| Lamp behind the grass | 0.0252 | 0.0252 | 0.0548 |

With the camera's side in `normal` itself, a fill light from overhead gives 0.0072 where the sun gives
0.0433 from the same place, so a lawn goes dark under a street lamp. That is why the light through a
blade has a normal of its own.

**Calm blades.** A meadow against a low sun, drawn on SwiftShader's WebGL2 at 640 x 360 with smoothed
edges, in four steps of 4 mm of the camera. The rows of the picture from 145 down hold the grass, and the
figures read their luminance. The mean change of a pixel from step to step is 0.49 of their mean light,
against 0.50 with no glow. A speck is a pixel at more than twice its brightest
neighbor plus the mean. There are 138 to 211 in a million, against 233 to 298 with no glow. So the
screen's steps bring no sparkle to the edges of the blades.

**The tests.** Four manifest pictures of `grass-backlight-sketch.ts` draw a small mown field under one
low sun, with no tone curve and no ambient light, at 640 x 360 with smoothed edges off:
`grass-backlight` puts the sun behind the field, `grass-backlight-wall` adds a wall that shades its
right half, `grass-backlight-front` puts the sun behind the camera, and `grass-backlight-tuft` shows
one tuft from close by. A unit test holds the option's default, its limits and the plain material at
0. A test of the shader library holds that the field reaches only the builds that name it. Each fault
below was planted on a Mac's GPU, and the harness's tolerance judged each picture against the sound
code's. Every tier gave the same verdict. A picture passes with at most 0.1% of its pixels different
and a mean move of one level of 255. The figures are `grass-backlight-wall`'s, at WebGPU:

| Planted fault | Pixels that differ | Mean move, levels | `grass-backlight` | `-wall` | `-front` | `-tuft` |
| --- | --- | --- | --- | --- | --- | --- |
| No light passes through | 15.2% | 13.20 | fails | fails | holds | fails |
| A glow that skips the sun's shadow | 42.2% | 60.33 | fails | fails | fails | fails |
| The leaning normal for the light through the blade | 15.1% | 12.59 | fails | fails | holds | fails |
| The same share at the root as at the tip | under 0.1% | 2.90 | fails | fails | holds | holds |
| A base color that does not rise with the share | under 0.1% | 4.55 | fails | fails | fails | holds |
| The yellow tint on a lawn | under 0.1% | 3.73 | fails | fails | holds | holds |
| The wrong side of the near blades | 0.95% | 1.01 | fails | fails | fails | fails |
| The camera's side for all light | 5.3% | 3.97 | fails | fails | fails | fails |

The open field and the walled field each catch every fault. The two other pictures show the sun in
front, which leaves a front-lit field's own light, and one close tuft, whose tips and root the glow
separates.

**Light with no sun.** A small wild field, drawn on SwiftShader at 480 x 270 with no tone curve, at
the default and at 0. The figure is the mean linear light of the pixels that move:

| Scene | At 0 | At the default | Pixels that move |
| --- | --- | --- | --- |
| A night sky's hemisphere light alone | 0.0148 | 0.0192 | 32.8% |
| A closed room under a bright environment, no light probe grid | 0.2709 | 0.3040 | 64.7% |
| The same room with a grid whose bake takes near-black walls | 0.0220 | 0.0250 | 16.5% |

These are the WebGL2 figures. In the room with no grid, WebGPU gives 0.2612 and 0.2955. With the grid
the blades gain a tenth of the light that they gain without it. The light from behind reads the light probe grid, so a field in a dark room does not glow from
the sky outside. Without a grid nothing tells the shader that the room is closed, as for any other
surface. The light of the sky from behind arrives at the reverse of the side that the camera sees, so it
comes from the horizon beyond the blade and not from overhead.

**Builds.** The add-on's shader, compiled whole with the project's shader compiler. The light-through
builds come beside the plain ones, 240 on top of 273. The last column compares each light-through build
with the plain build of the same features:

| Path | Plain builds | Light-through builds | Light-through against plain |
| --- | --- | --- | --- |
| WebGPU | 91, mean 112,854 bytes | 80, mean 128,871 bytes | 4.3% to 5.3% larger, mean 4.8% |
| WebGL2 | 182, mean 250,480 bytes | 160, mean 281,980 bytes | 4.8% to 5.5% larger, mean 5.1% |

The two means come from different sets of features, so they do not give the growth of one build.
Against grass that knows no glow at all, a light-through build is 5.5% larger on WebGPU and 6.2% on
WebGL2.

A page downloads one set of builds for its path. The set holds the plain builds too, which grass with a
share of 0 draws. In the packed add-on, after Brotli, the sets grow so:

| Path | Without the light-through builds | With them |
| --- | --- | --- |
| WebGPU | 33.0 to 37.0 KB | 36.8 to 42.1 KB |
| WebGL2 | 33.7 to 39.1 KB | 37.4 to 44.0 KB |

**Frame time.** Measured at High in Creek, on its held route view at 12 s, and in the Island, at 49 s.
The machine was a Mac's GPU (Apple M3 Max) in Chrome for Testing 156.0.8078.80. The canvas was
1512 x 860 CSS pixels at a ratio of 2, with FXAA and full render scale. No governor step ran. The
camera holds still, and the scene's clock reaches the same time in every run. The glow's default of 0.8
against 0, which makes the plain builds, ran in turns. Creek took 49.5 to 51.0 ms between frames with
the glow and 49.7 to 50.5 ms without it. Four paired runs gave from 0.5 ms faster to 0.6 ms slower, a
median of 0.2 ms slower. The Island took 49.2 to 49.6 ms with the glow and 49.3 to 49.5 ms without it.
Three pairs gave from 0.1 ms faster to 0.1 ms slower, a median of 0.1 ms slower. Some Creek runs on
both sides took 66 to 68 ms in another GPU clock state, so the paired differences judge the glow. At
High the glow therefore costs less than 1% of a frame in both scenes. The Low preset on a phone is not
measured.

What the glow adds to each pixel of grass is known. It adds one product for each light and one more
reading of the ambient light and of the environment. It also reads the sun's shadow on blades that
face away from the sun. There is no new pass and no new draw.

## Look

The glow looks better than none. The meadow's backlit tips glow and its roots stay dark, and the glow
follows the sun's shadow. The parks' lawns and the banks keep their own green or straw. A share of 0.22
to 0.45, which the demos' other plants use, does not read on thin blades in a dark meadow.

## Decision

1. **The glow is on by default, at 0.8, on every preset.** It is part of the blades' one material, so a
   preset scales its cost with the count of tufts. `translucency` takes 0 to 1, and a value outside
   clamps.
2. **A surface may name `diffuseTransmissionNormal`.** Light that falls on the reverse of it passes
   through the point: the sun, the fill lights, the point and spot lights, the sky, the environment and
   the probes. Area lights shine through no thin surface in this engine. It
   is a def of the materials whose WGSL names it, as the fields of
   [D-304](D-304-sky-normal-and-occlusion-once.md) are. The engine's own shader modules keep every byte.
3. **The grass names the side that the camera sees.** A near blade takes its side from the screen's
   steps. A far blade is too narrow for that to hold still, so it takes one direction toward the camera.
4. **The share grows along the blade.** The base color rises by the same share, because the engine
   takes the light that passes through from the front. Wild grass multiplies the transmitted color by
   `THROUGH_TINT`, and a lawn by white.
5. **At 0 the grass makes its material without the engine's option.** It then draws the plain builds,
   with the picture and the cost of grass that has no glow.

Rejected:

- The camera's side in `normal`, with the leaning normal in `diffuseNormal` and `ambientNormal`. Lamps,
  fill lights and the gloss keep `normal`, so the grass goes dark under an overhead light. At 0 it also
  needs the light-through builds, because the plain ones skip the sun's shadow on a surface that faces
  away from the sun.
- `diffuseNormal` for the diffuse light of lamps and fill lights too, in every material. It changes the
  look of each surface that names the field, and the surface functions page says that lamps keep
  `normal`.
- One yellow tint for all blades: a white lawn turns yellow.
- A lower share for a lawn: under about 0.2 it passes the white lawn's limit and shows almost no glow.

## Consequences

- The glow moves the macOS pictures of `demo-vegetation-wind` and `demo-contact-shadows` on all three
  paths, of `vegetation-grass-shadow` on all three paths, and of `cloud-shadows-grass` on WebGPU and
  WebGL2. The `preset-mode-demo-` pictures move with their demos. `vegetation-grass` and its two
  contact pictures hold. The docs pictures that show these scenes move with them.
- The examples' shader list gains six words: the depth prepass form of a cut-out leaf, of a fading row
  batch and of light-through blades, which Creek and the Island draw when their depth prepass runs.
  The list holds them now. Light through the grass blades adds no word of its own: the list already
  holds the light-through form of every word that a surface with no skin and no mask asks for.
- A mirrored instance changes nothing here. The grass works out the visible side from the screen's
  steps, and it does not read which way a triangle winds.
