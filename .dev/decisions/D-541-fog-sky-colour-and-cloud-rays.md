# D-541: fog takes the sky's colour by direction, and the cloud shade in rays

Status: decided and built. Task: #931, the light and air part of the second AAA pass: rays in
distant haze, and fog in the sky's colour.

Summary: with an atmosphere sky and `aerialPerspective` above 0, the fog takes the clear sky's
colour in each viewing direction from the frame's air, with no texture read, and keeps its one
`color` for other skies. With `setCloudShadows`, each cell of the volumetric fog reads the cloud
shadow map at its place, so bright gaps and cloud shade show as rays through the lit fog. Both
draw on WebGPU, compatibility mode and WebGL2 with no new pass, texture, or shader variant.

## Question

How can the fog meet the sky's own colour and gradient at the horizon, and show the clouds' and
the sun's shadows in the haze, on every GPU path, without a new pass, texture or shader variant?

## Rule

- Every fogged pixel takes the clear sky's colour in its viewing direction while the frame draws
  an atmosphere sky with `aerialPerspective` above 0. Other backgrounds (analytic `sky`, an HDRI,
  a picture, a plain color), and a physical sky with `aerialPerspective: 0`, keep the existing
  `color` and `sunGlow`.
- The sky's colour is the physical sky model's, split by elevation into the sun's and the moon's
  Rayleigh and Mie scattering integrals and the multiple-scattering and ground term; the phase
  functions use the view direction and the sun and moon directions, so the horizon glow keeps its
  sharp azimuthal shape.
- The technique is on by default for every scene with a fog and an atmosphere sky. It has no
  switch: a scene that measures a cost it cannot afford turns the fog off with `setFog(null)`, or
  its volumetric part off. It costs no texture read.
- Under cloud shadows, each fog cell takes the cloud shadow map's value at its world place where
  the map's rays reach, fading to the map's measured mean past its distance. The far haze past the
  fog grid's `distance` takes the cloud shade at the grid's edge, carried in the grid's spare tile.
- The land shades the fog only inside the sun's shadow cascades. Hills beyond the last cascade do
  not shade the haze yet: the engine has no far shadow map at this head. A scene without
  `setCloudShadows` has no cloud shade to read.
- No new shader permutation word, texture unit, pass or GPU buffer. The frame's uniform block
  grows by 640 bytes, from 1264 to 1904 bytes.

## Data

Test figures, `fog-sky.spec.ts` on Chrome on a Mac, WebGPU, compatibility mode and WebGL2: the mean
encoded colour of three blocks 0.3 to 1.1 degrees over the horizon, fog at `background: 1` with one
grey `color`, beside the same sky unfogged. The blocks differ by at most 3.3 levels of 255 under
suns at azimuths 270, 120 and 30 degrees and heights 8 and 35 degrees; one constant grey would
differ by 20 to 100 levels. Across the view the fogged sky keeps the sky's own gradient, 11.6 to
59.2 levels between blocks. A far unlit wall that takes the surface fog matches the fogged sky in
the same block to 0.1 levels on all three paths. Without the change the fogged blocks are one
constant color.

Rays, `fog-rays.spec.ts` on Chrome on a Mac: a dark unlit plain through lit fog under broken
clouds at High, with cloud shadows on and off. The ratio of the two pictures' block brightness over
the fog has mean 0.778, spread 0.080 and range 0.708 to 0.990 on both WebGPU and WebGL2; a single
mean shade would give a constant ratio (spread 0) and fail the test. Compatibility mode skips the
picture when the device has no HDR target, where the lit fog is not drawn.

Cost, `fog-sky-cost.spec.ts`: the same physical sky and dense fog, with the air's aerial
perspective on (sky-coloured fog) and off (one-colour fog) in eight alternating rounds of one
second at 1920 x 1080. The second run below came after the shader skips a light with no light to
phase; load 5.3 to 8.1 during it (not a quiet window):

| Path | Flat fog, GPU ms | Sky-coloured fog, GPU ms | Delta | CPU, flat to coloured | Sketch worker, flat to coloured |
| --- | --- | --- | --- | --- | --- |
| WebGPU | 3.466 | 3.443 | -0.023 | 0.145 to 0.205 ms | 0.140 to 0.205 ms |
| Compat | 0.710 | 0.815 | +0.105 | 0.127 to 0.175 ms | 0.125 to 0.175 ms |
| WebGL2 | 10.518 | 12.497 | +1.979 | 0.123 to 0.162 ms | 0.122 to 0.162 ms |

