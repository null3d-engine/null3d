# D-537: hex tiling reads each standard map three times

Status: decided. Task: #931, no visible texture repeat.

Summary: `materials.standard` takes `hexTiling`, which reads each surface map through three copies on a triangular lattice and blends them by continuous cell weights. Each active map costs three reads in place of one; strength 0 draws the plain read byte for byte, and every GPU path draws the same image. On a Mac's GPU at 1920 × 1080 with four maps, it added 1.71 ms on WebGPU, 1.85 ms in compatibility mode and 2.56 ms on WebGL2.

## Question

How should the standard material hide the repeat of a tiled map, without a new shader variant for every material that uses it, and what does it cost on each GPU path?

## Rule

- Every map that shades the surface reads through the same three-cell lattice and blend, with the material's own map transforms applied first.
- A map that holds geometry or baked light keeps its single read: `bumpMap`, `displacementMap` with or without `parallax`, `lightMap` and `lightMapDirection`. A height map moves vertices or depth, and a light map belongs to a baked layout; turning either per cell would break the geometry or bake it describes.
- The setting is a pair of material values, not a shader permutation word. A material without hex tiling pays the branch that skips it and no extra reads.
- Strength runs from 0 to 1, with 0 drawing exactly as hex tiling off, and scale is above 0. Defaults are strength 1 and scale 1, one cell to a map repeat.
- WebGPU, WebGPU compatibility mode and WebGL2 draw the same image, and the setting is available on every preset. A scene may set strength to 0 at run time when its measured frame rate needs it.

## Data

| Measure | Off | On | Device and browser |
| --- | --- | --- | --- |
| Repeat difference across one map repeat, left wall of the test sketch, 320 × 180 (mean RGB levels) | 3.7 | 31.5 | Mac, Chrome, WebGPU, compatibility mode and WebGL2 |
| Pixels that differ between strength 0 and off (320 × 180) | 0 | 0 | Mac, Chrome, all three paths |
| Mean channel difference from WebGPU, same picture (levels out of 255) | 0 | 0.36 compatible, 0.76 WebGL2 | Mac, Chrome |
| Pixels that differ from WebGPU by more than 16 levels at 320 × 180 | 0 | 0 compatible, 0.017% WebGL2 | Mac, Chrome |
| GPU time, 1920 × 1080, High preset, four maps (color, normal, metalness-roughness, occlusion) | 2.697 ms WebGPU, 2.772 ms compatible, 5.099 ms WebGL2 | 4.407 ms WebGPU, 4.622 ms compatible, 7.662 ms WebGL2 | Mac, Chrome, parked timing page, 8 alternating rounds of 1 s |
| GPU time added per pixel | 0 | 0.82 ns WebGPU, 0.89 ns compatible, 1.24 ns WebGL2 | Same run |
| Tests: `hex-tiling.spec.ts`, repeat and settings, parity | n/a | 4 passed in 13.2 s | Mac, Chrome, WebGPU, compatibility mode and WebGL2 |
| Core wasm after Brotli, size gate | 529.4 KB WebGPU, 521.2 KB WebGL2 (threaded) | passes, 99.0% of 535 KB and 98.7% of 528 KB | `bun run build:check-size` |

The repeat figures come from `tests/image/hex-tiling.spec.ts`, which draws `tests/pages/sketches/hex-tiling-sketch.ts` with `?hex=off`, `?strength=0`, `?strength=0.5` and `?scale=2`. The cost figures come from `tests/pages/hex-cost.html`, whose sketch fills the view with a standard material of four maps (`tests/image/hex-cost.spec.ts`), toggling `hexTiling` on one material in eight alternating rounds of one second after a four-second warm-up, with the quiet-window load between 2.9 and 4.4. The off path made 4 map reads per pixel and the on path 12. A second full run at load 4.4 to 6.9 gave 2.742 to 4.332 ms on WebGPU, 2.580 to 4.673 ms in compatibility mode and 2.747 to 3.420 ms on WebGL2. A third WebGL2-only run at load 3.0 gave 4.232 to 6.447 ms. The WebGPU and compatibility deltas held between 1.6 and 2.1 ms; the WebGL2 delta moved with the GPU clock state, from 0.7 to 2.6 ms.

## Look

The test sketch's wall repeats a bright fleck and a wavy light-and-dark pattern every tile when off. With hex tiling on, the flecks fall at different angles and positions in each cell, the wavy bands cross without a grid, and the three-cell weights leave no seam. The normal map keeps the same cells as the color map, so the relief of each cell turns with its color. Turning strength to 0, or hex tiling to false, restores the old picture exactly.

Island's park and golf turf uses a standard material with a tiled `grain` map; it sets `hexTiling: true`. The town's code-built plaster, rubble, ashlar and tile materials set it too, so the fallback surfaces use the same reads when the scan files are absent. Creek's standard materials carry no tiled maps: its walls, quays and ground use custom surface shaders, so there is nothing on them for standard-material hex tiling to read. Its largest standard-material surfaces are unmapped vertex colors.

## Decision

Hex tiling is a standard-material option, `hexTiling: true | { strength, scale }`, stored in the row's two spare floats of the light map scale's `vec4f` (parameters 78 and 79). The shader places a triangular lattice over each map's coordinates, gives each cell a hash of its index for a rotation and offset, takes the three cell centres of the pixel's Delaunay triangle with continuous barycentric weights, and blends three explicit-gradient reads of each surface map. Normal maps bend through each tap's turned frame, the clear coat normal map reuses the tap reads, and the anisotropy map turns each tap's direction back into the map's first coordinates before blending. A strength of 0 or a bad scale returns one plain read. The shader adds no permutation word.

The option costs three reads for every map that is active and a hash, sine and cosine for each cell that places a pixel's blend. That meets the three-read budget. The three GPU paths agree within 0.017% of pixels at a 16-level step, and the byte-for-byte identity at strength 0 meets the off rule. Rejected: a gamma-space blend of three reads without explicit gradients, which blurs mip selection and cannot rotate normal maps with their cells; a per-map shader feature word, which adds builds to every phone for no runtime saving; and hex tiling height, displacement or light maps, which would move geometry or baked light across cell boundaries.

## Consequences

- `crates/null3d-render/src/materials.rs` holds `HEX_TILING_STRENGTH` and `HEX_TILING_SCALE`, with defaults 0 and 1.
- `crates/null3d-shaders/wgsl/lit.wgsl` holds the lattice, hash, blends, normal and anisotropy turning; `globals.wgsl` and `mesh.wgsl` carry the two values to the shader.
- `packages/engine/src/scene/resources.ts` takes `hexTiling` in `StandardValues` and `set`, validates it, and writes the two values; `materials.test.ts` covers the values, live changes and errors. `tests/image/hex-tiling.spec.ts` covers the repeat, strength, scale and GPU-path parity.
- Docs: [Materials](../../docs/api/materials.md#hiding-a-repeating-map), [Materials, pipelines and transparency](../../docs/concepts/materials.md), and the mapping notes for three.js ports. The engine skill's materials table and quick reference name `hexTiling`.
- Island's park grain and fallback town surfaces use it. No reference picture changed on the Mac set: `demo-island` passed at its existing references on all three paths.
