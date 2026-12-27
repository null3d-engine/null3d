# D-419: GPU grass, and where the plants live

Status: decided by the owner, and built. `@null3d/grass` is a foundation add-on: a compute pass builds and culls its blade list on WebGPU, and an instance batch draws it on WebGL2. The demos make their own plants, and the showcase scenes load models built by script in Blender. Task: M3-V1, M3-V8.

Summary: GPU grass is a foundation add-on of its own, `@null3d/grass`. A compute pass builds and culls its blades on WebGPU, and the CPU fills instance batches on WebGL2. The demos make their own plants in code, and the showcase scenes load Blender-built plant models; no plant generator ships.

## Question

Does GPU grass come back, and where do the demos' plants come from?

## Rule

A feature lives in one place, and add-ons reach the engine only through public entry points ([D-173](D-173-addon-hooks.md)). The demos' plants are made in code or built by script, never by a shipped generator.

## Data

**Creek and the other demos.**

- Creek has 17 trees (oaks, beeches and birches) and about 200 ferns, hostas, shrubs and flower clumps. A Blender script builds them into about 3.1 MB of files, in the same counts on every preset.
- Its grass is 3,000 to 27,000 tufts of 13 blades in a strip about 44 m long, about 5% of the 160 m land.
- Only the grass and the water move.
- On an M5 Max at Medium, WebGL2 draws 7.1 to 7.6 million triangles a frame. Every tuft draws at full detail at every distance. The figure is the earlier Creek's grassy valley, which the cliff-top garden replaced.
- About a dozen demos write their own plants: at least five pine or fir generators, three grass versions and three leaf meshes. The only shared plant code is `examples/lib/pines.ts`.

## Decision

1. **GPU grass is a foundation add-on of its own,** `@null3d/grass`. Creek's hills are the "vegetation-heavy ground" that [D-179](D-179-technique-rulings.md), ruling 20, names as the trigger. Many kinds of project draw grass, and the demos draw it, so a reader can install what a demo shows ([D-378](D-378-vegetation-add-on-removed.md)). It is built in M3, not as a separate content pack.
   - **WebGPU:** a compute pass makes and culls the blades, and H2 draws them in the main view and the shadow views.
   - **WebGL2:** the CPU builds grass tiles of instance batches, which the engine culls in groups of 64 rows, with distance bands.
2. **The demos make their own plants.** The feature demos grow theirs in code, and the showcase scenes load models that a script builds in Blender ([D-378](D-378-vegetation-add-on-removed.md)). No plant generator ships.

## Options rejected

- **Grass for Creek alone.** It is the fastest path to a better Creek. But it would make a fourth grass, where rule 11 asks for one place.

## Consequences

- AGENTS.md rule 13 lists the grass among the foundation add-ons.
- `.dev/examples.md` gives the showcase rule on plant models. M3 holds this work as tasks M3-V1 and M3-V8.

## The grass's two halves

M3-V8's first slice builds the CPU half of the plan's two paths: `createGrass` places tufts on a
height function by integer hash and draws the hill in one instance batch for each tuft shape. A
preset draws its share: 0.35, 0.6, 1 or 1.25. The engine culls each batch's rows in groups. The
blades read the wind add-on's field at their roots, so one field moves the grass and the plants
together. The field's steady-air and sampling blocks are copied verbatim from the wind add-on's
`field.wgsl`, and a test fails when one copy is edited alone. The material takes the field's newest
layer each frame through `grass.setWindLayer`, which the page calls in its update.

**The far band's first build thinned, and a look review rejected it.** That build placed a quarter of
the near band's tufts past the first edge, gave their blades a single segment and widened them by
two. The review measured the crest's blade-green pixels at 36.2 to 18.3 per cent on WebGPU, 26.1 to
14.4 in compatibility mode and 20.9 to 11.6 on WebGL2, and saw wide sticks, a dotted lattice and a
density arc where the bands met. The arithmetic is why. A band's cover is its blades per area times
its blade width, so a band with a quarter of the tufts needs blades four times as wide, not twice;
the square root that the plan's line implies holds only when a blade grows in both its width and its
length, and only the width grew. The widening also lands where the ground hides it: a blade of one
segment is a triangle that tapers to a point, so its extra width sits at its root. The lattice is
the same two faults: single-segment blades are sub-pixel at the crest and rasterize as single
pixels, and every far row began to draw at one distance, so the engine's ordered fade dither fell in
one ring.

