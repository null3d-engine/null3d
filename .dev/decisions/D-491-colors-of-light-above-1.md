# D-491: Colors that are light go above 1

Status: decided and built. The owner approved the API, and decided that the day cycle's fog keeps its brightest channel at 1.

Summary: The fog's, background and emissive colors, a pass's clear color and the color of unlit surfaces take linear components from 0 to 65504. Reflectance and light colors stay at 0 to 1, and a `specularColor` takes any number from 0 to the largest 32-bit float, as glTF allows. A `vec3f` uniform keeps any three numbers that stay finite as 32-bit floats.

## Question

The engine lights in HDR color, and its tone curve maps values above 1. One check held every color input to 0 to 1. A foggy scene at an exposure of 0.5 could not have fog as bright as [0.5, 1, 1.6]. A neon sign needed a black lit material with an `emissiveIntensity`.

Which colors may go above 1, how far, and through which call?

## Rule

- Above 1 only where the value is light. A reflectance above 1 gives off more light than it gets.
- A light's color stays at 1. The light's `intensity` holds its amount, in lux, lumens or candela where the light has a unit, and the color only tints it. A color above 1 would make that amount untrue, and it would give a light a second way to be brighter (design principle 10).
- The largest value must survive half precision on every path, because the scene's color target is `rgba16float`.
- `specularColor` is the one exception. The shaders clamp its product with the reflectance to 1.
- The per-frame setters allocate nothing (hard rule 1).

## Data

| Input | Range | Why |
| --- | --- | --- |
| `scene.setFog({ color })`, `scene.setBackground(color)`, a pass's `clearColor` | 0 to 65504 | Light that reaches the camera |
| `emissive`; the `color` of an unlit material, of sprites, of points and of unlit lines | 0 to 65504 | Light that the surface gives off |
| `specularColor` | 0 to the largest 32-bit float | glTF's specular color factor has no upper limit; the material rows and track values are 32-bit |
| The `color` of a lit material and of lit lines; sheen, attenuation, diffuse transmission, subsurface, decal and custom base colors | 0 to 1 | A share of the light |
| Light colors, outline colors, debug colors | 0 to 1 | `intensity` scales a light; the others are display colors |
| A `vec3f` uniform of a custom material or effect | A hex color, or any three finite numbers | The shader decides what the numbers mean |

`KHR_materials_specular` gives `specularColorFactor` a minimum of 0 and no maximum. Its text says that the factor "is allowed to be set to values greater than [1, 1, 1]". The product with the reflectance of the index of refraction is then clamped to 1. Source: the extension's README and its schema, `material.KHR_materials_specular.schema.json`, in the Khronos glTF repository.

The lit shaders do that clamp (`min(reflectance * color, vec3f(1.0))` in `lighting.wgsl`).

The shaders limit each color that they write to 65,472 (`HDR_LIMIT` in `color.wgsl`). Some GPUs store a larger one as infinity, and the tone curve draws infinity black.

The CPU hands three exposed colors to the GPU. They are the background's clear, the fog's color, and the background color that the 8-bit path shades while the vignette is on. Each takes the same limit after the exposure, through `exposed` in `output.rs`.

The lights' exposed colors, the sun's among them, take no such limit. Each one passes through the shading math, and the shader limits the result (`finish` in `lib/tonemap.wgsl`).

Without the limit, a background of 65504 at an exposure of 4 asks for 262,016. A value below the limit keeps its value, so no picture moves.

A sum in the scene color can still pass the limit after the shaders write. Two colors above 32,752 that blend by adding do, and so does a weighted layer's weight times a bright color. Some GPUs then store infinity.

The final pass, bloom, depth of field and the automatic exposure read the scene color through `limit_hdr`. The temporal resolve needs each color that it uses within the limit too. Without the limit, the spread of its neighborhood turns infinity into NaN. The history then keeps the NaN, and the final pass draws it black.

The resolve also limits the color that it writes, which is the next frame's history. Its box clamps each YCoCg channel apart, so a corner of the box can lie past every neighbor's RGB value.

