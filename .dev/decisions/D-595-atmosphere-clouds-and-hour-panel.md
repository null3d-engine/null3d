# D-595: Atmosphere keeps simpler heaped clouds and adds the hour panel

Status: decided and built. The owner approved the heaped cloud look and the final picture, and chose
the clean look at whatever frame rate it reaches. High runs 32 steps and Ultra 48 at half the render
size each way; a half-size history takes a fresh random start in each pixel and frame, is read back
with one linear sample over the drawn corner, and its opacity keep-rule tolerates one march's
spread. The two `chrome-real-gpu` `demo-atmosphere` pictures that draw High and the docs picture are
redrawn from the 32-step build; the compatibility picture keeps the flat layer, and the software and
device references remain owed. The approved before and after pair sits in the coordinator's pairs
folder outside the repository. Task: #977.

Summary: The Atmosphere demo keeps the marched, heaped volumetric clouds at High and Ultra, with
the clouds' history targets at half the render size each way, a new `cloudResolution` quality
setting. The first cut, 8 steps at half size, showed coarse square speckle, smeared edges and
straight seams. A 16-step cut removed most of them, but the owner still saw a regular stipple along
the thin upper clouds: the ordered start pattern's residual repeats at the pattern's own squares
when a half-size history averages few-step marches, a sharp history read amplified the grain, and
the keep-rule's bounds sat inside one march's spread. A half-size history now takes a random start
in each pixel and frame; the history is read back with one linear sample over the drawn corner;
the keep-rule's bounds are 0.45 and 0.8; and High runs 32 steps per ray, which cuts the march's
noise further. The owner approved the resulting picture. On this computer's GPU in a quiet window at
load 5.6 to 6.0 the 32-step High look presents 50.4 fps with the GPU's frame at a median of 26.0 ms
and a p95 of 39.1 ms; the Low preset controls before and after present 60.0 fps at 12.0 and
12.2 ms. An earlier quiet-window reading of the same build at load 4.8 to 5.1 gave 48.4 fps at
27.7 ms. The original drew 19-20 fps at 98 ms, and the flat-layer cut drew 60 fps without the
heaped look the owner chose. The owner chose the clean look at whatever frame rate it reaches. The
demo's hour moves to a Time of day panel shared with the lighthouse demo: Auto runs the day, Manual
holds the hour that the dial sets, and the pointer only orbits the camera.

## Question

How can the Atmosphere demo draw the owner's preferred heaped volumetric clouds cleanly, what
should it cost, and how should a visitor set the hour now that the pointer no longer steers it?

## Rule

- On 2027-01-02 the owner rejected the flat cloud layer and said "I prefer the previous atmosphere
  demo look because the clouds are just nicer. Can we not have much simpler versions of those volume
  clouds?" The marched, heaped volumetric clouds stay at High and Ultra, visibly simplified.
  <!-- outside date -->
- On 2027-01-02 the owner looked at the full-size before and after pictures in the coordinator's
  pairs folder outside the repository and said "Atmosphere after picture looks better than before
  although I see visual artifacts with the clouds". The direction is approved and the artifacts
  must be fixed. <!-- outside date -->
- On 2027-01-02 the owner chose the clean look at whatever frame rate it reaches, even below
  60 fps. <!-- outside date -->
- On 2027-01-02 the owner looked again and said "I can still see that dithering in the clouds near
  the very top and at the top left. Can we fix that?" The regular stipple in the upper clouds must
  go. <!-- outside date -->
- On 2027-01-02 the owner looked at the updated before and after pictures and said "Okay, these new
  atmosphere after pictures look great". The 32-step High picture is the approved look.
  <!-- outside date -->
- A smaller cloud history target is a quality trade of the same look, not a different sky: the
  clouds' settings, light and heaped shape stay, and the sky scales the history back up.
- Low and Medium keep the engine's flat layer, as the presets set.
- The demo shows the Time of day panel of the lighthouse demo: one group with the hour dial and
  Auto and Manual. Auto moves the hour each frame and posts the dial; Manual holds the hour on the
  dial. The pointer turns the camera alone. `?hour=` holds its hour for a picture.
- The panel code is shared in `examples/lib/hour-panel.ts`, not copied.

## Data

On this computer (M3 Max, 1512x860 at DPR 2, Chrome for Testing 156). The machine is shared with other
helpers; readings list the load when it could be noted.

### The look options at High

