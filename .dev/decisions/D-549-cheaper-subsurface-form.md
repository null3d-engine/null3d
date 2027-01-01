# D-549: A cheaper subsurface form for Low, Medium and phones

Status: decided and built.

Summary: Where the High and Ultra subsurface blur has no taps, the standard material's lookup shader draws a pre-integrated diffusion response. Each channel of a direct light's diffuse cosine becomes a closed-form convolution of the Lambert cosine with an exponential kernel sized by the channel's scatter distance and the mesh's curvature. It needs no pass, target, texture or permutation bit, and its code joins the shaders on first use, so frames without a scattering surface run the ordinary shader unchanged. On the lookup test scene, which carries a point light and a map on the scattering sphere, it matches the High blur to 0.0014 mean RGB difference on WebGPU and 0.0012 on WebGL2, and adds 0.0 to 0.22 ms per frame on the phone-class tiers, where the blur adds 1.15 to 1.80 ms.

## Question

The subsurface blur of D-153 draws light under skin, wax and marble on High and Ultra. Low and Medium give `subsurfaceSamples` 0, which draws no skin pass and no blur, so on phones, tablets, compatibility mode and WebGL2 at those presets a material with `subsurfaceRadius` looks opaque. What cheap per-pixel form can draw a plausible soft subsurface look there from the same material values, without a screen-space blur pass or a new texture binding, and how close does it come to the blur on a test scene?

## Rule

- D-153's rules still hold: no new texture binding in the main pass, no allocation per frame, and no cost while no material scatters.
- One look on all three GPU paths, on the 8-bit and HDR color paths, with no new permutation bit, texture or pass. Its code loads on first use, when a scattering surface draws where the blur is off, so frames without one keep the ordinary shaders and pay no shader cost.
- The same `subsurfaceRadius` and `subsurfaceColor` drive both forms; `thickness` and `diffuseTransmission` drive the light from behind as they do for the blur.
- The form draws where the blur is off: when `subsurfaceSamples` is 0, on the camera's view, outside debug views. When taps are above 0 the blur draws and the lookup stays off.
- Keep the start and core budgets.
- State what the cheap form does not reproduce, and why, in this record.

## Options

| Option | Verdict |
| --- | --- |
| A: a pre-integrated diffusion response in the standard material, given the mesh's screen-space curvature and each channel's scatter distance, evaluated procedurally | Chosen. No texture, pass, target, binding or permutation bit; one `acos` and three exponentials per direct light on curved scattering pixels; flat pixels skip it. The code joins the ordinary builds on first use. It softens the terminator and wraps light around curved forms, redder where red's distance is longer. |
| B: a small lookup texture in the shared light tables array | Rejected. The table needs a new fixed layer and shifts every probe and light-image layer, costs memory on every scene, and needs upload and layout plumbing. The closed form is a few arithmetic operations and no memory traffic. |
| C: wrap diffuse only, or the screen-space blur with fewer taps | Rejected. A pure wrap has no diffusion profile or curvature response; a screen-space blur needs a pass, a target and HDR color, which Low and Medium avoid. |
| D: a wider sun shadow filter or shadow taps spread by the scatter distance | Rejected. It can soften cast shadows but not the curved terminator, costs extra shadow-map reads per scattered pixel, and does not fit the low per-pixel budget. |

## The form

Each material with a `subsurfaceRadius` gives a per-channel scatter distance `d = subsurfaceRadius * subsurfaceColor` in world units, as the skin pass does. The shader estimates the surface's curvature `kappa = 0.5 * (|dN/dx| / |dp/dx| + |dN/dy| / |dp/dy|)` from the geometric normal's screen-space derivatives and the world position's. With `w = d * kappa`, the kernel width in radians is `lambda = 0.16 * w / (1 + 0.35 * w)`, fitted to the integral of the blur's Burley profile over the surface and to the separable 2D blur on a sphere.

For a light whose cosine with the normal is `x`, the diffuse response is the closed convolution of `max(x, 0)` with a symmetric exponential kernel of width `lambda` on the circle:

`theta = acos(x)`, `c = 1 / (1 + lambda^2)`, `wrap = 0.5 * lambda * c * exp(-|theta - pi/2| / lambda)`, and the response is `wrap + c * max(x, 0)`.

