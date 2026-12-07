# D-258: Directional light maps, and reading Needle's light maps

Status: decided by the helper of M3-F4, for the owner's review. Built: the second mip level, the
shader weighting, the glTF reader, the picture test and the memory table. Also built: the browser
test of the second level, the cost page with its figures, and the comparison with Needle's
viewer. Task: M3-F4.

Summary: A directional light map carries the light's direction in the light map texture's second
mip level, at half the radiance's sides. The radiance and the direction share one texture, one
binding and one WebGL2 texture unit. The map costs a quarter more GPU memory than a plain one. The
direction is a unit vector in world space. The shader weights the baked light by the surface's
half-Lambert term against the bake's. A normal map's relief then reacts to the baked light, and a
surface that faces as the bake did keeps its light. The loader reads `NEEDLE_lightmaps` and each
node's Needle `MeshRenderer`. These give a light map its RGBM decode, the second texture
coordinates and its own scale and offset.

## Question

A light map stores the light that reaches each texel, but not where it came from, so a normal map
cannot bend it and a scene lit by a bake looks flat. Which form carries the direction, how does it
reach the shader without another texture unit on WebGL2, and how does a light map that Needle's
viewer made reach the material that draws it?

## Rule

M3-F4's done criterion: a `NEEDLE_lightmaps` file draws as Needle's viewer shows it, the extra cost
is about 0.1 ms, and the light map takes at most twice the memory of a plain one. A plain light
map must draw the same picture whether or not the engine reads directions.

## Owner's ruling

Owner, 31 October 2026: a like-for-like comparison with Needle's viewer is owed before this task
closes. A frame of the viewer's own sample scene does not settle the done clause. Build a
comparison of the same file on both sides, and let it say what it settles. <!-- outside date -->

## Data

| Measure | Plain light map | Directional light map | Device |
| --- | --- | --- | --- |
| File bytes, per texel | 3 (`rgb8`) | 6 (`rgb8` and 3 direction bytes) | none |
| GPU bytes, 1,024 x 1,024, `rgb8` radiance uploaded as RGBA8 | 4,194,304 (4 MiB) | 5,242,880 (5 MiB) | none |
| GPU bytes, 1,024 x 1,024, `rgba16float` radiance | 8,388,608 (8 MiB) | 10,485,760 (10 MiB) | none |
| GPU bytes, 4,096 x 4,096, `rgb8` radiance uploaded as RGBA8, at any `scale` | 67,108,864 (64 MiB) | 83,886,080 (80 MiB) | none |
| GPU bytes, 4,096 x 4,096, `rgba16float` radiance | 134,217,728 (128 MiB) | 167,772,160 (160 MiB) | none |
| Ratio | 1.00 | 1.25 | none |
| GPU time per frame, 1600 x 900, WebGPU | 3.56 ms | 3.70 ms | Chrome on a Mac, 2 December 2026, load 7.1 |
| GPU time per frame, 1600 x 900, compatibility mode | 1.75 ms | 2.12 ms | Chrome on a Mac, 2 December 2026, load 6.6 |
| GPU time per frame, 1600 x 900, WebGL2 | 10.35 ms | 10.76 ms | Chrome on a Mac, 2 December 2026, load 6.1 |

The GPU figures count the two levels that `assets.loadLightMap` makes: the radiance at level 0,
and the direction at level 1 at half the radiance's sides. They are what the texture store holds
for a texture of that size and format, not an estimate from the file. A 4,096 x 4,096
`rgba16float` map takes 160 MiB, of which the direction's level takes 32 MiB. An `rgb8` map keeps
its 8-bit texture at any `scale`, which materials apply where they sample it
([D-412](D-412-split-baked-light-format.md)). The loader samples
the direction once to the level's size, so it holds no radiance-sized resampled array and no
full-size temporary.

A 1 x 1 radiance has no second mip level. The GPU allows as many levels as the largest side's
chain has, and a one-texel side has one. Such a map keeps its direction in a second texture of the
light map's own array. The material reads it through the light map's array.

