# D-590: The showcases and the water add-on lighten in the lowest quality tier

Status: decided and built: the water add-on's lighter surface, the shared stage's aerial-perspective
switch, the Creek's and the Island's tier cuts, the plain tier materials of both scenes, the engine
fix that gives no culling buffers to views that draw no scene, the
Island's load before the first frame on either GPU path, and the longer wait for a settled page. The tablet at `b46617d14b` and at `ef854a534e` built the water pipeline on
every page with no E1307. The plan's floors are still missed: at `fef9ff5f6c` the settled Creek drew
5.35 frames a second on WebGPU, short of 8; at `c08ea58c16` the Creek drew 4.72 on WebGPU and 4.35
on WebGL2, the Island on WebGPU settled 10.1 seconds after its first frame but drew 2.83 frames a
second and held 658.4 MiB against 440, and the Island on WebGL2 did not settle in 120 seconds. At
`207ab4f6d2` the tier's coarser meshes, leaf cards and shadow casters left the Creek at 3.77 and
4.57 frames a second and the Island at 2.74 and 2.33, and the Island on WebGPU held 645.5 MiB. At
`4312317f02` the engine gave the Island's WebGPU tier no buffers for the 19 full-screen passes'
views and the Island loaded before its first frame on either GPU path: the Island on WebGPU held
391.3 MiB, within 440, settled 4.7 seconds after its first frame, and the Island on WebGL2 settled
37.2 seconds after its first frame and held 418.6 MiB, and no page lost its GPU. The four Creek
and Island pages still missed their floors (Creek 4.20 and 4.50, Island 2.31 and 2.66), and the
Island on WebGPU drew slower without its depth prepass (2.74 at `207ab4f6d2`), so the Island keeps
its prepass. The Creek too keeps the engine's tier prepass choice after the diagnostic pages below
showed it pays there (10.33 frames a second with the prepass at the candidate detail values
without the grass, against 7.09 without it). Three candidate cuts were tried and reverted: coarser tier detail, the Island's
clear tier sky and the thinner tier grass. With them at
`f39465275f` the plan run drew the Creek at 6.37 frames a second on WebGPU and 5.25 on WebGL2, and
the Island at 3.36 and 2.63; the floors are still missed. The diagnostic numbers are kept under
decision 8 as the evidence for the owner's decision. The plan run at `f7d17067ca` (run
20270101-201131), with the candidate cuts reverted, the plain-tier fixes in and both scenes on the
engine's prepass choice, had every page settle with no GPU loss and within its memory limit: the
Creek held 133.5 and 142.5 MiB, the Island 354.9 and 388.5 MiB, and Skyway passed. Only the rates
still missed their floors: the Creek drew 5.89 frames a second on WebGPU and 3.70 on WebGL2, the
Island 2.80 and 2.63.

The owner ruled that the lowest tier draws coarser detail, and refused a lower
render-scale floor; High, Medium and Low keep their look. The build under decision 8 sets the
engine's tier detail settings at their deepest values (`lodThreshold` 16, `cardThinning` 64,
`lodShadowThreshold` 16) and carries the casts each showcase builds: at a tier start the Creek
builds a coarser land, cliff wall, creek sheet, lip ledges and rock mesh and stands half its ground
cover, and the Island hands its trees over to their cards twice as near and halves its sea segments;
the Island also stands a quarter of its planting, which follows the tier as it enters and leaves. The
Island's own shadow caster detail moved into its own settings so the tier's cut reaches it. The
clear tier sky and the thinner tier grass are not built.

The plan run at `b01f6c5041` (run 20270102-035730) had every page settle with no GPU loss and
within its memory limit, and the Creek passed on WebGPU at 8.36 frames a second and 127.3 MiB.
The other three pages still missed their floors: the Creek drew 4.95 frames a second on WebGL2 and
the Island 3.39 on WebGPU and 2.60 on WebGL2. Two findings from that run set the further cuts: the
Creek's WebGL2 page drew 1.66M triangles against the WebGPU page's 0.56M, and the Island's WebGPU
page spent 289.9 ms on 1.14M triangles and 1,166 draws. The Creek's two lip ledge meshes were
9,180 triangles together and the next run counted 313,241 fewer WebGL2 triangles than the first
(1,659,310 to 1,346,069); the Island's sea mirror redrew the whole island, half its triangles and
draws. The build at `9cb9752d2c` cut both at a tier start (decision 8).

The plan run at `9cb9752d2c` (run 20270102-062046) had every page settle with no GPU loss and
within its memory limit: Creek WebGPU passed at 8.70 frames a second and 126.1 MiB, Creek WebGL2
drew 5.12 frames a second and 138.5 MiB, and the Island 4.90 on WebGPU (0.1 under its floor) and
3.94 on WebGL2. Its cliff cut had its error multiplied instead of divided, so the cliff tiles took
their coarse level four times farther away; the next build divides it. The WebGL2 pages also drew
their town's code-built forms in clusters of 64 rows, each visible cluster drawing 64 instances of
its mesh whatever the number of rows; at a 1-row form such as the square's fountain, 63 of the 64
instances draw nothing. The next build lists a one-row static batch by its row, draws the Creek's
water mirror as the sky alone and stands every other tree of each kind, and leaves the Island's
wall-top loose stones out at a tier start (decision 10).

The plan run at `f8a2a31f72` (run 20270102-110748) had every page settle with no GPU loss and
within its memory limit. Both WebGPU pages passed: Creek at 9.84 frames a second and 125.4 MiB, the
Island at 5.01 and 322.7 MiB (0.01 over its floor, within noise). Both WebGL2 pages still missed:
Creek 6.01 against 8 and the Island 4.05 against 5. The WebGL2 triangle cuts were large (Creek
1,346,069 to 686,934, the Island 2,723,756 to 1,699,231) and the rates rose only 5.12 to 6.01 and
3.94 to 4.05, so a counted triangle is not the WebGL2 cost. The tablet's own thread figures say
where the time is not: the sketch worker took 16.7 ms a frame on the Creek and 36.3 ms on the
Island (its cull 8.7 and 28.8 ms), and the render worker's replay 3.4 and 6.8 ms (its p95 317 ms
on the Island as it waits on the GPU). The frame intervals are 161 and 234 ms, and the GPU finish
latency reads 316 and 473 ms, so both WebGL2 pages wait on the GPU. Its next cuts are measured next
(decision 11).

The plan run at `2634c8042d` (run 20270102-142044) had every page settle with no GPU loss and
within its memory limit. Both Creek pages passed: WebGPU at 8.29 frames a second and 125.0 MiB,
WebGL2 at 10.26 and 138.0 MiB with one layout rebuild against 49. The particle culling-sphere fix
(decision 11) raised the Creek's WebGL2 page from 6.01 frames a second to 10.26. The Island on
WebGPU drew 4.82 frames a second at 322.7 MiB (0.18 under its floor of 5) and on WebGL2 3.78 at
367.4 MiB, both with 9 rebuilds. Skyway passed on both paths at 15.41 and 17.12 frames a second.

The owner looked at held full-size WebGL2 pairs of the Island's lowest tier (1600x900, Morning, the
square's overhead view; the coordinator's pairs folder, kept outside the repository:
`tablet-island-plants-*`, `tablet-island-props-*`, `tablet-island-terrain-*`,
`tablet-island-post-*` and `tablet-island-all-after`) and approved all the Island cuts on
2027-01-02 ("take all the cuts", decision 12). Against the shared before picture, the planting
thin moves 33.2% of pixels by more than 2 levels and 3.7% by more than 8; the town props and
objects 0.21% and 0.13%; the coarser ground 20.5% and 5.9%; the local exposure 9.9% and 0.14%;
all four together 38.2% and 9.5%. On a developer computer's held frame, the all-cuts picture drew
642 draw calls against 655 before. <!-- outside date -->

