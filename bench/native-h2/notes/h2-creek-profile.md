# Creek as a measurable workload

Date: 2026-12-02. Worktree: `h2-native-spike` at `3cdfdc2c2`.

Purpose: describe the Creek showcase as a workload for the H2 scene-update benchmark. The
benchmark runs the engine's TypeScript scene on a phone, so this note gives the node, instance,
draw, triangle and per-frame-call counts that a synthetic scene must match.

Method: static reading of `examples/showcase/creek/`, plus a count script that imports the scene's
pure placement modules (`valley.ts`, `stones.ts`, `steps.ts`, `land.ts`, `cliff.ts`, `garden.ts`).
Draw figures come from recorded device runs. Counts marked "derived" are arithmetic from the
construction code, not a captured frame.

## 1. Object and instancing counts

The detail preset sets the scene's size (`sketch.ts:78-86`). At High the land has 256 quads, rock
detail 3, water 300 columns and foam 2048 texels. The counts below assume High and the finished
garden (`?grown`).

### Scene objects

| Kind | Count | Where |
| --- | ---: | --- |
| Perspective cameras | 1 | `sketch.ts:383-393` |
| Directional lights | 1, with 2 shadow cascades | `sketch.ts:370-376` |
| Hemisphere lights | 3, intensity 0 outside dusk, dawn and golden hour | `lights.ts:28-32,59-72` |
| Instanced batches | 41 | see below |
| Static meshes | 6: land, cliff wall, step slabs, garden ledge, cloud sphere, cloud dome | `land.ts:831`, `cliff.ts:576`, `steps.ts:306`, `garden.ts:693`, `clouds.ts:820-844` |
| Water meshes | 3: one river sheet and two falls | `sketch.ts:445-486` |
| Particle systems | 12 | see below |
| Scene objects total | 67, plus 5,990 live instance rows | derived |

There is no grass add-on in Creek. The "tufts" are the second part of four plant kinds.

### Instanced batches and rows

| Batch group | Batches | Allocated rows | Active rows at High | Source |
| --- | ---: | ---: | ---: | --- |
| Pebbles (2 shapes x 3 tints) | 6 | 6,000 | 4,800 | `stones.ts:37,435-454` |
| Broken creek rock, 2 shapes (all rows wet at this seed) | 2 | 104 | 104 | `stones.ts:311-382` |
| Bank stones (3 boulder models) | 3 | 92 | 92 | `stones.ts:389-427` |
| Rim fringe | 1 | 108 | 108 | `cliff.ts:501-531,552` |
| Step side walls | 1 | 148 | 148 | `steps.ts:256-283,325` |
| Terrace wall stones (2 shapes) | 2 | 118 | 118 | `garden.ts:725-747` |
| Garden rocks and ledge ring | 2 | 62 | 62 | `garden.ts:710-716`; `RING.blocks` 24 at `garden.ts:264-270` |
| Garden parts: slab, statue, gate, dragon, lantern | 5 | 9 | 9 | `garden.ts:705-709` |
| Plants: 8 tree-part batches, 11 ground-plant batches | 19 | 549 | 549 | `plants.ts:131-238` |
| **Total** | **41** | **7,190** | **5,990** | |

Plant copies come from `placeValley()` (`valley.ts:684-768`):

- 10 pines: 3 tall, 2 narrow, 5 low (`valley.ts:274-293`).
- 19 maples, of which 17 keep leaves (`valley.ts:314-334`).
- 404 ground plants: 16 rim conifers, 11 clipped shrubs, 22 azaleas, 40 autumn clumps,
  21 hostas, 102 ferns, 192 moss cushions (count script; rules at `valley.ts:393-481`).
- 89 tuft copies in four batches: 16 conifer sprays, 11 clipped-shrub tufts, 22 azalea tufts,
  40 autumn-clump tufts.

The pebble capacity is fixed at the Ultra count divided by six batches (`stones.ts:435`). The
preset only moves each batch's active count (`stones.ts:459-461`): 200 rows at Low, 500 at Medium,
800 at High and 1,000 at Ultra per batch.

### What moves every frame