| Option | Presented fps | GPU frame median ms | Frame interval | Triangles | Draws |
| --- | --- | --- | --- | --- | --- |
| Original: 32 steps, full-size history, 9000 pines, bloom + AO + local exposure + sharpen | 19-20 | 97-101 | up to 83 ms slowest | 12.45M | 111 |
| Flat layer cut: 0 steps, 4500 pines, bloom + local exposure + vignette | 58.6-59.4 | 10.4 | p95 15.4 ms | 6.2M | 100 |
| 8 steps, half-size history, ordered starts, 4500 pines, same finishing chain | 56.0 | 22.1 | p95 32.4 ms | 6.17M | 102 |
| 16 steps, half-size history, random starts, linear read, same pines and chain | 51.8 | 26.9 | p95 33.3 ms | 6.24M | 98 |
| 20 steps, same | 48.2 | 30.1 | p95 33.5 ms | 6.29M | 83 |
| 24 steps, same | 44.7 | 32.4 | p95 33.7 ms | 6.27M | 82 |
| 32 steps, same, the final High setting | 50.4 | 26.0 | p95 33.3 ms | 6.15M | 128 |

The first two rows are the figures recorded when the cut was made (load 4-13). The rows from 8 to 24
steps are one quiet-window reading at load 4.7-4.9 (the load rose to 12 during the host's other
work, while the GPU stayed free): the Low preset control before and after the High runs read 60.0
and 59.8 fps at a GPU median of 13.3 and 13.5 ms. The 8-step cut read 59.7-60.0 fps when it was
first recorded, at a GPU median of 10.1-11.3 ms by that build's frame record; this build's record
names every pass and gives the frame at 22.1 ms. The two GPU figures do not compare; the presented
rates do, and the 8-step look reads 56.0 fps in the same quiet window as the rest.

The 32-step rows are two quiet-window readings of the final build. The table row is the later
reading at load 5.6 to 6.0 (one-minute averages; the five- and fifteen-minute averages were 7.9 to
8.1 and 9.4 to 9.5). Its Low preset controls before and after read 60.0 fps at a GPU median of 12.0
and 12.2 ms (p95 14.5 and 14.4 ms). The High run drew 251 frames in 5 s at a frame interval median
of 16.67 ms, p95 33.35 ms and p99 34.16 ms; its per-second presented rates were 46, 46, 49, 53 and
57 fps, the first seconds while the clouds' history filled. The GPU's frame was at a median of
25.99 ms and p95 39.13 ms; the run drew 6.15M triangles in 128 draws. The earlier reading at load
4.8 to 5.1 gave 48.4 fps, a GPU median of 27.72 ms (p95 37.67 ms), 241 frames and per-second rates
of 37, 49, 48 and 49 fps; its Low controls read 60.0 fps at 12.3 and 12.2 ms and the run drew
6.22M triangles in 110 draws. Ultra runs 48 steps: see "The final High and Ultra settings" below.

### The cloud tier's passes at High, quiet window

| Steps | Cloud pass 0 ms | Cloud pass 1 ms | Sky's cloud-lighting table ms | Opaque ms | Presented fps |
| --- | --- | --- | --- | --- | --- |
| 8 | 3.14 | 2.57 | 3.39 | 5.46 | 56.0 |
| 16 | 5.17 | 4.77 | 2.57 | 5.59 | 51.8 |
| 20 | 6.11 | 6.31 | 2.59 | 5.64 | 48.2 |
| 24 | 9.69 | 9.11 | 6.74 | 5.60 | 44.7 |
| 32 | 8.77 | 8.41 | 2.23 | 4.00 | 50.4 |

The physical sky draws its cloud-lighting table whenever the sun moves, which the demo's passing day
does every frame. The 24-step row ran while host work raised the load, so its table figure and its
copies are higher than the rest.

### The final High and Ultra settings

The final High reading at 32 steps was taken in a quiet window at load 5.6 to 6.0. Its per-pass
medians in ms were: the two cloud passes 8.41 and 8.77, the cloud-lighting table (`sky 2`) 2.23,
opaque 4.00, the last screen-bounce pass (`screen bounce 3`) 2.68, copies 2.69, the final pass with
bloom 0.97, prepass 0.74, ambient occlusion 0.31 and 0.69, the three earlier screen-bounce passes
0.13, 0.58 and 0.23, the shadow cascades 0.30, 0.17 and 0.06, the three local-exposure passes 0.28,
0.09 and 0.28, bloom 0.53, compute 0.35, between passes 0.18 and the transmission copy 0.08. The
run drew 6.15M triangles in 128 draws. The earlier quiet reading of the same build gave 48.4 fps at
a GPU median of 27.72 ms, with the cloud passes at 9.15 and 9.27 ms and 6.22M triangles in 110
draws.