Summary: after the first AAA look and the second pass, the Adreno 619 refused the water add-on's
WebGPU pipeline with E1307 on the Creek and the Island alike, and both scenes drew far under their
floors. The lowest quality tier now draws a lighter water surface without the loops that read the
scene depth, the cone gather of the mirror, the white-water strands, the bubble lace, the bent view
of the bed, the state grid read, the rain rings and the wind crests. The generated WGSL of the
lighter surface is 4.05% larger than the WGSL that built at `3f2ddf2ed9`, and its generated GLSL
fragment is 3.1% smaller; the tablet runs are what confirm that the lighter pipeline builds. The
Creek also clears its air, loses its far haze, hardens its sun shadows, hides its litter decals,
drops its probe grid and draws its ground and rocks with the engine's plain lit material over
their vertex colors; at a tier start it loads neither of its two scan arrays nor its ground picture,
and draws its lanterns with their own maps. The Island also clears its haze, uses the analytic sky, stops
its far sun shadows and its cloud shade, thins its far shadow cascades, pauses its sea's state
grid, lowers its anisotropic filtering, draws its town, cliffs, lawn, objects and coast stones with
the plain lit material, makes no people or vehicles on a live page and keeps its pools as flat
quads at a tier start; at a tier start it loads no town scan arrays or ground picture, its coast
stones drop the waterline mask and its cut-out leaf cards are left out. Both scenes keep the engine's depth prepass choice in the tier. The engine's GPU-driven builder gives no scene
culling buffers to a view that draws no scene, such as a full-screen pass's view. The four presets
keep their look.

## Question

Why did the tablet start to refuse the water add-on's pipeline, and what may the lowest quality
tier drop so that the Creek and the Island play there again without moving the four presets?

## Rule

- [D-550](D-550-small-tablets.md) rule 6: the scenes lighten in the tier, and the four presets keep
  their look on every other device. [D-382](D-382-lowest-quality-tier.md) lets the tier look
  plainer than Low.
- The plan's limits and D-550's recorded figures stay as they are.
- The tier must not ask for the shaders of the features that it cuts when it starts, so a tablet
  does not download or build them.
- A page whose scene has not settled when its measure begins fails the plan: its figures describe
  a loading scene, not play.

## Data

The Galaxy Tab A9 Plus (SM-X216B, Adreno 619, 4 GB, Android 14, Chrome 152.0.7977.54), through
BrowserStack Automate, running the `small-tablet` plan. The record files are in
`.dev/tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/`:
`20270101-102438` at `3f2ddf2ed9`, `20270101-094440` and `20270101-110253` at `f17592adbd`,
`20270101-085319` at `fa249e0323`, `20270101-115943` at `b46617d14b`, `20270101-124528` at
`ef854a534e`, `20270101-150019` at `fef9ff5f6c`, `20270101-152149` at `cfbc0f3da6` and
`20270101-155331` at `c08ea58c16`, `20270101-170234` at `207ab4f6d2`, `20270101-175108` at `4312317f02`, `20270101-182716` at
`f39465275f`, `20270101-193400` and `20270101-194630` at `c5ef7ed286`, `20270101-201131` at
`f7d17067ca`, `20270102-035730` at `b01f6c5041`, `20270102-062046` at `9cb9752d2c` and
`20270102-110748` at `f8a2a31f72`. The cost and diagnostic pages quoted in this record (runs
135955, 140147, 140349 and 140601 at `00770dee13`; 181247 at `4312317f02`; 183921, 184125 and
184332 at `94507f0285`) were single-page cost sessions with no record files; their figures come
from the run folders.