No instance row and no mesh transform changes in a steady frame. All batches and meshes are placed
once and marked dirty once. Motion lives in shader uniforms, the camera and GPU particle
simulation. This is the most important fact for the benchmark: Creek's scene update is small, and
its draw list is dominated by static instanced draws.

## 2. What the per-frame update does

The frame order is fixed by the engine (`packages/engine/src/sketch/define-sketch.ts:24-53` and
`packages/engine/src/shared/phase.ts`): update, commands, transforms, batches, cull, record,
upload, replay.

### `onUpdate` (`sketch.ts:641-692`)

| Step | Per-frame work | Citation |
| --- | --- | --- |
| Clock and gust schedule | Read the sketch time; every 7 to 11 s read the camera and send one gust | `sketch.ts:643-649` |
| Address gust | One send only, when the URL names one | `sketch.ts:652-661` |
| Wind field | Advance the field; box follows the camera; write its values and pass uniforms; a grid step on the preset's cadence | `sketch.ts:663`; `packages/wind/src/wind.ts:422-431` |
| Plants | 19 sway materials each write their `windLayer` uniform; the settings texture updates only on a gust | `sketch.ts:664`; `examples/lib/sway.ts:445-453` |
| Stage | Ease about 25 values; write the background every frame; on a moving look also write environment, sun direction/colour/intensity, fog and exposure | `sketch.ts:665`; `examples/lib/stage.ts:529-646` |
| Clouds | 3 uniforms on each of 2 materials | `sketch.ts:666`; `clouds.ts:847-859` |
| Falls light | No-op unless the air colour moved by more than 0.01; then 2 light writes | `sketch.ts:609-622,667` |
| HUD/controls | Fit the shadow range (usually no write); in Auto post the slider at most 6.7 times a second | `sketch.ts:668`; `examples/lib/shadow-range.ts:63-82` |
| Auto mood | Blend the hour and, only past a visible step, write the look to fireflies, air and caustics | `sketch.ts:671-679` |
| Camera | Route pose: Catmull-Rom through 24 shots, then `setPosition` and `lookAt` | `sketch.ts:681`; `examples/lib/cinematic.ts:796-808,1140-1160` |
| Underwater | Read the camera and evaluate the water surface; add the effect only when the eye is under it | `sketch.ts:688`; `packages/water/src/underwater.ts:106-113` |
| Water | Write the wind layer, follow the reflection cadence, read the lowest preset | `sketch.ts:691`; `packages/water/src/water.ts:587-609` |

### `onLateUpdate` (`sketch.ts:693-702`)

| Step | Work | Citation |
| --- | --- | --- |
| Flora | 8 particle systems update | `sketch.ts:695`; `flora.ts:93-95` |
| Air | 4 particle systems update (motes and mist) | `sketch.ts:696`; `air.ts:278-280` |
| Clouds | Empty step | `clouds.ts:881` |
| Falls | 2 waterfall updates | `sketch.ts:698` |
| Sound | Read the camera and update the audio | `sketch.ts:700-701` |

The falling-leaf system is built with an empty crown list (`sketch.ts:489`), so no leaves fall from
the trees. The air's live systems are two mote swarms and two mist arms.

### CPU culling and transforms

The sketch performs no culling loop. The engine core culls after the late update
(`packages/engine/src/sketch/runner.ts:2717-2719`). The camera route runs its own clearance guard,
which samples the route and occasionally certifies the road ahead (`cinematic.ts:1160+`).

### Counts per frame

- Scene API writes: about 27 in a settled fixed mood (19 sway + 6 cloud + 1 water + 1 background).
  About 33 in Auto, when the stage writes its full look.
- Particle system updates: 12.
- Camera transform updates: 1.
- Instance transform updates: 0.
- Mesh transform updates: 0.
- Animation clips: 0.
- Wind field updates: 1, with 0 or 1 compute pass depending on the preset and cadence.
- Water reflection pass: every frame at High and Ultra, every second frame at Low and Medium
  (`.dev/examples.md:1106`).

## 3. The recorded draw count

