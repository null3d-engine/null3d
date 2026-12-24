# Worlds, water, plants, effects and cloth

This guide compares null3D with large games in the parts of a scene that are neither light nor surface. It covers geometry, terrain, plants, placement, water, particles, cloth, characters and small life. It says what each technique does for the eye, who ships it, what it needs in a browser and how far null3D is with it.

null3D has most of the large systems. They include GPU culling, cluster levels, impostors, a spectral ocean, rivers, waterfalls, GPU grass, a solved wind field and cloth. Rocks and walls can blend into the ground.

What it lacks is mostly contact between things. Smoke ignores the light, boats do not disturb the water, and leaves do not settle.

The [technique review](technique-review.md) compares the engine's methods with other engines, and the [gaps guide](gaps.md) lists what the docs name as limits. This guide links to them where they already cover a topic:

- Culling, drawing and three.js's own effects: [Geometry, culling and drawing](technique-review.md#geometry-culling-and-drawing) and [What three.js has](technique-review.md#what-threejs-has).
- Limb solvers (IK) and the physics adapter: [Gaps, ranked](technique-review.md#gaps-ranked).
- Baked joint textures for crowds: [Animation](technique-review.md#animation).
- Six-way lit smoke, ribbons and strand hair: [Planned techniques](technique-review.md#planned-techniques).

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## How to read the tables

- "In null3D" describes the code in this repository. "None found" means that a text search of the packages, crates, docs and examples has no hit.
- A game or engine with a link is one that the linked source names. "Common" marks general practice, with no source.
- "State" uses the words of [the AAA rendering guide](aaa-rendering.md#the-state-of-each-technique). The planned steps promise nothing.
- Costs with a link come from that source. "Estimate" marks arithmetic that no test has measured.
- "Value" is a judgment. Creek and Island are the two showcase demos, a Japanese garden and a Mediterranean island town.

## The most valuable gaps

The order weighs what a viewer sees in the two showcase demos against the work.

| Rank | Gap | Why it matters | First step |
| --- | --- | --- | --- |
| 1 | Lit and shadowed particles | Mist, spray and smoke keep one brightness in sun and in shade | Light per vertex from the sun, one shadow read and the sky |
| 2 | Water that reacts | Boats and falls leave no mark on the surface | A small ripple grid with saved state in the water add-on |
| 3 | Shore waves and wash in the water add-on | Only Island has breakers, in its own code | Move that code into the add-on, and drive it from a depth map |
| 4 | Boats that float and rock | Island's moored boats stand still on moving water | Planned (Creek and Island): read the water's height at a few points of each hull |
| 5 | Particles that remember where they landed | Leaves cannot settle, gather or go over a fall | A second kind of particle system, with a new decision record |
| 6 | One picture of what touches the ground | Grass, sand, leaves and water each need the same answer | A top-down texture around the camera with saved state |
| 7 | Grass in clumps, and leaf cover kept in small mips | Even grass reads as noise, and far leaves thin out | One more hash in the grass add-on, and a step in the asset tool |
| 8 | Rules for placement, composition and small life | Content decides more of the picture than a new effect does | A checklist in the docs and the skills |

Four more sit just outside this list: a shared mapping from three sides, a glow in wave crests, foot placement and baked poses for crowds.

## Geometry and detail

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Virtualized geometry: a tree of small triangle clusters | Close surfaces stay sharp, and far ones change with no visible jump | [Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine); [Assassin's Creed Shadows](https://www.ubisoft.com/en-au/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa), as "Micropolygon" | Partly. [D-213](decisions/D-213-cluster-levels.md) cuts one copy of a static mesh into patches of about 128 triangles. Instance batches draw whole levels | WebGPU, and WebGL2 with `WEBGL_multi_draw` | [the Nanite talk](https://advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf): about 2.5 ms for geometry and 2 ms for materials at about 1400p | Creek's rock, Island's ground | Built: `bunx @null3d/cli assets optimize --clusters`, for large static meshes |
| Meshlets with mesh shaders | More small shapes for the same time | [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine) | Partly. [D-307](decisions/D-307-mesh-pieces.md) culls pieces of a level, with no mesh shaders | No. WebGPU has only [draft proposals](technique-review.md#browser-gpu-features) | No browser figure | General | Native only: [mesh shaders](aaa-rendering.md#what-a-native-build-could-add-later). Mesh pieces do this job in a browser |
| Visibility buffer with triangles drawn in compute | Film-like density with little wasted shading | [the Nanite talk](https://advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf), 3 times faster than hardware on average for small triangles | No. [D-179](decisions/D-179-technique-rulings.md) ruling 27 ties it to browser support | Chrome's `atomic-vec2u-min-max` feature is made for this use ([Chrome's WebGPU notes](https://developer.chrome.com/blog/new-in-webgpu-157-160)). It is optional per device, and WebGL2 has no equivalent. [nanite-webgpu](https://github.com/Scthe/nanite-webgpu) runs without it by cutting depth to 16 bits | High: a second renderer | Low for both demos, which are not short of triangles | Replaced by cluster levels and mesh pieces. D-179 ties a second renderer to browser support |
| Levels of detail with a cross-fade | Trees and rocks change shape with no jump | Common | Yes, dithered ([D-211](decisions/D-211-lod-fade-and-distance-bands.md)). Alpha-hash, skinned and displaced materials switch at once | All paths | Low | Both | Built: `mesh.setLevels`, or the levels in a model file |
| Impostors: far objects as lit pictures | Far woods stay full | [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm): God of War's card clusters; [nanite-webgpu](https://github.com/Scthe/nanite-webgpu) | Yes ([D-274](decisions/D-274-impostors.md)) | All paths | Low | Island's hills | Built: `createImpostors` from `@null3d/impostors` |
| HLOD: a whole block becomes one far mesh | Far towns stay complete | [Unreal's World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine) | Partly. `mergeFarGeometry` merges copies of one mesh per cell. None found that merges mixed buildings and bakes their textures | All paths | Low to draw, but it needs a bake tool | Island seen from the sea | Planned (Skyway): far blocks as one mesh with baked textures |
| World streaming by cell | A large world with no loading screen | [Unreal's World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) loads only the levels that its first frame needs | Partly. Levels stream by distance band ([D-228](decisions/D-228-staged-levels.md)), and splats stream. There is no grid of world cells | All paths. The network is the limit | Medium | General: both demos fit in memory | Planned (Skyway): world cells |
| Real relief near the camera | Gravel, bark and paving have true outlines | [Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) for terrain | Partly. [Materials](../docs/api/materials.md) has displacement and parallax. Terrain layers take neither | WebGPU can split triangles in compute. WebGL2 uses parallax | Medium: 8 to 32 texture reads per pixel for null3D's parallax | Creek's raked gravel | Built: `displacementMap` with `parallax: true`, for the few closest patches. Planned (Creek and Island): its use on stone |
| Foliage voxels | A far crown keeps its volume | [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage), marked experimental | No. Leaf-card levels and impostors do this job ([D-470](decisions/D-470-look-alike-leaf-card-levels.md)) | Needs the visibility buffer first | High | Low | Replaced by leaf-card levels and impostors |

## Terrain and contact with the ground

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Terrain levels around the camera | Fine ground near, cheap hills far | [geometry clipmaps](https://hhoppe.com/geomclipmap.pdf); [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), a height map with a quadtree | Yes. A quadtree with morphing ([Terrain (@null3d/terrain)](../docs/api/terrain.md)) | All paths | Low: about 200 blocks and 130,000 triangles at the defaults | Island | Built: `createTerrain` |
| Objects blended into the ground | Rocks, walls and trunks look planted, with no hard line at the foot | [Unreal's runtime virtual textures](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine): many meshes write to and read from one picture of the ground | Yes: [ground picture](../docs/api/ground.md) ([D-509](decisions/D-509-ground-blending.md)) | All paths. Bake the ground's color, normal and height from above, then mix them into the lowest part of the object | Low: 2 to 3 texture reads on the objects that use it (estimate) | High. Creek's boulders, lanterns and steps, and Island's walls | Built: `groundPicture(ctx, terrain.ground())` and `groundedMaterial` from `@null3d/engine/ground` |
| Layers blended by height | Moss sits in cracks, and sand fills the space between stones | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), with painted "reveal maps" | Yes, for 4 layers, by their [height maps](../docs/api/terrain.md#full-material-maps) | All paths | Low | Both | Built: `maps` with a height in each layer |
| One or two layers read per pixel | Many ground materials at a steady price | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf): one material per vertex, with paired transition materials | No. A terrain has 4 fixed layers | All paths. It also eases WebGL2's texture limit | Lowers it | Island needs sand, paving, dry grass, rock and soil | Planned (engine gaps): more than 4 layers at a steady price |
| Virtual texturing of the ground | Decals, roads and layers cost one read | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf); [Unreal's runtime virtual textures](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine) | No | Hard: page feedback and copies in each frame | High | Low at these sizes | Replaced by the stored picture of the blended ground, planned (small demos) |
| Mapping from three sides | Cliffs show no stretched rock | Common | Partly. `steepFaces` serves the terrain's rock layer, and Creek's cliff has its own code | All paths | Medium: 2 to 3 times the reads | Creek's cliff, Island's coast | Planned (engine gaps): a shared shader function |
| Hex tiling | The repeats of a texture vanish | [hex tiling](https://jcgt.org/published/0011/03/05/), a published method | None found | All paths | Medium: about 3 reads per map | Island's sand and slopes | Planned (engine gaps): one shader helper for terrain and materials |
| Cliffs as meshes on the height field | Coasts have real undercuts | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): its cliffs are rock models | Yes, by hand in Creek (`examples/showcase/creek/cliff.ts`) | All paths | Low | Both | Built: meshes with the ground blend |
| Erosion in the height field | Gullies and fans look cut by water | Common in terrain tools | None found | Offline, or once at load | None per frame | Island's hills | Planned (small demos): a build step |
| Ground that takes marks | Feet and wheels leave a trace in sand or snow | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) draws particles and shapes into a displacement buffer; [SIGGRAPH Advances 2020](https://advances.realtimerendering.com/s2020/index.html), The Last of Us Part II's snow | No | A pass with saved state, on WebGPU and WebGL2 | Low to medium | Island's beach. Nobody walks in Creek | Being built: prints and tracks in Island's sand |

## Plants

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Grass blades made on the GPU | Fields of single blades that move | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) doubled the amount | Yes ([D-419](decisions/D-419-gpu-grass.md)) | WebGPU compute, and instances on WebGL2 | High on weak devices. [Grass (@null3d/grass)](../docs/api/grass.md) gives 961 ms a frame for 20,000 tufts on a Galaxy Tab A9 Plus at High | Both | Built: `createGrass` from `@null3d/grass` |
| Clumps: near blades share height, lean and color | Grass reads as plants, where even grass reads as noise | Public copies of Tsushima's grass, by search results only | None found in `packages/grass`. Each tuft's tint, turn and size stands alone | All paths | Very low: one more hash | High for both | Planned (engine gaps): one more hash in the grass add-on |
| Wind in levels: trunk, branch and leaf | A tree moves in parts, each at its own pace | [Crysis](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-16-vegetation-procedural-animation-and-shading-crysis), from vertex colors; [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine), almost 300,000 plant bones in one area; [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage), 100,000 bones in about 0.1 ms | Mostly. `examples/lib/sway.ts` leans the whole tree, gives each branch its own weight and phase, and flutters the leaves. Branches do not turn about their joints | All paths | Low | Both | Built: `createWind` from `@null3d/wind`, with `examples/lib/sway.ts`. [D-420](decisions/D-420-wind-on-custom-materials.md) set turning branches aside |
| Crown normals bent outward | A crown shades as one soft mass | Common | Yes, in the model scripts (`tools/samples/blender/common.py`) | Asset work | None | Both | Practice: new models lose it easily |
| Leaf cover kept in small mips | Leaves do not thin out with distance | [Castaño's alpha mipmaps](https://www.ludicon.com/castano/blog/articles/computing-alpha-mipmaps/), from The Witness's trees | None found. Alpha to coverage is built, which is a different step | A build step | None per frame | Both | Planned (engine gaps): a step in the asset tool. Impostors keep their cover already |
| Plants that react to bodies | Grass parts, then springs back | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), with a damped spring; [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm), God of War | Partly. `wind.push` moves the air, but only the three newest pushes last, for three seconds each ([Wind (@null3d/wind)](../docs/api/wind.md)) | A small top-down picture with saved state, on all paths | Low | Island's walkers, and games | Planned (engine gaps): one picture that grass, sand, leaves and water read. `wind.push` moves the air |
| Leaf cards cut to the leaf's outline | Speed, so that more leaves fit | [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage): masks bring "a lot of overdraw" | Partly. Card levels ([D-470](decisions/D-470-look-alike-leaf-card-levels.md)), a view that shows overdraw, and a masked prepass | All paths. It matters most on phones | Saves time | Both | Built: look-alike card levels from the asset tool |
| Plants that can be cut | A sword cuts a field | [Ghost of Yōtei](https://blog.playstation.com/?p=411201), a "cut buffer" | No | As for plants that react | Low | Games only | Planned (engine gaps): one more channel of that picture |

## Placement and composition

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Placement by rules | Plants grow where slope, water, shade and neighbors allow | [Horizon Zero Dawn](https://www.guerrilla-games.com/read/gpu-based-procedural-placement-in-horizon-zero-dawn), with sounds, effects and wildlife; [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine) | Partly. Each demo has its own code, such as `examples/showcase/creek/valley.ts` and `examples/showcase/island/plan.ts` | At build time or once at load | None per frame | Both | Practice: write the rules for slope, water, shade and neighbors before you place a plant |
| Effects placed by the same rules | Leaves fall only under trees, and birds keep to the edges of a wood | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): a live map of biomes lets one emitter at the camera replace hundreds | Partly. Creek places falling leaves at each crown | All paths | Saves emitters | Both | Practice: leaves fall only under trees |
| Dressed edges | Grass at the foot of walls, leaves in corners, moss on the shaded side | Common | Partly | Content work | Low | High for both | Practice: grass at walls, leaves in corners, moss on the shaded side |
| Composition | A focal point, clear shapes, quiet areas and a near, middle and far layer make the first picture easy to read | Common | [D-170](decisions/D-170-showcase-camera.md) rules the showcase camera. No docs page covers composition | Content work | None | High for both | Practice: a focal point, clear shapes and quiet areas |

## Water

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Spectral ocean | Open sea with waves of many sizes | Common | Yes, in three bands (`createOcean`) | All paths | About 0.5 ms for 3 bands at 128 x 128, an estimate in [D-179](decisions/D-179-technique-rulings.md) | Island | Built: `createOcean` from `@null3d/water` |
| Waves that know the shore | Swell slows, turns, stands up and breaks | [SIGGRAPH Advances 2022](https://advances.realtimerendering.com/s2022/index.html): Horizon Forbidden West turned offline simulations into wave shapes and joined them into fronts; [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html) damps waves by depth | Partly. Island has its own breakers (`examples/showcase/island/sea.ts`), and the add-on has none | All paths: a baked map of depth and shore direction, with wave shapes on top | Medium | High for Island | Planned (engine gaps): in the water add-on, from Island's code |
| Wash on the sand, with a wet line that dries | The beach looks alive | Common | Partly. Island has the foam of the wash, and its wet band is painted | All paths, from the phase of the shore waves | Low | High for Island | Planned (engine gaps): with the shore waves |
| Ripples and wakes | Boats, falls and fish disturb the water | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine): footsteps and boat wakes; [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html); [wave particles](http://www.cemyuksel.com/research/waveparticles/); [WebGL Water](https://madebyevan.com/webgl-water/) | None found from objects. The add-on has rain rings, wind ripples and a fixed foam map | All paths, with saved state | Low: one or two steps a frame on a 256 x 256 grid (judgment) | High. Creek's pool and falls, Island's harbor | Planned (engine gaps): a small grid with saved state in the water add-on |
| Flow maps | Water runs round stones in any direction | [Portal 2](https://www.advances.realtimerendering.com/s2010/Vlachos-Waterflow%28SIGGRAPH%202010%20Advanced%20RealTime%20Rendering%20Course%29.pdf): about 4 texels a meter, 21 more instructions and 2 more reads | Partly. The current carries the waves, but foam trails only toward +x ([Water (@null3d/water)](../docs/api/water.md)) | All paths | Low | High for Creek, whose stream bends | Planned (engine gaps): the foam follows the current. The current carries the waves already |
| River rapids | Standing waves, drops and white water | [SIGGRAPH Advances 2016](https://advances.realtimerendering.com/s2016/index.html): Uncharted 4 shaped rivers from offline simulation | Partly. Creek has `currents`, foam round its stones from a `foamMap`, and falls. No standing waves were found | All paths, baked | Medium | Low: Creek is calm | Planned (engine gaps): standing waves that the bed shapes. Creek has the current, the foam and the falls |
| Foam with a memory | Streaks drift and thin out | [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html) fades foam over time | No. The surface works out its foam afresh in each frame | A pass with saved state | Low | Island | Planned (engine gaps): one more channel of the ripples |
| Bending and color loss with depth | Clear shallows and deep blue | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine) | Yes | All paths. It copies the scene's color | Medium | Both | Built: the water's refraction and depth color need no setting. A color of its own for the deep ocean is being built |
| Light scattered inside waves | Thin crests glow green | [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm): Crest has a simple form | None found in the water shader | All paths | Very low | Island at low sun | Planned (engine gaps): thin crests glow |
| Caustics | Light moves on the bed | [WebGL Water](https://madebyevan.com/webgl-water/); [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine) | Yes, as a pattern that does not follow the real waves | All paths | Low | Creek | Built: `caustics` of the water. Throw them on banks and bridges too |
| View from under water | Haze, a waterline and a bright window overhead | Common | Yes (`createUnderwater`) | All paths | Low | Creek | Built: `createUnderwater` |
| Waterfalls | Ropes of white water, spray and mist | Common | Yes (`createWaterfall`). Its foot does not stir the water below | All paths | Low to medium | Creek | Built: `createWaterfall` |
| Things that float and rock | Boats rise, roll and pull at their ropes | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine); [Jolt Physics](https://github.com/jrouwe/JoltPhysics) | Partly. The water gives its height, and Creek's leaves drift. `examples/showcase/island/town.ts` places the moored boats once | All paths: a height read at 3 or 4 points of each boat | Very low | High for Island | Planned (Creek and Island): Island's moored boats |

## Particles and effects

Six-way lit smoke and ribbons are in the technique review's [planned techniques](technique-review.md#planned-techniques), so the table gives only what a source adds to them.

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GPU particles | Dust, sparks and leaves in great numbers | [SIGGRAPH Advances 2017](https://advances.realtimerendering.com/s2017/index.html), Destiny; [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), tens of thousands of leaves on screen | Yes, in closed form ([D-131](decisions/D-131-particles.md)) | All paths | Low | Both | Built: `createParticles` from `@null3d/particles` |
| Particles with a memory | Leaves settle on ground and water, then blow away | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): leaves land, ride rivers and go over falls; [Ghost of Yōtei](https://blog.playstation.com/?p=411201): particles read terrain and water flow | No. A particle bounces on one flat plane | Compute on WebGPU, and passes with saved state on WebGL2 ([D-240](decisions/D-240-compute-passes.md)) | Medium | High for Creek, where maple leaves set the mood | Planned (engine gaps): a second kind of system. It needs a new ruling, because [D-131](decisions/D-131-particles.md) rejected simulation for the particles that exist |
| Lit and shadowed particles | Mist glows in sun and darkens in shade | [Unity's six-way lighting](https://unity.com/blog/engine-platform/realistic-smoke-with-6-way-lighting-in-vfx-graph), which says that "multiple AAA games" light smoke this way | No. The [gaps guide](gaps.md#gaps-on-the-docs-pages) lists it | All paths when lit per vertex: the sun, one shadow read and the sky | Low per vertex, high per pixel on phones | High. Creek's fall mist, Island's spray and smoke | Planned (Skyway): light from the sun, one shadow read and the sky |
| Six-way lit smoke | Smoke has a lit side and a bright rim | [Unity's six-way lighting](https://unity.com/blog/engine-platform/realistic-smoke-with-6-way-lighting-in-vfx-graph) | No | All paths, with two textures | Low | Medium | Planned (Skyway): after lit particles |
| Flipbooks blended by motion vectors | Smoke moves smoothly from few pictures | [Lozar's motion-vector blending](http://www.klemenlozar.com/frame-blending-with-motion-vectors/): the method comes from Killzone 2, and one example stretches 64 frames more than 10 times | Partly. Frames cross-fade, with no motion vectors | All paths | Low: one or two more reads | Medium | Planned (Skyway): with six-way smoke. `flipbook` cross-fades the frames |
| Soft particles | No hard line where smoke meets the ground | Common | Yes, and off on Low | All paths | One copy of the depth | Both | Built: `softness` |
| Sorting inside a system | Thick smoke layers in the right order | Common | No. [D-150](decisions/D-150-weighted-blended-transparency.md) and [D-261](decisions/D-261-moment-transparency.md) cover transparency without a sort | A GPU sort on WebGPU, a CPU sort on WebGL2 | Medium | Low | Planned (Skyway): a sort on the GPU, and on the CPU for WebGL2 |
| Live fluid simulation | Smoke and fire curl round things | [Niagara Fluids](https://dev.epicgames.com/documentation/en-us/unreal-engine/niagara-fluids-in-unreal-engine): 2D is for games, 3D for films, and it advises baking to flipbooks | Partly. The wind field is a small fluid solver | 2D runs in WebGL ([WebGL Fluid Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation)). 3D needs a desktop | High | Low | Replaced by baked flipbooks and the solved wind field |
| Volumes from files | A plume that the camera can circle | [Unreal's heterogeneous volumes](https://dev.epicgames.com/documentation/en-us/unreal-engine/heterogeneous-volumes-in-unreal-engine), experimental | None found for files. The engine draws volume fog and clouds | WebGPU, and heavy on phones | High | Low | Replaced by six-way lit smoke and Gaussian splats |
| Heat shimmer | Air wobbles over fire, stone and roofs | Common | None found as an effect. The underwater view bends the picture in the same way | All paths, as a custom effect | Low | Low to medium: Island's hot roofs | Planned (Creek and Island): a custom effect over hot roofs and fire |
| Trails and ribbons | Smooth streaks behind birds, blades and boats | [Niagara's renderers](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-module-reference-for-niagara-effects-in-unreal-engine) | Partly. An emitter that follows an object leaves separate particles, with no joined strip | All paths | Low | Games, Island's boats | Planned (Skyway): one joined strip behind an object |
| Particles as meshes, lights or decals | Real debris, and sparks that light a wall | [Niagara's renderers](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-module-reference-for-niagara-effects-in-unreal-engine); [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) spawns animals from particles | No. A particle is a flat quad | Compute on WebGPU | Medium | Medium | Planned (Skyway): with the lit particles |
| Dust and pollen in light | Air has depth | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) | Yes, as Creek's motes | All paths | Low | Both | Built: `createParticles`, as in Creek's motes |

## Cloth, ropes and breaking things

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloth, first tier: a wind bend in the vertex shader | Awnings, flags and curtains ripple in the gust that moves the trees | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) gives cloth and ropes the plants' wind | Yes: the far form of [cloth](../docs/api/cloth.md) ([D-510](decisions/D-510-cloth.md)) | All paths | Very low | High for Island | Built: the far form of `@null3d/cloth`. It needs no setting |
| Cloth, second tier: a solver | Cloth sags, folds, swings back and lies over things | [Ghost of Yōtei](https://blog.playstation.com/?p=411201): GPU cloth for clothes and "all of the hanging cloth in settlements"; [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine); [Unreal's clothing tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/clothing-tool-in-unreal-engine) | Yes: a solver near the camera ([D-510](decisions/D-510-cloth.md)) | All paths in WebAssembly, and a GPU form on WebGPU | See [What cloth costs](#what-cloth-costs) | Island first | Built: `createCloth` from `@null3d/cloth`, with `flag`, `awning`, `sheet` and `bunting` |
| Cloth baked to textures | Film-quality folds in a loop | [Houdini's vertex animation textures](https://www.sidefx.com/docs/houdini/nodes/out/labs--vertex_animation_textures-3.0.html); [Unreal's vertex animation tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/vertex-animation-tool-in-unreal-engine), up to 8,192 vertices a texture | No tool. A vertex offset can read such a texture | All paths | Low to draw. 17 x 17 points and 60 frames take about 280 KB (estimate) | One large sail or curtain | Planned (small demos): cloth motion in textures |
| Ropes, cables and garlands | Mooring lines, bunting and lamp strings hang and sway | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) makes some ropes and chains on the GPU | Yes: [cloth](../docs/api/cloth.md) hangs ropes and bunting | All paths: a hanging curve with a sideways sway | Very low | High for Island's harbor and square | Built: `cloth.rope` and `cloth.bunting` |
| Destruction | Walls and wood break | [Unreal's Chaos Destruction](https://dev.epicgames.com/documentation/en-us/unreal-engine/chaos-destruction-in-unreal-engine); [Assassin's Creed Shadows](https://www.ubisoft.com/en-au/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa) takes an object out of a merged batch when it must move | None found. A physics library and a model in parts can do it ([Using a physics library](../docs/guides/physics.md)) | All paths | Medium to high | None for the demos | Built: a model in parts with a [physics library](../docs/guides/physics.md) |
| Soft bodies | Things squash and wobble | [Jolt Physics](https://github.com/jrouwe/JoltPhysics) | No | All paths in WebAssembly | Medium | None | Planned (engine gaps): an adapter for a physics library that has them |
| Hair and fur as strands | Real hair | [SIGGRAPH Advances 2025](https://advances.realtimerendering.com/s2025/index.html), Indiana Jones and the Great Circle at 60 Hz; [Unreal's hair](https://dev.epicgames.com/documentation/en-us/unreal-engine/hair-rendering-and-simulation-in-unreal-engine) | No. [Planned techniques](technique-review.md#planned-techniques) places it | Heavy. Cards or shells suit the web | High | None: no character is seen close | Replaced by hair strips with hair shading, planned (characters) |

### What the engine gives a cloth

- `mesh.updateVertices` writes new positions and normals in each frame with no garbage, on every path ([Geometry](../docs/api/geometry.md)).
- An add-on can run its own WebAssembly on the job workers ([Tasks on the job workers](../docs/api/tasks.md)).
- A compute pass can keep its state between frames and run several steps in one. A vertex offset reads the result, so the cloth's shadow follows it. On WebGL2 the pass runs as a full-screen draw ([Render graph API](../docs/api/render.md)).
- `wind.read` gives the air at many points, and a shader reads the same field ([Wind (@null3d/wind)](../docs/api/wind.md)).

### How each kind of cloth works

| Kind | How it works | Good for | Limits |
| --- | --- | --- | --- |
| Wind bend | Each vertex has a weight, from 0 at the fixed edge to 1 at the free edge. A few waves run along the cloth, sized by the wind | Awnings, parasol rims, small flags, bunting and far laundry | The sag never changes, and nothing touches the cloth. The shader must bend the normal too, because a moved surface keeps its old one |
| WebAssembly on a job worker | XPBD: move the points, then correct the lengths, in many small steps ([XPBD](http://mmacklin.com/xpbd.pdf), [small steps](http://mmacklin.com/smallsteps.pdf)). Balls, capsules and planes are the obstacles | Some tens of cloths near the camera | It uploads positions and normals in each frame |
| WebGPU compute | The same solver, with its links sorted into groups that share no point ([an open WebGPU cloth](https://github.com/jspdown/cloth)) | Hundreds of cloths, or one very dense one | A second code path. Game logic cannot use the result, because reading it back is slow |
| WebGL2 passes | Each point reads its neighbors' last state and writes its own | A fallback if WebAssembly proves too slow | One draw per stored value and step. A published WebGL solver struggled past 10,000 points ([the WebGPU cloth paper](https://arxiv.org/abs/2507.11794)) |
| Baked | A texture holds each frame of the motion | One large cloth | It cannot react |

[`@null3d/cloth`](../docs/api/cloth.md) uses the WebAssembly solver near the camera and the wind bend far away ([D-510](decisions/D-510-cloth.md)). One solver serves WebGPU, compatibility mode and WebGL2, and the sketch can read where the cloth is.

### What cloth costs

A WebGPU mass-spring cloth holds 60 fps with 640,000 points and no collision, on an RTX 4070 Ti ([the WebGPU cloth paper](https://arxiv.org/abs/2507.11794)). Against a model of 50,000 triangles, the same work holds 30 fps with only 10,000 points. Collision with real meshes is therefore the main cost, and simple shapes avoid it. Matthias Müller reports 6,400 cloth triangles at more than 30 fps on a phone, in plain JavaScript ([Ten Minute Physics](https://matthias-research.github.io/pages/tenMinutePhysics/index.html)).

[D-510](decisions/D-510-cloth.md) holds the measured cost of null3D's cloth. The figures below are estimates for one size.

A cloth of 17 x 17 points has 289 points and 512 triangles. Twenty-four of them have about 7,000 points and 12,300 triangles, near twice Müller's phone figure. Their positions and normals upload about 170 KB in each frame.

A budget to test is 24 solved cloths on a desktop and 6 on a phone, with the wind bend for the rest.

<details>
<summary>Technical details: why cloth state needs 32-bit floats on the GPU</summary>

A 16-bit float between 1 and 2 m moves in steps of about 1 mm. In a step of 1/360 s, gravity moves a point at rest by about 0.08 mm. A position in 16 bits therefore rounds back to where it was, and the cloth freezes.

A compute pass keeps its state in `rgba16float`, `r32float` or `rgba8unorm` layers. A GPU cloth needs one `r32float` layer for each number. It can also store small offsets from the rest shape.

</details>

### Where a wind bend is enough

A wind bend is enough for cloth that is tight, small or more than about 15 m away. That covers most awnings, all parasols, far flags, bunting and rows of laundry. The distance is a judgment.

A solver is worth its cost for cloth that hangs free near the camera. It also suits cloth that folds, wraps a pole, takes a push from a person or swings back after a gust.

One wind must drive everything. Cloth, trees, grass, smoke and water take the same gust at the same time, as in [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) and [Ghost of Yōtei](https://blog.playstation.com/?p=411201).

### Cloth for the two showcase demos

| Demo | Cloth | Kind |
| --- | --- | --- |
| Creek | A split curtain (noren) of 2 or 3 panels at the gate | Solver. It hangs free and close to the camera |
| Creek | Paper streamers, a straw rope and a small red bib on a stone figure | Wind bend and rope |
| Creek | Carp streamers on a pole, if the season and the mood allow it | Solver or baked |
| Island | The awnings and the parasols, which stand still | Wind bend on the free edges |
| Island | Laundry lines across the lanes | Solver near, wind bend far |
| Island | Furled sails, boat flags and tablecloth corners | Wind bend, with one large flag by solver |
| Island | Mooring lines and lamp strings | Rope |

Island's cloth is being built with `@null3d/cloth`. Creek has no cloth yet, and one good curtain suits a calm garden. Check that each cultural item is used correctly before it goes in.

## Characters and small life

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crowds with baked poses | Streets full of people | Common | Partly. Far characters update less often ([D-161](decisions/D-161-crowd-update-rates.md)). The baked path is an [open change](technique-review.md#animation) | All paths | Low | Island's far walkers | Planned (engine gaps): as the technique review describes |
| Motion matching | Steps and turns fit the path | [Unreal's motion matching](https://dev.epicgames.com/documentation/en-us/unreal-engine/motion-matching-in-unreal-engine) | No. Inertial transitions exist ([D-165](decisions/D-165-inertial-transitions.md)) | CPU work, with large clip data | Medium | Low | Replaced by inertial transitions, with foot placement |
| Foot placement | Feet meet steps and slopes | Common | Partly. [D-139](decisions/D-139-joint-overrides.md) has joint overrides and look-at. The limb solver is a [ranked gap](technique-review.md#gaps-ranked) | All paths | Very low | Island: people on stairs | Planned (engine gaps): the limb solver |
| Secondary motion | Skirts, hats and tassels lag behind the body | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | None found. A sketch can drive joints by hand | All paths | Very low | Medium: Island's walkers | Planned (Skyway): springs on the joint overrides |
| Facial animation | Faces talk | Common | Morph targets ([D-51](decisions/D-51-morph-targets.md)) | All paths | Low to medium | None | Built: morph targets in the model file |
| Dirt, water and snow on characters | People belong to the place | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | No | All paths | Low | None | Planned (engine gaps): the shared masks, on skinned materials |
| Small life | Birds, butterflies, fish, crabs and cats | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): frogs, cranes, fish, crabs and insects that flee from people | Partly. Island has crows that perch and scatter, and Creek has fireflies. No fish, butterflies or gulls | All paths: instances whose wings or bodies bend in the shader | Very low | High. Koi and dragonflies in Creek, gulls and fish in Island | Practice: birds, fish and insects, as instances whose bodies bend in the shader |

## How sure the facts are

- The links to SIGGRAPH Advances 2016, 2017, 2019, 2020, 2022 and 2025 rest on the talks' abstracts. The slides may say more.
- Grass clumps in Ghost of Tsushima rest on public copies of its grass. Sucker Punch's own article does not mention them.
- The WebGPU cloth paper tested one desktop card. Its text gives two figures for collision that do not agree, so treat them as rough.
- `r32float` state on WebGL2 needs a browser extension for float targets. No phone test covers it here.
- The weakest "None found" entries are the glow in wave crests and leaf cover in small mips.

## Sources

- Geometry: [Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine), [The Nanite talk](https://advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf), [Assassin's Creed Shadows](https://www.ubisoft.com/en-au/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa), [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine), [Nanite-webgpu](https://github.com/Scthe/nanite-webgpu), [Unreal's World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine).
- Browsers: [Chrome's WebGPU notes](https://developer.chrome.com/blog/new-in-webgpu-157-160).
- Games, across topics: [Ghost of Yōtei](https://blog.playstation.com/?p=411201), [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm), [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), [SIGGRAPH Advances 2020](https://advances.realtimerendering.com/s2020/index.html).
- Plants and placement: [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage), [Crysis](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-16-vegetation-procedural-animation-and-shading-crysis), [Castaño's alpha mipmaps](https://www.ludicon.com/castano/blog/articles/computing-alpha-mipmaps/), [Horizon Zero Dawn](https://www.guerrilla-games.com/read/gpu-based-procedural-placement-in-horizon-zero-dawn).
- Terrain: [Geometry clipmaps](https://hhoppe.com/geomclipmap.pdf), [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), [Unreal's runtime virtual textures](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine), [Hex tiling](https://jcgt.org/published/0011/03/05/).
- Water: [SIGGRAPH Advances 2022](https://advances.realtimerendering.com/s2022/index.html), [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html), [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine), [Wave particles](http://www.cemyuksel.com/research/waveparticles/), [WebGL Water](https://madebyevan.com/webgl-water/), [Portal 2](https://www.advances.realtimerendering.com/s2010/Vlachos-Waterflow%28SIGGRAPH%202010%20Advanced%20RealTime%20Rendering%20Course%29.pdf), [SIGGRAPH Advances 2016](https://advances.realtimerendering.com/s2016/index.html).
- Destruction and soft bodies: [Jolt Physics](https://github.com/jrouwe/JoltPhysics), [Unreal's Chaos Destruction](https://dev.epicgames.com/documentation/en-us/unreal-engine/chaos-destruction-in-unreal-engine).
- Particles and effects: [SIGGRAPH Advances 2017](https://advances.realtimerendering.com/s2017/index.html), [Unity's six-way lighting](https://unity.com/blog/engine-platform/realistic-smoke-with-6-way-lighting-in-vfx-graph), [Lozar's motion-vector blending](http://www.klemenlozar.com/frame-blending-with-motion-vectors/), [Niagara Fluids](https://dev.epicgames.com/documentation/en-us/unreal-engine/niagara-fluids-in-unreal-engine), [WebGL Fluid Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation), [Unreal's heterogeneous volumes](https://dev.epicgames.com/documentation/en-us/unreal-engine/heterogeneous-volumes-in-unreal-engine), [Niagara's renderers](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-module-reference-for-niagara-effects-in-unreal-engine).
- Cloth: [Unreal's clothing tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/clothing-tool-in-unreal-engine), [XPBD](http://mmacklin.com/xpbd.pdf), [Small steps](http://mmacklin.com/smallsteps.pdf), [An open WebGPU cloth](https://github.com/jspdown/cloth), [The WebGPU cloth paper](https://arxiv.org/abs/2507.11794), [Ten Minute Physics](https://matthias-research.github.io/pages/tenMinutePhysics/index.html).
- Baked cloth: [Houdini's vertex animation textures](https://www.sidefx.com/docs/houdini/nodes/out/labs--vertex_animation_textures-3.0.html), [Unreal's vertex animation tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/vertex-animation-tool-in-unreal-engine).
- Characters: [SIGGRAPH Advances 2025](https://advances.realtimerendering.com/s2025/index.html), [Unreal's hair](https://dev.epicgames.com/documentation/en-us/unreal-engine/hair-rendering-and-simulation-in-unreal-engine), [Unreal's motion matching](https://dev.epicgames.com/documentation/en-us/unreal-engine/motion-matching-in-unreal-engine).

No claim above rests on these two. [Vertex Block Descent](https://arxiv.org/abs/2403.06321) is a newer cloth and soft-body solver. [three.js's WebGPU cloth example](https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/webgpu_compute_cloth.html) is a grid of 30 x 30.
