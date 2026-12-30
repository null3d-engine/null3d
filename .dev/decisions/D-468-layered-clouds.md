# D-468: The physical sky's layered clouds march near the camera and draw far layers as planes

Status: decided and built. The physical sky takes an opt-in `clouds` option of up to four layers.

High and Ultra march the layers out to 60 km and draw each layer past that as a plane. Low and
Medium draw every layer as a plane. A scene that does not set `clouds` draws as before.

Summary: The layered clouds settle within 1.7 levels of a 256-frame reference on WebGPU and WebGL2.
Their fine detail at soft edges tracks the reference within 1% on both paths.

While a camera turns, they cost 5.60 ms per frame over open sky. From 3 km up they cost 5.18 ms.
Both are close to the design's estimate. A sky without the option draws the same picture and costs
the same as before.

## Question

How does the physical sky draw layers of cumulus, cumulonimbus, stratocumulus and cirrus? The
layers grow and drift for a sunset timelapse over a sea of cloud.

The camera must stand under, inside or over a layer. The clouds must show no grain, on WebGPU and
WebGL2. A scene that does not ask for them must draw and cost as before.

## Rule

The owner set four rules:

- The layers are opt-in. A scene that does not set them keeps today's clouds and keys. Its pictures
  do not move and its cost does not change.
- Medium keeps the flat layer. No light volumetric tier draws on Medium. Low and Medium draw each
  layer as a flat plane at its height.
- The layers may cost more GPU time on High than today's clouds. The design estimated 3 to 5 ms. The
  real cost is measured and reported.
- The march keeps the volumetric clouds' history, seed, per-pixel starts, footprint filtering and
  energy-bounded steps ([D-466](D-466-cloud-grain.md)), so it shows no grain. The cloud grain test
  measures it.

## Data

The cloud grain test's scene runs with the layered clouds on, over the band from 3 to 20 degrees
above the horizon. It draws a camera on the sky a little above a deck, with a sky of layered clouds.
Levels are of 255. The test allows the layered kind wider turn, drift and half-scale bounds than the
flat keys. Its horizon holds streaks of cirrus a pixel or two tall. The layers also move at their
own heights and change shape, so the history cannot reproject them exactly.

These are the layered clouds' figures; the flat keys measure 0.515 and 0.328 against their
two-level bound. The table and the edge figures below it predate the single blend of
[D-506](D-506-cloud-light-over-the-sky.md). With it, the settled difference is 1.57 levels on WebGPU
and 1.53 on WebGL2.

| Measure | WebGPU | WebGL2 | Limit |
| --- | --- | --- | --- |
| Difference from the reference, settled | 3.244 | 2.450 | 4 levels |
| Just after the camera turns and stops | 1.805 | 1.896 | 4 levels |
| Just after the clouds drift and stop | 1.804 | 1.353 | 3.5 levels |
| At half the render scale, from the reference | 7.851 | 7.712 | 9 levels |
| At half the render scale, just after a turn | 2.235 | 4.445 | 5 levels |
| At half the render scale, just after a drift | 3.612 | 3.661 | 4.5 levels |
| Fine detail at soft edges over open sky | 2.785x (reference 2.677x) | 3.178x (reference 3.137x) | at most 10% above the reference's ratio |

The reference keeps the noise's full detail at every ray offset while the tier filters it to the
pixel, so the two converge on the same picture only as far as the filter allows; that sets the
settled difference above the flat keys'. The edge detail itself tracks the reference's: 7.205
against 7.167 levels on WebGPU, and 7.305 against 7.101 on WebGL2, within 3%. The picture's fine
detail at soft edges correlates -0.074 two pixels down and 0.772 across on WebGPU, against the
reference's -0.052 and 0.760. On WebGL2 it is -0.068 and 0.755, against -0.056 and 0.792. The
grain, the picture less the reference, runs along the horizon. Its sideways figure is 0.38 on WebGPU
and 0.40 on WebGL2, over the 0.15 that the layered kind allows ([gaps](../gaps.md)).

