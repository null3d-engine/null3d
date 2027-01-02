# D-595: Atmosphere keeps simpler heaped clouds and adds the hour panel

Status: decided and built, with the cost of the artifact fix awaiting the owner. The owner approved
the direction of the look and asked for the cloud artifacts to be fixed. High runs 16 steps and
Ultra 32 at half the render size each way, and the sky reads the half-size history with the
Catmull-Rom filter. The two `chrome-real-gpu` `demo-atmosphere` pictures that draw High and the docs
picture are redrawn; the compatibility picture keeps the flat layer, and the software and device
references remain owed. The redrawn before and after pair is saved for the owner's look. Task: #977.

Summary: The Atmosphere demo keeps the marched, heaped volumetric clouds at High and Ultra, with
the clouds' history targets at half the render size each way, a new `cloudResolution` quality
setting. The first cut, 8 steps at half size, showed coarse square speckle, smeared edges and
straight seams. High now runs 16 steps and the sky reads the half-size history through the
Catmull-Rom filter, which keeps the cloud edges sharp and the march's noise out of the picture. On
this computer's GPU at load 4.7 the 16-step look presents 51.8 fps with the GPU's frame at a median of
26.9 ms, against 56.0 fps and 22.1 ms for the 8-step cut in the same quiet window; the Low preset
control presents 60.0 fps at 13.3 ms. The original drew 19-20 fps at 98 ms, and the flat-layer cut
drew 60 fps without the heaped look the owner chose. The demo's hour moves to a Time of day panel
shared with the lighthouse demo: Auto runs the day, Manual holds the hour that the dial sets, and
the pointer only orbits the camera.

## Question

How can the Atmosphere demo hold 60 fps at High on a Mac's GPU while keeping the owner's preferred
heaped volumetric clouds, and how should a visitor set the hour now that the pointer no longer
steers it?

## Rule

- The owner's ruling on the look: the owner looked at the full-size before and after pictures
  `atmosphere-before.png` and `atmosphere-after.png` in the coordinator's pairs folder outside the
  repository on 2027-01-02 and said the after picture looks better than before, although the clouds
  show visual artifacts. The direction is approved and the artifacts must be fixed. <!-- outside date -->
- The owner's earlier ruling: the flat cloud layer is rejected; the marched, heaped volumetric
  clouds stay at High and Ultra, visibly simplified.
- Sixty frames a second at High is the floor for a look the owner accepts. Where the artifact-free
  look misses it, the owner chooses between the look and the rate.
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
| 8 steps, half-size history, linear read, 4500 pines, same finishing chain | 56.0 | 22.1 | p95 32.4 ms | 6.17M | 102 |
| 16 steps, half-size history, Catmull-Rom read, same pines and chain | 51.8 | 26.9 | p95 33.3 ms | 6.24M | 98 |
| 20 steps, same | 48.2 | 30.1 | p95 33.5 ms | 6.29M | 83 |
| 24 steps, same | 44.7 | 32.4 | p95 33.7 ms | 6.27M | 82 |

The first two rows are the figures recorded when the cut was made (load 4-13). The last four rows
are one quiet-window reading at load 4.7-4.9 (the load rose to 12 during the host's other work,
while the GPU stayed free): the Low preset control before and after the High runs read 60.0 and
59.8 fps at a GPU median of 13.3 and 13.5 ms. The 8-step cut read 59.7-60.0 fps when it was first
recorded, at a GPU median of 10.1-11.3 ms by that build's frame record; this build's record names
every pass and gives the frame at 22.1 ms. The two GPU figures do not compare; the presented rates
do, and the 8-step look reads 56.0 fps in the same quiet window as the rest.

### The cloud tier's passes at High, quiet window

| Steps | Cloud pass 0 ms | Cloud pass 1 ms | Sky's cloud-lighting table ms | Opaque ms | Presented fps |
| --- | --- | --- | --- | --- | --- |
| 8 | 3.14 | 2.57 | 3.39 | 5.46 | 56.0 |
| 16 | 5.17 | 4.77 | 2.57 | 5.59 | 51.8 |
| 20 | 6.11 | 6.31 | 2.59 | 5.64 | 48.2 |
| 24 | 9.69 | 9.11 | 6.74 | 5.60 | 44.7 |

The physical sky draws its cloud-lighting table whenever the sun moves, which the demo's passing day
does every frame. The 24-step row ran while host work raised the load, so its table figure and its
copies are higher than the rest.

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

### The time of day control

The shared panel's state and messages are covered by `examples/lib/hour-panel.test.ts`. The
lighthouse demo's held frame passes unchanged with `?hour=` absent, and the hour held by `?hour=`
is the same in both demos; the atmosphere demo's held picture moves because its clouds change, and
its High references are redrawn.

## Look

The owner rejected the flat layer as less nice and ruled for simpler volumetric clouds. The first
cut at 8 steps and half size drew clouds with coarse square speckle, smeared edges and straight
seams. With 8 steps a ray's result changes much from frame to frame; the history's block turns and
its opacity rule let that noise show, and the linear upscale drew it as dots and square patches.
High now runs 16 steps and the sky reads the half-size history through the Catmull-Rom filter, so the
march's noise is halved per frame and the edges stay sharp. The clouds keep their heaped form, light
and placement; against the original they lose fine towers and their edges are a little softer. The
cut of 4500 pines and the dropped AO and sharpening move the ground and crowns slightly; bloom, local
exposure and the vignette stay.

Full-size before and after pictures sit in the coordinator's pairs folder outside the repository as
`atmosphere-before.png` and the redrawn `atmosphere-after.png`, sent to the owner: the original
32-step look against the 16-step look at half size. The pair moves 5.6, 3.2 and 1.4 levels on
average over the picture (9.0, 4.5 and 1.9 in the sky rows), with 11.7 per cent of pixels past 8
levels and 7.1 per cent past 26 overall (19.0 and 11.7 per cent in the sky), against the 8-step
picture's 33.9 and 19.0 per cent past 8 and 26 in the sky.

## Decision

- Keep the volumetric cloud tier at High and Ultra. Add `cloudResolution` (1 or 0.5, default 1) to
  the quality settings; it sizes the camera's cloud history targets and passes. High runs 16 steps
  at 0.5, Ultra runs 32 at 0.5, and Low and Medium keep 0 steps (the flat layer).
- The camera's cloud step maps its rays over the drawn corner of the frame at every render scale:
  the view's size is the history's render-scaled corner and its canvas is the history target's
  size, which at resolution 1 is the whole canvas. Taking the history's size for the drawn corner
  mapped the clouds from the top-left of the sky whenever the render scale was below 1 at
  resolution 1.
- The sky reads the drawn corner of the history at every render scale. A history smaller than the
  picture is read through the Catmull-Rom filter over that corner, which keeps the cloud edges
  sharper than one linear read; a history as large as the picture reads its own texels with one
  linear sample.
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
- The 16-step look keeps 51.8 fps at High on this machine, below the 60 fps floor; the 8-step cut
  keeps 56.0. The owner decides whether the artifact-free look stays or a cheaper one returns.
- The camera's cloud step and the history's size have unit tests in
  `crates/null3d-render/src/cloud_history.rs`; the reduced-scale test fails before the step takes
  the drawn corner. The 48 cloud image tests at resolution 1 and `demo-time-of-day` draw the same
  references.
- `demo-atmosphere` references for WebGPU and WebGL2 at High and the docs picture
  `concepts/lighting/atmosphere.webp` are redrawn. SwiftShader references are owed to CI.
