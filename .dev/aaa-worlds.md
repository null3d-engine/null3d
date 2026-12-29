# Worlds, water, plants, effects and cloth

This guide compares null3D with large games in the parts of a scene that are neither light nor surface. It covers geometry, terrain, plants, placement, water, particles, cloth, characters and small life. It says what each technique does for the eye, who ships it, what it needs in a browser and how far null3D is with it.

These techniques are not optional. Apply every one whose subject the scene contains, wherever the engine and the platform can run it. Only a preset or the quality control switches one off, at runtime, when the measured frame rate requires it.

null3D has most of the large systems. They include GPU culling, cluster levels, impostors, a spectral ocean, rivers, waterfalls, GPU grass, a solved wind field and cloth. Rocks and walls can blend into the ground.

What it lacks is mostly contact between things. Smoke ignores the light, and boats do not disturb the water.

The [technique review](technique-review.md) compares the engine's methods with other engines, and the [gaps guide](gaps.md) lists what the docs name as limits. This guide links to them where they already cover a topic:

- Culling, drawing and three.js's own effects: [Geometry, culling and drawing](technique-review.md#geometry-culling-and-drawing) and [What three.js has](technique-review.md#what-threejs-has).
- Limb solvers (IK) and the physics adapter: [Gaps, ranked](technique-review.md#gaps-ranked).
- Baked joint textures for crowds: [Animation](technique-review.md#animation).
- Six-way lit smoke, ribbons and strand hair: [the review of newer techniques](technique-review.md#newer-techniques).

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## How to read the tables

- "In null3D" describes the code in this repository. "None found" means that a text search of the packages, crates, docs and examples has no hit.
- A game or engine with a link is one that the linked source names. "Common" marks general practice, with no source.
- "State" uses the words of [the AAA rendering guide](aaa-rendering.md#the-state-of-each-technique).
- Costs with a link come from that source. "Estimate" marks arithmetic that no test has measured.
- "Value" is a judgment. Creek and Island are showcase scenes, a Japanese garden and a Mediterranean island town. A row names one only as an example of what it shows.

## The most valuable gaps

The order weighs what a viewer sees in a natural scene against the size of the work. It is a judgment.

| Rank | What the engine lacks | What it would gain |
| --- | --- | --- |
| 1 | Lit and shadowed particles | Mist, spray and smoke glow in sun and darken in shade |
| 2 | Water that reacts | Boats, falls and fish leave ripples and wakes |
| 3 | Shore waves and wash in the water add-on | Swell turns, stands up and breaks on every beach. Island's breakers are code of its own |
| 4 | A helper for boats that float and rock | Moored boats move with the water. The water's `surfaceHeight` gives the height that it needs |
| 5 | Particles that remember where they landed | Leaves settle, gather and go over a fall |
| 6 | One picture of what touches the ground | Grass, sand, leaves and water share one answer |
| 7 | Leaf cover kept in small mips | Far leaves stay thick |

Four more sit just outside this list: a shared mapping from three sides, a glow in wave crests, foot placement and baked poses for crowds.

Rules for placement, composition and small life need no engine work. They decide more of the picture than a new effect does.

## Geometry and detail

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Virtualized geometry: a tree of small triangle clusters | Close surfaces stay sharp, and far ones change with no visible jump | [Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine); [Assassin's Creed Shadows](https://www.ubisoft.com/en-au/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa), as "Micropolygon" | Partly. [D-213](decisions/D-213-cluster-levels.md) cuts one copy of a static mesh into patches of about 128 triangles. Instance batches draw whole levels | WebGPU, and WebGL2 with `WEBGL_multi_draw` | [the Nanite talk](https://advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf): about 2.5 ms for geometry and 2 ms for materials at about 1400p | Large rock and ground meshes | Built: `bunx @null3d/cli assets optimize --clusters`, for large static meshes |
| Meshlets with mesh shaders | More small shapes for the same time | [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine) | Partly. [D-307](decisions/D-307-mesh-pieces.md) culls pieces of a level, with no mesh shaders | No mesh shaders: WebGPU has only [draft proposals](technique-review.md#browser-gpu-features). Fine clusters run in compute ([nanite-webgpu](https://github.com/Scthe/nanite-webgpu)) | No browser figure | General | Native only for the [mesh shader stage](aaa-rendering.md#what-a-native-build-can-add). In compute: partly, as mesh pieces |
| Visibility buffer with triangles drawn in compute | Film-like density with little wasted shading | [the Nanite talk](https://advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf), 3 times faster than hardware on average for small triangles | No. [D-179](decisions/D-179-technique-rulings.md) ruling 27 ties it to browser support | Chrome's `atomic-vec2u-min-max` feature is made for this use ([Chrome's WebGPU notes](https://developer.chrome.com/blog/new-in-webgpu-157-160)). It is optional per device, and WebGL2 has no equivalent. [nanite-webgpu](https://github.com/Scthe/nanite-webgpu) runs without it by cutting depth to 16 bits | High: a second renderer | Low for scenes that are not short of triangles | Replaced by cluster levels and mesh pieces |
| Levels of detail with a cross-fade | Trees and rocks change shape with no jump | Common | Yes, dithered ([D-211](decisions/D-211-lod-fade-and-distance-bands.md)). Alpha-hash, skinned and displaced materials switch at once | All paths | Low | Every large scene | Built: `mesh.setLevels`, or the levels in a model file |
| Impostors: far objects as lit pictures | Far woods stay full | [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm): God of War's card clusters; [nanite-webgpu](https://github.com/Scthe/nanite-webgpu) | Yes ([D-274](decisions/D-274-impostors.md)) | All paths | Low | Far woods | Built: `createImpostors` from `@null3d/impostors` |
| HLOD: a whole block becomes one far mesh | Far towns stay complete | [Unreal's World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine) | Partly. `mergeFarGeometry` merges copies of one mesh per cell. None found that merges mixed buildings and bakes their textures | All paths | Low to draw, but it needs a bake tool | Towns seen from far away | Partly: `mergeFarGeometry` merges copies of one mesh. No tool merges mixed buildings and bakes their textures |
| World streaming by cell | A large world with no loading screen | [Unreal's World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) loads only the levels that its first frame needs | Partly. Levels stream by distance band ([D-228](decisions/D-228-staged-levels.md)), and splats stream. There is no grid of world cells | All paths. The network is the limit | Medium | Worlds too large for memory | Partly: levels stream by distance. There is no grid of world cells |
| Real relief near the camera | Gravel, bark and paving have true outlines | [Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) for terrain | Partly. [Materials](../docs/api/materials.md) has displacement and parallax. Terrain layers take neither | WebGPU can split triangles in compute. WebGL2 uses parallax | Medium: 8 to 32 texture reads per pixel for null3D's parallax | Gravel, paving and bark | Built: `displacementMap` with `parallax: true`, for the few closest patches. Terrain layers do not take it |
| Foliage voxels | A far crown keeps its volume | [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage), marked experimental | No. Leaf-card levels and impostors do this job ([D-470](decisions/D-470-look-alike-leaf-card-levels.md)) | Needs the visibility buffer first | High | Low | Replaced by leaf-card levels and impostors |

## Terrain and contact with the ground

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Terrain levels around the camera | Fine ground near, cheap hills far | [geometry clipmaps](https://hhoppe.com/geomclipmap.pdf); [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), a height map with a quadtree | Yes. A quadtree with morphing ([Terrain (@null3d/terrain)](../docs/api/terrain.md)) | All paths | Low: about 200 blocks and 130,000 triangles at the defaults | Wide land | Built: `createTerrain` |
| Objects blended into the ground | Rocks, walls and trunks look planted, with no hard line at the foot | [Unreal's runtime virtual textures](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine): many meshes write to and read from one picture of the ground | Yes: [ground picture](../docs/api/ground.md) ([D-509](decisions/D-509-ground-blending.md)) | All paths. Bake the ground's color, normal and height from above, then mix them into the lowest part of the object | Low: 2 to 3 texture reads on the objects that use it (estimate) | High for boulders, steps and walls | Built: `groundPicture(ctx, terrain.ground())` and `groundedMaterial` from `@null3d/engine/ground` |
| Layers blended by height | Moss sits in cracks, and sand fills the space between stones | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), with painted "reveal maps" | Yes, for 4 layers, by their [height maps](../docs/api/terrain.md#full-material-maps) | All paths | Low | Mixed ground | Built: `maps` with a height in each layer |
| One or two layers read per pixel | Many ground materials at a steady price | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf): one material per vertex, with paired transition materials | No. A terrain has 4 fixed layers | All paths. It also eases WebGL2's texture limit | Lowers it | Land with many kinds of ground | Not in the engine. A terrain takes 4 layers at most |
| Virtual texturing of the ground | Decals, roads and layers cost one read | [Call of Duty's terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf); [Unreal's runtime virtual textures](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine) | No | Hard: page feedback and copies in each frame | High | Low at these sizes | Not in the engine. The 4 terrain layers with `farTile` serve |
| Mapping from three sides | Cliffs show no stretched rock | Common | Partly. `steepFaces` serves the terrain's rock layer, and Creek's cliff has its own code | All paths | Medium: 2 to 3 times the reads | Cliffs and coasts | Partly: `steepFaces` serves the terrain's rock layer. Other meshes need shader code of their own |
| Hex tiling | The repeats of a texture vanish | [hex tiling](https://jcgt.org/published/0011/03/05/), a published method | Yes: `hexTiling` on standard materials ([D-537](decisions/D-537-hex-tiling.md)) | All paths | Medium: about 3 reads per map | Sand and slopes | Built for standard materials: `hexTiling` ([D-537](decisions/D-537-hex-tiling.md)). `hideRepeat` hides the repeat in terrain layers; Island's golf turf and fallback road and town surfaces use `hexTiling` |
| Cliffs as meshes on the height field | Coasts have real undercuts | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): its cliffs are rock models | Yes, by hand in Creek (`examples/showcase/creek/cliff.ts`) | All paths | Low | Coasts and gorges | Built: meshes with the ground blend |
| Erosion in the height field | Gullies and fans look cut by water | Common in terrain tools | None found | Offline, or once at load | None per frame | Hills | Not in the engine. Take the height map from a terrain tool |
| Ground that takes marks | Feet and wheels leave a trace in sand or snow | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) draws particles and shapes into a displacement buffer; [SIGGRAPH Advances 2020](https://advances.realtimerendering.com/s2020/index.html), The Last of Us Part II's snow | No | A pass with saved state, on WebGPU and WebGL2 | Low to medium | Beaches, snow and mud | Not in the engine. Decals can mark a few prints |

## Plants

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Grass blades made on the GPU | Fields of single blades that move | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) doubled the amount | Yes ([D-419](decisions/D-419-gpu-grass.md)) | WebGPU compute, and instances on WebGL2 | High on weak devices. [Grass (@null3d/grass)](../docs/api/grass.md) gives 961 ms a frame for 20,000 tufts on a Galaxy Tab A9 Plus at High | Every natural ground | Built: `createGrass` from `@null3d/grass` |
| Clumps: near blades share height, lean and color | Grass reads as plants, where even grass reads as noise | Public copies of Tsushima's grass, by search results only | Yes: `placeTufts` in `packages/grass` | All paths | Very low: a search at load, and one more texel for each tuft | High for meadows | Built: `createGrass`, with `clump` for the spacing |
| Wind in levels: trunk, branch and leaf | A tree moves in parts, each at its own pace | [Crysis](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-16-vegetation-procedural-animation-and-shading-crysis), from vertex colors; [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine), almost 300,000 plant bones in one area; [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage), 100,000 bones in about 0.1 ms | Mostly. `examples/lib/sway.ts` leans the whole tree, gives each branch its own weight and phase, and flutters the leaves. Branches do not turn about their joints | All paths | Low | Every tree | Built: `createWind` from `@null3d/wind`, with `examples/lib/sway.ts` to copy. Branches do not turn about their joints ([D-420](decisions/D-420-wind-on-custom-materials.md)) |
| Crown normals bent outward | A crown shades as one soft mass | Common | Yes, in the model scripts (`tools/samples/blender/common.py`) | Asset work | None | Every tree | Practice: new models lose it easily |
| Leaf cover kept in small mips | Leaves do not thin out with distance | [Castaño's alpha mipmaps](https://www.ludicon.com/castano/blog/articles/computing-alpha-mipmaps/), from The Witness's trees | None found. Alpha to coverage is built, which is a different step | A build step | None per frame | Every plant | Partly: impostors keep their cover, and `alphaToCoverage` smooths the edges. Mip levels take a plain average |
| Plants that react to bodies | Grass parts, then springs back | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), with a damped spring; [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm), God of War | Partly. `wind.push` moves the air, but only the three newest pushes last, for three seconds each ([Wind (@null3d/wind)](../docs/api/wind.md)) | A small top-down picture with saved state, on all paths | Low | Walkers in grass, and games | Partly: `wind.push` moves the air, and only the three newest pushes last |
| Leaf cards cut to the leaf's outline | Speed, so that more leaves fit | [Nanite Foliage](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-foliage): masks bring "a lot of overdraw" | Partly. Card levels ([D-470](decisions/D-470-look-alike-leaf-card-levels.md)), a view that shows overdraw, and a masked prepass | All paths. It matters most on phones | Saves time | Every plant with cards | Built: look-alike card levels from the asset tool |
| Plants that can be cut | A sword cuts a field | [Ghost of Yōtei](https://blog.playstation.com/?p=411201), a "cut buffer" | No | As for plants that react | Low | Games only | Not in the engine. Hide or change the instances that a cut reaches |

## Placement and composition

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Placement by rules | Plants grow where slope, water, shade and neighbors allow | [Horizon Zero Dawn](https://www.guerrilla-games.com/read/gpu-based-procedural-placement-in-horizon-zero-dawn), with sounds, effects and wildlife; [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine) | Partly. Each showcase scene has code of its own, such as `examples/showcase/creek/valley.ts` | At build time or once at load | None per frame | Every natural scene | Practice: write the rules for slope, water, shade and neighbors before you place a plant |
| Effects placed by the same rules | Leaves fall only under trees, and birds keep to the edges of a wood | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): a live map of biomes lets one emitter at the camera replace hundreds | Partly. Creek places falling leaves at each crown | All paths | Saves emitters | Every natural scene | Practice: leaves fall only under trees |
| Dressed edges | Grass at the foot of walls, leaves in corners, moss on the shaded side | Common | Partly | Content work | Low | High everywhere | Practice: grass at walls, leaves in corners, moss on the shaded side |
| Composition | A focal point, clear shapes, quiet areas and a near, middle and far layer make the first picture easy to read | Common | [D-170](decisions/D-170-showcase-camera.md) rules the showcase camera. No docs page covers composition | Content work | None | High everywhere | Practice: a focal point, clear shapes and quiet areas |

## Water

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Spectral ocean | Open sea with waves of many sizes | Common | Yes, in three bands (`createOcean`) | All paths | About 0.5 ms for 3 bands at 128 x 128, an estimate in [D-179](decisions/D-179-technique-rulings.md) | Coasts and ships | Built: `createOcean` from `@null3d/water` |
| Waves that know the shore | Swell slows, turns, stands up and breaks | [SIGGRAPH Advances 2022](https://advances.realtimerendering.com/s2022/index.html): Horizon Forbidden West turned offline simulations into wave shapes and joined them into fronts; [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html) damps waves by depth | Built: `createOcean` takes a `shore`, a baked map of depth and travel time, with breakers that stand up and break and white water behind the lip (`api/water`) | All paths: a baked map of depth and travel time, with wave shapes on top | Medium | High for beaches | Built: `createOcean`'s `shore` |
| Wash on the sand, with a wet line that dries | The beach looks alive | Common | Built: the sea's `shore` draws the wash, the wet film that darkens the sand, and its drying over the dry time (`api/water`) | All paths, from the phase of the shore waves | Low | High for beaches | Built: `createOcean`'s `shore` |
| Ripples and wakes | Boats, falls and fish disturb the water | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine): footsteps and boat wakes; [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html); [wave particles](http://www.cemyuksel.com/research/waveparticles/); [WebGL Water](https://madebyevan.com/webgl-water/) | Yes: objects push a state grid of ripples, wakes and foam | All paths, with saved state | Low: a 64 x 64 grid, by preset up to 256 on WebGPU and 192 on WebGL2, with the governor lowering size and runs when frames run long | High for pools, falls and harbors | Built: `createWater` and `createOcean` take a `state` grid, and `createWaterState` makes one to share. The foam map still marks where the water breaks |
| Flow maps | Water runs round stones in any direction | [Portal 2](https://www.advances.realtimerendering.com/s2010/Vlachos-Waterflow%28SIGGRAPH%202010%20Advanced%20RealTime%20Rendering%20Course%29.pdf): about 4 texels a meter, 21 more instructions and 2 more reads | Partly. The current carries the waves and the state grid's foam, but the foam map's trails still run only toward +x ([Water (@null3d/water)](../docs/api/water.md)) | All paths | Low | High for streams that bend | Partly: the current carries the waves and the state grid's foam along any current. The foam map's trails still run only toward +x |
| River rapids | Standing waves, drops and white water | [SIGGRAPH Advances 2016](https://advances.realtimerendering.com/s2016/index.html): Uncharted 4 shaped rivers from offline simulation | Partly. Creek has `currents`, foam round its stones from a `foamMap`, and falls. No standing waves were found | All paths, baked | Medium | Fast rivers | Partly: `currents`, `foamMap` and falls. There are no standing waves |
| Foam with a memory | Streaks drift and thin out | [Crest](https://crest.readthedocs.io/en/4.14/user/ocean-simulation.html) fades foam over time | Yes, in the state grid | A pass with saved state | Low | Seas and falls | Built: the state grid keeps foam, carries it with the current and fades it |
| Bending and color loss with depth | Clear shallows and deep blue | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine) | Yes | All paths. It copies the scene's color | Medium | All water | Built: the water's refraction and depth color need no setting |
| Light scattered inside waves | Thin crests glow green | [SIGGRAPH Advances 2019](https://advances.realtimerendering.com/s2019/index.htm): Crest has a simple form | None found in the water shader | All paths | Very low | Seas at a low sun | Not in the engine |
| Caustics | Light moves on the bed | [WebGL Water](https://madebyevan.com/webgl-water/); [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine) | Yes, as a pattern that does not follow the real waves | All paths | Low | Clear shallow water | Built: `water.setCaustics([r, g, b])`. They start at 0, which draws none |
| View from under water | Haze, a waterline and a bright window overhead | Common | Yes (`createUnderwater`) | All paths | Low | A camera that can dive | Built: `createUnderwater` |
| Waterfalls | Ropes of white water, spray and mist | Common | Yes (`createWaterfall`). Its foot does not stir the water below | All paths | Low to medium | Cliffs and weirs | Built: `createWaterfall` |
| Things that float and rock | Boats rise, roll and pull at their ropes | [Unreal's water](https://dev.epicgames.com/documentation/en-us/unreal-engine/water-system-in-unreal-engine); [Jolt Physics](https://github.com/jrouwe/JoltPhysics) | Partly. The water gives its height, and Creek's leaves drift | All paths: a height read at 3 or 4 points of each boat | Very low | High for boats and harbors | Partly: read `surfaceHeight` at a few points of each hull, and move the boat in the sketch |

## Particles and effects

The [technique review](technique-review.md#newer-techniques) covers six-way lit smoke and ribbons too, so the table gives only what a source adds to them.

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GPU particles | Dust, sparks and leaves in great numbers | [SIGGRAPH Advances 2017](https://advances.realtimerendering.com/s2017/index.html), Destiny; [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), tens of thousands of leaves on screen | Yes, in closed form ([D-131](decisions/D-131-particles.md)) | All paths | Low | Every scene with dust, spray or fire | Built: `createParticles` from `@null3d/particles` |
| Particles with a memory | Leaves settle on ground and water, then blow away | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): leaves land, ride rivers and go over falls; [Ghost of Yōtei](https://blog.playstation.com/?p=411201): particles read terrain and water flow | Yes, for leaves ([D-517](decisions/D-517-settling-leaves.md)) | All paths: the processor moves the few leaves in motion | Low | High where leaves fall | Built: `createLeaves` from `@null3d/particles` |
| Lit and shadowed particles | Mist glows in sun and darkens in shade | [Unity's six-way lighting](https://unity.com/blog/engine-platform/realistic-smoke-with-6-way-lighting-in-vfx-graph), which says that "multiple AAA games" light smoke this way | No. The [gaps guide](gaps.md#gaps-on-the-docs-pages) lists it | All paths when lit per vertex: the sun, one shadow read and the sky | Low per vertex, high per pixel on phones | High for mist, spray and smoke | Not in the engine. Give each effect the color of the light at its place |
| Six-way lit smoke | Smoke has a lit side and a bright rim | [Unity's six-way lighting](https://unity.com/blog/engine-platform/realistic-smoke-with-6-way-lighting-in-vfx-graph) | No | All paths, with two textures | Low | Medium | Not in the engine. `flipbook` plays smoke in one light |
| Flipbooks blended by motion vectors | Smoke moves smoothly from few pictures | [Lozar's motion-vector blending](http://www.klemenlozar.com/frame-blending-with-motion-vectors/): the method comes from Killzone 2, and one example stretches 64 frames more than 10 times | Partly. Frames cross-fade, with no motion vectors | All paths | Low: one or two more reads | Medium | Partly: `flipbook` cross-fades the frames, with no motion vectors |
| Soft particles | No hard line where smoke meets the ground | Common | Yes, and off on Low | All paths | One copy of the depth | Smoke, mist and spray | Built: `softness` |
| Sorting inside a system | Thick smoke layers in the right order | Common | No. [D-150](decisions/D-150-weighted-blended-transparency.md) and [D-261](decisions/D-261-moment-transparency.md) cover transparency without a sort | A GPU sort on WebGPU, a CPU sort on WebGL2 | Medium | Low | Not in the engine. `weighted` blending needs no sort for other surfaces |
| Live fluid simulation | Smoke and fire curl round things | [Niagara Fluids](https://dev.epicgames.com/documentation/en-us/unreal-engine/niagara-fluids-in-unreal-engine): 2D is for games, 3D for films, and it advises baking to flipbooks | Partly. The wind field is a small fluid solver | 2D runs in WebGL ([WebGL Fluid Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation)). 3D needs a desktop | High | Low | Replaced by baked flipbooks and the solved wind field |
| Volumes from files | A plume that the camera can circle | [Unreal's heterogeneous volumes](https://dev.epicgames.com/documentation/en-us/unreal-engine/heterogeneous-volumes-in-unreal-engine), experimental | None found for files. The engine draws volume fog and clouds | WebGPU, and heavy on phones | High | Low | Replaced by Gaussian splats, volumetric fog and flipbooks |
| Heat shimmer | Air wobbles over fire, stone and roofs | Common | None found as an effect. The underwater view bends the picture in the same way | All paths, as a custom effect | Low | Fire and hot roofs | Not in the engine. A [custom effect](../docs/api/post.md#custom-effects) can bend the picture |
| Trails and ribbons | Smooth streaks behind birds, blades and boats | [Niagara's renderers](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-module-reference-for-niagara-effects-in-unreal-engine) | Partly. An emitter that follows an object leaves separate particles, with no joined strip | All paths | Low | Games, birds and boats | Not in the engine as a particle. Wide lines, or a mesh that you update, can draw one |
| Particles as meshes, lights or decals | Real debris, and sparks that light a wall | [Niagara's renderers](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-module-reference-for-niagara-effects-in-unreal-engine); [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) spawns animals from particles | No. A particle is a flat quad | Compute on WebGPU | Medium | Medium | Not in the engine. Use an instance batch for debris, and point lights for a few sparks |
| Dust and pollen in light | Air has depth | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) | Yes, as Creek's motes | All paths | Low | Every shaft of light | Built: `createParticles`, as Creek's motes show |

## Cloth, ropes and breaking things

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloth, first tier: a wind bend in the vertex shader | Awnings, flags and curtains ripple in the gust that moves the trees | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) gives cloth and ropes the plants' wind | Yes: the far form of [cloth](../docs/api/cloth.md) ([D-514](decisions/D-514-cloth.md)) | All paths | Very low | High for towns and harbors | Built: the far form of `@null3d/cloth`. It needs no setting |
| Cloth, second tier: a solver | Cloth sags, folds, swings back and lies over things | [Ghost of Yōtei](https://blog.playstation.com/?p=411201): GPU cloth for clothes and "all of the hanging cloth in settlements"; [Alan Wake 2](https://www.remedygames.com/article/how-northlight-makes-alan-wake-2-shine); [Unreal's clothing tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/clothing-tool-in-unreal-engine) | Yes: a solver near the camera ([D-514](decisions/D-514-cloth.md)) | All paths in WebAssembly, and a GPU form on WebGPU | See [What cloth costs](#what-cloth-costs) | High for free cloth near the camera | Built: `createCloth` from `@null3d/cloth`, with `flag`, `awning`, `sheet` and `bunting` |
| Cloth baked to textures | Film-quality folds in a loop | [Houdini's vertex animation textures](https://www.sidefx.com/docs/houdini/nodes/out/labs--vertex_animation_textures-3.0.html); [Unreal's vertex animation tool](https://dev.epicgames.com/documentation/en-us/unreal-engine/vertex-animation-tool-in-unreal-engine), up to 8,192 vertices a texture | No tool. A vertex offset can read such a texture | All paths | Low to draw. 17 x 17 points and 60 frames take about 280 KB (estimate) | One large sail or curtain | Not in the engine as a tool. A vertex offset can read a texture that another tool baked |
| Ropes, cables and garlands | Mooring lines, bunting and lamp strings hang and sway | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) makes some ropes and chains on the GPU | Yes: [cloth](../docs/api/cloth.md) hangs ropes and bunting | All paths: a hanging curve with a sideways sway | Very low | High for harbors and squares | Built: `cloth.rope` and `cloth.bunting` |
| Destruction | Walls and wood break | [Unreal's Chaos Destruction](https://dev.epicgames.com/documentation/en-us/unreal-engine/chaos-destruction-in-unreal-engine); [Assassin's Creed Shadows](https://www.ubisoft.com/en-au/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa) takes an object out of a merged batch when it must move | None found. A physics library and a model in parts can do it ([Using a physics library](../docs/guides/physics.md)) | All paths | Medium to high | Games | Partly: a model in parts with a [physics library](../docs/guides/physics.md) can break. The engine has no tool that cuts it |
| Soft bodies | Things squash and wobble | [Jolt Physics](https://github.com/jrouwe/JoltPhysics) | No | All paths in WebAssembly | Medium | Games | Not in the engine. A physics library that has them can move the vertices |
| Hair and fur as strands | Real hair | [SIGGRAPH Advances 2025](https://advances.realtimerendering.com/s2025/index.html), Indiana Jones and the Great Circle at 60 Hz; [Unreal's hair](https://dev.epicgames.com/documentation/en-us/unreal-engine/hair-rendering-and-simulation-in-unreal-engine) | No ([technique review](technique-review.md#newer-techniques)) | Heavy. Cards or shells suit the web | High | People and animals close to the camera | Not in the engine. Cut-out hair cards serve every device |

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

[`@null3d/cloth`](../docs/api/cloth.md) uses the WebAssembly solver near the camera and the wind bend far away ([D-514](decisions/D-514-cloth.md)). One solver serves WebGPU, compatibility mode and WebGL2, and the sketch can read where the cloth is.

### What cloth costs

A WebGPU mass-spring cloth holds 60 fps with 640,000 points and no collision, on an RTX 4070 Ti ([the WebGPU cloth paper](https://arxiv.org/abs/2507.11794)). Against a model of 50,000 triangles, the same work holds 30 fps with only 10,000 points. Collision with real meshes is therefore the main cost, and simple shapes avoid it. Matthias Müller reports 6,400 cloth triangles at more than 30 fps on a phone, in plain JavaScript ([Ten Minute Physics](https://matthias-research.github.io/pages/tenMinutePhysics/index.html)).

[D-514](decisions/D-514-cloth.md) holds the measured cost of null3D's cloth. The figures below are estimates for one size.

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

### Which kind suits which cloth

| Cloth | Kind |
| --- | --- |
| A split curtain at a gate or a door | Solver. It hangs free and close to the camera |
| A large flag | Solver near, wind bend far |
| Laundry lines across a lane | Solver near, wind bend far |
| Awnings and parasols | Wind bend on the free edges |
| Furled sails, small flags and tablecloth corners | Wind bend |
| Paper streamers and bunting | Wind bend, on a rope |
| Mooring lines and lamp strings | Rope |

Check that each cultural item is used correctly before it goes in.

## Characters and small life

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crowds with baked poses | Streets full of people | Common | Partly. Far characters update less often ([D-161](decisions/D-161-crowd-update-rates.md)). There is no baked path ([technique review](technique-review.md#animation)) | All paths | Low | Streets with many people | Partly: far characters update less often. There are no baked poses |
| Motion matching | Steps and turns fit the path | [Unreal's motion matching](https://dev.epicgames.com/documentation/en-us/unreal-engine/motion-matching-in-unreal-engine) | No. Inertial transitions exist ([D-165](decisions/D-165-inertial-transitions.md)) | CPU work, with large clip data | Medium | Low | Replaced by inertial transitions between clips |
| Foot placement | Feet meet steps and slopes | Common | Partly. [D-139](decisions/D-139-joint-overrides.md) has joint overrides and look-at. The limb solver is a [ranked gap](technique-review.md#gaps-ranked) | All paths | Very low | People on stairs and slopes | Partly: joint overrides and look-at. There is no limb solver |
| Secondary motion | Skirts, hats and tassels lag behind the body | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | None found. A sketch can drive joints by hand | All paths | Very low | Medium: clothes and hats | Not in the engine. A sketch can drive the joints with springs of its own |
| Facial animation | Faces talk | Common | Morph targets ([D-51](decisions/D-51-morph-targets.md)) | All paths | Low to medium | People who talk | Built: morph targets in the model file |
| Dirt, water and snow on characters | People belong to the place | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | No | All paths | Low | People in weather | Not in the engine. A second set of maps can show the dirty state |
| Small life | Birds, butterflies, fish, crabs and cats | [Ghost of Tsushima](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/): frogs, cranes, fish, crabs and insects that flee from people | Partly. Island has crows that perch and scatter, and Creek has fireflies | All paths: instances whose wings or bodies bend in the shader | Very low | High in every natural scene | Practice: birds, fish and insects, as instances whose bodies bend in the shader |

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