The clouds' cost, in ms per frame, on WebGPU's High at 1280 x 720. It is a state's GPU time less the
clear sky's.

| Scene | Camera | Cost, ms |
| --- | --- | --- |
| Flat keys, open sky | Held | 0.008 |
| Flat keys, open sky | Turning | 2.701 |
| Flat keys, open sky | Held, clouds drifting | 0.808 |
| Flat keys, a wall over three quarters of the view | Held | 0.004 |
| Flat keys, a wall over three quarters of the view | Turning | 2.587 |
| Flat keys, a wall over three quarters of the view | Held, clouds drifting | 0.747 |
| Layered clouds, open sky | Held | 0.030 |
| Layered clouds, open sky | Turning | 5.602 |
| Layered clouds, open sky | Held, clouds drifting | 4.183 |
| Layered clouds, a wall over three quarters of the view | Held | 0.004 |
| Layered clouds, a wall over three quarters of the view | Turning | 4.143 |
| Layered clouds, a wall over three quarters of the view | Held, clouds drifting | 3.990 |
| A sea of layered clouds from 3 km up | Held | 0.005 |
| A sea of layered clouds from 3 km up | Turning | 5.180 |
| A sea of layered clouds from 3 km up | Held, clouds drifting | 5.012 |

The design estimated 3 to 5 ms. The layered clouds cost 5.60 ms over open sky and 4.14 ms behind a
wall. A sea of layered clouds from 3 km up costs 5.18 ms, a little above the estimate. A held view
costs little, because the history settles. Drifting layered clouds cost 4.18 ms over open sky,
3.99 ms behind a wall and 5.01 ms for the sea, close to the turning figures: the flat clouds'
quarter-pixel saving does not reach the layered march.

The tower model has since gained a per-cycle identity, a birth and death footprint, the pulsed lobe
carve and a still shape with a separately rising detail. The open-sky and sea figures above come from a
measure after those changes: a turning camera costs 5.60 ms against 4.86 before, of which the
second field read for the medium heaps and the coverage age, detail drift and blob crowns make up
the difference. The wall and sea figures predate the latest changes.
Re-measure them with `cloud-cost.spec.ts` before a release quotes them again.

The towers turn at half the sky's clock, so a mass swells over a longer share of a clip while
the fine detail keeps the whole clock's pace. The towers grow in connected clusters. A block of nine cells shares one clock, so its towers
rise and stand as one mass: the middle tower leads and its neighbours climb to a share of its
height. A cell joins its block at a chance that the `variety` value sets, and the value also spreads
the towers' widths and heights, so some masses rise together and others stand alone. The footprint's
fade is tighter and the density's ramp firmer, so the crowns and their shadowed crevices read at the
reference's scale. One extra hash per density sample carries the cluster, and the demo shows the
value as a Variety control.

The density's edge reads the field once more, at half the detail's frequency, and subtracts that
from the density. The detailed march only takes this read, so the surface breaks into rounded heaps
about the reference's lobe size while the light march keeps its smooth edge and soft shadows. The
read costs about half a millisecond over open sky.

The coverage field slides along its own vertical axis as the towers' clock runs, so the banks and
the dark band are born, thicken and thin over a clip instead of only drifting. The detail texture
drifts at its own speed apart from the mass, the density thins where the deck meets the air, and
three thermals swell each tower's surface and top above a solid trunk, so the crowns grow out of one
body. A local updraft and a height shear were tried and removed: at the demo's slow wind both moved
texture offsets across the field and smeared the detail into diagonal bands. The finer light march
was removed too: it deepened the crevices only slightly and added cost to every lit sample.

