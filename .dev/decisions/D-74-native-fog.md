# D-74: Native fog

Status: decided. Built: fog by straight-line distance with three curves, height fog and the sun glow. Task: M2-E8.

Summary: Fog by each point's straight-line distance from the camera, so it stays still as the camera turns, with three curves: exponential by default, and three.js's exponential squared and linear, which the port maps `FogExp2` and `Fog` onto. Height fog integrates an exponential density exactly along each ray, and a sun glow scatters the main directional light. It is a branch on the frame's values, with no new shader build, in the fog's 48 bytes.

## Question

three.js's fog is linear or exponential squared, by depth along the camera's view. [D-52](D-52-intent-parity.md) asks for the best technique by default, with three.js's look reached through the port. Decision 13 of [D-53](D-53-technique-defaults.md) names the target: one fog with radial distance, height and sun light, and a curve setting. How is it measured, how does height enter, where does the sun's light come from, and what does it cost?

## Rule

- A point keeps its fog as the camera turns. Fog at the screen's edges must not shift.
- A port of three.js's `Fog` and `FogExp2` keeps their curves and numbers.
- The fog mixes in linear color before the tone curve, as three.js's `WebGPURenderer` does.
- A scene without fog pays nothing, and the fog adds no shader build ([D-56](D-56-first-use-shader-files.md)).
- The frame's values keep their size, and every block stays laid out alike on every GPU path ([implementation notes](../implementation-notes.md#safaris-webgl2-path)).

## How other engines do it

| Engine | Distance | Height fog | Sun light |
| --- | --- | --- | --- |
| three.js | Depth along the view, per vertex | None | None |
| Unity URP, PlayCanvas | Depth along the view | None | None |
| Bevy | Straight-line distance | None in its distance fog | Each directional light, shadowed |
| Godot | Straight-line distance | Density at the surface point, joined with `max` | Fixed power of 8, unshadowed |
| Filament | Straight-line distance | Exact integral along the ray | Power that a setting gives, unshadowed |
| HDRP, Wicked | Straight-line distance | Exact integral along the ray | Not compared |

Depth along the view gives the same fog to every point on a plane that faces the camera. A point at the screen's edge lies farther away than its depth, so it takes too little fog. When the camera turns, the point's depth changes and its fog changes with it. Bevy's source says the same: the straight-line distance "remains consistent with camera rotation".

## Decision

### Distance

Fog measures each point's straight-line distance from the camera. The shaders already work in positions relative to the camera, so the distance is the length of that position: one square root per pixel. The fog needs no view direction, so the frame's values hold none.

### Curves

`curve` takes `'exponential'`, the default, `'exp2'` or `'linear'`:

- Exponential: 1 - exp(-density × d). Light through an even haze dims so, and Godot uses it by default.
- Exponential squared: 1 - exp(-(density × d)²), three.js's `FogExp2`.
- Linear: three.js's `Fog`, with its smooth step from `near` to `far`, not a straight ramp.

The port maps `Fog(color, near, far)` to the linear curve and `FogExp2(color, density)` to the exp2 curve, with the same numbers. The density's default is 0.01, Godot's: exponential fog then hides about two thirds of an object 100 units away. three.js's `FogExp2` default of 0.00025 is too thin to see in most scenes, and a port passes its own density.

### Height

The fog's density falls with height: density × exp(-falloff × (y - height)). The shaders integrate it exactly along each view ray, as Filament, HDRP and Wicked do. Take a ray from the camera at height y₀ that rises by r over a distance d. The fog it crosses equals that of a path through fog at the base density, of length

d × exp(-falloff × (y₀ - height)) × (1 - exp(-falloff × r)) / (falloff × r).

The first factor depends only on the camera, so the core computes it once a frame, for each view's camera. The shaders compute the second. The curve then takes this path in place of the distance, so height works with every curve. Without a falloff the path is the distance, and a branch on the frame's values skips the height terms.

Godot evaluates the density at the surface point and joins it to the distance fog with `max`. That gives a mountain top seen across a foggy valley no fog at all. The integral gives it the fog of the valley that the ray crosses.

Near r = 0 the formula divides 0 by 0, and in 32-bit floats it loses digits to cancellation below a product of about 0.01. There the shaders take the first three terms of its series, 1 - x/2 + x²/6, whose first missing term is under 1e-9. Each exponent is limited to 40, so each term stays finite and so does their product, which an exponent of 80 or more would not.

### Sun light

`sunGlow` scatters the main directional light toward the camera: the fog's color toward a point becomes

