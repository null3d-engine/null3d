# D-545: Far sun shadows from a height map

Status: decided and built.

Summary: A terrain's height map casts the sun's shadow past the last shadow cascade. Lit surfaces beyond the cascades trace the map toward the sun, and the volumetric fog's light step runs the same trace for each air cell, so far hills and mountains shade land and evening air. The map takes a layer of the light tables, and the trace code joins the sun's shadow shaders when a scene sets a map.

## Question

How do hills and mountains beyond the shadow cascades shade the land and the air, on every GPU path, without costing a scene that has no height map?

## Rule

- Land past the last cascade shows the sun's shadow of any hill or mountain in the terrain's height map.
- The shadow falls on lit surfaces that receive shadows, terrain and water included, and on the volumetric fog's air. Surfaces with `receiveShadows` off, the sky, reflections, the bounce light and the fog past the volumetric grid's reach keep their light, and the record says so.
- A scene without a height map runs no trace. Its lit shaders that do not join the sun's soft shadow code keep their old shadow settings and carry none of the trace code; the sun-join shaders and the volumetric fog shader carry the trace code and a 48-byte `SunLand` block. A terrain gives its map by itself; a scene can give one with `scene.setHeightMap`, and clear it with `null`.
- The trace follows the sun and the ground with no cached map to rebuild or stale frame.

## Data

Each height-map sample is one texel in the corner of layer 3 of the light tables, uploaded as a half float in red, up to 256 samples a side. A terrain resolution above 256 blends down to 256. The layer is always part of the shared array, so the probes and the light images move from layer 3 to layer 4. The array starts at least 256 texels a side when a height map is set.

| Quality preset | `landShadowSteps` | Fog |
| --- | ---: | --- |
| Low | 0: no far shadow | none |
| Medium | 20 | 32 slices |
| High | 24 | 64 slices |
| Ultra | 32 | 96 slices |

The trace covers only the part of a ray that the ground can shade. That part starts at the receiver, or where the ray enters the map's square, and ends where the ray leaves the square or passes the map's highest point, whichever comes first. A ray with no such part takes no step. Each step is 1.9 times the ray's height above the ground, at least the map's sample spacing, and at least an even share of the length that is left, so the steps always reach the end. A ray that meets the ground stops there. The edge eases over 0.5 m, and a ray starts 0.5 m above the larger of its receiver and the height map, so a coarse terrain mesh does not shadow itself.

A step longer than the ray's height above the ground can jump over a hill's shoulder, and a shorter one costs reads. With steps from 1.2 to 2.5 times the height, the misses on uneven ground stay the same. Behind one steep hill, 2.5 times leaves up to a quarter of the shade lit with some step counts, and 1.9 times leaves at most a tenth.

This table compares the trace with samples of the same ray every 3 m, over 1,800 m of ground with 256 samples a side, for four bearings of the sun at each height. "Missed" is the share of the shaded ground that the trace leaves lit, over the range of sun heights from 4 to 35 degrees. "Reads" is the mean of the height map's reads for each ray over those suns, and the most that one ray took.

| Preset | Island with hills of 190 m: missed | Reads | Made-up ridges of 250 m: missed | Reads |
| --- | ---: | ---: | ---: | ---: |
| 16 steps, on no preset | 7.0 to 10.6% | 7.2, at most 17 | 2.8 to 4.4% | 5.1, at most 17 |
| Medium | 5.7 to 8.4% | 7.7, at most 21 | 2.1 to 3.4% | 5.2, at most 21 |
| High | 4.8 to 7.1% | 8.0, at most 25 | 1.8 to 3.0% | 5.4, at most 24 |
| Ultra | 3.7 to 6.6% | 8.6, at most 33 | 1.5 to 2.5% | 5.7, at most 30 |

What is missed is mostly the thin edge of a shade that grazes a crest.

These figures are for the ground. The fog traces from the air, where the ray starts high and its first steps are long, so it misses more of a small shade: over the same island at High and a sun of 10 degrees, 4% of the shade at 15 m above the ground, 5% at 50 m and 30% at 100 m, where only 0.5% of the air is in shade.