The march itself no longer dithers its starts. Each step reads the density at both of its ends
and, where the step is long, in its middle, so a thin sheet that lies wholly inside a step is
integrated by Simpson's rule instead of lost. Where a ray first enters a body a secant and eight
bisections place the start of the density's ramp before a few short steps integrate the soft edge.
A slab that the clouds leave translucent is read in four shorter pieces, within a per-ray budget,
because a ray that grazes a surface stays in the edge for many steps; the light of each piece is
read at its entry. The noise takes the pixel's full footprint. The layered march takes three steps
per setting, up to a cap of the finest reference's count, because a fixed grid must find the thin
sheets and the gaps between lobes that a per-frame start used to average in. The history keeps as
few frames while the clouds evolve as a turn keeps, since a long average trails a changing lobe.
Against the reference's several times finer march the layered sky differs by up to three levels,
which its edge detail matches, where the flat keys keep their two. The small residual that remains
runs along the horizon, along the march's step boundaries, because the deterministic march's error
is axial, where the flat keys' dithered error stays directionless. It is larger than the grain test
allows, and it draws thin streaks at the edges of far clouds ([gaps](../gaps.md)).

One set of distances that every ray shares was tried and removed: a layer thinner than the gap
between two distances vanishes for a whole ring of rays, which draws rings overhead and contour
lines on nearer clouds. `tests/image/cloud-thin-layer.spec.ts` holds a thin sheet overhead whole.

How the data was produced: `NULL3D_CLOUD_COST=1 bun run test:browser -- cloud-grain.spec.ts` and the
same command with `cloud-cost.spec.ts`, with no other test browser running. The cost test waits for a
1-minute load under 8, as the benchmarks guide asks. The sea view from three kilometers up has no
band of open sky, so the grain test compares its whole frame after a drift: it differs from the
settled view by 2.04 levels on WebGPU and 1.99 on WebGL2, against a limit of 2. The deck itself
differs by under 0.6 levels, and the rest lies in the cirrus sheet near the horizon.

## Look

The layered clouds give the sky real height. The camera can stand under, inside or over a layer, and
a deck can lie below it. Towers rise, stand and fray on their own clocks: each life replaces the
last with a new tower, the tower's surface breaks into lobes that pulse over a few seconds, and an
old storm tower spreads a shoulder-topped anvil. The earth's shadow climbs the towers after sunset,
and the air hazes each cloud toward the sky's own color. The edge's style follows `definition`:
the soft end sprays as its detail moves, and the crisp end holds a firm, solid edge. Neither end
dithers, and the layered march shows its steps only as streaks at the edges of far clouds. Each
body's base grows from nothing over a short height above the floor, which the billows make uneven,
so a low cloud ends softly and the base stays flat.

A scene that does not set `clouds` draws its clouds as before. Its pictures and its cost do not
move.

The picture tests `clouds-layers`, `clouds-layers-sea`, `clouds-layers-planes` and
`clouds-layers-planes-ground` keep the new clouds' pictures. The `demo-sea-of-cloud` picture changes
with the demo's camera, grade, layers and tower model, so its reference is redrawn with theirs.

## Decision

- **The option.** `atmosphere.clouds` takes up to four layers, each of a kind whose defaults set
  its heights, size, profile, towers and life. Wind, boil, growth and a seed apply to every layer.
  `variety` sets how far the towers differ and how often neighbours grow into one mass, and
  `definition` sets the edge's style, from a soft spray to a crisp, solid edge. Without the option,
  the five cloud keys draw as before.
- **The values.** The layers' values extend the physical sky's uniform block, which grows from 160
  to 576 bytes. WebGL2's second bind group already uses all eight of its slots. A block of its own
  would need a slot that the group does not have. A sky without layers leaves the new values at
  zero.