| Build | Creek WebGPU | Creek WebGL2 | Island WebGPU | Island WebGL2 |
| --- | --- | --- | --- | --- |
| `3f2ddf2ed9` (#938) | pass, 12.38 fps, 146.7 MiB | pass, 12.56 fps, 131.8 MiB | pass, 7.78 fps, 348.4 MiB | pass, 5.54 fps, 385.3 MiB |
| `f17592adbd` (#958) | fail, E1307 on the water material, 1.87 fps, 157.9 MiB | fail, 1.09 fps, 164.8 MiB | E1301, then a repeat run alone with E1307, 0.25 fps, 414.4 MiB | fail, 0.13 fps, 377.9 MiB |
| `fa249e0323` (main and the Skyway work) | fail, E1307 twice, 0.46 fps, 161.9 MiB | fail, 0.96 fps | fail, E1307 twice, 0.32 fps, 197.0 MiB | fail, 2.07 fps |
| `b46617d14b` (the lighter water surface) | no E1307, 0.59 fps, scene not settled, 161.2 MiB | 1.06 fps, scene not settled, 166.9 MiB | no E1307, 0.29 fps, scene not settled, 385.3 MiB | 0.21 fps, GPU lost once, scene not settled, 337.6 MiB |
| `ef854a534e` (probe grid and Creek prepass cuts, 120 s wait) | no E1307, 1.16 fps, scene settled, 160.8 MiB | no E1307, 1.35 fps, scene settled, 165.2 MiB | no E1307, 3.60 fps, scene not settled, 397.0 MiB | no E1307, 0.78 fps, GPU lost once, scene not settled, 453.2 MiB, over 440 |
| `fef9ff5f6c` (plain tier materials, plain plants, no Island traffic) | no E1307, 5.35 fps, scene settled, 155.4 MiB, opaque 121 ms | no E1307, 4.34 fps, scene settled, 154.9 MiB | no E1307, 3.49 fps, scene not settled, 587.0 MiB, 405 buffers | no E1307, 0.43 fps, GPU lost once, scene not settled, 401.4 MiB |
| `cfbc0f3da6` (shared state grids step, sea solver pause) | no E1307, 3.86 fps, scene settled, 153.2 MiB | no E1307, 4.50 fps, scene settled, 155.0 MiB | no E1307, 3.40 fps, scene not settled (growth 2/2 at 114.6 s), 600.9 MiB | no E1307, 1.05 fps, GPU lost once, scene not settled, 423.5 MiB |
| `c08ea58c16` (Island tier loads before its first frame on WebGPU) | no E1307, 4.72 fps, scene settled, 151.6 MiB, opaque 118 ms | no E1307, 4.35 fps, scene settled, 154.9 MiB | no E1307, 2.83 fps, scene settled 10.1 s after its first frame, 658.4 MiB (188 textures, 470 buffers) | no E1307, 0.57 fps, GPU lost once, scene not settled (growth 2/2 at 146.4 s), 418.9 MiB |
| `207ab4f6d2` (tier coarser meshes, leaf cards and shadow casters) | no E1307, 3.77 fps, scene settled, 151.2 MiB (88.0 textures, 63.2 buffers, 45.3 meshes) | no E1307, 4.57 fps, scene settled, 155.6 MiB | no E1307, 2.74 fps, scene settled 17.4 s after its first frame, 645.5 MiB (184.3 textures, 461.1 buffers, 105.8 meshes) | no E1307, 2.33 fps, GPU lost once, scene not settled (growth 2/2 at 135.2 s), 418.6 MiB |
| `4312317f02` (no scene buffers for views that draw no scene, Island loads first on both paths) | no E1307, 4.20 fps, scene settled, 148.5 MiB (88.0 textures, 60.5 buffers, 45.7 meshes) | no E1307, 4.50 fps, scene settled, 154.8 MiB | no E1307, 2.31 fps, scene settled 4.7 s after its first frame, 391.3 MiB (188.4 textures, 202.9 buffers, 102.7 meshes) | no E1307, 2.66 fps, scene settled 37.2 s after its first frame, 418.6 MiB (224.8 textures, 193.7 buffers, 106.7 meshes) |
| `f39465275f` (candidate detail cuts 16, 64 and 8, reverted after; Island prepass restored) | no E1307, 6.37 fps, scene settled, 151.6 MiB, 476k triangles | no E1307, 5.25 fps, scene settled, 154.9 MiB | no E1307, 3.36 fps, scene settled, 389.8 MiB, 188 pipelines, first frame 163.7 s | no E1307, 2.63 fps, scene settled, 418.5 MiB |
| `f7d17067ca` (candidate cuts reverted; plain-tier fixes, scans not loaded) | no E1307, 5.89 fps, scene settled 34.5 s after its first frame, 133.5 MiB (76.0 textures, 57.5 buffers) | no E1307, 3.70 fps, scene settled 24.8 s after its first frame, 142.5 MiB | no E1307, 2.80 fps, scene settled 6.7 s after its first frame, 354.9 MiB (156.8 textures, 198.1 buffers), 168 pipelines, first frame 153.1 s | no E1307, 2.63 fps, scene settled 35.5 s after its first frame, 388.5 MiB (197.5 textures, 191.0 buffers), 86 pipelines |
| `b01f6c5041` (coarser tier detail: engine settings deep, tier planting, tier-start detail) | no E1307, **pass**, 8.36 fps, 127.3 MiB, 557,611 triangles, 419 draws, first frame 29.4 s, settled 31.4 s | no E1307, 4.95 fps, 138.0 MiB, 1,659,310 triangles, 149 draws | no E1307, 3.39 fps, 310.0 MiB, 1,143,439 triangles, 1,166 draws, 168 pipelines, first frame 141.7 s | no E1307, 2.60 fps, 362.3 MiB, 2,492,177 triangles, 837 draws |
| `9cb9752d2c` (tier lip walls, sea mirror and cliff rock) | no E1307, **pass**, 8.70 fps, 126.1 MiB, 562,324 triangles, 436.5 draws, first frame 30.3 s, settled 34.3 s | no E1307, 5.12 fps, 138.5 MiB, 1,346,069 triangles, 171 draws, first frame 25.8 s, settled 24.0 s | no E1307, 4.90 fps, 325.4 MiB, 995,463 triangles, 1,225.5 draws, 168 pipelines, first frame 151.8 s, GPU 187.2 ms | no E1307, 3.94 fps, 366.6 MiB, 2,723,756 triangles, 832 draws, first frame 83.7 s, settled 46.5 s |
| `f8a2a31f72` (one-row WebGL2 row listing, cliff error divided, tier mirror, trees and stones cuts) | no E1307, **pass**, 9.84 fps, 125.4 MiB, 417,713 triangles, 400 draws, GPU 82.4 ms (prepass 48.2, later 28.2), first frame 29.9 s, settled 32.6 s | no E1307, 6.01 fps, 137.8 MiB, 686,934 triangles, 143 draws, render scale 0.38, first frame 25.3 s, settled 23.4 s | no E1307, **pass**, 5.01 fps, 322.7 MiB, 1,106,775 triangles, 1,216.5 draws, GPU 184.5 ms (prepass 111.1, later 50.7), first frame 148.3 s, settled 6.0 s | no E1307, 4.05 fps, 366.2 MiB, 1,699,231.5 triangles, 840 draws, first frame 82.6 s, settled 46.4 s |

The `f17592adbd` and `fa249e0323` WebGL2 pages ran after the WebGPU refusals in the same browser
session, and the session lost the GPU once, so their rates do not stand as clean measurements.

Four diagnostic Creek WebGPU pages on `00770dee13`, before the plain tier materials, left one part
out each (`without=`): the opaque pass cost 712 ms at 1.17M triangles and 327 draws, 466 ms at 654k
and 244 without water, state and clouds, 417 ms at 780k and 261 without cliff and broken stones,
338 ms at 519k and 316 without plants, and 284 ms at 182k and 104 without all of those (runs
20270101-135955, -140147, -140349 and -140601). The cost per thousand triangles drawn was 0.61,
0.71, 0.53 and 0.65 ms in the first four rows and 1.56 ms in the last, against 0.04 ms in the whole
known-good frame at `3f2ddf2ed9` (66 ms over 1.57M triangles), so the AAA look's opaque shading
itself was slow all over, not one part. At
`fef9ff5f6c` the plain tier materials cut the opaque pass to 121 ms over 1.01M triangles at 95k
pixels: the remaining cost is the engine's lit material (its always-on rough light, environment and
clustered light terms) over every pixel, with the plain plants' overdraw. The Creek also reported 43
rebuilds in 52 frames on WebGPU and 33 in 43 on WebGL2 (frames that rebuilt the draw tables).

The run at `b46617d14b` (run 20270101-115943) had no E1307: both WebGPU pages built the water
pipeline and ran. All four Creek and Island pages reported `sceneSettled` false, where the run at
`3f2ddf2ed9` reported it true: the demo-frames page waited at most 30 seconds after the first frame
for the scene's loading card to clear, and the heavier scenes had not cleared it by then. The
Creek WebGPU page's single GPU sample took 656 ms, of which the depth prepass took 557 ms for 1.26M
triangles; the run at `3f2ddf2ed9` drew 1.57M triangles through that prepass in 37 ms.

The run at `ef854a534e` (run 20270101-124528) waited up to 120 seconds for the scenes to settle.
The tier applied on all four pages: `lowestTier` was true, the preset was Low and the render scale
was 0.38 on the Creek WebGPU page and 0.33 on the others. Both Creek pages settled within the 120
seconds: their page times were 103 and 113 s with first frames at 36.7 and 38.9 s, which leaves
about 35 to 40 s for settling, the 20-second settle, the 10-second measure and the scale read. Both
Island pages did not settle in the 120 seconds: their page times were 202 and 209 s, and their last
growth marks are not in that run's record. The page now reports the settle time in milliseconds and
the last growth mark. The run's `canvas` figures came from the page's canvas element after
`engine.destroy()`, so they are not the drawing buffer's size; the page now reads the drawing
buffer's pixels from the engine's figures before the destroy.

The Creek WebGPU page's frame took 863 ms: the GPU spent 712 ms in the main view's opaque pass and
35.6 ms in the reflection view's opaque pass, which draws at a sixteenth of the pixels, so the
opaque cost follows the pixels and lies in the fragment shading. The later passes took 84.6 ms and
the shadow cascades 15 ms. The sketch worker took 24 ms a frame and the render replay a few
milliseconds, so the page's own threads do not limit it. The Creek's depth prepass was on in the
run at `b46617d14b`, where the page drew 0.59 frames a second and the prepass alone took 557 ms;
the cutoff at `ef854a534e` raised the page to the settled 1.16 frames a second. The prepass cut was
therefore not the cause of the slow opaque pass. The prepass stayed off until the tier's plain
materials and coarser meshes made it pay again, as the diagnostic pages below show.

At `3f2ddf2ed9` the Creek drew 12.38 frames a second with 66 ms of GPU time: a depth prepass of
37 ms and the opaque shade behind it within 14 ms, at 0.15 µs a pixel or less. The scene was built
from the engine's lit materials. The first and second AAA passes added the Creek's scanned ground
and rock shaders (`examples/showcase/creek/land.ts`, `surfaces.ts`), with triplanar gradient
samples, up to eighteen texture reads a pixel, four-layer loops and noise, and the heavier sway
material with its bark, normal and occlusion maps. The opaqueness of the result is what costs the
Adreno 619 its time: the same scene shading at 5.7 µs a pixel is about 38 times the older cost per
pixel, while a desktop GPU, where the pixel work is 3 to 6 ms at full scale, shows a fraction of that
difference. The plain tier materials return the ground, rocks, town, cliffs, lawn, objects and
coast stones to the engine's lit material for the tier, and the plain plants drop the maps and
translucency that the tier's weak GPUs pay for in each leaf pixel.

The Island WebGPU page's frames took 262 ms at `ef854a534e`, with 250 ms of GPU time: 160 ms in the
prepass and 72 ms in the later passes, on 1.18M triangles and 729 draws while the scene was still
growing. Its settled scene draws 684 draws and 2.36M triangles on a desktop. The Island builds 129
pipelines in all and only 35 to 43 at its first frame (the Creek builds 60 in all and 30 to 31 at
its first frame), so about 90 pipelines build after the first frame during the Island's growth,
across the paced batches (trees, town, people and vehicles). At `fef9ff5f6c` the tier makes no
people or vehicles on a live page, so two batches remain. That build's growth mark counted the
skipped traffic as a batch (the fault fixed at `c08ea58c16`; at `cfbc0f3da6` run 152149 it read 2
of 2 on WebGPU and 3 of 2 on WebGL2), and read 2 of 2 at 118.3 seconds after the first frame, so
one real batch had not landed when the 120-second wait ended. The plain town surfaces cut few
pipelines. The Island WebGL2 page held 453.2 MiB at `ef854a534e`, over its 440
limit: 235 MiB of textures and 218 MiB of buffers, against 272 and 113 MiB at `3f2ddf2ed9`. At
`fef9ff5f6c` the WebGL2 page held 401.4 MiB, within the limit, but the WebGPU page held 587.0 MiB:
182 MiB of textures and 405 MiB of buffers, against 229 MiB of buffers at `ef854a534e`. The page
now reports the engine's memory split (the backend's textures and buffers, the meshes, the mesh
limit and the levels it dropped) so the next run names that growth; the buffers rose only on the
WebGPU page, with fewer draws and triangles than the WebGL2 page, so it is not the drawn content.

