# D-547: Area lights' rough diffuse rule and a light reference for later bounces

Status: decided and built.

Summary: Rectangle and tube lights now use the sun's rough diffuse rule, averaged over the light. Their diffuse light also leaves out the share that the specular layer reflects. A test-only path tracer follows light through every bounce in two box rooms under an even sky. Against it, the engine's live probe grid and screen-space bounce light at High reach 77.5% of the white room's total light on WebGPU and WebGL2, and 74.5% in compatibility mode without the screen bounce. The tracer records the remaining gap as the later light that the one-bounce grid does not hold.

## Question

A rough wall looks flat under the sun and lamps, but rough surfaces under rectangle and tube lights kept Lambert's law. Their diffuse light also kept the share that their shine reflects. How should area lights take the rough diffuse rule, and what reference shows the light that the probe grid loses after its first bounce?

## Rule

- One look on WebGPU, compatibility mode and WebGL2.
- Rough diffuse light keeps its energy, as D-516's rule does for direct lights.
- Area lights keep their existing tables, bindings, download size and preset cap.
- The reference runs in the tests only, uses the engine's Lambertian rule for ambient light, the probe grid and screen-space bounce, and costs no page anything.

## Area lights' rough diffuse light

The diffuse lobe of a rectangle or tube light is the clamped cosine integrated over the light (D-145). The engine now averages the rough diffuse factor over the light, weighted by the light's own cosine and the surface's. `area_rough_shape` in `area_lights.wgsl` samples the rectangle at four Gauss points. A small light therefore gives the directional rule for its direction. A wide light blends the directions it covers.

The tube light shades as the rectangle through its axis, so it takes the same rule without other code. The diffuse term also multiplies by `saturate(1 - fresnel)`, where `fresnel` is the LTC reflection weight. This takes away the share that the shine reflects, as direct light does. The average uses the rectangle's geometry; a textured light's image scales the diffuse result after the average, so its pattern does not reweight the four points.

### Data

The browser test `area-rough.spec.ts` draws a matte floor under one light, with roughness 0.05 or 1 and no shine. The table gives the ratio of the rough floor's mean linear light to the smooth floor's. Every path reads the same ratio to 0.001.

| Light and place | WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Rectangle, camera side | 1.312 | 1.312 | 1.312 |
| Rectangle, far side | 0.753 | 0.753 | 0.753 |
| Rectangle, wide overhead panel | 1.003 | 1.003 | 1.003 |
| Tube, camera side | 1.284 | 1.285 | 1.284 |
| Tube, far side | 0.888 | 0.888 | 0.888 |

How the data was produced: `tests/image/area-rough.spec.ts` on Chrome for Testing with a Mac's GPU. The floor is matte with `specularIntensity: 0`, so the ratio shows the diffuse rule alone.

The overhead ratio is one within 0.3%. The energy term therefore keeps a wide light's total light on a rough surface. The near and far rows show the falloff that a rough surface has under a small light.

The grazing shine test gives the floor a dielectric layer (`specularIntensity: 1`) and moves the camera low over it. The mean light with the shine is 0.463 of the matte floor's on all three paths at High. Removing the unreflected share raises that ratio to 1.002, so the pixel test fails when the share is not taken out.

### Decision

The four-point average of `rough_diffuse` over the rectangle. It needs no new table, binding or permutation. Only the area lights' builds pay for it: the new locals have names of their own, so the generated paragraphs of the other lit functions stay as they were and every shader file without the area-lights feature is unchanged. A tube inherits it through its rectangle.

## A light reference for later bounces

`tests/lib/light-reference.ts` is a slow path tracer for tests. It follows cosine-weighted Lambertian paths through a box room open at the top under an even sky. Each surface has one albedo. A path takes the light of the sky when it escapes, multiplied by each surface's albedo that it met. The tracer splits its result into the direct sky, the first bounce, the second bounce and three or more bounces. It runs up to 64 bounces and uses a fixed sequence, so its figures repeat.

The transport is Lambertian and does not call the rough diffuse factor or the unreflected share that the same file exports for the unit tests. The rooms are roughness 1 with no shine, and the engine's ambient, probe-grid and screen-space bounce light stay Lambertian on them, so the tracer matches the light those terms draw. It does not model direct lights, area lights, the rough diffuse rule or light lost to specular reflection.