The replay documents assert that Creek makes 164 to 320 draws per frame:
`bench/native-h2/README.md:37`, `bench/native-h2/replay/README.md:146` and
`bench/native-h2/notes/h2-replay.md:161`. The figure first appears in commit `406c62774`, which
added the H2 replay benchmark. No result file in this worktree records it, and the adversarial
review already calls this out: `bench/native-h2/review.md:47` says the comparison is asserted but
not recorded, and the source is a traceability gap.

The device records in this worktree give different figures by device, path and preset:

| Record | Path | Preset | Draws | Triangles |
| --- | --- | --- | ---: | ---: |
| iPad Pro 13, 2026-11-09 | WebGL2 | Low | 265 to 266 | 5.37M to 5.42M |
| iPad Pro 13, 2026-11-09 | WebGL2 | Medium | 354 to 358 | 12.08M to 12.25M |
| Galaxy S25, 2026-11-15 | WebGPU | Low | 96 | 0.436M |
| Galaxy S25, 2026-11-15 | WebGPU | Medium | 87 | 0.881M |
| Galaxy S25, 2026-11-15 | WebGPU | High | 149 | 2.07M |
| Galaxy S25, 2026-11-15 | WebGPU | Ultra | 155 | 3.25M |
| Galaxy S25, 2026-10-27 | WebGPU | Low / Medium / High / Ultra | 152 / 153 / 252 / 222 | 1.28M / 1.49M / 10.45M / 4.78M |

Citations: `.dev/tested-devices/ipad-pro-13-safari/20261109-1908-creek-upload.md:5-14`,
`.dev/tested-devices/galaxy-s25-sm-s931b-chrome/20261115-113547-vegetation.md:5`, and
`.dev/tested-devices/galaxy-s25-sm-s931b-chrome/20261027-002402-vegetation.md:9-16`.

The spread shows that draw count is not a stable property of the scene. It depends on the preset,
the GPU path, the shadow cascades, the water reflection cadence and the post chain. The 164 to 320
range is plausible for a mid-tier frame, but it is not a captured number.

### A derived draw model

The construction gives a draw model that explains the records:

| Contribution | Draws |
| --- | ---: |
| Main pass: 41 batches + 6 meshes + 3 water meshes + 12 particle systems | 62 |
| Two shadow cascades, 39 casters each | 78 |
| Water reflection pass: 35 batches + 4 meshes | 39 |
| Post chain: AO, bloom, temporal resolve, exposure, vignette, optional DOF | 5 to 8 |
| **High, reflection every frame** | **184 to 187** |
| **Low, no shadows, reflection every other frame** | **86 to 90** |

The casters are every batch except the six pebble batches, plus the land, cliff, step slabs and
garden ledge. The reflection leaves out the clouds and particles, which sit on the effect layer,
and the pebbles and falls, which sit on the unreflected layer. This model lands inside the claimed
164 to 320 range at High and near the recorded S25 Low figure of 96. Treat it as a design target,
not a measurement.

The figure moves because the far cascade can run on an interval, ambient occlusion can split the
opaque work into a depth prepass and an opaque pass, and bloom, temporal resolve and depth of field
are switches. A depth prepass adds up to 35 batch draws.

### Triangles and uploads

- Recorded triangles: 0.44M at Low to 3.25M at Ultra on the S25 run of 2026-11-15, and 5.4M to
  12.25M on the iPad's WebGL2 path.
- High on the S25 recorded 2.07M triangles.
- A full-level plant estimate is 1.49M triangles for the 549 part copies: 433 plants, where a tree
  adds a wood row and a leaf row and a tufted ground plant adds a body row and a tuft row (model
  table at
  `.dev/sample-content.md:109-137`). At the preset's LOD the ground cover draws 300,040 triangles
  (`valley.test.ts` prints this; `GROUND_BUDGET` is 320,000 at `valley.ts:214`).
- Derived scene total at High: about 2.0M to 2.1M triangles. Main contributors: pebbles 384k,
  cliff 197k, bank stones 138k, terrain 131k, broken rock 133k, plants about 0.9M to 1.0M after
  LOD.
- Uploads on the iPad: median 185 to 258 KB per frame, first frame 2.3 to 3.2 MB
  (`20261109-1908-creek-upload.md:14`).

The existing H2 replay workload does not match this mix. It has 614 draws and 606 instances
(`bench/native-h2/replay/README.md:146`), while Creek has about 184 to 187 draws and 5,990
instances. It is conservative on draw count but far too light on instancing.

