# D-542: Lamps and lit windows in the probe bake

Status: decided. Built in the probe bake, both frame builders and the baked light format.

Summary: `bakeProbes` now counts the constant emissive radiance of standard materials and the direct light of the scene's visible point, spot, rectangle and tube lights on every front hit. Every local light casts a visibility ray from the hit to its position or center, and a glowing surface counts only when a probe's own ray reaches its front face, so walls hide their bounce. A plain grid adds that bounce to its coefficients; a live grid keeps it in a separate fixed block packed beside the white-sky bounce, so the hour scales only the sky and sun part. The feature is on wherever the probe bake runs, with no option and no preset check.

## Question

[D-146](D-146-light-probe-grid.md) baked only the environment and the sky's bounce, and [D-507](D-507-live-bounce-light.md) made that bounce follow the sun, the moon and the sky. A lit window, a glowing lamp glass, or a point, spot, rectangle or tube light gave the probe grid no light of its own, so the surfaces around them stayed dark or took only the sky. How does their first bounce enter the grid, keep a live grid's hour independent, and feed later bounces?

## Rule

A lit standard material and a visible local light give their direct light to the probe grid without a new call or option. A live grid still scales only its sky and sun bounce with the hour. Existing plain and live grids without lamps or emissive surfaces keep the same texture bytes and file shape. No local light or glowing surface gives bounce through an occluder: every local light casts a visibility ray, and a glowing surface counts only when a probe ray reaches it. Emissive and light values match the shader's direct lighting terms. Any source the CPU bake cannot read is named with its reason.

## Data

The unit tests in `packages/engine/src/scene/light-probes.test.ts` check the formulas against the shader's own:

- a point light's inverse-distance falloff, range window, normal cosine and decay;
- a spot light's cone and smooth penumbra;
- a small rectangle light's irradiance against area over squared distance;
- a tube light's rectangle through its axis;
- a point lamp blocked by an occluder with and without its screen shadow flag;
- a two-room scene with a partition: point, spot, rectangle and tube lamps each give a positive bounce with no partition and exactly 0 on probes behind the partition, and an emissive window behind the partition gives 0 while the same window without the partition gives positive bounce;
- a multi-material batch resolves emissive from the hit part's material, and a two-part batch whose parts share one material counts both parts;
- a local light on a layer the bake leaves out adds no bounce, and one on a shared layer does;
- an area light whose center lies behind the surface plane still casts its visibility ray and its panel still lights the hit;
- constant emissive radiance with and without `albedo`, and its split from a live grid's white-sky bounce;
- a live grid's fixed block and the texture layout for each packing axis;
- a plain grid refuses fixed coefficients at construction, in `texels()` and in `writeBakedProbeGrid`; and a raycast batch reports each hit's part index.

The picture tests `probe-grid-lamps-plain` and `-live` draw a white wall with no ambient, hemisphere, directional or environment light. A lit emissive window panel behind the camera is the only source, so the wall is black without the grid. The live grid borrows the plain grid's reference, which proves that the shader reads the fixed block while the white-sky bounce scales to zero. `probe-grid-lamps-instanced` draws the wall and the window as one two-material prefab batch, and `probe-grid-lamps-bounce` a floor outside the grid's box that only screen-space bounce light reaches. The unit tests hold the blocked lamps and the batch whose parts share one material.

The CPU formulas copy the shader's terms in `lighting.wgsl`, `lights.wgsl` and `area_lights.wgsl`. A live grid's fixed block uses the shader's seven-sub-volume layout only when the bake found a fixed contribution; a grid without one keeps the four-sub-volume layout and four reads.

## Look

The demos' baked grid files are not regenerated here, so no demo picture changes. The picture test `bounce-gloss-grid` has a glowing panel in its room, which this bake counts. Its sketch keeps the panel dark until the bake is done, because its spec compares the screen's bounce light with a bake that holds none of the panel's red.

## Decision

