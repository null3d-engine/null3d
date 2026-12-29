# D-531: Light through the grass blades

Status: decided and built.

Summary: `@null3d/grass` lets a low sun shine through its blades, strongest at the tips and in the
blades' own color. The glow uses the engine's diffuse transmission, so the sun's shadow map shades
it and the shader reads no texture of its own. A new option, `translucency`, runs from 0 to 1 and
defaults to 0.8. A mown lawn keeps the color it is given; wild grass turns a little yellower.

## Question

Grass stays dark when the sun stands behind it. Real blades glow then, most of all near their
tips. How should the grass add that glow, how strong and what color should it be, and what should
setting its share to 0 cost?

## Rule

- Use the engine's `diffuseTransmission` and `diffuseTransmissionColor`; add no light code and read
  no texture for the glow.
- The sun and sky light a blade's upper face. The light from behind, and the gloss, use the side of
  the blade that the camera sees.
- The tip lets more light through than the root. The front keeps its brightness.
- The sun's shadow falls on the glow, and a sun in front leaves the field's brightness alone.
- The glow takes the blade's own color: neutral for a lawn, warmer for wild grass.
- 0 turns the glow off without changing which builds the material draws.

## Data

**The pairs.** Eight places at Golden or a low sun, each drawn with `translucency: 0` and the
default on WebGPU, compatibility mode and WebGL2. "Affected" counts the pixels whose linear light
moves by more than 0.004; "frame" is the mean linear brightness of the whole picture. The WebGPU
rows follow. WebGL2 matches WebGPU within 0.01 of the affected ratio and 0.001 of the frame ratio.
Compatibility mode caps the preset at Medium, so its grass draws 0.6 of the High count: its changed
pixel shares differ (12.3% against 18.6% on Island park toward; 3.1% against 2.2% on Creek toward
and 3.5% against 2.2% behind), its affected ratios are 0.05 to 0.06 lower on Creek and 0.13 to 0.34
lower on vegetation-wind, and its frame ratios are up to 0.017 higher (Creek bank toward 1.11 and
1.0020; Creek back 1.12 and 1.0041; vegetation-wind toward 1.90 and 1.0207; back 1.61 and 1.0302).

| Place and view | Changed pixels | Affected ratio | Frame ratio |
| --- | --- | --- | --- |
| Island park lawns, toward the sun | 18.6% | 1.10 | 1.005 |
| Island park lawns, sun behind the camera | 12.0% | 1.08 | 1.007 |
| Island banks, toward the sun | 9.3% | 1.09 | 1.009 |
| Island banks, sun behind the camera | 9.4% | 1.07 | 1.006 |
| Creek bank, toward the sun | 2.2% | 1.16 | 1.001 |
| Creek bank, sun behind the camera | 2.2% | 1.18 | 1.003 |
| Vegetation-wind meadow, toward the sun | 28.6% | 2.23 | 1.034 |
| Vegetation-wind meadow, sun behind the camera | 15.7% | 1.75 | 1.047 |

The meadow's backlit tips glow clearly without looking like a lamp: the roots stay dark and the
glow follows the sun's shadow. The parks and banks gain most on their backlit tips and keep their
own green or straw hue, and Creek's sedge clump grows warmer. With the sun behind the camera the
sky's light from behind the blades still adds a little glow. The frame rises 0.1 to 0.9 per cent in
the parks, banks and Creek, and 3.4 to 4.7 per cent in vegetation-wind, where the away-facing
meadow is darkest.

**The white lawn.** The grass-view test gives a mown lawn white blades under ambient light, where a
tint added by the glow shows alone. With one yellow tint for every blade the lawn's red light was
1.30 times its blue. A mown lawn now uses a neutral tint, and its red light is 1.066 times its blue,
below the test's 1.1 limit (all three paths). Wild grass keeps the yellow tint and stays above 2.
The 0.066 that remains is the lawn's few straw blades, which the grass's own color already warms.

**Strength and tint.** The 0.8 default was kept after the pairs: it doubles the backlit meadow's
affected light while leaving dark roots and shade, and the parks' and banks' gains stay subtle. The
other plants in the demos use 0.22 to 0.45, which on grass's thin blades did not read in the dark
meadow. Wild grass keeps `THROUGH_TINT = (1.15, 1.1, 0.6)`; a mown lawn mixes it to white.

**Tests.** `tests/image/grass-backlight.spec.ts` and its sketch run four checks on each path, on a
small field with one light and no tone curve: the glow behind grass is brighter and in the blade's
color, tips gain more than roots, a wall's shadow takes the glow away, and a sun in front moves the
field's brightness within its 7 per cent limit (4.9 per cent measured). All 12 pass. The 46 unit
tests pass. Planted faults:

