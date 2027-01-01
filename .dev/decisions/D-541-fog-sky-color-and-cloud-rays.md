# D-541: fog takes the sky's color by direction, and the cloud shade in rays

Status: decided and built.

Summary: a fog that a scene gives no color takes the clear sky's color in each viewing direction while
the physical sky draws, worked out from the frame's air with no texture read. A fog with a `color`
keeps it, and its `sunGlow`, under every sky. With `setCloudShadows`, each cell of the volumetric fog
reads the cloud shadow map at its place, so bright gaps and cloud shade show as rays through the lit
fog. Both draw on WebGPU, compatibility mode and WebGL2 with no new pass, texture, or shader variant.

## Question

How can the fog meet the sky's own color and gradient at the horizon, and show the clouds' and
the sun's shadows in the haze, on every GPU path, without a new pass, texture or shader variant?

## Rule

- A `color` that a project sets works as it did before this decision, under every sky, and so does
  `sunGlow`. This is the owner's ruling: a project keeps its look and changes nothing.
- A fog without a `color` takes the clear sky's color in its viewing direction, while the quality
  settings draw the physical sky itself and `aerialPerspective` is above 0. The sky's own scattering
  then gives the glow, and `sunGlow` has no part in it.
- Where a fog without a `color` has no such sky, it takes one color of the background. Under an
  `atmosphere` on the Low preset, or with `aerialPerspective: 0`, that is the clear sky's light two
  degrees over the horizon, as the mean of four directions beside the sun, at the background's
  intensity. Over a plain background color it is that color. Over an analytic `sky`, a picture or a
  cube map, and in a scene without a background, it is one pale haze, linear 0.55, 0.63, 0.72.