The first trace spread its steps, growing evenly, over 1.6 times the ground's side, whatever the sun's height. Most of its steps fell past the end of the useful part, and the first ones were long: at High on the island it missed from 12% of the shade at a sun of 4 degrees to 47% at 35 degrees, for 8.3 mean reads and at most 21. The new trace misses two fifths of that at the lowest of these suns and a seventh at the highest, for fewer mean reads at High and Ultra. At Medium its mean is 7.7 reads against 7.0.

The processor copy of the trace in [`land_shadow.rs`](../../crates/null3d-render/src/land_shadow.rs) has unit tests: a hill shades a valley floor at a 20-degree sun, flat ground stays lit, a low sun shades farther than a high one, an extreme low sun shades farther and misses a point outside the map, a point outside the ground stays lit, the intensity scales the shade, a sun below the horizon leaves none, every preset's steps shade nine tenths or more of the center of a valley, no ray reads more often than its steps and the ground under it, and the shader uniform has its layout. One test compares each preset with fine samples over rough ground, for suns at several heights and bearings, and holds the share that it misses. Another holds the shader's own lines to the copy. `LightTables` has a unit test that the height map takes layer 3 and keeps its width.

### Measurements

These come from a Mac with an Apple GPU, on a scene like that of the picture tests, before three later
changes: the far shadow takes the sun light's own `shadow.intensity`, the fog holds its color
over near things, and the trace took the steps above. The figures of the hill's shadow belong to the
trace with even steps.

- The hill's shadow on the valley floor leaves a median 1.2% of the light of the same scene without
  a far shadow. The brightest square has 4.5% at 16 steps and 1.5% at 24 and 32. Squares outside the
  shadow keep all of their light.
- In dark volumetric fog, the air in the middle of the hill's shadow keeps a median 36% of its light,
  and at most 49%. The fog's grid is coarse, and the lit air in front of the shadow adds its own light.
- Where the last cascade fades out and a box also shades the floor there, the floor keeps about 4% of
  the light that the box's shadow alone leaves. With the two fades multiplied instead, it kept 25%.
- The GPU check timed two demo scenes without a height map. At Medium they took 3.25 ms against
  3.28, and 8.64 against 8.24, and at High 5.30 against 5.21, and 11.39 against 11.33. The check
  read all four as the same, one of them with a noise of 15%.
- No figure exists for the GPU time of a scene that traces a map, on any preset. By the code, a lit
  pixel or a fog cell past the cascades reads the ground once, and then once for each step until its
  ray meets the ground, leaves the map or rises above its highest point.

### Tests

The picture tests `far-hill-floor`, `far-hill-floor-band`, `far-hill-air` and `far-hill-air-band` draw
the hill's shadow on the floor and in the fog. The two `band` views put the cascades' fade inside the
shadow, where multiplied fades would show a light stripe. The unit tests of `land_shadow.rs` cover the
steps of every preset that draws the shadow.

## Decision

- The trace runs in the fragment stage of lit receivers and in the fog's light step, from a height map in the light tables' layer 3. A cached sun-space shadow map was rejected: it needs a new pass and pipeline on both render paths, a rebuild when the sun or map changes, and a second texture for its result. The trace runs only in pixels past the last cascade's fade start and in the fog's grid cells past that start, so near pixels do no trace reads, and the map needs no extra pass or pipeline kind.
- The height map is uploaded once when set, as half floats in red. `LightTables::set_height` converts and keeps it in engine memory, and a GPU loss uploads it again. The height value in a half float keeps 11 bits of precision, which is about 0.1 m at 200 m and 0.5 m at 1,000 m; the 0.5 m edge bias covers it. A 32-bit map layer would need another format and a wider copy path for no visible gain at the distances the shadow covers.
- The shadow starts past the last cascade and crossfades with the cascade shadow over the last cascade's fade band: the shared fade weight `w` blends `lit` to the height-map trace (`mix(lit, far, w)`), rather than fading the cascade to light and multiplying a second fade in. The old product `w * (1 - w)` left up to 25% light at the middle of the band when both shadows were dark. Within the cascades the shadow maps keep their finer detail. A surface past the last cascade gets the trace's shadow; a ray outside the ground stays lit.
- The sun light's own `shadow.intensity` weakens the far shadow as it does the cascades', and the
  map's `intensity` weakens it further. Otherwise a light with weak shadows would show full ones past
  the last cascade.