1. **Emissive surfaces add their constant radiance directly.** A standard material's row gives `emissive` times `emissiveIntensity`. A front hit whose material is not hidden by a nearer surface adds that radiance to the probe's coefficients, even when `albedo` returns no color. A raycast batch fills each hit's part index beside its batch and row, and the bake resolves the hit part's material from the batch's `uses.materials`, so multi-material instance batches, `createInstances(prefab, count)` models and same-material multi-part batches count every glowing part. The bake does not divide emissive by pi, because it is emitted radiance, not reflected irradiance. A glowing surface has no separate shadow ray: it counts only where the probe's own primary ray meets its front face, so a wall between the probe and the window stops the ray and the window gives that probe no light.
2. **Local lights add direct irradiance at each front hit.** Visible point, spot, rectangle and tube lights contribute their direct light at the hit, with distance decay, range window, cone and penumbra, and the diffuse polygon form factor the area lights' shader uses. `albedo` reflects that light as `albedo * irradiance / pi`. Without `albedo`, the grid gets no reflected lamp or environment bounce.
3. **Every local light on the bake's layers casts a visibility ray.** The bake reads a light only when its layer mask shares the bake's `layers` mask, as the shader's view filtering does for a camera. From each front hit, it batches one ray toward every visible local light within range and on the lit side: toward a point or spot light's position, and to a rectangle or tube light's center whenever it is in range, even when that center lies behind the hit's plane and the panel still reaches in front of it. A hit nearer than that point blocks the light's bounce. The bake does this whether or not the light's screen shadows are on, and for area lights too even though the engine gives area lights no screen shadows. One center ray hides an area light behind a wall; it does not model partial occlusion across a large panel, which the engine's direct area light does not model either. Visibility rays treat every surface on the bake's layers as opaque, as probe rays do, so glass and non-blocking fixtures must sit on a layer the bake leaves out, or on the lamp's far side. Measured: the unit occluder test gives exactly 0 bounce behind an opaque blocker, and in a browser a real box dropped the grid's contribution from +0.00276 to -0.00254; glass takes the same path because materials are not checked.
4. **A live grid keeps fixed bounce apart.** The live sky and sun factor multiplies only the white-sky coefficients. The fixed block holds the lamp and emissive bounce, scaled each frame by exposure times the grid's intensity and its `lampIntensity` ([D-565](D-565-later-bounces-in-the-probe-bake.md)) through the spare fourth number of the frame uniform's second directional row. The shader detects the packed layout from the 3D texture's size, so no new binding, uniform block or shader permutation is needed.
5. **The packed layout fits the texture limit.** A live grid with fixed bounce packs three coefficient sub-volumes beside the four live sub-volumes: across x or y with a one-texel gap, or after the fourth sub-volume along z. The layout takes the fitting axis with the least texels. A grid that fits none raises E1108 and tells the caller to raise the spacing.
6. **The baked light file gains an optional fixed block.** A live grid with fixed bounce writes `fixedCoefficients`, 12 half floats per probe, and names `fixed-bounce` in `requires` beside `live-bounce` and `half-float`. A reader refuses `fixed-bounce` without `live-bounce`, without its payload, or without the feature name. `LightProbeGridData` refuses fixed coefficients on a plain grid at construction and in `texels()`/`toTexture()`, and `writeBakedProbeGrid` refuses it at write time, so no file is written that the reader would reject. Files with no fixed bounce are written exactly as before.
7. **Screen-space bounce light carries the result further.** A live grid's screen-space bounce already samples the lit frame; a surface lit by the fixed bounce appears there and bounces that light again. A plain grid still draws no screen-space bounce light ([D-284](D-284-screen-space-bounce-light.md)).
8. **The bake snapshots lights on its first probe.** The light positions, colors and numbers are read after the first raycast settles the scene's world. Geometry, lamp or emissive changes need a new bake; the hour needs none.

Rejected:

- **Folding lamp bounce into the live coefficients.** The shader multiplies them by the live sky and sun every frame, which would dim or tint a lamp's bounce with the hour and the sun direction.
- **A new binding or a second texture for the fixed block.** The existing 3D texture has room in a packed layout, and the shader can tell the layout from its dimensions, so the texture unit count and frame bindings stay unchanged.
- **A single seven-sub-volume layout always.** When no axis fits the packing, the bake raises instead of shrinking the grid silently; a grid that never asks for fixed bounce stays at four sub-volumes and four reads.
- **Leaving area lights unoccluded, or casting rays only for lights with `castShadows`.** The default point light has `castShadows` off, and area lights have no screen shadows, so either would light the probes through a wall. The probe bake tests visibility for every local light, with one center ray for area lights.

### What the bake does not count, and why