The Skyway pages pass at 12.31 and 14.40 frames a second. Their measure reports 64 and 49 rebuilds,
which count the measured frames in which the engine rebuilt its draw tables after a structure
change; the Creek reported 74 rebuilds in 123 frames at `3f2ddf2ed9` and the Island 5 in 78. The
120-second wait ended about 3 to 4 seconds after the first frames of the Skyway pages, well within
the older 30-second cap, so the wait did not change their measured window; the earlier zero-rebuild
Skyway run was on the `skyway-aaa` branch, which changes 20 Skyway files.

The run at `4312317f02` (run 20270101-175108) tested the engine fix and the Island's load before
its first frame. The Island on WebGPU held 391.3 MiB against the 645.5 of the run before, within
440: the textures were 188.4 MiB, the buffers 202.9 MiB and the meshes 102.7 MiB, so the buffers
fell by 258 MiB. It settled 4.7 seconds after its first frame, its first frame took 126.3 s with
102 pipelines built (no prepass), and no page lost its GPU. The Island on WebGL2 settled 37.2 s
after its first frame (94 pipelines, first frame 105.9 s) and held 418.6 MiB within 440. The
Creek held 148.5 MiB on WebGPU and 154.8 MiB on WebGL2, and Skyway passed on both paths.

The Island's depth prepass came out in that run: the camera's opaque pass without it took 247 ms
and the frame drew 2.31 frames a second against the 2.74 of `207ab4f6d2`, where the timed prepass
took 154.8 ms and the camera had no separate opaque pass in the figures. The overdraw of the
forest and the town pays for the prepass on the tablet, as D-550 measured, and the Island keeps
it.

The run at `207ab4f6d2` (run 20270101-170234) tested the tier's coarser meshes, leaf cards and
shadow casters, and the four pages still missed their floors: the Creek drew 3.77 frames a second
on WebGPU and 4.57 on WebGL2, the Island 2.74 and 2.33. The Creek's WebGPU rate was under the 4.72
of the run before, within the 3.86 to 4.72 spread of the runs. The Island on WebGL2 rose from 0.57
to 2.33 with one GPU loss and had not settled: its growth mark came at 135.2 s after its first
frame. The Island's WebGPU memory was 645.5 MiB, 461.1 of them buffers, the meshes 105.8 MiB.

The run at `c08ea58c16` (run 20270101-155331): the Island on WebGPU settled 10.1 seconds after
its first frame, because the tier loads its trees and town before the first frame on WebGPU. Its
first frame took 159.5 s from an engine start at 53.9 s, with 190 pipelines built by then, and its
memory was 658.4 MiB: 188 textures and 470 buffers, the meshes being 106 MiB (meshWanted 71.5, no
level dropped). The Island on WebGL2 did not settle: its growth mark reached 2 of 2 at 146.4 s
after the first frame, past the 120 s wait, and 9 pipelines built during its measure, so its rate
covered a scene still growing. The Creek settled 28.2 s and 27.4 s after its first frames.

Where the Island's WebGPU buffers went: capturing every buffer the backend made during the first
frame of the tier on this computer (headless Chrome for Testing 156, 900x600, `?tier=lowest`)
showed 21 views, and each got a compacted instance buffer of 11.0 MiB and an indirect draw buffer
of the scene layout, whether or not it drew a scene. Only two of the 21 drew a scene, the camera
and the sea's mirror; the other 19 were the engine's full-screen passes' views, such as the
clouds, ambient occlusion, the final passes and the tone map. The engine's GPU-driven builder now
skips the culling buffers and bundles of a view that draws no scene frame. On this computer the
Island tier's buffers fell from 449.2 to 224.2 MiB, the non-mesh buffers from about 343 to 117 MiB,
and the camera, the sea's mirror and the six shadow views kept theirs. The buffers that remained
were scene data: the mesh pages (107 MiB), the world matrices (29 MiB), the bucket tables, the
camera's, mirror's and shadow views' compacted instances (55 MiB), the indirect draws and the
cluster tables.

The Island's depth prepass on this computer: at 900x600 the tier drew 924 draws and 2.76M
triangles with the prepass off, against 1347 draws and 3.79M with it. The prepass drew 1.03M
triangles again, and on the GPU it took 4.7 ms while the camera's opaque pass took 2.6 ms with it
and 4.0 ms without it, so the prepass read as a loss there. The tablet showed the opposite at
`4312317f02` (the camera's opaque pass took 247 ms without it against a 154.8 ms prepass at
`207ab4f6d2`), so the Island kept the engine's tier choice. At the same size the Island on WebGL2,
loading its trees and town before the first frame, settled 268 ms after its first frame, with 210
pipelines built. The tier also leaves the pools as flat quads when the page starts in it: a pool
body's surface brings a mirror view of its own, with its compacted instances and pipelines.

