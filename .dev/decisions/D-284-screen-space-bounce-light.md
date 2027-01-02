# D-284: Screen-space bounce light

Status: decided by task M3-F12. The owner amended the Done-when's third clause
to the picture tolerance that the technique can meet, and the test holds that clause. The feature
draws on High and Ultra on WebGPU and WebGL2. It takes one bounce of the indirect light that the camera's
view showed in the frame before. It draws at half the render size on the preset's grid, a quarter at High in the Creek showcase, and a spatial filter denoises
it.
It feeds the opaque pass's indirect light, in place of the environment's diffuse light, before the
tone mapping. The accumulation that M3-A11 built does not denoise it, because that accumulation
does not ship ([D-206](D-206-temporal-resolve.md)). The measured cost is in "Figures".

Summary: The camera's opaque pass lights each surface from what the screen showed in the frame
before. A trace at ambient occlusion's grid, half size on the presets and a quarter at High in Creek and Island, samples a disk of screen texels around each
surface. It keeps those in the surface's hemisphere, weighted by the cosine of their direction.
Each takes the color that the frame before showed there. A denoise keeps the light on each surface. The light adds to the ambient
light and replaces the environment's diffuse light where the screen has an answer. It fades to the
environment where it does not. The light is off on the 8-bit path, whose scene color holds the
display's already.

## Question

Which light does one bounce add, where does the pass sit, and what denoises it?

The plan's task M3-F12 asks for one bounce of indirect light from what the camera sees. The light
must reach the lighting model before the tone mapping, not be painted over the finished picture.
An add-on pass could only tint the final color. Only the core can feed what surfaces are lit by.
[D-179](D-179-technique-rulings.md) ruling 20 makes the task core work for that reason.

## Rule

- The light is one bounce of the light that the camera saw. It comes from the copy of the opaque
  color that screen-space reflections and transmission read too. A disk of screen texels around
  each surface samples it, rather than a ray marched through the depth.
- It draws on ambient occlusion's grid at the share of the render size that the grid takes, so it follows the render scale. Creek and Island at High set `aoScale` to a quarter for issue #942 and draw no screen-space reflections, so Creek's bounce light draws on a quarter-size grid there; Island sets the same share but draws no bounce light (`bounceRays: 0`). The preset and Ultra stay at half. On 2027-01-02 the owner looked at the High occlusion pairs for the two scenes: the Island at 225 s (`942-island-ao-crop-pair.png`) and the Creek at 90 s (`942-creek-ao-crop-pair.png`), each at half size beside a quarter, and said, "The after images so far all look great." <!-- outside date -->
- It is off on Low and Medium, because the cost is not worth the look there. High draws 4 rays a
  texel, and Ultra draws 8, on every GPU path.
- It adds to the ambient and hemisphere lights. It replaces the environment's diffuse light by
  its share, as the light probe grid does ([D-146](D-146-light-probe-grid.md)). The environment
  keeps the light of the directions whose rays left the screen. The two do not count the same
  light twice.
- The gather takes only the light that a surface sends every way. A surface's screen color also
  holds its specular light, such as the sky that a metal reflects, which the gather must not bounce
  as diffuse. The depth prepass therefore writes each lit surface's diffuse share into a one-byte
  `R8` target at the render size, in the same draw that writes its depth, so the share matches the
  depth copy the gather reads. The share is `(1 - metalness) * roughness` from the material's row;
  the gather weights it by the sample's Fresnel. A metal sends none of its screen color as diffuse,
  and a smooth surface concentrates its light into a specular reflection, so a glossy floor's
  reflection reaches the scene only as specular light. A pair that no prepass draw covers, a sprite
  or another template whose build names no material, count as diffuse. A custom material's build
  carries the mask, so it stores its own row's share.
- It is off on the 8-bit path. The copy there holds the display's color, which is no radiance to
  bounce.
- It makes no GPU object while it is off, and its shaders load on first use with ambient
  occlusion's steps.

## The denoise

M3-A11's accumulation does not ship. [D-206](D-206-temporal-resolve.md) refuses the temporal
resolve at every preset on both paths. The owner has ruled it out for good. It stays behind the
internal setting, and no preset uses it.

