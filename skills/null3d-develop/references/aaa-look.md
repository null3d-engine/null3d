# Techniques for the AAA look

These techniques are not optional. Apply every one whose subject the scene contains, wherever the engine and the device can run it. Only a quality preset or the engine's quality control turns one off, at runtime, when the measured frame rate requires it.

Each table gives when to use a technique and its setting. The engine docs page `guides/aaa-look` has the same list with links and a start sketch. Read this file before you build a new scene, and after a port.

## Contents

1. How to use the list
2. Light and shadow
3. Sky and air
4. Surfaces
5. Land, plants and cloth
6. Water and effects
7. Camera and finish
8. What the engine does not have
9. Check the result

## 1. How to use the list

1. Write down the scene's subjects: sky, sun, rooms, rock, plants, water, cloth, people, lamps, fast motion.
2. Go through each table. Write one line for each technique: on, or "no subject".
3. "No subject" is the only reason to leave a technique out. Cost and phones are not reasons.
4. Turn on every technique of the list in the first version. Give the user the list with the result. Some do the same job, so take one of each: one tone curve, the live sky or an HDRI, and MSAA or temporal anti-aliasing. Compare the last two on a moving picture.
5. Spread one technique over many surfaces with shared materials and values, not with a new shader for each. A phone then starts sooner with the same picture (`references/performance.md` section 13).
6. Leave turning off to the quality presets and the frame-budget governor. Do not write a lighter version for phones.
7. When the frame rate is too low, first remove cost that nobody sees: triangles too small to notice, or too many lamps with shadows (`references/performance.md`).
8. A product page or a scene with a drawn style still uses the list. Its art direction sets how strong each technique is.

## 2. Light and shadow

| Technique | When to use it | Setting |
| --- | --- | --- |
| Lights in real units | Scenes with a sun and lamps, or a day that passes | `ev100` in `post.set`, with lights in `api/post#lights-in-real-units` |
| Light from the sky | Every outdoor scene | `scene.setEnvironment(await assets.skyEnvironment())` (`api/environment#the-environment`) |
| Light from an HDRI | Products, rooms and scenes with a fixed hour | `assets.loadEnvironment` and `scene.setEnvironment` (`api/assets#environments`) |
| Bounce light that follows the sun | Every outdoor scene with shade | `liveBounce: true` in `bakeProbes` (`api/environment#a-bounce-that-follows-the-sun`) |
| Lamps and lit windows in the bounce | Night streets, lit rooms, lamps and glowing panels | Set `emissive` and `emissiveIntensity` on the glowing standard materials, and create the point, spot, rectangle and tube lights before `bakeProbes` (`api/environment#lamps-and-lit-windows`) |
| Reflections that dim in the shade | Wet stone, glass and metal in streets and under trees | It comes with `liveBounce` |
| Bounce light in screen space | Colored surfaces close to each other | No call. The preset sets `bounceRays` (`concepts/quality-presets#the-settings-of-each-preset`) |
| Light maps | Fixed light on fixed walls, such as an interior | `assets.loadLightMap` (`api/assets#baked-light`) |
| Reflection probes | Rooms, shaded streets and polished objects | `scene.createReflectionProbe` (`api/environment#reflection-probes`) |
| Sun shadows | Every sunlit scene | `castShadows: true` on the directional light (`concepts/shadows`) |
| Shadow edges that soften with distance | Tall objects in sun, street lamps at night | `shadow: { angularSize: 0.0093 }` on the sun, or 0.05 to 0.1 on a spot or point light (`concepts/shadows#soft-edges-that-follow-the-distance`) |
| Shadows of far hills and mountains | Land past the shadow distance under a low sun, and mountain shade in the evening air | A terrain gives its height map by itself. Other scenes call `scene.setHeightMap` (`concepts/shadows#shadows-from-a-height-map`). The presets set `landShadowSteps` |
| Ground that casts its own shadow | Ground meshes that are open sheets, over a cellar or under a low sun. Terrain does it by itself | `shadowSide: 'both'` on the ground's material (`concepts/shadows#ground-that-casts-shadows`) |
| Simple shapes that cast the shadow of detailed ones | Trees and models with many triangles | `colorWrite: false`, `depthWrite: false` and `shadowSide: 'both'` on the simple shape's material (`api/materials#objects-that-only-cast-shadows`) |
| Contact shadows | Small objects on the ground | On with the sun's shadows. `contactDistance` sets the reach (`concepts/shadows#contact-shadows`) |
| One finer shadow for the main subject | A statue, a car or a character close to the camera | `sun.setShadow({ hero: mesh })` (`concepts/shadows#a-hero-shadow`) |
| Many lamps | Streets, towns and halls | `scene.createPointLight` and `scene.createSpotLight` (`api/lights`) |
| Area lights | Windows, signs and long tubes | `scene.createRectAreaLight` and `scene.createTubeLight` (`api/lights#area-lights`). Rough surfaces take the sun's rough diffuse rule (`api/materials#rough-surfaces`) |
| A picture in a lamp's light | Window frames, leaves and patterned lamps | `map` on a spot light (`api/lights#spot-light-maps`) |
| Ambient occlusion | Every scene | `post.set({ ao: { radius: 0.5 } })` (`api/post#ambient-occlusion`) |