The `lightmap-cost` page gives the cost in Chrome on a Mac's GPU. The page draws 24 lit
quads that fill a 1600 by 900 view once, so every pixel shades one fragment. The plain and
directional builds swap in turns for four rounds each, and the order reverses on alternate
rounds. Before the timing the page draws one frame of each side and compares them. The direction
moves 55.70% of the pixels on WebGPU, 55.46% in compatibility mode and 55.48% on WebGL2, so it
reaches the shader on every path. The direction adds 0.14 ms on WebGPU, 0.37 ms in compatibility
mode and 0.41 ms on WebGL2. The load sat between 5.6 and 7.1 through the runs. The absolute times
are higher than the October run's because the page and the engine changed, so only the deltas are
comparable. [20261202-162900-lightmap-cost](../tested-devices/macbook-pro-chrome/20261202-162900-lightmap-cost.md)
holds the run. The page draws the direction as a distinct texture. Those figures cover the
shader's direction branch, which runs the same arithmetic as the second level's branch. The
browser test `lightmap-direction.spec.ts` covers the second level itself.

The comparison with Needle's viewer is built, as the owner's ruling asks, and
[20261101-160830-needle-viewer-comparison](../tested-devices/macbook-pro-chrome/20261101-160830-needle-viewer-comparison.md)
holds both pictures and their difference. The viewer loads the same reduced `scene.gltf` through
the `needle-engine` element's `src` attribute, and the engine draws it through
`tests/pages/sketches/needle-viewer-sketch.ts`. The viewer reads the file's `Capture Camera` node
for its camera, its 55-degree field of view and its near and far planes. The sketch carries that
pose as constants of its own, so the two sides agree today, but a change to the node alone would
desync them. Neither side adds a light, an ambient light, an environment or a tone curve, and both
scale the exposure by one, so the baked light is the only light in both pictures.
`tools/needle-viewer-compare.ts` takes both pictures and reports the difference.

The engine's WebGPU picture differs from the viewer's at 0.051% of the pixels past the image tests'
threshold, compatibility mode at 0.025% and WebGL2 at 0.052%, all inside the 0.1% that the image
tests allow. At one step in 255 they differ at 8.486%, 5.121% and 8.400%, which is the dithering
and the rounding of surfaces that agree within a step. The pixels past the threshold lie on the
roof slab's and the wall's edges, where the two renderers smooth an edge with their own samples.

The comparison covers the plain light map alone, because the reduced sample carries no direction
texture; the direction rests on the cost page's movement between the plain and directional builds,
the browser test of the second level, and the Rust test, not on the viewer. A viewer comparison of
it needs a sample with a direction texture.

The comparison settles the done clause's picture: the reduced `NEEDLE_lightmaps` file draws as
Needle's viewer shows it. A wrong RGBM decode would change the brightness, and a wrong coordinate
set, scale or offset would smear the bake. The pictures show neither. The residue is the two
renderers' edges and their rounding, not the light map.

## Decision

- The direction travels in the light map texture's second mip level, at half the radiance's sides.
  Level 0 holds the radiance. A shader reads the radiance at explicit level 0 and the direction at
  level 1 through the light map's own binding and layer. A directional map therefore needs no
  second binding, no shader variant and no WebGL2 texture unit of its own.
- The loader makes the two-level texture from data, so the texture memory budget keeps both
  levels: a texture whose texels come from a file can drop its largest levels, which would take
  the direction with it.
- The materials' row keeps the direction in the spare float of the transmission's vector. When
  the direction texture is the light map's own handle, the value is a sentinel plus the mip level;
  a distinct direction texture keeps the layer encoding, with the shared unit on WebGL2.
- The direction is a unit vector in world space, one per texel. A bake tool knows the world, and a
  world-space direction needs no tangent frame at bake time, unlike the tangent-space form that a
  Unity bake uses.
- The shader weights the baked light by `(1 + dot(n, d)) / (1 + dot(n0, d))`. Here `n` is the
  shaded normal and `n0` the mesh's own, so the weight is the ratio of the two half-Lambert terms.
  A surface with no normal map is unchanged, since the ratio is one. The weight touches the light
  map's light alone, not the environment's or the ambient light's.