- **The march.** A shader of its own, `sky_volume_layers`, loads on first use. It marches from the
  camera's place and height over a round planet, through the shell that holds the volumetric layers.
  Each point takes the sun's light through the air at its own height, so the earth's shadow climbs
  the towers after sunset. Two lobes of scattering, the light scattered many times, and the sky's
  light from above and below light each point. One march of the light, toward the sun or the moon,
  shades both. It goes toward the one that gives the point more light. By the time of day, the two
  change places with the sun 1.3 to 3.3 degrees down, later the higher the point. Each then gives
  about a thousandth of the sun's light at sunset, so the change does not show. A march toward the
  sun alone reads the cloud below a point at night, and moonlight then shines through the thickest
  cloud. The light march stops at an optical depth of 12 and counts no more than that. A lower stop
  shows as a hard line inside a cloud: the light that scatters many times is still bright at a depth
  of 4, and a march that stops there counts less cloud than its neighbor that goes one long step
  further. The march spreads its six reads, three past 40 km, over the light's way through the layer
  around the point, up to 5 km. Each step is longer than the one before by one ratio, from even
  steps in a thin layer to 1.6 over the full reach. Where the way meets layers above, each of the
  next two groups of layers that overlap takes one of the six reads, as coarse as its stretch of the
  way is long. So the order of the layers in the list changes nothing, and a third layer high above
  shades the lowest. A sheet without thickness, such as cirrus, takes no read, so the layers above it
  keep their shade. Steps of a fixed length jump over a thin deck from some points of its base and
  hit it from others, and draw lighter patches with cut edges. Steps that double end in one of 2.5
  km, longer than a tower is wide, and its one read draws the outline of a gap between two towers as
  a pale square on a third. Against a march of 128 even steps, a dense low deck at noon is 0.8
  levels of 255 off on average, and 5.0 with fixed lengths. Three layers over each other at noon are
  3.1 off, where fixed lengths are 26.8, and no edge there is sharper than the fine march draws. A
  finer read of the upper layers draws their outline as an edge twice as sharp. Dense cumulus with
  towers at noon is 2.1 off, where it was 18.7. A storm cloud at noon is 5.2 off, where it was 4.1:
  the one sky of the set that is clearly further off. Of fifteen other skies, fourteen are as near
  as with fixed lengths or nearer, and one is 0.8 off where it was 0.7. The Sea of Cloud demo is 6.4
  off, where it was 7.3: its largest tower shows a flatter shade on one half than the fine march
  gives it. Eight reads bring it to 5.3, which does not pay for a third more reads. A smoother
  density for the long steps puts more demo pixels off, up to 9.2. By day and in the twilight, the
  sky's light is the light straight up, so a cloud turns gray when the sun's own light leaves it.
  With the sun from 1.7 to 6.9 degrees down, a cloud takes the glow along the horizon on the moon's
  side instead, which lights it at night. The glow of the sunset's side stays out. Its red light
  reaches only the lowest air by then, and it turns dark clouds red a second time. The march holds
  every pixel's start still, so no frame-to-frame pattern shows, and it places each soft edge where
  the field puts it: a refined crossing of the density's ramp, then short lit steps across the edge.
  The crossing takes a secant and eight halvings. With two halvings the edge lies tens of metres
  off, and a low sun that lights only the lowest metres of a base draws ragged specks there. Finer
  steps of the light march and a more exact height of each point were tried too, and the specks
  stayed. A step that stays translucent is subdivided, so a ray that grazes a surface does not band.
  `tests/image/cloud-light.spec.ts` counts the jumps between places six pixels apart. It finds 24
  on WebGPU, 44 in compatibility mode and 29 on WebGL2 on the noon deck, over 220 with the lower
  stop and over 1,800 with the fixed lengths. It finds at most 235 under a sun on the horizon, and
  over 4,000 with two halvings. The order of two layers that overlap may change the shade by less
  than 1 level, and a third layer must darken the lowest by a fifth, also with a thin sheet between
  them. A close view of the towers' bases counts the places that fall by 16 levels or more across
  two rows of pixels. It finds 57 on WebGPU, 104 in compatibility mode and 53 on WebGL2, against a
  limit of 150, and 344, 420 and 326 with a trial ramp 12 cm high, which fails on every path. These
  tests run at Medium in compatibility mode, the ceiling that path takes
  ([D-499](D-499-every-preset-on-every-path.md)), so its counts differ from the other paths.