The engine's other accumulation, M2-F11's still-camera accumulation
([D-114](D-114-still-camera-accumulation.md)), is no denoiser for this light:

- It blends the finished scene color, not a radiance target, so it cannot smooth the bounce before
  the lighting model reads it.
- It blends only while the view is still. A moving camera, which needs the denoise most, gets
  nothing.
- Hold mode and the image tests turn it off, so the image tests would never see its effect.
- It rests the GPU once a view settles, so a still view's light would stop changing.

The bounce therefore samples the screen, and denoises in space at the grid's size. The trace
samples a spiral disk around each texel. The disk spans 48 texels of the grid either way, which is
96 pixels of the picture. That is wide enough that a wall beside a floor still lights the floor
under it. It is narrow enough that the wall's color does not spread across the surface it lands on
as a haze. The trace keeps the samples whose surface lies in the texel's hemisphere, weighted by
the cosine of their direction.
The denoise blurs that light over the 5 x 5 texels around the texel, then blurs the result over
3 x 3 taps that lie 3 texels apart. Each tap keeps to the texel's own surface, by its distance from
that surface's plane and its normal. This is the filter that ambient occlusion's denoise already
applies to its occlusion. A very bright texel takes a bounded share of the mean, so a sample that
found a small lamp shows as no dot or blob. A texel that found nothing takes no part in the light's
mean, and light that few samples found fades. The opaque pass reads the light
through the four depth-weighted texels that it reads the occlusion from. The light therefore
reaches each pixel at its own surface, and no second gather is needed.

## Where the pass sits

The steps run in the screen texture's block of the render graph, after ambient occlusion's denoise
and before the camera's opaque pass:

1. The depth copy and the horizon step's normals, from ambient occlusion's steps.
2. The trace, which reads the color copy as the frame before left it.
3. The denoise's two passes, the second of which writes the screen texture's second layer.

The opaque pass binds that texture and mixes its second layer into the indirect light. The
environment's diffuse light falls by the light's share, so a ray that hit nothing leaves the
environment's light in its place.

The screen texture is an array of two layers: the first holds ambient occlusion's and the
reflections' values, and the second holds the bounce light. The lit shader's fragment stage already
reads every sampled texture that WebGPU allows: eight in the frame's group and eight map slots. A
new binding would fail every standard material. The bounce therefore takes the second layer of a
texture that the pass already binds, and the binding count does not change. The array has two
layers only while the light draws.

## Data

The figures are in "Figures", from the cost page and the image test.

## Decision

1. **The light draws from the frame before's color.** A sample takes the color that the frame
   before showed at its surface. The light is therefore one frame behind, as screen-space
   reflections are. It reads the copy's first level alone, so a frame makes the copy's other
   levels only while glass or the reflections draw.
2. **The denoise is spatial.** Its two passes weight the distance from the surface's plane and the
   normal, as ambient occlusion's denoise does, and bound a very bright texel's share. The still-camera accumulation and the temporal resolve are not used.
3. **The light takes three quarters of its share of the ambient light.** The screen disk gives the
   surfaces beside a texel more of its samples than their solid angle would. The full share then
   lights a floor beside a colored wall more than the baked reference does. The three quarters
   bring the bleed within that reference's reach. It is the `intensity` of the settings.
4. **The light adds to the ambient light and replaces the environment's diffuse light by its
   share.** A ray that hit nothing or left the screen leaves the environment's light. The double
   counting of the environment with an added term is avoided.