- The haze over near things holds to the sky's mean light, whatever color it takes. The horizon is
  the sky's brightest band, up to 12 times the mean toward a low sun, and a thin fog of it would veil
  a garden at dusk ([D-143](D-143-physical-sky.md#fog-follows-the-mean-sky-light)). The fog's color
  reaches the sky's own as the fog grows thick: with the share `f` of a surface that the fog hides,
  the color goes from the held one to the whole one by the fourth power of `f`. So a surface behind
  half the fog takes a sixteenth of the difference, and the land's far edge meets the sky. The one color of the
  fallbacks lies over near and far things alike, so the physical sky's holds at every distance.
- The sky's color is the physical sky model's, split by elevation into the sun's and the moon's
  Rayleigh and Mie scattering integrals and the multiple-scattering and ground term; the phase
  functions use the view direction and the sun and moon directions, so the horizon glow keeps its
  sharp azimuthal shape.
- The sky's color has no switch besides the `color`: a scene that cannot afford it gives the fog
  one. A scene without fog, a fog with a color and the Low preset
  march no sky rows. The rows are marched once for each of up to four height-and-light planes
  while the sky and fog flag stay the same, and kept across frames and views;
  a fifth plane replaces the oldest. It costs no texture read.
- Under cloud shadows, each fog cell takes the cloud shadow map's value at its world place where
  the map's rays reach, fading to the map's measured mean past its distance. The far haze past the
  fog grid's `distance` takes the cloud shade at the grid's edge, carried in the grid's spare tile.
- The land shades the fog inside the sun's shadow cascades, and past them through a height map, which
  a terrain gives by itself ([D-545](D-545-height-map-far-sun-shadows.md)). A scene without
  `setCloudShadows` has no cloud shade to read.
- The code of the sky's color joins the shaders on first use, where a fog without a color meets the
  physical sky ([D-566](D-566-shader-parts-on-first-use.md)). Until it is there, the fog takes the
  fallback's color.
- No new shader permutation word, texture unit, pass or GPU buffer. The frame's uniform block
  grows by 640 bytes, from 1264 to 1904 bytes.

## Data

Test figures, `fog-sky.spec.ts` on Chrome on a Mac, WebGPU, compatibility mode and WebGL2: the mean
encoded color of three blocks 0.3 to 1.1 degrees over the horizon, fog in the sky's color at
`background: 1`, beside the same sky unfogged. The blocks differ by at most 3.3 levels of 255 under
suns at azimuths 270, 120 and 30 degrees and heights 8 and 35 degrees; one constant grey would
differ by 20 to 100 levels. Across the view the fogged sky keeps the sky's own gradient, 11.6 to
59.2 levels between blocks. Under a moon of intensity 3.6 at azimuth 250 degrees and height 30
degrees, with the sun 40 degrees under the horizon, the blocks differ by at most 0.8 levels and the
gradient is 22.9 levels. A far unlit wall that takes the surface fog matches the fogged sky in the
same block to 0.1 levels on all three paths.

The figures were drawn before the rule that a set `color` holds, and before the hold over near
things. Both leave the color of full fog, which these pictures compare, as it was.

The hold, from the sky model at a sun 8 degrees up to 4 degrees under the horizon, as multiples of
the sky's mean light over the whole sphere. Toward the sun the horizon has 7 to 12 times the mean.
Where the fog hides 0.3 of a surface, it lays at most 1.25 times the light over it that a fog of
the mean would, in every direction, and at 0.6 at most 3 times. The Low preset's one color had 1.5
to 2.7 times the mean at the sun heights that were read, and now holds to the limit. The limit
itself lies between 0.6 and 1.15 times the mean. The unit test
`a_fog_in_the_skys_color_never_veils_near_things_at_a_low_sun` holds these bounds.

Rays, `fog-rays.spec.ts` on Chrome on a Mac: a dark unlit plain through lit fog under broken
clouds, with cloud shadows on and off, and a mean-only control that keeps the cloud shadows'
strength but sets their distance to 1 unit so every fog cell takes the map's mean. The ratio of the
on and off pictures' block brightness over the fog has mean 0.778, spread 0.080 and range 0.708 to
0.990 on both WebGPU and WebGL2. The mean path also varies across the view, because the cloud
shade changes with height, so the spread alone does not guard the per-cell map: the block grid
scaled to a mean of one differs from the mean-only control's by 0.035 per block on WebGPU and 0.035
on WebGL2, against the test's 0.02 floor. Before this decision, where both pictures read the map's
mean, the same test gives ratio mean 0.820, spread 0.068, range 0.776 to 0.995 and pattern 0.0004
on WebGPU and WebGL2, and fails the floor. The figures were drawn
with a grid of 64 slices and marched clouds; the test now takes 32 slices and flat clouds, which a
software GPU draws in time, and runs on WebGL2 alone.

Cost, `fog-sky-cost.spec.ts`: the same physical sky and dense fog, with the fog in
the sky's color and in one color, in eight alternating rounds of one
second at 1920 x 1080. Two further runs held the quiet marker with no other process over 20% CPU,
at load averages 5.1 to 7.4; the second is shown, with the first in parentheses:

| Path | Flat fog, GPU ms | Sky-colored fog, GPU ms | Delta | CPU, flat to colored | Sketch worker, flat to colored |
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
holds 640 more bytes for the air's sky-color table.

## Look

With fog at `background: 1` and no `color`, the horizon over a physical sky now matches the
sky's own gradient in every sun direction: bright and warm toward a low sun, cooler away from it,
and blue high overhead. The far wall and the sky above it meet on one color. Under broken clouds,
the lit fog shows broad bright gaps and dark cloud patches, and the far haze takes the shade at
the grid's edge. One constant `color` with a sun glow leaves a visible difference between the fog and
the sky away from the sun.

## Decision

- The frame's `Aerial` block carries eight elevation rows of the clear sky's color, each five
  RGB coefficients: the sun's and moon's Rayleigh and Mie scattering integrals and the
  multiple-scattering and ground term. The processor marches the existing air model once for each
  row for a new height and light plane while the physical sky draws and the scene's fog has no color; it
  keeps up to four planes across frames and views, and leaves the rows zero otherwise. The
  shader evaluates each row's phases toward the sun and moon from the view direction. Rejected: a
  ring of horizon samples per bearing, which either missed the sharp glow near a low sun at
  22.5-degree spacing or needed too many samples; a shader-side atmosphere march, which is heavier
  per pixel and would miss the tables' multiple scattering.
- The coefficient march runs in the vertical plane through the sun while the sun's light reaches
  the camera, and through the moon when the sun is below the air and the moon lights the sky. A
  test asserts that the chosen moon-plane result differs from a sun-plane march by more than
  0.002; the measured difference is 0.00282, while the planted old sun-plane selection gives 0
  and fails it.
- `color` became optional, and leaving it out asks for the sky's color. Rejected: the sky's color for
  every fog under a physical sky, with `color` as its fallback, since it changes the look of every
  project that sets one; a second option beside `color`, since the two could disagree.
- A fog without a color always has one to draw. Rejected: an error under a sky that gives none, since
  the Low preset changes the sky at run time, and a sketch that runs on High must run on Low. The one
  color of the physical sky leaves out the glow toward the sun, which would whiten the whole fog.
- A sun or moon with no light skips its two phase terms.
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
- The limit is the mean of three rows that the fog's table marches already, between 6 and 45 degrees
  up, with each light's scattering spread evenly. Rejected: the mean over the sphere, which takes 54
  marches at each move of the sun; a limit that a scene sets, since every scene at a low sun would
  need it; a limit at every distance, which would part the far land from the sky behind it.
- The background and the clouds take the sky's color without the hold. It is their own color, so the fog
  over them shows nothing.

## Consequences

- `crates/null3d-render/src/physical_sky.rs` grows `AerialUniform` to 736 bytes, and
  `physical_sky_light.rs` adds `AirModel::sky_coeffs`, `sky_line` and `haze`. `frame.rs` marches the
  sky rows only for a fog whose `from_sky` is set, and keeps the answers of four planes in a mutex
  keyed by the sky's generation, the height, the light and that mark. Views and frames share them.
- `crates/null3d-shaders/wgsl/lib/sky_scattering.wgsl` holds `sky_terms`, `sky_ring_color`,
  `fog_color_sky`, `fogged_background_sky` and `fogged_cloud_sky`; the mesh, particle, sky, background
  and cloud shaders call them. `null3d::fog` keeps its functions and signatures.
- `fog_light.wgsl` samples `sun_soft_clouds` per cell under `CLOUD_FOG`; `fog_volume.wgsl` reads the
  local shade from the spare tile as before.
- The showcases Creek and Island leave the fog's color out, through the stage's `skyFog`. Every other
  demo keeps its color. Their own clouds and spray take the stage's `airColor`, the sky's mean light,
  which is about the light that the fog over near things holds to.
- Tests: the Rust test `a_fog_keeps_its_own_color_and_takes_the_skys_only_when_it_has_none` holds the
  rule under each background; `the_fog_sky_coefficients_match_the_sky_the_shaders_draw`,
  `the_fog_sky_coefficients_follow_the_moon_when_the_sun_is_below_the_air` and
  `the_aerial_values_skip_without_fog_or_air_and_follow_sky_fog_height_and_light` hold the rows, and
  `the_shader_holds_the_haze_as_the_copy_does` holds the shader's hold to the tested copy. In a
  browser, `fog-sky.spec.ts` compares the fog with the sky, `fog-rays.spec.ts` the rays with an even
  shade, `cloud-fog.spec.ts` the clouds in full fog, and the picture test `cloud-shadows-fog` draws
  the rays on every path, and `fog-sky-steps` draws near and far walls in the fog against a low sun. `fog-sky-cost.spec.ts` measures the cost.
