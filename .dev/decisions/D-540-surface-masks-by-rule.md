# D-540: Surface masks share the occlusion map slot and a spare row float

Status: decided and built.

Summary: moss, dirt, rust and edge wear run from one shared RGBA8 mask per material: ambient occlusion in red, signed curvature in green, porosity in blue and lowness in alpha. The mask fills the existing occlusion map slot, and the four rule amounts pack into one spare row float, six bits each. No texture unit, binding, row float or shader permutation word is added.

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

| Measure | Value | Where |
| --- | --- | --- |
| Standard material texture units on WebGL2 | 15 of 16 | shader program table |
| Standard material sampled textures on WebGPU | 16 | WGSL bindings |
| Material row floats that the masks add | 0 | material row |
| Shader permutation words | unchanged | shader list |

A 512-texel RGBA8 mask takes 1.0 MiB, or 1.33 MiB with its mip levels. A 256-texel mask takes 256 KiB, or 341 KiB with mips. The bake of the showcase prop model's teak material wrote a 3.0 KB PNG at 256 texels with full coverage. The command `assets masks props.glb <folder> --size 256` made it, which is now `examples/showcase/island/masks/props-teak-masks.png`.

The fragment shader reads the mask in the occlusion map's existing sample, evaluates three 3D value-noise lookups for the patches and streaks, and updates base color, roughness, metalness and occlusion before lighting. A material with an occlusion map reads one more value of its row, which says whether the map is a mask. A material with no occlusion map reads nothing more. The rules have no measured GPU time yet.

## Look

The mask keeps the surface's own texture and shape. Dirt darkens and warms low faces and cavities, rust draws red-brown streaks down porous vertical faces, moss turns top faces green, grows more where occlusion is low and cuts their metalness and occlusion, and wear lightens convex edges and lowers their roughness. The rules layer in that order, so a top edge can carry wear over dirt and moss. The same mask's red channel keeps the crack shading that `aoMap` gave before. The picture test `surface-masks` uses a rolled camera. It sets each rule's surface beside the same surface without the rules, whose occlusion map is the same mask where red shades, and beside a face that the rule must leave alone. Its page also checks that rules which are off leave the red occlusion.

## Decision

1. **One RGBA8 linear mask per material.** Red is ambient occlusion, green is signed curvature with 0.5 flat, above 0.5 convex and below 0.5 concave, blue is porosity and alpha is lowness from the model's top to its bottom.
2. **Reuse the occlusion map slot.** `materials.standard({ surfaceMasks: { texture, moss, dirt, rust, wear } })` binds the mask in the occlusion slot and reads red as occlusion. A material throws E1217 for `aoMap` beside `surfaceMasks`, and `setMaps` refuses `aoMap` on a masked material.
3. **Pack the four rule amounts into one spare row float.** The row keeps each map's transform in two rows of three floats, and the masks take the spare fourth float of the first row of the occlusion map's transform. The float holds 0 for a material without a mask. For one with a mask it holds 1 plus the amounts at six bits each: moss from the lowest bits, then dirt, rust and wear. The largest value is 2 to the power 24, which a 32-bit float holds as a whole number. A mask whose rules are off still holds 1, so the shader knows a mask from an ordinary occlusion map.
4. **One world-space rule block in the standard material's maps template.** The rules use the fragment's world position, the normal after normal mapping, the mask channels and value noise. Moss gathers on upward faces and grows more where occlusion is low, dirt gathers on low and cavity areas, rust follows vertical porous faces in stretched streaks, and wear follows convex curvature. A vertical gate keeps rust off horizontal faces, a three-axis horizontal noise coordinate keeps streaks from vanishing on any wall orientation, and a noise mask breaks the patches. No new permutation word is needed: the rules' code joins the shaders with the first material that has a mask ([D-566](D-566-shader-parts-on-first-use.md)).
5. **Runtime control.** `material.setSurfaceMasks(amounts)` changes any subset of amounts and `material.setSurfaceMasks(false)` sets them all to zero while the red channel still shades occlusion. Calling it on a material created without masks throws E1217 in a development build.
6. **Asset bake command.** `bunx @null3d/cli assets masks <model> <folder>` writes `<model>_material_<n>_masks.png` and `<model>_masks.json`. It rasterizes each material's UV triangles, bakes signed curvature from welded vertices and from sharp edges across all material primitives, bakes occlusion from concave cavity, takes porosity from one option and lowness from model height, and fills every uncovered texel with its nearest covered texel; a material with no covered texel gets a neutral map (occlusion 1, curvature 0.5, zero porosity and top lowness), so it fires no dirt, rust or wear rule. The manifest records the options used. Porosity is one value per bake, and smooth vertex curvature stops at a primitive seam while sharp edges are shared across materials.

Rejected:

- **A ninth map slot.** WebGL2 leaves one unit and WebGPU declares no binding for it. A runtime branch would still need a binding or a new template build.
- **A new vec4 in the material row for the amounts.** It would grow the row by 16 bytes, about 16 KiB for 1,024 materials. The transforms' spare floats were already there.
- **An 8-bit amount per channel in the mask's unused channels.** All four channels carry surface data, and the material row has the spare floats.
- **Two floats for the amounts.** On WebGL2 the second would cost each pixel under an occlusion map one more fetch of the row.
- **Hex tiling of the mask.** [Hex tiling](D-537-hex-tiling.md) turns copies of a map in cells. A mask is baked for one model's own shape, so the shader reads it once, and the material's other maps still turn.
- **An option for the author to omit the rules at build time.** A scene with masks gets the rules; runtime amounts give the speed control.

## Consequences

- `materials.standard` takes `surfaceMasks`, `material.setSurfaceMasks` changes amounts or turns the rules off, and `SurfaceMaskOptions` and `SurfaceMaskAmounts` enter the engine API and its snapshot.
- The asset tool has a new `masks` step with a CLI page, asset pipeline guide section and tests. The bake is deterministic, fills the whole map, records its options in the manifest and has options for size, UV set, porosity, curvature strength and edge fade width. The mask samples the texture's own `uvSet`, so a `--uv 1` bake needs a texture loaded with `uvSet: 1`.
- The material docs and the AAA skill table name the option and the bake command.
- The standard material's maps template and the material row helper gain the rule code and the mask read; a material without masks takes the same branch it took before, and a scene without masks holds no code of the rules.
