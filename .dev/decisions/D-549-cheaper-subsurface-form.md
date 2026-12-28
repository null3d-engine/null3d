# D-549: A cheaper subsurface form for Low, Medium and phones

Status: decided and built. Task: #931.

Summary: Where the High and Ultra subsurface blur has no taps, the standard material's own shader draws a pre-integrated diffusion response: each channel of a direct light's diffuse cosine is replaced by a closed-form convolution of the Lambert cosine with an exponential kernel sized by the channel's scatter distance and the mesh's curvature. It needs no pass, target, texture or permutation bit, and softens the terminator and wraps light around curved skin, wax and marble on every GPU path and on both color paths. [measurements to fill]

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

Each material with a `subsurfaceRadius` gives a per-channel scatter distance `d = subsurfaceRadius * subsurfaceColor` in world units, as the skin pass does. The shader estimates the surface's curvature `kappa = 0.5 * (|dN/dx| / |dp/dx| + |dN/dy| / |dp/dy|)` from the geometric normal's screen-space derivatives and the world position's. With `w = d * kappa`, the kernel width in radians is `lambda = 0.094 * w / (1 + 0.03 * w)`, fitted to the integral of the blur's Burley profile over the surface.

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
| Lookup cost against the blur on phone-class tiers | [measure] |
| GPU check | [measure] |
| Sizes and limits | [measure] |

## Look

[measure]

## Decision

Option A. [measurements summary]

## Consequences

[fill]