Two rooms are defined. `WHITE_ROOM` has five surfaces of albedo 0.7. `COLOURED_ROOM` has a red wall at -X, a green wall at +X, and white floor and other walls. The sketch `room-bounce-sketch.ts` builds the same rooms with standard materials of `roughness: 1` and `specularIntensity: 0`. It sets a live probe grid at spacing 0.5 m with 128 bake rays and sets the live environment to an even white sky.

`tests/image/light-reference.spec.ts` compares the engine with the tracer. It turns the screen-space bounce light off and on with `bounceRays` 0 and 4. The probe grid alone approximates the direct sky and the first bounce. The screen-space bounce light samples the lit room, so it replaces part of the grid's bounce and adds light from the surfaces that the camera sees.

### Data

The white room's mean linear red light over five floor points, at 240 x 180 pixels and the High preset:

| Engine, WebGPU | Value | Reference | Gap |
| --- | --- | --- | --- |
| Probe grid alone | 0.358 | Direct plus first bounce 0.399 | 10.3% low |
| Probe grid and screen bounce | 0.373 | All bounces 0.481 | 22.5% low |

How the data was produced: `tests/image/light-reference.spec.ts` on a Mac's GPU; WebGL2 reads the same figures to 0.001. The reference uses 32,768 paths at each point. The later bounces beyond the first are 0.082 of the reference's 0.481, which is 17.0% of the total.

Compatibility mode keeps its 8-bit path while a probe grid is set. Its screen-space bounce light does not ask for HDR color there, so the grid alone draws and reaches 0.358 of the reference's 0.481, 25.5% low. The test checks that the bounce setting changes no pixel on that path.

The coloured room at the red and green sides of the floor, as linear red, green and blue:

| Point and engine | Grid alone | Grid and screen bounce | Reference first | Reference total |
| --- | --- | --- | --- | --- |
| Red side, WebGPU | 0.333, 0.284, 0.276 | 0.370, 0.276, 0.272 | 0.370, 0.326, 0.320 | 0.448, 0.353, 0.338 |
| Green side, WebGPU | 0.297, 0.337, 0.291 | 0.289, 0.374, 0.290 | 0.325, 0.369, 0.323 | 0.354, 0.448, 0.345 |

How the data was produced: the same run, at 32,768 paths at each point. WebGL2 reads the same figures to 0.001.

### What the engine closes

The screen's light adds the later coloured bounce visibly. At the red side it raises red by 0.037, and at the green side it raises green by 0.037. In the white room it adds 0.015 on average, more near the walls than at the middle. The tracer caught that the grid alone stops after one bounce, and that the screen's light reaches only the surfaces the camera sees. The gap between the engine and the reference stays in D-547's figures for the baked-later-bounces work.

### What stays out

- **Creek and Island** are not traced here. Their surfaces use shader-driven materials, terrain layers, water and foliage that the CPU tracer cannot read from scene data. A tracer there needs a per-scene reader for those materials. The two rooms isolate the same later-bounce term with the engine's rules.
- **Later bounces in the baked grid** belong with the probe bake's fixed-block layout (D-542). The grid holds one bounce, and the warm-corner fit assumes so. Adding bounces there needs the warm-corner fit changed in the same step so the light is not counted twice.
- **A per-pixel reference picture** is not made. The tracer reports floor values and bounce parts, which the test compares with the engine's pixels.

## Tests and fault probes