The Creek's WebGPU diagnostic pages at `94507f0285` (runs 20270101-183921, -184125 and -184332),
with the tier's deeper detail cuts: without the grass and without the prepass the page drew 7.09
frames a second at 426k triangles (opaque 57.4 ms, later passes 23.3 ms); without the grass and
with the prepass 10.33 a second at 593k triangles (prepass 38.1 ms, later passes 22.9 ms); and
with the grass and the prepass 7.98 a second at 690k triangles (prepass 54.7 ms, later passes
29.2 ms). The prepass now pays for itself in the garden: without it, hidden pixels shade again.
The grass costs about a quarter of the frame. The pages' per-second rates rose from 5 to 9 within
the measure, and 45 to 60 of their frames rebuilt the draw tables.

The refused pipeline is the water add-on's material, `packages/water/src/water.wgsl`, in both
scenes: custom material 148 at `f17592adbd` and 152 at the branch tip for the Creek, and 152 and 157
for the Island, as the runner's template probe maps them. It failed twice, the second time alone,
with `CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN`, and the device stayed up. `water.wgsl`
grew between `3f2ddf2ed9` and `f17592adbd` with the first AAA look (#915): it added the loops that
read the scene depth (`in_view`, `bend_beside`, `fitted_bend`), the white-water strands, the bubble
lace and the near foam. #958 did not touch it. The full shader has 7 `sceneDistance` reads, 13
`textureSample`s and 9 loops; the lighter one has 1, 3 and 1.

The generated shaders, compiled with the Vite shader compiler for the material's WebGPU build
(word 8388646) and its WebGL2 build (word 8388647):

| Shader | WGSL bytes | GLSL fragment bytes |
| --- | --- | --- |
| `3f2ddf2ed9` water surface | 148,349 | 193,973 |
| `f17592adbd` water surface | 203,465 | 252,042 |
| `0f6ed7c4a2` water surface | 209,121 | 265,165 |
| merged main, lighter surface | 154,355 | 187,915 |

The lighter WGSL is 6,006 bytes (4.05%) larger than the WGSL that built at `3f2ddf2ed9`, and its
GLSL fragment is 6,058 bytes (3.1%) smaller. The water's own dropped code accounts for
209,121 - 154,355 = 54,766 bytes of the difference from the full surface; the standard material
template's smallest custom-material variant measures 79,856 bytes of WGSL at the tip, so the rest of
the distance from `3f2ddf2ed9` lies in the shared template and other code that the water material
includes. The lighter surface is therefore not smaller than the known-good build on the WebGPU path,
and the exact construct or size limit that the driver refuses is not known. What is known is that
the lighter pipeline built on the tablet at `b46617d14b` and at `ef854a534e`.

Why the attribution points at the water shader: only the water material was refused, while the
other custom materials of both scenes built with the same template; the refusal repeated when the
pipeline built alone; the refusal appeared right after the commit that grew this material's
fragment; and the lighter surface, which removes the added loops and reads, built on the tablet.
The GPU memory stayed within the limits on every run except the Island WebGL2 page at `ef854a534e`,
and the refusal is not the memory-short refusal in [Driver bug reports](../driver-bugs.md): the
Island held 414.4 MiB at the refusal in its own session at `f17592adbd`, more than the 348.4 MiB it
held when the pipeline built at `3f2ddf2ed9`.

How the data was produced: the thirteen builds ran the `small-tablet` plan through BrowserStack
Automate on the tablet (eighteen runs, the last at `f8a2a31f72` run 20270102-110748), and eight
diagnostic pages ran on the same tablet: four Creek WebGPU cost pages at `00770dee13`, three at
`94507f0285` and the Island prepass page `20270101-181247` at `4312317f02`. The shader sizes come from `compileMaterial` of the Vite shader
compiler on this computer. The buffer capture and the prepass and pipeline measurements on a
desktop came from headless Chrome for Testing 156 on this computer, through
`tests/pages/demo-frames.html` at 900x600 with `?tier=lowest`.

## Look

In the tier the water shows its waves, the foam round stones, a sharp single-tap mirror, the
caustics and the soft shore, without the white-water strands, the bubble lace, the mirror's gather
and the bent bed. The Creek's tier air is clear with no far haze and hard shadow edges, its leaves
and needles leave no decals, and its ground and rocks show their vertex colors under the engine's
plain lit material. The Island's clear air, analytic sky, dry shore band, plain town and ground and
its still streets read plainer, as D-382 allows below Low. The four presets draw the fuller look
unchanged.

## Decision

1. **The water add-on draws a lighter surface while the lowest quality tier applies.** The new
   `packages/water/src/water-lowest.wgsl` declares the same uniforms and textures as the full
   surface. `createWater` picks it when the tier applies at creation and swaps the material when
   the tier begins or ends, freeing the material it leaves. The lighter surface drops the loops
   that read the scene depth (the mirror's look-aside and the bent view), the cone gather, the
   white-water strands, the bubble lace, the near foam, the state grid read, the rain rings and the
   wind crests in the fragment. The add-on's own state grid is not made while the tier draws; a
   shared grid keeps stepping for its page, since its pushes would otherwise pass their cap, and
   the surface reads none of it until the tier ends. On a tier change the swap takes the live
   texture of a grid that has resized before the next update. The sea add-on makes none of its own
   grids at a tier start and makes it when the tier ends; an owned grid stops its solver pass
   through `setEnabled(false)` while the tier draws and starts it again after, and a shared grid
   keeps stepping with the sea's reads left out.
2. **The Creek lightens in the tier.** The shared stage's fog and lit shafts turn off and the
   visitor's wishes come back when the tier ends, the aerial perspective clears, the sun's shadow
   edges harden (`angularSize` 0), the litter decals hide and are made on demand when the tier
   ends, the baked probe grid is not loaded and draws no samples, and the ground and rocks draw
   with the engine's plain lit material over their vertex colors
   (`examples/showcase/creek/land.ts`, `surfaces.ts`). The plants keep their wind sway and draw
   without their bark, normal and occlusion maps, translucency or thickening
   (`examples/lib/sway.ts`). The existing cloud sea and water cuts stay.
3. **The Island lightens in the tier.** The shared stage's fog and lit shafts turn off, the aerial
   perspective clears, the sun's shadow edges harden, the physical sky gives way to the analytic
   sky, the cloud shade turns off and its shadow map is unset, the far
   shadow cascades draw every eighth frame, the far sun shadows stop (`landShadowSteps` 0), the anisotropic filtering drops to
   Low's own value of 2 and returns to the sketch's own value of 16 after the tier, the baked probe
   grid is not loaded, the sea's state grid is deferred or paused, the terrain's wet band and the
   hills' far height map are left out when the terrain is made, the town, cliffs, lawn, objects and
   coast stones draw with the engine's plain lit material (`examples/showcase/island/surfaces.ts`,
   `cliffs.ts`, `lawn.ts`, `objects.ts`, `town.ts`). A tier start loads none of the town's three
   scan arrays (`loadTownScans`) or its ground picture (`townGround`), which only the plain-bypassed
   scanners read, drops the coast stones' waterline mask (the plain material would cut whole stones
   by their per-copy bed alpha) and leaves out the three cut-out leaf parts of the potted plants
   (their shape needs the color array's alpha, which the tier does not load). The plants draw
   without their bark, normal and occlusion maps, translucency or thickening
   (`examples/lib/sway.ts`), the grass draws without the light through its tips
   (`packages/grass/src/grass.ts`), no live page makes people or vehicles (held pictures and
   `?grown` keep them), and the pools keep their flat quads instead of a water body. The tier loads its trees and
   town before the first frame on either GPU path, so their models, pipelines and uploads stand
   before it instead of across paced batches that can outlast the settle wait. The existing
   planting and water cuts stay.
4. **The live cuts come back when the tier ends and apply on a runtime tier entry.** These are the
   water and sea surfaces and their state grids, the shared stage's fog, shafts, aerial
   perspective, the sun's angular size, the cloud shade, the probe grid (the grid is cleared on
   entry and shown at once on exit), the Creek's litter decals, the Island's far sun shadow steps
   and anisotropic filtering, the engine's own tier settings (its detail settings among them) and
   the Island's tier planting share, which lowers the plant batches' rows during play. The cuts set
   only when the page starts in the tier are: the Island's terrain wet
   band and far height map; the plain ground, rock, town, cliff, lawn, object and coast-stone
   materials that choose their shader when the meshes are made, with the town scans and ground
   picture not loaded, the coast stones' mask dropped and the cut-out leaf cards left out; the
   Creek's scans and ground picture not loaded and its plain lanterns; the plants' plain sway
   materials; the Island's omitted people and vehicles and its pools that keep their flat quads;
   the Creek's coarser land, cliff wall, creek sheet, lip ledges and rock mesh, its halved
   ground cover and every other tree of each kind, and its water's mirror drawing the sky alone;
   the Island's tree card hand-over at twice the pixel size, its sea's halved segments, its sea's
   mirror drawing the sky alone, its cliff tiles' coarse level from four times nearer and its
   wall-top loose stones left out.
   A runtime tier entry
   keeps the fuller materials, traffic and meshes; a tier start keeps them off after the tier ends, and its
   probe grid is made when the tier ends, with the bake file loaded then. The Island writes the
   tier's four live settings (analytic sky, far cascade interval 8, anisotropic filtering 2, far
   sun shadow steps 0) and gives back its own sky, cadence, anisotropy and shadow caster detail
   (true, 2, 16 and 2) and the current preset's far sun shadow steps when the tier ends. It never reads the values that the
   engine's own tier cuts wrote, so a runtime tier entry keeps its cadence after the exit, and it
   tracks the preset's far sun shadow steps across a preset picked while the tier draws, so the
   new preset's steps come back instead of the old one's. Both scenes write their tier cuts again
   when a preset is chosen while the tier draws, since that clears the sketch's own settings. Both scenes refresh the HUD's switches after a tier change. Grass keeps its
   translucency where a page names its own share. The Island's far height
   map draws nothing under Low's own zero far shadow steps at a Low start; at a higher preset a
   runtime tier entry keeps the map and the live far shadow steps stop its reads. The shared stage
   gains `setAerialPerspective`, which changes the factor of the air's haze on far objects.
