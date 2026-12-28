# D-548: Tinted shadows from colored glass and thin cloth

Status: decided and built. Task: #931.

Summary: a standard or custom material's new `shadowTransmission` linear color tints the shadow it casts, through sun cascades and lamp tiles on WebGPU, compatibility mode and WebGL2. One extra `vec4f` in the material row and an optional second shadow pass draw the transmitted color into a map at the opaque copy's texture binding, since the mapped standard shader already uses the device's sixteen sampled textures. Screen-space reflections take a frame off while tinted shadows draw, as they read that binding.

## Question

Light through stained glass, a colored filter or thin cloth keeps its color, so the shadow it casts takes that color. What is the smallest path that carries a transmitted color from a shadow caster to the receivers of sun cascades and point and spot light tiles, on every GPU path, inside the device's sampled texture and start budget, with no tint pass or tint map for scenes whose live materials have no tint color?

## Rule

- A material without `shadowTransmission` casts the gray shadow that it casts today, and a scene whose live materials have no tint color draws no tint pass and holds no tint map; its shadow sampling stays scalar, with a small fixed branch cost measured below.
- A color tints each channel of the direct light that the shadow hides: `lit + (1 - lit) * tint`, with `lit` the shadow's visibility. Black leaves the shadow unchanged.
- The material's `thickness`, `attenuationColor` and `attenuationDistance` absorb part of the transmitted color by Beer's law, as for transmission.
- Sun cascades and the shadow atlas's tiles carry the tint on WebGPU, compatibility mode and WebGL2, including the Low preset's cascades and its spot-light tiles.
- A decal takes no `shadowTransmission` color and never turns the tint pass on, since a decal casts no shadow.
- Every added sampled texture binding is forbidden: WebGPU guarantees 16 sampled textures a fragment stage, and a mapped standard material uses all 16 (eight in the frame group and eight maps).

## Data

| Measure | Before | After |
| --- | --- | --- |
| Material row (`MATERIAL_BYTES`) | 608 bytes, 38 `vec4f` | 624 bytes, 39 `vec4f` |
| Sampled textures in a mapped standard fragment shader | 16 | 16 (the tint map shares frame binding 15) |
| Shadow tint map (only while a tint color is live) | none | `RGBA8_UNORM`, `cascades + tiles` layers at up to 1,024 texels a side; at Ultra's worst 28 layers that is 112 MiB; at Low, two cascades and no tiles is 8 MiB, and with up to four tiles it is 12 to 24 MiB |
| Shaders compiled | all variants | all variants plus the three `shadow_tint` caster templates (93,394 builds, 44,108 sun-shadow shaders) |
| Pages start download (pipelined, WebGPU, Brotli) | 279,552-byte budget | 271,611 bytes, 7,941 left |
| Core wasm after Brotli (WebGPU / WebGL2) | 535 KB / 528 KB budgets | 529.6 KB / 522.3 KB threaded, 529.0 KB / 521.0 KB single |
| Size check against main's head | passes | passes; the new `shaders-*-shadow-tint*.js` files load on first use and need no trailer |
| Tint pass cost against no tint (GPU and CPU) | none | Measured on the source tree committed as `264b2acb47` on a quiet Mac with an Apple GPU, the 40-caster sun-shadow stress page of `tests/image/colored-shadow-cost.spec.ts` measured GPU time on WebGPU High 5.06 to 5.85 ms (+0.79 ms), Medium 2.22 to 2.80 ms (+0.59 ms) and Low 2.18 to 2.73 ms (+0.55 ms), and WebGL2 Low 2.80 to 3.82 ms (+1.03 ms). CPU own work on those WebGPU runs changed by under 0.02 ms (High 0.19 to 0.18, Medium 0.29 to 0.27, Low 0.25 to 0.25). WebGL2 Medium and High were not judged: their sides crossed GPU clock states (Medium 12.16 and 7.71 ms, High 11.35 and 8.56 ms). Other devices are not measured. |
| GPU check against `e82c571038` (4 rounds) | none | `passed`: s4 medium 3.26 to 3.39 ms (+3.6%, same, noise 0.3%); s6 medium 8.09 to 8.50 ms (+5.1%, same, noise 1.8%); s4 high 5.34 to 5.67 ms (+6.9%, same, noise 1.9%); s6 high 11.28 to 11.23 ms (+0.4%, same, noise 1.6%). No run was dropped and the CPU rows were same. An earlier 3-round run had s4 high noise 28% and CPU own-work +48.3%; the quiet rerun replaced it. |