Update, 2026-12-03: a captured steady frame replaced the derived draw model with counted calls.
The real frame makes 420 direct or 1,009 indirect draws, submits 16,536 instance rows across 34
render passes and draws 5.3M triangles; see `h2-creek-capture.md`. The synthetic frame is
optimistic on draws against the indirect path, not conservative.

## 4. Assets

Creek loads 11 glTF binary files, 18.6 MB in total. Each file carries its KTX2 textures inside its
binary chunk (`.dev/sample-content.md:101`).

| File | Size |
| --- | ---: |
| `sources/showcase/creek-pines/pines.glb` | 3,179 KB |
| `sources/showcase/creek-maples/maples.glb` | 2,069 KB |
| `sources/showcase/creek-garden-plants/garden.glb` | 1,183 KB |
| `sources/showcase/creek/plants.glb` | 486 KB |
| `sources/showcase/creek-garden/statue/statue.glb` | 3,153 KB |
| `sources/showcase/creek-garden/lantern/lantern.glb` | 572 KB |
| `sources/showcase/creek-garden/gate/gate.glb` | 2,250 KB |
| `sources/showcase/creek-garden/dragon/dragon.glb` | 672 KB |
| `sources/showcase/creek-garden/boulder-1/boulder-1.glb` | 2,029 KB |
| `sources/showcase/creek-garden/boulder-2/boulder-2.glb` | 2,075 KB |
| `sources/showcase/creek-garden/boulder-3/boulder-3.glb` | 514 KB |

Paths and loaders: `plants.ts:79-93` and `garden.ts:44-64`. Sizes:
`.dev/sample-content.md:139`.

There is no terrain file. The land, cliff, steps, stones, waters and their textures are built in
code. The sky environment and the room environment are generated at run time
(`sketch.ts:368-369`). No external HDRI is loaded.

A JSC harness can build a comparable scene procedurally. Use `geometry.fromArrays` with the index
counts from the model table, `materials.standard` or `materials.shader` with a 1x1 white texture,
and the same instance counts. That matches the node, instance, draw and per-frame-update mix. It
cannot match the glTF parse, KTX2 transcode, texture upload or first-frame asset cost, and those
must be labelled as outside the benchmark.

## 5. Recommended synthetic scene recipe

Target the High preset, because it is the reference figure (2.07M triangles and 149 recorded draws
on the S25) and it draws every scene subsystem.

### Setup counts

| Object | Count | Notes |
| --- | ---: | --- |
| Land mesh | 1 | 256 x 256 quads, 131,072 triangles |
| Cliff wall mesh | 1 | 1,024 columns x 96 rows, 196,608 triangles |
| Step slab mesh | 1 | 70 slabs |
| Garden ledge mesh | 1 | 48-point outline, 3 rings |
| Cloud meshes | 2 | sphere 32x16 and dome 48x24 |
| Water surface + falls | 3 | sheet 300 x 56, two fall ribbons |
| Instanced batches | 41 | table below |
| Particle systems | 12 | 6 floating leaves, 2 fireflies, 2 motes, 2 mist |
| Lights | 4 | 1 sun with 2 cascades, 3 hemisphere at intensity 0 |
| Camera | 1 | fov 45, near 0.05, far 2000 |
| Materials | about 60 | one per batch or part, plus water, falls and particles |

### Instanced batch table

| Batch | Rows | Triangles per copy at full level | Source |
| --- | ---: | ---: | --- |
| Pebbles, 6 batches | 6,000 allocated, 4,800 active | 80 | `stones.ts:37,435-454` |
| Broken rock, 2 batches | 104 | 1,280 | `stones.ts:311-382` |
| Bank stones, 3 batches | 92 | about 1,500 | `stones.ts:389-427` |
| Rim fringe | 108 | 80 | `cliff.ts:501-531` |
| Step walls | 148 | 80 | `steps.ts:256-283` |
| Terrace stones, 2 batches | 118 | 80 | `garden.ts:725-747` |
| Garden rock and ring, 2 batches | 62 | about 1,500 | `garden.ts:710-716` |
| Garden parts, 5 batches | 9 | 1,456 to 29,999 | model table |
| Plants, 19 batches | 549 | table below | `plants.ts:131-238` |