5. **Both showcases keep the engine's depth prepass choice in the tier.** D-550 measured a 68% gain
   on the Island, and no gain in the Creek's garden with the AAA materials. Plain tier materials,
   the candidate detail cuts and the tablet's overdraw turned both around: at `4312317f02` the
   Island's camera opaque pass took 247 ms without the prepass against 2.74 frames a second with
   it at `207ab4f6d2`, and at `94507f0285` the Creek without grass drew 7.09 frames a second
   without it and 10.33 with it. Those pages ran at the candidate detail values (426k to 690k
   triangles) with the grass hidden; with the candidates reverted the Creek draws about 1.55 M
   triangles, and the plan run at `f7d17067ca` measured the restored choice at 5.89 frames a second
   on WebGPU, so the choice rests on that run. Neither sketch turns the prepass off any more. A small tablet that
   starts in the tier on WebGPU draws it on, WebGL2 draws none in its tier, and the presets keep
   their own values. The Creek still takes `?prepass=on|off` for a cost run and restores the path's
   own value (on for WebGL2, off for WebGPU) when the tier ends; a page's own
   `createEngine({ depthPrepass })` option is not kept across a tier exit.
6. **Neither showcase draws a baked probe grid in the tier.** The grid took four to seven 3D texture
   reads in every lit pixel, and its file and shader family loaded and built for nothing in the
   tier. The tier lights ambient from the environment map alone, as it did at `3f2ddf2ed9`. A grid
   that was showing is cleared on entry and shown again on exit, and a grid never made is made when
   the tier ends.
7. **The demo-frames page waits up to 120 seconds for a scene to settle, and the plan fails a page
   that has not settled.** The heavier scenes build their models' pipelines and upload their
   textures for about a minute after the first frame on the tablet, and the measure must cover
   settled play. The page reports the settle time and the last growth mark, and its drawing
   buffer's pixels. The plan's 20-second settle, 10-second measure, limits and figures are
   unchanged.