**The second build looked right and saved nothing, so the split left the code.** That build placed
every band's tufts at the same blade width and took the saving from the segments alone, 39 triangles
a tuft past the first edge against 65. It drew the hill at 3.54 ms at High on a Mac, a little
above the 3.47 ms of one band, because the far rows fell only to 60 per cent of the triangles while
the second batch and its band test cost the frame their own share. The review's rule was that a
saving which cannot hold the hill's look at its price is not taken, and this one cannot hold its
price at all. So the distance bands were removed rather than shipped unused: no page asked for them,
and a picture of the split would have recorded the rejected look as expected output. The record of
both attempts stays, because the arithmetic is the value that the work produced.

**What it costs.** The default hill holds 20,000 tufts at the High count, and Chrome on a Mac drew
it at 960 by 540 drawing pixels at each preset and path that its tier offers
([its run](../tested-devices/macbook-pro-m3-max-chrome/20261030-131312-vegetation-grass.md)).
WebGPU took 1.38, 2.36, 3.47 and 4.19 ms a frame from Low to Ultra at the median, with the wind
add-on's compute pass 0.07 to 0.13 ms of that, and the opaque pass at High carried about 1.3 million
triangles. The split hill's own runs are the two above, 2.59 ms for the rejected thinning and
3.54 ms for the look-preserving split, with their rows allocated once for Ultra's share: 43,750 rows
of 64 bytes. The default's High reading sits inside the vegetation's own 49.0 ms budget on the Apple
devices. The iPad, the S24 class and the Tab A9 Plus rows are owed. The picture holds the air still,
so its blades stand straight, and its references hold the three tiers of both sets.
`createGrass` draws on WebGL2 too, where the field's grid costs extra draws.

**The compute half.** On WebGPU and compatibility mode a compute pass builds the blade list and
writes its count. `createGrass` keeps the CPU's integer-hash placement, so both paths place the same
tufts, and uploads the placed tufts in a data texture of three texels each: the place rounded to whole
meters with the turn, then the rest of the place with the size. One workgroup of the pass loops over
the preset's share, writes each tuft's world matrix and ids into the draw's instance buffer, and
adds each one to the count word. The engine copies that word into the main view's indirect entry and
every drawn shadow view's (M3-E9), so the near cascades draw the same list and count as the camera's
view. The draw casts and receives shadows on both paths, and the blades' sway fades to nothing at
the distance that the page gives, so a far cascade that only the grass reaches keeps its cached
layer. The blades' tint comes from a hash of the tuft's root place on both paths, not from row
values, so one shader serves the compute draw and the batch alike. WebGL2 keeps the instance batch,
which the CPU fills.

**The view cull and the distance bands.** The grass sends the camera's place and lens to the pass when
the engine asks its draw, once before each frame, if it is ready. So the cull follows the camera with
wind or without, and the page makes no call for it. The pass culls each 4 meter tile against the camera's
frustum. It keeps a share of the far tufts from their roots' hashes. The fade reaches its floor at 24.31
meters, shortened from the authored 45: under 10 meters from the camera it keeps all of them; at 10
to 20 meters, 71 per cent; at 20 to 30, 28; and past 30, 25. A kept far tuft's blades widen toward the
inverse of its share, up to a limit that grows with the distance. The wide blades of one tuft hide each other, so a far tuft also spreads out
from its root, by half where a quarter of the tufts stay. Seen from 45 degrees on a sparse patch, the
kept quarter covers 85 per cent of the area that every tuft covers 40 meters away, and 83 per cent 26
meters away, by calculation. Without the spread it covers 65 and 63 per cent, and with blades of their
own width 29. The shortening removes 36.9 per
cent of the drawn tufts. Drawn with blades of their own width, it costs 0.768 per cent of the hill
crest's pixels and 0.085 per cent of the demo's horizon against the pictures at the authored distance.
The draw shader holds the same block, so WebGL2's batch collapses the tufts that the share leaves out. Both paths then draw
one hill. On the hill of 20,000 tufts at High the share keeps 8,452.

Each view then culls the kept list to its own box in the draw shader, from the frame's own matrix. The
camera's view draws its frustum. A light's view draws its cascade, whose box reaches toward the light
over the casters, so the near cascades no longer draw the whole kept list. A tuft's root and a point a
tuft's reach away go through the view's matrix, so the margin that a blade crossing the edge needs comes
from the view's own scale. The list stays the one that the compute pass writes; no second list and no
second count.

