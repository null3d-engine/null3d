# Light, shadow, sky and air

This guide compares null3D with large games in light, shadow, reflections, fog, sky and weather. It says what each technique does for the eye, who ships it, what it needs in a browser and how far null3D is with it. It also says how to light an outdoor scene at 60 frames a second.

These techniques are not optional. Apply every one whose subject the scene contains, wherever the engine and the platform can run it. Only a preset or the quality control switches one off, at runtime, when the measured frame rate requires it.

null3D has most of the parts: clustered lights, stable cascades, contact shadows, a light probe grid, lit fog, a physical sky and layered clouds. The largest gap is how these parts share what they know.

The probe grid's bounce follows the sun with the bake's `liveBounce` option ([D-507](decisions/D-507-live-bounce-light.md)), and the same grid dims reflections in the shade. It also counts lamps and lit windows ([D-542](decisions/D-542-lamps-and-lit-windows-in-the-probe-bake.md)), and follows the light from wall to wall ([D-565](decisions/D-565-later-bounces-in-the-probe-bake.md)). The clouds shade the land and the water with `scene.setCloudShadows` ([D-513](decisions/D-513-cloud-shadows.md)). The sky's light and the bounce dim under a closed sky ([D-515](decisions/D-515-sky-light-under-clouds.md)). The lit fog takes the shade of the clouds ([D-541](decisions/D-541-fog-sky-color-and-cloud-rays.md)) and of far hills ([D-545](decisions/D-545-height-map-far-sun-shadows.md)) at each place. It does not know how much sky a place sees.

The [technique review](technique-review.md) and the [gaps guide](gaps.md) already cover some of this ground. This guide links to them for these topics:

- The source of diffuse environment light, the occlusion method on phones and AO's denoise: [Where null3D's method falls short](technique-review.md#where-null3ds-method-falls-short).
- Bounce light, clusters and shadows in three.js: [What three.js has](technique-review.md#what-threejs-has).
- The path-traced bake, distance-field shadows and the methods on the watch list: [the review of newer techniques](technique-review.md#newer-techniques).
- Which inputs share a texture: [WebGL2 texture units](technique-review.md#webgl2-texture-units).
- The limits of layered clouds: [Gaps on the docs pages](gaps.md#gaps-on-the-docs-pages).

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## How to read the tables

- "In null3D" describes the code in this repository. "None found" means that a text search of the packages, crates, docs and examples has no hit.
- A game or engine with a link is one that the linked source names. "Common" marks general practice, with no source opened.
- "All paths" means WebGPU, compatibility mode and WebGL2, phones included.
- "State" uses the words of [the AAA rendering guide](aaa-rendering.md#the-state-of-each-technique).
- Costs are judgment unless a figure has a link. Console figures show relative size only. They do not predict browser costs.

## The most valuable gaps

The order weighs what a viewer sees in an outdoor scene against the size of the work. It is a judgment.

| Rank | What the engine lacks | What it would gain |
| --- | --- | --- |
| 1 | Sky visibility in the lit fog | Haze stays dark in alleys and under trees. The probe grid holds the number that the fog needs |
| 2 | A second, coarse probe level | One grid cannot be both fine in a street and wide over an island. A fine level near the camera would also bring some reflections closer to exact rays: in one lane, a car door went from 0.21 to 0.29 with probes 2 m apart, where the exact light is 0.44. It would not cure a door that mirrors a sunlit wall 7.5 m away, because a probe holds four soft numbers ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)) |
| 3 | Ambient light by open direction near the camera | Shade takes blue from the sky side and warmth from the street side. The bitmask of [D-280](decisions/D-280-bitmask-ambient-occlusion.md) can weight the samples |

Three steps need no engine work, and they come first. Give each scene a probe grid with a live bounce. Give its sun soft shadow edges. Then set the sun, the sky and the exposure from real units.

## Bounce light outdoors

"Bounce light" holds three things: sky visibility, bounce from the sky, and bounce from the sun or moon. Sky visibility is how much sky a place sees. A scene needs all three. A hemisphere light gives none of them, because it is as bright in an alley as in the open.

### What the probe grid does

Each probe of the [light probe grid](../docs/concepts/environment.md) stores 12 numbers for the light that its surroundings send back. It also stores one number for how much sky it sees ([D-146](decisions/D-146-light-probe-grid.md)). The shader multiplies the sky share by the live environment, so the sky's part follows the hour.

Without `liveBounce`, the bounce part does not follow the hour. `bakeProbes` then lights each surface that a ray hits with the environment, its visible local lights and the constant emissive radiance of standard materials ([light-probes.ts](../packages/engine/src/scene/light-probes.ts), [D-542](decisions/D-542-lamps-and-lit-windows-in-the-probe-bake.md)). The sky's environment map leaves out the sun's disc, so no sunlight enters the bake. A grid that another tool bakes can hold the sun's bounce, but only for one hour of the day.

### Sky visibility with live bounce

[Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) bakes light by place and changes it by hour, with no new bake:

- Each probe stores how much sky it sees, by direction.
- Each probe also stores "bounced sky visibility": the light that its surroundings send back under a plain white sky.
- The live sky's color multiplies both.
- The sun's or moon's bounce comes from the same stored data, times that light's strength and the cloud shadow. The talk says that in clear weather most bounce light comes from the sun.

The talk names the price. It assumes that an average of sky visibility is a fair stand-in for the sun's shadows, and calls that assumption "rather large".

null3D's `liveBounce` works this way. A bake under a white sky fills the same 12 numbers per probe, and the sky by direction takes four numbers in the place of the two masks, so it needs no new texture. [D-507](decisions/D-507-live-bounce-light.md) holds its errors against exact rays.

The sky's direction was a separate step. [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/probevolumes-skyocclusion.html) stores a direction to the sky per probe as an option, and that would take more texture.

### Which method to use

| Method | Where it helps | Where it fails | State |
| --- | --- | --- | --- |
| Probe grid with live sun and sky bounce | Shaded streets, tree crowns, cliffs, the dark side of a statue | Moving walls, and detail finer than the probe spacing | The main method. Built: `liveBounce` |
| Coarse sky-visibility map of the whole land | Valleys, forest floors and hills far away. [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) stores 32 x 32 probes, 256 m apart, for about 0.22 ms on a PS4 | Detail near the camera | Not in the engine: a scene holds one grid |
| Screen-space bounce ([D-284](decisions/D-284-screen-space-bounce-light.md)) | Color bleed close to the camera | It loses light whose source is off screen, and the engine turns it off when a plain grid is set | Built: the preset sets `bounceRays`. It draws beside a live grid |
| Hemisphere light tinted by hand | Any device, at almost no cost | It cannot tell a street from a field | Built: the fallback only |
| Baked light for several hours of the day | A fixed world. [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) blends 11 hours | Download size | Replaced by the live bounce, which needs one bake |
| Rays traced each frame | Moving walls and lamps | No browser offers ray hardware. A compute shader can walk a ray tree ([three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)), too slowly for every pixel of every frame (judgment) | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). Rays in a compute shader: replaced by the live bounce |

A shipped game confirms that baking is enough at this frame rate. Assassin's Creed Shadows uses baked light in its 60 fps console modes, because full ray-traced light [cost too much there](https://www.ubisoft.com/en-gb/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa). [Ghost of Yōtei](https://blog.playstation.com/?p=411201) improved its baked light first, then added short traced rays on the PS5 Pro.

### Measure the light against a reference

A slow tracer follows light through every bounce in Creek and Island, and shows how much of it the engine draws ([D-560](decisions/D-560-light-reference-for-creek-and-island.md)). Use it before and after a change to the probe grid, a bake or the screen's bounce light. It needs `bun run build`, `bun run samples:fetch` and the dev server.

A computer with no GPU can run it with `--software --preset low`. Its software renderer draws every step slowly, so one spot takes many minutes.

```sh
bun tools/light-reference.ts --list
bun tools/light-reference.ts island lane --mood Morning --out target/light-reference
```

`--out` keeps the figures as JSON. With `--picture 64` it also keeps two small pictures of the view: the engine's, and one whose light comes from the tracer. The engine's picture shows the white cards as bright squares. The head of [light-reference.ts](../tools/light-reference.ts) lists every option.

White cards stand on the walls and the ground of each spot, so each figure is the light itself and not a color. Read a row like this:

- `engine` is the card in the engine's picture, and `traced` is the light that reaches it through every bounce. `ratio` is the first over the second.
- `noise` is the standard error of the tracer's paths. A difference of less than three times that figure says nothing. More `--paths` make it smaller.
- A larger difference can still come from the tracer. The causes are guessed colors, which a line under the card counts, and the limits that the decision record names.
- `direct`, `once`, `twice` and `later` split the traced light by the surfaces that it met on its way. An older baked grid holds one bounce, so there `twice` and `later` show what it cannot give.
- `sky`, `sun`, `lamps` and `glow` split the same light by its source. `sun` is the moon at night. `glow` is every surface that gives off light, such as a lit window. A lamp's own flame counts with the lamp.
- At night a ratio above 1 can come from a lamp with no shadows. The engine lets its light through walls, and the tracer does not.
- A second line gives the three color channels, since a pale wall's bounce changes the color more than the brightness.
- A third line gives the share of the card's light that met a surface whose color is a guess. It also gives the paths that the limit of 64 surfaces cut. Trust `once`, `twice` and `later` less as that share grows.

The last lines say how the tracer knew the colors of all surfaces that the light met. They also name the color of the leaves, and the share of light that a leaf card stops.

Then they count the pixels of leaves that say nothing, because another kind of plant stands behind. They name the kinds that take a mean color or cover for that reason. The lower the shares in "their own color" and "the place beside them", the more the later bounces are an estimate.

## Volumetric lighting

null3D's [volumetric fog](../docs/concepts/environment.md#volumetric-fog) is the method that games use: a grid of fog cells in front of the camera, lit through the shadow maps. Unreal's grid costs [1 ms on a PS4 at High](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-fog-in-unreal-engine). Ghost of Tsushima's costs [about 0.5 ms on a base PS4](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), in a heavy scene with many lamps.

Games add four things to this fog:

1. **Cloud shadows.** Ghost of Yōtei makes a cloud shadow map from the sun's side. Its rays then show in the fog ["even far from the camera"](https://blog.playstation.com/?p=411201). null3D's lit fog reads its cloud shadow map at each cell, so such rays show as far as the fog's grid reaches.
2. **Sky visibility.** Ghost of Tsushima [dims its haze by the probes' average sky visibility](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), so haze does not glow in a dark alley. null3D's fog lacks this.
3. **Local volumes.** [Ghost of Yōtei](https://blog.playstation.com/?p=411201) and [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/local-fog-volumes-in-unreal-engine) place mist where it belongs. null3D's fog takes such boxes as `volumes` ([D-546](decisions/D-546-local-fog-volumes.md)).
4. **A cheap far part.** [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) uses the grid near the camera. Farther out it marches along each view ray, through a terrain shadow map and a cloud shadow map. null3D's fog lacks this.

Use the two scales together. A short grid gives rays between trees and houses. Cloud and terrain shadows give the wide rays over land and sea. One long grid does neither well, because its cells grow with the distance.

## A frame budget to test

A frame at 60 frames a second has 16.7 ms. These targets are judgment for High on a desktop, and no null3D benchmark backs them yet.

| Work | Target |
| --- | --- |
| Probe grid read in the lit shader | 0.3 ms |
| Sun shadows with soft edges | 2.5 ms |
| Ambient occlusion and contact shadows | 1.5 ms |
| Lit fog | 1.0 ms |
| Clouds | 2.0 ms. [Horizon's clouds](https://advances.realtimerendering.com/s2022/SIGGRAPH2022-Advances-NubisEvolved-NoVideos.pdf) take about 2 ms on a PS5, with 1 pixel in 16 drawn each frame |
| Cloud shadow map | 0.2 ms. The one in [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) is a small part of its fog cost |

## Light sources and units

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Real light units and camera exposure | Sun, sky, moon and lamps keep true ratios at every hour | [Frostbite](https://seblagarde.wordpress.com/wp-content/uploads/2015/07/course_notes_moving_frostbite_to_pbr_v32.pdf), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-physical-lighting-units-in-unreal-engine) | Yes: lux, candela, lumen, nits and `ev100` ([lighting](../docs/concepts/lighting.md), [D-60](decisions/D-60-exposure-in-the-lights.md)) | All paths | None | High: lights scaled by hand are hard to balance | Built: `ev100`, and lights in lux and candela. Start from real ratios, then grade |
| Lamp profiles (IES) | A lamp throws its real pattern on a wall | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-ies-light-profiles-in-unreal-engine) | Yes: a picture of every direction on point lights, and a flat one on spot lights ([lights](../docs/api/lights.md#patterns-of-real-lamps)) | All paths | Low: one texture read for each lamp with a pattern | Lamps on walls and along roads | Built: `readLampFile` and a light's `map`. The lit fog does not show the pattern |
| Shaped and moving light | Window frames, leaf shade and water ripples | [Unreal's light functions](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-light-functions-in-unreal-engine) | Partly: still pictures on spot lights, and none on the sun | All paths | Low | High on the sun: soft leaf and cloud shade | Partly: a spot light takes a still picture as its `map`. The sun takes none |
| Area lights | Large soft highlights | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/rectangular-area-lights-in-unreal-engine) | Yes: rectangles and tubes ([D-145](decisions/D-145-area-lights.md)), with no shadows of their own | All paths | Medium | Windows and signs at night | Built: `scene.createRectAreaLight` and `scene.createTubeLight`, for windows and signs. Rough surfaces use the sun's rough diffuse rule, and the diffuse light leaves out the reflected share (D-547) |
| Many lamps in a cluster grid | Hundreds of lamps at a steady cost | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) | Yes: [light_grid.rs](../crates/null3d-render/src/light_grid.rs) | All paths | Low to medium | Towns at night | Built: it needs no setting. Give `castShadows` to the lamps that need it |
| Many shadowed lamps at a fixed cost | Every small lamp casts a shadow | [Unreal's MegaLights](https://dev.epicgames.com/documentation/en-us/unreal-engine/megalights-in-unreal-engine), [HypeHype](https://advances.realtimerendering.com/s2025/content/s2025_stb_lighting_v1.1_notes.pdf) | No: [technique review](technique-review.md#newer-techniques) gives the reason | HypeHype's form fits. MegaLights is built for ray hardware | [+0.66 ms on an Adreno 610](https://advances.realtimerendering.com/s2025/content/s2025_stb_lighting_v1.1_notes.pdf) | Low: few lamps need shadows | Replaced by clustered lamps with a [kept shadow map](decisions/D-61-shadow-tile-redraws.md) each. The fixed-cost form needs a temporal blend, and its best-known form needs ray hardware |
| Glowing surfaces as light | A lit window lights the street | [Unreal's Lumen](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | Yes: constant emissive and local lights in the probe bake | All paths, if baked | None at run time | Towns at night | Built: the probe bake counts constant standard `emissive`, each hit part's material in a multi-part batch, and local point, spot, rectangle and tube lights on its layers, with a visibility ray for every local light (one center ray for an area light) and occlusion of glowing surfaces by the probe's rays ([D-542](decisions/D-542-lamps-and-lit-windows-in-the-probe-bake.md)). Visibility rays treat all bake-layer surfaces as opaque; glass and fixtures must sit on a layer the bake leaves out or on the lamp's far side. The grid's `lampIntensity` dims their light by the hour, and the bake's `emissive` function gives the glow of a custom material. Screen-space bounce carries it further |

## Environment light and probes

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HDRI as light | Objects sit in real light, and metal has something to reflect | [Unreal's sky light](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine) | Yes: HDR and EXR files ([environment](../docs/concepts/environment.md)) | All paths | Low | Product shots and fixed hours | Built: `scene.setEnvironment`. A photo's sun does not move, so a day cycle needs the live sky |
| The live sky as light | Shade turns blue at noon and violet at dusk | [Unreal's real-time capture](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine) | Yes: the map refreshes in steps as the sun moves | All paths | Low | High in every outdoor scene | Built: `scene.setEnvironment(await assets.skyEnvironment())` |
| Clouds that dim the sky's light | An overcast sky gives flat, dim light | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine). [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) fades its baked light as cloud cover grows | Partly: the sky's map draws each cloud layer as a plane ([gaps](gaps.md#gaps-on-the-docs-pages)) | All paths | Low | Cloudy scenes | Partly: the sky's map draws each cloud layer as a plane |
| Reflection probes with box projection | Reflections line up with a street's walls | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/reflections-environment-in-unreal-engine), [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes: up to 8 in a view ([D-149](decisions/D-149-reflection-probes.md)) | All paths | One capture draws the scene six times | Shaded streets and rooms | Built: `scene.createReflectionProbe`, one for each shaded street or room |
| Probes lit again without a new capture | Reflections follow the hour | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf): one probe a frame | No: a probe captures the scene again | WebGPU; more passes on WebGL2 | [0.7 ms on a base PS4](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | A day that passes | Not in the engine. `probe.capture()` draws the scene into the probe again |
| Reflections scaled by local light | Glossy stone in shade stops shining | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) scales its probes by the frame's own irradiance | Yes: a grid with a live bounce dims them by the sky that it sees ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)). Clear coats, and wet or glossy decals, keep the full reflection | All paths | Not measured | High: wet stone and leaves in shade | Built: it comes with `liveBounce` |

## Global illumination

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light maps | The finest baked shade on fixed walls | [id Software's earlier games](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) | Yes, with direction ([D-243](decisions/D-243-baked-light-format.md), [D-258](decisions/D-258-directional-light-maps.md)) | All paths | Low, with a large download | Interiors | Built: `assets.loadLightMap`, for fixed light. A scene whose sun moves takes the probe grid with a live bounce instead |
| Probe volume | Soft light that changes from place to place | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/probevolumes-skyocclusion.html), [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | Yes: one grid for a scene | All paths | 4 texture reads a pixel | High in shade | Built: `bakeProbes` and `scene.setLightProbeGrid` |
| Sky visibility by direction | Light enters a street from its open end | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/probevolumes-skyocclusion.html) | Yes, with `liveBounce`: four numbers per probe | All paths | Low, with no more memory | High | Built: `liveBounce: true` in the bake |
| Later bounces | Light from a pale wall reaches the next wall, so a lane of pale fronts stays light | [Unreal's Lumen](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | Yes: the bake follows eight bounces ([D-565](decisions/D-565-later-bounces-in-the-probe-bake.md)) | All paths | None at run time | High between pale walls | Built: it comes with `albedo` in the bake, and `bounces` sets the count |
| Live bounce from baked data | Sunlit walls warm the shade across the street | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes, with `liveBounce` | All paths | Low | High in sunlit places with shade | Built: `liveBounce: true` in the bake |
| Nested probe grids | Fine near the camera, coarse far away | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf); [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) uses 5 levels of 16 x 16 x 8 | No: a scene holds one grid | All paths | Low | High for wide land with fine places in it | Not in the engine. One grid serves the place that the camera visits most |
| Probes updated by traced rays | Light follows moving walls and lamps | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | None found | WebGPU only, with a ray tree walked in a compute shader | [1.24 ms on a PS5](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf), with ray hardware | Scenes whose walls or lamps move | Not in the engine. The bake runs once, and the bounce follows the sun, the moon and the sky |
| Diffuse light traced per pixel | Fine bounce everywhere | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | None found | Possible in a compute shader, and slow | [7.12 ms on a PS5](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf), without overlapped passes | Low | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). Rays in a compute shader: replaced by the probe grid with a live bounce |
| Lumen | Fully live light | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | No: on the [watch list](technique-review.md#newer-techniques) | Its software form could run on desktop WebGPU | [4 ms at 1080p for 60 fps on consoles](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-performance-guide-for-unreal-engine) | Low | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). Its software form: replaced by the probe grid with a live bounce |
| Surfels | Live bounce kept on the surfaces | EA's [Skate](https://advances.realtimerendering.com/s2024/content/EA-GIBS2/Apers_Advances-s2024_Shipping-Dynamic-GI.pdf) | No: on the watch list | Possible with rays in a compute shader. The published form uses ray hardware | [About 3.2 ms on an Xbox Series X before tuning](https://advances.realtimerendering.com/s2024/content/EA-GIBS2/Apers_Advances-s2024_Shipping-Dynamic-GI.pdf) | Low | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). With compute rays: replaced by the probe grid with a live bounce |
| Radiance cascades | Near detail with little noise | Research: [split radiance cascades](https://arxiv.org/abs/2607.20384) | No: on the watch list | A screen-space form is possible | High in 3D | Low | Replaced by the probe grid with a live bounce, and screen-space bounce near the camera. No shipped 3D game was found |
| Voxel and distance-field light | Blurry live bounce | [Godot's SDFGI](https://docs.godotengine.org/en/stable/tutorials/3d/global_illumination/using_sdfgi.html) | No: on the watch list | Desktop WebGPU | High | Low | Replaced by the probe grid with a live bounce. Godot's version ignores moving blockers |

### Ray tracing in browsers

No browser ships hardware ray tracing. The WebGPU group has two open proposals: [acceleration structures](https://github.com/gpuweb/gpuweb/pull/11054) and [ray queries in shaders](https://github.com/gpuweb/gpuweb/pull/11056). [Khronos's slides](https://www.khronos.org/assets/uploads/developers/presentations/WebGL%2BWebGPU_-_SIGGRAPH_Jul26.pdf) call bindless resources a "prerequisite for raytracing", and say that the group will not look at it "very soon".

A compute shader can walk a ray tree with no hardware support. That suits a bake or a slow update, not every pixel of every frame.

## Sun and lamp shadows

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cascades | Sharp shadows near, coarser ones far | [Cyberpunk 2077](https://history.siggraph.org/wp-content/uploads/2022/06/2021-Talks-Dybisz_Shadows-Optimizations-in-Cyberpunk-2077.pdf) | Yes: 2 to 4, with blended edges ([shadows](../docs/concepts/shadows.md)) | All paths | Medium | High | Built: `shadow: { cascades: 3 }` or more |
| A distant shadow map | Far hills and houses keep their shadows | [Cyberpunk 2077](https://history.siggraph.org/wp-content/uploads/2022/06/2021-Talks-Dybisz_Shadows-Optimizations-in-Cyberpunk-2077.pdf): 4 more levels, refreshed every few seconds, the last over the whole map | Partly: far cascades skip frames, and the terrain's height map shades past the last one ([D-545](decisions/D-545-height-map-far-sun-shadows.md)). Houses and trees cast no shadow there | All paths | Low | High: hills, coasts and long views | Partly: far hills shade the land from the height map. For far houses and trees, raise the shadow `distance` |
| Terrain shadows from the height map | Hills shade valleys and haze at a low sun | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Yes: past the last cascade, on the land and in the lit fog ([D-545](decisions/D-545-height-map-far-sun-shadows.md)) | All paths | Low | High at sunset | Built: a terrain gives its height map by itself, and `scene.setHeightMap` gives another ground |
| Kept shadow maps | The same picture for less work | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/Shadows-in-HDRP.html), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine) | Lamps: yes ([D-61](decisions/D-61-shadow-tile-redraws.md)). Sun: yes, on WebGPU ([D-282](decisions/D-282-static-shadow-cache.md)) | WebGPU first | Saves 0.576 ms of an 8.19 ms frame in Creek at Medium, by D-282's estimate | Makes room for other techniques | Partly: lamps keep their shadow maps with no setting, the far sun cascades skip frames, and the sun keeps its still casters |
| Virtual shadow maps | Fine shadows at every distance | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine): 16k maps in small pages | None found | Possible with a page table and a pool of pages in shaders ([a three.js form](https://github.com/bhouston/three.js/pull/375)) | High | Low | Replaced by cascades in a browser. The form on [sparse textures](aaa-rendering.md#what-a-native-build-can-add) is native only |
| Edges that soften with distance | Sharp at a post's foot, soft at its top | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/HDRP-Asset.html), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine) | Yes: the sun ([D-508](decisions/D-508-soft-sun-shadows.md)), and spot and point lights ([D-536](decisions/D-536-soft-lamp-shadows.md)) | All paths; a fixed blur on Low | Medium | High | Built: `shadow: { angularSize }` on the sun and on spot and point lights |
| Contact shadows | A dark line where a stone meets the ground | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/contact-shadows-in-unreal-engine) | Yes: for the sun ([D-135](decisions/D-135-contact-shadows.md)) | High and Ultra, and Medium on WebGL2 | Low | High | Built: `shadow: { contactDistance }` on the sun |
| Distance-field shadows | Soft shadows far past the cascades | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/distance-field-soft-shadows-in-unreal-engine): to 1.2 km in its example | No ([technique review](technique-review.md#newer-techniques)) | Desktop WebGPU | Medium, and a field for each mesh | Medium | Replaced by cascades with a longer shadow `distance`, which need no field for each mesh |
| Capsule shadows | A soft dark patch under a person in shade | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/capsule-shadows-overview-in-unreal-engine) | Yes: [D-534](decisions/D-534-capsule-shadows.md) | All paths | Low: the pixels inside each capsule's reach, at half size | People in shade | Built: `scene.setCapsuleShadows` and `scene.setCapsuleShadowStrength` |
| Tinted shadows | Light through colored glass or thin cloth takes its color | Common | Yes, in the sun's cascades and the lamps' tiles ([D-548](decisions/D-548-tinted-shadows.md)) | All paths, with a second target | Medium | Low | Built: `shadowTransmission` on a standard material's color, with the volume's attenuation. The tint map shares the opaque copy's unit, so screen-space reflections turn off while a material casts a tint, and transparent, transmission and parallax receivers keep gray shadows |
| Hair shadows | Hair has depth | [Indiana Jones and the Great Circle](https://advances.realtimerendering.com/s2025/index.html) draws strand hair at 60 fps | No: the engine has no hair | Desktop WebGPU | High | People close to the camera | Not in the engine. Cut-out hair cards cast shadows from the shadow maps |
| One finer shadow for a hero object | The main subject gets crisp shadows | Common | Yes ([D-219](decisions/D-219-hero-shadow.md)) | All paths | Low | High for a statue, a car or a character | Built: `sun.setShadow({ hero: mesh })` |

## Ambient occlusion

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Horizon occlusion | Dark creases and corners | [Activision](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Yes: on High and Ultra | High and above | [0.5 ms on a PS4](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) at 1080p, half size | High | Built: `post.set({ ao: { radius, intensity } })` |
| Visibility bitmask | No dark halos behind thin posts and leaves | [Its paper](https://arxiv.org/pdf/2301.11376) | Yes: each depth sample is a slab as deep as `thickness` ([D-518](decisions/D-518-cleaner-shade-behind-thin-things.md)) | All paths | 1.4 ms more than horizon occlusion alone for S6 at High on a Mac's GPU, by D-518 | High for thin plants and posts | Built: `post.set({ ao: { thickness } })`, 0.1 m by default |
| Ambient light by open direction | Shade takes its color from the open side | [The bitmask paper](https://arxiv.org/pdf/2301.11376) weights several directions, and finds it better than one bent normal | None found on screen. A custom surface can name its own sky normal ([D-304](decisions/D-304-sky-normal-and-occlusion-once.md)) | All paths; it needs a place in the shared screen texture | Low to medium | High: it shapes flat shade | Partly: a probe grid gives each place its open side, and a custom surface can name its own sky normal. On screen, occlusion has no direction |
| Occlusion of reflections | Glossy things stop shining in corners | [Activision's cone method](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Partly: a formula from occlusion, angle and roughness, in [lighting.wgsl](../crates/null3d-shaders/wgsl/lib/lighting.wgsl) | All paths | Low | Medium | Built: the formula needs no setting, and `liveBounce` dims reflections by the sky that a place sees |
| Large-scale occlusion | Forest floors, streets and valleys go darker than open ground | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-distance-field-ambient-occlusion-in-unreal-engine), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Yes, through a probe grid. Occlusion in screen space reaches about its `radius` | All paths, if baked | Low | High | Built: the probe grid with `liveBounce` |

## Reflections

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Screen-space reflections | Water and wet stone mirror what is in view | [Far Cry 5](https://advances.realtimerendering.com/s2018/The%20Challenges%20of%20Rendering%20an%20Open%20World%20in%20Far%20Cry%205%20%28With%20Notes%29.pdf), for sloped rivers | Yes: from Medium up ([D-134](decisions/D-134-screen-space-reflections.md)) | Float targets | Low to medium | Medium | Built: `post.set({ ssr: { maxDistance, thickness } })` |
| Planar reflections | A still pool is a true mirror | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Yes ([D-120](decisions/D-120-planar-reflections.md)) | All paths | Draws the scene twice | Still pools and mirrors | Built: `render.addPass({ kind: 'reflection' })`. The water makes its own, which `reflectionEvery`, `reflectionScale` and `layers` control. Draw fewer objects in the mirror |
| Height-map reflections | Far hills show in the sea when they are off screen | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Low | Bays with hills round them | Not in the engine. A reflection pass draws the hills |
| A chain of fallbacks | No hole where one method fails | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx): screen, probe, mirror and height map | Partly: mirror or screen, then probe, then sky | All paths | Low | High | Built: it needs no setting. It has no height map |
| Traced reflections | True reflections on rough things | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf): only on PC and in the PS5 Pro's 30 fps mode | None found | Possible with rays in a compute shader. No ray hardware support | High | Low | Native only for [ray hardware](aaa-rendering.md#what-a-native-build-can-add). Rays in a compute shader: replaced by mirrors, screen-space reflections and probes |

## Fog and haze

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Height fog in two layers | Ground mist under wide haze | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/exponential-height-fog-in-unreal-engine) | Partly: one layer | All paths | Very low | High for mist over valleys | Partly: `scene.setFog` takes one layer |
| Fog colored by the sky behind it | Far land and sea melt into the sky | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/exponential-height-fog-in-unreal-engine) takes a cube map | Yes, from the atmosphere's air ([D-541](decisions/D-541-fog-sky-color-and-cloud-rays.md)) | All paths | Low | High where the sea meets the sky | Built: a fog without a `color` takes the sky model's color by direction under an atmosphere background; a fog with a `color` keeps it |
| Lit fog cells | Rays between trees, and glowing lamps | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-fog-in-unreal-engine), [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes: from Medium up ([fog_volume.rs](../crates/null3d-render/src/fog_volume.rs)) | All paths; off on Low | Low to medium | High | Built: `scene.setFog({ volumetric: { intensity, anisotropy, distance } })` |
| Cloud and terrain shadows in fog | Wide rays over sea and hills | [Ghost of Yōtei](https://blog.playstation.com/?p=411201), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Yes: the cloud shadow map ([D-541](decisions/D-541-fog-sky-color-and-cloud-rays.md)) and the terrain's height map ([D-545](decisions/D-545-height-map-far-sun-shadows.md)) at each fog cell | All paths | Low | High | Built: with `scene.setCloudShadows`, each fog cell reads the cloud shadow map where its rays reach, so rays between clouds show in the lit fog. They fade to the mean past the map, and the far haze takes the shade at the grid's edge. The land shades the fog through the sun's cascades and, past them, through the height map |
| Sky visibility in fog | Haze stays dark in alleys and under trees | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | None found | All paths | Low | High | Not in the engine. The fog takes one sky light everywhere |
| Local fog volumes | Mist in one hollow | [Ghost of Yōtei](https://blog.playstation.com/?p=411201); [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/local-fog-volumes-in-unreal-engine) draws a soft sphere, on phones too | Yes, boxes ([D-546](decisions/D-546-local-fog-volumes.md)) | WebGPU and WebGL2 where volumetric fog draws; off on Low | Low | High for hollows and the feet of waterfalls | Built: `scene.setFog({ volumetric, volumes: [{ center, size, density, color, softness, noise, drift }] })` |
| Particles lit like the fog | Mist sprites match the air around them | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes, with the same phase as the fog | All paths | Low | Spray and mist | Built: `lit: true` with `roundness: 0` in `createParticles` |
| Rays as a screen effect | Cheap streaks from a visible sun | Common in older games | None found | All paths | Low | Low | Replaced by volumetric fog. A screen effect loses its rays when the sun leaves the view |

## Sky, night and weather

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Physical sky | True blue, red sunsets and twilight | [Unreal and Fortnite](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | Yes ([D-143](decisions/D-143-physical-sky.md)) | All paths; a simpler sky on Low | [About 1 ms on an iPhone 6s](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | High | Built: `scene.setBackground({ atmosphere })` |
| Air that turns far hills blue | Distance and size | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-atmosphere-component-in-unreal-engine) | Yes: an exact formula with no shadows in it | All paths | Low | High for wide land and sea | Built: `aerialPerspective` in the atmosphere. Raise it for a small island |
| Mountain shadows in the air | Dark wedges in evening haze | [Described with the sky model](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | Partly: in the lit fog, from the height map ([D-545](decisions/D-545-height-map-far-sun-shadows.md)). The sky takes no shade | All paths | Low to medium | Medium | Partly: `volumetric` fog reads the terrain's height map. The physical sky and the haze past the fog's grid take no shade from hills |
| Marched clouds | Deep clouds that change | [Horizon Forbidden West](https://advances.realtimerendering.com/s2022/SIGGRAPH2022-Advances-NubisEvolved-NoVideos.pdf) | Yes: in layers, on High and Ultra with WebGPU ([D-468](decisions/D-468-layered-clouds.md)) | [takram's clouds](https://github.com/takram-design-engineering/three-geospatial/tree/main/packages/clouds) run in WebGL at 60 fps on an M4 iPad Pro | About 2 ms on a PS5 | High | Built: `clouds` in the atmosphere, with `cloudSteps` from the preset |
| Cloud shadow map | Patches of sun and shade move over land and sea | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-cloud-component-in-unreal-engine), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx), [Ghost of Yōtei](https://blog.playstation.com/?p=411201), and [takram](https://github.com/takram-design-engineering/three-geospatial/tree/main/packages/clouds) in a browser | Yes: [cloud_shadow.rs](../crates/null3d-render/src/cloud_shadow.rs) ([D-513](decisions/D-513-cloud-shadows.md)) | All paths: one small texture | Low | High for wide land and sea | Built: `scene.setCloudShadows`, off by default. It shades all that the sun lights. It shades no bounce light, and no ground under a sun lower than 5 degrees |
| Clouds in front of hills | A peak wears a cloud | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | Partly: Creek's cloud sea is code of its own | All paths | Low | Medium | Partly: marched clouds draw in the sky, behind the scene. A cloud sea in front needs code of its own |
| One hour that drives everything | Sun, sky, fog and exposure agree | [Far Cry 5](https://advances.realtimerendering.com/s2018/The%20Challenges%20of%20Rendering%20an%20Open%20World%20in%20Far%20Cry%205%20%28With%20Notes%29.pdf) blends baked light by hour | Yes: `timeOfDay` | All paths | None | High | Built: `timeOfDay(hours)` |
| Moon and stars | A dark sky with real light | [A night sky model](https://graphics.stanford.edu/~henrik/papers/nightsky/nightsky.pdf) | Yes: a moon with phases, and stars | All paths | Low | Medium | Built: `moonPosition`, `moonIntensity`, `stars` and `starMap` in the atmosphere ([D-520](decisions/D-520-star-map.md)) |
| Aurora | Moving curtains of light | [Research](https://www.cs.uaf.edu/~olawlor/papers/2010/aurora/lawlor_aurora_2010.pdf): 20 to 80 fps on old desktop GPUs | Yes: an [example](../examples/aurora) on the sky-layer hook ([D-242](decisions/D-242-sky-layers.md)) | All paths | Low to medium | Northern nights | Built: copy the [example](../examples/aurora), which uses `scene.setSkyLayer` |
| Rainbow | A soft arc in rain or spray | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Very low | Waterfalls and showers | Not in the engine. `scene.setSkyLayer` can draw an arc in the sky |
| Rain | Streaks, rings and dark ground | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) | Partly: an [example](../examples/rain) | All paths | Low | Rainy scenes | Partly: copy the weather add-on for streaks and wet ground, and set `rain` on the water for rings |
| Dry ground under roofs | Rain and snow stay out of doorways | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6)'s wetness shadow map; [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | None found | All paths | Low: one depth map from above | Rain and snow in towns | Not in the engine. Keep emitters and wet ground out of covered places by hand |
| Lightning | Clouds, fog and land flash together | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) places strikes as point lights | Partly: a drawn bolt in the sound example | All paths | Low | Low | Partly: the sound example draws a bolt. No flash lights the clouds, the fog and the land together |
| Snow with tracks | Deep prints that stay | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | None found for tracks | WebGPU, and WebGL2 through a texture | Medium | Snow and sand | The [ground marks add-on](../examples/addons/ground-marks/README.md) |
| Weather as one control | Fog, cloud, wetness and light change together | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) | Partly: a helper of the examples, [stage.ts](../examples/lib/stage.ts) | All paths | None | Medium | Practice: one helper sets fog, cloud, wetness and light together, as [stage.ts](../examples/lib/stage.ts) does |

## How sure the facts are

- No figure in this guide is measured in null3D, except those that a decision record gives.
- [D-507](decisions/D-507-live-bounce-light.md) measures the gain from the sun's bounce against exact rays: large in Creek. In Island, with the town's own colors, the average error rose a little, and the color of the shade came closer.
- Under Creek's thick cloud the sun is weak, so most of its gain may come from the sky's part.
- Ghost of Tsushima stores sky visibility in 9 numbers. null3D's grid format holds 4 for each color, so its light has softer direction.
- The download size of a grid for a whole island is not worked out.
- The bitmask paper, the clouds talk and the sky paper measure desktop or console GPUs. None gives a browser figure for null3D's paths.
- The sources for split radiance cascades and for the Indiana Jones hair are abstracts.