Take five neighbors of (65472, 65472, 0) and four of (65472, 0, 0). A history of (65472, 65472, 65472) then comes out with a red of 81,840. A history weight of 0.9 stores 80,203, which some GPUs store as infinity.

The resolve limits each color that it reads through `limit_hdr`. Those are the nine colors of its neighborhood (`color_at` in `taa.wgsl`) and the opaque-only copy's color. It limits the color that it writes in the same way. A value below the limit keeps its bits, so a scene within the limit draws as before.

The read limit caps only the top. A custom material or effect can write a channel below -65504 into the 16-bit scene color, which stores negative infinity. The box's spread then turns that into NaN.

Only the NaN test of the color that the resolve writes then keeps it out of the history. A compiler may fold that test away. So the guarantee that the history stays finite holds for each scene color that the 16-bit target holds as a finite number, -65504 or more.

Rejected for the resolve:

- **A test of the bits of the nine colors.** The neighborhood took its colors as read and kept the largest bits of their channels without the sign. Only where those bits passed the limit's bits did it make the box again from limited colors. It gave the same box with less work on WebGPU but more on WebGL2, and it takes more code and shader size.
- **The center texel taken from the caller.** 574009b64's loop skipped the center's second read. With each read limited, its WebGPU pass took 0.06 ms more than the base's loop at Low, and 0.04 ms more at Medium. On the thin scene at Low, two runs each gave 2.251 and 2.261 against 2.195 and 2.199 ms.
- **The colors kept in a list, then tested and limited in loops of their own.** Its pass took 0.84 ms more than the base's, two runs each (2.945 and 2.958 against 2.107 and 2.118 ms).
- **A box that closes on the pixel's own color where a channel passes the limit.** It drops the history of those pixels. Against the bits test, it cost more on WebGPU and at Medium, and less on WebGL2 at Low. Its WebGPU pass took 0.03 ms more on the thin scene at Low.

  On WebGL2 it added 0.02 to 0.06 ms less to the frame on the thin and grass scenes at Low. It added 0.03 to 0.08 ms more on the thin scene at Medium.
- **A lower bound on each read as well**, at minus the limit after `limit_hdr`. It keeps a neighbor of negative infinity out of the box. It added 0.05 ms to the frame on WebGPU, where its pass span took 0.04 ms more, on the thin scene at Low. On WebGL2 it added 0.03 ms on the thin scene and 0.04 ms on the grass, at Low.

  Each of its three runs was slower than each run of the chosen form, in turns. The load average was 2.0 to 5.4, and 12.8 at most in its last run.
- **No limit on the reads, only on what the resolve writes.** An infinite neighbor then turns the history NaN. The output's NaN test reads a computed value, so it may fold away, and where it holds, the pixels around the texel draw black.

The table gives the guard's cost on a Mac's GPU. Each figure is the GPU time in ms that the resolve adds to the frame. That is the frame's GPU time with the resolve on, less that with it off.

The base column is cc7032ace's resolve shader, before this record. The middle column is the chosen form, and the last column is the bits test.

Each figure is the median of three runs. The three shaders ran in turns, and each run played the scene with the resolve off and on in turns. The WebGPU figures in brackets are the span between the resolve pass's two timestamps, a median of the same three runs. On this GPU the spans of the passes next to it overlap that span, so compare the bracketed figures only between columns.

| Path, scene, preset | Base | Each read limited (chosen) | Bits test |
| --- | --- | --- | --- |
| WebGPU, thin, Low | 1.518 (2.109) | 1.604 (2.203) | 1.580 (2.176) |
| WebGPU, thin, Medium | 1.703 (2.447) | 1.779 (2.537) | 1.756 (2.520) |
| WebGPU, grass, Low | 1.488 (2.628) | 1.583 (2.719) | 1.552 (2.692) |
| WebGL2, thin, Low | 1.306 | 1.381 | 1.417 |
| WebGL2, thin, Medium | 1.695 | 1.822 | 1.872 |
| WebGL2, grass, Low | 1.279 | 1.321 | 1.390 |

