# Light, shadow, sky and air

This guide compares null3D with large games in light, shadow, reflections, fog, sky and weather. It says what each technique does for the eye, who ships it, what it needs in a browser and whether null3D should build it. It also says how to light an outdoor scene at 60 frames a second.

null3D has most of the parts: clustered lights, stable cascades, contact shadows, a light probe grid, lit fog, a physical sky and layered clouds. The largest gap is how these parts work together.

The probe grid's bounce follows the sun with the bake's `liveBounce` option ([D-507](decisions/D-507-live-bounce-light.md)). Clouds shade nothing. The lit fog knows neither the clouds nor how much sky a place sees.

The [technique review](technique-review.md) and the [gaps guide](gaps.md) already cover some of this ground. This guide links to them for these topics:

- The environment lookup, the occlusion method on phones and AO's denoise: [Open changes](technique-review.md#open-changes).
- Bounce light, clusters and shadows in three.js: [What three.js has](technique-review.md#what-threejs-has).
- The path-traced bake, distance-field shadows and the methods that are not planned: [Planned techniques](technique-review.md#planned-techniques).
- Which inputs share a texture: [WebGL2 texture units](technique-review.md#webgl2-texture-units).
- The limits of layered clouds: [Gaps on the docs pages](gaps.md#gaps-on-the-docs-pages).

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## How to read the tables

- "In null3D" describes the code in this repository. "None found" means that a text search of the packages, crates, docs and examples has no hit.
- A game or engine with a link is one that the linked source names. "Common" marks general practice, with no source opened.
- "All paths" means WebGPU, compatibility mode and WebGL2, phones included.
- Costs are judgment unless a figure has a link. Console figures show relative size only. They do not predict browser costs.

## The most valuable gaps

The order weighs what a viewer sees in the two showcase demos, Creek and Island, against the work.

| Rank | Gap | Why it matters | First step |
| --- | --- | --- | --- |
| 1 | Live sun and moon bounce in the probe grid | By day, sunlit ground and walls are the main source of light in shade. Without it, cliffs, tree crowns and streets go nearly black | Built as an option of the bake ([D-507](decisions/D-507-live-bounce-light.md)). Turn it on in each demo |
| 2 | A cloud shadow map | Moving patches of sun and shade show a landscape's size. Ground, water, plants and fog would all read it | One small texture, drawn from the sun's side |
| 3 | Cloud shadows and sky visibility in the lit fog | They make wide rays under clouds, and keep haze dark in alleys and under trees | Read the cloud map and the probe grid in the fog's light step |
| 4 | A second, coarse probe level | One grid cannot be both fine in a street and wide over an island | Two levels in the one shared 3D texture. A fine level near the camera would also bring some reflections closer to exact rays: in Island's lane, a car door went from 0.21 to 0.29 with probes 2 m apart, where the exact light is 0.44. It would not cure a door that mirrors a sunlit wall 7.5 m away, because a probe holds four soft numbers ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)) |
| 5 | Local fog volumes and uneven fog | Mist lies in one hollow or at a waterfall's foot, not everywhere | A soft sphere of fog with an exact formula |
| 6 | Reflections dimmed by local sky visibility | Wet stone in a dark alley shines as if under open sky | Built for a grid with a live bounce ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)). Look at each demo's glass and wet stone |
| 7 | Shadows past the cascades | Far hills look flat, and valleys stay lit at sunset | A coarse map of the whole land, redrawn a little each frame |
| 8 | Fog that takes the sky's color by direction | One fog color leaves a hard line where the sea meets the sky | Read the blurred environment map along the view |
| 9 | Ambient light by open direction near the camera | Shade takes blue from the sky side and warmth from the street side | Weight ambient samples by the bitmask that [D-280](decisions/D-280-bitmask-ambient-occlusion.md) chose |
| 10 | Lamps and lit windows in the probe bake | At night, a lit window should light the street | Let the bake read lights and emissive surfaces |

Two steps need no more engine work, and they come first. Give each demo a probe grid with a live bounce. Then set the sun, the sky and the exposure from real units.

## Bounce light outdoors

"Bounce light" holds three things: sky visibility, bounce from the sky, and bounce from the sun or moon. Sky visibility is how much sky a place sees. A scene needs all three. A hemisphere light gives none of them, because it is as bright in an alley as in the open.

### What the probe grid does

Each probe of the [light probe grid](../docs/concepts/environment.md) stores 12 numbers for the light that its surroundings send back. It also stores one number for how much sky it sees ([D-146](decisions/D-146-light-probe-grid.md)). The shader multiplies the sky share by the live environment, so the sky's part follows the hour.

Without `liveBounce`, the bounce part does not follow the hour. `bakeProbes` then lights each surface that a ray hits with the environment only ([light-probes.ts](../packages/engine/src/scene/light-probes.ts)). The sky's environment map leaves out the sun's disc, so no sunlight enters the bake. A grid that another tool bakes can hold the sun's bounce, but only for one hour of the day.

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

| Method | Where it helps | Where it fails | Verdict |
| --- | --- | --- | --- |
| Probe grid with live sun and sky bounce | Shaded streets, tree crowns, cliffs, the dark side of a statue | Moving walls, and detail finer than the probe spacing | The main method |
| Coarse sky-visibility map of the whole land | Valleys, forest floors and hills far away. [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) stores 32 x 32 probes, 256 m apart, for about 0.22 ms on a PS4 | Detail near the camera | Add it as the grid's outer level |
| Screen-space bounce ([D-284](decisions/D-284-screen-space-bounce-light.md)) | Color bleed close to the camera | It loses light whose source is off screen, and the engine turns it off when a plain grid is set | Keep it for close detail, beside a live grid |
| Hemisphere light tinted by hand | Any device, at almost no cost | It cannot tell a street from a field | The fallback only |
| Baked light for several hours of the day | A fixed world. [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) blends 11 hours | Download size | Leave out: the model above needs one bake |
| Rays traced each frame | Moving walls and lamps | No browser has ray hardware support | Leave out |

A shipped game confirms that baking is enough at this frame rate. Assassin's Creed Shadows uses baked light in its 60 fps console modes, because full ray-traced light [cost too much there](https://www.ubisoft.com/en-gb/game/assassins-creed/news/4XbPPtFyQEtIMWrA9xVDmZ/assassins-creed-shadows-tech-qa). [Ghost of Yōtei](https://blog.playstation.com/?p=411201) improved its baked light first, then added short traced rays on the PS5 Pro.

## Volumetric lighting

null3D's [volumetric fog](../docs/concepts/environment.md#volumetric-fog) is the method that games use: a grid of fog cells in front of the camera, lit through the shadow maps. Unreal's grid costs [1 ms on a PS4 at High](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-fog-in-unreal-engine). Ghost of Tsushima's costs [about 0.5 ms on a base PS4](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), in a heavy scene with many lamps.

Games add four things that null3D's fog lacks:

1. **Cloud shadows.** Ghost of Yōtei makes a cloud shadow map from the sun's side. Its rays then show in the fog ["even far from the camera"](https://blog.playstation.com/?p=411201).
2. **Sky visibility.** Ghost of Tsushima [dims its haze by the probes' average sky visibility](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), so haze does not glow in a dark alley.
3. **Local volumes.** [Ghost of Yōtei](https://blog.playstation.com/?p=411201) and [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/local-fog-volumes-in-unreal-engine) place mist where it belongs.
4. **A cheap far part.** [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) uses the grid near the camera. Farther out it marches along each view ray, through a terrain shadow map and a cloud shadow map.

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

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Real light units and camera exposure | Sun, sky, moon and lamps keep true ratios at every hour | [Frostbite](https://seblagarde.wordpress.com/wp-content/uploads/2015/07/course_notes_moving_frostbite_to_pbr_v32.pdf), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-physical-lighting-units-in-unreal-engine) | Yes: lux, candela, lumen, nits and `ev100` ([lighting](../docs/concepts/lighting.md), [D-60](decisions/D-60-exposure-in-the-lights.md)). Both demos scale the lights by hand instead | All paths | None | High: hand scales make light hard to balance | Add to the look guide: start from real ratios, then grade |
| Lamp profiles (IES) | A lamp throws its real pattern on a wall | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-ies-light-profiles-in-unreal-engine) | None found. A spot light's `map` can hold such a picture ([lights](../docs/api/lights.md)) | All paths | Low | Island's lamps, Creek's lanterns | Optional: turn a profile into a spot light picture |
| Shaped and moving light | Window frames, leaf shade and water ripples | [Unreal's light functions](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-light-functions-in-unreal-engine) | Partly: still pictures on spot lights, and none on the sun | All paths | Low | High on the sun: soft leaf and cloud shade | Build in the engine: a sun mask is a first step to cloud shadows |
| Area lights | Large soft highlights | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/rectangular-area-lights-in-unreal-engine) | Yes: rectangles and tubes ([D-145](decisions/D-145-area-lights.md)), with no shadows of their own | All paths | Medium | Island at night | Add to the look guide: for windows and signs |
| Many lamps in a cluster grid | Hundreds of lamps at a steady cost | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) | Yes: [light_grid.rs](../crates/null3d-render/src/light_grid.rs) | All paths | Low to medium | Island at night | Add to the look guide: give few lamps shadows |
| Many shadowed lamps at a fixed cost | Every small lamp casts a shadow | [Unreal's MegaLights](https://dev.epicgames.com/documentation/en-us/unreal-engine/megalights-in-unreal-engine), [HypeHype](https://advances.realtimerendering.com/s2025/content/s2025_stb_lighting_v1.1_notes.pdf) | No: [Planned techniques](technique-review.md#planned-techniques) gives the reason | HypeHype's form fits. MegaLights is built for ray hardware | [+0.66 ms on an Adreno 610](https://advances.realtimerendering.com/s2025/content/s2025_stb_lighting_v1.1_notes.pdf) | Low: few lamps need shadows | Leave out: its noise needs a temporal blend |
| Glowing surfaces as light | A lit window lights the street | [Unreal's Lumen](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | Partly: glow, and screen-space bounce. The probe bake counts no lamps | All paths, if baked | None at run time | Island at night | Build in the engine: gap 10 |

## Environment light and probes

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HDRI as light | Objects sit in real light, and metal has something to reflect | [Unreal's sky light](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine) | Yes: HDR and EXR files ([environment](../docs/concepts/environment.md)) | All paths | Low | Product shots and fixed hours | Add to the look guide: a photo's sun does not move, so a day cycle needs the live sky |
| The live sky as light | Shade turns blue at noon and violet at dusk | [Unreal's real-time capture](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine) | Yes: the map refreshes in steps as the sun moves | All paths | Low | High for both demos | Keep |
| Clouds that dim the sky's light | An overcast sky gives flat, dim light | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-lights-in-unreal-engine). [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) fades its baked light as cloud cover grows | Partly: the sky's map draws each cloud layer as a plane ([gaps](gaps.md#gaps-on-the-docs-pages)) | All paths | Low | Creek, which stands among clouds | Optional: compare the map's brightness with the drawn clouds first |
| Reflection probes with box projection | Reflections line up with a street's walls | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/reflections-environment-in-unreal-engine), [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes: up to 8 in a view ([D-149](decisions/D-149-reflection-probes.md)) | All paths | One capture draws the scene six times | Island's shaded streets | Add to the look guide: one probe for each shaded street |
| Probes lit again without a new capture | Reflections follow the hour | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf): one probe a frame | No: a probe captures the scene again | WebGPU; more passes on WebGL2 | [0.7 ms on a base PS4](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Island's day cycle | Optional: try the scale in the next row first |
| Reflections scaled by local light | Glossy stone in shade stops shining | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) scales its probes by the frame's own irradiance | Partly: a grid with a live bounce dims them by the sky that it sees ([D-512](decisions/D-512-reflections-dimmed-by-the-grid.md)) | All paths | Not measured | High: wet stone and leaves in shade | Turn it on with the live bounce |

## Global illumination

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light maps | The finest baked shade on fixed walls | [id Software's earlier games](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf) | Yes, with direction ([D-243](decisions/D-243-baked-light-format.md), [D-258](decisions/D-258-directional-light-maps.md)) | All paths | Low, with a large download | Interiors | Leave out of the demos: a moving sun makes them wrong |
| Probe volume | Soft light that changes from place to place | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/probevolumes-skyocclusion.html), [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | Yes: one grid, and neither demo uses it | All paths | 4 texture reads a pixel | High for both demos | Use it now |
| Sky visibility by direction | Light enters a street from its open end | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf), [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/probevolumes-skyocclusion.html) | Yes, with `liveBounce`: four numbers per probe | All paths | Low, with no more memory | High | Use it now |
| Live bounce from baked data | Sunlit walls warm the shade across the street | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes, with `liveBounce` | All paths | Low | High for Creek; in Island, the color of the shade | Use it now |
| Nested probe grids | Fine near the camera, coarse far away | [DOOM: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf); [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) uses 5 levels of 16 x 16 x 8 | No: a scene holds one grid | All paths | Low | High for Island | Build in the engine: two levels |
| Probes updated by traced rays | Light follows moving walls and lamps | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | None found | WebGPU only, with a ray tree walked in a compute shader | [1.24 ms on a PS5](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf), with ray hardware | Low: both demos stand still | Optional: a slow update of the same grid |
| Diffuse light traced per pixel | Fine bounce everywhere | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf) | None found | Not practical | [7.12 ms on a PS5](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf), without overlapped passes | Low | Leave out: no ray hardware support |
| Lumen | Fully live light | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine) | No: on the [watch list](technique-review.md#planned-techniques) | Desktop WebGPU at best | [4 ms at 1080p for 60 fps on consoles](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-performance-guide-for-unreal-engine) | Low | Leave out: it keeps a second copy of the scene |
| Surfels | Live bounce kept on the surfaces | EA's [Skate](https://advances.realtimerendering.com/s2024/content/EA-GIBS2/Apers_Advances-s2024_Shipping-Dynamic-GI.pdf) | No: on the watch list | Needs ray hardware | [About 3.2 ms on an Xbox Series X before tuning](https://advances.realtimerendering.com/s2024/content/EA-GIBS2/Apers_Advances-s2024_Shipping-Dynamic-GI.pdf) | Low | Leave out |
| Radiance cascades | Near detail with little noise | Research: [split radiance cascades](https://arxiv.org/abs/2607.20384) | No: on the watch list | A screen-space form is possible | High in 3D | Low | Leave out: no shipped 3D game was found |
| Voxel and distance-field light | Blurry live bounce | [Godot's SDFGI](https://docs.godotengine.org/en/stable/tutorials/3d/global_illumination/using_sdfgi.html) | No: on the watch list | Desktop WebGPU | High | Low | Leave out: Godot's version ignores moving blockers |

### Ray tracing in browsers

No browser ships ray tracing. The WebGPU group has two open proposals: [acceleration structures](https://github.com/gpuweb/gpuweb/pull/11054) and [ray queries in shaders](https://github.com/gpuweb/gpuweb/pull/11056). [Khronos's slides](https://www.khronos.org/assets/uploads/developers/presentations/WebGL%2BWebGPU_-_SIGGRAPH_Jul26.pdf) call bindless resources a "prerequisite for raytracing", and say that the group will not look at it "very soon".

A compute shader can walk a ray tree with no hardware support. That suits a bake or a slow update, not every pixel of every frame.

## Sun and lamp shadows

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cascades | Sharp shadows near, coarser ones far | [Cyberpunk 2077](https://history.siggraph.org/wp-content/uploads/2022/06/2021-Talks-Dybisz_Shadows-Optimizations-in-Cyberpunk-2077.pdf) | Yes: 2 to 4, with blended edges ([shadows](../docs/concepts/shadows.md)) | All paths | Medium | High | Add to the look guide: at least 3 on High |
| A distant shadow map | Far hills and houses keep their shadows | [Cyberpunk 2077](https://history.siggraph.org/wp-content/uploads/2022/06/2021-Talks-Dybisz_Shadows-Optimizations-in-Cyberpunk-2077.pdf): 4 more levels, refreshed every few seconds, the last over the whole map | Partly: far cascades skip frames, and nothing shades past the last one | All paths | Low | High: Island's shadows end at 600 m | Build in the engine: gap 7 |
| Terrain shadows from the height map | Hills shade valleys and haze at a low sun | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Low | High at sunset | Build in the engine: the fog can read the same map |
| Kept shadow maps | The same picture for less work | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/Shadows-in-HDRP.html), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine) | Lamps: yes ([D-61](decisions/D-61-shadow-tile-redraws.md)). Sun: decided, not built ([D-282](decisions/D-282-static-shadow-cache.md)) | WebGPU first | Saves 0.576 ms of an 8.19 ms frame in Creek at Medium, by D-282's estimate | Pays for other items | Build in the engine: the ruling exists |
| Virtual shadow maps | Fine shadows at every distance | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine): 16k maps in small pages | None found | Hard: it needs the GPU to ask for its own pages | High | Low | Leave out: a moving light [redraws all its pages](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine) |
| Edges that soften with distance | Sharp at a post's foot, soft at its top | [Unity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/HDRP-Asset.html), [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine) | No: spot, point and sun lights use a fixed blur | All paths; a fixed blur on Low | Medium | High | Build in the engine: the sun first |
| Contact shadows | A dark line where a stone meets the ground | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/contact-shadows-in-unreal-engine) | Yes: for the sun ([D-135](decisions/D-135-contact-shadows.md)) | High and Ultra, and Medium on WebGL2 | Low | High | Keep them on in the demos |
| Distance-field shadows | Soft shadows far past the cascades | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/distance-field-soft-shadows-in-unreal-engine): to 1.2 km in its example | No: set for after 1.0 ([Planned techniques](technique-review.md#planned-techniques)) | Desktop WebGPU | Medium, and a field for each mesh | Medium | Leave out for now: the distant map is cheaper |
| Capsule shadows | A soft dark patch under a person in shade | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/capsule-shadows-overview-in-unreal-engine) | None found | All paths | Low | Island's walkers in shaded streets | Optional: a few capsules for each near person |
| Tinted shadows | Light through colored glass or thin cloth takes its color | Common | None found. Leaves pass light through themselves ([D-153](decisions/D-153-subsurface-and-translucency.md)) | All paths, with a second target | Medium | Low | Leave out: neither demo shows such glass |
| Hair shadows | Hair has depth | [Indiana Jones and the Great Circle](https://advances.realtimerendering.com/s2025/index.html) draws strand hair at 60 fps | No: hair is a later content pack | Desktop WebGPU | High | None: no close people | Leave out |
| One finer shadow for a hero object | The main subject gets crisp shadows | Common | Yes ([D-219](decisions/D-219-hero-shadow.md)) | All paths | Low | High for Creek's statue | Use it on the statue |

## Ambient occlusion

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Horizon occlusion (GTAO) | Dark creases and corners | [Activision](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Yes: on High and Ultra | High and above | [0.5 ms on a PS4](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) at 1080p, half size | High | Keep |
| Visibility bitmask | No dark halos behind thin posts and leaves | [Its paper](https://arxiv.org/pdf/2301.11376) | Decided, not built ([D-280](decisions/D-280-bitmask-ambient-occlusion.md)) | All paths | No more than today's method, by D-280's prototype | High: both demos are full of thin plants | Build in the engine: the ruling exists |
| Ambient light by open direction | Shade takes its color from the open side | [The bitmask paper](https://arxiv.org/pdf/2301.11376) weights several directions, and finds it better than one bent normal | None found on screen. A custom surface can name its own sky normal ([D-304](decisions/D-304-sky-normal-and-occlusion-once.md)) | All paths; it needs a place in the shared screen texture | Low to medium | High: it shapes flat shade | Build in the engine with the bitmask: gap 9 |
| Occlusion of reflections | Glossy things stop shining in corners | [Activision's cone method](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf) | Partly: a formula from occlusion, angle and roughness, in [lighting.wgsl](../crates/null3d-shaders/wgsl/lib/lighting.wgsl) | All paths | Low | Medium | Optional: gap 6 brings more |
| Large-scale occlusion | Forest floors, streets and valleys go darker than open ground | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-distance-field-ambient-occlusion-in-unreal-engine), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Partly: only through a probe grid. Screen occlusion reaches under a meter in the demos | All paths, if baked | Low | High | Covered by gaps 1 and 4 |

## Reflections

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Screen-space reflections | Water and wet stone mirror what is in view | [Far Cry 5](https://advances.realtimerendering.com/s2018/The%20Challenges%20of%20Rendering%20an%20Open%20World%20in%20Far%20Cry%205%20%28With%20Notes%29.pdf), for sloped rivers | Yes: from Medium up ([D-134](decisions/D-134-screen-space-reflections.md)) | Float targets | Low to medium | Medium | Add to the look guide |
| Planar reflections | A still pool is a true mirror | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | Yes ([D-120](decisions/D-120-planar-reflections.md)) | All paths | Draws the scene twice | Creek's pool | Keep, with fewer objects in the mirror |
| Height-map reflections | Far hills show in the sea when they are off screen | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Low | Island's bay | Optional |
| A chain of fallbacks | No hole where one method fails | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx): screen, probe, mirror and height map | Partly: mirror or screen, then probe, then sky | All paths | Low | High | Add to the look guide: state the order |
| Traced reflections | True reflections on rough things | [Assassin's Creed Shadows](https://www.realtimerendering.com/advances/s2025/content/Advances%202025%20-%20Raytracing%20the%20world%20of%20Assassin's%20Creed%20Shadows.pdf): only on PC and in the PS5 Pro's 30 fps mode | None found | No ray hardware support | High | Low | Leave out: [Ghost of Yōtei](https://blog.playstation.com/?p=411201) skipped them, because a wild landscape has few mirrors |

## Fog and haze

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Height fog in two layers | Ground mist under wide haze | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/exponential-height-fog-in-unreal-engine) | Partly: one layer | All paths | Very low | High for Creek | Build in the engine: a second layer reuses the formula |
| Fog colored by the sky behind it | Far land and sea melt into the sky | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/exponential-height-fog-in-unreal-engine) takes a cube map | Partly: one color and a sun glow | All paths | Low | High: Island's sea line | Build in the engine: gap 8 |
| Lit fog cells | Rays between trees, and glowing lamps | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-fog-in-unreal-engine), [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Yes: from Medium up ([fog_volume.rs](../crates/null3d-render/src/fog_volume.rs)) | All paths; off on Low | Low to medium | High | Turn it on in both demos |
| Cloud and terrain shadows in fog | Wide rays over sea and hills | [Ghost of Yōtei](https://blog.playstation.com/?p=411201), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Low, once the maps exist | High | Build in the engine: gap 3 |
| Sky visibility in fog | Haze stays dark in alleys and under trees | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | None found | All paths | Low | High | Build in the engine: gap 3 |
| Local fog volumes | Mist in one hollow | [Ghost of Yōtei](https://blog.playstation.com/?p=411201); [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/local-fog-volumes-in-unreal-engine) draws a soft sphere, on phones too | None found | All paths | Low | High for Creek | Build in the engine: gap 5 |
| Particles lit like the fog | Mist sprites match the air around them | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | No: [gaps](gaps.md#gaps-on-the-docs-pages) | All paths | Low | Creek's spray | Build in the engine: sample the fog's own light grid |
| Rays as a screen effect | Cheap streaks from a visible sun | Common in older games | None found | All paths | Low | Low | Leave out: the rays vanish when the sun leaves the view |

## Sky, night and weather

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Physical sky | True blue, red sunsets and twilight | [Unreal and Fortnite](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | Yes ([D-143](decisions/D-143-physical-sky.md)) | All paths; a simpler sky on Low | [About 1 ms on an iPhone 6s](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | High | Keep |
| Air that turns far hills blue | Distance and size | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/sky-atmosphere-component-in-unreal-engine) | Yes: an exact formula with no shadows in it | All paths | Low | High for Island | Add to the look guide: raise it for a small island |
| Mountain shadows in the air | Dark wedges in evening haze | [Described with the sky model](https://diglib7.eg.org/bitstream/handle/10.1111/cgf14050/v39i4pp013-022.pdf) | None found | All paths | Low to medium | Medium | Optional: it follows from gap 7 |
| Marched clouds | Deep clouds that change | [Horizon Forbidden West](https://advances.realtimerendering.com/s2022/SIGGRAPH2022-Advances-NubisEvolved-NoVideos.pdf) | Yes: in layers, on High and Ultra with WebGPU ([D-468](decisions/D-468-layered-clouds.md)) | [takram's clouds](https://github.com/takram-design-engineering/three-geospatial/tree/main/packages/clouds) run in WebGL at 60 fps on an M4 iPad Pro | About 2 ms on a PS5 | High | Use them, and march at a lower size |
| Cloud shadow map | Patches of sun and shade move over land and sea | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-cloud-component-in-unreal-engine), [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx), [Ghost of Yōtei](https://blog.playstation.com/?p=411201), and [takram](https://github.com/takram-design-engineering/three-geospatial/tree/main/packages/clouds) in a browser | No: [gaps](gaps.md#gaps-on-the-docs-pages) | All paths: one small texture | Low | High for both demos | Build in the engine: gap 2 |
| Clouds in front of hills | A peak wears a cloud | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | Partly: Creek has its own cloud sea | All paths | Low | Medium | Optional |
| One hour that drives everything | Sun, sky, fog and exposure agree | [Far Cry 5](https://advances.realtimerendering.com/s2018/The%20Challenges%20of%20Rendering%20an%20Open%20World%20in%20Far%20Cry%205%20%28With%20Notes%29.pdf) blends baked light by hour | Yes: `timeOfDay` | All paths | None | High | Keep |
| Moon and stars | A dark sky with real light | [A night sky model](https://graphics.stanford.edu/~henrik/papers/nightsky/nightsky.pdf) | Yes: a moon with phases, and stars | All paths | Low | Medium | Optional: a star map from a file |
| Aurora | Moving curtains of light | [Research](https://www.cs.uaf.edu/~olawlor/papers/2010/aurora/lawlor_aurora_2010.pdf): 20 to 80 fps on old desktop GPUs | Yes: an [example](../examples/aurora) on the sky-layer hook ([D-242](decisions/D-242-sky-layers.md)) | All paths | Low to medium | None: wrong place for both demos | Leave out of the demos |
| Rainbow | A soft arc in rain or spray | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) | None found | All paths | Very low | Creek's waterfall | Optional: a small arc in the spray |
| Rain | Streaks, rings and dark ground | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) | Partly: an [example](../examples/rain) | All paths | Low | A later mood | Optional |
| Dry ground under roofs | Rain and snow stay out of doorways | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6)'s wetness shadow map; [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | None found | All paths | Low: one depth map from above | With rain only | Optional |
| Lightning | Clouds, fog and land flash together | [Red Dead Redemption 2](https://advances.realtimerendering.com/s2019/slides_public_release.pptx) places strikes as point lights | Partly: a drawn bolt in the sound example | All paths | Low | Low | Leave out for now |
| Snow with tracks | Deep prints that stay | [Ghost of Yōtei](https://blog.playstation.com/?p=411201) | None found for tracks | WebGPU, and WebGL2 through a texture | Medium | None | Leave out |
| Weather as one control | Fog, cloud, wetness and light change together | [Far Cry 6](https://www.ubisoft.com/en-us/company/how-we-make-games/technology/articles/simulating-tropical-weather-in-far-cry-6) | Partly: the demos share a mood helper, [stage.ts](../examples/lib/stage.ts) | All paths | None | Medium | Add to the look guide |

## How sure the facts are

- No figure in this guide is measured in null3D, except those that a decision record gives.
- [D-507](decisions/D-507-live-bounce-light.md) measures the gain from the sun's bounce against exact rays: large in Creek. In Island, with the town's own colors, the average error rose a little, and the color of the shade came closer.
- Under Creek's thick cloud the sun is weak, so most of its gain may come from the sky's part.
- Ghost of Tsushima stores sky visibility in 9 numbers. null3D's grid format holds 4 for each color, so its light has softer direction.
- The download size of a grid for a whole island is not worked out.
- The bitmask paper, the clouds talk and the sky paper measure desktop or console GPUs. None gives a browser figure for null3D's paths.
- The sources for split radiance cascades and for the Indiana Jones hair are abstracts.