fog color + sun color × sunGlow × max(dot(view direction, direction toward the sun), 0)^sunGlowExponent.

The frame's values already hold the main directional light's direction and exposed color, which the lit shaders read. So the glow needs no new data: it follows the light, its intensity and the exposure. The glow mixes by the fog's factor, so it grows with the fog in front of a point, as Filament's in-scattering does. It is off by default, as in Godot, Bevy and Filament, because it is a look that a scene chooses. The exponent's default is 8, Godot's fixed value. Bevy darkens the glow with the sun's shadow map. That would need the shadow lookup in unlit shaders, sprites and lines, so null3D's glow, like Godot's and Filament's, is not shadowed.

### Reflections

A reflection's view draws positions relative to the scene's camera, so their distance from the origin is not the way that the light takes. The light goes from the object to the mirror, and from there to the camera. The mirror's own surface takes the fog between the camera and the mirror. So the reflection takes only the fog behind the mirror, and the two together hide what the whole way hides.

The shaders find where the view meets the mirror from the place of the camera's mirror image: the mirror stands halfway between the two. For exponential fog the second part of the way has a factor of its own. The other two curves need the way before the mirror too, because their factors do not multiply. The sky's air starts at the mirror in the same way. A view without a mirror pays up to three comparisons a pixel: one for the fog's factor, one for its color and one for the sky's air.

A background made from a picture has no place in the world, so all of it takes the fog of the far plane's distance along the horizon. A reflection cannot use that one direction, because a level line never meets a level mirror. Each pixel's own direction gives the part of the distance up to the mirror, and the picture takes the rest.

### Where the fog mixes

The fog mixes into each fragment's exposed linear color, before the tone curve. three.js's `WebGPURenderer` does the same, and so does its `WebGLRenderer` when it draws into a half-float target. Only `WebGLRenderer`'s default 8-bit canvas mixes after the sRGB encoding. The mapping note says where three.js mixes after encoding.

### The frame's values

The fog keeps 64 bytes. The first vector holds the color and the density. The second holds near, far, the falloff and the camera's density share. Then come the glow, its exponent, the background's share and the curve. The last vector holds the place of the camera's mirror image in a reflection's view, and zeros elsewhere. Three `vec4f` and four scalars between them lay out alike in WGSL, in GLSL's std140 and by ANGLE's Metal rules, so no block moves.

### Cost

The fog is a branch on the frame's values in the mesh templates, as ambient occlusion's reading and color grading are ([D-56](D-56-first-use-shader-files.md)). A permutation bit would double each mesh template's builds for a few lines of code.

`bun run build:check-size` measured the growth against main at 32f387b8, after Brotli:

| Files | Without the fog | With the fog | Growth |
| --- | --- | --- | --- |
| The 4 WGSL start files | 22,778 to 24,182 bytes | 22,970 to 24,348 bytes | +0.7% to +0.8%, +157 to +195 bytes |
| The 8 GLSL start files | 21,181 to 22,181 bytes | 21,330 to 22,326 bytes | +0.6% to +0.9%, +128 to +195 bytes |
| The 8 GLSL morph files, which load on first use | 17,964 to 19,874 bytes | 18,116 to 20,059 bytes | +0.7% to +1.1%, +126 to +203 bytes |
| The 12 skin files, which load on first use | 18,553 to 21,925 bytes | 18,741 to 22,078 bytes | +0.5% to +1.2%, +107 to +226 bytes |
| The 6 line files, which load on first use | 6,361 to 8,383 bytes | 6,513 to 8,525 bytes | +1.4% to +2.6%, +121 to +188 bytes |
| The 6 sprite files, which load on first use | 3,504 to 5,245 bytes | 3,693 to 5,400 bytes | +2.7% to +5.4%, +140 to +189 bytes |
| The 6 files of the engine's own test template, which only test pages load | 1,696 to 4,186 bytes | 1,720 to 4,203 bytes | +0.2% to +1.4%, +5 to +26 bytes |
| The core, `null3d_bg.wasm` | 287,258 and 287,711 bytes | 287,491 and 288,329 bytes | +0.1% and +0.2% |

The fog's code is in every fragment shader of the mesh, line and sprite templates, so each build carries it. The small line and sprite files grow the most in percent. The fog adds no build, so the count of pipelines stays the same.

Uncompressed, the largest file is the GLSL skin file with tone mapping, half floats and draw indices. It is 548.5 KB, 35.7% of its 1536 KB limit. Shader files store each repeated paragraph once and join them at load (M2-J5). Without that sharing, the fog would take this file over its limit by up to 8.1 KB.