**Where the grass ends.** One rule gives every end of the grass: a share from 1 to 0, by which the
tufts of high hash shrink into the ground first. So the grass thins and lowers at once, and no ring
shows. The rule reads two things:

- **The tuft's height in the view's own pixels.** It fades from two pixels to one. A camera counts
  the picture's pixels, and a shadow view its map's texels. A shadow view also takes the scene
  camera's rule, so a tuft that is gone from the picture casts no shadow. The rule needs no setting,
  because a tuft under a pixel shows nothing that a page could want back.
- **A limit in meters,** `drawDistance` for the grass and `shadowDistance` for its shadows. It fades
  over the last fifth, and has no default.

The compute pass takes the camera's rule and the draw limit, so those tufts are not in the list. The
shadow limit and the texels are tests in the draw's shader.

The Island demo has 52,000 tufts at High on its banks. The table counts the triangles of its grass
in a frame, at 1600 by 900 on WebGPU. The camera draws it in two passes, and the sun in four
cascades. The indirect buffers gave the counts, and the pictures show no line in any version.

| View | Version | Camera | Shadow maps |
| --- | --- | --- | --- |
| The whole island from the air | No end | 856,000 | 1,712,000 |
| The whole island from the air | By size alone | 56,000 | 112,000 |
| The whole island from the air | By size, and 300 meters | 0 | 0 |
| The harbor | No end | 856,000 | 1,712,000 |
| The harbor | By size alone | 461,000 | 921,000 |
| The harbor | By size, and 300 meters | 65,000 | 131,000 |

A list of its own for the shadows would also save their vertices past `shadowDistance`. With both
ends in place at most 131,000 triangles are left to save there, and the list costs a second buffer
and a second loop over the tufts, so there is none.

WebGL2 gives its batch a draw range a little past the limit, where the shader has already shrunk
every tuft.

**The stress hill and the rows that compare.** The 20,000 tuft hill is a stress case: 17.3 tufts on
each square meter, and its rows hold no ceiling. On the Tab A9 Plus its High row is 961.54 ms with
the near shadows and 283.97 without. The rows that D-241's ceilings compare draw the hill at Creek's
own density. On the same tablet, 2,312 tufts, its valley's 2.0 on each square meter, take 306.09 ms
with the view cull and the far share and 318.77 without. 6,820 tufts, its bank strip's 5.9, take
490.73 and 527.17. The cull takes 4.0 per cent back at the valley's density and 6.9 at the strip's.
Neither row reached 208.3, the S24 class's High ceiling, which these rows were measured against as a
target because the tablet has no row above Medium. The same page with the grass switched off
measures 179.18 ms, which is 29.12 ms inside that target, so the base scene does not break it: the
grass at the valley's density adds 126.91 ms and at the strip's 311.55. The frame's own cost sits mostly in its opaque pass: with
the sun's contact shadows and the bounce light off, the scene measures 143.49 ms and the timer names the
opaque pass at 138.94. The timer times the frame's first seven passes one by one and adds every pass after them to
the last of those, so the 176.36 ms that it gave ambient occlusion's denoise was the opaque pass
and the rest of the frame in that slot. The three ambient
occlusion passes, which the contact shadows and the bounce light keep, cost about 43 ms: the same
scene measures 186.25 with the contact shadows on. The pictures show that neither effect changes what
the hill looks like: the four drawings, with either effect off and with both, are pixel for pixel the
same. With both off the hill at Creek's density measures 235.41 ms, 27.11 ms past the target, so the
effects' 43 ms does not close the gap either. The grass's fixed cost, its shadow pass and draw
setup, adds about 33 ms on top of the per-tuft cost. The owner ruled that the demo draws without the
two effects: their pictures are the same at Low, Medium and High, and the Creek sketch pins the
settings so a preset change does not bring them back. The far cover then closed the gap: at 24.31
meters the row measures 209.72 and 196.02 ms, mean 202.87, while 25.59 meters gives 217.45 and
216.60. The base page bracketed that block at 162.27 and 156.30, so the machine drifted about 6 ms
within it, and the 208.3 target sits inside the row's spread at the chosen distance rather than outside it.
The fit through two tuft counts first put the base at 211.9 ms and was read as the scene's own cost. A
fitted intercept is not a base frame: it carries everything the removal would also take away, whether or
not that cost varies with the count, and only switching the thing off gives the base. Every view culls the
kept list to its own box, the cascades among them, so a shadow view draws only the tufts inside its
cascade. It reads the frame's own matrix and the one count that the compute pass writes. On the
tablet the cull takes little back, because the cascades were never the large part: three runs at
2,312 tufts measure 288.75, 294.98 and 298.22 ms against 306.09 before, 3 to 6 per cent, and at
6,820 they straddle the earlier 490.73 at 466.35 to 497.68. The three cascade passes together time
at 2.1 to 2.2 ms a frame at the valley's density and 6.3 at the strip's. The row still misses that
target by about 87 ms, and the two places that could close it stand unchanged.
Two pictures hold the look. `vegetation-grass` holds the hill. `vegetation-grass-shadow` holds it at a
low sun, where the grass's shadows follow the count, so a view that drew the capacity would show the
rows past it.

