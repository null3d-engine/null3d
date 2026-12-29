# Materials, surfaces and characters

This guide lists the surface and character techniques that AAA games use, and checks each one against null3D. The [technique review](technique-review.md) compares the engine's shading with other engines. [Gaps](gaps.md) lists the engine's known limits. This guide adds what games do beyond both.

These techniques are not optional. Apply every one whose subject the scene contains, wherever the engine and the platform can run it. Only a preset or the quality control switches one off, at runtime, when the measured frame rate requires it.

How to read the tables:

- **In null3D?** says yes, partly or no. "Not found" means that a search of the code and the docs gave no hit.
- **Browser** says what WebGPU, WebGL2 and phones allow. "All" means that the technique needs only texture reads and arithmetic.
- **State** uses the words of [the AAA rendering guide](aaa-rendering.md#the-state-of-each-technique).
- **Cost** is a judgment, unless the cell links a figure. No figure here comes from a null3D benchmark.
- **(not opened)** marks a source known only from a search result.
- **Judgment** marks a statement with no source behind it.

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## The main finding

The engine's shading is strong. What it lacks is the layer between a tiling texture and a believable wall: masks for dirt and wear, and detail that hides the repeat. Four habits decide the look of a surface:

- Give every large surface a normal, a roughness and an occlusion map. One color map with one roughness number looks like painted plastic.
- Set `anisotropy` on each texture and model load. [The default is off](../docs/api/assets.md), and a texture without it blurs at a slant.
- Give [terrain layers their full maps](../docs/api/terrain.md#full-material-maps), and [blend the foot of each object into the ground](../docs/api/ground.md).
- Use decals, clear coat, sheen and light through leaves. The engine has them all, and a model file can carry all but the decals.

## Shading models

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Physically based highlight with energy compensation | Rough metal keeps its brightness, and light looks right at every angle | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | Yes: `crates/null3d-shaders/wgsl/lib/lighting.wgsl` | All | Low | General; metal most | Built: `materials.standard` |
| Rough diffuse | Plaster, stone and clay look flatter and drier, and brighter when the sun is behind the viewer | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf). [EON](https://arxiv.org/abs/2410.18026) is the current form, and [OpenPBR](https://academysoftwarefoundation.github.io/OpenPBR/) uses it | Yes: `rough_diffuse` in `lighting.wgsl`, from the roughness | All | Low: arithmetic only | High on plaster, stone and clay | Built: it follows `roughness` |
| Micro-shadowing | The sun leaves mortar joints, cracks and moss dark, though no shadow map can hold them | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf), [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | Yes: `crack_light` in `lighting.wgsl`, from the occlusion map | All; no new texture | Low | High on scanned stone, wood and ground | Built: `aoMapDirectIntensity: 1` with an `aoMap`, or `s.occlusionDirect` in a custom material |
| Occlusion that fades at glancing angles | Dark cracks do not show on the edge of a shape, where real bumps hide them | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) | No: not found | All | Low | Medium; moss and rock | Not in the engine |
| Color-aware occlusion | Cracks in pale stone stay light and warm, because light bounces inside them. Plain occlusion turns them gray | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf); [Activision's GTAO paper](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Yes: `bounced_occlusion` in `lighting.wgsl`, from the diffuse color | All | Low | High on white plaster | Built: it needs no setting |
| Occlusion for highlights | Cracks and corners do not shine | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | Yes: Lagarde's term and horizon occlusion in `lighting.wgsl` | All | Low | General | Built: it needs an `aoMap` to work |
| Specular anti-aliasing from geometry | Thin edges and curves do not sparkle in motion | No game source opened. The engine's form follows [Filament](https://google.github.io/filament/Filament.html) (not opened) | Yes: `lighting.wgsl` | All | Low | General | Built: it needs no setting |
| Normal variation baked into roughness mips | Bumpy stone stays matt in the distance and does not turn into a mirror | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf); [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) for anisotropic surfaces | Partly: `packages/cli/src/assets/roughness.js` does it for glTF models. Textures made in code get none | All; at load or build time | None per frame | High for ground, cliffs and stones | Partly: `bunx @null3d/cli assets optimize` does it for models. Textures made in code get none |
| Fuzz over a surface | Soft bright edge on moss, cloth and distant foliage | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf); [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), on moss, felt, horses and some cloth | Yes: sheen in `lib/coat_sheen.wgsl` | All | Low | High for moss | Built: `sheenColor` and `sheenRoughness`, on moss, cloth and far leaves |
| Layered material system | Lacquer over wood, dust over paint and oil over metal mix correctly | [Unreal Substrate](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine), the default for new projects from 5.7 | Partly: fixed layers in [material layers](../docs/api/material-layers.md) | The adaptive form is for current consoles and PCs. Its default is 80 bytes a pixel | High | Low outdoors | Replaced by the fixed [material layers](../docs/api/material-layers.md): coat, sheen, iridescence and transmission |
| OpenPBR | One material looks the same in every tool | [Specification](https://academysoftwarefoundation.github.io/OpenPBR/) | No ([technique review](technique-review.md#newer-techniques)) | All, in part | Medium | General | Not in the engine. `materials.standard` and the [material layers](../docs/api/material-layers.md) hold the glTF model |
| Clear coat | A clear shell over paint, glazed tile or lacquer | [Unreal Substrate](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine) | Yes: `lib/coat_sheen.wgsl` | All | Low to medium | Glazed pots, boats, wet lacquer | Built: `clearcoat` and `clearcoatRoughness`. Small props gain most |
| Anisotropic highlights | Brushed metal, hair and polished wood stretch the highlight along the grain | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), with a map for the direction | Yes on standard materials; not in surface functions ([gaps](gaps.md)) | All | Low | Small | Partly: `anisotropy` on standard materials. [Surface functions](../docs/shaders/surface-functions.md) do not have it |
| Iridescence | Color shifts with angle on shells, soap and oil | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/materials-and-surfaces.html) | Yes: `lib/iridescence.wgsl` | All | Low | Almost none | Built: `iridescence`, for shells, soap and oil |
| Glints | Snow, sand, granite and car paint sparkle as the view moves | [Deliot and Belcour](https://arxiv.org/pdf/2306.05051); Substrate has a glint setting; [Ghost of Yōtei](https://blog.playstation.com/?p=411201) uses a cheaper screen-space noise on snow | Partly: `examples/addons/car-paint/paint.wgsl`, as an example ([D-255](decisions/D-255-car-paint-glints.md)) | All | [0.2 to 1.1 ms more at 1080p on an RTX 2080](https://arxiv.org/pdf/2306.05051) | Small: beach sand, granite | Partly: copy the car paint add-on. Surface functions have no glints of their own |
| Retroreflection | Road paint and safety cloth shine back at the lamp | [KHR_materials_retroreflection](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_retroreflection/README.md), a ratified glTF extension | No: not found | All | Low | Road signs at night | Not in the engine |

## Detail, tiling and blending

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Full map set on every surface | Joints catch light, mortar is matt, and tile edges cast tone | Standard practice; [NVIDIA's guide](https://developer.download.nvidia.com/assets/gameworks/downloads/regular/GDC17/gdc-photogrammetry-pipelines-2017-03-01.pdf) covers capture and baking | Yes. Creek's ground and stones show it | All | Low per pixel. A 2048-texel map at 1 byte a texel takes about 5.3 MiB with mips | Highest on large plain surfaces | Built: `normalMap`, `metalnessRoughnessMap` (roughness in green) and `aoMap` on each surface |
| Anisotropic filtering | Roads, walls and roofs stay sharp at a slant | Judgment: standard practice | Yes, on each load. The default is off | All; presets cap it at 2, 4, 8 and 16 | Low to medium | High on ground and roads | Built: `anisotropy: 8` on each texture and model load |
| Hex tiling | The repeat of a texture disappears | [Mikkelsen's paper](https://jcgt.org/published/0011/03/05/paper-lowres.pdf), with code | Yes: the paper's method, with three reads and explicit gradients ([D-537](decisions/D-537-hex-tiling.md)) | All paths, WebGPU, compatibility mode and WebGL2 | Medium: 3 reads for each map in place of 1; measured +1.7 ms on WebGPU at 1920 × 1080 with four maps | High: ground, cliff, plaster | Built: `hexTiling` on `materials.standard`; Island's golf turf and fallback road and town surfaces use it |
| Random rotation per terrain vertex | The same aim, on terrain | [Call of Duty terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), which picks one of 16 rotations | No: not found | All | Medium: up to 4 reads for each map | Medium | Not in the engine. `hideRepeat` hides the repeat in terrain layers |
| Second, larger texture scale in the distance | A far cliff shows strata and stains, not a fine repeating grain | [Call of Duty terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) ("Vista UVs", color and normal) | Partly: [`farTile`](../docs/api/terrain.md#full-material-maps) for terrain layers | All | Medium: a second read, blended by distance | High on cliffs and hills | Partly: `farTile` does it for terrain layers, normals included. Standard materials have no such option |
| Detail maps | Close surfaces keep fine grain without a huge texture | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), for all map types | Partly: any surface function can do it; standard materials have no option | All | Low to medium: 2 more reads | High in close shots | Not in the engine as an option. A [surface function](../docs/shaders/surface-functions.md) can add the second read |
| Height-based blending | Sand fills the gaps between stones first, with no soft fade | [Unity Layered Lit](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Layered-Lit-Shader.html), [Unreal landscape](https://dev.epicgames.com/documentation/en-us/unreal-engine/landscape-materials-in-unreal-engine) | Partly: [terrain layers](../docs/api/terrain.md#full-material-maps) blend by their height maps; standard materials cannot | All | Low | High: gravel to moss, road to grass | Partly: terrain layers have it. Standard materials do not |
| Mask-driven layers | Dirt sits low, moss sits on top, rust runs down, and each stone differs | [Horizon Forbidden West's rocks](https://gamesradar.com/heres-why-horizon-forbidden-wests-rocks-look-so-dang-real-straight-from-one-of-the-devs) take color from region, erosion, moss, lichen and dust; [Gears of War 4](https://history.siggraph.org/?p=84229) layers dozens of materials and bakes the result | No shared tool. Creek tints by vertex color and slope (`cliff.ts`, `land.ts`) | All; bake the static masks | Low once baked | Highest for realism | Not in the engine. A [surface function](../docs/shaders/surface-functions.md) can blend by slope, height and noise |
| Edge wear and cavity dirt | Edges are chipped and pale, corners are dark and dirty | [Uncharted 4](https://history.siggraph.org/wp-content/uploads/2022/06/2016-Realtime-Live-Jiang_-Character-Shading-Of-Uncharted-4.pdf) names "dynamic wear and tear" on characters. The masks here are judgment | No: not found as a tool | All; bake curvature to vertex colors | None to low | High: steps, wall corners, metal, painted wood | Not in the engine. Bake the curvature to vertex colors in the model tool |
| Trim sheets | Cornices, sills and beams get rounded, detailed edges from one shared texture | [Sunset Overdrive](https://gdcvault.com/play/1022323/The-Ultimate-Trim-Texturing-Techniques) (not opened); [an artist's breakdown](https://80.lv/articles/001agt-ultimate-trim-animated-forcefield-material-study) | No example found; it needs no engine work | All | Low; saves memory | High for houses | Practice: one shared texture for cornices, sills and beams |
| Projection from three sides | Steep rock shows no stretched texture | [Listed by Hable](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf) as a common method | Partly: `steepFaces` for the terrain's rock layer only | All | Medium: up to 3 reads for each map | Medium: cliffs | Partly: `steepFaces` serves the terrain's rock layer. Other materials need a surface function |
| Steady texel density | One wall is not sharper than the next | Judgment: no figure opened. The Call of Duty terrain cache holds 10 pixels a centimeter | Not checked by any tool found | All | None | High where assets mix | Practice: one target for each distance band |
| Scanned materials with light removed | Real stone has real variation, and no shadow is painted into it | [NVIDIA's guide](https://developer.download.nvidia.com/assets/gameworks/downloads/regular/GDC17/gdc-photogrammetry-pipelines-2017-03-01.pdf); [Star Wars Battlefront](https://gdcvault.com/play/1022981/Photogrammetry-and-Star-Wars-Battlefront) (not opened) | Yes: the engine draws them | All; download size is the limit | Memory and download | High on every natural surface | Practice: [Poly Haven](https://polyhaven.com/license) scans are CC0 |
| Correct base colors | Materials sit together under one light | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) measured real surfaces with a spot meter, and allows no baked occlusion in diffuse maps | Partly: [color management](../docs/concepts/color-management.md) sets color spaces; nothing checks the values | All | None | High: one wrong color stands out | Practice: keep base colors in a measured range |

## Relief and geometry

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Real geometry for bricks, stones and tiles | The outline is broken, and shadows are real | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) tried parallax on brick floors, then used geometry | Yes: levels of detail and instances | All | Medium: triangles | Highest for roof tiles, steps and dry stone walls in close shots | Built: instances and levels of detail. A flat roof edge shows at once |
| Parallax occlusion | Joints and pebbles seem to have depth | [Call of Duty](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) uses a cheap form on ice | Yes: [relief](../docs/api/materials.md#relief), 9 to 30 reads; off on Low; no screen-space reflections | All | Medium to high | Medium: roads, paving | Built: `displacementMap` with `parallax: true` |
| Shadows inside parallax | Stones shade each other as the sun drops | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) moss, where the budget allows | Yes: [relief](../docs/api/materials.md#relief), 5 to 8 more reads | All | Medium: a second march | Small after micro-shadowing | Built: it comes with `parallax: true` |
| Displacement and tessellation | Ground and rock have true shape up close | [Unreal Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/working-with-naniteenabled-content), marked experimental on the page opened; [Ghost of Yōtei](https://blog.playstation.com/?p=411201) terrain | Partly: per-vertex displacement | WebGPU has [no tessellation stage](https://github.com/gpuweb/gpuweb/issues/445). A [compute route](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf) exists | [0.36 ms for one lit pass of 1 million triangles](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf); the talk times on an RTX 3070 | Medium | Partly: `displacementMap` moves the vertices that the mesh has, so put the relief in the mesh. The compute route is not in the engine. [Hardware tessellation](aaa-rendering.md#what-a-native-build-can-add) is native only |
| Micro-meshes and mesh shaders | Film-level detail | No game source opened | No | WebGPU has [no mesh shaders](https://github.com/gpuweb/gpuweb/issues/3015). Fine clusters run in compute ([nanite-webgpu](https://github.com/Scthe/nanite-webgpu)) | High | None | Native only for the [mesh shader stage](aaa-rendering.md#what-a-native-build-can-add). Fine clusters: partly, as cluster levels and mesh pieces |

## Texture streaming and caches

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Streaming of mip levels by view | Near surfaces are sharp within a fixed memory | [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) | Partly: the budget drops up to 3 levels, and first loads are progressive ([textures](../docs/api/textures.md)). It does not follow the camera | All, by copying to a new texture | Medium, on the CPU | Medium: large scenes with full maps | Partly: the texture budget drops levels, and loads are progressive. The levels do not follow the camera |
| Streaming virtual textures | Very large unique textures | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/streaming-virtual-texturing-in-unreal-engine) | No: dropped in [D-179](decisions/D-179-technique-rulings.md) | Possible in shader code, with a page table. WebGPU has no sparse textures | At least [2 reads for each sample](https://dev.epicgames.com/documentation/en-us/unreal-engine/streaming-virtual-texturing-in-unreal-engine) | Low | Native only for [sparse textures](aaa-rendering.md#what-a-native-build-can-add). The form in shader code: replaced by the texture budget |
| Runtime cache of the blended ground | Many layers and decals for the price of one | [Call of Duty](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), phones too; [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine) | No: not found | WebGPU and WebGL2, by drawing to a texture | At most [4 pages a frame on low-end phones, 20 on high-end PCs](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) | Medium | Not in the engine for the drawn ground. [`groundPicture`](../docs/api/ground.md) makes a picture of the ground for the objects on it |
| Objects blended into the ground | No hard line where a rock or wall meets the soil | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine), through that cache | Yes: [ground picture](../docs/api/ground.md) ([D-509](decisions/D-509-ground-blending.md)) | All, with a small ground color and height map | Low to medium | High: every boulder, wall and step | Built: `groundPicture` and `groundedMaterial` from `@null3d/engine/ground` |
| Neural texture compression | Smaller textures | No shipped game confirmed | No: on the [watch list](technique-review.md#newer-techniques) | A small network can run in a shader, slowly (judgment) | High | None | Native only for [tensor hardware](aaa-rendering.md#what-a-native-build-can-add). The form in a plain shader is not in the engine. KTX2 textures do this job |

## Decals

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Projected decals | Stains, cracks, leaves and paint break up a wall | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Decal-Shader.html), Call of Duty terrain | Yes: `materials.decal` ([D-144](decisions/D-144-projected-decals.md)) | All; one texture unit | Medium: lights the pixel a second time | High on walls and streets | Built: `materials.decal` |
| Decals that change one property | A damp patch only darkens and smooths the wall, and the wall's own texture stays | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Decal-Shader.html) has separate switches for color, normal, metal and occlusion | Partly: the `mode` of `materials.decal` tints the lit surface, adds a gloss film or does both ([D-543](decisions/D-543-decals-that-change-the-surface.md)). It cannot change the normal, or take away the surface's own highlight | All. The rest is hard after lighting: WebGPU and WebGL2 can apply it inside the surface shader | A tint: low, unlit. A gloss: medium, lights the pixel a second time. A stain: both | High: damp, soot, salt, polish | Built: `mode: 'multiply'`, `'gloss'` or `'stain'`. The normal alone: not in the engine |
| Mesh decals | Trim, cracks and chips follow edges and corners | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-mesh-decals-in-unreal-engine); [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) uses geometry decals | Partly: a blended mesh with a depth offset; no type of its own | All | Low: covers few pixels | High: wall bases, steps, plaster that has fallen off | Built: a blended mesh with a depth offset. It covers the surface under it, as projected decals do |
| Decals along a path | Ruts, wet lines and road edges | Call of Duty terrain | No: not found | All, as mesh strips | Low | Medium: roads | Practice: mesh strips along the path, as mesh decals |

## Water, weather and wear

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Wetness with porosity | Wet stone goes dark and rich, wet plaster darker still, and wet metal hardly changes | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf); [Lagarde](https://seblagarde.wordpress.com/2013/04/14/water-drop-3b-physically-based-wet-surfaces/), who warns against one factor for all surfaces | Partly: terrain layers have it, and `examples/addons/weather/wet.wgsl` uses one factor | All | Low | High at every bank and quay | Partly: terrain layers have `wetness` and `porosity`. Other materials copy the weather add-on, with one factor |
| Puddles that fill from the lowest point | Water sits in the joints first, with a dark damp rim | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) has four zones; [Lagarde](https://seblagarde.wordpress.com/2013/01/03/water-drop-2b-dynamic-rain-and-its-effects/) fills by height map | Partly: `wet.wgsl` places puddles by noise | All | Low | Medium: paved squares | Partly: the weather add-on places puddles by noise. They do not fill from the lowest point |
| Rain rings and running water | Rain seems to hit the ground | [Lagarde](https://seblagarde.wordpress.com/2013/01/03/water-drop-2b-dynamic-rain-and-its-effects/) | Partly: rings in `wet.wgsl` | All | Low | Rainy scenes | Partly: the weather add-on has rings on wet ground, and the water has `rain`. Neither has running water |
| Waterline band | Rocks have a dark, slick, green band at the water | Judgment | Partly: `wetness` of the terrain. Island darkens rock by sea height (`town.ts`), and Creek by vertex color | All | Low | High at every shore | Partly: the terrain has `wetness` at a water level. Other materials need vertex colors or a surface function |
| Moss as its own material | Moss glows at the edge, is dark inside and never looks like green paint | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf): tinted soft light, fuzz, very dark occlusion with color put back; [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) | Partly: the parts exist in [surface functions](../docs/shaders/surface-functions.md) (sheen, two normals, occlusion); no recipe | All | Low to medium | Highest for old stone and ground | Built: the parts, in a [surface function](../docs/shaders/surface-functions.md): sheen, two normals and occlusion |
| Snow and sand build-up | Upper faces are covered | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) | No: not found | All | Low | Snow, and sand by walls | Not in the engine. A [surface function](../docs/shaders/surface-functions.md) can cover the upper faces by normal |
| Footprints and deformation | Feet and bodies leave marks | [Rise of the Tomb Raider](https://history.siggraph.org/wp-content/uploads/2022/10/2015-Talks-Michels_Labs-R_D-Rendering-Techniques-in-Rise-of-the-Tomb-Raider.pdf); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | No: not found | WebGPU compute, or drawing to a texture on WebGL2 | Medium | Sand and snow with walkers | Not in the engine. Decals can mark a few prints |

## Light through things

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light through leaves | Leaves glow against the sun | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) has optional translucency in its main path | Yes: `lib/translucency.wgsl`. `examples/lib/sway.ts`, which moves the plants of both showcase scenes, has no such term | All | Low | Highest for thin leaves against the sun | Built: `diffuseTransmission` |
| Subsurface scattering | Skin, wax and marble look soft | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) uses a pre-computed lookup for skin; [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) adds it in a later pass | Yes: `lib/subsurface.wgsl`, on High and Ultra. Not on WebGL2, batches or custom materials | WebGPU; the lookup form runs on all | Medium | Small: a marble statue | Built: `subsurfaceRadius`, on High and Ultra with WebGPU. The lookup form for phones is not in the engine |
| Path-traced subsurface | Correct ears and nostrils | [NVIDIA](https://www.advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf) | No | Possible with rays in a compute shader. The published form needs ray hardware | [2.38 ms at 1080p on an RTX 5090](https://www.advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf) | None | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). Rays in a compute shader: replaced by `subsurfaceRadius` |
| Glass, refraction and absorption | Thick glass bends and tints the view | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf): windows blend, solid glass refracts | Yes: [transmission](../docs/api/material-layers.md#transmission) | All | Medium: a copy of the frame | Small: lamps, bottles | Built: `transmission`, `ior`, `thickness` and `attenuationColor`. Thin windows should blend, not refract |
| Ice and gemstones | Depth, cracks and inner sparkle | Uncharted 4 refracts one layer of ice. No game source opened for gemstones | Partly: transmission, dispersion and parallax | All | Medium | None | Built: `transmission` with `dispersion`, and parallax for the cracks |
| Rooms behind windows | Windows show a room that moves with the view | [Interior mapping](https://www.proun-game.com/Oogst3D/CODING/InteriorMapping/InteriorMapping.pdf); [Marvel's Spider-Man](https://automaton-media.com/en/news/20231201-23558/) | Partly: `examples/addons/facades/facade.wgsl` ([D-254](decisions/D-254-interior-mapped-facades.md)) | All | Low: the cost does not grow with the number of rooms | High in towns, most at night | Built: copy the facades add-on (`examples/addons/facades`) |

## Cloth, characters and style

These rows matter for people and animals close to the camera.

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloth shading | Velvet and wool have a soft rim; silk has a stretched highlight | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides); [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/materials-and-surfaces.html) | Partly: sheen; no directional fuzz | All | Low | Awnings, sails, washing on lines | Built: `sheenColor` with `diffuseTransmission`, on the cloth of `@null3d/cloth` |
| Skin detail | Pores, soft shadow edges, fine hair on the face | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) (peach fuzz) | Partly: subsurface and sheen | All, in part | Medium | People close to the camera | Partly: `subsurfaceRadius`, sheen and a normal map. Pores and fine hair have no form of their own |
| Wrinkle maps and sweat | A face creases and shines | No source opened | No: not found | All, driven by morph weights | Low | Faces close to the camera | Not in the engine. Morph targets move the face, and no map follows them |
| Eyes and tears | Eyes have depth, a wet line and a dark rim | [Unity HDRP's eye](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@12.1/manual/master-stack-eye.html): cornea refraction, caustics, limbal darkening | No: not found | All, as a surface function | Low: few pixels | Faces close to the camera | Not in the engine. `clearcoat` on the eye gives the wet highlight |
| Hair cards | Hair from textured strips | [Indiana Jones and the Great Circle](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf) keeps cards for a few assets, mostly animals | Partly: cutout cards and anisotropy; no hair shading | All | Low to medium | People and animals close to the camera | Partly: cut-out cards with `anisotropy`. No hair shading |
| Hair strands | Each hair moves and catches light | [Indiana Jones and the Great Circle](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf) | No ([technique review](technique-review.md#newer-techniques)) | WebGPU compute; it relies on temporal smoothing, which [no preset turns on](decisions/D-206-temporal-resolve.md) | [About 2 ms on an Xbox Series S at 1080p](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf), with 131 MB of memory | People close to the camera | Not in the engine. Cut-out hair cards serve every device |
| Stylized shading | A drawn look with modern light | [Hi-Fi Rush](https://80.lv/articles/the-making-of-hi-fi-rush-s-3d-toon-rendering-style), at 60 frames a second | Partly: custom lobes; no toon material | All | Low | Drawn styles | Partly: custom lobes can draw it. No toon material |
| Holograms | Scan lines, glow and see-through light | No game source opened | Partly: `unlit` in [surface functions](../docs/shaders/surface-functions.md) | All | Low | Science fiction | Built: `unlit` in a [surface function](../docs/shaders/surface-functions.md) |
| Wide color output | Deeper reds and greens on modern screens | No game source opened | No: 8-bit sRGB only ([gaps](gaps.md)) | Depends on the browser and the screen | Low | Medium: red leaves and flowers | Not in the engine. The canvas is 8-bit sRGB |

## What to do for each surface

These lists are judgment, from the sources above. The first column gives the most.

| Surface | First | Then | Last |
| --- | --- | --- | --- |
| Stone | Full maps, with real geometry for close stones, steps and wall tops | Micro-shadowing, a large second scale, and masks for moss, lichen and dirt | Wetness with a waterline band; hex tiling on cliffs |
| Wood | Full maps with the grain along the beam, and worn pale edges | Trim sheets for beams and frames; darker, rougher end grain | Clear coat for lacquer only; anisotropy last |
| Moss | Its own material: sheen, soft tinted light, dark occlusion with color put back | Height-based edges against stone and gravel, and small tufts on the outline | Light through the thin outer layer |
| Plaster | Normal and roughness maps, and color-aware occlusion | Streaks under sills, damp at the base and patches with bare stone, as decals and masks | Rough diffuse; hex tiling on long walls |
| Roof tiles | Curved tile geometry near the camera and on every roof edge | A tint and a small tilt for each tile, with matt and glossy spots | Moss and dirt between rows; rough diffuse |
| Metal | A roughness map with real variation, since a flat number looks like plastic | Rust and stains that run down onto the wall, as decals | Anisotropy for brushed parts |
| Plants | Light through leaves in `examples/lib/sway.ts`, and `anisotropy` on the loads | A tint for each plant and each leaf group, and occlusion inside the crown | Fuzz on far foliage; damp, darker ground under crowns |

## The most valuable gaps, in order

The order weighs visible gain against effort. It is a judgment.

| Rank | What the engine lacks | What it would gain |
| --- | --- | --- |
| 1 | Shared masks for moss, dirt, lichen and wear | Surfaces show age. The masks come from slope, height, cavity and noise, with height-based blending |
| 2 | Repeats that hide on standard materials | Walls, cliffs and roads get what [terrain layers](../docs/api/terrain.md#full-material-maps) have: shifted patches and a wider far tile |
| 3 | One wetness function for every material | Porosity, filling by height and a waterline band work beyond the terrain |
| 4 | Decals that change roughness, normal or darkness alone | Stains sink into the surface and do not cover it |
| 5 | A detail map on standard materials | Close surfaces keep a fine grain |
| 6 | The roughness bake for maps made in code | Bumpy stone stays matt in the distance |
| 7 | Mip levels that follow the camera | Large scenes with full maps stay within a fixed memory |

## How sure the facts are

- No cost was measured in null3D. Linked figures come from other hardware, and most sources give none.
- These sources were not opened: the Sunset Overdrive and Star Wars Battlefront talks, and the Far Cry 4 and 5 terrain talks, which this guide does not use as evidence. The Filament page returned almost no text.
- The Marvel's Spider-Man and Horizon Forbidden West sources are press articles. The second quotes the studio's art director.
- No source was opened for anisotropic filtering, texel density targets, edge-wear masks, the waterline band, wrinkle maps, sweat, gemstones, holograms or wide color. Those rows are judgment.
- The state of WebGPU features comes from open issues in its repository. No issue title there names sparse textures, which does not prove that no plan exists.
- Decals that change one property need a place in the forward shader before lighting. How well that fits WebGL2's 16 texture units is not known.
- Hex tiling reads each surface map 3 times. On phones, a color and normal pair with one combined map comes to 9 reads for each layer. A scene turns it off on a Low preset when the measured frame rate needs it. Height maps in the normal slot, light maps and masked materials keep the plain read. At 1920 × 1080 on a Mac's GPU, four maps took 2.70 to 4.41 ms on WebGPU and 2.77 to 4.62 ms in compatibility mode. WebGL2 took 4.23 to 6.45 ms in one run and 5.10 to 7.66 ms in another, as its GPU clock state varied. An anisotropy map read three times added about 0.6 ms on WebGPU and compatibility mode ([D-537](decisions/D-537-hex-tiling.md)).

## Sources

Shading:

- [Material advances in Call of Duty: WWII, notes](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) and [slides](https://www.advances.realtimerendering.com/s2018/MaterialAdvancesInWWII.pdf)
- [Technical art of Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) and [its character shading page](https://history.siggraph.org/wp-content/uploads/2022/06/2016-Realtime-Live-Jiang_-Character-Shading-Of-Uncharted-4.pdf)
- [Samurai shading in Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides)
- [EON: a practical energy-preserving rough diffuse BRDF](https://arxiv.org/abs/2410.18026)
- [OpenPBR specification](https://academysoftwarefoundation.github.io/OpenPBR/)
- [Overview of Substrate materials](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine)
- [Real-time glints, Deliot and Belcour](https://arxiv.org/pdf/2306.05051)
- [Practical real-time strategies for accurate indirect occlusion](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf)
- [glTF extension registry](https://github.com/KhronosGroup/glTF/blob/main/extensions/README.md) and [KHR_materials_retroreflection](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_retroreflection/README.md)
- [HDRP materials and surfaces](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/materials-and-surfaces.html)

Detail, terrain and textures:

- [Practical real-time hex tiling](https://jcgt.org/published/0011/03/05/paper-lowres.pdf)
- [Large-scale terrain rendering in Call of Duty](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf)
- [Adaptive tessellation and subdivision](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf)
- [Nanite content, with displacement](https://dev.epicgames.com/documentation/en-us/unreal-engine/working-with-naniteenabled-content)
- [Runtime virtual texturing](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine) and [streaming virtual texturing](https://dev.epicgames.com/documentation/en-us/unreal-engine/streaming-virtual-texturing-in-unreal-engine)
- [Unreal landscape materials](https://dev.epicgames.com/documentation/en-us/unreal-engine/landscape-materials-in-unreal-engine) and [HDRP Layered Lit](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Layered-Lit-Shader.html)
- [Gears of War 4's layered materials, abstract](https://history.siggraph.org/?p=84229)
- [Horizon Forbidden West's rocks](https://gamesradar.com/heres-why-horizon-forbidden-wests-rocks-look-so-dang-real-straight-from-one-of-the-devs)
- [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) and [Ghost of Yōtei](https://blog.playstation.com/?p=411201)
- [Photogrammetry pipelines, NVIDIA](https://developer.download.nvidia.com/assets/gameworks/downloads/regular/GDC17/gdc-photogrammetry-pipelines-2017-03-01.pdf) and [Poly Haven's license](https://polyhaven.com/license)
- [An ultimate trim breakdown](https://80.lv/articles/001agt-ultimate-trim-animated-forcefield-material-study)
- WebGPU issues on [tessellation](https://github.com/gpuweb/gpuweb/issues/445), [mesh shaders](https://github.com/gpuweb/gpuweb/issues/3015) and [bindless resources](https://github.com/gpuweb/gpuweb/issues/380)

Decals, water and weather:

- [HDRP decals](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Decal-Shader.html) and [Unreal mesh decals](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-mesh-decals-in-unreal-engine)
- Lagarde on [rain and puddles](https://seblagarde.wordpress.com/2013/01/03/water-drop-2b-dynamic-rain-and-its-effects/), and on wet surfaces, [part 1](https://seblagarde.wordpress.com/2013/03/19/water-drop-3a-physically-based-wet-surfaces/) and [part 2](https://seblagarde.wordpress.com/2013/04/14/water-drop-3b-physically-based-wet-surfaces/)
- [Rise of the Tomb Raider](https://history.siggraph.org/wp-content/uploads/2022/10/2015-Talks-Michels_Labs-R_D-Rendering-Techniques-in-Rise-of-the-Tomb-Raider.pdf)

Characters, glass and style:

- Indiana Jones and the Great Circle: [strand hair](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf) and [the frame](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf)
- [Hybrid subsurface scattering, NVIDIA](https://www.advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf)
- [HDRP's eye material](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@12.1/manual/master-stack-eye.html)
- [Interior mapping](https://www.proun-game.com/Oogst3D/CODING/InteriorMapping/InteriorMapping.pdf) and [its use in Marvel's Spider-Man](https://automaton-media.com/en/news/20231201-23558/)
- [Hi-Fi Rush's toon rendering](https://80.lv/articles/the-making-of-hi-fi-rush-s-3d-toon-rendering-style)

Not opened:

- [The Ultimate Trim, Sunset Overdrive](https://gdcvault.com/play/1022323/The-Ultimate-Trim-Texturing-Techniques)
- [Photogrammetry and Star Wars Battlefront](https://gdcvault.com/play/1022981/Photogrammetry-and-Star-Wars-Battlefront)
- [Physically based rendering in Filament](https://google.github.io/filament/Filament.html), which gave almost no text