naga writes each name once per program, and it lengthens names that clash between modules. So the fog keeps its text short with no cost per pixel:

- The material's `fog: false` check and the zero-factor check are two early returns. naga writes an `||` in GLSL as a local variable and an if-else.
- The height terms' limits are constants inside `fog_height_ratio`, which naga writes as numbers.
- The mesh template mixes with `mix`, without a call to `apply_fog`.
- The fog's off curve is `OFF`, and `fog_color` takes `light_direction` and `light_color`, so no name clashes with another module's.

naga's renames also reach custom materials. A library function's argument named `x` would make naga rename a custom surface function's own `x`, which the shader crate's material test catches. So `fog_height_ratio` calls its input `climb`.

Per pixel, the fog costs one square root and one `exp` for the curve, and a normalize and a `pow` for the glow. Height adds one more `exp` and a division, and fog that is the same at every height skips them with a branch on the frame's values. Exponential and exponential squared fog share one `exp`, and the curve picks its result with `select`. A scene without fog, or a material with `fog: false`, returns before any of it. That matches the estimate of about 15 operations and one `exp`.

## Data

Results in Chrome on a Mac's GPU and on SwiftShader, as CI draws. The runs measured a shader that gave each exponential curve its own `exp` and kept the path outside `fog_factor`. The current shader gives the same values within 32-bit rounding, and CI runs every one of these checks.

| Check | Result |
| --- | --- |
| `fog-turn.spec.ts`: a white box 29.75 units away in black exponential fog of density 0.03, with the camera turned by 0, 20 and 40 degrees | The box's brightest channel is 171 on WebGPU and 172 in compatibility mode and on WebGL2, at every turn. Fog by depth along the view would give about 189 at 40 degrees, where the depth is 22.8 |
| The shader library test, which checks the fog's functions against references in 64-bit floats | Passes on all three tiers |
| Image tests `fog-linear`, `fog-exp2`, `fog-exponential`, `fog-height`, `fog-sun` and `lines-lit`, all three tiers | 18 of 18 pass on each reference set |
| `fog-linear` and `fog-exp2` against three.js's `Fog` and `FogExp2`, by three.js's own rule | 6 of 6 pass on a Mac's GPU, with at most 0.003% of the pixels different, and 6 of 6 on SwiftShader, with at most 0.016% |
| S4 against three.js, whose town fades into linear fog at a wide angle | 2.9% to 3.3% of the pixels differ, at the far corners. The parity checks leave S4 out on every tier, with the fog as one reason |
| S4's image test | Fog by straight-line distance changes 2.2% of the pixels against fog by depth, at the corners, on every tier |

The fog scenes' narrow view keeps the straight-line distance within a few percent of the depth. So the two engines' fog differs by less than three.js's threshold at each pixel. A wide view, such as S4's, shows the difference at its corners. That difference is the reason for fog by straight-line distance: three.js's fog there moves as the camera turns.

## Options

| Option | Turns with the camera | Height | Cost |
| --- | --- | --- | --- |
| A: three.js's fog by depth along the view | Shifts at the edges | None | One dot product |
| B: straight-line distance, height from the density at the point (Godot) | Still | Wrong across valleys | As C, without the ray term |
| C: straight-line distance, exact height integral, sun glow (Filament) | Still | Exact | One more `exp` with height |
| D: a full-screen fog pass after the opaque pass (Filament's option) | Still | Exact | A pass over every pixel, and transparent objects need their own fog anyway |

Option C.

## Consequences

- `scene.setFog` takes `{ color, curve, density, near, far, height, heightFalloff, sunGlow, sunGlowExponent }`. A call that passes a `type` option throws E1108, which names `curve`.
- `null3d::fog` in the shader library has `EXPONENTIAL`, `fog_exponential`, `fog_height_ratio` and `fog_color`, and no `fog_depth`. The `Fog` struct holds the fields of the frame's values above.
- The image tests `fog-linear`, `fog-exp2`, `lines-lit` and S4 draw linear fog by straight-line distance. Their parity with three.js is a sanity comparison.
- The image tests `fog-exponential`, `fog-height` and `fog-sun` draw the other curve, the height and the glow. The browser test `fog-turn.spec.ts` checks that a box keeps its fogged color as the camera turns.
- Docs: `api/environment` (fog), `concepts/environment` (fog), the shader library. Mapping entries `Fog` and `FogExp2`.
