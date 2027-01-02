# D-595: Atmosphere keeps simpler heaped clouds and adds the hour panel

Status: decided and built. The two `chrome-real-gpu` `demo-atmosphere` pictures that draw High are
redrawn; the compatibility picture keeps the flat layer, and the software and device references
remain owed. Task: #977.

Summary: The Atmosphere demo keeps the marched, heaped volumetric clouds at High and Ultra, with
fewer steps and the clouds' history targets at half the render size each way, a new
`cloudResolution` quality setting. On a Mac's GPU the High preset then presents 60.0 fps with the
GPU's median frame at 10-11 ms, where the original drew 19-20 fps at 98 ms and the flat-layer cut
drew 60 fps without the heaped look the owner chose. The demo's hour moves to a Time of day panel
shared with the lighthouse demo: Auto runs the day, Manual holds the hour that the dial sets, and
the pointer only orbits the camera.

## Question

How can the Atmosphere demo hold 60 fps at High on a Mac's GPU while keeping the owner's preferred
heaped volumetric clouds, and how should a visitor set the hour now that the pointer no longer
steers it?

## Rule

- The owner's ruling: the flat cloud layer is rejected; the marched, heaped volumetric clouds stay
  at High and Ultra, visibly simplified, and High holds 60 fps on this machine.
- A smaller cloud history target is a quality trade of the same look, not a different sky: the
  clouds' settings, light and heaped shape stay, and the sky scales the history back up.
- Low and Medium keep the engine's flat layer, as the presets set.
- The demo shows the Time of day panel of the lighthouse demo: one group with the hour dial and
  Auto and Manual. Auto moves the hour each frame and posts the dial; Manual holds the hour on the
  dial. The pointer turns the camera alone. `?hour=` holds its hour for a picture.
- The panel code is shared in `examples/lib/hour-panel.ts`, not copied.

## Data

On this computer (M3 Max, 1512x860 at DPR 2, Chrome for Testing 156). The machine was shared with other
helpers; readings list the load when it could be noted.

### The look options at High

| Option | Presented fps | GPU median ms | Frame interval | Triangles | Draws |
| --- | --- | --- | --- | --- | --- |
| Original: 32 steps, full-size history, 9000 pines, bloom + AO + local exposure + sharpen | 19-20 | 97-101 | up to 83 ms slowest | 12.45M | 111 |
| Flat layer cut: 0 steps, 4500 pines, bloom + local exposure + vignette | 58.6-59.4 | 10.4 | p95 15.4 ms | 6.2M | 100 |
| Final: 8 steps, history at half size, 4500 pines, same finishing chain | 59.7-60.0 | 10.1-11.3 | all 300 frames at 16.67 ms | 6.25M | 102 |

The original figures are from the #933 sweep (load 13) and a baseline run at load 13; the flat and
final figures are from the sweeps and the final captures at load 4-7. Heavier helper load (14-53)
pushed final readings down to 55-59 fps with contended GPU samples, never below a median of
11.6-13.6 ms.

### Steps against the budget, full-size history

With the trimmed finishing chain and 4500 pines, the cloud steps at full size cost as
follows on a quiet machine (load about 4):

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
march and the history passes: the final High clouds cost 2.1 ms each of their two passes in the
final capture, against about 7 ms each at 8 steps full size.

### The time of day control

The shared panel's state and messages are covered by `examples/lib/hour-panel.test.ts`. The held
frames of `demo-atmosphere` and `demo-time-of-day` pass unchanged with `?hour=` absent, and the
hour held by `?hour=` is the same picture as before.

## Look

The owner rejected the flat layer as less nice and ruled for simpler volumetric clouds. Full-size
before and after pictures were saved for the owner's review: the original 32-step look against the
final 8 steps at half-size history. The clouds keep their heaped form, light
and placement; they lose fine towers, their edges are softer, and the low step count leaves some
grain in the march. The cut of 4500 pines and the dropped AO and sharpening move the
ground and crowns slightly, as the earlier pair showed; bloom, local exposure and the vignette stay.

## Decision

- Keep the volumetric cloud tier at High and Ultra. Add `cloudResolution` (1 or 0.5, default 1) to
  the quality settings; it sizes the camera's cloud history targets and passes. High runs 8 steps
  at 0.5, Ultra runs 16 at 0.5, and Low and Medium keep 0 steps (the flat layer). The cloud
  composite reads the history with the linear filter, scaled by the render target's size, so a
  half-size history is scaled back up smoothly.
- Scope the setting to the camera's history; environment maps keep their own 16-step march. With
  resolution 1 the cloud tests (`clouds-volume`, `clouds-ultra`, `clouds-physical`,
  `clouds-layers*`, `cloud-grain`) draw the same references.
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
- `demo-atmosphere` references for WebGPU and WebGL2 at High are redrawn, and the docs picture
  `concepts/lighting/atmosphere.webp` is redrawn. SwiftShader references are owed to CI.