How the data was produced: `bun run shaders` (93,394 builds in 115 entries), `cargo test -p null3d-render --lib` (900 tests), `bun tools/build-wasm.ts` and `bun tools/limits.ts`, with the size check against main's head for the growth recorded in the pull request. The GPU check ran `bun bench/gpu-check.ts --measure --base ~/.cache/null3d/gpu-check-baselines/e82c571038 --runs 4` on a quiet Mac against the `264b2acb47` code head; the tool reported no dropped run and the CPU rows same. The earlier 3-round run's s4 own-work rise did not repeat (+48.3% then, -7.6% now) and was measurement noise, not new per-frame CPU work: the tint-off path adds only a flag check, a uniform compare and, when the tint changes, one changed row write. The tint map's size is computed from `shadows::TINT_TARGETS` and the preset's cascade and tile counts. The tint cost comes from `tests/image/colored-shadow-cost.spec.ts` (`NULL3D_COLORED_SHADOW_COST=1`), which times a grid of casters with no tint and red tint in turns on WebGPU and WebGL2 at High, Medium and Low; the GPU check comes from `bun bench:gpu-check --measure` against the `e82c571038` baseline.

## Look

The new browser spec `tests/image/colored-shadows.spec.ts` measures the floor's linear light at the pane's shadow against the open floor, with and without the pane, on WebGPU, compatibility mode and WebGL2. For red, green and blue glass, the per-channel direct light in the shadow equals the material's linear `shadowTransmission`; an opaque pane leaves equal channels, a black value equals the omitted option, a `diffuseTransmission` cloth carries its tint, a volume whose thickness equals its attenuation distance equals its `attenuationColor`, twice the thickness over one distance equals its square, and point and spot lights carry the tint too. The Low preset passes the same red channel check from its sun cascades and from a spot light's tile. Fault probes: making the tint return no color fails the red-glass channel checks, writing black for every caster fails the red, green and blue checks, and the old layout that replaced every unmasked caster's material id with one shared id failed them too before it was fixed. The shader determinism shard passes.

## Decision

Each standard or custom material takes a `shadowTransmission` color, stored as three linear floats at the start of a new 39th `vec4f` of the material row (`param::SHADOW_TRANSMISSION`), with zero as the default. The tint pass draws casters with the same vertex and depth state as the depth pass, through three new `shadow_depth.wgsl` templates (`shadow_tint`, `shadow_tint_cutout`, `shadow_tint_cutout_map`) and a `TINT` bit for custom and instanced casters. Each cascade and tile writes its transmitted color (`through * exp(-(-log(attenuationColor) / attenuationDistance) * thickness)`) to its layer of one `RGBA8_UNORM` array with a transient depth target. The graph keeps the array only while a material has a tint color and a shadow light draws, and the builders make the layout again when that changes.

A decal material omits `shadowTransmission` from its values: a development build refuses it in the constructor, `set` and `setUniform`, and a production build ignores it, so a decal cannot turn the tint pass on.

The caster layout keeps each unmasked caster's material id while tints are on: its instance record names the material whose transmitted color the tint shader reads, where the depth pass alone uses one material id for every unmasked caster. A changed tint is consumed before the frame plans its shadows, so a held cascade or tile draws the new color in the same frame rather than one frame late. Changing the tint writes three floats into the row without allocating: the old and new colors are compared in place before the copy.

The always-compiled `SHADOW_TINT` sampling branch was kept instead of a first-use shader join: it adds a small fixed cost to scenes without a tint color. On WebGPU the quiet check measured S4 and S6 at Medium and High higher by 3.6, 5.1, 6.9 and 0.4 per cent, all within the GPU check's allowance and noise (s4 medium, s6 medium, s4 high and s6 high, with noise 0.3, 1.8, 1.9 and 1.6 per cent).

The receiver side reuses frame binding 15, the copy of the opaque color that screen-space reflections and transmission read. The WGSL declaration moved to `null3d::opaque_copy`, so refraction, screen-space reflections and shadows share one declaration instead of colliding. The camera's opaque pass binds the tint map there when tints are on, and the `ShadowTiles` uniform's spare fourth filter value carries a tint-active flag: with the flag off, or for blended and weighted materials, shadow sampling stays scalar. A one-by-one blank array leaves the binding valid when no copy exists.