- **An emissive map** is left out with its material. The CPU bake gets a hit point, object and normal from the ray batch, not texture coordinates or sampled map pixels, so a constant row value would be wrong; a material with `emissiveMap` contributes no baked emissive radiance.
- **Custom materials and surface functions, unlit materials and shadow catchers** have no standard emissive row the CPU can evaluate. Custom and surface-function emission is WGSL, which the CPU does not run; unlit materials have no indirect lighting contract. The bake's `emissive` function gives their light instead ([D-565](D-565-later-bounces-in-the-probe-bake.md)).
- **A spot light's `map` and a rectangle light's `image`** are not sampled. The CPU has no light image pixels or projection lookup; the light's constant color is counted, so use a constant color where exact image-modulated bounce matters.
- **A lamp behind glass or a fixture that should not block it** gets no bounce, because visibility rays treat every surface on the bake's layers as opaque. The bake's `lampClearance` lets the light through what stands near the lamp ([D-565](D-565-later-bounces-in-the-probe-bake.md)). Put the lamp on the room side of its glass, or put the glass or fixture on a layer that `layers` leaves out.
- **Directional, ambient and hemisphere lights** have no local position and are not counted as separate local terms. Directional lights already light the live sky/sun bounce ([D-507](D-507-live-bounce-light.md)); the environment handles the fixed-sky bake. [`liveBounce`](../../docs/api/environment.md#a-bounce-that-follows-the-sun) still states that ambient and hemisphere lights give the bounce nothing.
- **Translucent back faces** are not counted: the probe bake takes a surface's front face only, as [D-146](D-146-light-probe-grid.md) does, and a ray that meets a back face is treated as enclosure.

## Consequences

- `bakeProbes` counts lamps and emissive surfaces by default; docs and the agent skill now tell a scene to set constant `emissive` and create its local lights before the bake.
- `LightProbeGridData` carries an optional `fixedCoefficients` array. A live grid with fixed bounce needs a texture layout of up to about twice the plain size and seven texel reads per lit pixel; a grid without fixed bounce is unchanged.
- The baked light format adds `fixed-bounce` and `fixedCoefficients`; an older reader refuses the feature by name.
- Tests cover the CPU math, layout, splitting, visibility rays for every local light with and without screen shadows, glowing-surface occlusion, per-part emissive resolution for multi-material and same-material batches, layer-filtered lights, area-light center rays behind the surface plane, the plain-grid fixed guard, file round trip and, by picture, the light on the screen.
- `bakeProbes.layers` now filters both raycast occluders and local lights, and the public option table says so.
- Raycast batch results can fill an optional `parts` array beside `objects` and `instances`; existing callers that do not ask for it pay one branch per ray.
- The bake pays one visibility ray per front hit and local light within range: with 64 samples and 8 lights that is up to 512 extra rays per probe, about `(9 + 8) / 9 = 1.9` times the primary and sky rays. On a 357-probe grid of 256 samples with 24 boxes, live bounce and albedo, measured in Chrome on an Apple M3 Max with the GPU (median of 3 bakes, same scene): no lamps 111.1 → 113.6 ms; emissive panel only 143.9 → 145.0 ms; 8 unshadowed point lights 124.7 → 181.4 ms (1.60× the no-lamp baseline); 8 shadowed point lights 179.3 → 179.7 ms; 8 rectangle lights 253.7 → 310.5 ms (2.73× the no-lamp baseline). Outputs matched across the two heads, so the change is ray cost alone.

## Figures

The sketch of the picture tests drew in the pinned Chrome for Testing on a Mac's GPU, at 480 x 270 and the High preset. The figures are mean linear light on the middle of the wall or floor:

| Case | Off | Dark panel | Lit grid |
| --- | --- | --- | --- |
| WebGPU, plain grid | 0.00004 | 0.00004 | 0.12286 |
| WebGPU, live grid | 0.00004 | 0.00004 | 0.12286 |
| Compatibility mode, plain grid | 0.00004 | 0.00004 | 0.12285 |
| Compatibility mode, live grid | 0.00004 | 0.00004 | 0.12285 |
| WebGL2, plain grid | 0.00004 | 0.00004 | 0.12282 |
| WebGL2, live grid | 0.00004 | 0.00004 | 0.12282 |

The multi-material prefab batch lights the wall to 0.12157 on WebGPU, 0.12158 in compatibility mode and 0.12154 on WebGL2, against 0.00004 for the off and dark controls; the same-material two-part batch gives 0.12082, 0.12082 and 0.12079. With a real box blocker between a point light and the wall, the grid adds 0.00276 to the wall on WebGPU with no blocker (off 0.07832, open 0.08108) and -0.00254 with the blocker (0.07832 to 0.07578), so the blocker removes the panel's positive bounce; compatibility mode and WebGL2 match within 0.00003.

With a floor outside the grid's box, the live grid gives the wall 0.16106 on WebGPU and 0.16101 on WebGL2, and the floor 0.00004 on both. Screen-space bounce light from the lit wall raises the floor to 0.00211 on WebGPU and 0.00209 on WebGL2; compatibility mode has no screen-space bounce light, so that picture test draws on WebGPU and WebGL2 only.

With the material lookup in the bake's front loop replaced by `undefined`, the plain grid drew the wall at 0.00004 on WebGPU, as with no grid. With the old single-material `targetMaterial` check back, the two-material batch drew 0.00004 on all three paths, and the two unit tests for part material and batch emissive failed. Each guard has a unit test that fails without it: the lights' layer filter, the area light behind the surface plane, and the plain grid's refusal of a fixed block.

Existing baked grid files are not regenerated; a file without fixed bounce writes the same members as before, and a live grid with fixed bounce adds 12 half floats a probe (24 bytes, or 32 base64 characters) and the `fixed-bounce` feature name.