## 3. Sky and air

| Technique | When to use it | Setting |
| --- | --- | --- |
| Physical sky | Every scene with open sky | `scene.setBackground({ atmosphere })` (`api/environment#the-physical-sky`) |
| Air that turns far hills blue | Wide land and sea | `aerialPerspective` in the atmosphere |
| Volumetric clouds | Scenes with open sky | `clouds` in the atmosphere. A thin cloud glows around the sun or the moon behind it. High and Ultra march the clouds (`api/environment#layered-clouds`) |
| Shadows of the clouds on land and water | Wide land and sea under broken clouds | `scene.setCloudShadows({ distance: 4000 })`. Do not also dim the sun by hand (`api/environment#shadows-of-the-clouds`) |
| Sky light that dims under clouds | Overcast scenes and storms | It comes with `scene.setCloudShadows` (`api/environment#the-skys-light-under-clouds`) |
| Moon and stars | Night | `moonPosition`, `moonIntensity` and `stars` in the atmosphere |
| True constellations | Nights with a clear, dark sky | `starMap` in the atmosphere, from `assets.starMapFromData` (`api/environment#a-map-of-the-real-stars`) |
| One hour for sun, sky, fog and exposure | A day that passes | `timeOfDay(hours)` (`api/environment#time-of-day`) |
| Haze and height fog | Every outdoor scene, for distance and scale. Leave the `background` of a fog with a `color` at 0 under a physical sky, or the blue turns gray | `scene.setFog` (`api/environment#fog`) |
| Volumetric light | Sun between trees, windows, lamps and mist | `volumetric` in the fog (`api/environment#volumetric-fog`) |
| Fog in the sky's color | Every outdoor scene with a physical sky and fog: the haze meets the sky in each direction, with the glow around a low sun | Leave `color` out of `scene.setFog` (`api/environment#fog-in-the-skys-color`) |
| Cloud shade and land shadows in the fog | Wide land and sea under broken clouds with lit fog: rays between clouds and the sun's shadows show in the haze | `scene.setCloudShadows({ distance })` with `volumetric` in the fog; the sun's shadow cascades shade the land inside their reach (`api/environment#volumetric-fog`) |
| Local fog volumes and uneven mist | Mist in one hollow, doorway or at a waterfall's foot while the rest of the air stays clear | `volumes` in `scene.setFog` (`api/environment#local-fog-volumes`) |
| Mountain shade in the evening air | Low sun over hills or mountains, with fog | `volumetric` in the fog, which reads the terrain's height map (`api/environment#shadows-from-a-height-map`) |
| A layer of your own in the sky, such as an aurora | Northern nights | `scene.setSkyLayer`. Copy `examples/addons/aurora` for an aurora |

## 4. Surfaces