Rejected options:

- A colour attachment on the depth shadow pass: the cascades' map sizes and the atlas's tile sizes differ, and a pass can attach one size only.
- A new sampled texture binding: a mapped standard material uses all 16 sampled textures a WebGPU fragment stage guarantees. Recast to a 2D array or moved DFG table would change every lit shader. Reusing binding 15 changes only the shadow sampling code.
- Deriving the tint from `diffuseTransmission` alone: it describes light through the surface to its back, not the shadow a panel casts, and leaves no color for a glass pane.

## What is left out, and why

- **Transmission and parallax relief receivers, blended and weighted surfaces, decals, lines, the moment layer, subsurface and custom surfaces that write `s.sunlight` keep gray shadows.** Their frame groups or texture budgets do not bind the tint map at the shared unit: transmission and parallax need the opaque copy or lack the unit, and the other passes hold the copy or draw in another group. Of them, every material that casts a shadow still casts a tinted one when it sets `shadowTransmission`; decals cast no shadow and take no such option.
- **Fog and the volumetric light shafts keep gray shadows.** The fog pass reads the sun's shadow from the depth map itself and lamps from the scalar shadow factor, without the tint map. It is a separate composite pass with its own sampling.
- **The shadow catcher keeps gray shadows.** A shadow catcher material takes no `shadowTransmission` option and reads the scalar sun shadow in its shader.
- **A tint on a material whose objects all have `castShadows: false`, or on an unused live material, still turns the tint pass on and screen-space reflections off while a shadow light draws.** The engine's trigger counts live materials with a tint above zero, not the objects that cast, so it need not scan casters every frame.
- **Screen-space reflections stay off in any frame where a live material has a tint color above zero and the sun or a lamp casts shadows, even if no object casts through that material.** Both read the opaque copy at binding 15, and the device's sampled texture count leaves no second unit for the tint map. The graph turns reflections off for those frames, so they cost nothing.
- **Overlapping tinted casters do not compound.** The nearest caster's transmitted color wins at each tint texel, as its depth wins the shadow map. Thin layers in a stack show only the first one's color.
- **Thickness is the material's `thickness` value in the mesh's own units, not multiplied by the object's scale.** The caster shader reads no model matrix scale for shadows; a scaled pane keeps its material's density.
- **The tint map holds one color per caster, with no maps and no refraction.** There is no shadow-transmission map, dispersion or angle dependence.
- **The tint runs at up to 1,024 texels a side whatever the cascade or tile size.** A 4,096-texel Ultra cascade's shadow keeps its edge resolution while its tint blends over a coarser grid. Soft sun edges (the angular-size filter) keep the scalar softness with a sharp tint underneath.
- **No glTF extension maps to it.** `KHR_materials_diffuse_transmission` has no shadow color in the format; the option is a null3D material value.

## Consequences

- `crates/null3d-render/src/materials.rs`: `SHADOW_TRANSMISSION`, the row width, tint counters and redraw flag, tests.
- `crates/null3d-render/src/shadows.rs`, `shadow_tiles.rs`, `frame.rs`, `frame_graph.rs`, `cpu_culled/`, `gpu_driven/`: tint targets, passes, roles, bundles, frame groups and layout changes.
- `crates/null3d-shaders/`: `shaders.toml` tint templates and first-use feature `shadow_tint`; `shadow_depth.wgsl`, `lit.wgsl`, `lib/shadows.wgsl`, `lib/lights.wgsl`, `lib/mesh.wgsl`, `lib/globals.wgsl`, `lib/opaque_copy.wgsl`, `lib/tables.wgsl`.
- `packages/engine/`: the `shadowTransmission` option in `resources.ts`, the three WebGPU and WebGL2 tint templates, generated constants.
- Docs and skills: `docs/api/materials.md`, `docs/api/material-layers.md`, `docs/concepts/shadows.md`, `docs/guides/aaa-look.md` and its skill copy, `.dev/aaa-light.md`.
- Tests: `tests/image/colored-shadows.spec.ts`, `tests/pages/sketches/colored-shadow-sketch.ts`, `tests/pages/lib/colored-shadow-scene.ts`, `tests/image/colored-shadow-cost.spec.ts` with `tests/pages/colored-shadow-cost.ts` and `tests/pages/sketches/colored-shadow-cost-sketch.ts`, plus Rust and TypeScript unit tests for the key, targets, material counts, flag and option.
