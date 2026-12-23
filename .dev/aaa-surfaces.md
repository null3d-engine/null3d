# Materials, surfaces and characters

This guide lists the surface and character techniques that AAA games use, and checks each one against null3D. The [technique review](technique-review.md) compares the engine's shading with other engines. [Gaps](gaps.md) lists the engine's known limits. This guide adds what games do beyond both.

How to read the tables:

- **In null3D?** says yes, partly or no. "Not found" means that a search of the code and the docs gave no hit.
- **Browser** says what WebGPU, WebGL2 and phones allow. "All" means that the technique needs only texture reads and arithmetic.
- **Cost** is a judgment, unless the cell links a figure. No figure here comes from a null3D benchmark.
- **(not opened)** marks a source known only from a search result.
- **Judgment** marks a statement with no source behind it.

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## The main finding

The engine's shading is strong. The demos use little of it on their own surfaces, and the layer between a tiling texture and a believable wall is missing. Four facts show this:

- Island's plaster, rubble, cut stone, roof tiles and roads each draw one color map and one roughness number. They have no normal, roughness or occlusion map (`examples/showcase/island/town.ts`).
- Island raises the anisotropic filtering cap to 16, and its comment says that walls and roads need it (`examples/showcase/island/sketch.ts`). The plaster, tile and rubble maps come from `surfaceMap` in `town.ts`, which never asks for anisotropic filtering, so they get none. The models of both demos load without the `anisotropy` option too, and [the default is off](../docs/api/assets.md).
- [Terrain layers take full maps](../docs/api/terrain.md#full-material-maps), but Island's ground still gives each layer a color map and one roughness number.
- Neither showcase uses decals, parallax, clear coat, sheen or diffuse transmission in its own code (`examples/showcase/creek/`, `examples/showcase/island/`). Model files can still carry such values.

## Shading models

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Physically based highlight with energy compensation | Rough metal keeps its brightness, and light looks right at every angle | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | Yes: `crates/null3d-shaders/wgsl/lib/lighting.wgsl`. The environment lookup is an [open change](technique-review.md#lighting-and-color) | All | Low | General; metal most | Add to guide: it is there, and authors need to know its inputs |
| Rough diffuse | Plaster, stone and clay look flatter and drier, and brighter when the sun is behind the viewer | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf). [EON](https://arxiv.org/abs/2410.18026) is the current form, and [OpenPBR](https://academysoftwarefoundation.github.io/OpenPBR/) uses it | No: Lambert only, in `lighting.wgsl` | All | Low: arithmetic only | High on Island's walls and roofs | Build in engine: both demos are mostly rough stone, and the paper gives the GLSL |
| Micro-shadowing | The sun leaves mortar joints, cracks and moss dark, though no shadow map can hold them | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf), [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | No: not found. The occlusion map dims only light from all directions | All; no new texture | Low | High on every surface with an occlusion map | Build in engine: large effect for a few instructions |
| Occlusion that fades at glancing angles | Dark cracks do not show on the edge of a shape, where real bumps hide them | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) | No: not found | All | Low | Medium; moss and rock | Build in engine with micro-shadowing: same place in the shader |
| Color-aware occlusion | Cracks in pale stone stay light and warm, because light bounces inside them. Plain occlusion turns them gray | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf); [Activision's GTAO paper](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Partly: `lib/gtao.wgsl` has screen-space bounce light, which Island turns off. No occlusion term uses the surface color | All | Low | High on white plaster | Build in engine: one formula, and it corrects a visible error |
| Occlusion for highlights | Cracks and corners do not shine | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) | Yes: Lagarde's term and horizon occlusion in `lighting.wgsl` | All | Low | General | Add to guide: it needs an occlusion map to work |
| Specular anti-aliasing from geometry | Thin edges and curves do not sparkle in motion | No game source opened. The engine's form follows [Filament](https://google.github.io/filament/Filament.html) (not opened) | Yes: `lighting.wgsl` | All | Low | General | Add to guide |
| Normal variation baked into roughness mips | Bumpy stone stays matt in the distance and does not turn into a mirror | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf); [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) for anisotropic surfaces | Partly: `packages/cli/src/assets/roughness.js` does it for glTF models. Textures made in code get none | All; at load or build time | None per frame | High: Creek's ground, cliff and stones use code-made maps | Build in engine: the same step in `fromData` sets removes far shimmer |
| Fuzz over a surface | Soft bright edge on moss, cloth and distant foliage | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf); [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), on moss, felt, horses and some cloth | Partly: sheen in `lib/coat_sheen.wgsl`; no showcase uses it | All | Low | High for Creek's moss | Add to guide now, as sheen on moss |
| Layered material system | Lacquer over wood, dust over paint and oil over metal mix correctly | [Unreal Substrate](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine), the default for new projects from 5.7 | Partly: fixed layers in [material layers](../docs/api/material-layers.md) | The adaptive form is for current consoles and PCs. Its default is 80 bytes a pixel | High | Low for both demos | Leave out: the fixed layers cover both scenes |
| OpenPBR | One material looks the same in every tool | [Specification](https://academysoftwarefoundation.github.io/OpenPBR/) | No: [planned after 1.0](technique-review.md#planned-techniques) | All, in part | Medium | General | Optional: take its diffuse term first |
| Clear coat | A clear shell over paint, glazed tile or lacquer | [Unreal Substrate](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine) | Yes: `lib/coat_sheen.wgsl` | All | Low to medium | Glazed pots, boats, wet lacquer | Add to guide: small props gain most |
| Anisotropic highlights | Brushed metal, hair and polished wood stretch the highlight along the grain | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), with a map for the direction | Yes on standard materials; not in surface functions ([gaps](gaps.md)) | All | Low | Small | Optional: few surfaces need it |
| Iridescence | Color shifts with angle on shells, soap and oil | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/materials-and-surfaces.html) | Yes: `lib/iridescence.wgsl` | All | Low | Almost none | Leave out of both demos |
| Glints | Snow, sand, granite and car paint sparkle as the view moves | [Deliot and Belcour](https://arxiv.org/pdf/2306.05051); Substrate has a glint setting; [Ghost of Yōtei](https://blog.playstation.com/?p=411201) uses a cheaper screen-space noise on snow | Partly: `examples/addons/car-paint/paint.wgsl`, as an example ([D-255](decisions/D-255-car-paint-glints.md)) | All | [0.2 to 1.1 ms more at 1080p on an RTX 2080](https://arxiv.org/pdf/2306.05051) | Small: beach sand, granite | Optional: a fine accent, at desktop cost |
| Retroreflection | Road paint and safety cloth shine back at the lamp | [KHR_materials_retroreflection](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_retroreflection/README.md), a ratified glTF extension | No: not found | All | Low | None for either demo | Optional: for glTF coverage only |

## Detail, tiling and blending

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Full map set on every surface | Joints catch light, mortar is matt, and tile edges cast tone | Standard practice; [NVIDIA's guide](https://developer.download.nvidia.com/assets/gameworks/downloads/regular/GDC17/gdc-photogrammetry-pipelines-2017-03-01.pdf) covers capture and baking | Yes in the engine. Creek uses it. Island's town does not (`town.ts`) | All | Low per pixel. A 2048-texel map at 1 byte a texel takes about 5.3 MiB with mips | Highest on Island | Build in the demo: `textureSet` in `examples/lib/procedural.ts` already makes the maps |
| Anisotropic filtering | Roads, walls and roofs stay sharp at a slant | Judgment: standard practice | Partly: the engine has it and both demos miss it on many textures | All; presets cap it at 2, 4, 8 and 16 | Low to medium | High on both | Build in the demos: it is an option on each load |
| Hex tiling | The repeat of a texture disappears | [Mikkelsen's paper](https://jcgt.org/published/0011/03/05/paper-lowres.pdf), with code | No: not found | All; needs reads with explicit gradients | Medium: 3 reads for each map in place of 1 | High: ground, cliff, plaster | Build in engine, as a shader helper: it needs no baking |
| Random rotation per terrain vertex | The same aim, on terrain | [Call of Duty terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), which picks one of 16 rotations | No: not found | All | Medium: up to 4 reads for each map | Medium | Optional: hex tiling covers the need |
| Second, larger texture scale in the distance | A far cliff shows strata and stains, not a fine repeating grain | [Call of Duty terrain](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) ("Vista UVs", color and normal) | Partly: [`farTile`](../docs/api/terrain.md#full-material-maps) for terrain layers | All | Medium: a second read, blended by distance | High: Creek's cliff, Island's hills | Build in engine: approved item 9 says "macro variation" but not that normals need it too |
| Detail maps | Close surfaces keep fine grain without a huge texture | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides), for all map types | Partly: any surface function can do it; standard materials have no option | All | Low to medium: 2 more reads | High in close shots | Build in engine: add it to standard materials, with the roughness correction |
| Height-based blending | Sand fills the gaps between stones first, with no soft fade | [Unity Layered Lit](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Layered-Lit-Shader.html), [Unreal landscape](https://dev.epicgames.com/documentation/en-us/unreal-engine/landscape-materials-in-unreal-engine) | Partly: [terrain layers](../docs/api/terrain.md#full-material-maps) blend by their height maps; standard materials cannot | All | Low | High: gravel to moss, road to grass | Build in engine: give it to all materials |
| Mask-driven layers | Dirt sits low, moss sits on top, rust runs down, and each stone differs | [Horizon Forbidden West's rocks](https://gamesradar.com/heres-why-horizon-forbidden-wests-rocks-look-so-dang-real-straight-from-one-of-the-devs) take color from region, erosion, moss, lichen and dust; [Gears of War 4](https://history.siggraph.org/?p=84229) layers dozens of materials and bakes the result | Partly: Creek tints by vertex color and slope (`cliff.ts`, `land.ts`). No shared tool | All; bake the static masks | Low once baked | Highest for realism on both | Build in engine, as shader helpers: slope, height, cavity and noise masks |
| Edge wear and cavity dirt | Edges are chipped and pale, corners are dark and dirty | [Uncharted 4](https://history.siggraph.org/wp-content/uploads/2022/06/2016-Realtime-Live-Jiang_-Character-Shading-Of-Uncharted-4.pdf) names "dynamic wear and tear" on characters. The masks here are judgment | No: not found as a tool | All; bake curvature to vertex colors | None to low | High: steps, wall corners, metal, painted wood | Build in the asset pipeline: a bake costs nothing per frame |
| Trim sheets | Cornices, sills and beams get rounded, detailed edges from one shared texture | [Sunset Overdrive](https://gdcvault.com/play/1022323/The-Ultimate-Trim-Texturing-Techniques) (not opened); [an artist's breakdown](https://80.lv/articles/001agt-ultimate-trim-animated-forcefield-material-study) | No example found; it needs no engine work | All | Low; saves memory | High for Island's houses | Add to guide: the cheapest way to good edges |
| Projection from three sides | Steep rock shows no stretched texture | [Listed by Hable](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf) as a common method | Partly: `steepFaces` for the terrain's rock layer only | All | Medium: up to 3 reads for each map | Medium: cliffs | Build in engine, as a shared helper |
| Steady texel density | One wall is not sharper than the next | Judgment: no figure opened. The Call of Duty terrain cache holds 10 pixels a centimeter | Not checked by any tool found | All | None | High: Island mixes 128 to 1024-texel maps | Add to guide, with one target for each distance band |
| Scanned materials with light removed | Real stone has real variation, and no shadow is painted into it | [NVIDIA's guide](https://developer.download.nvidia.com/assets/gameworks/downloads/regular/GDC17/gdc-photogrammetry-pipelines-2017-03-01.pdf); [Star Wars Battlefront](https://gdcvault.com/play/1022981/Photogrammetry-and-Star-Wars-Battlefront) (not opened) | Engine draws them. Both demos make most tiling maps in code | All; download size is the limit | Memory and download | High on both | Add to guide: [Poly Haven](https://polyhaven.com/license) scans are CC0 |
| Correct base colors | Materials sit together under one light | [Call of Duty: WWII](https://realtimerendering.com/advances/s2018/MaterialAdvancesInWWII-course_notes.pdf) measured real surfaces with a spot meter, and allows no baked occlusion in diffuse maps | Partly: [color management](../docs/concepts/color-management.md) sets color spaces; nothing checks the values | All | None | High: Creek's leaf tints go up to 5.2 and Island's maps are hand-picked | Add to guide: a range check on base colors |

## Relief and geometry

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Real geometry for bricks, stones and tiles | The outline is broken, and shadows are real | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) tried parallax on brick floors, then used geometry | Yes: levels of detail and instances | All | Medium: triangles | Highest for roof tiles, steps and dry stone walls in close shots | Build in the demos: a flat roof edge shows at once |
| Parallax occlusion | Joints and pebbles seem to have depth | [Call of Duty](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) uses a cheap form on ice | Yes: [relief](../docs/api/materials.md#relief), 8 to 32 reads; off on Low; no screen-space reflections | All | Medium to high | Medium: roads, paving | Optional: use it on flat ground seen close |
| Shadows inside parallax | Stones shade each other as the sun drops | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) moss, where the budget allows | No: a stated limit of relief | All | Medium: a second march | Small after micro-shadowing | Optional |
| Displacement and tessellation | Ground and rock have true shape up close | [Unreal Nanite](https://dev.epicgames.com/documentation/en-us/unreal-engine/working-with-naniteenabled-content), marked experimental on the page opened; [Ghost of Yōtei](https://blog.playstation.com/?p=411201) terrain | Partly: per-vertex displacement | WebGPU has [no tessellation stage](https://github.com/gpuweb/gpuweb/issues/445). A [compute route](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf) exists | [0.36 ms for one lit pass of 1 million triangles](https://advances.realtimerendering.com/s2026/content/Adaptive%20Tessellation%20and%20Subdivision_7.pdf); the talk times on an RTX 3070 | Medium | Optional: bake displacement into meshes first |
| Micro-meshes and mesh shaders | Film-level detail | No game source opened | No | WebGPU has [no mesh shaders](https://github.com/gpuweb/gpuweb/issues/3015) | High | None | Leave out: browsers cannot run it |

## Texture streaming and caches

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Streaming of mip levels by view | Near surfaces are sharp within a fixed memory | [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) | Partly: the budget drops up to 3 levels, and first loads are progressive ([textures](../docs/api/textures.md)). It does not follow the camera | All, by copying to a new texture | Medium, on the CPU | Medium: needed once both demos carry full map sets | Build in engine, after the map sets |
| Streaming virtual textures | Very large unique textures | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/streaming-virtual-texturing-in-unreal-engine) | No: dropped in [D-179](decisions/D-179-technique-rulings.md) | Possible in shader code; no sparse textures found in WebGPU | At least [2 reads for each sample](https://dev.epicgames.com/documentation/en-us/unreal-engine/streaming-virtual-texturing-in-unreal-engine) | Low | Leave out: both worlds are small |
| Runtime cache of the blended ground | Many layers and decals for the price of one | [Call of Duty](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf), phones too; [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine) | No: not found | WebGPU and WebGL2, by drawing to a texture | At most [4 pages a frame on low-end phones, 20 on high-end PCs](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) | Medium | Optional: worth it when the ground has more than about 4 layers |
| Objects blended into the ground | No hard line where a rock or wall meets the soil | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/runtime-virtual-texturing-in-unreal-engine), through that cache | No: not found | All, with a small ground color and height map | Low to medium | High: every boulder, wall and step | Build in engine, in a simple form: one ground map that rock materials read near their base |
| Neural texture compression | Smaller textures | No shipped game confirmed | No: on the [watch list](technique-review.md#planned-techniques) | Not today | High | None | Leave out |

## Decals

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Projected decals | Stains, cracks, leaves and paint break up a wall | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Decal-Shader.html), Call of Duty terrain | Yes: `materials.decal` ([D-144](decisions/D-144-projected-decals.md)); no showcase uses it | All; one texture unit | Medium: lights the pixel a second time | High on Island | Add to guide, and use it |
| Decals that change one property | A damp patch only darkens and smooths the wall, and the wall's own texture stays | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@14.0/manual/Decal-Shader.html) has separate switches for color, normal, metal and occlusion | No: a decal covers the surface with its own color | Hard after lighting. WebGPU and WebGL2 can apply it inside the surface shader | Medium | High: damp, soot, salt, polish | Build in engine: most real stains are of this kind |
| Mesh decals | Trim, cracks and chips follow edges and corners | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-mesh-decals-in-unreal-engine); [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) uses geometry decals | Partly: a blended mesh with a depth offset; no type of its own | All | Low: covers few pixels | High: wall bases, steps, plaster that has fallen off | Add to guide now; build the property switches with the row above |
| Decals along a path | Ruts, wet lines and road edges | Call of Duty terrain | No: not found | All, as mesh strips | Low | Medium: Island's roads | Add to guide, as mesh decals |

## Water, weather and wear

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Wetness with porosity | Wet stone goes dark and rich, wet plaster darker still, and wet metal hardly changes | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf); [Lagarde](https://seblagarde.wordpress.com/2013/04/14/water-drop-3b-physically-based-wet-surfaces/), who warns against one factor for all surfaces | Partly: `examples/addons/weather/wet.wgsl` uses one factor. Creek's wet stones are "a little darker" (`stones.ts`) | All | Low | High: Creek's stream banks, Island's quay | Build in engine, as a shared function: approved item 11 does not name porosity |
| Puddles that fill from the lowest point | Water sits in the joints first, with a dark damp rim | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf) has four zones; [Lagarde](https://seblagarde.wordpress.com/2013/01/03/water-drop-2b-dynamic-rain-and-its-effects/) fills by height map | Partly: `wet.wgsl` places puddles by noise | All | Low | Medium: paved squares | Build with wetness: it needs the height map |
| Rain rings and running water | Rain seems to hit the ground | [Lagarde](https://seblagarde.wordpress.com/2013/01/03/water-drop-2b-dynamic-rain-and-its-effects/) | Partly: rings in `wet.wgsl` | All | Low | Only if a demo gets rain | Optional |
| Waterline band | Rocks have a dark, slick, green band at the water | Judgment | Partly: Island darkens rock by sea height (`town.ts`); Creek by vertex color | All | Low | High: every shore in both | Build with wetness: water without it looks cut out |
| Moss as its own material | Moss glows at the edge, is dark inside and never looks like green paint | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf): tinted soft light, fuzz, very dark occlusion with color put back; [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) | Partly: the parts exist in [surface functions](../docs/shaders/surface-functions.md) (sheen, two normals, occlusion); no recipe | All | Low to medium | Highest for Creek | Build in the demo, and add to guide as a recipe |
| Snow and sand build-up | Upper faces are covered | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) | No: not found | All | Low | Small: drifted sand by Island's beach walls | Optional: the up-facing mask covers it |
| Footprints and deformation | Feet and bodies leave marks | [Rise of the Tomb Raider](https://history.siggraph.org/wp-content/uploads/2022/10/2015-Talks-Michels_Labs-R_D-Rendering-Techniques-in-Rise-of-the-Tomb-Raider.pdf); [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | No: not found | WebGPU compute, or drawing to a texture on WebGL2 | Medium | Low: neither demo has a player on foot | Leave out of the demos |

## Light through things

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light through leaves | Leaves glow against the sun | Approved item 12; Ghost of Tsushima has [optional translucency](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) in its main path | Partly: `lib/translucency.wgsl`. The plants of both demos use `examples/lib/sway.ts`, where no such term was found | All | Low | Highest for Creek's maples | Build in the demo library: the engine part is there |
| Subsurface scattering | Skin, wax and marble look soft | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides) uses a pre-computed lookup for skin; [Indiana Jones and the Great Circle](https://www.enginearchitecture.org/downloads/REAC_2025_Indy.pdf) adds it in a later pass | Yes: `lib/subsurface.wgsl`, on High and Ultra. Not on WebGL2, batches or custom materials | WebGPU; the lookup form runs on all | Medium | Small: a marble statue | Optional: the lookup form would reach phones |
| Path-traced subsurface | Correct ears and nostrils | [NVIDIA](https://www.advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf) | No | Needs ray tracing | [2.38 ms at 1080p on an RTX 5090](https://www.advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf) | None | Leave out |
| Glass, refraction and absorption | Thick glass bends and tints the view | [Uncharted 4](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf): windows blend, solid glass refracts | Yes: [transmission](../docs/api/material-layers.md#transmission) | All | Medium: a copy of the frame | Small: lamps, bottles | Add to guide: thin windows should blend, not refract |
| Ice and gemstones | Depth, cracks and inner sparkle | Uncharted 4 refracts one layer of ice. No game source opened for gemstones | Partly: transmission, dispersion and parallax | All | Medium | None | Leave out of the demos |
| Rooms behind windows | Windows show a room that moves with the view | [Interior mapping](https://www.proun-game.com/Oogst3D/CODING/InteriorMapping/InteriorMapping.pdf); [Marvel's Spider-Man](https://automaton-media.com/en/news/20231201-23558/) | Partly: `examples/addons/facades/facade.wgsl` ([D-254](decisions/D-254-interior-mapped-facades.md)) | All | Low: the cost does not grow with the number of rooms | High on Island, most at night | Build in the demo: the code exists |

## Cloth, characters and style

Neither demo has a character seen close, so this group matters for general use.

| Technique | What it does for the eye | Who uses it | In null3D? | Browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloth shading | Velvet and wool have a soft rim; silk has a stretched highlight | [Ghost of Tsushima](https://blog.selfshadow.com/publications/s2020-shading-course/patry/slides); [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/materials-and-surfaces.html) | Partly: sheen; no directional fuzz | All | Low | Awnings, sails, washing on lines | Add to guide: sheen plus light through the cloth, with the owner's cloth simulation |
| Skin detail | Pores, soft shadow edges, fine hair on the face | [Horizon Zero Dawn Remastered](https://blog.playstation.com/2024/10/17/horizon-zero-dawn-remastered-a-deep-dive-into-its-enhancements/) (peach fuzz) | Partly: subsurface and sheen | All, in part | Medium | None for the demos | Optional |
| Wrinkle maps and sweat | A face creases and shines | No source opened | No: not found | All, driven by morph weights | Low | None for the demos | Optional: a recipe, not an engine feature |
| Eyes and tears | Eyes have depth, a wet line and a dark rim | [Unity HDRP's eye](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@12.1/manual/master-stack-eye.html): cornea refraction, caustics, limbal darkening | No: not found | All, as a surface function | Low: few pixels | None for the demos | Optional: wait for a character demo |
| Hair cards | Hair from textured strips | [Indiana Jones and the Great Circle](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf) keeps cards for a few assets, mostly animals | Partly: cutout cards and anisotropy; no hair shading | All | Low to medium | None for the demos | Optional: the only form for phones |
| Hair strands | Each hair moves and catches light | [Indiana Jones and the Great Circle](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf) | No: [after 1.0](technique-review.md#planned-techniques) | WebGPU compute; it relies on temporal smoothing, which the engine [does not ship](decisions/D-206-temporal-resolve.md) | [About 2 ms on an Xbox Series S at 1080p](https://www.advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf), with 131 MB of memory | None for the demos | Leave out for now |
| Stylized shading | A drawn look with modern light | [Hi-Fi Rush](https://80.lv/articles/the-making-of-hi-fi-rush-s-3d-toon-rendering-style), at 60 frames a second | Partly: custom lobes; no toon material | All | Low | None for the demos | Optional: a good example for the docs |
| Holograms | Scan lines, glow and see-through light | No game source opened | Partly: `unlit` in [surface functions](../docs/shaders/surface-functions.md) | All | Low | None for the demos | Leave out: a small custom shader does it |
| Wide color output | Deeper reds and greens on modern screens | No game source opened | No: 8-bit sRGB only ([gaps](gaps.md)) | Depends on the browser and the screen | Low | Medium: Creek's maples | Optional: an output matter, not a surface one |

## What to do for each surface

These lists are judgment, from the sources above. The first step in each row gives the most.

| Surface | First | Then | Last |
| --- | --- | --- | --- |
| Stone | Full maps, with real geometry for close stones, steps and wall tops | Micro-shadowing, a large second scale, and masks for moss, lichen and dirt | Wetness with a waterline band; hex tiling on cliffs |
| Wood | Full maps with the grain along the beam, and worn pale edges | Trim sheets for beams and frames; darker, rougher end grain | Clear coat for lacquer only; anisotropy last |
| Moss | Its own material: sheen, soft tinted light, dark occlusion with color put back | Height-based edges against stone and gravel, and small tufts on the outline | Light through the thin outer layer |
| Plaster | Normal and roughness maps, and color-aware occlusion | Streaks under sills, damp at the base and patches with bare stone, as decals and masks | Rough diffuse; hex tiling on long walls |
| Roof tiles | Curved tile geometry near the camera and on every roof edge | A tint and a small tilt for each tile, with matt and glossy spots | Moss and dirt between rows; rough diffuse |
| Metal | A roughness map with real variation, since a flat number looks like plastic | Rust and stains that run down onto the wall, as decals | The [environment lookup change](technique-review.md#lighting-and-color), and anisotropy for brushed parts |
| Plants | Light through leaves in `examples/lib/sway.ts`, and `anisotropy` on the loads | A tint for each plant and each leaf group, and occlusion inside the crown | Fuzz on far foliage; damp, darker ground under crowns |

## The ten most valuable gaps, in order

The order weighs visible gain on both demos against effort. It is judgment.

1. **Island's town has color maps only.** Give plaster, rubble, cut stone, tiles and roads full map sets from `textureSet`. Use real geometry for roof edges, steps and wall tops. The corners of today's maps hold a plain texel that unmapped parts read, so the new maps need a neutral texel there too.
2. **Anisotropic filtering is off where it matters.** `surfaceMap` in `town.ts` and the glTF loads of both demos never ask for it.
3. **Micro-shadowing is missing.** The occlusion map should shade the sun in cracks, and fade at glancing angles.
4. **Moss, dirt, lichen and wear have no shared tool.** Add masks from slope, height, cavity and noise, with height-based blending, for every material.
5. **Moss has no material of its own, and the demos' leaves let no light through.** The engine has the parts for both.
6. **Standard materials have nothing that hides a repeat.** [Terrain layers](../docs/api/terrain.md#full-material-maps) have full maps, shifted patches and a wider far tile. Walls, cliffs and roads need the same.
7. **Wetness is one factor in an example.** Make it a shared function with porosity, filling by height, and a waterline band.
8. **Occlusion turns pale surfaces gray.** Use the surface color in the occlusion term.
9. **Decals can only cover.** Let a decal change roughness, normal or darkness alone, and document mesh decals and trim sheets.
10. **Diffuse light is Lambert only, and code-made maps lose roughness in the distance.** Add EON, a detail-map option, and the roughness bake for textures made in code.

Next in line: rocks and walls that blend into the ground at their base, rooms behind Island's windows, and mip streaming that follows the camera.

## How sure the facts are

- No picture of either demo was judged for this guide. The findings on the demos come from reading their code. Model files can hold maps, coats or light through leaves that the code does not show.
- No cost was measured in null3D. Linked figures come from other hardware, and most sources give none.
- These sources were not opened: the Sunset Overdrive and Star Wars Battlefront talks, and the Far Cry 4 and 5 terrain talks, which this guide does not use as evidence. The Filament page returned almost no text.
- The Marvel's Spider-Man and Horizon Forbidden West sources are press articles. The second quotes the studio's art director.
- No source was opened for anisotropic filtering, texel density targets, edge-wear masks, the waterline band, wrinkle maps, sweat, gemstones, holograms or wide color. Those rows are judgment.
- The state of WebGPU features comes from open issues in its repository. No issue title there names sparse textures, which does not prove that no plan exists.
- Decals that change one property need a place in the forward shader before lighting. How well that fits WebGL2's 16 texture units is not known.
- Hex tiling reads each map 3 times. On phones, a color and normal pair with one combined map comes to 9 reads for each layer, so it may have to stay on High and Ultra.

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
