# D-530: A mirrored object keeps its own outside

Status: decided and built.

Summary: an object or instance row whose transform has a negative determinant draws as the same mesh with its vertices mirrored and its triangles wound back. Its light, maps, `frontFacing`, culling, blended face order, shadows, occlusion and ray hits follow the mesh's outside. One sign for each object or row decides it, never the GPU's facing alone.

## Question

A scale with an odd number of negative axes, such as `[-1, 1, 1]`, reverses each triangle's winding on the screen, so the GPU calls the mesh's outside its back. How do light, culling and ray queries follow the mesh's own outside, for scene objects and for the rows of a batch that may hold both signs?

## Rule

- A mirror looks like a mesh whose vertices are mirrored and whose triangles are wound back, on every GPU path. The exception is a draw of `scene.addComputeInstances` rows that live on the GPU, which keeps one cull state for all its rows on WebGPU (see Consequences).
- The sign is that of the determinant of the world transform. It costs no new value between the shader stages: WebGL2 has one flat output left and no spare location.
- An object draws as often as it does at a positive scale. A batch that mixes signs draws in two parts only where its pipeline treats them differently.
- A change of sign takes effect in the frame of the change. A pipeline that the frame needs for the first time still builds in the background, as for any object.

## Data

The scene `tests/pages/sketches/negative-scale-sketch.ts` draws twelve pairs. The left object of each pair has scale `[-1, 1, 1]`. The right one is the same mesh at scale `[1, 1, 1]`, with its vertices mirrored and its triangles wound back.

The figures below come from three committed SwiftShader pictures. They are `chromium-swiftshader/{webgpu,compat,webgl2}/negative-scale.png`. CI run 52856172500 drew them on PR #950, and commit `54f2ac6086` added them. The test that draws a picture is `bun run test:images -g "negative-scale on <tier>"`.

Each picture is 640 by 360. A figure compares the 80-pixel column centered on the pair's left object with the same column 80 pixels to its right. That column lies inside the pair's row of the picture (rows 0 to 119, 120 to 219 and 220 to 359).

The mean is the largest channel's difference in steps of 255. The share counts pixels whose largest channel differs by more than 8 steps. Each cell gives the larger figure of the three GPU paths.

| Pair | Mean | Share over 8 |
| --- | --- | --- |
| Two-sided sheet | 1.0 | 0.0% |
| Two-sided sheet with a normal map and tangents | 0.9 | 0.0% |
| Masked two-sided sheet | 0.9 | 0.0% |
| Custom material, seen from inside | 0.9 | 0.0% |
| Two-sided sphere | 1.2 | 0.3% |
| One-sided sphere | 1.0 | 0.0% |
| Batch of both signs, two-sided | 1.3 | 0.9% |
| Batch of both signs, one-sided | 1.2 | 0.0% |
| Blended two-sided box | 0.8 | 0.0% |
| Blended batch of both signs | 0.8 | 0.1% |
| One-sided sphere with a shadow | 3.1 | 3.5% |
| Two-sided sheet and its reflection | 1.0 | 0.1% |

The shadow pair keeps a difference, because the shadow of the right sphere falls into the left sphere's half of the picture.

Before the fix, the left object of each pair drew dark, showed its inside or drew nothing. The first revision of this record gave figures for that drawing. Its pictures and log were not kept, so those figures are not repeated here.

A planted fault shows the failure on the real GPU. Dropping the mirrored cull mark from the WebGPU cull mode fails `negative-scale on webgpu`. The new picture differs from the reference at 2.847% of its pixels, and green moves 2.65 levels on average.

The command was `NULL3D_PRODUCTION_PAGES=skip bun run test:images -g "negative-scale on webgpu"`. It ran in headless Chrome 156 on a Mac with an Apple GPU at commit `0229220889`. The fault was restored afterwards.

The sign's cost on the processor comes from the core's benchmarks. The command was `cargo test -p null3d-core --release --test bench -- --ignored --nocapture --test-threads=1`. It ran on a 4-core x86 cloud machine, with two runs of each build alternating. The load was not recorded.

The tests were `bench_s2_propagation` (5,096 objects, one thread) and `bench_s1_batch_update` (100,000 rows, one thread). They compare the landing branch's base from main (`fc8311ca8a`, without the sign) with its first commit with the sign (`b8e102eab0`). Later commits leave that transform-update code unchanged.

Each figure is the benchmark's median. For the objects, 99 to 101 µs came with the sign and 90 to 92 µs without it. For the rows, 573 to 575 µs came with it and 555 to 589 µs without it.

The GPU's cost was timed by `bun run bench:gpu-check`, prepared and then measured with `NULL3D_PORT=6193`. It ran on a MacBook Pro M3 Max in Chrome 156.0.8078.80 on macOS, at commit `722e0bb6f5` against main `4e9f47f8b2`. The system load average was 4.1 falling to 2.4 and 2.0 through the runs, with no other work running. Every page refreshed at 60 Hz, and no run was dropped.

Each commit's production build ran three rounds that alternated the builds, with 4 s of warm-up and 4 s measured. The check times S4 and S6 on WebGPU at Medium and at High with MSAA. It also times S4 at High with FXAA, as a page ships it.

| Page | GPU time, ms | Change | Verdict | Noise |
| --- | --- | --- | --- | --- |
| S4, Medium | 3.12 to 3.08 | -0.4% | same | 4.7% |
| S6, Medium | 8.46 to 7.97 | -4.1% | same | 1.9% |
| S4, High | 3.60 to 4.64 | +29.1% | same | 23.7% |
| S6, High | 10.34 to 10.35 | +1.2% | same | 2.5% |
| S4, High as shipped | 3.23 to 3.61 | +27.8% | same | 55.8% |

These are the figures of the `GPU-Checked:` line on commit `31120f0fcf`. Every page is judged the same by the check's rule, which allows a change within twice its noise; the noise on the two S4 High rows is 23.7% and 55.8%.

S4 holds no mirrored object. S6 holds two in its kit, the detail-tank `k3-0` and the dumpster `k64-2`, each at scale `[-1, 1, 1]`, and its page draws them. So the S6 rows cover the mirrored drawing and read the same, and the S4 rows show no regression on unmirrored GPU work. The feature's own GPU cost is not measured separately.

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
- A draw of `scene.addComputeInstances` on WebGPU shows all its rows with one cull state, since the rows live on the GPU. A one-sided material shows the inside of rows that mirror the shape; give it `doubleSided: true` for such rows. On WebGL2 the rows go into a batch, which tells the signs apart.
- A batch with room for more rows than it draws counts its spare rows as not mirrored, so a mirrored one keeps a second bucket that draws nothing.
