# AAA rendering

This guide lists the rendering techniques behind the look of the best current games, and gives the state of each one in null3D. It is the maintainers' reference for engine work on visuals and for the showcase demos. [Hard rule 47](../AGENTS.md#hard-rules) holds the demos to that look.

Four guides hold the detail. For every technique, each one says what it does for the eye, who ships it and what a browser allows. It also gives the cost and the state in null3D.

| Guide | Contents |
| --- | --- |
| [Light, shadow, sky and air](aaa-light.md) | Sun and lamps, HDRI and probes, bounce light, shadows, occlusion, reflections, fog, volumetric light, clouds, night and weather |
| [Materials, surfaces and characters](aaa-surfaces.md) | Shading models, texture detail, relief, decals, wet and worn surfaces, light through leaves, skin, hair and glass |
| [Worlds, water, plants, effects and cloth](aaa-worlds.md) | Geometry, terrain, plants, placement, water, particles, cloth, ropes, crowds and small life |
| [Camera, final image and art direction](aaa-image.md) | Exposure, color, lens effects, clean edges, frame pacing, composition, review and the screenshot checklist |

## What makes a picture look AAA

A single effect does not do it. These five habits come first:

1. **Balanced light.** The sun, the sky and the exposure start from real ratios. Shade keeps detail and color.
2. **Surfaces that react to light.** Every large surface has its own normal, roughness and occlusion maps. One color map with one roughness number looks like painted plastic.
3. **Contact.** Objects darken the ground that they touch, sink into it and share its dirt. A hard line at a rock's foot gives the scene away.
4. **Even quality.** The eye goes to the weakest thing in view, so one flat roof spoils a good street.
5. **Motion that holds.** Leaves, water and shiny edges stay calm, and cloth, plants and smoke move in the same wind.

## Use every technique that has a subject

A scene uses every technique whose subject it contains. The author never leaves one out for its cost or by taste.

- **At runtime:** only the engine's quality control or a preset turns a technique off, when the measured frame rate requires it.
- **No subject:** rain in a dry scene has nothing to draw. That is the only reason to leave a technique out.
- **Art:** art sets how strong a technique is. Two lens effects are part of the art itself, lens dirt and chromatic aberration. The scene's art decides whether they belong.

## The state of each technique

Each row in the five guides ends with one of these states:

| State | Meaning |
| --- | --- |
| Built | The engine, a package or an example that you copy has it. The row names the setting that turns it on, or says that it needs none |
| Being built | It belongs to the Creek and Island work. Some of it is on an open branch, and some has no code yet |
| Planned (Skyway) | It comes with the work on the Skyway demo: lit particles, rain, large cities and the lens |
| Planned (small demos) | It comes after Skyway, each with a small demo of its own |
| Planned (characters) | It comes with a demo that shows a character close up |
| Planned (engine gaps) | It belongs to [the ranked gaps](#the-most-valuable-engine-gaps) or to a guide's own list. No step has taken it yet |
| Native only | A browser cannot run it. [The native table](#what-a-native-build-could-add-later) says what blocks it |
| Replaced by | A better technique does the same job. The row names it |
| Practice | People do it in each scene, and the engine has nothing to build |

A plan is not a promise, and the order can change.

## The core techniques

A scene uses every row whose subject it contains. The linked guide gives the detail.

| Technique | Use it for | Detail | State |
| --- | --- | --- | --- |
| Real light units and one exposure | Every scene | [Units](aaa-light.md#light-sources-and-units) | Built: `ev100` |
| Light from the sky or an HDRI | Every scene. An HDRI suits a fixed hour, and the live sky suits a day that passes | [Environment light](aaa-light.md#environment-light-and-probes) | Built: `scene.setEnvironment` |
| Bounce light that follows the sun | Every scene with shade | [Bounce light](aaa-light.md#bounce-light-outdoors) | Built: `bakeProbes` with `liveBounce: true` |
| Reflection probes | Streets, rooms and polished objects | [Probes](aaa-light.md#environment-light-and-probes) | Built: `scene.createReflectionProbe` |
| Reflections that dim in the shade | Wet stone, glass and metal in streets and under trees | [Probes](aaa-light.md#environment-light-and-probes) | Built: it comes with `liveBounce` |
| Cascaded sun shadows | Every sunlit scene | [Shadows](aaa-light.md#sun-and-lamp-shadows) | Built: `castShadows` and `shadow: { cascades }` |
| Shadow edges that soften with distance | Tall objects in sun | [Shadows](aaa-light.md#sun-and-lamp-shadows) | Built for the sun: `shadow: { angularSize }` |
| Contact shadows | Small objects on the ground | [Shadows](aaa-light.md#sun-and-lamp-shadows) | Built: `shadow: { contactDistance }` |
| Ambient occlusion | Every scene | [Occlusion](aaa-light.md#ambient-occlusion) | Built: `ao` |
| Haze and height fog | Every outdoor scene, for distance and scale | [Fog](aaa-light.md#fog-and-haze) | Built: `scene.setFog` |
| Volumetric light and sun shafts | Trees, windows, lamps and mist | [Volumetric lighting](aaa-light.md#volumetric-lighting) | Built: `volumetric` in the fog |
| Marched clouds | Scenes with open sky | [Sky](aaa-light.md#sky-night-and-weather) | Built: `clouds` in the atmosphere |
| Cloud shadows on land, water and fog | Wide land and sea | [Sky](aaa-light.md#sky-night-and-weather) | Being built |
| Screen-space and planar reflections | Water, wet stone and polished floors | [Reflections](aaa-light.md#reflections) | Built: `ssr`, and a reflection pass |
| Full material maps | Every surface near the camera | [Detail](aaa-surfaces.md#detail-tiling-and-blending) | Built: the maps of `materials.standard` |
| Terrain layers with normal and roughness | Every terrain | [Detail](aaa-surfaces.md#detail-tiling-and-blending) | Built: `terrainMaps` and `maps` |
| Anisotropic filtering | Ground, walls and roofs seen at an angle | [Detail](aaa-surfaces.md#detail-tiling-and-blending) | Built: `anisotropy` on each load |
| Close detail, and large color changes that hide repeats | Ground, cliffs and long walls | [Detail](aaa-surfaces.md#detail-tiling-and-blending) | Built for terrain: `farTile`, `hideRepeat` and `variation`. Planned (engine gaps) for other materials |
| Relief in stone, bark and paving | Surfaces close to the camera | [Relief](aaa-surfaces.md#relief-and-geometry) | Built: `displacementMap` with `parallax: true`. Shadows inside it are being built |
| Decals for stains, cracks and signs | Walls, streets and floors | [Decals](aaa-surfaces.md#decals) | Built: `materials.decal`. Planned (engine gaps): decals that change one property |
| Wet surfaces and puddles | Water edges and rain | [Weather](aaa-surfaces.md#water-weather-and-wear) | Built for terrain: `wetness`. Planned (engine gaps) for other materials |
| Moss, dirt and worn edges | Old stone, wood and plaster | [Weather](aaa-surfaces.md#water-weather-and-wear) | Planned (engine gaps): shared masks |
| Light through leaves, wax and skin | Plants, cloth and people | [Light through things](aaa-surfaces.md#light-through-things) | Built: `diffuseTransmission` and `subsurfaceRadius` |
| Clear coat, sheen, glass and brushed metal | Cars, velvet, windows and machines | [Shading models](aaa-surfaces.md#shading-models) | Built: `clearcoat`, `sheenColor`, `transmission` and `anisotropy` |
| Dense ground cover | Every natural ground | [Plants](aaa-worlds.md#plants) | Built: `createGrass` |
| Wind in plants | Every plant | [Plants](aaa-worlds.md#plants) | Built: `createWind` |
| Levels of detail and impostors | Every large scene | [Geometry](aaa-worlds.md#geometry-and-detail) | Built: `mesh.setLevels` and `createImpostors` |
| Objects blended into the ground | Rocks, walls and roots | [Terrain](aaa-worlds.md#terrain-and-contact-with-the-ground) | Built: `groundPicture` and `groundedMaterial` |
| Water with depth color, foam and refraction | Sea, rivers and pools | [Water](aaa-worlds.md#water) | Built: `createWater` and `createOcean`. A color for the deep ocean is being built. Planned (engine gaps): shore waves and wakes |
| Particles for spray, dust and leaves | Falls, fire, dry ground and trees | [Particles](aaa-worlds.md#particles-and-effects) | Built: `createParticles`. Planned (Skyway): light and shadow on them |
| Cloth, ropes and flags | Towns, ships and clothes | [Cloth](aaa-worlds.md#cloth-ropes-and-breaking-things) | Built: `createCloth` |
| Tone curve, white balance and grading | Every scene | [Color](aaa-image.md#tone-exposure-and-color) | Built: `toneMapping`, `grading` and `lut` |
| Automatic exposure in narrow limits | Routes between sun and shade | [Color](aaa-image.md#tone-exposure-and-color) | Built: `autoExposure` |
| Local exposure | Bright sky over a shaded street | [Color](aaa-image.md#tone-exposure-and-color) | Built: `localExposure` |
| Bloom | Sun glints, lamps and fire, never white walls | [Lens](aaa-image.md#lens-and-film-effects) | Built: `bloom` |
| Smooth edges, then sharpening | Every scene | [Edges](aaa-image.md#clean-edges-upscaling-and-noise) | Built: MSAA from the preset, and `sharpen` |
| Vignette | Every scene, so weak that a viewer does not see it | [Lens](aaa-image.md#lens-and-film-effects) | Built: `vignette` |
| Film grain | Moody scenes, so weak that a viewer does not see it | [Lens](aaa-image.md#lens-and-film-effects) | Planned (Skyway) in the engine. Until then, copy the lens kit |
| Depth of field | Close shots only. It makes a wide view look like a toy | [Lens](aaa-image.md#lens-and-film-effects) | Built: `dof` |
| Motion blur | Fast scenes only, with a switch for the player | [Lens](aaa-image.md#lens-and-film-effects) | Built: `motionBlur` |

## The most valuable engine gaps

This order joins the four guides' own lists. It weighs what a viewer sees in the Creek and Island demos against the work, and it is a judgment. It promises nothing.

| Rank | Gap | What a viewer sees without it | State |
| --- | --- | --- | --- |
| 1 | [Cloud shadows on land and in fog](aaa-light.md#sky-night-and-weather) | Wide land in one even light | Being built |
| 2 | [Shared masks for moss, dirt, wear and wetness](aaa-surfaces.md#water-weather-and-wear) | Clean surfaces with no age | Planned (engine gaps) |
| 3 | [Micro-shadowing and color-aware occlusion](aaa-surfaces.md#shading-models) | Cracks that catch the sun, and gray corners on pale walls | Planned (engine gaps) |
| 4 | [Lit and shadowed particles](aaa-worlds.md#particles-and-effects) | Mist as bright in shade as in sun | Planned (Skyway) |
| 5 | [Decals that change one property](aaa-surfaces.md#decals) | Stains that cover the surface like stickers | Planned (engine gaps) |
| 6 | [Leaf cover kept in small mips](aaa-image.md#clean-edges-upscaling-and-noise) | Far trees that thin out | Planned (engine gaps) |
| 7 | [Shore waves and wakes](aaa-worlds.md#water) | Water that ignores the things in it | Planned (engine gaps). Floating boats are being built |
| 8 | [Fog that takes the sky's color, and local mist](aaa-light.md#fog-and-haze) | A hard line where the sea meets the sky | Planned (engine gaps) |
| 9 | [Shadows past the last cascade](aaa-light.md#sun-and-lamp-shadows) | Flat far hills, and valleys that stay lit at sunset | Planned (engine gaps) |

## What a native build could add later

A browser cannot run the techniques in this table. The [native port](native-port.md) ships its own copy of Dawn, so that limit can move there. Another session takes this work up, once the port draws the full engine.

Dawn follows the WebGPU standard. [Dawn's feature list](https://dawn.googlesource.com/dawn/+/refs/heads/main/src/dawn/dawn.json) has no ray tracing, mesh shaders, tessellation, shading rate, sparse textures or second queue. Each such row needs an extension to Dawn, or a second path beside it in Metal and Vulkan. Dawn can share a texture with the system (`IOSurface` on iOS, `AHardwareBuffer` on Android). A step that works on a finished picture, such as upscaling, can use that.

"Order" weighs the visible gain against the work and the heat. It is a judgment.

| Order | Technique | What blocks it in a browser | Metal, on iPhones | Vulkan, on Android phones | First look |
| --- | --- | --- | --- | --- | --- |
| 1 | HDR and wide color on every screen | Support differs between browsers. The web form is planned (Skyway) | The app sets the format and color space of its own layer | `VK_EXT_swapchain_colorspace`, in the [Android 2025 profile](https://developer.android.com/ndk/guides/graphics/android-vulkan-profile) | A visible gain, and probably a low cost |
| 2 | Even frame pacing from the display's clock | A page cannot plan when a frame shows | The display link gives each frame its time | `VK_GOOGLE_display_timing`: 98% of reports | Every scene gains |
| 3 | Learned upscaling | A page cannot load the libraries | MetalFX temporal upscaling from A14 | [Adreno Neural Fusion](https://www.qualcomm.com/developer/blog/2026/09/introducing-adreno-neural-fusion-sdk-for-snapdragon-mobile-platforms) from Snapdragon 8 Elite Gen 6. [Arm's neural upscaler](https://developer.arm.com/mobile-graphics-and-gaming/neural-graphics) needs a new Arm GPU | It can pay for the other rows. It needs motion vectors and a jittered camera |
| 4 | Variable-rate shading | WebGPU has no such feature | Rasterization rate maps from A13 | `VK_KHR_fragment_shading_rate`: 44% of reports | It saves time and adds no detail. Leaf edges show faults |
| 5 | Async compute | WebGPU has one queue | Several command queues | [Adreno 740 and later](https://docs.qualcomm.com/bundle/publicresource/80-78185-2/topics/mobile_best_practices.md) have a compute queue of low priority | It saves time on frames with much compute |
| 6 | Neural texture compression | No tensor hardware in the standard | Tensors in shaders from A14, with Metal 4. [Apple gives half the size of block-compressed textures](https://developer.apple.com/videos/play/wwdc2025/262/) | `VK_KHR_cooperative_matrix`: 11% of reports | Smaller downloads and less memory. Dawn has an experimental matrix feature |
| 7 | Sparse virtual textures and virtual shadow maps | WebGPU has no sparse textures | Sparse textures from A13, and placement heaps from A15 | `sparseResidencyImage2D`: 35% of reports. [Adreno turns its bandwidth compression off](https://docs.qualcomm.com/bundle/publicresource/80-78185-2/topics/mobile_best_practices.md) for them | Only for worlds with very large unique textures |
| 8 | Ray queries for shadows, reflections and bounce light per pixel | No browser ships ray tracing | Ray tracing in compute and render pipelines from A13, with on-chip storage for hits from A17 Pro | `VK_KHR_ray_query`: 26% of reports | Heat and battery are the risk. Start with one ray for soft sun shadows |
| 9 | Surface caches for live bounce light (Lumen, surfels) | They need the row above | As the row above | As the row above | Only after ray queries hold their rate on a phone |
| 10 | Mesh shaders and micro-meshes | WebGPU has none | Mesh shaders from A14. No micro-mesh feature found | `VK_EXT_mesh_shader`: 6% of reports | Only for very dense scenes. Cluster levels do most of it |
| 11 | Hardware tessellation | WebGPU has no tessellation stage | From A9, in the older Metal 3 model only | `tessellationShader`: 94% of reports, but [Qualcomm lists it among the features to avoid](https://docs.qualcomm.com/bundle/publicresource/80-78185-2/topics/mobile_best_practices.md) | Baked displacement is the better first choice |
| 12 | Frame generation | A page does not control the display's frames | [MetalFX frame interpolation](https://developer.apple.com/documentation/metalfx/interpolating-frames-with-metalfx) from A12, with iOS 26 | Adreno Neural Fusion, on the same chips as row 3 | It adds delay to touch input. [One developer reports 11 to 18 ms a frame](https://developer.apple.com/forums/thread/853871) on an iPhone |
| 13 | Path-traced light inside skin | It needs ray tracing | As row 8 | As row 8 | No phone source was found. It waits for close-up characters and row 8 |

The chip names come from [Apple's Metal feature tables](https://developer.apple.com/metal/Metal-Feature-Set-Tables.pdf). The Android shares come from a public database of device reports, for [extensions](https://vulkan.gpuinfo.org/listextensions.php?platform=android) and [core features](https://vulkan.gpuinfo.org/listfeaturescore10.php?platform=android). They count reports, not phones in use.

Nobody has tested any row on a phone with null3D.

A scene must look right without a native-only technique, because the web build and older phones draw the same scene. The native build turns such a technique on by default where the device has it. The presets turn it off when the frame rate requires it.

## How to use these guides on a scene

1. List the scene's subjects, and every technique that they call for.
2. Choose five to eight named views, each with one subject, and a reference photograph for each.
3. Set the sun, the sky and the exposure. Judge the picture in gray before any color work.
4. Give every large surface its full maps. Then add contact, wear and ground cover.
5. Add air: haze first, then volumetric light and clouds.
6. Finish with the tone curve, a mild grade, bloom and sharpening.
7. Judge full-size pictures with the [screenshot checklist](aaa-image.md#screenshot-checklist). The author never reviews their own pictures.
8. Check the scene against the technique list. Every technique with a subject in the scene is on.
9. Measure the frame. Remove cost that nobody sees, and keep the techniques.

A technique stays on at High where a demo misses 60 frames a second. That rate is the target, and the demo's real rate is reported. Calibration and the quality presets lower the settings on slower devices. No device gets a lighter look of its own, and this guide has no lighter form for phones.

## How sure the facts are

- The research read public talks, papers, engine manuals and this repository. It built and ran nothing, so no gain is proven until a picture from before and after shows it.
- Costs from consoles and desktop cards show relative size only. They do not predict browser costs.
- "No" and "None found" rest on text searches of the code and the docs.
- The states describe this branch. A text search of the Creek and Island branches found no code for the rainbow, heat shimmer, capsule shadows, lamp profiles, the star map, the night vision shift and handheld motion.
- GDC Vault's talks did not open, so no claim rests on them.