The other exponential of the symmetric kernel on the circle, `exp(-(theta + pi/2) / lambda)`, changes the fitted response by less than 4e-6 across the widths used, so the shader omits it. At `lambda = 0` the response is `max(x, 0)`, the Lambert cosine. For `x > 0` the peak softens slightly; for `x < 0` the wrap term is positive, so light passes the terminator and the longer-wavelength channels, with their larger `d`, wrap further and turn the dark side redder. The response replaces the diffuse cosine of the sun, each fill directional light, and each point or spot light of the light cluster; the specular lobe, the ambient and environment diffuse light, and rectangle and tube lights stay as before. Flat pixels (curvature below 1e-4 per meter) skip the response, so a flat panel keeps its exact prior shading.

The lookup is a part that joins the shaders on first use ([D-566](D-566-shader-parts-on-first-use.md)), in two templates of its own that draw with the `lit` and `standard_maps` builds. A scene layout routes a scattering standard surface to them only while the blur has no taps, no debug view draws, the frame's material table holds a scattering material, and the surface is neither blended nor `transmission` nor a row-values batch; every other draw keeps the ordinary `lit` or `standard_maps` build, which carries no lookup code. In the lookup's shader the frame's spare `reflection_corner.w` still says the camera's view draws the lookup, and the shader also requires curvature above 1e-4 per meter, no blend flag and a scatter radius. On High and Ultra with taps, or in a probe capture's view, the flag is 0 and the lookup's shader draws the ordinary result; on Low and Medium, and when the quality governor lowers a phone to one of them, `subsurfaceSamples` is 0 and the lookup draws. Light from behind continues through `diffuseTransmission` and `thickness` on every preset.

## Data

| Measure | Result |
| --- | --- |
| Unit tests of the response math | 6 tests pass: zero width gives Lambert, the closed form matches the numerical Burley-profile integral within 0.02 of the light across widths 0.05 to 2, the wrap and peak softening, channel ordering, and saturation. |
| High-vs-lookup agreement on the lookup test scene | With its point light and map, mean absolute RGB difference on WebGPU 0.0014 over the scattering sphere and 0.0015 at the dark terminator patch; on WebGL2, 0.0012 and 0.0015. The test allows 0.01 over the sphere and 0.02 at the terminator. |
| Low/Medium lookup checks on webgpu, compat and webgl2 | The scattering sphere's dark terminator lifts by 0.0179 luma over the plain sphere and reddens by 0.0967 on WebGPU and compatibility mode (0.0953 on WebGL2), and the back-lit panel is 0.331 brighter and warm-tinted. |
| Lookup cost against the blur on phone-class tiers | On a Mac GPU at 1920x1080, 3 rounds, GPU ms per frame (`effect-cost` page): lookup extra over plain -0.03 (WebGPU Low), 0.01 (WebGPU Medium), -0.02 (WebGL2 Low), 0.00 (WebGL2 Medium) and 0.22 (compat Medium); blur extra over plain 1.25, 1.18, 1.80, 1.19 and 1.15; blur minus lookup 1.16, 1.20, 1.60 and 1.30 on WebGPU and WebGL2 Low/Medium. |
| Planted fault | With the kernel width held at 0, the browser spec failed on every GPU path: the terminator lift fell from 0.0222 to 0.0043 (WebGPU) and from 0.0228 to 0.0046 (WebGL2), its redness from 0.0833 to 0.0065, and the difference from the blur rose from 0.0013 to 0.0268. |
| GPU check | The benchmark scenes hold no scattering material, and they read as the same as before: 3.29 against 3.30 ms, 8.12 against 8.18, 5.44 against 5.36 with a noise of 25.6%, and 11.32 against 11.09. |

The code loads on first use, so only a page with a scattering surface whose blur is off downloads
it. The figures come from a desktop Mac. Its scene for the lookup's cost had no point light and no
map, so no figure covers the lookup of a clustered light, and none comes from a phone.

## Look