5. **The preset table turns it on at High and above.** The row is
   `bounceRays`: 0, 0, 4, 8 on the presets. WebGL2's Medium drew 4 rays until the owner ruled it
   off ([the addendum](#addendum-webgl2s-medium-draws-none)).
6. **The 8-bit path draws none.** The copy there holds display color. Compatibility mode keeps
   that path for MSAA, and its presets stop at Medium, which gives no rays. When a page or a
   sketch gives rays and the light will draw, the engine moves it to HDR color with FXAA, as
   bloom does, and the light draws there too ([D-499](D-499-every-preset-on-every-path.md)).
7. **The light is off while a plain light probe grid is set.** The addendum on live grids says what
   a grid with a live bounce does. The grid is the engine's global
   illumination ([D-179](D-179-technique-rulings.md) ruling 12). Its bake already holds one bounce,
   and the grid replaces the environment's diffuse light. This rule keeps the two from counting the
   same light twice.
8. **The gather reads a surface term from the depth prepass.** The prepass writes each opaque
   surface's diffuse share, `(1 - metalness) * roughness` from the material's row, into an `R8`
   target at the render size, in the same draw that writes its depth. The gather multiplies each
   sample by that share and by the sample's Fresnel, so a metal or glossy surface's specular color
   is not bounced as diffuse light. The mask is not the opaque pass's color, which is a frame behind
   the depth that the gather tests the sample against. The mask is the current frame's while the
   gather's color is the frame before's, so a moving metal surface weights last frame's color by this
   frame's share. A metal-rough map's own values are not read in the prepass, only the material's
   factors. A masked custom material keeps its coverage build, which discards a hole rather than
   writing depth and a mask through it.

## Figures

### Cost

The effect cost page's bounce scene, at 1920 x 1080, with the light off and on in turns. Each side
took three rounds of two seconds, and the figures are the medians of GPU time per frame. Chrome 156
on a Mac's M5 Max ran them, and the load stayed under 8 through the run. The light used the
preset's own samples: 4 on High, 8 on Ultra, and the 4 that WebGL2's Medium had then.

| Preset | GPU path | Render scale | Off, ms | On, ms | Added, ms |
| --- | --- | --- | --- | --- | --- |
| High | WebGPU | 1 | 0.629 | 3.104 | +2.475 |
| High | WebGPU | 0.5 | 1.335 | 2.484 | +1.149 |
| Ultra | WebGPU | 1 | 0.632 | 1.958 | +1.326 |
| Ultra | WebGPU | 0.5 | 1.436 | 2.571 | +1.135 |
| Medium | WebGL2 | 1 | 2.362 | 3.187 | +0.825 |
| Medium | WebGL2 | 0.5 | 2.519 | 2.503 | -0.016 |

The scale-1 rows sit inside the 1.5 to 3 ms that the estimate gave. The High and Ultra rows
cross. Eight samples on Ultra measured less than four on High, so the difference between the two
lies inside these runs' spread. At half the render scale the light draws a quarter of the texels,
and adds about a millisecond. WebGL2's Medium is a light scene on that path. Its half-scale row's
change is inside the noise.

### The picture

The image test draws the room at the reference preset, with the sketch setting 8 samples itself. On
WebGPU, the floor under the red wall is 5.0 levels redder than the plain room's. The floor under the
green wall is 3.5 levels greener. The baked grid moves those boxes by 7.7 and 1.6 levels the same
way. The light moves 41.91% of the frame's pixels by two steps or more on WebGPU, and 40.33% on
WebGL2. It differs from the baked room over 9.63% of the frame past the image tests' threshold. The
test does not cap that share, because the two lights are not equal by design.

The owner amended the clause, so the test holds what the technique can do rather than an equality
that a screen estimate cannot reach. The floor under each wall must take the bake's color in the
bake's direction, within four levels of the bake's strength. The measured gaps are 2.6 levels at
the left box and 1.9 at the right on WebGPU. On WebGL2 they are 2.7 and 2.0. Four levels therefore
covers both paths with two levels to spare. The test also prints the share of the frame that the
light moves past the two-step bar, 41.91% on WebGPU and 40.33% on WebGL2. It does not require that
share to match the bake's. A missing, swapped or wrongly colored bleed fails the signs and the
moved share.

The two lights are not equal. The bounce gives the left box less red than the bake, 5.0 levels
against 7.7, and the right box more green, 3.5 against 1.6. That is a difference of design, not of
quality. The screen disk gives the surfaces beside a texel more of its samples than their solid
angle would. The intensity of three quarters then trades that reach for the bleed's strength. The
gather's reach is how far a wall's color lands, and the tighter disk keeps the color near the wall
that sends it.

## Addendum: the probe's sky weight moves the gaps

The run at `af1ffe477` weighed the probe's sky share by the surface's tilt toward it, which moved the
bake. The bounce-to-bake gap moved from 10.06 levels to 3.06 at the left floor box and from 2.64 to
0.01 at the right, on both WebGPU and WebGL2, inside the four-level limit. The figures above stand
as the run that led to the owner's amendment; this addendum records the later state and does not
change the ruling.

## Addendum: the surface term's cost and its picture

The surface term's cost came from the effect cost page's bounce scene at 1920 x 1080, timed with the
light off and on in turns, three rounds of two seconds a side, on the merge-base build without the
mask against the build with it. Another project's browser suite ran on the machine through the
morning, so the timings waited for its gaps: the pass split ran after two quiet minutes with the
load at 3, each round once in each build in one session, and the cost page's runs followed under
load 6. On WebGPU at High the mask's addition is inside the pair's spread:
the base's light-on median is 3.48 and 3.55 ms and the new build's is 3.38 and 3.61 ms, with the
light-off medians 0.03 to 0.05 ms apart. On WebGL2 at Medium the base's light-on median is steady at
5.14 to 5.22 ms across three runs, and the new build's is 9.95, 9.93 and 5.57 ms, its own rounds
crossing a slower state. Its typical addition is about 1.4 ms, and it is the same at half the render
scale: the base's light adds 0.89 ms there and the new build's adds 2.31 ms. A cost that does not
follow the render scale points at the mask target's resolve rather than the half-size gather, since
the target is allocated at the canvas size and the WebGL2 resolve covers all of it. The WebGPU
per-pass split of S4 at High measured the prepass pass at 0.16 to 0.17 ms, and the whole frame
3.325 to 3.760 ms, inside that check's noise. The GPU check judges both scenes `same`.

The picture the term fixes is measured by the gloss room of `bounce-gloss.spec.ts`: white walls, a
metal floor and a red glowing panel on the back wall that the floor mirrors, with the bake reading
no albedo from the panel or the floor. The bake's box stays neutral at 0.06 and 0.02 levels of
red-minus-green on WebGPU and WebGL2, where the build before the term read 11.57 and 10.12 on the
box; with the term it reads 0.11 and 0.06. The four-level match and the moved share hold.

## Addendum: WebGL2's Medium draws none

WebGL2's Medium drew 4 rays while WebGPU's Medium drew none. That dates from when Medium was the
heaviest preset of WebGL2. Since [D-499](D-499-every-preset-on-every-path.md) WebGL2 runs High and
Ultra too, which draw the light. The slower path therefore did more work than the faster one at the
same preset, against this record's rule that the light is not worth its cost at Medium.

The cost there was 0.8 ms in the light's own test scene, about 2.3 ms in the same scene with the
surface term, and about 4 ms in S4 ([D-288](D-288-m4-showcase-audit.md)). The owner ruled it off. A
page that wants the light at Medium calls `quality.set({ bounceRays: 4 })`.

## Addendum: a grid with a live bounce keeps the light

A light probe grid with a live bounce ([D-507](D-507-live-bounce-light.md)) keeps the screen's light
on. A plain grid still turns it off, so its pictures do not change.

The screen's light first takes the place of the grid's own bounce. That bounce comes from the
directions where the surface sees no sky, and the grid knows their share. Only what the screen's
light covers past that share takes the place of the sky.

Three rules were measured against exact rays in four scenes of gray boxes: the foot of a wall on
open ground, a lane 3 m wide, an eave and a crate at a wall. Each scene drew under an even sky, with
a sun and without one, on WebGPU with eight rays and probes 2 m apart. The figures are the average
error of the light within about 1 m of the corner.

| Rule | Error | Error with ambient occlusion |
| --- | --- | --- |
| No light from the screen | 15.0% | 13.1% |
| The screen's share leaves the bounce and the sky | 15.4% | 16.8% |
| The screen's share leaves the bounce alone | 19.8% | 16.7% |
| The hidden directions first, then the sky (chosen) | 12.8% | 10.9% |

In the lowest 0.25 m of the open wall, with no sun and no ambient occlusion, the four rules lie 1%
below, 24% below, 6% above and 2% above the exact light.

The rule does not cure these errors, which come from the spacing of the grid's probes:

- **The first 0.25 m of the ground at a wall** is 27% too bright under the sky alone, and 17% with
  ambient occlusion.
- **The wall under the eave's edge** is 27% too bright under the sky alone, and 23% with ambient
  occlusion.
- **The lane** is 20% off on average, and its ground up to 40% too dark in the sun.

At the crate without ambient occlusion, the second rule is nearer the exact light than the chosen
one: 8% against 17%. Its darkening hides a grid that is too bright there. With ambient occlusion the
two are equal.

## Addendum: the denoise keeps to the surface's plane, bounds a bright texel and runs twice

### The faults

The decision says that each tap keeps to its surface by the distance from that surface's plane. The
shader took each tap by the gap in depth instead, with a limit of 3 per cent. On a floor seen at a
low angle, the next rows of texels lie deeper than that on the same plane, so the denoise dropped
them. Each texel then kept the noise of its four samples as an orange or red speck. `spot-shadows`
shows them at the far edge of its light, and `demo-walk-and-fly` on the floor by its torches.

A small lamp gives a second fault. Few texels have a sample that finds it. A texel whose one sample
does takes the lamp's whole color, because the trace's bound weighs a bright sample against the
other samples of its texel alone. Any plain mean then copies that texel. The torches of
`demo-look-at` and the lamp of the exposure scene, 12 times as bright as white, show it as dots or
as soft blobs.

### The rule

- A tap counts by its distance from the surface's plane, within 1 per cent of the surface's distance
  from the camera, as in ambient occlusion's denoise.
- A texel's light counts by `1 / (1 + 2 * its strongest channel)`, so a very bright texel cannot
  carry the mean. This is the trace's own bound, taken between texels and twice as strong. The share
  of the light, in alpha, takes no bound.
- A texel's light also counts by its share. A texel whose samples found nothing holds black and a
  share of 0. The opaque pass multiplies the light by the share, so black in the light's mean would
  darken the light twice. Under the bound, black counts far more than a bright wall's light, and it
  cut the glow of the bright wall in `bounce-gloss-bounce` shorter still.
- Light with a mean share under 0.125, half of one sample in four, fades in proportion. So few
  samples hold only chance: on the dark floor of `spot-shadows`, the few that find the red box would
  show as faint red patches.
- The bound reads the strongest channel, not the luminance. The 8-bit path's estimate goes through
  the same denoise, and it must stay a bound of the light from above. It holds the strongest channel
  in all three, so its mean stays the larger one. With the luminance, a saturated blue or red light
  could pass it.
- The denoise runs twice. The first pass averages 5 x 5 texels. The second averages 3 x 3 taps that
  lie 3 texels apart, which is where the first pass's weights reach zero. The two leave no gap, reach
  5 texels each way and read 34 texels.

The second pass needs a target of its own, 16-bit float at the grid's share of the render size:
4.1 MB at 1920 x 1080 at half size. The render graph frees it for later passes, as it frees the
traced light's.

### What was compared

SwiftShader drew each version. The demos drew at 1600 x 900, the size of the docs pictures. The
faults are hard to see in the small test pictures. The reference column takes 256 samples a texel
in place of 4, so it shows the light without noise.

| Version | Clearly red pixels at the far edge of `spot-shadows` | Pixels of the exposure floor that stand out by more than 6 levels | Pixels of `demo-look-at` more than 10 levels from the reference | The same for `bounce-gloss-bounce` |
| --- | --- | --- | --- | --- |
| Depth limit, 24 taps on a disk | 128 | 243 | 2,753 | 9,946 |
| Plane distance, the same 24 taps | 10 | 731 | 2,715 | 11,609 |
| Plane distance, 5 x 5 texels | 57 | 545 | 3,166 | not drawn |
| Plane distance, 5 x 5 texels then 3 x 3 taps, the bound at 1, black texels in the mean | 0 | 9 | 238 | 9,421 |
| The rule above | 8 | 14 | 349 | 7,722 |
| 256 samples a texel, 5 x 5 texels | 3 | 65 | 0 | 0 |

A clearly red pixel has a red of 12 or more, over 1.8 times its green. It counts in the region from
column 130 to 275 and row 76 to 104. The exposure floor is that of `exposure-center`, and a pixel
stands out against the median of the floor around it.

The first four forms below were judged with black texels in the mean. These forms were rejected:

- **The bound at 1, in one pass.** Faint blobs stay on the exposure floor: 76 pixels stand out.
- **The bound at 4, in one pass.** It hides the blobs too, but it takes light away where no blob is.
  In `demo-walk-and-fly`, 14,310 pixels lie more than 10 levels from the reference, against 10,589
  for the rule above.
- **A mean that drops the brightest one or two texels.** It leaves a blob where three texels found
  the lamp.
- **Two passes of 5 x 5.** They read 50 texels and look the same.
- **Two passes of 3 x 3.** They read 18 texels, and the exposure floor keeps 22 pixels that stand
  out.
- **Black texels in the light's mean.** The spots and blobs go, but so does part of the glow of a
  bright wall, as the rule above says.
- **No black texels, and no fade.** `bounce-gloss-bounce` comes nearest to the reference, with 4,863
  pixels, but `spot-shadows` shows 345 clearly red pixels in faint patches.
- **The fade under a share of 0.25 or 0.0625.** The first darkens `demo-bounce-light`, and the second
  leaves 158 clearly red pixels.
- **The fade with the bound at 1 or 4.** At 1, 14 clearly red pixels stay, and a faint patch on the
  exposure floor. At 4, `bounce-gloss-bounce` has 9,179 pixels more than 10 levels from the reference.
- **Samples at any distance in the disk, and turned by any angle.** The trace's samples lie at fixed
  distances, so a lamp's hits lie on rings. The bound hides the rings, and the spread samples lose
  light on the exposure scene's boxes.

The bound takes some light away. A small lamp throws less light than its true share: the exposure
scene's mean bounce light falls by about half with the lamp in view, and keeps its level with the sun
on. The room of the image test keeps its bleed within the test's 4.5 levels of the bake. On
SwiftShader the gap at the left box is 3.91 levels on WebGPU, 3.97 on WebGL2 and 4.01 in
compatibility mode.

One fault stays. In `bounce-gloss-bounce`, the glow beside the very bright wall ends earlier than in
the reference, and its edge is uneven near the top of the right wall. The bound causes it: where some
texels find the bright wall and others find a dim one, the dim ones carry the mean. Each bound from
1 to 4 shows it, so its strength is not the cure. A denoise that keeps a bright light which many
texels share, and bounds only a lone one, may remove it. That form is not tried.

## Addendum: the light rests where it shows nowhere

The owner ruled that the engine turns the light off by itself where it adds nothing. The measured
cost is the same whether the light shows or not, and D-499's table holds scenes where no pixel
changes by it.

1. **The measure is D-499's.** It counts the texels where the light can change the picture by 2 sRGB
   levels or more ([D-499](D-499-every-preset-on-every-path.md#when-the-bounce-light-keeps-compatibility-mode-on-fxaa)).
   Compatibility mode uses it to choose between MSAA and FXAA, and keeps that use. Live frames in HDR
   color on the other devices use it to rest the light.
2. **A look comes every 30 frames.** Four quiet looks in a row, in which fewer than one texel in a
   thousand counts, start the rest. One look that is not quiet ends it.
3. **The light fades over 24 frames each way,** so neither change shows as a jump. The trace of a
   fading light runs whole, and only its strength in the opaque pass changes.
4. **A rest changes no plan.** The passes stay declared and the textures stay allocated. A resting
   frame leaves out the recording of the trace, the two denoises and the color copy, unless glass or
   the reflections draw the copy. So a rest builds no pipeline and makes no GPU object, and the
   light's return waits for nothing.
5. **A look draws two frames.** The trace reads the color copy of the frame before, so the first
   frame draws the copy and the second one counts.
6. **Held frames and replays do not rest.** Their pictures must not depend on when a count lands.
7. **A still view ends the rest.** Its frames accumulate, and a look in the middle would start the
   accumulation again. Without a look, a rest would hide the light of a change made right before the
   view stopped. The engine stops drawing a still view after 64 samples, so the light costs little.

The rejected way was to have the plan leave the passes out, as `bounceRays: 0` does. It releases
the textures and builds them again on each return, so a camera that turns from an open field to a
wall and back would allocate during play.

`bounce.rs` tests the rule's steps and `frame_graph.rs` the recorded passes.
`tests/image/bounce-rest.spec.ts` plays a white floor on both paths: the rest leaves out four draws
a frame, and a red wall brings the light back and reddens the floor by about 7 levels of 255.
