# D-542: Lamps and lit windows in the probe bake

Status: decided. Built in the probe bake, both frame builders and the baked light format.

Summary: `bakeProbes` now counts the constant emissive radiance of standard materials and the direct light of the scene's visible point, spot, rectangle and tube lights on every front hit. Every local light casts a visibility ray from the hit to its position or center, and a glowing surface counts only when a probe's own ray reaches its front face, so walls hide their bounce. A plain grid adds that bounce to its coefficients; a live grid keeps it in a separate fixed block packed beside the white-sky bounce, so the hour scales only the sky and sun part. The feature is on wherever the probe bake runs, with no option and no preset check.

## Question

[D-146](D-146-light-probe-grid.md) baked only the environment and the sky's bounce, and [D-507](D-507-live-bounce-light.md) made that bounce follow the sun, the moon and the sky. A lit window, a glowing lamp glass, or a point, spot, rectangle or tube light gave the probe grid no light of its own, so the surfaces around them stayed dark or took only the sky. How do their first bounce enter the grid, keep a live grid's hour independent, and feed later bounces?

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
- constant emissive radiance with and without `albedo`, and its split from a live grid's white-sky bounce;
- a live grid's fixed block and the texture layout for each packing axis.

The browser test `tests/image/probe-grid-lamps.spec.ts` draws a white wall with no ambient, hemisphere, directional or environment light. A lit emissive window panel behind the camera is the only source. With no grid, or with the panel's emissive intensity at zero, the wall is black. With a plain or live grid, the wall is lit by the probe grid's fixed bounce, on WebGPU and WebGL2. The live row also proves the shader reads the fixed block while the white-sky bounce scales to zero.

The CPU formulas copy the shader's terms in `lighting.wgsl`, `lights.wgsl` and `area_lights.wgsl`. A live grid's fixed block uses the shader's seven-sub-volume layout only when the bake found a fixed contribution; a grid without one keeps the four-sub-volume layout and four reads.

## Look

No demo picture changes in this branch because the demos' baked grid files are not regenerated here. The browser test holds the expected look directly: a white wall lit only by the grid's bounce from a glowing panel goes from black to visible light, on the plain and live layouts.

## Decision

1. **Emissive surfaces add their constant radiance directly.** A standard material's row gives `emissive` times `emissiveIntensity`. A front hit whose material is not hidden by a nearer surface adds that radiance to the probe's coefficients, even when `albedo` returns no color. The bake does not divide it by pi, because it is emitted radiance, not reflected irradiance. A glowing surface has no separate shadow ray: it counts only where the probe's own primary ray meets its front face, so a wall between the probe and the window stops the ray and the window gives that probe no light.
2. **Local lights add direct irradiance at each front hit.** Visible point, spot, rectangle and tube lights contribute their direct light at the hit, with distance decay, range window, cone and penumbra, and the diffuse polygon form factor the area lights' shader uses. `albedo` reflects that light as `albedo * irradiance / pi`. Without `albedo`, the grid gets no reflected lamp or environment bounce.
3. **Every local light casts a visibility ray.** From each front hit, the bake batches one ray toward every visible local light within range and on the lit side: toward a point or spot light's position and a rectangle or tube light's center. A hit nearer than that point blocks the light's bounce. The bake does this whether or not the light's screen shadows are on, and for area lights too even though the engine gives area lights no screen shadows. One center ray hides an area light behind a wall; it does not model partial occlusion across a large panel, which the engine's direct area light does not model either.
4. **A live grid keeps fixed bounce apart.** The live sky and sun factor multiplies only the white-sky coefficients. The fixed block holds the lamp and emissive bounce, scaled each frame by exposure times the grid's intensity through the spare fourth number of the frame uniform's second directional row. The shader detects the packed layout from the 3D texture's size, so no new binding, uniform block or shader permutation is needed.
5. **The packed layout fits the texture limit.** A live grid with fixed bounce packs three coefficient sub-volumes beside the four live sub-volumes: across x or y with a one-texel gap, or after the fourth sub-volume along z. The layout takes the fitting axis with the least texels. A grid that fits none raises E1108 and tells the caller to raise the spacing.
6. **The baked light file gains an optional fixed block.** A live grid with fixed bounce writes `fixedCoefficients`, 12 half floats per probe, and names `fixed-bounce` in `requires` beside `live-bounce` and `half-float`. A reader refuses `fixed-bounce` without `live-bounce`, without its payload, or without the feature name. Files with no fixed bounce are written exactly as before.
7. **Screen-space bounce light carries the result further.** A live grid's screen-space bounce already samples the lit frame; a surface lit by the fixed bounce appears there and bounces that light again. A plain grid still draws no screen-space bounce light ([D-284](D-284-screen-space-bounce-light.md)).
8. **The bake snapshots lights on its first probe.** The light positions, colors and numbers are read after the first raycast settles the scene's world. Geometry, lamp or emissive changes need a new bake; the hour needs none.

Rejected:

- **Folding lamp bounce into the live coefficients.** The shader multiplies them by the live sky and sun every frame, which would dim or tint a lamp's bounce with the hour and the sun direction.
- **A new binding or a second texture for the fixed block.** The existing 3D texture has room in a packed layout, and the shader can tell the layout from its dimensions, so the texture unit count and frame bindings stay unchanged.
- **A single seven-sub-volume layout always.** When no axis fits the packing, the bake raises instead of shrinking the grid silently; a grid that never asks for fixed bounce stays at four sub-volumes and four reads.
- **Leaving area lights unoccluded, or casting rays only for lights with `castShadows`.** The default point light has `castShadows` off, and area lights have no screen shadows, so either would light the probes through a wall. The probe bake tests visibility for every local light, with one center ray for area lights.

### What the bake does not count, and why

- **An emissive map** is left out with its material. The CPU bake gets a hit point, object and normal from the ray batch, not texture coordinates or sampled map pixels, so a constant row value would be wrong; a material with `emissiveMap` contributes no baked emissive radiance.
- **Custom materials and surface functions, unlit materials and shadow catchers** have no standard emissive row the CPU can evaluate. Custom and surface-function emission is WGSL, which the CPU does not run; unlit materials have no indirect lighting contract.
- **A spot light's `map` and a rectangle light's `image`** are not sampled. The CPU has no light image pixels or projection lookup; the light's constant color is counted, so use a constant color where exact image-modulated bounce matters.
- **A multi-material instance batch** is skipped for emissive because a ray hit reports the owning batch and row, not which part's material it drew; single-material instance batches work. Passing a per-part material map to the bake was not added because the existing `albedo` callback already leaves this choice to the scene.
- **Directional, ambient and hemisphere lights** have no local position and are not counted as separate local terms. Directional lights already light the live sky/sun bounce ([D-507](D-507-live-bounce-light.md)); the environment handles the fixed-sky bake. [`liveBounce`](../../docs/api/environment.md#a-bounce-that-follows-the-sun) still states that ambient and hemisphere lights give the bounce nothing.
- **Translucent back faces** are not counted: the probe bake takes a surface's front face only, as [D-146](D-146-light-probe-grid.md) does, and a ray that meets a back face is treated as enclosure.

## Consequences

- `bakeProbes` counts lamps and emissive surfaces by default; docs and the agent skill now tell a scene to set constant `emissive` and create its local lights before the bake.
- `LightProbeGridData` carries an optional `fixedCoefficients` array. A live grid with fixed bounce needs a texture layout of up to about twice the plain size and seven texel reads per lit pixel; a grid without fixed bounce is unchanged.
- The baked light format adds `fixed-bounce` and `fixedCoefficients`; an older reader refuses the feature by name.
- Tests cover the CPU math, layout, splitting, visibility rays for every local light with and without screen shadows, glowing-surface occlusion, file round trip and the browser render. The browser test is the fault probe for the emissive path.

## Figures

The browser test `tests/image/probe-grid-lamps.spec.ts` ran in the pinned Chrome for Testing `chrome-real-gpu`, at 480 x 270 and the High preset. The figures are mean linear light on the middle of the wall or floor:

| Case | Off | Dark panel | Lit grid |
| --- | --- | --- | --- |
| WebGPU, plain grid | 0.00004 | 0.00004 | 0.12286 |
| WebGPU, live grid | 0.00004 | 0.00004 | 0.12286 |
| WebGL2, plain grid | 0.00004 | 0.00004 | 0.12282 |
| WebGL2, live grid | 0.00004 | 0.00004 | 0.12282 |

With a floor outside the grid's box, the live grid gives the wall 0.16106 on WebGPU and 0.16101 on WebGL2, and the floor 0.00004 on both. Screen-space bounce light from the lit wall raises the floor to 0.00211 on WebGPU and 0.00209 on WebGL2. All six tests pass.

Fault probe: with the material lookup in the bake's front loop replaced by `undefined`, the WebGPU plain-grid row drew `lit 0.00004` against `off 0.00004`, and the test failed its `lit > 0.005` check. Restored, the row passes at 0.12286. The same test is the emissive-path fault probe for a regression that drops emissive surfaces from the bake.

`cargo test -p null3d-shaders --test build` passed every library and module build, including the probe-grid shader on WebGPU and WebGL2. The full repository build-determinism test was still running after 27 minutes on the shared machine and was stopped; it was not rerun to completion. `cargo test -p null3d-render --test probe_grid` passed all three frame-builder tests, including the live uniform's fixed-bounce factor.

No existing demo or documentation picture changes. The new browser test draws no reference image and changes no library picture. `bun run build:check-size` exits 0 against merge base `de29dda0`; every growth row is explained by an earlier commit in the branch, and the measured warning for `js/gltf-worker.js` is unrelated. `bun run bench:gpu-check` measured the working tree (not judged because the benchmark pages changed between the compared commits): s4 medium 2.98 to 3.24 ms (+8.7%, same, noise 0.0%); s6 medium 6.81 to 8.01 ms (+20.4%, same, noise 3.0%); s4 high 6.75 to 5.48 ms (+2.0%, same, noise 12.2%); s6 high 11.08 to 9.34 ms (-13.1%, same, noise 9.0%). Existing baked grid files are not regenerated; a file without fixed bounce writes the same members as before, and a live grid with fixed bounce adds 12 half floats a probe (24 bytes, or 32 base64 characters) and the `fixed-bounce` feature name.