- The stored direction `d` passes [D-450](D-450-light-mapped-surface-shading.md)'s guard first.
  The guard mirrors a direction below the surface into its hemisphere and leans a short one to
  `n0`. The bake's term is then at least a half, and the weight lies from 0 to 2.
- A light map's scale and offset are its own, as three.js's `texture.repeat` and `texture.offset`
  are, so a bake can place each mesh's map apart from the other maps. The materials' row holds a
  vector of four floats for that transform.
- The glTF reader reads `NEEDLE_lightmaps.textures` for entries of the light map kind, and each
  node's `MeshRenderer` in `NEEDLE_components` for the map's index and its `lightmapScaleOffset`.
  The texture keeps its bytes in linear color, and the material decodes the RGBM texels: each color
  times the texel's alpha times 8, then the sRGB transfer. The map reads the second texture
  coordinates, and a mesh without them reads its first, as Needle's viewer does.
- A node that places a light map of its own takes a material of its own, since one glTF material
  can be drawn by many nodes with different bakes. The loader caches the material by material,
  variant, map and transform, so nodes that place their maps alike share one.

## Options rejected

- **A second texture of the radiance's size.** Both share one array and one binding, but the
  direction takes as many texels as the radiance, so the map costs twice the memory of a plain
  one. At 4,096 x 4,096 in `rgba16float` the direction alone takes 128 MiB, and the loader also
  holds a resampled direction array and a full-size temporary. The second level costs a quarter as
  many texels.
- **The direction in the radiance texture's alpha or low bits.** Eight bits carry one axis at best,
  and the low bits of an 8-bit radiance band before the direction is usable.
- **An `rgba16float` radiance with the direction in its alpha.** One texture and no second
  binding, but the direction needs two axes and 16 bits cannot hold two 8-bit axes at the
  precision a half float keeps, and the radiance would lose its sRGB path.
- **A map slot of its own.** A ninth slot grows every material's map table, the flags that name
  each map's coordinates and the bind groups of every build, for a map that one material in a
  scene has.
- **A tangent-space direction, as Unity bakes it.** It needs the bake to know each mesh's tangent
  frame, which a bake outside the engine does not have, and a normal map would then need the same
  frame at draw time.

## Consequences

- `materials.standard` takes `lightMapDirection`, `lightMapOffset`, `lightMapRepeat` and
  `lightMapDecode`. `assets.loadLightMap` gives `directionTexture` beside the radiance's texture,
  which is the same texture for a map with a second level, and the [baked light data
  guide](../../docs/guides/baked-light-data.md) shows both.
- The material row is 592 bytes (`MATERIAL_BYTES`). The light map's transform is the `vec4f` at
  floats 68 to 71 (`LIGHT_MAP_SCALE` and `LIGHT_MAP_OFFSET` in `crates/null3d-render/src/materials.rs`).
  The shader's fragment stage reads the light map's transform and direction layer only for a
  material that has a light map.
- `NEEDLE_lightmaps` and `NEEDLE_components` join the extensions that the loader reads, and the
  [assets page](../../docs/api/assets.md) names what each gives.
- The guards: the picture test `needle-lightmap` holds the decode and the placement still, and a
  unit test parses the reduced real sample's fields. A texture-store test keeps both levels of a
  data texture under the budget and refuses a second level of a one-texel texture. A material
  test covers the sentinel and the light map that is not ready, the browser test
  `lightmap-direction.spec.ts` requires the second level to move the picture, and a material test
  covers each option's refusal.
- The viewer comparison is `tools/needle-viewer-compare.ts`. It needs a checkout of
  madjin/lightmap-tests at the pinned commit, starts the viewer and the dev server, and writes both
  pictures, their diffs and a JSON record. The reduced sample carries the capture camera as a node,
  so the viewer and the sketch take the same pose. The viewer reads a node's colliders too, so the
  sample keeps no collider whose mesh index the reduced file lacks.
