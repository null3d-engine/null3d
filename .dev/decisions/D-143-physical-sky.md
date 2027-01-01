# D-143: Physical sky and aerial perspective

Status: design decided by the helper of M2-EX26, for the owner's review. The owner approved the demo's look. Built: the physical sky is on main (`3dce97f60`), with the day's light and exposure under "The light through the day". The figures of cost and size are under Data. The owner's review of the design, and of the fixes that this record gives, is pending. Task: M2-EX26; the moon and the sunset light: M2-EX8.

Summary: `scene.setBackground({ atmosphere })` draws a physical sky of Rayleigh and Mie scattering and ozone from Hillaire's three lookup tables, as Unreal Engine and Bevy do. The same air hazes distant objects in each surface's fog step, and the sky's environment, moon, stars, clouds and day's light follow it. Low draws three.js's analytic sky instead, matched in brightness, and nothing runs or downloads while no scene uses it.

## Question

The owner asked for the demos to be "as amazing as possible" (D-142). The analytic sky is three.js's Preetham model ([D-118](D-118-sky-environment.md)). It has no ozone, no twilight past 2 degrees under the horizon, and it does not haze the scene's objects. How does the engine draw a physical sky on all three GPU paths? How do distant objects take the air's color? How does it light the scene, and what does it cost?

## Rule