| Technique | When to use it | Setting |
| --- | --- | --- |
| Full material maps | Every surface near the camera | `map`, `normalMap`, `metalnessRoughnessMap` (roughness in green, metalness in blue) and `aoMap` (`api/materials#texture-maps`) |
| Dry plaster, clay and stone | Walls, unglazed tiles, bare rock and dry earth | `roughness` near 0.9 or above, so the surface looks chalky (`api/materials#rough-surfaces`) |
| Warm corners on pale walls | Plaster, pale stone, sand and snow | Nothing to set beyond the occlusion: an `aoMap` or ambient occlusion (`api/materials#warm-corners`) |
| Moss, dirt, rust and worn edges | Old stone, timber, plaster, metal and painted wood | `bunx @null3d/cli assets masks <model.glb> <folder>`, then `surfaceMasks: { texture, moss, dirt, rust, wear }` on `materials.standard` (`api/materials#surface-masks`). Turn it off at run time with `material.setSurfaceMasks(false)` |
| Dark cracks in sunlit stone | Stone, brick, bark, roof tiles and moss with joints or cracks | `aoMapDirectIntensity: 1` with an `aoMap`, or `s.occlusionDirect = 1.0` in your own WGSL. No shadow map can hold cracks this small. Keep the map near white on open faces: one that is dark all over loses sunlight everywhere (`api/materials#cracks-in-direct-light`) |
| Anisotropic filtering | Ground, walls and roofs that the camera sees at a slant | `anisotropy: 8` when you load a texture or a model (`api/textures#options`) |
| Relief | Paving, bark and stone close to the camera | `displacementMap` with `parallax: true` (`api/materials#relief`) |
| Repeats that do not show | Long walls, floors and ground of tiled stone, plaster or earth. Leave it off for wood grain, cloth and cut-out cards | `hexTiling: true` (`api/materials#hiding-a-repeating-map`) |
| Roughness kept in the distance | Every model with a normal map | `bunx @null3d/cli assets optimize` (`guides/assets-pipeline#the-roughness-bake`) |
| Decals | Stains, cracks, leaves and signs on walls and floors | `materials.decal` (`api/materials#decals`) |
| Stains and gloss films | Oil and water stains, damp patches, wet smears and polished sheens | `materials.decal` with `mode: 'stain'`, `'multiply'` or `'gloss'` (`api/materials#decals-that-change-the-surface`) |
| Clear coat | Car paint, lacquer and glazed tiles | `clearcoat` (`api/material-layers#clear-coat-and-sheen`) |
| Sheen | Velvet, wool and moss | `sheenColor` |
| Iridescence | Shells, soap and oil | `iridescence` (`api/material-layers#iridescence-and-anisotropy`) |
| Stretched highlights | Brushed metal, hair and polished wood | `anisotropy` on the material |
| Glass, ice and gems | Anything that bends the light behind it | `transmission`, `ior`, `thickness` and `dispersion` (`api/material-layers#transmission`) |
| Light through leaves and cloth | Plants, sails, curtains and paper | `diffuseTransmission` (`api/material-layers#light-through-thin-surfaces`) |
| Tinted shadows | Stained glass, colored filters and thin cloth in sun or lamplight | `shadowTransmission` on the material that casts the shadow (`concepts/shadows#tinted-shadows`) |
| Light under the surface | Skin, wax and marble, with a blur on High and Ultra and a soft lookup on Low, Medium and phones | `subsurfaceRadius` (`api/material-layers#light-under-the-surface`) |
| Glints in paint | Metallic car paint | Copy `guides/car-paint` |
| Rooms behind windows | Towns and towers | Copy `examples/addons/facades` |
| Wet streets | Rain and the time after it | Copy `examples/addons/weather`. Standard surfaces take `wetness` from it or from `material.set` (`api/materials#wetness-and-waterlines`) |
| Wetness on every material | Wet stone, wood, metal and paint in the rain, after rain | `wetness` on `materials.standard`, with `porosity` from the material or set by hand (`api/materials#wetness-and-waterlines`) |

## 5. Land, plants and cloth