- `let through = 0.0;` made the behind, tips and wall checks fail.
- Adding an unshadowed emissive glow made the wall check fail, with the walled field's front light
  at 0.66 of the open field against the 0.5 limit, and the front sun check at 0.192 move against
  its 7 per cent limit.
- Setting `s.normal = lit;` made the behind check fail, with the brightness lift at 1.02 against the
  1.3 floor.

**Builds.** Compiled with the project's shader compiler against the shared base, 0e7435c579:

| Builds | Plain in base | Plain now | Light-through now |
| --- | --- | --- | --- |
| WebGPU | 91, mean 110,480 B | 91, mean 111,838 B | 80, mean 127,466 B (min 112,600, max 142,046) |
| WebGL2 | 182, mean 246,455 B | 182, mean 249,392 B | 160, mean 280,527 B (min 241,711, max 307,175) |

Naming the surface's diffuse-transmission fields adds 240 light-through builds of the 513 that the
one WGSL now compiles. A light-through build is 12.5 per cent larger on WebGL2 and 15.3 per cent on
WebGPU than a plain build. The shader reads no new texture.

**The stress hill.** On the 20,000-tuft hill at High with the casting sun, in Chrome on the Mac,
the frame's GPU time was 7.21 ms at the default and 7.14 ms at 0 on WebGPU, and 15.61 and 15.35 ms on
WebGL2 in one pair; a second pair under other work on the machine gave 11.67 and 7.01 ms on WebGPU,
and 16.89 and 14.36 ms on WebGL2. The four WebGPU medians are 7.209 and 7.143 ms, then 11.665 and
7.012 ms; the WebGL2 medians are 15.606 and 15.349 ms, then 16.894 and 14.362 ms. The WebGL2
differences are 0.26 and 2.53 ms (mean 1.39 ms), and both are positive; the WebGPU differences are
0.07 and 4.65 ms, positive but the first within noise. The machine was busy, so the frame times
have the spread shown. The frame drew 2,120,683 triangles and 23 draws a frame on WebGPU, and about 3.85 million triangles
on WebGL2; at 65 triangles and 139 vertices a tuft those are about 4.5 million and 8.2 million grass
vertices a frame over the camera and shadow views. The engine does not expose rasterized fragment
counts; the blades cover the same pixels with either translucent setting.

## Decision

1. **The glow is on by default, at 0.8.** `translucency` takes 0 to 1 and clamps outside it.
2. **The surface's `diffuseNormal` and `ambientNormal` are the blade's lit face, and `s.normal` is
   the camera-facing side.** Near blades take their side from the screen's steps and turn toward
   the camera as they widen; far blades use a direction toward the camera.
3. **The transmission share grows with the blade's length.** The base color is raised by the same
   share so the front keeps its brightness. Wild grass multiplies the transmitted color by
   `THROUGH_TINT`; a mown lawn's tint is white, so a white lawn stays white.
4. **0 keeps `diffuseTransmission` set at creation.** The one WGSL names the transmission fields, so
   its light-through builds exist for every value. Leaving the option out at 0 selects the engine's
   plain builds, where the sun's shadow lookup skips a surface whose `s.normal` faces away from the
   sun; the grass's camera-facing normal would then let the wall's shadow miss its front diffuse.
   The wall test caught that, so 0 costs the same as any other value. A second shader without
   transmission was rejected for an uncommon setting.
5. **The look is checked on all three paths.** The backlight spec guards the glow, its color, tips
   over roots, the shadow and the front brightness, and the white-lawn test stays at its 1.1 limit.

Rejected:

- One yellow tint for all blades: the white lawn read 1.30 red per blue.
- Lowering a lawn's share instead: a share under about 0.2 would pass the 1.1 limit and leave almost
  no glow on lawns.
- An upward normal in `s.normal`: the low sun no longer counts as behind the blade, and the
  brightness lift fell to 1.02.
- Omitting the material option at 0: it saves the light-through permutation but breaks the sun's
  shadow on back-facing blades until the engine's shadow condition changes, which this work does
  not take.

## Consequences

- `docs/api/grass.md`, `D-419` and the `null3d-develop` quick reference and recipes name the option
  and the glow.
- The grass pictures in the image tests gain the glow, and every reference with grass can change:
  `vegetation-grass`, `cloud-shadows-grass`, `vegetation-grass-contact`,
  `vegetation-grass-contact-bounce-off`, `vegetation-grass-shadow`, `demo-vegetation-wind`,
  `demo-creek`, `demo-island`, `demo-contact-shadows`, `creek-gust`, `creek-render-scale-opening`,
  `creek-render-scale-route`, `creek-water-close`, and the grass screenshots in `docs/images`.
- The lamp check showed the camera-facing normal still lights grass well beside a point light, fill
  and a dim sky; highlights differ a little from an upward normal. Two frames of moving backlit
  meadow one frame apart showed no bright specks at blade edges. Both are manual picture checks,
  not tests.