Ultra runs 48 steps at half size. In the same quiet spell Ultra presented 30.2 fps in 150 frames
(frame interval median 33.33 ms, p95 50.16 ms and p99 51.63 ms; per-second rates 23, 28, 31 and
30 fps) with the GPU's frame at a median of 51.70 ms and p95 76.89 ms. That is the Ultra preset as
a whole: it drew 11.46M triangles in 110 draws, with 14.83 ms opaque, four shadow cascades, its own
ambient-occlusion passes and 15.82 ms of copies. Its two cloud passes took 10.36 and 11.49 ms.
Ultra was not tuned for frame rate; the 48 steps keep the top preset distinct and cleaner than
High.

### Steps against the budget, full-size history

With the trimmed finishing chain and 4500 pines, the cloud steps at full size cost as follows on a
quiet machine (load about 4):

| Steps | Presented fps | GPU median ms | Held-frame look |
| --- | --- | --- | --- |
| 1 | 58.2 | 12.4 | strong horizontal banding |
| 2 | 60.0 | 13.7 | strong horizontal banding |
| 3 | 59.6 | 15.7 | strong horizontal banding |
| 4 | 57.8 | 17.3 | strong horizontal banding |
| 8 | about 51 (load 8) | about 23 (load 8) | heaped but grainy |
| 16 | not measured cleanly | above budget | heaped, grainy |

Fewer full-size steps could not both look heaped and fit a 60 fps frame: below 8 the march bands,
and from 8 up the full-size history is over budget. Drawing the history at half size cuts both the
march and the history passes: at 8 steps the two cloud passes cost 3.1 and 2.6 ms in the quiet
reading, against about 7 ms each at 8 steps full size.

### What drew the stipple and what removed it

