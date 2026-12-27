# D-540: Surface masks share the occlusion map slot and a spare row float

Status: decided and built. Task: #931.

Summary: moss, dirt, rust and edge wear run from one shared RGBA8 mask per material: ambient occlusion in red, signed curvature in green, porosity in blue and lowness in alpha. The mask fills the existing occlusion map slot, and the four rule amounts pack into two spare row floats, six bits each. No texture unit, binding, row float or shader permutation word is added. The core's WebGPU wasm is 529.2 of 535 KB on the branch's base, and WebGPU start is 264.7 of 273 KB; the shared head carries 533.4 of 535 KB and 279,552 B after its other surface work.

## Question

How can the standard material draw moss on top faces, dirt low and in cavities, rust streaks down porous vertical faces and pale wear on convex edges from a shared bake, within WebGL2's 16 texture units, WebGPU's 16 sampled textures per stage and the core's row and size budgets?

## Rule

- The mask adds no texture unit, binding, sampler, material row float or shader permutation word.
- A material without `surfaceMasks` pays no fetch and runs none of the rule code. A material with a mask runs the rules while its packed amounts are above zero.
- WebGPU, compatibility mode and WebGL2 run the same world-space WGSL rules before lighting, so their pictures agree.
- The asset tool bakes the map from a model's shape, normals and texture coordinates, with deterministic bytes.
- The rules are on where a mask exists. A sketch may change their amounts or turn them off at run time, never as a build-time option.
- A material's occlusion is its mask's red channel. It takes `aoMap` or `surfaceMasks`, never both.

## Data

WebGL2's standard material with maps reads 15 of 16 texture units in its most loaded fragment build, and WebGPU's `standard_maps` fragment stage declares 16 sampled textures. A ninth map binding has no room on either path.

| Measure | On the branch | Where |
| --- | --- | --- |
| Standard material texture units on WebGL2 | 15 of 16 | 15 of 16 | shader program table |
| Standard material sampled textures on WebGPU | 16 | 16 | WGSL bindings |
| Material row floats | 152 | 152 | material row |
| Shader permutation words | unchanged | unchanged | shader list |
| Core wasm, WebGPU, Brotli | 529.2 KB of 535 KB | size report |
| Core wasm, WebGL2, Brotli | 521.3 KB of 528 KB | size report |
| Start, pipelined WebGPU, Brotli | 264.7 KB of 273 KB | size report |
| Start, pipelined WebGL2, Brotli | 249.2 KB of 273 KB | size report |

A 512-texel RGBA8 mask takes 1.0 MiB, or 1.33 MiB with its mip levels. A 256-texel mask takes 256 KiB, or 341 KiB with mips. The bake of the Island prop model's teak material wrote a 3.0 KB PNG at 256 texels with about 100% coverage.

The fragment shader reads the mask in the occlusion map's existing sample, evaluates two 3D value-noise lookups and one 2D value-noise lookup for the patches and streaks, and updates base color, roughness, metalness and occlusion before lighting. The branch that reads the amounts runs only for a live occlusion map; a material with no occlusion map reads nothing.

How the data was produced: `bun run build` and `bun run build:check-size`, the shader program table test, and the browser mask rules test on the three GPU paths.

## Look

The mask keeps the surface's own texture and shape. Dirt darkens and warms low faces and cavities, rust draws red-brown streaks down porous vertical faces, moss turns top faces green and cuts their metalness and occlusion, and wear lightens convex edges and lowers their roughness. The rules layer in that order, so a top edge can carry wear over dirt and moss. The same mask's red channel keeps the crack shading that `aoMap` gave before. The browser test compares each rule's masked surface against an unmasked control and finds each layer in its expected direction on all three GPU paths.

## Decision

1. **One RGBA8 linear mask per material.** Red is ambient occlusion, green is signed curvature with 0.5 flat, above 0.5 convex and below 0.5 concave, blue is porosity and alpha is lowness from the model's top to its bottom.
2. **Reuse the occlusion map slot.** `materials.standard({ surfaceMasks: { texture, moss, dirt, rust, wear } })` binds the mask in the occlusion slot and reads red as occlusion. A material warns with E1217 for `aoMap` beside `surfaceMasks`, and `setMaps` refuses `aoMap` on a masked material.
3. **Pack the four rule amounts into row floats 78 and 79.** Each amount takes six bits. Moss, dirt and rust share float 78, from the lowest bits up, and wear takes float 79. The largest value, 262,143, stays small and exact as a 32-bit float. The shader converts each float to an integer directly. Both floats sit in the row's light map bake vector, which already had two spare floats beside its scale and occlusion direct shade.
4. **One world-space rule block in the standard material's maps template.** The rules use the fragment's world position, the normal after normal mapping, the mask channels and value noise. Moss gathers on upward faces and leans toward occlusion, dirt gathers on low and cavity areas, rust follows vertical porous faces in stretched streaks, and wear follows convex curvature. No new permutation word is needed because the branch is inside the existing maps template.
5. **Runtime control.** `material.setSurfaceMasks(amounts)` changes any subset of amounts and `material.setSurfaceMasks(false)` sets them all to zero while the red channel still shades occlusion. Calling it on a material created without masks throws E1217 in a development build.
6. **Asset bake command.** `bunx @null3d/cli assets masks <model> <folder>` writes `<model>_material_<n>_masks.png` and `<model>_masks.json`. It rasterizes each material's UV triangles, bakes signed curvature from welded vertices and from sharp edges across all material primitives, bakes occlusion from concave cavity, takes porosity from one option and lowness from model height, and pads uncovered texels from their neighbors.

Rejected:

- **A ninth map slot.** WebGL2 leaves one unit and WebGPU declares no binding for it. A runtime branch would still need a binding or a new template build.
- **A new vec4 in the material row for the amounts.** It would grow the row by 16 bytes, about 16 KiB for 1,024 materials, and risk the core wasm budget. Spare float 78 was already there.
- **An 8-bit amount per channel in the mask's unused channels.** All four channels carry surface data, and the material row has the spare floats.
- **All four amounts in one float.** One float can hold 24 bits exactly, but the second spare float is free and two smaller packed integers leave more headroom.
- **An option for the author to omit the rules at build time.** A scene with masks gets the rules; runtime amounts give the speed control.

## Consequences

- `materials.standard` takes `surfaceMasks`, `material.setSurfaceMasks` changes amounts or turns the rules off, and `SurfaceMaskOptions` and `SurfaceMaskAmounts` enter the engine API and its snapshot.
- The asset tool has a new `masks` step with a CLI page, asset pipeline guide section and tests. The bake is deterministic and has options for size, UV set, porosity, curvature strength and edge fade width.
- The material docs and the AAA skill table name the option and the bake command. The guides never name a showcase or a pull request.
- The standard material's maps template and the material row helper gain the rule code and the mask read; a material without masks takes the same branch it took before.