The chosen form costs 0.08 to 0.10 ms on WebGPU and 0.04 to 0.13 ms on WebGL2. The bits test costs 0.02 to 0.03 ms less on WebGPU, and 0.04 to 0.07 ms more on WebGL2. On WebGPU each of its runs was faster than each run of the chosen form. On WebGL2 each was slower in the thin scene at Low.

So the resolve limits each read. The bits test is not faster on both paths, and a limit of each read takes less code and shader size.

An earlier run timed 574009b64's resolve against the base on the same cases. Each ran three times in turns, at a load average of 1.2 to 11.8. It added 0.13 to 0.15 ms more to the frame than the base on WebGPU, and 0.07 to 0.14 ms more on WebGL2.

The grass scene at Medium is left out. On WebGL2 it varies by more than the resolve's cost, with base runs from -0.05 to 1.69 ms.

How the data was produced: a short script opened the light-scene cost page, `tests/pages/taa-quality.html?mode=cost`, at 1920 x 1080 for each case. It ran in the job queue's quiet window, with the GPU timing switches of `GPU_TIMING_ARGS`, which turn Dawn's timestamp rounding off. Chrome for Testing 156.0.8078.80 drew on a Mac's GPU, an Apple M5 Max with 18 CPU cores. For the table, the load average was 1.4 to 9.8 before and after each case.

The rejected forms' figures come from shorter runs with the same script and switches, each in a quiet window. The list form and the base ran twice each, at a load average of 1.5 to 3.8. The center texel from the caller and the base's loop ran twice each, at 2.0 to 4.9.

The box that closes on the pixel's color ran twice on WebGL2 and once on WebGPU. The bits test ran once beside it. The load average was 1.5 to 4.2.

The final pass limits each texel that it reads through `limit_hdr`. So on a Mac's GPU a clear past the limit draws white with or without the core's limit. The spec's brightest background passes either way. The core's limit keeps the clear in the range that every other reader of the scene color gets.

The unit tests in `output.rs`, `fog.rs` and `gpu_driven/mod.rs` guard the three exposed colors.

How the data was produced: a read of each place that takes these colors, and `tests/image/bright-colors.spec.ts`. The spec draws one scene of fog, background, unlit, emissive, uniform, sprite, line and cleared pass twice. The first has colors above 1 at an exposure of 0.5, and the second has half the colors at an exposure of 1.

The two frames of each run match to the level: at most 0 of 255 apart on WebGPU, compatibility mode, WebGL2 and both 8-bit paths. The spec allows 1.

The run was `NULL3D_PORT=6211 NULL3D_PRODUCTION_PAGES=skip bun run --cwd tests test bright-colors.spec.ts --workers=1` at commit f47c4e110, with one worker. It drew in Chrome for Testing 156.0.8078.80 on a Mac's GPU, an Apple M5 Max with 18 CPU cores. Other work on the machine held its load average at 8.0 before the run and 7.3 after it.

A pass's texture holds light after the exposure, and the material that shows it takes the exposure again. So the panel of the cleared pass gets the square of the exposure. Its unlit `color` is 2 in the bright scene and 1 in the half one.

## Look

The options draw the same light where each can express it. The range decides only whether a scene can ask for it without a lower exposure or a stand-in material.

The sprites and lines demo shows the gain. A line keeps each point's color in 8-bit sRGB, so a point's color stops at 1. Point colors above 1 therefore clip, and gold dashes given that way draw pale yellow, with no glow.

So the demo's gain is in the material's `color`. The dashes take [2.4, 1.3, 0.3], and the helix takes [2, 2, 2] over its teal to violet points. Bloom spreads the gold, and the violet top of the helix glows.

The pictures were judged on a Mac's GPU in Chrome for Testing. They were the demo's references on WebGPU, compatibility mode and WebGL2, and the docs picture at 1,600 pixels wide.

## Decision

The inputs in the table's first two rows take components from 0 to 65504. An unlit material shares `color` with the lit ones, so the material's kind picks the range.

`mostOf` in `resources.ts` gives the range of each material color. Creation, `set`, `setUniform` and an animation's track all read it. It names the unlit shadings that take a user color: unlit, unlit with a map, sprite (which points use too) and unlit line. Hex strings and numbers keep their meaning and reach 1 at most.