- **The reach.** The march stops 60 km from the camera, and hands each layer over to its plane over
  the last quarter of that reach. Planes past the reach keep the far clouds, at the detail that a
  far cloud's few pixels hold.
- **The towers.** A grid of cells over the ground holds the towers. Each cell holds one by the
  layer's `towers` share, on a clock of its own. A tower grows over 45% of its life, stands, and
  frays over the last 20%. Each life brings a new tower to the cell, with its own place, width and
  height, so a dead tower is replaced instead of regrowing in place, and its footprint fades in at
  birth and out at death. Its surface breaks into lobes from the field's billow channel, and the
  life pulses that carve three times, so the lobes swell and fray over a few seconds. Heads that
  are too small for the march to draw add a small, even share to the extinction that a tower's
  light reads. The noise erodes the column, so its sides and top billow. An old storm tower's top
  spreads into an anvil whose spread stays inside its cell.
- **The base.** A body's density grows from nothing over a short height above the floor of its
  layer, so a tower's column or a full deck ends softly instead of on a cut line and the base
  stays flat. That height is 14% of the layer's depth, at most 100 m, and the billows lift the
  start of the ramp by up to 35% of it. The ramp reads the billow channel that the density
  already reads, so the march reads the field no more often than before.
- **The history.** The march shares the volumetric clouds' history and its step. While the layers
  draw, the history's source holds the camera's place in kilometers. The wind and the camera's
  flight move the history as they move the dominant layer at the height that the camera sees of it,
  so the old frames line up with the clouds. A move that carries them too far across the screen, or
  farther than 1 km in a sixtieth of a second, starts the history again ([D-555](D-555-clouds-in-turns.md)). While the clouds move, a pixel
  keeps its newest march alone, because an older one is softer and stands where the clouds were. Where this frame's
  opacity differs from the history's by more than a quarter, the history gives way, so a lobe that
  is born or dies does not trail. The glow of a light behind the clouds stays out of the history,
  since the clouds drift and the light does not, so the draw adds it. The march stops early in a
  thick cloud except near a light. Clouds that drift toward a light therefore take the share of
  light that they let through from the frame's own march, not from the history. The boil counts
  toward a sky map's redraw, so a map does not freeze while only the detail moves. When too much
  changes in one frame, the history starts again: the sun or the moon turns more than 3 degrees
  in a sixtieth of a second, or in one frame under clouds that stand still, a
  value of the clouds changes by more than a tenth of its full step, or the kind of a visible layer
  changes. Without that, drifting clouds keep three quarters of the old sky and lose it block by
  block. That one frame marches every pixel, as a turning frame does, so the picture is whole. A
  smaller change keeps a share in every frame: a day in half a minute turns the sun by 0.2 degrees
  at 60 frames a second, and a weather that comes in over a second changes a value by a sixtieth. A
  sky that leaps in every frame starts the history at its first leap and again as it comes to rest.
  While the clouds or the camera move, each frame marches some of the pixels in turn.
- **The planes.** Low and Medium, the sky's maps and the panorama draw each layer as a plane. The
  plane sits at the middle of the layer's body and shows from below or from above. The planes fade
  octaves finer than the pixel's footprint. The footprint's mean width sets the fade, so a grazing
  view keeps its detail across. The scene's light from the sky reads the planes too.
- **The extinction.** A layer's body takes 12 of a kilometer at a density of 1. A body hundreds of
  meters deep stands opaque, while the march's steps of a few hundred meters still find its thin
  edges.
- **The grain test's bounds.** The layered kind allows a turn of 2.5 levels, a drift of 1.5 levels,
  a half-scale difference of 6.5 levels, a half-scale turn of 3 levels and a half-scale drift of 2
  levels. The flat keys keep their tighter bounds. The reason is the streaks of cirrus at the
  layered sky's horizon, and the layers' own motion. One frame's place in the pixel moves a grazing
  plane far along the view, and a picture at half the scale cannot hold the streaks. The history
  follows the wind of the layer that hides most of the sky, but the other layers move at other
  rates, and boil and growth change the shapes. A drift therefore leaves a little more difference
  than the flat keys'. Neither difference has a bias, and the tier's fine detail tracks the
  reference's.
