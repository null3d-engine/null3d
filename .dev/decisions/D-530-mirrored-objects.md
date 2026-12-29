# D-530: A mirrored object keeps its own outside

Status: decided and built.

Summary: an object or instance row whose transform has a negative determinant draws as the same mesh with its vertices mirrored and its triangles wound back. Its light, maps, `frontFacing`, culling, blended face order, shadows, occlusion and ray hits follow the mesh's outside. One sign for each object or row decides it, never the GPU's facing alone.

## Question

A scale with an odd number of negative axes, such as `[-1, 1, 1]`, reverses each triangle's winding on the screen, so the GPU calls the mesh's outside its back. How do light, culling and ray queries follow the mesh's own outside, for scene objects and for the rows of a batch that may hold both signs?

## Rule

- A mirror looks like a mesh whose vertices are mirrored and whose triangles are wound back, on every GPU path.
- The sign is that of the determinant of the world transform. It costs no new value between the shader stages: WebGL2 has one flat output left and no spare location.
- An object draws as often as it does at a positive scale. A batch that mixes signs draws in two parts only where its pipeline treats them differently.
- A change of sign takes effect in the frame of the change. A pipeline that the frame needs for the first time still builds in the background, as for any object.

## Data

The scene `tests/pages/sketches/negative-scale-sketch.ts` draws twelve pairs: a mesh at scale -1 beside its mirror image at scale 1. The figures compare the two halves of each pair on SwiftShader at 640 by 360: the mean difference of the largest channel in steps of 255, and the share of pixels that differ by more than 8 steps. Each cell holds the largest of the three GPU paths.

| Pair | Without the sign | With it |
| --- | --- | --- |
| Two-sided sheet | 69.2, 63.0% | 1.2, 0.0% |
| Two-sided sheet with a normal map and tangents | 16.4, 63.0% | 1.0, 0.0% |
| Masked two-sided sheet | 52.7, 48.4% | 1.0, 0.0% |
| Custom material, seen from inside | 116.3, 63.0% | 0.9, 0.0% |
| Two-sided sphere | 50.0, 49.0% | 1.3, 0.4% |
| One-sided sphere | 35.1, 42.0% | 1.0, 0.0% |
| Batch of both signs, two-sided | 50.0, 49.0% | 1.3, 1.0% |
| Batch of both signs, one-sided | 35.1, 42.0% | 1.2, 0.0% |
| Blended two-sided box | 32.8, 27.9% | 0.8, 0.0% |
| Blended batch of both signs | 32.8, 27.9% | 0.8, 0.1% |
| One-sided sphere with a shadow | 25.5, 31.1% | 3.4, 3.7% |
| Two-sided sheet and its reflection | 68.2, 63.6% | 1.1, 0.1% |

The shadow pair keeps a difference, because the shadow of the right sphere falls into the left sphere's half of the picture.

The sign's cost on the processor comes from the core's benchmarks in a native release build on a 4-core x86 cloud machine, two runs of each build in turns. An update of 5,096 objects on one thread takes a median of 99 to 101 µs with the sign and 90 to 92 µs without it. An update of 100,000 batch rows on one thread takes 573 to 575 µs with it and 555 to 589 µs without it. The GPU's cost is not measured on a real GPU.

## Decision

1. **The sign travels in the top bit of the material value.** The vertex stage sets it (`instance_material`) where the transform's determinant is negative. Every function that reads a row of the material table takes the row from `material_id`, which removes the bit. The test `crates/null3d-shaders/tests/material_rows.rs` fails for a reader that does not.
2. **Fragments read the mesh's side.** `mesh_outside` turns the GPU's `front_facing` over for a marked value. The smooth normal, `SurfaceInput.frontFacing`, the masks of the motion and shadow passes, and the parallax of the debug views read it. The bump, displacement and normal map frames read `frontFacing`, and so do the terrain, water and leaf shaders.
3. **The bitangent takes the sign too.** It is the cross product of the normal and the tangent, and a mirror turns a cross product over. Without the sign, a mesh with tangents turns the slopes of its normal map along v over, while a mesh without them, whose frame comes from the screen's derivatives, does not. three.js leaves the sign out.
4. **The renderer marks mirrored draws.** `state_flags::MIRRORED` makes both backends swap the face that their cull mode drops. Every pass that keeps the cull bits keeps the mark: depth prepass, shadow casters, motion, picking, debug views and the skin pass. A pipeline that culls no faces, or draws lines, takes no mark, so it stays one pipeline for both signs. The key of a two-sided mesh or level keeps the mark only where a later level names a one-sided material, because each level's bucket takes the mark from the key before it (`SceneSettings::tells_mirror`).
5. **Scene objects and batch rows keep a bit each.** The transform update writes it beside the matrix, on the job workers, and only when it changes. Sprites and lines pack colors and sizes into their matrices, so their rows have no sign. A changed bit makes the frame build its draw tables again.
6. **A batch of both signs has two buckets**, and a table names the bucket of each of its rows. Such a static batch culls row by row on WebGL2, because a cluster's rows share a bucket. Its clusters go stale when its rows change meanwhile.
7. **Software occlusion follows the draw.** A mirrored blocker of one side blocks with the triangles that turn clockwise. Otherwise a wall that draws nothing from behind still hides what stands beyond it.
8. **Ray queries use the mesh's outside.** `world_normal` and `blend_normal` in `bvh/query.rs` multiply the normal by the sign, so a light probe inside a mirrored closed mesh counts as inside a solid.
9. **Mirror passes keep their view.** `mirrored_view` turns x around, so its view keeps the winding, and the sign reads the object's transform alone.

Rejected:

- **A determinant for each pixel.** The sign is the same for all of a draw's vertices.
- **Drawing both faces and dropping one in the shader.** It adds raster work and a test to every one-sided surface, and stops the GPU's early depth test.
- **A flag on the draw or the pipeline alone.** A batch can hold rows of both signs.
- **The sign from the parent's bit and the signs of the three scales.** It saves the determinant in the transform update, and gives another answer than the vertex shader where a scale is 0.
- **A separate pass over the changed objects after the transform update.** It runs on one thread and reads every moved matrix again.

## Consequences

- `input.frontFacing` names the mesh's outside in custom materials.
- A skeleton with a mirrored bone does not turn faces around: the sign is the object's own. three.js does the same.
- A scale that changes sign costs a rebuild of the draw tables, as a new object does.
- The vertex shaders do one more cross product and dot product for each vertex of a lit mesh. A batch of one sign gets no extra draw.
- A draw of `scene.addComputeInstances` on WebGPU shows all its rows with one cull state, since the rows live on the GPU. A one-sided material shows the inside of rows that mirror the shape. On WebGL2 the rows go into a batch, which tells the signs apart.
- A batch with room for more rows than it draws counts its spare rows as not mirrored, so a mirrored one keeps a second bucket that draws nothing.