| Technique | When to use it | Setting |
| --- | --- | --- |
| Terrain with full maps in each layer | Every terrain | `terrainMaps` and `maps` (`api/terrain#full-material-maps`) |
| Repeats that do not show | Wide ground and far hills | `farTile`, `hideRepeat` and `variation` in the terrain |
| Rock that does not stretch on steep ground | Cliffs in a terrain | `steepFaces` |
| Wet ground at the water | Beaches and banks | `wetness` in the terrain, with `porosity` in each layer (`api/terrain#wet-ground`) |
| A waterline band on surfaces other than terrain | Walls, rocks, hulls, posts and steps at a water edge | `wetness: { waterLevel, band }` on `materials.standard` (`api/materials#wetness-and-waterlines`) |
| Objects that blend into the ground | Rocks, walls, steps and roots | `groundPicture` and `groundedMaterial` (`api/ground`) |
| Grass in clumps | Every natural ground | `createGrass`, with `clump` for the size of the clumps (`api/grass#clumps`) |
| Wind that plants, cloth and water share | Every plant | `createWind` (`api/wind`) |
| Levels of detail with a fade | Every large scene | `bunx @null3d/cli assets optimize --lod`, or `mesh.setLevels` (`concepts/lod`) |
| Cluster levels | Large meshes that reach from near to far, such as a cliff | `bunx @null3d/cli assets optimize --clusters` (`concepts/lod#cluster-levels`) |
| Impostors | Far woods and far crowds of one object | `createImpostors`, with `leafLight` and `receiveShadows` for leaves that let light through (`api/impostors#create-the-cards`) |
| Cloth and ropes | Flags, awnings, laundry, sails and bunting | `createCloth` (`api/cloth`) |

## 6. Water and effects

| Technique | When to use it | Setting |
| --- | --- | --- |
| Rivers and lakes with foam and refraction | Still and running water | `createWater` (`api/water`) |
| Caustics | Clear water over a bed that the sun reaches | `water.setCaustics([0.6, 0.55, 0.4])`. They start at 0, which draws none |
| Open sea | Coasts and ships | `createOcean` (`api/water#the-ocean`) |
| The color of deep water | Every sea, and lakes seen from under the surface | `body` in `createOcean`, and `absorption` in `createUnderwater` (`api/water#the-color-of-deep-water`) |
| Waterfalls | Cliffs and weirs | `createWaterfall` (`api/water#waterfalls`) |
| The view from under the water | A camera that can dive | `createUnderwater` (`api/water#the-view-from-under-the-water`) |
| Rings of rain on water | Rain over a lake or a river | `rain` on the water (`api/water#rain-on-the-surface`) |
| Mirror images of what is in view | Wet stone, polished floors and water | `post.set({ ssr: {} })` (`api/post#screen-space-reflections`) |
| True mirrors | Still pools and mirrors | A pass of kind `'reflection'` (`api/render#reflection-passes`) |
| Particles with soft edges and flipbooks | Spray, smoke, dust, sparks and falling leaves | `createParticles`, with `softness` and `flipbook` (`api/particles`) |
| Leaves that settle | Ground under trees, gardens, streams and yards | `createLeaves`, with `from` for the crowns that drop leaves and `laid` for leaves that you place (`api/particles#leaves-that-settle`) |
| See-through surfaces with no sort | Smoke, glass and leaves that cross each other | `alphaMode: 'blend'` with `blending: 'weighted'` (`api/materials#weighted-blending`) |
| Gaussian splats | Places and objects captured from photographs | `api/splats` |

## 7. Camera and finish

