# D-469: Every WebGL2 build that tests the WebGL2 define holds it

Status: decided and built. The shader set gives the `WEBGL2` define to every WebGL2 build whose
code tests it, and a test in the shader crate fails on a build that lacks it. The temporal resolve
finds the drawn corner on WebGL2 below the whole render scale.

Summary: Seven WebGL2 builds lacked the define, and drew the WebGPU branch of each test of it. The
temporal resolve then read outside the drawn corner below the whole scale, and its settled view
stood 185 levels from WebGPU's at half the scale. With the define and the corner, it stands 1.2
levels from it.

## Question

Shaders test `#ifdef WEBGL2` for what differs on WebGL2: rows that count from the bottom, and
resources that the GLSL path reads in other places. Each variant of `shaders.toml` names its own
defines. Which WebGL2 builds lacked the define, what did each draw, and how does the shader set keep
every such build right?

## Rule

Every WebGL2 build whose code changes with the define holds it, and no WebGPU build holds it. A
WebGL2 build without it compiles, links and draws, so no other check finds it. The fix must show
the fault with a test that fails before it, and the pictures that it moves are drawn again.

## The cause

A variant names its defines by hand. A variant that builds GLSL without `WEBGL2` takes the WebGPU
branch of each test of the define. These lacked it:

| Build | What the define changes | What the build drew on WebGL2 |
| --- | --- | --- |
| `taa`, `webgl2` | The pixel's place on the image and the history's rows | Rows from the bottom: the jitter and vertical motion turned the wrong way. See the data below |
| `background`, `background_cube`, `sky`, `sky_physical`, `debug_lines`: the `TONE_MAP` builds of `webgl2` | The vignette's row on the 8-bit path | Below the whole scale, a vignette centered on the canvas's middle, not the drawn image's |
| `test_library`, `lighting` | The split-sum table's place | The table read from the texture of a material's custom values, where the engine's WebGL2 builds keep it in the material table |

The temporal resolve also clamped its reads of the scene's color to the target's first rows, and
read the history from them. WebGL2 draws the corner into the last rows, so below the whole scale
both reads missed it, with or without the define.

## Data

The settled view of a still camera with the temporal resolve, on WebGL2, against WebGPU's: the
mean difference of luma over every pixel, in levels of 255. Each path's view is the mean of eight
frames, one whole cycle of the jitter. The TAA motion test's scene, at 480 x 270. Without the
resolve, the two paths differ by 0.605 levels at the whole scale and by 0.942 at half of it.

| Render scale | Without the define | With the define and the corner | Device and browser |
| --- | --- | --- | --- |
| 1 | 2.828 | 1.042 | Apple M5 Max, Chrome for Testing |
| 0.5 | 184.720 | 1.169 | Apple M5 Max, Chrome for Testing |

At a given frame of the sketch, WebGL2 draws the jitter offset that WebGPU drew one frame before.
With the resolve's history turned off, WebGL2's frame matches WebGPU's frame before it within 0.64
levels, and every other frame of the cycle by 4.8 to 10.1. So one frame of each path differs by 2.5
levels even with the fix, and the test compares whole cycles.

The vignette over a plain bright background on the 8-bit path, at a render scale of 0.75 on
WebGL2: the mean of the top band against the bottom band, in levels of 255.

| Measure | Without the define | With it | Device and browser |
| --- | --- | --- | --- |
| Top band | 111.5 | 170.3 | Apple M5 Max, Chrome for Testing |
| Bottom band | 184.8 | 170.3 | Apple M5 Max, Chrome for Testing |

How the data was produced: `tests/image/taa-motion.spec.ts` draws each path's settled view and
compares them, with a limit of 2 levels. `tests/image/frame-resolution.spec.ts` reads the vignette's
bands at each scale. The figures without the define come from the same tests with the define taken
out of the variant, and the resolve's shader as it was.

## Look

With the define and the corner, WebGL2 draws what WebGPU draws: the resolve's frame below the whole
scale shows the scene, and the vignette darkens the image evenly from its middle.

## Decision

- **The define.** The webgl2 variants of `taa`, `background`, `background_cube`, `sky`,
  `sky_physical` and `debug_lines` name `WEBGL2`. The test library's lighting builds its GLSL in a
  variant of its own with the define, as its reflection does.
- **The guard.** `crates/null3d-shaders/tests/webgl2.rs` builds the GLSL of every variant without
  the define twice: as the manifest names it, and with the define. The two builds must match, so a
  variant whose code tests the define fails, with the shader, the variant and the build. A second
  test fails on a WGSL build that names the define. Custom effects build from a project's own
  shaders, so the guard leaves them out.
- **The resolve's corner.** On WebGL2 the drawn corner starts at the target's height less the
  corner's. The resolve clamps its reads of the scene's color inside the corner, finds the pixel's
  place from the corner's top row, and reads the history from the corner's rows.

Rejected:

- **The compiler adds the define to every GLSL build.** The manifest then no longer says what each
  build holds, and a variant that names both targets would build two different programs from one
  list of defines.

## Consequences

- A new shader that tests `#ifdef WEBGL2` fails the guard until its webgl2 variant names the
  define.
- No stored picture changes. No picture test turns the resolve on. The 8-bit path's vignette is
  even from top to bottom at the whole scale, where every WebGL2 picture with a vignette on that
  path draws. The 42 picture tests of the vignette, the color grading, the lens kit and the dark
  tones pass on a Mac with an Apple GPU with the fix.
- The resolve test compares the two paths over a whole cycle of the jitter. A comparison of one
  frame would hold the paths' one-frame offset, not a fault.
