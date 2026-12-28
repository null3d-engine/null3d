# D-541: fog takes the sky's colour by direction, and the cloud shade in rays

Status: decided and built. Task: #931, the light and air part of the second AAA pass: rays in
distant haze, and fog in the sky's colour.

Summary: with the physical sky drawing and `aerialPerspective` above 0, the fog takes the clear
sky's colour in each viewing direction from the frame's air, with no texture read, and keeps its
one `color` for other skies, including the Low preset's analytic stand-in sky. With
`setCloudShadows`, each cell of the volumetric fog reads the cloud shadow map at its place, so
bright gaps and cloud shade show as rays through the lit fog. Both draw on WebGPU, compatibility
mode and WebGL2 with no new pass, texture, or shader variant.

## Question

How can the fog meet the sky's own colour and gradient at the horizon, and show the clouds' and
the sun's shadows in the haze, on every GPU path, without a new pass, texture or shader variant?

## Rule

- Every fogged pixel takes the clear sky's colour in its viewing direction while the quality
  settings draw the physical sky itself and `aerialPerspective` is above 0, and the scene has fog.
  The Low preset turns the physical sky off and draws the analytic stand-in sky, so it keeps the
  existing `color` and `sunGlow`. So do other backgrounds (analytic `sky`, an HDRI, a picture, a
  plain color), and a physical sky with `aerialPerspective: 0`.
- The sky's colour is the physical sky model's, split by elevation into the sun's and the moon's
  Rayleigh and Mie scattering integrals and the multiple-scattering and ground term; the phase
  functions use the view direction and the sun and moon directions, so the horizon glow keeps its
  sharp azimuthal shape.
- The technique is on by default for every scene whose physical sky draws and that has fog. It has
  no switch: a scene that measures a cost it cannot afford turns the fog off with `setFog(null)`,
  or its volumetric part off. `setFog(null)` stops the sky rows' march; a scene without fog and the
  Low preset pay none. The rows are marched once for each of up to four height-and-light planes
  while the sky and fog flag stay the same, and kept across frames and views;
  a fifth plane replaces the oldest. It costs no texture read.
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
59.2 levels between blocks. Under a moon of intensity 3.6 at azimuth 250 degrees and height 30
degrees, with the sun 40 degrees under the horizon, the blocks differ by at most 0.8 levels and the
gradient is 22.9 levels. A far unlit wall that takes the surface fog matches the fogged sky in the
same block to 0.1 levels on all three paths. With the Low preset, `aerialPerspective: 0` or the
analytic sky, the fogged blocks are 128, 128, 128 on all three paths, the grey fog's own colour,
and differ from the clear sky by 72.8 to 126.9 levels. Without the change the fogged blocks are one
constant color in the physical skies.

Rays, `fog-rays.spec.ts` on Chrome on a Mac: a dark unlit plain through lit fog under broken
clouds, with cloud shadows on and off, and a mean-only control that keeps the cloud shadows'
strength but sets their distance to 1 unit so every fog cell takes the map's mean. The ratio of the
on and off pictures' block brightness over the fog has mean 0.778, spread 0.080 and range 0.708 to
0.990 on both WebGPU and WebGL2. The mean path also varies across the view, because the cloud
shade changes with height, so the spread alone does not guard the per-cell map: the block grid
scaled to a mean of one differs from the mean-only control's by 0.035 per block on WebGPU and 0.035
on WebGL2, against the test's 0.02 floor. On base `2c7d38f4ca`, where both pictures read the map's
mean, the same test gives ratio mean 0.820, spread 0.068, range 0.776 to 0.995 and pattern 0.0004
on WebGPU and WebGL2, and fails the floor. Compatibility mode skips the picture when the device has
no HDR target, where the lit fog is not drawn.

Cost, `fog-sky-cost.spec.ts`: the same physical sky and dense fog, with the air's aerial
perspective on (sky-coloured fog) and off (one-colour fog) in eight alternating rounds of one
second at 1920 x 1080. Two further runs held the quiet marker with no other process over 20% CPU,
at load averages 5.1 to 7.4; the second is shown, with the first in parentheses:

| Path | Flat fog, GPU ms | Sky-coloured fog, GPU ms | Delta | CPU, flat to coloured | Sketch worker, flat to coloured |
| --- | --- | --- | --- | --- | --- |
| WebGPU | 4.239 | 3.954 | -0.285 (-0.229) | 0.150 to 0.170 ms (0.167 to 0.228) | 0.140 to 0.170 ms (0.150 to 0.215) |
| Compat | 0.838 | 0.873 | +0.035 (+0.047) | 0.127 to 0.160 ms (0.147 to 0.180) | 0.128 to 0.160 ms (0.138 to 0.178) |
| WebGL2 | 11.407 | 10.981 | -0.426 (-0.039) | 0.145 to 0.160 ms (0.167 to 0.170) | 0.145 to 0.160 ms (0.168 to 0.170) |

Earlier runs at load 4.2 to 8.1 gave WebGPU -0.023 and +0.418 ms, compat +0.105 and -0.209 ms,
WebGL2 +1.979 and +2.979 ms, with CPU 0.113 to 0.158 ms and 0.145 to 0.205 ms. The GPU clock state
moves these figures widely: in the quiet runs the GPU deltas are within noise and negative, and
earlier fill-bound runs showed a WebGL2 delta of about 2 to 3 ms. The CPU delta ranges from
0.003 to 0.061 ms per frame across the three paths for the eight sky rows on a new plane, and is
zero without fog or on the Low preset. Memory: no new GPU allocation; the frame's uniform block
holds 640 more bytes for the air's sky-colour table.

GPU check, `bench:gpu-check` against parent `2c7d38f4ca` with the benchmark pages aligned: passed;
s4 medium 3.34 to 3.30 ms (-0.0%, same), s6 medium 8.12 to 8.20 ms (+2.0%, same), s4 high 5.20 to
4.32 ms (-15.1%, same) and s6 high 11.28 to 11.24 ms (+0.1%, same).

Budgets: core wasm after Brotli is about 543.2 to 543.5 thousand bytes WebGPU (530.4 to 530.7 of
535 KiB) and 533.5 to 534.2 thousand bytes WebGL2 (521.0 to 521.7 of 528 KiB) threaded across
builds (543,171 and 534,234 at this head's build; 543,463 and 533,485 in the reviewer's build of
847fb619de), and about 541.9 to 542.0 thousand bytes WebGPU and 532.7 to 533.2 thousand bytes
WebGL2 single threaded, all inside their budgets; the frame uniform grows within the same block.
The largest start is pipelined, WebGPU at 269,851 of 279,552 bytes after Brotli (96.5%).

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
  row for a new height and light plane while the physical sky draws and the scene has fog; it
  keeps up to four planes across frames and views, and leaves the rows zero without fog or on the
  Low preset's stand-in sky. The
  shader evaluates each row's phases toward the sun and moon from the view direction. Rejected: a
  ring of horizon samples per bearing, which either missed the sharp glow near a low sun at
  22.5-degree spacing or needed too many samples; a shader-side atmosphere march, which is heavier
  per pixel and would miss the tables' multiple scattering.
- The coefficient march runs in the vertical plane through the sun while the sun's light reaches
  the camera, and through the moon when the sun is below the air and the moon lights the sky. A
  test asserts that the chosen moon-plane result differs from a sun-plane march by more than
  0.002; the measured difference is 0.00282, while the planted old sun-plane selection gives 0
  and fails it.
- Only missing light phases are evaluated: a sun or moon with no light skips its two phase terms.
- The lit fog reads the cloud shadow map at each cell where it reaches, replacing the mean. This
  makes the same four map reads the mean already made; no read is added. Rejected: keeping the
  mean, which hides the cloud rays; reading the map in the apply step, which has no frame group
  and would need a new layout.
