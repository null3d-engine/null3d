# D-545: Far sun shadows from a height map

Status: decided and built. Task: AAA technique, shadows past the last cascade.

Summary: A terrain's height map casts the sun's shadow past the last shadow cascade. Lit surfaces beyond the cascades trace the map toward the sun, and the volumetric fog's light step runs the same trace for each air cell, so far hills and mountains shade land and evening air. The map takes a layer of the light tables, and the trace code joins the sun's shadow shaders when a scene sets a map.

## Question

How do hills and mountains beyond the shadow cascades shade the land and the air, on every GPU path, without costing a scene that has no height map?

## Rule

- Land past the last cascade shows the sun's shadow of any hill or mountain in the terrain's height map.
- The shadow falls on lit surfaces that receive shadows, terrain and water included, and on the volumetric fog's air. Surfaces with `receiveShadows` off, the sky, reflections, the bounce light and the fog past the volumetric grid's reach keep their light, and the record says so.
- A scene without a height map draws as before and carries none of the trace code. A terrain gives its map by itself; a scene can give one with `scene.setHeightMap`, and clear it with `null`.
- The trace follows the sun and the ground with no cached map to rebuild or stale frame.

## Data

Each height-map sample is one texel in the corner of layer 3 of the light tables, uploaded as a half float in red, up to 256 samples a side. A terrain resolution above 256 blends down to 256. The layer is always part of the shared array, so the probes and the light images move from layer 3 to layer 4. The array starts at least 256 texels a side when a height map is set.

| Quality preset | `landShadowSteps` | Fog | Trace reach |
| --- | ---: | --- | --- |
| Low | 16 | none | about 1.6 times the ground's side along the sun's rays |
| Medium | 20 | 32 slices | the same |
| High | 24 | 64 slices | the same |
| Ultra | 32 | 96 slices | the same |

The trace starts half a height sample apart and grows each step so that the steps cover `1.6 * size` along the sun's rays from any point of the ground. The edge eases over 0.5 m, and a ray starts 0.5 m above the larger of its receiver and the height map, so a coarse terrain mesh does not shadow itself. The growth and the reach come from the map's size and resolution in the renderer; the step count comes from the quality setting.

The processor copy of the trace in [`land_shadow.rs`](../../crates/null3d-render/src/land_shadow.rs) has unit tests: a hill shades a valley floor at a 20-degree sun, flat ground stays lit, a low sun shades farther than a high one, a point outside the ground stays lit, the intensity scales the shade, a sun below the horizon leaves none, and every preset's step count covers the ground. `LightTables` has a unit test that the height map takes layer 3 and keeps its width.

### Tests and measurements