`emissive` takes a color above 1, beside `emissiveIntensity`, while a light's color stops at 1. The reasons:

- The owner's request named emissive among the colors that are light, and the owner approved that list.
- An emissive color is light that the surface gives off, as an unlit color is. A value that an unlit material, the fog or the background shares then goes in as it is.
- three.js's emissive `Color` takes any value, so ported code keeps its numbers.

A light's color stops at 1 for the reason under Rule. So that a reader still finds one clear way (design principle 10), the docs name one way for a glow. The hue goes in `emissive`, from 0 to 1, and the strength in `emissiveIntensity`. glTF splits it the same way, with `emissiveFactor` and `KHR_materials_emissive_strength`.

In a scene in real units, the nits go in `emissiveIntensity`. `docs/concepts/color-management.md` and `docs/api/materials.md` say so. The shaders work out the product of `emissive` and `emissiveIntensity` in 32 bits on every path.

The WebGL2 build splits each struct into plain values. The shader crate's build test fails on a local, parameter or result of a struct type in a built GLSL shader. So emissive light does not stop at 65504, and `docs/concepts/lighting.md` names it as the way to white above EV100 15.7.

The development warning for a light map strength outside half precision's range predates this record. It rested on the same struct fault, so the split made it untrue, and it is gone.

`specularColor` follows `KHR_materials_specular`: any number from 0 to the largest 32-bit float. Creation, `set`, `setUniform` and a track take the same range.

A `vec3f` uniform takes a hex color, or an array of any three numbers that stay finite as 32-bit floats, negative ones included. A uniform need not be a color, such as a direction of [-1, 0.5, 0]. Its shader decides what the numbers mean, so neither the range nor the exposure applies. The E1204 for a value that is neither form gives no range.

The approval names "a scene pass's `clearColor`" and "unlit". A reflection pass's `clearColor` takes the same range, and so do sprites, points and unlit lines. The same rule covers them: they are light that reaches the camera or that a surface gives off. On 2026-12-21 the owner kept these four kinds in that range. <!-- outside date -->

E1204's message gives the range of the input that threw, also for a hex string or a name. The error's fix tells the reader to take the range from the message.

Rejected:

- **An intensity beside each color**, such as `fogIntensity`. It adds an option for each call, and the linear components already say the same.
- **Every color above 1.** A wrong reflectance, such as a color given from 0 to 255, would then draw a white scene instead of throwing E1204.
- **No upper limit.** Some devices turn a value above the largest half float into infinity. A scene would then look right on one device and black on another.
- **Clamping to the range.** The call would hide a wrong value, and the other color inputs throw.
- **A list of the lit shadings**, with every code from the first custom one up counted as lit. A custom material whose WGSL reads object ids sets the shading code's highest bit, which makes the code negative in JavaScript. Its base color would then take 65504.
- **The range of a light for a `vec3f` uniform's array.** The approved API leaves custom uniforms as they are, and a uniform that is no color would then throw.
- **`specularColor` held to 1.** glTF allows more, and a file that gives more would lose the brighter highlight that its author asked for.
- **The largest 32-bit float as the bound.** A number a little past it rounds to it, so a check against it refused 3.4028235e38, the largest float as Rust and numpy print it.
- **`Math.fround` in each check.** It gives the same answer as a comparison with the limit, but it is a call for each number, which per-frame code avoids.
- **A depth bias's constant refused at the 32-bit whole numbers in the development check.** A release build would still turn a large pull into a push.

## Day-cycle fog

The day cycle (`timeOfDay`) scales its fog's color down until its brightest channel is 1 (`holdFogPeak` in `time-of-day.ts`). Fog takes colors to 65504, so the fog's range gives the scale no reason. Without the scale, the fog near sunset would match the horizon, as the module means it to.

But the change would alter the look of every scene that uses the day cycle, and their pictures. On 2026-12-21 the owner decided that the day cycle keeps the scale, so its fog's brightest channel stays at 1. <!-- outside date -->

## Consequences