- The rays test holds a mean-only control: the same scene with cloud shadows at a distance of 1
  unit, so every fog cell reads the map's mean while the elevation factor stays. Its normalized
  block pattern must differ from the full map's. Rejected: the earlier spread-only check, which
  the base commit passed because the mean path still varied with height.
- The far haze past the grid takes the cloud shade at the grid's edge, in the spare tile that
  already carried the mean shade; rejected a second ray march for its cost and bindings.
- Land shadows stay on the sun's shadow cascades; the far shadow map is a separate technique and
  is not in the engine. This decision states that limit in the docs.

## Consequences

- `crates/null3d-render/src/physical_sky.rs` grows `AerialUniform` to 736 bytes; `AerialUniform::of`
  takes whether the fog needs the sky rows and marches them only then; `physical_sky_light.rs`
  adds `AirModel::sky_coeffs` and `sky_line`; `frame.rs` gates `SceneSettings::aerial` on fog and
  the physical sky drawing and caches its answers in a mutex of four entries keyed by the sky
  generation, height, light and fog flag, across frames and views, with no aerial perspective
  returning the default before the cache; `null3d-gpu`'s frame uniform grows from 1264 to 1904
  bytes.
- `crates/null3d-shaders/wgsl/lib/sky_scattering.wgsl` holds `sky_terms`, `sky_ring_color`,
  `fog_color_sky`, `fogged_background_sky` and `fogged_cloud_sky`; `mesh.wgsl`, `particle.wgsl`,
  `sky.wgsl`, `sky_physical.wgsl`, `background_layer.wgsl`, `background_cube.wgsl` and
  `cloud_blend.wgsl` call them. `null3d::fog` keeps its functions and signatures.
- `crates/null3d-shaders/wgsl/fog_light.wgsl` samples `sun_soft_clouds` per cell under
  `CLOUD_FOG`; `fog_volume.wgsl` is unchanged and reads the local shade from the spare tile.
- Docs: `docs/api/environment.md`, `docs/concepts/environment.md`, `docs/guides/aaa-look.md` and
  the skill references describe the sky colour and the cloud rays, with the far-hill limit.
  `packages/engine/src/scene/time-of-day.ts` and the generated reference say that the helper's fog
  colour and glow are fallbacks for `aerialPerspective: 0` or another background, and that an
  atmosphere background with aerial perspective on takes the sky's colour by direction. The two
  docs screenshots built from changed references are redrawn: `docs/images/index/showcase-island.webp`
  (mean change 45.88 red, 35.94 green and 34.62 blue levels of 255; its old drawing was from before
  the shared branch's later island changes) and `docs/images/api/scene/cloud-shadows.webp` (mean
  change 5.54 red, 5.38 green and 7.11 blue levels).
- Tests: `tests/image/fog-sky.spec.ts` and `tests/image/fog-rays.spec.ts` (new), the updated
  `tests/image/cloud-fog.spec.ts` (with a relative brightness guard) and `tests/image/sun-edge.spec.ts`,
  Rust tests `the_fog_sky_coefficients_match_the_sky_the_shaders_draw`,
  `the_fog_sky_coefficients_follow_the_moon_when_the_sun_is_below_the_air`,
  `the_sky_rows_march_only_while_the_fog_needs_them`,
  `the_aerial_values_skip_without_fog_or_air_and_follow_sky_fog_height_and_light` and
  `the_aerial_uniform_colours_the_fog_from_its_sky_and_leaves_it_alone_without_air`, and new
  reference pictures for the changed look in `cloud-shadows-fog`, `cloud-shadows-valley`,
  `demo-creek`, `demo-island`, `creek-render-scale-opening`, `creek-render-scale-route` and
  `script-demo-island` (turned, walked and closer): 19 pictures.
- The cost page `tests/image/fog-sky-cost.spec.ts` measures the sky colour's arithmetic, with the
  figures and quiet-window caveat above. CI drawn run 52192830695 supplied 10 of the SwiftShader
  references for the changed pictures; 7 references remain owed from a later CI drawn run, and the
  Linux Firefox set holds none of these tests.