An earlier run at load 4.2 to 8.4 gave WebGPU 1.550 to 1.968 ms (+0.418), Compat 1.210 to 1.001 ms
(-0.209, noise) and WebGL2 11.298 to 14.277 ms (+2.979), with CPU 0.113 to 0.158 ms. The GPU clock
state moves these figures widely: the WebGPU delta is within noise, and the WebGL2 delta of about
2 to 3 ms is the sky colour's arithmetic over every pixel of a fogged fill-bound frame. The CPU
delta of 0.04 to 0.06 ms per frame is the eight sky rows that the processor marches for the view.
Neither run is a quiet-machine verdict. Memory: no new GPU allocation; the frame's uniform block
holds 640 more bytes for the air's sky-colour table.
Budgets: core wasm after Brotli is 543,853 bytes WebGPU (531.1 of 535 KiB) and 535,025 bytes
WebGL2 (522.5 of 528 KiB) threaded, and 542,554 bytes WebGPU and 534,154 bytes WebGL2 single
threaded, all inside their budgets; the frame uniform grows within the same block. The start's
JavaScript is at most 263.6 KB of its 273.0 KB budget, on pipelined WebGPU (96.6%).

## Look

With fog at `background: 1` and a grey `color`, the horizon over a physical sky now matches the
sky's own gradient in every sun direction: bright and warm toward a low sun, cooler away from it,
and blue high overhead. The far wall and the sky above it meet on one colour. Under broken clouds,
the lit fog shows broad bright gaps and dark cloud patches, and the far haze takes the shade at
the grid's edge. The fog no longer shows one flat colour at the horizon. The old way, one constant
`color` and a sun glow, left a visible difference between the fog and the sky away from the sun
and no cloud structure in the haze.

## Decision

- The frame's `Aerial` block carries eight elevation rows of the clear sky's colour, each five
  RGB coefficients: the sun's and moon's Rayleigh and Mie scattering integrals and the
  multiple-scattering and ground term. The processor marches the existing air model once for each
  row when the sky changes, and the shader evaluates each row's phases toward the sun and moon
  from the view direction. Rejected: a ring of horizon samples per bearing, which either missed
  the sharp glow near a low sun at 22.5-degree spacing or needed too many samples; a shader-side
  atmosphere march, which is heavier per pixel and would miss the tables' multiple scattering.
- Only missing light phases are evaluated: a sun or moon with no light skips its two phase terms.
- The lit fog reads the cloud shadow map at each cell where it reaches, replacing the mean. This
  makes the same four map reads the mean already made; no read is added. Rejected: keeping the
  mean, which hides the cloud rays; reading the map in the apply step, which has no frame group
  and would need a new layout.
- The far haze past the grid takes the cloud shade at the grid's edge, in the spare tile that
  already carried the mean shade; rejected a second ray march for its cost and bindings.
- Land shadows stay on the sun's shadow cascades; the far shadow map is a separate technique and
  is not in the engine. This decision states that limit in the docs.

## Consequences

- `crates/null3d-render/src/physical_sky.rs` grows `AerialUniform` to 736 bytes and writes the
  sky's coefficient rows in `AerialUniform::of`; `physical_sky_light.rs` adds `AirModel::sky_coeffs`
  and `sky_line`; `null3d-gpu`'s frame uniform grows from 1264 to 1904 bytes.
- `crates/null3d-shaders/wgsl/lib/sky_scattering.wgsl` holds `sky_terms`, `sky_ring_color`,
  `fog_color_sky`, `fogged_background_sky` and `fogged_cloud_sky`; `mesh.wgsl`, `particle.wgsl`,
  `sky.wgsl`, `sky_physical.wgsl`, `background_layer.wgsl`, `background_cube.wgsl` and
  `cloud_blend.wgsl` call them. `null3d::fog` keeps its functions and signatures.
- `crates/null3d-shaders/wgsl/fog_light.wgsl` samples `sun_soft_clouds` per cell under
  `CLOUD_FOG`; `fog_volume.wgsl` is unchanged and reads the local shade from the spare tile.
- Docs: `docs/api/environment.md`, `docs/concepts/environment.md`, `docs/guides/aaa-look.md` and
  the skill references describe the sky colour and the cloud rays, with the far-hill limit.
- Tests: `tests/image/fog-sky.spec.ts` and `tests/image/fog-rays.spec.ts` (new), the updated
  `tests/image/cloud-fog.spec.ts` and `tests/image/sun-edge.spec.ts`, Rust tests
  `the_fog_sky_coefficients_match_the_sky_the_shaders_draw` and
  `the_aerial_uniform_colours_the_fog_from_its_sky_and_leaves_it_alone_without_air`, and new
  reference pictures for the changed look in `cloud-shadows-fog`, `cloud-shadows-valley`,
  `demo-creek`, `demo-island`, `creek-render-scale-opening` and `creek-render-scale-route`.
- The cost page `tests/image/fog-sky-cost.spec.ts` measures the sky colour's arithmetic; a
  quiet-machine figure and the SwiftShader and Linux reference sets for the changed pictures are
  still owed.
