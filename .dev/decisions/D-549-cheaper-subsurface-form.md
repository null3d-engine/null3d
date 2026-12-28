# D-549: A cheaper subsurface form for Low, Medium and phones

Status: decided and built. Task: #931.

Summary: Where the High and Ultra subsurface blur has no taps, the standard material's own shader draws a pre-integrated diffusion response. Each channel of a direct light's diffuse cosine becomes a closed-form convolution of the Lambert cosine with an exponential kernel sized by the channel's scatter distance and the mesh's curvature. It needs no pass, target, texture or permutation bit. On the lookup test scene it matches the High blur to 0.0011 mean RGB difference on the scattering sphere and adds at most 0.09 ms per frame on the phone-class tiers, where the blur adds 0.87 to 1.41 ms.

## Question

The subsurface blur of D-153 draws light under skin, wax and marble on High and Ultra. Low and Medium give `subsurfaceSamples` 0, which draws no skin pass and no blur, so on phones, tablets, compatibility mode and WebGL2 at those presets a material with `subsurfaceRadius` looks opaque. What cheap per-pixel form can draw a plausible soft subsurface look there from the same material values, without a screen-space blur pass or a new texture binding, and how close does it come to the blur on a test scene?

## Rule

- D-153's rules still hold: no new texture binding in the main pass, no allocation per frame, and no cost while no material scatters.
- One look on all three GPU paths, on the 8-bit and HDR color paths, with no download of its own and no new permutation bit or first-use shader file.
- The same `subsurfaceRadius` and `subsurfaceColor` drive both forms; `thickness` and `diffuseTransmission` drive the light from behind as they do for the blur.
- The form draws where the blur is off: when `subsurfaceSamples` is 0, on the camera's view, outside debug views. When taps are above 0 the blur draws and the lookup stays off.
- Keep the start and core budgets: the start has about 10 kB left, and the core's threaded wasm has about 5.5 kB of headroom.
- State what the cheap form does not reproduce, and why, in this record.

## Options

| Option | Verdict |
| --- | --- |
| A: a pre-integrated diffusion response in the standard material, given the mesh's screen-space curvature and each channel's scatter distance, evaluated procedurally | Chosen. No texture, pass, target or binding; one `acos` and a few exponentials per direct light on curved scattering pixels; flat pixels skip it, and the code adds no permutation. It softens the terminator and wraps light around curved forms, redder where red's distance is longer. |
| B: a small lookup texture in the shared light tables array | Rejected. The table needs a new fixed layer and shifts every probe and light-image layer, costs memory on every scene, and needs upload and layout plumbing. The closed form is a few arithmetic operations and no memory traffic. |
| C: wrap diffuse only, or the screen-space blur with fewer taps | Rejected. A pure wrap has no diffusion profile or curvature response; a screen-space blur needs a pass, a target and HDR color, which Low and Medium avoid. |
| D: a wider sun shadow filter or shadow taps spread by the scatter distance | Rejected. It can soften cast shadows but not the curved terminator, costs extra shadow-map reads per scattered pixel, and does not fit the low per-pixel budget. |

## The form

Each material with a `subsurfaceRadius` gives a per-channel scatter distance `d = subsurfaceRadius * subsurfaceColor` in world units, as the skin pass does. The shader estimates the surface's curvature `kappa = 0.5 * (|dN/dx| / |dp/dx| + |dN/dy| / |dp/dy|)` from the geometric normal's screen-space derivatives and the world position's. With `w = d * kappa`, the kernel width in radians is `lambda = 0.16 * w / (1 + 0.35 * w)`, fitted to the integral of the blur's Burley profile over the surface and to the separable 2D blur on a sphere.

For a light whose cosine with the normal is `x`, the diffuse response is the closed convolution of `max(x, 0)` with a symmetric exponential kernel of width `lambda` on the circle:

`theta = acos(x)`, `c = 1 / (1 + lambda^2)`, `wrap = 0.5 * lambda * c * (exp(-|theta - pi/2| / lambda) + exp(-(theta + pi/2) / lambda))`, and the response is `wrap + (x > 0 ? c * x : 0)`.

At `lambda = 0` it is `max(x, 0)`, the Lambert cosine. For `x > 0` the peak softens slightly; for `x < 0` the wrap term is positive, so light passes the terminator and the longer-wavelength channels, with their larger `d`, wrap further and turn the dark side redder. The response replaces the diffuse cosine of the sun, each fill directional light, and each point or spot light of the light cluster; the specular lobe, the ambient and environment diffuse light, and rectangle and tube lights stay as before. Flat pixels (curvature below 1e-4 per meter) skip the response, so a flat panel keeps its exact prior shading.

The lookup runs in the main pass where the frame's spare `reflection_corner.w` says so: the camera's view, no debug view, no blur taps and a live scattering material. The blur does not read the flag. On High and Ultra with taps, the lookup is off; on Low and Medium, and when the quality governor lowers a phone to one of them, `subsurfaceSamples` is 0 and the lookup draws. Light from behind continues through `diffuseTransmission` and `thickness` on every preset.

## Data