| Technique | When to use it | Setting |
| --- | --- | --- |
| Tone curve | Every scene | `toneMapping`. The default is `'agx-punchy'` (`api/post#tone-mapping-and-exposure`) |
| Grade and white balance | Every scene: one mild grade for each time of day | `grading`, or `lut` with a table (`api/post#color-grading`) |
| Night sight: dim things lose color and lean to blue, and lamps keep theirs | Moonlit scenes | Make a table with `assets.lutFromData` that takes red and color from dim display colors and leaves those above about 45%, and the dim orange of lamplight, as they are. Raise `lutIntensity` from 0 as the sun goes from 4 to 14 degrees under the horizon, and set `lut: false` by day (`api/assets#tables-from-numbers`) |
| Automatic exposure | Routes between sun and shade | `autoExposure` with narrow `minEv` and `maxEv` (`api/post#automatic-exposure`) |
| Local exposure | A bright sky over a shaded street. Set `shadows: 1` where black must stay black, and raise `highlights` toward 1 where sunlit white turns gray | `localExposure` (`api/post#local-exposure`) |
| Bloom | Sun glints, lamps and fire. A white wall must not glow | `bloom` (`api/post#bloom`) |
| Smooth edges | Every scene | No call. The preset picks MSAA or FXAA (`concepts/quality-presets#anti-aliasing`) |
| Temporal anti-aliasing | Leaves and highlights that shimmer, where it looks better than MSAA in motion | `taa: true` (`api/post#temporal-anti-aliasing`) |
| Sharpening | Every scene. Reduce it when outlines look bright | `sharpen` (`api/post#sharpening`) |
| Vignette | Every scene, so weak that nobody sees it | `vignette` (`api/post#vignette`) |
| Depth of field | Close shots. In a wide view, it makes the place look like a toy | `dof` (`api/post#depth-of-field`) |
| Motion blur | Fast scenes, such as races, with a switch for the player | `motionBlur` (`api/post#motion-blur`) |
| Outlines | An object that the player points at or picks | `outline` (`api/post#outlines`) |
| A lens for each view | Every scene with composed views | `camera.setFocalLength(mm)` (`api/cameras#focal-length`) |
| Film grain and an anamorphic streak | Moody scenes | Copy `guides/lens-kit` |
| A camera that a person seems to hold | Slow tours and scenic shots | Move the point that the camera looks at by a few slow sine waves, under a tenth of a degree in all, and less with a lens longer than 50 mm. Leaves and thin lines flicker more, so compare it with the plain route. Keep the camera's place, so it never enters a wall, and keep the horizon level |

The art of the scene decides two more effects of the lens. Color fringes at the edges suit damage and speed, and `guides/lens-kit` draws them. Dirt on the lens suits a camera that is part of the story, and it needs a custom effect (`api/post#custom-effects`).

Some people get sick from motion on the screen. Turn camera shake and motion blur off when `preferences.reducedMotion` is true (`guides/accessibility#motion`).

Every preset keeps the height-map far shadow on where a terrain has a height map: its trace takes 16 steps on Low, 20 on Medium, 24 on High and 32 on Ultra. Only Medium and above draw it in the volumetric fog.

## 8. What the engine does not have

These techniques are missing. Some have a substitute.

| Missing | What to use |
| --- | --- |
| Several fog layers | One height fog, with `volumes` for local additions (`api/environment#local-fog-volumes`). There is no second fog layer |
| Light profiles of real lamps (IES) | Draw the profile into a picture, and give it to a spot light as its `map` |
| Particles that take light and shadow | Color each effect for its place. The leaves of `createLeaves` take both |
| Trails and ribbons | Lines, or a mesh that you update |
| Shared masks for moss, dirt and worn edges | A surface function (`shaders/surface-functions`) with noise and slope |
| Detail maps on standard materials | A surface function |
| Hair, eyes and skin detail | Cut-out cards with `anisotropy`, and `subsurfaceRadius` |
| Lens flares | The streak of the lens kit |
| Wide color and HDR output | Nothing. The canvas is 8-bit sRGB |
| Hardware ray tracing | A live bounce, reflection probes, mirrors and screen-space reflections |
| Mesh shaders | Cluster levels |
| Learned upscaling | The spatial upscaler, which the presets run |

## 9. Check the result

- Take full-size pictures of each main view, and put each beside a photograph of a similar place.
- Shade shows detail and color. Each object meets the ground with a contact shadow and a believable join.
- Stone, wood, metal and water differ by how they reflect light. No repeat shows.
- Nobody notices the lens effects. Leaves, water and shiny edges stay calm when the camera moves.
- At noon, sunlit white measures about 200 to 225 of 255, and the 99th percentile lies above 200. If not, raise `exposure` first, then `localExposure.highlights` toward 1. At its default of 0.85, it takes 11 to 13 levels from sunlit white.
- The sky overhead stays blue. Under a physical sky, fog with `background` above 0 grays it. Keep 0, or use `heightFalloff` with it.
- Check `preset: 'low'` too: the subject, the light and the mood are the same.