- Unit tests in `tests/lib/light-reference.test.ts` check the area rule's directional limit, its falloff, its wide-light energy and its zero-size light, and the tracer's bounce split and coloured walls.
- The Rust source test `area_lights_spread_by_the_rough_model_and_leave_the_shine_out` checks the shader uses `rough_diffuse` and the unreflected share.
- The browser test `area-rough.spec.ts` runs on WebGPU, compatibility mode and WebGL2 at High and Medium, and adds the grazing shine test at High on each path: 33 tests pass.
- The browser test `light-reference.spec.ts` checks the bounce adds the later light on WebGPU and WebGL2, the coloured walls' bounce, and that compatibility mode keeps the grid alone: 5 tests pass.
- The shader determinism shard, `NULL3D_SHADER_SHARD=determinism cargo nextest run -p null3d-shaders --test build --profile whole-shader-build`, passed its 1 test in 17.1 s.
- The GPU check at `de6b344ea9` against parent `e82c571038` passed: s4 medium 3.21 to 3.21 ms (+0.5%, same, noise 0.5%); s6 medium 7.87 to 8.05 ms (+2.2%, same, noise 2.2%); s4 high 5.16 to 5.19 ms (+1.1%, same, noise 0.4%); s6 high 11.22 to 11.13 ms (-0.3%, same, noise 1.1%). The benchmark scenes s4 and s6 have no area lights, so this check covers the lit shader's shared change and not the cost of four rough diffuse evaluations per area-light pixel.
- The gated cost spec `tests/image/area-cost.spec.ts` (`NULL3D_AREA_COST=1`) times four area lights on the effect cost page, `effect-cost.html?effect=area&count=4&scale=1`, at 1600 x 900 on WebGPU. Four rectangle lights add 5.887 ms GPU at High (lights off 2.531 to on 8.419 ms; 4 alternate rounds, load 7.3 to 6.1) and 2.798 ms at Medium (1.072 to 3.870 ms; load 6.1 to 13.1). High draws 4x MSAA and Medium draws FXAA. The tube rows did not get a quiet window in this pass; the same spec times them.
- The size check against `e82c571038` found no start file past its limit. The 57 first-use shader files named for area lights change by 27.5 KB after Brotli in total, up to 6.1% growth (`area-lights-and-lines-glsl-draw-index`). Every other shader file is unchanged. The start download is 268,890 of 279,552 bytes after Brotli, with 10,662 left.

Fault probes:

- Planted the old area light shading in `area_lights.wgsl`, without the rough shape and the unreflected share. After a build, the 15 tests `area-rough.spec.ts` held then (30 after both presets were added) failed, with the ratio 1.000 on every row. With the text restored, those 15 tests passed, and the 30-case specification passes on every path and preset.
- Planted `area_unreflected = vec3f(1.0)` in `area_lights.wgsl` and rebuilt. The three grazing shine tests failed with a shiny-to-matte ratio of 1.002 on WebGPU, compatibility mode and WebGL2, while the other 30 tests passed. Restoring the term passes all 33 tests.
- Planted `frame.rs`'s `bounce()` to return no pass. After a build, `light-reference.spec.ts` failed the four WebGPU and WebGL2 tests: the white room's bounce mean was 0.358, equal to the grid's, with a 25.6% gap. The compatibility mode test passed, because that path draws no screen bounce beside a grid.

## Pictures and parity

The four bench pictures of area lights move on every tier: `lights-rect`, `lights-rect-image`, `lights-tube` and `lights-rect-capped`. Their Mac references in `chrome-real-gpu` were drawn again. No pixel changes past the image threshold; the mean channel moves by 1.10 to 2.05 levels, which the reference check counts. The software set did not move: a `CI=1` run of the same 12 tests passed against the stored references. `demo-area-lights` and `demo-showroom` stayed within their references and passing pictures on all three tiers. The docs shots `concepts/lighting/area-lights` and `errors/E1431/area-lights-no-tables` were drawn again at 1600 x 900. The `api/lights/lights-kinds` shot joins four references in the website repository and is left to that composition.

`bun run parity -- --scene lights-rect` passes at 0.005% of pixels on WebGPU, compatibility mode and WebGL2, against 0.1% allowed and 0.008% between three.js's own renderers. The rough surfaces change by about one level across most of the floor, which stays under the per-pixel parity threshold.

## Consequences

- `docs/api/lights.md` and `docs/api/materials.md` state the rough diffuse rule and the unreflected share for area lights.
- `docs/guides/aaa-look.md` and its skill copy say that area lights shade rough surfaces as the sun does.
- The three.js mapping notes that a rough surface differs from `RectAreaLight`'s Lambert shade.
- `area_lights.wgsl` imports `rough_diffuse` from `null3d::lighting`.
- A scene with no area lights pays nothing. An area light's fragment cost grows by four rough diffuse evaluations.
