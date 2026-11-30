# D-410: A material that skips the scene's reflection probes

Status: decided and built. `materials.standard({ probeReflections: false })` sets a row flag that leaves the surface the environment's light where it lies inside a probe's box. Task: Falmouth boathouse AAA fixes.

Summary: A standard material can now opt out of the reflection probes. A chrome ball in a probe-lit room reflects the glowing walls at 213.1 of 255 with the default, and reads 0.1 with the option, while the chrome floor keeps the probe's light at 206.7 in the same frame. The flag is read from the material row, so it takes no shader variant and no second pipeline.

## Question

A reflection probe lights every surface in its box, with the environment's light beyond it. A client needs a surface that should stay matte, or must not pick up a room's reflection, without losing the environment's light and without a new material kind. How does a material opt out?

## Rule

- The opt-out belongs to a standard material, and it is fixed when the material is created, as `flatShading` is.
- It removes the probes' reflections and diffuse light alone. The environment's light keeps the material's `envIntensity`.
- It costs one bit test per pixel and makes no pipeline of its own.

## Data

The test is `tests/image/probe-noreflect.spec.ts`, on the page `tests/pages/probe-noreflect.ts`. The room's walls glow at an emissive intensity of 2 and the scene has no environment, so a metal surface shows the probe's light or black. The camera and the probe stay in place, and the frames differ only in the option.

| Measure | With the probe | Opted out | No probe at all |
| --- | --- | --- | --- |
| Ball's mean color, WebGPU | 213.1 | 0.1 | 0.1 |
| Ball's mean color, WebGL2 | 213.3 | 0.1 | 0.1 |
| Floor's mean color, WebGPU | 206.7 | | 0.1 |
| Floor's mean color, WebGL2 | 207.6 | | 0.1 |

The runs were headless in Chrome for Testing on this checkout, on the Mac's GPU, at the High preset. The figures are behaviour measures of one frame, not timings.

## Look

The wall reflections and their diffuse light are what the client's polished surfaces need. A matte painted panel that reflects a room's ceiling looks wrong, so the option removes that reflection and keeps the panel's other light. The opt-in default leaves every existing surface as it looks.

## Decision

Add one row flag, read where the shader blends a probe's light with the environment's. Rejected: `envIntensity: 0`, because it also removes the environment's light and cannot keep the two apart. A new float in the material row is rejected because the row has no spare value in the part that every shader reads. A shader variant is rejected because the flag is a runtime value, not a build.

## Consequences

- `StandardOptions.probeReflections` is public. The docs of the standard material and the lighting page state it.
- The renderer's material flags gain a bit, the constants module exports it, and the core gains `setMaterialFlag`.
- The probe's per-probe resolution is not part of this change. The probes share one texture array of one size, which the quality setting `probeSize` fixes for the scene. A per-probe size would need an array of that size or a second array, for no picture that the setting cannot give.