Plant part copies and full-level triangles:

| Part | Copies | Triangles each |
| --- | ---: | ---: |
| Pine-tall wood / needles | 3 / 3 | 13,994 / 19,994 |
| Pine-narrow wood / needles | 2 / 2 | 11,982 / 14,696 |
| Pine-low wood / needles | 5 / 5 | 7,989 / 18,852 |
| Maple wood / leaves | 19 / 17 | 13,447 / 27,984 |
| Rim-conifer body / sprays | 16 / 16 | 1,088 / 4,708 |
| Clipped-shrub body / tufts | 11 / 11 | 534 / 2,640 |
| Azalea body / tufts | 22 / 22 | 852 / 1,568 |
| Autumn-clump body / tufts | 40 / 40 | 1,744 / 2,352 |
| Hosta | 21 | 560 |
| Fern | 102 | 416 |
| Moss cushion | 192 | 384 |

That gives 5,990 active rows, 7,190 allocated rows and about 1.49M plant triangles at full level.
With the preset's levels, the recorded 2.07M-triangle scene follows.

### Per-frame workload, Creek-faithful

Do exactly what Creek does:

1. Move the camera once: `setPosition` and `lookAt`.
2. Step one wind field and write its pass uniforms.
3. Write 19 sway material uniforms.
4. Write 3 cloud uniforms on each of 2 materials.
5. Write the background once. In Auto, also write environment, sun, fog and exposure.
6. Update 12 particle systems and 2 fall systems.
7. Write the water's wind-layer uniform and follow its reflection cadence.
8. Check the underwater state.

Target: about 27 to 33 scene API calls, 0 instance transform writes, 0 mesh transform writes.

### Per-frame workload, moving variant

Creek does not exercise the transform and batch update paths. Add a second, clearly labelled
variant that moves 10 per cent of each batch every frame:

| Batch | Moving rows per frame |
| --- | ---: |
| Pebbles | 480 |
| Bank stones | 9 |
| Broken rock | 10 |
| Rim fringe | 11 |
| Step walls | 15 |
| Terrace stones | 12 |
| Garden rocks and ring | 6 |
| Plants | 55 |
| **Total** | **598** |

Each moving row writes position and rotation, then the batch is marked dirty. This exercises
`Transforms` and `Batches` without changing the object mix. A third stress variant can move all
5,990 rows to give an upper bound. Report the three as separate figures, and never call the moving
variants Creek.

### Targets to assert

| Measure | Target |
| --- | ---: |
| Draws per frame, High, all passes | 184 to 187 |
| Draws per frame, Low, no shadows, half-rate reflection | 86 to 90 |
| Live instance rows | 5,990 |
| Allocated instance rows | 7,190 |
| Triangles per frame, High | about 2.07M |
| Materials | about 60 |
| Scene API calls per frame | 27 to 33 |
| Particle system updates per frame | 12 |
| Steady upload bytes | 185 to 260 KB |
| First-frame upload | 2.3 to 3.2 MB |

The synthetic scene must use the real TypeScript scene path and the real draw-list recorder, with a
JavaScript core stub. The design review in `bench/native-h2/notes/h2-next-design-review.md` sets
the reporting rule: name which core methods the stub implements and which it no-ops, and report
the phases from `packages/engine/src/shared/phase.ts` separately. Otherwise the result mixes the
TypeScript cost with the stub's cost and cannot be compared with a native core.

## 6. Defects found while profiling

- The cascade-share page documents `?without=grass` (`tests/pages/creek-cascade-share.ts:4,44`),
  but the sketch only reads `plants`, `water` and `fog` (`sketch.ts:142-147,433,445`). A run with
  `?without=grass` removes nothing, so the page's "movers versus still casters" difference
  measures the same scene twice. Use `?without=plants`.
- The 164 to 320 draw range has no recorded source. It should be replaced with a captured count or
  with the per-record figures in section 3.
- The H2 workload's 606 instances are two orders of magnitude below Creek's 5,990. A Creek-like
  scene-update benchmark must not reuse that list.
