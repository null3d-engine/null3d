# D-537: hex tiling reads each standard map three times

Status: decided and built.

Summary: `materials.standard` takes `hexTiling`, which reads each surface map through three copies on a triangular lattice and blends them by continuous cell weights. Each active map costs three reads in place of one. Strength 0 draws the plain read byte for byte. On a Mac's GPU at 1920 × 1080 with four maps, it added 1.71 ms on WebGPU and 1.85 ms in compatibility mode. The WebGL2 delta varied from 0.7 to 2.6 ms with the GPU clock state.

## Question

How should the standard material hide the repeat of a tiled map? It must add no shader variant for every material that uses it. This record also sets what the technique costs on each GPU path and where scenes use it.

## Rule

- Every surface map that shades the surface reads through the same three-cell lattice and blend. The material's own map transforms apply first.
- A map that holds geometry or baked light keeps the plain read. This covers `bumpMap`, `displacementMap` with or without `parallax` and beside a normal map, `lightMap` and `lightMapDirection`. A height map moves vertices or depth on the mesh's grid. A light map belongs to a baked layout. Turning either per cell would break the geometry or bake it describes. A standard material with one keeps the plain read while `hexTiling` is set. A decal ignores `hexTiling` too. So does a material whose alpha cuts holes: the shadow and motion shaders read its map once, and turned holes would not match them. A custom material rejects it in a development build.
- The setting is a pair of material values, not a shader permutation word. A scene without hex tiling holds no code for it ([D-566](D-566-shader-parts-on-first-use.md)). In a scene with it, a material without it pays the branch that skips it and no extra reads.
- Strength runs from 0 to 1. A strength of 0 draws exactly as hex tiling off. Scale is above 0. Defaults are strength 1 and scale 1, one cell to a map repeat.
- On tiled stone, plaster and ground standard materials, setting `hexTiling: true` is the default practice. Leave it off for directional maps such as wood grain, cloth weave, cutout cards, foam and decals. The engine default stays false so those maps keep their own grid.
- WebGPU, WebGPU compatibility mode and WebGL2 draw the same image. The setting works on every preset. The engine adds no preset switch: a scene turns it off on a Low preset or at the governor's lowest tier when its measured frame rate needs it, as Island does.

## Data

| Measure | Off | On | Device and browser |
| --- | --- | --- | --- |
| Repeat difference across one map repeat, left wall of the test sketch, 320 × 180 (mean RGB levels) | 3.7 | 31.5 | Mac, Chrome, WebGPU, compatibility mode and WebGL2 |
| Pixels that differ between strength 0 and off (320 × 180) | 0 | 0 | Mac, Chrome, all three paths |
| Isolated map change share at 320 × 180, normal / roughness / occlusion | 0 | 0.88 / 0.49 / 0.064 WebGPU; 0.87 / 0.49 / 0.054 compatibility; 0.87 / 0.42 / 0.006 WebGL2 | Mac, Chrome, `?maps=normal`, `roughness`, `ao` |
| Pixels that change on a bump, displacement (alone, or beside a normal map, with or without parallax) or light-map material | 0 | 0 | Mac, Chrome, all three paths |
| Anisotropy map change share, 320 × 180, constant direction map | 0 | 0.85 WebGPU, 0.85 compatibility, 0.84 WebGL2 | Mac, Chrome, `?maps=anisotropy` |
| Mean channel difference from WebGPU, same picture (levels out of 255) | 0 | 0.36 compatibility, 0.76 WebGL2 | Mac, Chrome |
| Pixels that differ from WebGPU by more than 16 levels at 320 × 180 | 0 | 0 compatibility, 0.017% WebGL2 | Mac, Chrome |
| GPU time, 1920 × 1080, High preset, four maps (color, normal, metalness-roughness, occlusion), first run at load 2.9 to 4.4 | 2.697 ms WebGPU, 2.772 ms compatibility, 5.099 ms WebGL2 | 4.407 ms WebGPU, 4.622 ms compatibility, 7.662 ms WebGL2 | Mac, Chrome, parked timing page, 8 alternating rounds of 1 s |
| GPU time added per pixel, four maps | 0 | 0.82 ns WebGPU, 0.89 ns compatibility, 1.24 ns WebGL2 | Same run |
| GPU time, anisotropy map alone, High preset, load 6.7 to 8.4 | 3.073 ms WebGPU, 3.136 ms compatibility, 4.162 ms WebGL2 | 3.697 ms WebGPU, 3.709 ms compatibility, 4.170 ms WebGL2 | Mac, Chrome, same page with `?maps=anisotropy` |
| Island golf turf, close view, 640 × 360, pixels differing by more than 1 level between hex off and on | 0 | 55% | Mac, Chrome, WebGPU, High preset |

The repeat, isolation, anisotropy and ignored-map figures compared pairs of pictures of `tests/pages/sketches/hex-tiling-sketch.ts`. The picture tests now hold the same pictures, and a card cut by its map's alpha, which these figures do not include. The four-map cost comes from `tests/pages/hex-cost.html` and `tests/image/hex-cost.spec.ts`: the sketch fills the view with a standard material and toggles `hexTiling` on one material in eight alternating rounds of one second after a four-second warm-up. The off path made 4 map reads per pixel and the on path 12.