The lookup spreads direct light only; ambient and environment diffuse light looks the same on Low and Medium as without a radius, while the High blur spreads that light too, so an overcast or environment-lit scattering surface shows a larger gap than the direct-light test below. The agreement check compares High's blur against Low's lookup on the same scene; a plant that forces the lookup at High compares lookup with itself (0.0000), so the routing test in `frame.rs` and the existing blur spec guard that High keeps the blur. On the lookup test scene, the scattering sphere beside a plain one at Low reads almost the same as at High: over its disc the mean difference is 0.0014 and at the dark terminator 0.0015 on WebGPU (0.0012 and 0.0015 on WebGL2). Its dark terminator lifts 0.0179 luma over the plain sphere and reddens by 0.0967 on WebGPU and 0.0953 on WebGL2, and the back-lit panel beside the opaque one glows 0.331 brighter and warm-tinted on every preset and GPU path. The lookup does not blur cast shadows or texture detail, which the screen-space blur does.

## Decision

Option A. The lookup is the lookup shader's own work where the blur has no taps. It replaces each direct light's diffuse cosine per channel, which costs one `acos` and three exponentials at a curved scattering pixel, and nothing at a flat pixel. The measured High-vs-lookup sphere difference is 0.0014 on WebGPU and 0.0012 on WebGL2, within the test's 0.01 tolerance, and its cost is at or below the GPU timer's noise floor except 0.22 ms on compatibility mode's timer, where the blur costs 1.15 to 1.80 ms a frame. Templates of its own left the ordinary shader builds without lookup code: on the benchmark scenes, which use no scattering material, the rendering time did not rise.

Options B and C are rejected because they add a texture, pass, target or HDR requirement on tiers that have the budget for none. Builds of its own for the lookup were made first and rejected later: they repeated every build of the lit material, which was half as many shader builds again, for a few lines of difference. Option D is rejected because shadow taps cannot soften the terminator and cost more per pixel.

Left out, and why:

- Spreading a cast shadow, softening an albedo map's detail and smoothing indirect light need the light of neighboring pixels. Without a screen-space pass or a stored light target, the main shader has none of it. The lookup draws the curved terminator and the wrap past it; the screen-space blur keeps shadows and maps soft on High and Ultra.
- A flat surface has no curvature, so its lookup width is zero and it draws as without a radius. It keeps its exact prior pixels.
- Rectangle and tube lights keep their integrated diffuse light. Their diffuse term is an area integral already, and the lookup's per-channel response would need a direction for each light.
- Light through a thin surface (`diffuseTransmission` and `thickness`) is unchanged and runs on every preset. The lookup softens the curved direct light in front of it; it does not pre-integrate the back-lit lobe's terminator.
- The lookup's wrap past the terminator uses the main light's color without an external caster's shadow lookup at the back-facing point, because a shadow lookup there finds the surface itself. A cast shadow spread needs the screen-space blur.
- Materials that blend or let light through by `transmission`, custom materials, decals and instance batches take neither form, as D-153 sets them.

The single 1D kernel integral is fitted to the blur's Burley profile within 0.02 of the light across widths 0.05 to 2; the wider constant also matches the separable 2D blur on a sphere, which spreads a little further than the 1D integral.

## Consequences

- Code: `lib/subsurface.wgsl` (the response and direct-light diffuse), `lib/lights.wgsl` (the clustered point and spot path), `lib/mesh.wgsl` (the material row read), `lit.wgsl` (the hooks), `lib/object_parts.wgsl` (the part that joins), `drawlist.rs` (template ids 71 and 72 and helpers), `frame.rs` (`lookup_key` routing and the `reflection_corner.w` flag, preserved by `ssr.rs`), the two scene layout builders, the pick, motion and level-fade template lists that carry the lookup templates, the WebGPU prepass mask-entry set (so a masked lookup surface keeps its cut-out in the depth prepass), and the WebGPU and WebGL2 template tables.
- Docs: `api/material-layers`, `api/materials`, `concepts/materials`, `concepts/quality-presets`, `guides/aaa-look`, `guides/start-time`, `data/threejs-mapping.json` and generated references; `first-use-shaders` is generated.
- Skills: the develop skill's task table, AAA look copy and quick reference, and the port skill's materials notes.
- The D-153 blur path is unchanged. A flat panel draws as before under the lookup, since it has no curvature. A curved surface that scatters changes its look on Low and Medium, which drew it opaque before.
