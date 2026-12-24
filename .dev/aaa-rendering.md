# AAA rendering

This guide lists the rendering techniques behind the look of the best current games, and says which of them null3D has. It is the maintainers' reference for engine work on visuals and for the showcase demos. [Hard rule 47](../AGENTS.md#hard-rules) holds the demos to that look.

Four guides hold the detail. Each one says, for every technique, what it does for the eye, who ships it, what a browser allows, what it costs and whether null3D should build it.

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

## The core techniques

A showcase uses every technique in this table that suits its scene. "Partly" and "No" describe the engine, and the linked guide says what is missing.

| Technique | In null3D | Use it for | Detail |
| --- | --- | --- | --- |
| Real light units and one exposure | Yes | Every scene | [Units](aaa-light.md#light-sources-and-units) |
| Light from the sky or an HDRI | Yes | Every scene. An HDRI suits a fixed hour, and the live sky suits a day that passes | [Environment light](aaa-light.md#environment-light-and-probes) |
| Bounce light | Partly: the baked grid holds no sunlight | Every scene with shade | [Bounce light](aaa-light.md#bounce-light-outdoors) |
| Reflection probes | Yes | Streets, rooms and polished objects | [Probes](aaa-light.md#environment-light-and-probes) |
| Cascaded sun shadows | Yes | Every sunlit scene | [Shadows](aaa-light.md#sun-and-lamp-shadows) |
| Shadow edges that soften with distance | No | Tall objects in sun | [Shadows](aaa-light.md#sun-and-lamp-shadows) |
| Contact shadows | Yes | Small objects on the ground | [Shadows](aaa-light.md#sun-and-lamp-shadows) |
| Ambient occlusion | Yes | Every scene | [Occlusion](aaa-light.md#ambient-occlusion) |
| Haze and height fog | Yes | Every outdoor scene, for distance and scale | [Fog](aaa-light.md#fog-and-haze) |
| Volumetric light and sun shafts | Partly: clouds cast no shade in the fog | Trees, windows, lamps and mist | [Volumetric lighting](aaa-light.md#volumetric-lighting) |
| Marched clouds | Yes, on High and Ultra with WebGPU | Scenes with open sky | [Sky](aaa-light.md#sky-night-and-weather) |
| Cloud shadows on the land | No | Wide land and sea | [Sky](aaa-light.md#sky-night-and-weather) |
| Screen-space and planar reflections | Yes | Water, wet stone and polished floors | [Reflections](aaa-light.md#reflections) |
| Full material maps | Yes | Every surface near the camera | [Detail](aaa-surfaces.md#detail-tiling-and-blending) |
| Terrain layers with normal and roughness | [Yes](../docs/api/terrain.md#full-material-maps) | Every terrain | [Detail](aaa-surfaces.md#detail-tiling-and-blending) |
| Anisotropic filtering | Yes, off until a texture asks | Ground, walls and roofs seen at an angle | [Detail](aaa-surfaces.md#detail-tiling-and-blending) |
| Close detail, and large color changes that hide repeats | Partly | Ground, cliffs and long walls | [Detail](aaa-surfaces.md#detail-tiling-and-blending) |
| Decals for stains, cracks and signs | Partly: a decal cannot change one property alone | Walls, streets and floors | [Decals](aaa-surfaces.md#decals) |
| Wet surfaces and puddles | Partly: an example | Water edges and rain | [Weather](aaa-surfaces.md#water-weather-and-wear) |
| Moss, dirt and worn edges | No shared tool | Old stone, wood and plaster | [Weather](aaa-surfaces.md#water-weather-and-wear) |
| Light through leaves, wax and skin | Yes | Plants, cloth and people | [Light through things](aaa-surfaces.md#light-through-things) |
| Clear coat, sheen, glass and brushed metal | Yes | Cars, velvet, windows and machines | [Shading models](aaa-surfaces.md#shading-models) |
| Dense ground cover | Yes | Every natural ground | [Plants](aaa-worlds.md#plants) |
| Wind in plants | Yes | Every plant | [Plants](aaa-worlds.md#plants) |
| Levels of detail and impostors | Yes | Every large scene | [Geometry](aaa-worlds.md#geometry-and-detail) |
| Objects blended into the ground | No | Rocks, walls and roots | [Terrain](aaa-worlds.md#terrain-and-contact-with-the-ground) |
| Water with depth color, foam and refraction | Yes. Shore waves and wakes are missing | Sea, rivers and pools | [Water](aaa-worlds.md#water) |
| Particles for spray, dust and leaves | Partly: scene lights do not light them | Falls, fire, dry ground and trees | [Particles](aaa-worlds.md#particles-and-effects) |
| Cloth, ropes and flags | No solver | Towns, ships and clothes | [Cloth](aaa-worlds.md#cloth-ropes-and-breaking-things) |
| Tone curve, white balance and grading | Yes | Every scene | [Color](aaa-image.md#tone-exposure-and-color) |
| Automatic exposure in narrow limits | Yes | Routes between sun and shade | [Color](aaa-image.md#tone-exposure-and-color) |
| Local exposure | No | Bright sky over a shaded street | [Color](aaa-image.md#tone-exposure-and-color) |
| Bloom | Yes | Sun glints, lamps and fire, never white walls | [Lens](aaa-image.md#lens-and-film-effects) |
| Smooth edges, then sharpening | Yes | Every scene | [Edges](aaa-image.md#clean-edges-upscaling-and-noise) |
| Vignette and film grain | Yes | Moody scenes, so weak that a viewer does not see them | [Lens](aaa-image.md#lens-and-film-effects) |
| Depth of field | Yes | Close shots only. It makes a wide view look like a toy | [Lens](aaa-image.md#lens-and-film-effects) |
| Motion blur | No | Fast scenes only, with a switch for the player | [Lens](aaa-image.md#lens-and-film-effects) |

## The most valuable engine gaps

This order joins the four guides' own lists. It weighs what a viewer sees in the Creek and Island demos against the work, and it is a judgment. It promises nothing.

| Rank | Gap | What a viewer sees without it |
| --- | --- | --- |
| 1 | [Sun and moon bounce in the probe grid](aaa-light.md#sky-visibility-with-live-bounce) | Shade goes nearly black beside sunlit ground |
| 2 | [Local exposure](aaa-image.md#tone-exposure-and-color) | A white sky or a black street, but never both right |
| 3 | [Shadow edges that soften with distance](aaa-light.md#sun-and-lamp-shadows) | Every shadow is equally sharp, at the foot and at the top |
| 4 | [Cloud shadows on land and in fog](aaa-light.md#sky-night-and-weather) | Wide land in one even light |
| 5 | [Objects blended into the ground](aaa-worlds.md#terrain-and-contact-with-the-ground) | Rocks that look placed by hand |
| 6 | [Moving cloth, ropes and bunting](aaa-worlds.md#cloth-ropes-and-breaking-things) | Stiff cloth beside moving trees |
| 7 | [Shared masks for moss, dirt, wear and wetness](aaa-surfaces.md#water-weather-and-wear) | Clean surfaces with no age |
| 8 | [Micro-shadowing and color-aware occlusion](aaa-surfaces.md#shading-models) | Cracks that catch the sun, and gray corners on pale walls |
| 9 | [Lit and shadowed particles](aaa-worlds.md#particles-and-effects) | Mist as bright in shade as in sun |
| 10 | [Decals that change one property](aaa-surfaces.md#decals) | Stains that cover the surface like stickers |
| 11 | [Leaf cover kept in small mips](aaa-image.md#clean-edges-upscaling-and-noise) | Far trees that thin out |
| 12 | [Shore waves, wakes and floating boats](aaa-worlds.md#water) | Water that ignores the things in it |
| 13 | [Fog that takes the sky's color, and local mist](aaa-light.md#fog-and-haze) | A hard line where the sea meets the sky |
| 14 | [Shadows past the last cascade](aaa-light.md#sun-and-lamp-shadows) | Flat far hills, and valleys that stay lit at sunset |

## What not to build

- **Ray tracing, path tracing and Lumen.** No browser ships ray tracing. A baked grid with a live sun and sky gives most of the look at 60 frames a second ([ray tracing in browsers](aaa-light.md#ray-tracing-in-browsers)).
- **DLSS, XeSS and frame generation.** A web page cannot load them or control the display's swapchain ([edges and upscaling](aaa-image.md#clean-edges-upscaling-and-noise)).
- **Virtual shadow maps, tessellation and mesh shaders.** WebGPU lacks the parts ([shadows](aaa-light.md#sun-and-lamp-shadows), [relief](aaa-surfaces.md#relief-and-geometry)).
- **Lens dirt and chromatic aberration in the demos.** They hide the scene ([lens effects](aaa-image.md#lens-and-film-effects)).

## What a native build could add later

Some techniques are left out only because a browser cannot run them. The [native port](native-port.md) ships its own copy of Dawn, so that limit can move there. Dawn follows the WebGPU standard, so each row below still needs an extension to Dawn or a second path beside it. Nobody has tested these rows on a phone. They wait until the port draws the full engine.

| Technique | What blocks it in a browser | What a native build could use | First look |
| --- | --- | --- | --- |
| HDR and wide color output | Support differs between browsers and screens | The app sets its own drawing surface | Early: a visible gain, and probably a low cost |
| Even frame pacing | A page cannot plan when a frame shows | The system's frame clock and present times | Early: every scene gains |
| Learned upscaling | A page cannot load the libraries | MetalFX on iOS, and the chip makers' tools on Android | Early: it can pay for the other rows |
| Variable-rate shading | WebGPU has no such feature | Metal and Vulkan have it on some devices | Middle: it saves time and adds no detail |
| Ray queries for shadows, reflections and bounce light | No browser ships ray tracing | Metal and Vulkan have it on newer phones | Late: heat and battery are the risk |
| Mesh shaders | WebGPU has none | Metal and Vulkan have them on newer phones | Late: only for very dense scenes |
| Frame generation | A page does not control the display's frames | The app does | Late: it adds delay to touch input |

A native-only technique must stay an extra. A scene must look right without it, because the web build and older phones draw the same scene.

## How to use these guides on a scene

1. Choose five to eight named views, each with one subject, and a reference photograph for each.
2. Set the sun, the sky and the exposure. Judge the picture in gray before any color work.
3. Give every large surface its full maps. Then add contact, wear and ground cover.
4. Add air: haze first, then volumetric light and clouds.
5. Finish with the tone curve, a mild grade, bloom and sharpening.
6. Judge full-size pictures with the [screenshot checklist](aaa-image.md#screenshot-checklist). The author never reviews their own pictures.
7. Measure the frame. Remove cost that nobody sees before you change a technique.

A technique stays on at High where a demo misses 60 frames a second. That rate is the target, and the demo's real rate is reported. Calibration and the quality presets lower the settings on slower devices, so no device gets a lighter look of its own.

## How sure the facts are

- The research read public talks, papers, engine manuals and this repository. It built and ran nothing, so no gain is proven until a picture from before and after shows it.
- Costs from consoles and desktop cards show relative size only. They do not predict browser costs.
- "No" and "None found" rest on text searches of the code and the docs.
- GDC Vault's talks did not open, so no claim rests on them.