The four-map figures came before a change to the anisotropy map's reads, and the anisotropy figures after it. A second four-map run at load 4.4 to 6.9 gave 2.742 to 4.332 ms on WebGPU, 2.580 to 4.673 ms in compatibility mode and 2.747 to 3.420 ms on WebGL2. A third WebGL2-only run at load 3.0 gave 4.232 to 6.447 ms. The WebGPU and compatibility deltas held between 1.6 and 2.1 ms. The WebGL2 delta moved with the GPU clock state, from 0.7 to 2.6 ms. The anisotropy run at load 6.7 to 8.4 measured WebGPU and compatibility deltas near 0.6 ms. Its WebGL2 sides were within 0.01 ms, so that figure does not resolve the cost on WebGL2.

The lattice hash, weights and continuity checks, and the anisotropy direction fallback, live in `tests/lib/hex-lattice.test.ts`. They mirror the arithmetic in `lit.wgsl`. The image tests execute it on each GPU path. What a material with hex tiling off pays against an engine without the option was not measured.

## Look

The test sketch's wall repeats a bright fleck and a wavy light-and-dark pattern every tile when off. With hex tiling on, the flecks fall at different angles and positions in each cell. The wavy bands cross without a grid, and the three-cell weights leave no seam. The normal map keeps the same cells as the color map, so the relief of each cell turns with its color. Strength 0 or `hexTiling: false` restores the old picture exactly.

A material with a bump map, a displacement map with or without parallax and even beside a normal map, or a light map stays on the plain read. Its relief and baked light therefore stay aligned with its color map. The picture test `hex-tiling-fixed` holds each against its picture with hex tiling off.

The anisotropy map turns each tap's direction back into the map's first coordinates before the blend. Where the turned directions cancel, the lobe fades by the summed length of the blended vector. A sum shorter than a small threshold takes the first tap's direction, so a zero direction never reaches the shading. The test map points one way everywhere, so its cells cancel in many places; the picture changes and draws a valid direction on all three paths.

Island's golf turf uses a standard material with a tiled `grain` map; it sets `hexTiling: true` and turns it off on the Low preset and at the governor's lowest tier. A close view of the turf at 640 × 360 changed 55% of pixels by more than one level between hex off and on; The town's code-built plaster, rubble, ashlar, tile and road-grain materials set it too, so the fallback surfaces use the same reads when the scan files are absent. The plaza's fan map keeps the plain read: its fan is the paving motif and must stay on the plaza's grid. Cafe linen, sea foam, palm flags and tree foliage cards keep the plain read as cloth, shoreline lace and cutout cards. Creek's standard materials carry no tiled maps: its walls, quays and ground use custom surface shaders, so there is nothing there for standard-material hex tiling to read.

## Decision

Hex tiling is a standard-material option, `hexTiling: true | { strength, scale }`. Its two values sit in parameters 78 and 79 of the row's `light_map_bake` `vec4f`, which spans parameters 76 to 79. `LIGHT_MAP_BAKE_SCALE` is 76 and `OCCLUSION_DIRECT` is 77. The light map scale's own values are parameters 68 and 69 in another `vec4f`. An occlusion map that is a [surface mask](D-540-surface-masks-by-rule.md) reads once, without cells.

The shader places a triangular lattice over each map's coordinates. Each cell takes a hash of its index for a rotation and offset. The pixel takes the three cell centers of its Delaunay triangle, with continuous barycentric weights. Each surface map blends three explicit-gradient reads.

Normal maps bend through each tap's turned frame. The clear coat normal map reuses its tap reads. The anisotropy map reads three times and turns each tap's direction back into the map's first coordinates before blending. Its strength fades with the summed vector length, and a short sum takes the first tap's direction. Sheen and anisotropy share the specular color slot, so only the slot's active family reads it.

A strength of 0 or a bad scale returns one plain read. The shader adds no permutation word. Three GPU paths agree within 0.76 mean levels. Compatibility mode has no pixels over 16 levels apart, and WebGL2 has 0.017%. Strength 0 is byte-identical to off on every path.

Rejected: a gamma-space blend of three reads without explicit gradients, which blurs mip selection and cannot turn normal maps with their cells. Also rejected: a per-map shader feature word, which adds builds to every phone for no runtime saving. Turning height, displacement or light maps through hex cells was rejected: it would move geometry or baked light across cell boundaries. Those materials keep the plain read, and a picture test holds them against hex tiling off.

## Consequences

- `crates/null3d-render/src/materials.rs` holds `HEX_TILING_STRENGTH` and `HEX_TILING_SCALE`, with defaults 0 and 1.
- `crates/null3d-shaders/wgsl/object_parts.wgsl` holds the lattice, hash, blends, normal and anisotropy turning. `globals.wgsl` and `mesh.wgsl` carry the two values to the shader. The core gives a material with a height map, a light map, a decal's projection or a cutout a negative strength, which the shader takes for none.
- `packages/engine/src/scene/resources.ts` takes `hexTiling` in `StandardValues` and `set`, validates it, and writes the two values. It excludes it from decals and rejects it on custom materials in development builds. `materials.test.ts` covers the values, live changes, errors and decal handling.
- Tests: the picture tests `hex-tiling` and its variants draw the setting off, on, at strength 0 and 0.5 and at double scale, each map alone, and the materials that ignore it. Strength 0 and the ignored set are held against the pictures with hex tiling off. `tests/lib/hex-lattice.test.ts` covers the lattice and the anisotropy fallback, and `materials.test.ts` the values, live changes, errors and decals. `tests/pages/hex-cost.html` and `tests/image/hex-cost.spec.ts` time the four-map and anisotropy walls.
- Docs: [Materials](../../docs/api/materials.md#hiding-a-repeating-map), [Materials, pipelines and transparency](../../docs/concepts/materials.md), and the mapping notes for three.js ports. The engine skill's materials table and quick reference name `hexTiling` and its default practice.
- Island's golf turf and fallback road and town surfaces use it.