**The clumps.** Tufts that each choose their own height, lean and tint average out to an even carpet.
So each tuft takes them from the nearest clump of a jittered grid, and draws toward its middle, as in
the grass of Ghost of Tsushima. The rest was judged on pictures of the creek's sedge:

- Clumps 0.8 meters apart left the top of a patch a level line. At 0.5 meters, with a height of its
  own for each tuft, more clumps of different height stand in the same view.
- In about a third of the tufts, a thin seed stem stands above the blades. Two on every tuft hid the
  green, so each mesh holds one, and the shader lowers it among the blades of the other tufts.
- The rim of masked ground stays low, so the outline of a patch is uneven. A tuft finds the rim with
  one more call of the mask at load.
- The clump's height and lean travel in the tuft's matrix, so a draw reads no new data on either
  path. In the compute path, the third texel of each tuft holds them. The clumps add no vertex, no
  triangle and no draw.
- Tufts that stand close hide each other, so a field of clumps shows more soil at the same count.
  Wider blades close that gap, but near the camera a blade of 4 cm looks like a leek. So blades keep
  natural widths: 10 to 20 mm in wild grass and 7 to 12 mm in a lawn. A part of the triangles builds
  short blades of one triangle each, where a tall blade takes five. The tuft then holds about twice
  as many blades with the same triangles, and half as many vertices again.
- A far blade gains at most 1.2 mm of width for each meter of distance, which is about one and a half
  pixels.
- A blade holds how dry it is as one value over the whole blade, in the second texture coordinates.
  With smoothed edges a sample lies past the edge of a thin blade. A value that shares a coordinate
  with the place across the blade gave 44 per cent of the grass pixels a wrong color there.
- A root moves in steps that the half floats of the data texture hold exactly. So the compute pass
  and the instance batch find the same root, and raise the same stems. Each root lies in the middle
  of its step, clear of the borders where the stem's choice changes. On a border, rounding could
  change the choice from frame to frame as the camera moves.
- The fold and the ribs of a blade are shaded, not built, and they fade out where a pixel is too wide
  to hold them.

**Light through the blades.** A low sun behind the grass now lights its tips in the blades' own
color, through the engine's diffuse transmission, with the option `translucency` from 0 to 1 and a
default of 0.8 ([D-531](D-531-light-through-grass.md)). The sun and sky keep the lit upper normal,
and the light from behind and the gloss take the camera-facing side of the blade. A mown lawn keeps
the color it is given, so a white lawn stays white (red per blue 1.30 before the fix, 1.066 after,
below the test's 1.1 limit); wild grass turns a little yellower. The sun's shadow map shades the
glow, and with a sun in front the field's brightness stays within its 7 per cent limit. The option
stays set at creation even at 0: leaving it out selects the engine's plain builds, whose shadow
lookup skips a surface whose normal faces away from the sun, and the grass would lose the wall's
shadow on its front light. The 20,000-tuft stress hill measured 7.21 and 7.14 ms a frame at the
default and 0 on WebGPU, and 15.61 and 15.35 ms on WebGL2 in one busy-machine pair; a second pair
spread more widely. The one WGSL compiles 240 light-through builds of 513, each 12.5 to 15.3 per
cent larger than a plain build. The new `grass-backlight` spec guards the glow, color, tips, shadow
and front brightness on all three paths, and the planted faults fail it. Every reference picture
with grass can change; the list is in D-531.