- With no cascades, from no shadow-casting directional light, `sun_soft_land_weight` is 0 and the trace does nothing; the feature supplements the sun's cascades rather than replacing them.
- Terrain gives its height map to the scene in `createTerrain` by default, with `farShadows: false` to opt out. It keeps the map object it gave, and `destroy()` or a failed material build clears the map only while the scene still holds that object, so a later custom map or another terrain's map stays. One map per scene: a later `scene.setHeightMap` replaces an earlier one. A scene that layers two terrains sets the larger map itself and passes `farShadows: false` to the ground.
- The trace code joins the shaders through the existing sun join (`sun_join.wgsl`), because the height map and clouds share the shadow settings extension and the same materials. A scene with a height map loads the join file at its first `setHeightMap` call, even with no soft edges or cloud shadows. `land_shadow_*` functions and the `SunLand` struct join as their own names. Base lit shaders outside the sun join keep their old shadow settings layout with no `land` field, while the joined shaders and the volumetric fog shader carry the field and the 48-byte `SunLand` block.
- The fog's light step reads the trace directly in its base build, so mountain shadows show in the volumetric grid on Medium and above. Low draws no volumetric fog. Its fade guard returns before the trace when the cascade weight is 0, and it crossfades `mix(lit, far, weight)` in the last fade band.
- Left out, and why:
  - The sky background has no frame group, so it cannot read the height layer. Its lighting is not shadowed by land.
  - The volumetric fog's apply step adds sun light past the grid's reach without shadows, and its own bind group has no frame group. That last stretch, beyond the volumetric grid's distance, keeps the sun. Extending the grid or giving the apply step a frame group would change the fog's bindings for every scene.
  - The non-volumetric fog's sun glow (`fog_color_along`) and the sky's sun glow are view-wide analytical terms; they have no place to look up a height map without a frame binding.
  - The sky's light, the environment map, the live bounce and the reflection probes are view-wide or screen-space values. A mountain shadow on the sky's diffuse light is a local effect, not a mean; a height-map shadow on the sky would need a spatial lookup that none of their inputs hold.
  - Surfaces with `receiveShadows: false` that use the cloud-only shadow build keep the clouds' shade and skip the height-map trace, since they receive no shadow from objects or terrain.
  - The terrain's own wall and mesh shadows inside the cascades are unchanged. The height map is a coarse grid and would add artifacts near the camera where the cascades already have the detail.
- `SunLand` has three vectors, 48 bytes, in the shadow settings. The base lit shaders that do not join the sun's soft shadow code have no `land` field and keep their old shadow-settings layout and bytes; the sun join build and the volumetric fog shader include the field and the trace code. The fog light shader's base build defines `LAND_SHADOW` for that field. A shadowed scene without a map pays the joined shader block only if it loads the sun join for soft edges or clouds, and pays no trace reads. The volumetric fog shader grows by the trace code wherever it is built, and its near cells inside the cascades return before any height fetch.

## Consequences

- `scene.setHeightMap` and `HeightMapOptions` are public, documented in [The environment](../../docs/api/environment.md#shadows-from-a-height-map), and added to the API snapshot.
- `landShadowSteps` and `farShadows` are public options, with the quality preset table and terrain reference updated. Low has 0 steps: no figure exists for the trace on a phone's GPU, and 0 also leaves the sun's joined shaders unloaded for a scene that needs them for nothing else. A project can set 16 on Low.
- [Shadows](../../docs/concepts/shadows.md#shadows-from-a-height-map) explains the rule and its limits; [The AAA look](../../docs/guides/aaa-look.md) lists the built techniques and removes the missing row for shadows past the last cascade.
- The picture tests draw no water. It receives the same lit shadow path as the terrain.
- On WebGL2, above Low, a scene with a terrain loads the sun's joined shaders, so its lamps with hard shadows
  read their tiles texel by texel instead of through the comparison sampler.
