# D-454: The packed small float scene color's dither

Status: decided and built. The scene shaders dither each write into `rg11b10ufloat` where the device draws HDR color there.

Summary: The packed small float scene color holds 6 mantissa bits in red and green and 5 in blue. Some GPUs write it by rounding toward zero, which darkens every HDR picture by up to a step and bands a smooth gradient. A start-up probe measures that conversion, and two output flags carry it to the scene shaders. Each shader dithers one step of the format before its write, and every WebGPU picture moves.

## Question

The scene shaders write exposed linear color into `rg11b10ufloat` on WebGPU, whose steps are coarse enough for a smooth light to band. A GPU's conversion into the format is not specified to round one way. How does the engine keep every picture's brightness and remove the bands, on a GPU it has not seen, without changing the 16-bit path?

## Rule

- A well-formed scene draws the same mean light as at 16-bit floats. Its format's steps do not show as bands, on every path that draws into the packed format.
- The 16-bit scene color and the 8-bit path draw exactly as before.
- The engine decides the conversion by measurement at start, never by a GPU's name (hard rule 14).
- The dither costs a few instructions in each scene shader and no render target. It changes no material, light or calibration default.
- A device whose conversion the probe cannot tell keeps a dither either side of the value. The bands go and any truncation's bias stays.

## Data

The bug's evidence measured the fault on an Apple M3 Max in Chrome for Testing, WebGPU against `?scene-format=rgba16f`:

- Every WebGPU picture of the light-map fixture read 0.2 to 0.5 levels lower in red and green, and 0.3 to 0.8 lower in blue. That is a slight yellow cast.
- The `rgb8` relief quad showed a patch about one level darker in red and green and 1.5 in blue, with the three channels on one contour. Rounding to nearest keeps the values either side of that boundary apart; only truncation joins them.
- The fixture's even-grid check read the grid's added light spreading 1.24 levels at the small format and 0.27 at 16-bit. Its share of the light was 2.1% against a limit of 0.5% on WebGPU at `rg11b10`, and 0.16 to 0.26% at 16-bit on every path. WebGL2 asked for the same format truncated too, so the rounding belongs to the GPU.

The conversion is told by a color a quarter of a step above a representable value. A fragment shader writes it, as the scene shaders write. For 1.008 and 1.33 it reads back as 1.0 and 1.3125 after truncation, and as 1.015625 and 1.34375 after rounding to nearest. A texture clear converts by another path on the computer that measured it, so the probe writes rather than clears.

## Look

The ramp test, `tests/image/scene-color-rounding.spec.ts`, draws a linear color from 0.9 to 1.0 across the view. It compares each column's mean with the value that the ramp holds there.

On an Apple M3 Max on WebGPU and on WebGL2, the 16-bit control's worst column was 0.13 levels from the ramp. The small format's worst column was 0.12, and the view's means were 249.26 and 249.28 levels. Each probe read `toward-zero` there.

## Decision

- The probe runs at start. On WebGPU, the probe worker writes a 1 x 1 `rg11b10ufloat` texel with a fragment shader, samples it into an `rgba16float` target and reads it back. On WebGL2, `probePackedRounding` draws the same color with a fragment shader into a 1 x 1 `R11F_G11F_B10F` target and reads it. The write is the path the scene shaders take: a clear converts by another path, which reads rounding on a device whose writes truncate. The answer is `toward-zero`, `nearest`, or null when the format cannot be drawn or the readback matches neither.
- The answer travels with the canvas format: `sceneColorTruncates` and `effectsSceneColorTruncates` on the device, and the `truncates` argument of the core's start and `setCanvasOutput`. `SceneColor::rounding` carries it in the renderer. Two flags in the output block reach the scene shaders: `SMALL_SCENE_COLOR` and `SCENE_COLOR_TRUNCATES`.
- In `finish`, an HDR write into the packed format takes the format's dither in the float's least mantissa bits, where the write's conversion rounds it. A short hash of the pixel gives each pixel its share. A truncating device adds a share from zero to one step, which restores the half step that the conversion removes. A device that rounds adds it either side of the value. The dither comes from the pixel's position, so it is stable from frame to frame.
- The 16-bit scene color and the 8-bit path read neither flag and take the former code exactly.
- Some image tests require two pages to draw one image. They pin the scene color to 16-bit floats with `?scene-format=rgba16f`. The dither follows each pixel's value, so the sub-step differences those pages allow move pixels by a step and break their shared reference. The pin keeps their assertion and leaves the dither to the other tests.

Rejected:

- Lifting a fixed half step on every GPU. It restores a truncating device's mean and overstates a device that rounds; the engine cannot know which it has without measuring.
- Dithering in the final pass. The scene color is quantized before the pass reads it, so the pass's dither hides the canvas's steps and not the format's.
- A shader build for the packed format. It adds a permutation to every scene shader for a decision that a uniform flag carries for free.
- Choosing by a GPU's name. The rounding is the driver's and can change with it (hard rule 14).

## Consequences

- The scene shaders, `crates/null3d-shaders/wgsl/lib/tonemap.wgsl`, and every shader that writes HDR color take the dither. The core, `crates/null3d-render/src/output.rs` and `frame.rs`, carries the flags; `crates/null3d-engine/src/lib.rs` takes the start and canvas arguments.
- The engine probes the conversion at start, in `packages/engine/src/gpu/webgpu/scene-color-rounding.ts` and `packages/engine/src/page/capabilities.ts`. `CapabilityReport` gains `webgpu.sceneColorRounding` and the WebGL2 packed target's `roundsTowardZero`.
- Every WebGPU picture's pixels move by up to the format's step, and the image tests' threshold hides the move for all but nine tests. Those nine require two pages to draw one image; the pin above holds them at 16-bit, so five of their references are redrawn on `webgpu` and `compat`. The other pictures keep their references. The `chromium-swiftshader` set changes the same way and comes from CI.
- The small format's `lightMapMinRadiance` floor and every other light map path take the dither with the rest of the scene.