- `writeLinearColor` and `linearColor` in `packages/engine/src/scene/color.ts` take the largest component, 1 unless the caller gives another. A component that is not a number throws E1204 in every color check, as NaN does.
- `F32_LIMIT` in `packages/engine/src/math/hex.ts` sets no other upper limit. It is the largest number that rounds to a finite 32-bit float, a little past the largest float. So 3.4028235e38 passes, which is how Rust and numpy print the largest float, and so does C's `FLT_MAX` of 3.40282347e38. Only a larger number reaches the GPU as infinity, since the material rows and the track values are 32-bit.
- The raycasts, the post-processing values, the custom uniforms and a compute pass's values take the same limit, through comparisons or `fitsF32`. The color grading tables' reader tests the same with `Math.fround`. It loads on first use, and an import of the limit would split the limit's module out of the start's code.
- `writeHexColor` reads the hex form of a `vec3f` uniform.
- The lighting report counts a custom material whose WGSL reads object ids as custom. It reads the shading code without its sign.
- E1204's message states the range of the input that threw.
- A development build checks every material number at creation, in `set` and in `setUniform`, with one rule. That covers each number of a pair, a transform or a scale, the depth bias and a custom material's `swayDistance`. A number that is not finite, such as NaN or infinity, throws E1203, as in the rest of the engine. A finite number outside its range throws E1108.
- A custom material's WGSL uniforms are the exception. Their own check runs in every build. It throws E1216 for a value of another type. It also throws E1216 for a number that does not stay finite as a 32-bit float, such as 1e39 or infinity.
- The E1216 message for a float uniform names the range that stays finite as a 32-bit float, about 3.4e38 on either side.
- A custom effect's and a custom pass's uniforms take the same rule in development builds. A compute pass's values take it in every build, with E1220.
- A number that takes 0 or more, such as `emissiveIntensity` or `swayDistance`, stops at the largest 32-bit float. So do `ior` and `iridescenceIor`, which take 1 or more. Each thickness of `iridescenceThicknessRange` and a finite `attenuationDistance` stop there too.
- Every other number stays within that float on either side. These are `anisotropyRotation`, each number of a scale or a texture transform, the light map's offset and repeat, and the depth bias. A decal's `angleFade` takes 0 to π, and its E1108 names that range.
- The core takes the depth bias's constant as a 32-bit whole number, as WebGPU's bias does, and negates it for reversed depth. The negation saturates (`DepthBias::from_polygon_offset`). So a constant past the 32-bit whole numbers stops at their end, and a pull toward the camera of any size stays a pull.
- A track holds each number to its range. One table (`ONE_NUMBERS` in `resources.ts`) gives the core's parameter and both ends of the range. So each number of a track takes one lookup in each frame.
- A release build leaves these number checks out, as it leaves out the older material number checks. Such a number then reaches the GPU as it is. The color checks are different: they run in every build, in the conversion that each call makes. So a color outside its range throws E1204 in a release build too.
- The light map's strength times the bake's scale can pass the largest 32-bit float in the material row. A texel of 0 times that infinity is NaN. A negative texel, which a filter can leave where the least radiance is off, gives negative infinity.
- The ambient light limits its irradiance on both sides, at full and at half precision, before the diffuse color multiplies it. That is `limit_hdr`, then a `max` with minus the limit (`indirect_diffuse` in `lighting.wgsl` and `half.wgsl`). It takes infinity to 65,472, negative infinity to -65,472 and a NaN to 0, and keeps each value between. So such a product draws at the limit, or black for a NaN.
- The lower side adds one `max` a pixel. A value within the limit keeps its bits, so no picture moves. The bright-colors and light-map regression pictures pass on a Mac's GPU and on SwiftShader.
- So do the 20 half-precision copies, 7 tests on each of their tiers, on a Mac's GPU and on SwiftShader. On SwiftShader, WebGPU draws them at full precision, since that GPU has no `shader-f16`.
- A property track holds an `emissive` or unlit `color` to its range, `specularColor` to the largest 32-bit float, and a reflectance or light color to 1.
- The inspector's color fields show the nearest hex color of a color above 1.
- `docs/concepts/color-management.md` holds the table of ranges that the API pages link to. In a scene in real units, `docs/concepts/lighting.md` gives the EV100 above which 65504 no longer reaches white.