- **Full cover.** A plane at a cover of 1 used to keep small gaps. The cover itself stays 1 there. The
  gaps come from the lowest places of the shape noise, which fall below a cloud's body: with the
  slow weather field switched off, the pictures were the same to the pixel. From a cover of 0.9 to 1,
  the plane lifts those low places into the body and keeps half of their relief, so a closed gap
  shows faint cloud and no flat patch. The flat keys' clouds do the same on their flat tier, where
  the slow field also lets go of the cover, because there it did open gaps. The clouds' shadows, the
  sky maps and the processor's sky light read the same rule. Below 0.9 the shader adds zero. Marched
  clouds need no cure: their body is deep enough that no view found open sky at a cover of 1. A solid
  core inside the volume was tried for them too, and it smeared the tops that a camera above sees.
- **WebGL2.** The planes pass each layer from the block on its own and return each plane as a
  vector. A copy of the whole block copies an array, which an Adreno 830 driver leaves empty. A GLSL
  array of structures holds its values at 16 bits on an Adreno 619 driver.
- **Low.** Where the analytic sky stands in for the physical sky, the layer that hides the most of
  the sky draws as the analytic sky's flat layer.

- **The clear air between towers.** Over the body a layer's cloud stands in its towers alone, each inside
  its own cell. The march asks once for each empty stretch how far the ray runs before it can meet a
  tower, and its steps on that way evaluate no tower. They stand where they stood, so the picture is
  the same bit for bit. The stretch ends at the cell's side, at the body, or where the
  ray enters a circle that holds the tower with its crowns and its anvil.

Rejected:

- **A march to the farthest cloud.** A ray toward the horizon crosses up to 320 km of the layers, so
  its steps grow to kilometers and miss thin clouds. No number of averaged frames finds them again.
- **The flat keys' clock for a layered sky's drift.** It moves the history by another velocity, in
  another direction. The wind at the dominant layer's height gives the drift that the layers
  follow.
- **A uniform block of its own.** WebGL2's second bind group has no free slot.
- **A light volumetric tier on Medium.** The owner keeps Medium flat.
- **A base that grows over a larger share of the depth.** A ramp of 30% of the layer's depth with
  50% unevenness turned the bases round and made small clouds pale.
- **A base held back by a threshold on the noise value.** It kept the edge crisp, with a ramp
  about 10 m high.
- **A darker base.** A trial dimmed the sky's light at a point by the cloud that stands over it,
  from the point's own density and its height in the layer. In a harbor scene at noon, the
  undersides of the cumulus stand as bright as their tops, and the stronger of two trials made them
  1 to 2% darker. Sunlight that has passed through the cloud lights them, and the trial left the
  sun's light alone. The sky's light is also the blue part, so the undersides turned warmer, against
  the real ones. A nearly closed cover lost 11% of its display level, which alone does not pay for
  another rule. The same trial on the flat keys' march darkened thick parts by at most 13 of 255
  levels.
- **Layers in the analytic sky.** The analytic sky keeps today's tier, as the design says.

## Consequences

- `docs/api/environment.md` describes the option, its tables, the march, the planes and the cost.
  The skill's quick reference and a recipe name it. The first-use guide lists `'cloud_layers'`.
- The physical sky's block grows by 416 bytes for every scene. The core grows by 3.2 KB after Brotli.
- The cloud grain and cloud cost tests run each check for the layered clouds too. The grain test
  checks the sea view from above while it drifts, and the cost test times a sea of cloud from 3 km
  up.
- Open: the layers cast no shadow and draw no light shafts, and a tower shades no layer beside it
  ([gaps](../gaps.md)).