8. **Coarser detail in the lowest tier, by the owner's ruling.** The owner chose
   coarser detail in the lowest tier and refused a lower render-scale floor; High, Medium and Low
   keep their look. The engine's tier cut now sets `lodThreshold` 16, `cardThinning` 64 and
   `lodShadowThreshold` 16 (`LOWEST_TIER_DETAIL`, spread by `lowestTierCuts` and given back by
   `tierRestoreSettings`): meshes with levels take their coarsest levels nearer the camera and draw
   nothing where their bounds cover fewer pixels than the threshold, leaf cards thin at their
   product, and shadow casters draw coarser. The Island's own `lodShadowThreshold` of 2 moved into
   its own settings (`ISLAND_OWN`), so the tier's cut reaches the Island at a tier start and the
   exit writes the sketch's own value back. On top of the engine's cut each showcase draws its own
   detail coarser in the tier. The Creek builds its land and cliff-wall columns at 96 quads, its
   creek sheet at 96 columns and its rocks at subdivision 1 at a tier start (Low's 160, 160 and 2)
   and stands half its ground cover (`TIER_DETAIL`, `tierPlants`). The Island stands half its
   planting at every share the preset fit drives (`TIER_PLANTING`: trees, shrubs, undergrowth,
   turf, weeds, crops, flowers and vines), hands its trees over to their cards at twice the pixel
   size at a tier start, and gives its sea half the surface segments at a tier start.
   The run at `b01f6c5041` (run 20270102-035730) passed the Creek on WebGPU at 8.36 fps and missed
   the other three pages (Creek WebGL2 4.95, Island WebGPU 3.39, Island WebGL2 2.60), and named
   two costs that the further tier-start cuts take: the Creek's two lip ledges, 9,180 triangles
   together, now build at a tenth of the triangles (about 860 together, the same surface sampled
   more coarsely: `lipLedge` and `TIER_ROWS`, `TIER_COLUMN`), and the run at `9cb9752d2c` counted
   313,241 fewer Creek WebGL2 triangles than `b01f6c5041` (1,659,310 to 1,346,069); the Island's
   sea mirror, which redrew the whole island in every frame for half its triangles and draws, now
   draws the sky alone at a tier start (no layer draws into it: `seaMirrorLayers`, and the ocean
   keeps half its segments, `seaSegments`), and the cliff tiles take their coarse level from about
   four times nearer (`TIER_CLIFF_STRAY`, which divides the level's error). The run at
   `9cb9752d2c` (run 20270102-062046) raised the Island to 4.90 frames a second on WebGPU and 3.94
   on WebGL2 and the Creek to 8.70 and 5.12, still short of three floors. The cliff cut at that
   build multiplied the error, which moved the coarse level four times farther away, and the build
   below divides it (the route's median triangles rose to 2,723,756 on the Island's WebGL2 page
   although the mirror cut halves the same view's triangles on the desktop, 3.87M to 1.96M). The
   build below also draws the Creek's water mirror as the sky alone at a tier start
   (`TIER_MIRROR_LAYERS`) and stands every other tree of each kind (`tierPlants` on the trees),
   and leaves the Island's wall-top loose stones out at a tier start (`TIER_WALL_STONES`). Measured
   on this computer through `demo-frames.html` at 900x600 with the tier's first view: the Creek's
   WebGL2 page drew 1,381,501 triangles over the moving route before the mirror cut, 882,442 with
   it (draws 158 to 123) and 785,224 with every other tree (its grass 283k, trees 122k, crowns 47k,
   water 72k and cliff 30k of it); the Island's WebGL2 page drew 1,960,023 triangles before the
   culling fix and 773,481 after it (draws 200), and the Creek's 785,224 fell to 606,556. The
   earlier
   measurements that led to the ruling: on a still Creek view Low's own values (2, 12,
   1) drew 2.34M triangles, the first candidate values (4, 24, 2) 2.05M and the deeper ones (16,
   64, 8) 1.10M. The tablet runs did not pass the floors with the candidates: at `207ab4f6d2` the
   Creek drew 3.77 fps WebGPU and 4.57 WebGL2, and at `f39465275f` with the deeper values (and the
   clear tier sky then in) the Creek drew 6.37 fps WebGPU and 5.25 WebGL2 and the Island 3.36 and
   2.63. Three Creek WebGPU diagnostic pages at `94507f0285` with the deeper values drew 7.09 fps
   without the grass and the prepass, 10.33 without the grass and with the prepass, and 7.98 with
   both. The Island's clear tier sky (the stage eased the sky's cloud cover to none in the tier)
   and the grass add-on's six tenths share in the tier were tried on this computer only (later
   passes 6.3 ms against 7.8 to 8.3 ms; the Creek's grass about a quarter of its frame). Those two
   are not taken: they stay reverted. The tablet run of this build is owed; the figures above are
   the measurements the ruling rests on.
9. **A view that draws no scene takes no scene culling buffers.** The GPU-driven builder sized a
   view's compacted instance buffer and indirect draws from the scene layout for every view of the
   scene, the engine's full-screen passes' views included; on the Island each such buffer was
   11.0 MiB and 19 of them drew nothing but took it. The builder now creates none for a view that
   draws no scene frame, and keeps the buffers of a view that drew before, such as a mirror that
   draws every few frames. The change is on the WebGPU path alone; WebGL2 never held these
   buffers.

10. **A static batch of one row is listed by its row on WebGL2.** The WebGL2 frame builder culls
   the rows of a static batch in clusters of 64, and a visible cluster draws 64 instances of its
   mesh, whatever the number of rows it holds: the rows a cluster lacks draw nothing. A batch of
   one row, such as a code-built town form that stands once, paid 64 instances of its whole mesh;
   the square's fountain alone counted 327,680 triangles a frame from a 5,120 triangle mesh, and
   a one-row cluster can cull nothing. `BatchSlot::clustered` now requires more than one row, so
   a one-row batch lists its row, as a dynamic or levelled batch does; its pixels do not change,
   and a batch of two rows or more still clusters as before. On the first view the Island's WebGL2
   page fell from 1,960,023 triangles to 773,481 and the Creek's from 785,224 to 606,556. Test:
   `a_static_batch_of_one_row_is_listed_by_row` in `crates/null3d-render/tests/cpu_culled.rs` (a
   one-row batch lists its row and no cluster; a two-row batch clusters).
11. **A particle system's culling sphere holds a margin beyond its births' box.** Each frame the
    particle buffer gave its object a culling sphere of the births' box grown by how far a
    particle can move. The waterfall spray and mist boxes grow a little at a time, so each growth
    called `setBounds`. A bounds change counts as a structure change, so the WebGL2 renderer
    rebuilt its layout and re-uploaded every static batch's resident rows about every 45 ms in
    the Creek (the burst repeated every 2.7 frames on a developer computer). Each sphere now
    holds a quarter more than the births' box, and stays while the births fit inside it and have
    not shrunk below four fifths of the radius the sphere was given with. The bounds stay
    conservative, so the pixels do not change. On a developer computer the Creek went from 35 rebuilds in 140 frames to none in
    162, with draws and triangles unchanged. Test: `a culling sphere holds births that grow
    within its margin, and follows them past it` in `packages/engine/src/scene/particles.test.ts`.
12. **All the Island's remaining tier cuts, by the owner's approval.** The Island's WebGPU page
    spent 113.8 ms of its 191.0 ms frame on the depth prepass (1,078,073 triangles, 1,155 draws),
    and its WebGL2 page drew 3.78 frames a second with 173 ms of its 217 ms frame in the terrain,
    the sky and the finishing passes. The owner looked at the held WebGL2 pairs and approved all
    four cuts ("take all the cuts", 2027-01-02 <!-- outside date -->). At a tier start the Island
    now:
    - **Stands a quarter of its planting.** `TIER_PLANTING` is 0.25 (was 0.5), so the tier stands
      a quarter of the trees, shrubs, undergrowth, turf, weeds, crops, flowers and vines that the
      preset stands, on the rows that follow the tier as it enters and leaves.
    - **Leaves the town's small props and objects out.** The coast and rubble stones, the rocks,
      the boats and the parasols with their loungers (`TIER_TOWN_PROPS`), and the cafes' tables
      and chairs, the pots and flowers, the lamp posts and the doorstep dressing
      (`TIER_TOWN_OBJECTS`), draw nothing: their models are not stood and the code-built forms
      they replace are destroyed. The walls, the houses, the landmarks, the cliffs and the sea
      stay. The lamp posts' glow is not stood either, so the lowest tier draws no street lamps at
      night.
    - **Draws the ground with the coarser material.** `createLand` passes `coarse` to the terrain
      add-on's mapped material: each layer reads its color map alone, with no hidden repeat, and
      the ground draws no variation patches and keeps no relief, roughness or occlusion maps. The
      layer colors, their blend and their heights stay; the ground looks flatter under the light
      and its tiling repeats more. The ground picture that blends into it carries no patches
      either. Like the wet band and the far height map, the material is made at creation only.
    - **Leaves the local exposure's passes out.** The lowest tier's post draws no local exposure
      (`localExposure: false`), so its light, grid and atlas passes draw nothing; the lens writes
      its values again when the tier ends. The auto exposure, the ambient occlusion, the vignette
      and the tone mapping stay.
    The held pairs measure each look change's pixels on the square's overhead view: the planting
    thin moves 33.2% of pixels by more than 2 levels (3.7% by more than 8), the props and objects
    0.21% (0.13%), the coarser ground 20.5% (5.9%), the local exposure 9.9% (0.14%), and all four
    together 38.2% (9.5%). The tier's unit tests assert the constants and the terrain material's
    options; the sketches' call sites are covered by the browser smoke and the device runs.

Rejected:

- **Removing the heavy water work everywhere.** The four presets would lose the look that the
  first AAA pass gave them, and the other devices build its shader without trouble.
- **Only cutting the tier's fog, shadows and decals.** They do not change the water material's
  pipeline, which the tablet refuses at start, whatever the tier draws.
- **Cutting the Creek's depth prepass in the tier.** At `b46617d14b` the prepass was on and the
  page drew 0.59 frames a second, the prepass alone taking 557 ms with the heavy custom materials;
  the cutoff at `ef854a534e` raised the settled page to 1.16 frames a second. With the plain tier
  materials the prepass paid again on the tablet, so the Creek now leaves the engine's tier choice,
  as the Island does (decision 5).
- **Deferring the fix until a device bisect names the exact construct in the driver.** The lighter
  surface removes the added loops and reads, the tier needs its cuts for the frame rate anyway,
  and the tablet runs at `b46617d14b` and `ef854a534e` confirm that the lighter pipeline builds.

## Consequences

- `packages/water/src/water-lowest.wgsl`, `packages/water/src/water.ts`,
  `packages/water/src/ocean.ts` and `packages/water/src/water-lowest.wgsl.d.ts`.
- `examples/lib/stage.ts` (`setAerialPerspective`), `examples/lib/tier-wishes.ts` (the visitor's
  fog and shaft wishes across the tier, kept across a second enter), `examples/lib/showcase-effects.ts`
  (a scene hears the shafts press, so it can refuse it in the tier), `examples/lib/bounce-grid.ts`
  (show and clear for the tier), `examples/lib/sway.ts` (the plain tier plants),
  `packages/grass/src/grass.ts` (the plain tier grass) and `examples/lib/run.ts` (the message hook
  that reports a scene's growth).
- `tests/pages/demo-frames.ts` (the wait, the settle time and growth mark, the drawing buffer's
  pixels and the memory split), `tests/lib/plans.ts` and `tests/lib/device-checks.test.ts` (an
  unsettled page fails).
- `packages/engine/src/quality/presets.ts` (`LOWEST_TIER_DETAIL`, in `lowestTierCuts` and
  `tierRestoreSettings`) and `presets.test.ts`.
- `examples/showcase/creek/` (`parts.ts`, `plants.ts`, `cover.ts`, `land.ts`, `surfaces.ts`,
  `lip.ts`, `sketch.ts`) and `examples/showcase/island/` (`parts.ts`, `land.ts`, `sea.ts`,
  `surfaces.ts`, `cliffs.ts`, `lawn.ts`, `objects.ts`, `town.ts`, `sketch.ts`, and for the tier's
  coarser planting and hand-over: `preset-fit.ts`, `trees.ts`).
- `crates/null3d-render/src/gpu_driven/cull.rs` and `mod.rs` (a view that draws no scene takes no
  scene culling buffers), `crates/null3d-render/tests/gpu_driven.rs` (a new test that a full-screen
  view makes none and a second camera view does, and a view switched off keeps its buffers and
  culls with them when shown again) and `crates/null3d-render/tests/snapshots/frames-webgpu.txt`
  (the three full-screen-pass frame records).
- `crates/null3d-render/src/cpu_culled/layout.rs` (`BatchSlot::rows` and `BatchSlot::clustered`)
  and `crates/null3d-render/tests/cpu_culled.rs` (a static batch of one row is listed by row and
  writes no cluster; a batch of two rows clusters).
- `packages/engine/src/scene/particles.ts` (`BOUNDS_MARGIN` and the kept-sphere test in
  `updateBounds`) and `packages/engine/src/scene/particles.test.ts` (the sphere holds births that
  grow within its margin, follows them past it, and tightens when they shrink).
- `packages/terrain/src/maps-material.ts` (`coarse`), `terrain-maps.wgsl` (`COARSE`) and
  `terrain.ts` (`coarse`): the coarser ground material, and `terrain.test.ts` (the coarse
  material's features, one read a layer, the savings kept at every preset and the patchless
  ground picture).
- `examples/showcase/island/land.ts` (`coarse`), `parts.ts` (`terrainCoarse`, `TIER_TOWN_PROPS`,
  `TIER_TOWN_OBJECTS`), `trees.ts` (`TIER_PLANTING` 0.25), `town.ts` (the props and objects left
  out at a tier start) and `sketch.ts` (the coarse ground and the local exposure left out in the
  tier) with `tier.test.ts` (the tier's cuts, the planting share and the two town flags).
- Tests: `packages/water/src/water.test.ts`, `packages/water/src/cadence.test.ts` (shared state
  grids keep stepping in the tier and owned sea grids stop their solver), `packages/grass/src/grass.test.ts`,
  `examples/lib/tier-wishes.test.ts`, `examples/lib/showcase-effects.test.ts`,
  `examples/lib/bounce-grid.test.ts`, `examples/lib/sway.test.ts`,
  `examples/showcase/creek/tier.test.ts` (the tier's cuts, its coarser detail values, the
  halved ground cover and trees, and the sky-only mirror), `lip.test.ts` (the tier's coarser lip
  ledges) and `plain.test.ts` (the Creek's plain tier loads no scans
  or ground picture, and the lantern options), `examples/showcase/island/tier.test.ts` (the tier's
  live values, the sketch's own shadow caster detail and the values it gives back, the cliff
  level's switch distance four times nearer under the engine's own rule, and the loose wall stones
  left out),
  `preset-fit.test.ts` (the tier planting share, live and at a tier start), `sea.test.ts` (the
  tier's mirror layers and surface segments) and `plain.test.ts` (the plain coast stone's options,
  the omitted cut-out leaf parts and the town scans not loaded), `examples/lib/stage.test.ts`,
  `packages/engine/src/sketch/runner.test.ts` (the tier's cuts enter and leave, and the core gets
  its detail values) and `tests/lib/device-checks.test.ts`. The sketches' handlers for the live cuts, the creation-time
  cuts and the start ask are not covered by unit tests; the browser smoke and the device run cover
  them.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md), [Devices](../devices.md#the-small-tablet-plan),
  [Particle buffers](../../docs/concepts/particle-buffer.md) (the culling sphere's margin), and
  the water add-on's API reference, guide and skill quickref.
- The wasm size check after the merge of main `e2cc352657` passes with its raised budgets: the
  threaded WebGPU core is 582.7 KB Brotli of 584 KB, the threaded WebGL2 core 568.5 of 569, the
  single WebGPU core 582.1 of 584 and the single WebGL2 core 567.8 of 569.
- Still owed: the `small-tablet` plan passes on the Galaxy Tab A9 Plus. At `2634c8042d` (run
  20270102-142044) every page settled without a GPU loss and within its memory limit, both Creek
  pages passed (WebGPU 8.29 fps and 125.0 MiB; WebGL2 10.26 and 138.0), the Island drew 4.82 fps
  on WebGPU (0.18 under 5) and 3.78 on WebGL2, and Skyway passed on both paths. At `f8a2a31f72`
  (run 20270102-110748) every page settled without a GPU loss and within its memory limit, both
  WebGPU pages passed (Creek 9.84 fps and 125.4 MiB; Island 5.01 and 322.7), and both WebGL2 pages
  missed (Creek 6.01 against 8, the Island 4.05 against 5). At `9cb9752d2c` (run 20270102-062046) every
  page settled without a GPU loss and within its memory limit, the Creek passed on WebGPU at 8.70
  fps and 126.1 MiB, and the Creek WebGL2 page drew 5.12 fps and the Island 4.90 and 3.94 against
  8 and 5. At `b01f6c5041` (run 20270102-035730) every page settled without a GPU
  loss and within its memory limit, the Creek passed on WebGPU at 8.36 fps and 127.3 MiB, and the
  Creek WebGL2 page drew 4.95 fps and the Island 3.39 and 2.60 against 8 and 5. At `f7d17067ca`
  (run 20270101-201131), before the detail cuts, the same four pages settled within their memory
  limits and missed all four floors (5.89, 3.70, 2.80 and 2.63 fps). The owner's ruling is in
  decision 8; the build at `9cb9752d2c` carried the lip, mirror and cliff cuts, and the build
  below carries the further tier-start cuts and the WebGL2 culling fix.