| Change | Held picture, thin cloud high-pass std and darkest dip | Live picture, thin cloud high-pass std and darkest dip |
| --- | --- | --- |
| 8 steps, half size, ordered starts, linear read | coarse square speckle (owner's first artifacts) | coarse square speckle |
| 16 steps, half size, ordered starts, sharp Catmull-Rom read | 13.84, -82.7 | 3.70, -46.0 |
| 16 steps, half size, random starts, linear read | 7.85, -43.2 | 2.70, -25.2 |
| 16 steps, half size, random starts, linear read, keep bounds 0.45 to 0.8 | 7.85, -43.2 | 2.63, -22.9 |

The high-pass figures are the red channel minus its 5 by 5 mean over a thin upper cloud (1600x900,
DPR 1). The ordered start pattern's squares leave a ripple that repeats across the sky when the
history averages sixteen or fewer marches of sixteen steps; a fresh random start in each pixel and
frame leaves no grid. A sharp Catmull-Rom history read sharpens the half-size history's own grain as
well as its edges, which showed as dots; one linear read over the drawn corner hides the grain. The
keep-rule discards the history where one frame's opacity differs much from the average; its old
bounds of 0.25 to 0.55 treated the spread of a sixteen-step march at a cloud edge as a change of
the cloud, and the wider bounds leave the average in place.

The 16-step held picture still showed fine dark dotting on the thin upper clouds and slightly
ragged rims at full size; a close crop of the top-left cloud showed a high-pass spread of 7.97 and a
darkest dip of -65.4 in the reviewer's box. High now runs 32 steps, which cuts the march's noise
further, and the owner approved the resulting picture.

What remains is the live view's grain, measured on the earlier 16-step build and not re-measured
at 32 steps. The demo's day passes in 60 s, so the sun's light changes about 1 per cent per frame;
the engine caps the light change across the frames that a history averages at 3 per cent, which
leaves about three marches per texel at the opening sunset. On that build the live picture's thin
clouds showed the sampling grain of three sixteen-step marches (about 10 to 15 levels at the worst
on close zoom), where the held picture averages 64. A day slowed five times to 300 s did not
increase the marches the history averages (2.29 against 2.63 in the same measure), since the
engine spends the longer window on more blocks per round, and it changed the live cloud cost; the
demo keeps its 60 s day.

### The time of day control

The shared panel's state and messages are covered by `examples/lib/hour-panel.test.ts`. The
lighthouse demo's held frame passes unchanged with `?hour=` absent, and the hour held by `?hour=`
is the same in both demos; the atmosphere demo's held picture moves because its clouds change, and
its High references are redrawn.

## Look

The owner rejected the flat layer as less nice and ruled for simpler volumetric clouds. The first
cut at 8 steps and half size drew clouds with coarse square speckle, smeared edges and straight
seams. A 16-step cut removed the coarse blocks and seams, and the owner still saw dithering near
the top and top left of the sky. A half-size history now takes a random start in each pixel and
frame; the sky reads the history with one linear sample over the drawn corner; and the opacity
keep-rule's bounds are 0.45 and 0.8. High now runs 32 steps per ray at half size. The 16-step held
picture still showed fine dark dotting on the thin upper clouds and slightly ragged rims at full
size; 32 steps cuts the march's noise further, and the owner approved the resulting picture. The
clouds keep their heaped form, light and placement; the half-size history softens the finest detail
a little against the full-size original. The cut of 4500 pines and the dropped AO and sharpening
move the ground and crowns slightly; bloom, local exposure and the vignette stay.

Full-size before and after pictures sit in the coordinator's pairs folder outside the repository as
`atmosphere-before.png` and `atmosphere-after.png`: the original 32-step full-size look against the
final 32-step half-size look the tip draws. The pair moves 3.37, 2.09 and 0.94 levels on average
over the picture, with 9.7 per cent of pixels past 8 levels and 3.4 per cent past 26 (4.27, 2.22
and 1.08 mean levels in the sky rows 0 to 420, 13.8 and 4.0 per cent past 8 and 26). Each
percentage counts a pixel whose largest channel differs from the before picture by more than the
threshold.

## Decision

- Keep the volumetric cloud tier at High and Ultra. Add `cloudResolution` (1 or 0.5, default 1) to
  the quality settings; it sizes the camera's cloud history targets and passes. High runs 32 steps
  at 0.5, Ultra runs 48 at 0.5, and Low and Medium keep 0 steps (the flat layer). Ultra's 48 steps
  are half again High's 32 and the next count above it in the step sweep, so the top preset stays
  cleaner and distinct.
- The demo keeps the clean look at High at whatever frame rate it reaches, as the owner chose. The
  60 fps floor does not move this demo back to a look with cloud artifacts.
- The camera's cloud step maps its rays over the drawn corner of the frame at every render scale:
  the view's size is the history's render-scaled corner and its canvas is the history target's
  size, which at resolution 1 is the whole canvas. Taking the history's size for the drawn corner
  mapped the clouds from the top-left of the sky whenever the render scale was below 1 at
  resolution 1.
- The sky reads the drawn corner of the history with one linear sample at every render scale. A
  sharp upscale of a half-size history sharpens its grain into dots on thin cloud.
- A history smaller than the picture takes a random start in each pixel and frame, so its few
  averaged marches leave no repeating grid; a history as large as the picture and a view with no
  history keep the ordered start pattern.
- The opacity keep-rule's bounds are 0.45 and 0.8, so a few-step march's spread at a cloud edge does
  not hide the history's average behind one frame's own march.
- Scope the setting to the camera's history; the planar mirrors' histories keep their own size, and
  environment maps keep their own 16-step march. With resolution 1 the cloud tests (`clouds-volume`,
  `clouds-ultra`, `clouds-physical`, `clouds-layers*`, `clouds-near-tower`, `clouds-environment`,
  `mirror-clouds*`, `cloud-grain` and `demo-sea-of-cloud`) draw the same references.
- The wasm export for the cloud settings carries both steps and resolution in one function, so the
  threaded WebGL2 core stays within its 569 KB Brotli budget.
- The demo sets the cloud settings for its preset at start and on every preset change.
- The hour panel moves from `examples/time-of-day/panel.ts` to `examples/lib/hour-panel.ts`, with
  the place named by the caller; the lighthouse and valley demos both use it.

## Consequences

- `quality.set({ cloudResolution: 0.5 })` is available to any sketch; the default 1 changes no
  existing picture or cost.
- `docs/api/environment.md`, the quality setting docs and the generated preset table list the new
  setting. The skills list it with the cloud steps.
- The demo's `demos.ts` summary names the Time of day panel; the environment guide and
  `.dev/examples.md` describe Auto and Manual instead of a pointer that moves the hour. The Scale
  row in `.dev/examples.md` lists `shared-textures`.
- The 32-step look presents 50.4 fps at High on this computer in the later quiet-window reading
  (48.4 fps in an earlier reading of the same build), below the 60 fps floor, and the owner chose
  the clean look at whatever frame rate it reaches. The 16-step look read 51.8 fps and the 8-step
  cut 56.0 fps in an earlier quiet-window reading on an older build. More march steps cut the grain
  and cost frames; Ultra's 48 steps present 30.2 fps as the whole Ultra preset (11.46M triangles,
  GPU median 51.70 ms).
- The camera's cloud step and the history's size have unit tests in
  `crates/null3d-render/src/cloud_history.rs`; the reduced-scale test fails before the step takes
  the drawn corner. The 51 cloud image tests at resolution 1 and `demo-time-of-day` draw the same
  references.
- `demo-atmosphere` references for WebGPU and WebGL2 at High and the docs picture
  `concepts/lighting/atmosphere.webp` are redrawn from the 32-step build. The compatibility picture
  keeps the flat layer, and the SwiftShader references are owed to CI.
