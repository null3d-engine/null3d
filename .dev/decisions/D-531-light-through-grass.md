# D-531: Light through the grass blades

Status: decided and built. The cost on current devices is not measured.

Summary: `@null3d/grass` lets a low sun shine through its blades, strongest at the tips and in the
blades' own color. The glow uses the engine's diffuse transmission, so the sun's shadow falls on it
and the shader reads no texture of its own. The option `translucency` runs from 0 to 1 and defaults
to 0.8. A mown lawn keeps the color it is given, and wild grass turns a little yellower.

## Question

Real blades glow when the sun stands behind them, most of all near their tips. How should the grass
show that glow, how strong is it, what color does it take, and what does a share of 0 cost?

## Rule

- The glow uses the engine's `diffuseTransmission` and `diffuseTransmissionColor`. The grass adds no
  light code and no texture read.
- The sun and the sky light a blade's leaning upper face. The light from behind, and the gloss, use
  the side of the blade that the camera sees.
- The tip lets more light through than the root, and the front keeps its light.
- The sun's shadow falls on the glow.
- The glow takes the blade's own color: neutral for a lawn, warmer for wild grass.

## Data

**The pairs.** Eight places at Golden or a low sun, each drawn on a Mac's GPU at 0 and at the
default. "Changed" counts the pixels whose linear light moves by more than 0.004. "Affected" is the
light of those pixels at the default over their light at 0, and "frame" is the same over the whole
picture. These are the WebGPU figures, from the code of `0e7435c579`. WebGL2 matches them within 0.01
of the affected ratio and 0.001 of the frame ratio.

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

**The tests.** Three manifest pictures draw a small field under one low sun, with no tone curve.
`grass-backlight` puts the sun behind the field, and a wall shades its right half.
`grass-backlight-front` puts the sun behind the camera, and `grass-backlight-tuft` shows one tuft from
close by. A unit test holds the option's default and its limits. Each fault below was planted on
SwiftShader. The harness's tolerance then judged each picture against the sound code's, on WebGPU,
compatibility mode and WebGL2. Every fault gives the same verdict on all three:

| Planted fault | `grass-backlight` | `-front` | `-tuft` |
| --- | --- | --- | --- |
| No light passes through | fails | holds | fails |
| A glow that skips the sun's shadow | fails | fails | fails |
| The leaning normal in `normal` | fails | fails | fails |
| The same share at the root as at the tip | fails | holds | fails |
| A base color that does not rise with the share | fails | fails | holds |
| The yellow tint on a lawn | fails | holds | holds |

A plain field with no wall failed on the same faults as the field with the half wall, so it has no
picture. With no light through, the picture with the sun behind the camera keeps every pixel to within
one step, so the glow leaves a front-lit field alone.

**Light with no sun.** A small wild field, drawn on SwiftShader at 480 x 270 with no tone curve, at
the default and at 0. The figure is the mean linear light of the pixels that move:

| Scene | At 0 | At the default | Pixels that move |
| --- | --- | --- | --- |
| A night sky's hemisphere light alone | 0.0150 | 0.0194 | 33.0% |
| A closed room under a bright environment, no light probe grid | 0.2681 | 0.3016 | 65.0% |
| The same room with a grid whose bake takes near-black walls | 0.0150 | 0.0180 | 17.8% |

These are the WebGL2 figures. WebGPU gives the same ones for the night, and 0.2582 and 0.2929 in the
room. The light from behind reads the light probe grid, so a field in a dark room does not glow from
the sky outside. Without a grid nothing tells the shader that the room is closed, as for any other
surface. The light of the sky from behind arrives at the reverse of `normal`, so it comes from the
horizon beyond the blade and not from overhead.

**Builds.** The add-on's shader, compiled whole with the project's shader compiler. The light-through
builds come beside the plain ones, 240 on top of 273. The last column compares each light-through build
with the plain build of the same features:

| Path | Plain builds | Light-through builds | Light-through against plain |
| --- | --- | --- | --- |
| WebGPU | 91, mean 113,421 bytes | 80, mean 129,266 bytes | 4.1% to 5.1% larger, mean 4.5% |
| WebGL2 | 182, mean 250,990 bytes | 160, mean 282,343 bytes | 4.7% to 5.4% larger, mean 5.0% |

The two means come from different sets of features, so they do not give the growth of one build.

A page downloads one set of builds for its path. In the packed add-on, after Brotli, the sets grow so:

| Path | Without the light-through builds | With them |
| --- | --- | --- |
| WebGPU | 33.0 to 37.0 KB | 36.9 to 42.2 KB |
| WebGL2 | 33.7 to 39.1 KB | 37.3 to 43.8 KB |

**The stress hill.** The 20,000-tuft hill at High with the casting sun, in Chrome on a busy Mac, at
the code of `0e7435c579`, in two pairs of runs:

| Path | Default, ms a frame | Share of 0, ms a frame |
| --- | --- | --- |
| WebGPU | 7.21, then 11.67 | 7.14, then 7.01 |
| WebGL2 | 15.61, then 16.89 | 15.35, then 14.36 |

The second pair ran beside other work, so the spread is the machine's and not the option's. Both
columns draw the light-through builds. No run compares them with the plain builds, so the cost of the
glow itself is not known, on a Mac or on a phone.

## Look

The glow looks better than none. The meadow's backlit tips glow and its roots stay dark, and the glow
follows the sun's shadow. The parks' lawns and the banks keep their own green or straw. A share of 0.22
to 0.45, which the demos' other plants use, does not read on thin blades in a dark meadow.

## Decision

1. **The glow is on by default, at 0.8.** `translucency` takes 0 to 1, and a value outside clamps.
2. **`diffuseNormal` and `ambientNormal` hold the blade's lit upper face, and `normal` the side that
   the camera sees.** A near blade takes its side from the screen's steps. A far blade is too narrow for
   that to hold still, so it takes the direction toward the camera.
3. **The share grows along the blade.** The base color rises by the same share, because the engine
   takes the light that passes through from the front. Wild grass multiplies the transmitted color by
   `THROUGH_TINT`, and a lawn by white.
4. **A share of 0 keeps the material's light-through builds.** The plain builds skip the sun's shadow
   on a surface whose `normal` faces away from the sun. The grass's `normal` faces the camera, so with a
   low sun ahead its front light would shine through a wall. 0 therefore saves no time.
5. **Every preset draws the glow.** It is one build of one material, with no pass of its own. A preset
   changes the cost through the count of tufts.

Rejected:

- One yellow tint for all blades: a white lawn turns yellow.
- A lower share for a lawn: under about 0.2 it passes the white lawn's limit and shows almost no glow.
- The leaning normal in `normal`: a sun more than about 17 degrees high never counts as behind the
  blade, and the glow is gone.
- A second shader without transmission for a share of 0: more to download for an uncommon setting.

## Consequences

- Every picture with grass changes: `vegetation-grass`, `vegetation-grass-shadow`,
  `cloud-shadows-grass`, `demo-vegetation-wind`, `demo-contact-shadows`, and the docs pictures of the
  grass page and the showcase scenes.
- Grass draws other shader words, so `examples/shader-permutations.txt` holds the words with the
  light-through bit.
- A mirrored instance changes nothing here. The grass works out the visible side from the screen's
  steps, and it does not read which way a triangle winds.