| Measure | Result |
| --- | --- |
| Unit tests of the response math | 6 tests pass: zero width gives Lambert, the closed form matches the numerical Burley-profile integral within 0.02 of the light across widths 0.05 to 2, the wrap and peak softening, channel ordering, and saturation. |
| High-vs-lookup agreement on the lookup test scene | On WebGPU, mean absolute RGB difference 0.0011 over the scattering sphere and 0.0013 at the dark terminator patch; on WebGL2, 0.0009 and 0.0010. The test allows 0.01 over the sphere and 0.02 at the terminator. |
| Low/Medium lookup checks on webgpu, compat and webgl2 | All six runs pass: the scattering sphere's dark terminator lifts by 0.022 to 0.023 luma over the plain sphere and reddens by 0.083, and the back-lit panel is 0.392 brighter and warm-tinted. |
| Lookup cost against the blur on phone-class tiers | On a Mac GPU at 1920x1080, 3 rounds, GPU ms per frame (effect-cost page): lookup extra over plain 0.04 (WebGPU Medium), -0.12 (WebGPU Low, within timer noise), 0.03 (WebGL2 Medium), 0.09 (WebGL2 Low) and 0.06 (compat Medium); blur extra over plain 1.41, 1.23, 1.41, 1.34 and 0.87; blur minus lookup 1.14, 1.20, 1.05 and 1.21 on WebGPU and WebGL2 Low/Medium. |
| Determinism shard | `NULL3D_SHADER_SHARD=determinism cargo test -p null3d-shaders --test build`: 67 tests pass; the unlit and environment entries build the same twice. |
| Fault probe | With the lookup term planted away (kernel width 0), the browser spec fails on all six Low/Medium runs: the terminator lift falls from 0.0222 to 0.0043 (WebGPU) and 0.0228 to 0.0046 (WebGL2), redness from 0.0833 to 0.0065, and the High terminator difference rises from 0.0013 to 0.0268. Restored, it passes again. |
| GPU check | [pending final head] |
| Sizes and limits | `bun run limits`: largest start 270,003 of 279,552 bytes after Brotli (9,549 left); all 3,406 picture references present; threaded core 529.4 of 535 KB (WebGPU) and 520.9 of 528 KB (WebGL2) after Brotli; no new permutation bit, texture, pass or first-use file. |

## Look

On the lookup test scene, the scattering sphere beside a plain one at Low looks like the same sphere at High: at the dark terminator the lookup lifts luma by 0.0221 against the blur's 0.0229, and redness by 0.0784 against 0.0774, on WebGPU. At 0.12 past the terminator the lift is 0.0036 against 0.0045. The back-lit panel beside the opaque one glows 0.392 brighter and warm-tinted on every preset and GPU path. The lookup does not blur cast shadows or texture detail, which the screen-space blur does.

## Decision

Option A. The lookup is the main shader's own work where the blur has no taps. It replaces each direct light's diffuse cosine per channel, which costs one `acos` and six exponentials at a curved scattering pixel, and nothing at a flat pixel. The measured High-vs-lookup sphere difference is 0.0011 on WebGPU and 0.0009 on WebGL2, within the test's 0.01 tolerance, and its cost is at or below the GPU timer's noise floor, where the blur costs 0.9 to 1.5 ms a frame.

Options B and C are rejected because they add a texture, pass, target or HDR requirement on tiers that have the budget for none. Option D is rejected because shadow taps cannot soften the terminator and cost more per pixel.

Left out, and why:

- Spreading a cast shadow, softening an albedo map's detail and smoothing indirect light need the light of neighboring pixels. Without a screen-space pass or a stored light target, the main shader has none of it. The lookup draws the curved terminator and the wrap past it; the screen-space blur keeps shadows and maps soft on High and Ultra.
- A flat surface has no curvature, so its lookup width is zero and it draws as without a radius. It keeps its exact prior pixels.
- Rectangle and tube lights keep their integrated diffuse light. Their diffuse term is an area integral already, and the lookup's per-channel response would need a direction for each light.
- Light through a thin surface (`diffuseTransmission` and `thickness`) is unchanged and runs on every preset. The lookup softens the curved direct light in front of it; it does not pre-integrate the back-lit lobe's terminator.
- The lookup's wrap past the terminator uses the main light's color without an external caster's shadow lookup at the back-facing point, because a shadow lookup there finds the surface itself. A cast shadow spread needs the screen-space blur.
- Materials that blend or let light through by `transmission`, custom materials, decals and instance batches take neither form, as D-153 sets them.

The single 1D kernel integral is fitted to the blur's Burley profile within 0.02 of the light across widths 0.05 to 2; the wider constant also matches the separable 2D blur on a sphere, which spreads a little further than the 1D integral.

## Consequences

- Code: `lib/subsurface.wgsl` (the response and direct-light diffuse), `lib/lights.wgsl` (the clustered point and spot path), `lib/mesh.wgsl` (the material row read), `lit.wgsl` (curvature, frame flag and hooks), `frame.rs` (the `reflection_corner.w` flag, preserved by `ssr.rs`), and `shaders.toml` (`SUBSURFACE_LOOKUP` def on the lit and standard_maps variants; no new permutation).
- Docs: `api/material-layers`, `api/materials`, `concepts/materials`, `concepts/quality-presets`, `guides/aaa-look`, `guides/start-time`, `data/threejs-mapping.json` and generated references; `first-use-shaders` is generated.
- Skills: the develop skill's task table, AAA look copy and quick reference, and the port skill's materials notes.
- Tests: `tests/lib/subsurface-response.test.ts` (unit math), `tests/image/subsurface-lut.spec.ts` (lookup on webgpu, compat and webgl2 at Low and Medium, back-lit panel, High agreement), `tests/image/subsurface-lut-cost.spec.ts` (gated cost measurement), and the lookup test scene, sketch and effect-cost entry.
- The technique-list branch `hiddentao/aaa-technique-list` still lists the cheaper subsurface form as missing; that row should be removed when it merges with this branch.
- The D-153 blur path is unchanged. Its image tests and references do not move; existing flat panels draw as before under the lookup because they have no curvature.