- The best technique by default ([D-52](D-52-intent-parity.md)). The analytic sky stays, for ports of three.js's `Sky` and for phones.
- One look on WebGPU, compatibility mode and WebGL2, with image references on a Mac's GPU and on SwiftShader.
- Tables drawn again only when what they hold changes. No pass, no texture and no shader download while no scene draws the physical sky ([AGENTS.md](../../AGENTS.md#design-principles), principle 8).
- No allocation per frame ([AGENTS.md](../../AGENTS.md#hard-rules), hard rule 1).
- It fits the sky's environment (D-118), the scene fog and the lit fog (D-133).

## Options

### The sky

| Option | Verdict |
| --- | --- |
| A: an analytic fit, such as Preetham (the analytic sky) or Hosek-Wilkie | Kept as the cheap sky. No ozone, no twilight, no altitude, and no physical link to the haze on objects |
| B: Bruneton's precomputed tables (2008), 4D scattering in a 3D texture | Rejected. Its tables are large, and its precompute is long: seconds on a phone. three.js's community atmosphere uses it, for scenes seen from space |
| C: a march along each pixel's ray | Rejected. 30 or more steps of the air per pixel cost too much at full resolution, and more on phones |
| D: Hillaire's tables (2020): transmittance, multiple scattering and a sky view | Chosen. Unreal Engine and Bevy use it. The tables are small and quick to draw, and a pixel of the sky reads one texel |

How option D works here:

- **Transmittance**, 256 x 64 texels: the share of light that passes from a height to the top of the air, for each angle, after Bruneton's mapping. 40 steps a texel. Drawn when the air changes.
- **Multiple scattering**, 32 x 32 texels: the light that scatters more than once, as Hillaire's isotropic sum gives it, for each height and sun angle. 64 directions of 20 steps a texel. Drawn when the air changes.
- **Sky view**, 256 x 128 texels: the light of the whole sky seen from the camera's height, single scattering plus the table above. Its rows crowd near the horizon, as Hillaire's do. Its columns run around the whole sky, not from the sun, so the sun and the moon add their light in the same march. Drawn when the sun, the moon, the air or the camera's height changes.
- **The background** reads the sky view in each pixel's direction. It adds the sun's disc through the transmittance, the moon, the stars and the clouds.

Each table is one triangle over a small 16-bit float target, which every GPU path draws. WebGL2 needs `EXT_color_buffer_float` for that, as bloom does. The engine core records the tables as it records bloom's steps, so the three paths share one plan.

### Aerial perspective

| Option | Verdict |
| --- | --- |
| A: Hillaire's volume of 32 x 32 x 32 cells over the view, read by each surface | Rejected. Every mesh shader would bind one more texture, on every GPU path, beside the frame's group. A step that applies it after the opaque pass misses the transparent pass and the 8-bit path |
| B: a pass after the opaque objects that reads the depth | Rejected for the same reasons, and for its cost in bandwidth on phones |
| C: work it out per pixel in the shaders' fog step, from a few values of each frame | Chosen |

Over the distances of a scene, the air's density falls with height as the fog's does, and the sun's light changes little. So the shaders integrate Rayleigh and Mie along each ray exactly, with the fog's own height integral, one per kind of particle. They take the phase of each light per pixel. The core works out, once a frame, the sun's and the moon's light at the camera and the multiple scattering there, from the same model as the tables. This is exact for an air of two exponential layers, and it ignores the earth's curve. That error stays small within a few tens of kilometers.

The step runs before the scene fog, so fog still lies over a hazed scene. The lit fog (D-133) applies after the opaque pass, over both. The values grow the frame's uniform block by 96 bytes. Without a physical sky, the shaders skip the step on one value of the frame, as they skip fog.

`metersPerUnit` sets the scale of the scene, and `aerialPerspective` scales the haze: 0 turns it off, and more than 1 makes a small scene look large, as Unreal's distance scale does.

### Light from the sky

The sky's environment (D-118) shows whichever sky the background draws. For the physical sky:

- When a refresh of the map starts, the core draws the sky with its clouds into a panorama of 512 x 256 texels. The map's stages read that panorama, so all its faces show one sky while the sun moves. Its stages are the same 20 stages.
- The diffuse light comes from the CPU, as for the analytic sky, from a small copy of the model with coarse tables.

### Night

The moon is a second light of the air, as in the analytic sky's second sky (D-118). `moonIntensity` sets its light, and the sky adds what both lights scatter. `timeOfDay` fades it in while the sun sinks from 5 to 14 degrees under the horizon (`MOON_SKY_RISE`). Before that the rising moon has 1% of it (`MOON_DISC_SHARE`), which shows its disc. A low moon's light is red, and at full strength it would color the clouds after the sunset has left them. The physical sky keeps its own twilight below the horizon, so the fade needs no table of dusk light.

The background draws the moon's disc lit from the sun's side, so it shows its phase. Stars come from a hash of the direction, faded by the air toward the horizon, or from a map of real stars ([D-520](D-520-star-map.md)). They add their light to the sky's, so they show only where the sky is dark enough.

The edge of each disc fades over one pixel, whose width comes from the change of the view's direction across it. The sun is thousands of times white. An edge that fades that light in even parts turns white in the first pixel it touches, so a small sun looks like a square with its corners cut. The edge therefore fades from the sky to a rim just past white in even ratios, which the eye sees as even steps. The light that the rim gives up goes to the middle of the disc, so the picture shows 93.5% of the light that the disc's area gives. A brighter middle would pass 65,472, the most that a 16-bit float holds, so it stops there in its own hue.

A small disc has too few pixels inside its rim to hold that light. A disc of up to 4 pixels across therefore gives each pixel its plain share of the light, and it goes over to the soft edge at 5 pixels. Every pixel that a plain share touches shows as white, so that disc is drawn half a pixel smaller in radius with all its light, and shows at its true width. A disc under 2.5 pixels is drawn that wide, with its light spread over it, so it holds steady while it moves between the pixels. The light stays within 2% of the 93.5% at every size, on average over the places between the pixels. One place gives a disc of 5 or 6 pixels up to 17% more or less. The one exception is the default sun at an exposure of 1, which meets the limit of the float from 3 to 7 pixels across, and there shows 72 to 88%. At a day's exposure it keeps its light.

The background draws the discs last, over the clouds and the fog, with the share of their light that shows through. So the rim is as bright in the picture behind haze as in a clear sky, and the disc keeps its size and its soft edge. Two things dim the disc later, and its rim with it: the marched clouds, which draw in a pass of their own, and automatic exposure. Behind fog a sun of 9.6 pixels draws 9.8 pixels wide, and behind a thin cloud 9.9. An exposure 4 stops darker shows the sun at 0.93 of its area and the moon at 0.85.

The soft rim gives bloom less light than a rim that is white to its edge. By calculation, with a sun 9 pixels across, bloom's first step takes in about a fifth less. The horizon still cuts a low disc at once. At 1600x900 with a 50 degree view, no pixel of the sun is more than 0.13 off a round disc's share. The disc is 9.2 pixels wide, and its true width is 9.0. An edge that fades the light in even parts is up to 0.43 off for the sun and 0.57 for the moon, in the test's 9.6 pixel disc, against 0.13 and 0.22. The shader library test holds the light, and `tests/image/sun-edge.spec.ts` holds the outline.

Rejected: a plain share of the light in each pixel at every size. It keeps all the light, but each pixel that the sun touches turns white, so the edge shows as steps.

Rejected: more samples in each pixel. Each sample is still white where it meets the sun, so the edge keeps its steps after the tone curve.

### Phones

The coordinator asked that the Low preset keep the analytic sky. The quality setting `physicalSky` is off on Low. There, a physical sky's settings draw the analytic sky: the same sun, moon, air and clouds. The core matches its brightness to the physical sky's mean light, from both CPU models, so the scene's exposure fits either sky. The aerial perspective stays on, since it costs what fog costs.

The disc of three.js's sky is about 1.75 times as wide as the physical sun, so on Low the sun and the moon looked larger and duller than on the other presets. The stand-in divides the disc's area by 3.06, which makes it as wide as the physical sun by area, and within 4 percent of the moon's width. It multiplies the disc's light by the same number, so bloom takes in the same whole light as before. The sky's environment map leaves the disc out and does not change. A page's own `{ sky }` keeps three.js's disc to the last bit. The stand-in draws no stars.

## Data

The `physical-sky` timing plan ran on a Mac (Apple M5 Max, Chrome 155, 120 Hz) at a load of 3.3 ([devices](../devices.md), [run file](../tested-devices/macbook-pro-chrome/20261012-214141-physical-sky.md)). Its page draws a ground of boxes under a low sun and clouds, with the window at 1512 x 758 points and 2 pixels to a point. Each item times three.js's analytic sky (off) against the physical sky (on), with the haze on the boxes. The figures are each side's median GPU time per frame, from the page's GPU timer.

| Item | Analytic sky (ms) | Physical sky (ms) | Difference (ms) |
| --- | --- | --- | --- |
| WebGPU, scale 1, sun still | 1.97 | 1.44 | -0.52 |
| WebGPU, scale 1, sun moving | 1.97 | 2.16 | +0.20 |
| WebGPU, scale 0.5, sun still | 1.77 | 1.77 | 0.00 |
| WebGPU, scale 0.5, sun moving | 1.77 | 1.97 | +0.20 |
| WebGL2, scale 1, sun still | 3.32 | 3.26 | -0.06 |
| WebGL2, scale 1, sun moving | 3.25 | 3.29 | +0.04 |
| WebGL2, scale 0.5, sun still | 2.79 | 2.78 | -0.00 |
| WebGL2, scale 0.5, sun moving | 2.78 | 3.18 | +0.41 |

- With the sun still, the physical sky costs what the analytic sky costs, within the timer's noise of about half a millisecond. The sky view table is not drawn again, and the background reads it once per pixel.
- With the sun moving in every frame, the sky view table is drawn in every frame. That costs 0.04 to 0.41 ms per frame. The transmittance and multiple scattering tables are drawn only when the air's settings change, so a moving sun never draws them.
- Every item held the display's 120 Hz, so no frame was late on either side.
- The CPU time per frame of both workers stayed at 0.07 to 0.21 ms on both sides. The diffuse light from the CPU's copy of the model adds no time that the page can measure, even with the sun moving.
- The page's timer measures whole frames, so the plan gives no GPU time for each table alone. SwiftShader's times say nothing about a real GPU, so the plan runs on a Mac's GPU only.
- The Low preset draws the analytic sky, so its cost does not change. Medium, High and Ultra draw the physical sky at the costs above.
- The allocation check (`bun run bench:allocation --atmosphere`, also with `--atmosphere-environment`, and on WebGL2) passes: no allocation per frame in the sketch worker or the render worker.
- Download sizes are under Consequences.

### The analytic stand-in's cached light

`scene.setBackground` runs every frame. A live scene moves its clock every frame, so its clouds
drift. With `physicalSky` off (Low), `update_sky` ran `analytic_stand_in` on every call. That
computed the physical sky's mean light from its sun and moon over 108 directions
(`AirModel::mean_luminance`).

It then matched the analytic sky's mean light, with its cloud noise, to that light. The air march
was most of the cost on the web core and on the native library.

The stand-in now keeps the physical mean light. Its key is the air, the height the sky is seen
from, and the sun's and moon's directions and strengths. A clock change alone reuses that light.

The sky and its analytic mean luminance still follow every atmosphere change. A repeated atmosphere
reuses the whole result. A change to any key value takes a new march.

The camera is not an input to the stand-in. The physical sky's tables and the sky maps keep
following its height. A new renderer's settings start with no cache.

Unit tests in `physical_sky_light.rs` compare cached and direct results for every atmosphere change.
They also count the marches. `tests/physical_sky.rs` checks repeated skies, a clock change, a preset
change to the physical sky and back, a camera move and fresh settings.

Picture identity rests on exact equality of cached and direct results. The unit tests cover all 21
atmosphere fields and both frame builders, and the real-GPU image specs cover the drawn output. No
pixel-diff artifact was made. `creek-gust` on WebGL2 measured 0.01464 against its 0.015 floor on
baseline too. It runs with `physicalSky` on, so the cache is not used there.

Figures:

- Node's V8 on the built single web core: 7 x 500 `setBackgroundSource` calls with Creek's
  background values and a new time each call. The median was 0.088 to 0.091 ms a call before and
  0.010 ms after. With a still time: 0.088 ms before and 0.00013 ms after. With `physicalSky` on,
  the still time was 0.000047 ms a call in both builds. With a moving clock it was 0.000049 ms
  before and 0.000103 ms after.
- Chrome, production web build, M5 Max, Creek at Low. Matched call-level figures: `setBackgroundSource`
  took 0.106 to 0.142 ms a frame before and 0.018 ms after. Core self time inside `onUpdate` fell
  from 0.128 to 0.169 ms to 0.029 ms. Busy time was 0.785 before and 0.770 ms a frame after, and GC
  was 0.025 before and 0.010 ms after. High (physical sky) stayed about 0.002 ms a frame in
  `setBackgroundSource`. Update-phase medians and whole-core self pairs came from runs with
  different queries and frame counts, so they are unmatched. Frame time was not shown to change
  either way because other GPU work moved it.
- Pixel 9 native app, 15 s steady probe, interleaved in time, three sessions each side. Matched
  stock and cached builds came from the same branch. Low CPU median fell from 12.25 to 11.20 ms a
  frame. Update phase median fell from 2.59 to 1.66 ms. Its mean fell from 3.03 to 2.20 ms. Replay
  is unchanged at 6.96 ms. The interval median was 66.67 ms in both builds, and average frame time
  was 64.75 to 64.47 ms. Draws and triangles alternate between two scene states in every session:
  528 or 529 draws and 775 or 776 draws, with 268.9k or 506.3k triangles. Their means match (652.0
  against 652.4 draws, and 387,117 against 387,626 triangles). Probe results match, and the two
  states alternate alike in both builds.
- High runs with `physicalSky` on, so the cache is not used: `update_sky` calls the cache only in
  the `physical_sky == false` branch. High's update phase shows no drop (2.082 to 2.032 ms, where
  Low falls by 0.93 ms). High CPU median was 14.46 to 14.77 ms and its mean 14.61 to 15.33 ms. The
  mean rises on the B3 session (15.33 against A3's 14.61); B1 against A1 was +0.04 ms, and the
  earlier reopen22 set gave 14.27 to 14.24 ms. The interval median was 100.11 to 100.00 ms. High is
  therefore not proven equal by its mean alone; the code path does not call the cache.

## Decision

- `scene.setBackground({ atmosphere })` draws the physical sky from Hillaire's three tables.
- Aerial perspective runs per pixel in the shaders' fog step, from values of each frame.
- The sky's environment reads a panorama of the sky made when each refresh starts.
- The Low preset draws the analytic sky with matched brightness.

## Consequences

- The sky model has two more copies: the shaders' and the core's CPU copy for the diffuse light and the frame's values. A unit test compares the CPU copy's transmittance and sky light with known values.
- The frame's uniform block grows by 96 bytes on every path.
- Every surface shader holds the haze step, so each shader build grows by 2 to 4% after Brotli, and the small sprite and line builds by 6 to 11%. The engine core grows by 2.5%, and the environment's generator by 2.2% for its panorama step. The physical sky's own shaders load on first use: 8 to 9 KB after Brotli for each GPU path.

## The light through the day

`timeOfDay(hour, { model: 'physical' })` gives the main light, the ambient light, the fog and the exposure that match the physical sky. The analytic model follows D-118's rules. Both models take the sun, the moon and the turn between them from one place in the code.

### Exposure

- The exposure follows `ratio ** PHYSICAL_ADAPTATION`, at most `PHYSICAL_EXPOSURE_LIMIT`. Here `ratio` is the day sky's mean luminance over the sky's at the sun's height. `PHYSICAL_ADAPTATION` is 0.6, and the limit is 4. The exposure has no floor.
- The sky's mean luminance is continuous across the horizon, and its interpolation blends in log space between the table's rows. It falls about 9-fold from 15 degrees down to the horizon. By 6 degrees under it, it has fallen about 700-fold.
- The day's exposure is about 0.55, which brings the physical day's brightness to the analytic model's. The day's ambient luminance times its exposure is 0.66 at noon, against the analytic model's 0.64, and 0.62 at 10:00, against 0.68.
- The exposure follows the sun alone. It moves from the dusk's to the night's `NIGHT_EXPOSURE` of 1.1 as the sun sinks from 6 to 19 degrees under the horizon (`NIGHT_EXPOSURE_DEPTH`). It then holds at 1.1 until dawn.

### The moon is brightest at midnight

- The physical moon stands opposite the sun and rises from the horizon as the sun sets, and the physical sky shows that moon. Its disc shows from the horizon up. It is highest at midnight and on the horizon at dusk and dawn.
- The moon's light, its sky's light, and its share of the ambient light and the fog fall with its height (`moonShareAt`). The share is the sine of its height over the sine of 60 degrees, raised to the power 0.35, and at most 1. The fall is gentle near midnight and quickens near the horizon, where moonlight crosses the most air.
- The physical moon's light is `PHYSICAL_MOON = 0.3`, a little below the analytic model's 0.4.

### The main light goes out with the sun's disc

- The sun's light goes out as its disc sets: full 3 degrees up, and gone on the horizon (`SUN_LIGHT`). [The owner's rule](D-118-sky-environment.md#the-sun-and-the-moon-set) asks that a sun that has set lights nothing. Once the disc is down, the glowing sky lights the scene through the ambient light and the sky's environment.
- The moon's light begins once the sun is 5 degrees down, and is complete by 21 degrees (`MOON_LIGHT = [-5, -21]`). So the moon never lights the scene while the sun stands up, and blue hour is the sun 5 degrees down, lit by the sky alone.
- Between the two, the light gives none, and only then does its direction turn from the sun's place to the moon's. Whenever the light is on, it comes from the sun's place, held 1 degree up as the sun sets, or from the moon's.
- The total light that a flat surface takes falls from 0.61 at golden hour to 0.18 at sunset and 0.12 through the turn. The owner sees any rise of the light there as a flash. Walls that face the sunset lose their red light by the moment of sunset.

### Ambient light and fog through the twilight

- The ambient light and the fog cross-fade between the sun's sky and the moon's night sky, with the same hand-over as the main light, so the twilight's fill never goes out.
- The sun's sky mean is held at a sun height of 1 degree under the horizon (`SUN_SKY_HOLD`), and the moon's sky at a moon height of 40 degrees (`MOON_SKY_FLOOR`). Either sky alone collapses at the crossing: the sun's sky mean falls to 0.001 at 6 degrees down. Held higher, such as at 5 degrees up, the sun's sky meets an exposure that still opens, and the scene brightens to twice its golden hour after sunset.
- Below 5 degrees up, the sun's sky keeps its hue (`SUN_SKY_HUE`). At the horizon the mean turns to a dull red, which tints the fog and the shade brown. From 1 to 6 degrees under the horizon the hue then turns to the blue of twilight (`TWILIGHT_HUE`), which the ozone high in the air leaves. A gray fog there veils the dark blue sky with brown.
- The moon's sky, times the exposure, falls from 0.13 at midnight to 0.09 at 05:00, and holds there until the sun's sky takes over. So the sky never goes dark before dawn, and the moon on the horizon shows a fifth of the glow that a full-strength moon would.

### The land's light between two fills of the sky map

A sky map follows a moving sun in fills of 20 frames, and blends each one in over 20 more ([D-118](D-118-sky-environment.md)). The physical sky's light falls more than tenfold while the sun sinks from 2 to 6 degrees under the horizon. In a day of 80 seconds that takes about a second, so the map's light is then several times too bright, and still red from the sunset.

So the map's light follows the sky in every frame that moves it. The CPU's model reads the sky toward five directions above the horizon, and each map keeps the reading of the sky that it shows. The map's light takes the change between the two: its brightness for the diffuse light and the reflections, and its color for the diffuse light. During a blend the kept reading moves by the same share as the light. The five reads take 4.3 microseconds in a native release build on an Apple Silicon Mac, against 654 for the full diffuse light. They read nothing back from the GPU.

A map that a sky layer drew keeps its light, since an aurora does not dim with the sky under it. The analytic sky needs none of this: a sketch dims it with `skyIntensity`, which takes effect at once.

### Rejected options

- **A near-full adaptation, such as 0.85 with a limit of 200.** At the darkest dusk it drives the exposure to its limit, and surfaces wash out.
- **An exposure of at least 1.** The physical sky's ambient light is about 1.9 times the analytic model's at noon, so the day looks flat.
- **An exposure that follows the moon's height.** It rises as the moon sinks toward dawn, to 3.4 at 05:00 against 1.1 at midnight. The scene brightens as the moon sets, and the low moon's disc and glow read as a sun's.
- **A moon held 25 degrees up.** It already stands there at sunset, so a hand-over to it swings the light 25 degrees and flips the shadows.
- **A main light kept on through the hand-over.** For an hour after sunset it grazes the scene from bearings where neither the sun nor the moon stands. When its bearing crosses Creek's stream, the water's ripples catch it as a red glint path, and the slope that faces it lights up. A grazing light gives a flat surface almost nothing, so turning it off costs no light.

### The curve

`Total light` is the key plus the ambient, each times the exposure, for a flat surface: `max(0, -direction.y) * intensity * exposure + luminance(ambient.color) * ambient.intensity * exposure`.

| Hour | Light height | Light intensity | Exposure | Sun height | Total light |
| --- | --- | --- | --- | --- | --- |
| 0 | 60.0 | 0.300 | 1.10 | -60.0 | 0.330 |
| 3 | 37.8 | 0.266 | 1.10 | -37.8 | 0.209 |
| 4.5 | 19.4 | 0.208 | 1.10 | -19.4 | 0.100 |
| 5.3 | 9.1 | 0.027 | 3.33 | -9.1 | 0.105 |
| 6 | 1.0 | 0.000 | 3.78 | 0.0 | 0.181 |
| 8 | 25.7 | 3.124 | 0.79 | 25.7 | 1.580 |
| 10 | 48.6 | 3.315 | 0.60 | 48.6 | 2.108 |
| 12 | 60.0 | 3.360 | 0.55 | 60.0 | 2.253 |
| 15 | 37.8 | 3.262 | 0.66 | 37.8 | 1.895 |
| 17 | 13.0 | 2.754 | 1.08 | 13.0 | 1.086 |
| 17.6, golden hour | 5.2 | 1.976 | 1.70 | 5.2 | 0.613 |
| 18, the horizon | 1.0 | 0.000 | 3.78 | 0.0 | 0.181 |
| 18.4, blue hour | 5.2 | 0.000 | 4.00 | -5.2 | 0.117 |
| 19 | 13.0 | 0.093 | 1.96 | -13.0 | 0.088 |
| 21 | 37.8 | 0.266 | 1.10 | -37.8 | 0.209 |
| 23, night | 56.8 | 0.296 | 1.10 | -56.8 | 0.314 |

How the figures were produced: `timeOfDay(hour, { model: 'physical' })` from `packages/engine/src/scene/time-of-day.ts`, with the total light worked out as above and Rec. 709 luminance.

- The total light falls from 2.25 at noon to 1.09 at 17:00 and 0.18 at sunset. Its least, 0.085, comes at 19:11, with the sun 15 degrees down. It then only rises to midnight, the brightest hour of the night. The morning is the same curve in reverse.
- Over the whole day the exposure stays within 0.55 to 4, and no 0.1-hour step changes it by more than 1.5 times. Between 0.05-hour samples the total light changes by less than 1.35 times, which is the sun going out.
- The showcase moods Dawn (06:12) and Dusk (18:24) lie before the moon's part of the night.
- Unit tests in `time-of-day.test.ts` hold the exposure's band and step, and the continuity of the sky's mean light across the horizon. They hold that the light comes only from the sun's or the moon's place while it is on, that its direction moves with no step while it gives light, and that it never shines up from under the ground. They hold that the light is 0 while its source is under the horizon and that the moon takes no part while the sun stands up. They hold that after sunset the light falls once and then only rises to midnight, that dawn mirrors it, and that every hour keeps a quarter of midnight's light. They hold that the moon's light dims as it sinks while the exposure holds at 1.1.

## Fog follows the mean sky light

The fog of `timeOfDay` takes the sky's mean light at every hour, and the exposure follows the same mean. A fog without a color takes the sky's color by direction instead, and holds to about that mean over near things, for the same reason ([D-541](D-541-fog-sky-color-and-cloud-rays.md)). The sky's light along the horizon is its brightest band, and at a low sun that band keeps the sunset's glow after the sun has gone. A fog of the horizon's light would reach an exposed luminance of 0.48 at blue hour, against 0.22 at golden hour. It would grow brighter as the sun sets and lay a warm haze over Creek and Night town, with only the fireflies reading. The analytic model's fog takes the sky's mean too.

- A unit test holds that the fog's red never exceeds 1.1 times its blue at any hour, which is the mean of a clear sky. The smoothness test holds the values between hours.
- Measured fog colors, red over blue: dawn 1.03, morning 0.75, midday 0.76, afternoon 0.75, golden hour 1.02, blue hour 1.03, night 0.52.
- The showcase scenes thin their own haze at golden hour: Creek's factor is 1.2, and Night town's is 0.7. `examples.md` records the pictures and the figures.

Without the veil, Creek at Dusk is dark. The sun is below the horizon, its main light is out, and the sky's environment is nearly out. The scene's fine detail survives: the spread that a one-pixel blur leaves out is 1.3 of 255 in the near band. A higher exposure, of 1.6 and 2.2 times, was rejected: it brightens the fog with the scene and adds no detail, so the exposure band stays as it is. A scene that faces the sunset, as the dawn side of Creek's route does, keeps a lit valley.
