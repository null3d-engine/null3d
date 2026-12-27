# D-530: A mirrored object keeps its own outside

Status: decided and built.

Summary: an object or instance row whose transform has a negative determinant draws as the same surface with its vertices mirrored and its triangles wound back. Its light, bump and normal-map normals, custom `frontFacing`, culling, blended face order, shadow casters and ray queries follow the mesh's outside. One sign per object or row comes from its transform's determinant, never from the GPU's per-triangle facing.

## Question

A scale with an odd number of negative axes, such as `[-1, 1, 1]`, reverses each triangle's winding on the screen, so the GPU calls the mesh's outside its back. `transform_normal` already keeps vertex normals facing out under a mirror. How do facing, culling and ray queries follow the mesh's own outside for scene objects and for rows of an instance batch that may hold both signs?

## Rule

- A mirror changes no pixel: a sheet and a closed model at scale -1 draw the same as the same geometry with its vertices mirrored and its triangles wound back at scale 1, lit from one side, on every GPU path.
- One sign per object or row, from the determinant of its transform, never once per pixel.
- The sign costs no new varying or output: WebGL2 has one flat output left and no spare location.
- A negative-scale object draws in one draw, as a positive one does. A batch that mixes signs draws in two parts only when its material culls faces or blends both faces without `forceSinglePass`.
- A change of sign takes effect in the frame after the update, as a change of object does.

## Data

Picture proof on Chrome on a Mac with the real GPU, 320 by 180, a two-sided sheet at scale -1 beside the same geometry with its vertices mirrored and its triangles wound back at scale 1, lit from one side. The figures compare the left object's box moved right by the objects' 90-pixel distance with the same box at the right object: the mean channel difference from 0 to 1, and the share of pixels differing by more than 8 steps of 255.

| Case | Before: mean | Before: share | After: worst mean | After: worst share |
| --- | --- | --- | --- | --- |
| Two-sided sheet | 0.0701 | 15.8% | 0.0011 | 0% |
| Two-sided closed sphere | 0.0567 | 14.8% | 0.0012 | 0.13% |
| Normal-mapped sheet | 0.0341 | 15.8% | 0.0010 | 0% |
| Masked sheet | 0.0396 | 9.4% | 0.0010 | 0% |
| Blended two-sided mesh | 0.0368 | 15.8% | 0.0011 | 0% |
| One-sided closed sphere | 0.0316 | 12.8% | 0.0011 | 0% |
| Mixed-sign two-sided batch | 0.0602 | 14.7% | 0.0012 | 0.12% |
| Mixed-sign one-sided batch | 0.0491 | 12.8% | 0.0012 | 0.12% |
| Shadowed one-sided pair | 0.0525 | 14.0% | 0.0020 | 0.93% |
| Two-sided sheet in a mirror | 0.0855 | 19.4% | 0.0011 | 0% |

The before column is the frozen build of the branch's base, commit `0e7435c579`. The after column is each case's worst figure on WebGPU, compatibility mode and WebGL2 at the fixed head. All 30 cases failed on the base and all 30 passed after: a mean under 0.003 and a share under 1 per cent except the shadow. The shadow pair allows 1.2 per cent and measures 0.93 per cent. Its share is the largest after the fix because a shadow map's fixed texels land a little differently on the two translated casters; its mean stays under 0.0021.

## Look

The proof pictures are drawn by `tests/pages/negative-scale.html` with `tests/pages/sketches/negative-scale-sketch.ts` and judged by `tests/image/negative-scale.spec.ts`. The camera is orthographic so the translated pair sees the same light and view direction, and each case compares the left object's box moved right by the objects' 90-pixel distance with the same box at the right object. Each pair must match within a mean channel difference of 0.003 and a share of changed pixels under 1 per cent; the shadow pair allows 1.2 per cent. Before the fix the pairs differ by a mean of 0.032 to 0.086 and 9 to 19 per cent of pixels.

## Decision

1. **The sign travels in the high bit of the material output.** A material id uses the low bits, and the vertex shader sets the high bit when `dot(x, cross(y, z)) < 0` of the instance transform. Every material table helper masks the id with `0x7fffffffu`. This uses no new varying on either GPU path.
2. **Fragments read the mesh's side.** `mesh_outside` turns the GPU's `front_facing` by the mirrored mark; `mesh_facing` returns +1 on the outside and -1 on the inside. `surface_input`, `surface_place` and the motion pass turn the smooth normal and `SurfaceInput.frontFacing` by it. The bump, displacement, tangent frame and normal frame already read `input.frontFacing`, so they follow the same side. `debug_view` parallax does the same. Terrain, water and foliage custom shaders inherit the corrected `input.frontFacing`. Custom materials now get `input.frontFacing` true on the mesh's outside, which the docs state.
3. **The renderer marks mirrored draws.** A new `state_flags::MIRRORED` bit makes both backends swap which face their cull mode keeps; `CULL_NONE` stays `none`. Every pass that keeps cull bits keeps the mark: depth prepass, shadow casters, motion, picking, debug views, subsurface. Blended double-sided pairs still draw their back faces first and front faces second, and the swapped cull puts the mesh's sides in that order.
4. **Scene objects and batch rows carry their sign.** Scene slots read a mirror bitset that the scene update keeps per slot. Batch rows read one that each batch's update keeps per row, including a part's own transform. A layout rebuild makes one bucket for a uniform sign, and for a mixed batch two where the material culls faces or blends both faces and one where it is opaque and culls none, with each row's entry naming its bucket. CPU culling reads the per-row table from the run's place in it, and sorted batches keep a per-batch table. A changed mirror bit sets the frame builder's structure change, so the tables rebuild on the next frame.
5. **Ray queries use the mesh's outside.** `world_normal` and `blend_normal` in `bvh/query.rs` multiply the cofactor normal by the sign of the transform's determinant, as `transform_normal` does. `back_facing` and light probes then treat a mirrored closed mesh by its outside.
6. **Mirror passes keep their view.** `mirrored_view` already turns x around so the view keeps its winding. The fix reads the object's transform alone, so a mirror pass does not turn the facing again.

Rejected:

- **A determinant per pixel.** The sign is constant for a draw's vertices and would cost a cross and dot at every fragment.
- **Culling no faces and discarding back faces in the shader.** It adds raster work and fragment tests to every one-sided surface and needs a shader build for every template to tell the shading pass from shadow casters.
- **A flag on the draw or pipeline alone.** A batch can hold rows of both signs, and the flag alone cannot choose each row's row.

## Consequences

- `Material` docs and the surface-function docs describe `frontFacing` as the mesh's outside, and the materials page explains mirrored objects.
- `state_flags::MIRRORED` is added to the generated GPU constants, and both backends read it.
- `cull_into_buckets` reads a row's bucket at the run's `bucket_base`, so batch rows can look up their own bucket in a table of their own.
- The batch and scene updates write one mirror bit per row or slot and flag a change of sign; the frame builder rebuilds when the flag is set.
- The shader library test has a case for `vertex::transform_mirrored`.
- The core's WebAssembly files grow by about 7.1 KB raw, or 0.43 per cent, from the mirror bitsets, row bucket tables and extra layout keys. No size budget changes.
- The picture proof passes 30 of 30 cases on the real GPU on all three paths, and fails 30 of 30 on the frozen base. No timing run has measured the cost of the added determinant and bitset updates on a phone. The vertex work is one cross and dot per vertex; a single-sign batch adds no draw.