- `tests/image/far-hill-shadows.spec.ts` draws `tests/pages/sketches/far-hill-shadow-sketch.ts` on WebGPU and WebGL2. The terrain casts no shadow maps, so all shading comes from the height map. On the high camera, the central valley-floor squares with the hill fall to a median 1.2% of the same squares in the control scene with the hill and the far shadow off (max 1.5%), while the squares outside the shadow stay at 100%; removing the hill leaves the valley floor at 96% of the control. In the fog scene the low camera looks toward the hill, the cascade range is 10 m, and the air falls to a median 27% of the control (max 73% at the band's edge); removing the hill leaves it at 99.9%. Thresholds are median below 0.2 and max below 0.5 on the floor, median below 0.4 and max below 0.85 in the fog, and the lit checks above 0.9 and 0.8.
- Fault probe 1 planted the old terrain behaviour, with `createTerrain` giving the scene no height map: all 4 browser tests failed, with every shade ratio at 1. Fault probe 2 kept the map but set its intensity to 0: all 4 failed at ratio 1. A run with the cascade range left at 80 m and terrain casters off passed the surface tests and failed the fog test, because the near air inside the cascades is lit by the cascade maps.
- The determinism shard (`NULL3D_SHADER_COMPILER=1 NULL3D_SHADER_SHARD=determinism cargo test -p null3d-shaders --test build`) passed, 67 tests, in 23.75 s.
- The Rust tests pass: 6 in `land_shadow` and 13 in `light_tables`. The focused TS tests of scene, terrain, presets, runner and sun join pass, and all 44 TypeScript projects typecheck.
- `bun run build:check-size` passed. `bun run limits` reported the largest start at 268,678 of 279,552 bytes after Brotli, 10,874 left. The core wasm sizes are unchanged; the shader modules grew only in the join and fog files and in the base shared shadow library.
- GPU check at the branch base: `GPU-Checked: e82c571038..e82c571038 with uncommitted changes passed: s4 medium 3.19 to 3.21 ms (+0.2%, same, noise 0.4%); s6 medium 7.95 to 8.14 ms (+2.2%, same, noise 0.3%); s4 high 5.13 to 2.71 ms (-16.8%, same, noise 17.4%); s6 high 11.16 to 11.03 ms (-2.1%, same, noise 1.0%)`. Both measured scenes have no terrain height map, so this checks the cost of the always-present 64-byte `SunLand` block and the larger shared shadow struct; a scene with a map pays the trace reads beyond the last cascade and in the fog cells.

## Decision

- The trace runs in the fragment stage of lit receivers and in the fog's light step, from a height map in the light tables' layer 3. A cached sun-space shadow map was rejected: it needs a new pass and pipeline on both render paths, a rebuild when the sun or map changes, and a second texture for its result. The trace reads the height layer only in pixels past the last cascade and in the fog's grid cells, so near pixels pay nothing, and the map needs no extra pass or pipeline kind.
- The height map is uploaded once when set, as half floats in red. `LightTables::set_height` converts and keeps it in engine memory, and a GPU loss uploads it again. The height value in a half float keeps 11 bits of precision, which is about 0.1 m at 200 m and 0.5 m at 1,000 m; the 0.5 m edge bias covers it. A 32-bit map layer would need another format and a wider copy path for no visible gain at the distances the shadow covers.
- The shadow starts past the last cascade and fades in over the last cascade's fade band, matching the cascade fade. Within the cascades the shadow maps keep their finer detail. A surface past the last cascade gets the trace's shadow; a ray outside the ground stays lit.
- The map is not limited to the height map's real extent in `sun_shadow` when `castShadows` is false: with no cascades the trace does nothing, so the feature supplements the sun's cascades rather than replacing them. A scene that wants it must have a shadow-casting directional light.
- Terrain gives its height map to the scene in `createTerrain` by default, with `farShadows: false` to opt out. `destroy()` clears it. One map per scene: a later `scene.setHeightMap` replaces an earlier one, and a terrain destroy clears whichever map is set. A scene that layers two terrains sets the larger map itself and passes `farShadows: false` to the ground.
- The trace code joins the shaders through the existing sun join (`sun_join.wgsl`), because the height map and clouds share the shadow settings extension and the same materials. A scene with a height map loads the join file at its first `setHeightMap` call, even with no soft edges or cloud shadows. `land_shadow_*` functions join as their own names, and the base `SunLand` struct is in the shared shadow library so every shader layout matches the extended `ShadowSettings`.
- The fog's light step reads the trace directly in its base build, so mountain shadows show in the volumetric grid on Medium and above. Low draws no volumetric fog.
- Left out, and why:
  - The sky background has no frame group, so it cannot read the height layer. Its lighting is not shadowed by land.
  - The volumetric fog's apply step adds sun light past the grid's reach without shadows, and its own bind group has no frame group. That last stretch, beyond the volumetric grid's distance, keeps the sun. Extending the grid or giving the apply step a frame group would change the fog's bindings for every scene.
  - The non-volumetric fog's sun glow (`fog_color_along`) and the sky's sun glow are view-wide analytical terms; they have no place to look up a height map without a frame binding.
  - The sky's light, the environment map, the live bounce and the reflection probes are view-wide or screen-space values. A mountain shadow on the sky's diffuse light is a local effect, not a mean; a height-map shadow on the sky would need a spatial lookup that none of their inputs hold.
  - Surfaces with `receiveShadows: false` that use the cloud-only shadow build keep the clouds' shade and skip the height-map trace, since they receive no shadow from objects or terrain.
  - The terrain's own wall and mesh shadows inside the cascades are unchanged. The height map is a coarse grid and would add artifacts near the camera where the cascades already have the detail.
- A scene without a height map pays a 64-byte `SunLand` block in its shadow settings, empty, and a tiny struct declaration in the shared shadow library. The shaders keep their bytes otherwise. The trace functions are in the sun join file and `fog_light` only, both loaded on first use.

## Consequences

- `scene.setHeightMap` and `HeightMapOptions` are public, documented in [The environment](../../docs/api/environment.md#shadows-from-a-height-map), and added to the API snapshot.
- `landShadowSteps` and `farShadows` are public options, with the quality preset table and terrain reference updated.
- [Shadows](../../docs/concepts/shadows.md#shadows-from-a-height-map) explains the rule and its limits; [The AAA look](../../docs/guides/aaa-look.md) lists the built techniques and removes the missing row for shadows past the last cascade.
- The `GPU-Checked`, `Docs-Checked`, `Skills-Checked`, `Limits-Checked` and `Screenshots-Checked` trailers record the checks that guard the shader, docs, skills, limits and pictures. No documentation or demo picture moves: the new browser test is not a reference picture.
