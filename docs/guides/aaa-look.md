---
id: guides/aaa-look
title: The AAA look
summary: "Every rendering technique for the AAA look: what each one does, when a scene uses it and the setting that turns it on; what the presets turn off; what the engine does not have; and what a browser cannot run."
---

# The AAA look

Read this guide when you start a scene that must look like the best current games. It lists every technique for that look, says what each does, when a scene needs it, and gives the setting that turns it on.

A scene that aims at AAA quality uses every technique in these tables by default. They are not optional extras or a menu to choose from by taste. Leave one out only when the scene has no subject for it, such as rain in a dry place. A quality preset or the engine's quality control also turns one off at runtime when the measured frame rate requires it.

Several techniques are off until you ask, because the engine does not know what your scene contains. Turn on every one whose subject is in the scene.

The same standard applies to every device. There is no lighter look for phones. A quality preset changes how finely the engine draws the techniques, and the calibration picks the preset that holds the frame rate.

The guide has four parts. It lists the techniques the engine has and the performance that keeps them on. It then gives the practices the engine leaves to you, and what the engine does not have with the nearest thing that works today.

## How to use the list

1. Write down what the scene contains: sky, sun, rooms, rock, plants, water, cloth, people, lamps, fast motion.
2. Go through the tables below. Take each technique whose subject the scene has.
3. Turn all of them on. Do not leave one out for its cost.
4. Measure the scene. Remove cost that nobody sees, such as triangles too small to notice. [Performance](performance.md) says how.
5. Let the [quality presets](../concepts/quality-presets.md) do the rest. On a slower device, the engine picks a lower preset, which draws the costly techniques in a cheaper form or turns them off.

A technique with no subject has nothing to draw. Rain in a dry scene is an example. That is the only reason to leave one out.

Some techniques do the same job, so a scene takes one of them at a time:

- One tone curve.
- The live sky or an HDRI as the scene's light.
- Smooth edges: the preset's FXAA, MSAA with `antialias: 'msaa'` where thin lines carry the picture, or temporal anti-aliasing. Compare them on a moving picture. The temporal one calms leaves and softens everything else. MSAA keeps thin lines, and costs more GPU time the more light the scene draws.
- A live sky's clouds or layered clouds at real heights for the sky's cloud picture. The cloud shadows and the sky's light under clouds work with both.

A phone needs no list of its own. The same scene, with the same light and colors, runs there at a lower preset. Its first visit is shorter when many surfaces share a material and differ in values alone ([Fewer shader programs, a faster start](start-time.md#fewer-shader-programs-a-faster-start)).

## A start for an outdoor scene

This sketch turns on the light, the air and the finish that almost every outdoor scene needs. Add the scene's objects where the comment says, before the bake.

```ts
// sketch.ts
import { bakeProbes, defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, textures, post }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 1.7, 12], target: [0, 1.5, 0] });
  scene.setActiveCamera(camera);

  // The sky, and its light on every surface.
  const day = timeOfDay('afternoon', { model: 'physical' });
  scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3 } });
  scene.setEnvironment(await assets.skyEnvironment());

  // Cloud shade that drifts with the clouds, and dims the sky's light with them.
  scene.setCloudShadows({ distance: 4000 });

  // A sun whose shadows soften with the distance to the object that casts them.
  scene.createDirectionalLight({
    ...day.light,
    castShadows: true,
    shadow: { distance: 150, angularSize: 0.0093 },
  });

  // Haze, with shafts of light where something blocks the sun.
  // The haze has no color of its own, so it takes the sky's in each direction.
  scene.setFog({
    density: 0.01,
    volumetric: { intensity: 2, anisotropy: 0.7, distance: 60 },
  });

  // Create the scene's objects here.

  // Sunlight that the ground and the walls send back into the shade.
  const grid = bakeProbes(scene, {
    box: { min: [-12, 0.5, -12], max: [12, 8, 12] },
    liveBounce: true,
  }).finish();
  scene.setLightProbeGrid({
    texture: grid.toTexture(textures),
    origin: grid.origin,
    spacing: grid.spacing,
    counts: grid.counts,
  });

  post.set({
    exposure: day.exposure,
    ao: { radius: 0.5 },
    localExposure: {},
    bloom: { intensity: 0.15, threshold: 1 },
    grading: { saturation: 1.05 },
    vignette: { intensity: 0.5 },
    sharpen: 0.3,
  });
  return {};
});
```

The numbers are a first guess. Set them on full-size pictures of your own scene.

## Light and shadow

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Lights in real units | The sun, sky and lamps keep real brightness ratios, and one exposure sets the picture | Scenes with a sun and lamps, or a day that passes | `ev100` in `post.set`, with lights in [lux and candela](../api/post.md#lights-in-real-units) |
| Light from the sky | The live sky lights every surface and fills shade with its color | Every outdoor scene | `scene.setEnvironment(await assets.skyEnvironment())` ([The environment](../api/environment.md#the-environment)) |
| Light from an HDRI | A photographed environment lights and reflects on the scene | Products, rooms and scenes with a fixed hour | `assets.loadEnvironment` and `scene.setEnvironment` ([Environments](../api/assets.md#environments)) |
| Light probe grid | Baked light from the scene around each point fills shade with bounce light | Every scene with bounce light | `bakeProbes` and `scene.setLightProbeGrid` ([The light probe grid](../api/environment.md#the-light-probe-grid)) |
| Bounce light that follows the sun | Ground and walls send sunlight back into the shade, and the bounce follows the sun and sky | Every outdoor scene with shade | `liveBounce: true` in `bakeProbes` ([A bounce that follows the sun](../api/environment.md#a-bounce-that-follows-the-sun)) |
| Lamps and lit windows in the bounce | Lamps, glowing panels and lit windows send their light round the room or the street | Night streets, lit rooms, lamps and glowing panels | Set `emissive` and `emissiveIntensity` on the glowing standard materials, and create the point, spot, rectangle and tube lights before `bakeProbes`. Bake them at full light, and set the grid's `lampIntensity` as they burn ([Lamps and lit windows](../api/environment.md#lamps-and-lit-windows)) |
| Hemisphere light | Cheap light from the sky above and the ground below fills shade with direction | Overcast fill, and where no environment map is set | `scene.createHemisphereLight` ([Hemisphere lights](../api/lights.md#hemisphere-lights)) |
| Reflections that dim in the shade | Reflections darken where the sky that a place sees is blocked | Wet stone, glass and metal in streets and under trees | It comes with `liveBounce` |
| Large-scale occlusion | The sky's light dims where buildings, hills or crowns hide much of the sky | Wide shaded streets, valleys and tree crowns | It comes with `liveBounce` in `bakeProbes` |
| Bounce light in screen space | Nearby surfaces send their light and color onto each other | Colored surfaces close to each other | No call. The preset sets `bounceRays` ([Quality presets](../concepts/quality-presets.md#the-settings-of-each-preset)). The engine rests the light while it shows nowhere |
| Light maps | Fixed light on fixed walls, baked into a map and a direction | Interiors and scenes with fixed light | `assets.loadLightMap` ([Baked light](../api/assets.md#baked-light)) |
| Reflection probes | A room or street keeps a small picture of its surroundings for its reflections | Rooms, shaded streets and polished objects | `scene.createReflectionProbe` ([Reflection probes](../api/environment.md#reflection-probes)) |
| A chain of reflections | Screen-space reflections show what is in view, probes show the room, and the environment fills the rest | Every glossy surface, so a reflection never falls back to black | Nothing to set beyond smooth materials and an environment ([Screen-space reflections](../api/post.md#screen-space-reflections)) |
| Screen-space reflections | Wet stone, polished floors and glass mirror what is in view | Wet stone, polished floors and water | `post.set({ ssr: {} })` ([Screen-space reflections](../api/post.md#screen-space-reflections)) |
| Planar reflections | A mirror shows the scene exactly as it stands on its own side | Still pools, mirrors and polished floors | A pass of kind `'reflection'` ([Reflection passes](../api/render.md#reflection-passes)) |
| Cascaded sun shadows | Near shadows stay sharp and distant ones stay covered, in boxes that follow the camera | Every sunlit scene | `castShadows: true` on the directional light. The preset sets `shadow: { cascades }` ([Shadows](../concepts/shadows.md)) |
| Shadow edges that soften with distance | A shadow's edge blurs more as the caster stands farther from the receiver | Tall objects in sun, and street lamps | `shadow: { angularSize: 0.0093 }` on the sun, or about `0.06` on a lamp ([Soft edges](../concepts/shadows.md#soft-edges-that-follow-the-distance)) |
| Shadows of far hills and mountains | Hills past the shadow distance still shade the land behind them | Land under a low sun, past the shadow distance | A terrain gives its height map by itself. Other scenes call `scene.setHeightMap` ([Shadows from a height map](../concepts/shadows.md#shadows-from-a-height-map)). The preset sets `landShadowSteps` |
| Ground that casts its own shadow | An open ground sheet shadows a cellar or the land behind a hill, from both sides | Ground meshes that are open sheets, over a cellar or under a low sun. Terrain does it by itself | `shadowSide: 'both'` on the ground's material ([Ground that casts shadows](../concepts/shadows.md#ground-that-casts-shadows)) |
| Simple shapes that cast the shadow of detailed ones | A simple proxy casts the shadow, and the detailed model pays nothing for the shadow map | Trees and models with many triangles | `colorWrite: false`, `depthWrite: false` and `shadowSide: 'both'` on the proxy's material ([Objects that only cast shadows](../api/materials.md#objects-that-only-cast-shadows)) |
| Contact shadows | Small objects darken the ground at their feet and join it | Small objects on the ground | On with the sun's shadows. `contactDistance` sets the reach ([Contact shadows](../concepts/shadows.md#contact-shadows)) |
| One finer shadow for the main subject | The main subject casts a sharper shadow than the rest of the scene | A statue, a car or a character close to the camera | `sun.setShadow({ hero: mesh })` ([A hero shadow](../concepts/shadows.md#a-hero-shadow)) |
| Tinted shadows | The shadow of colored glass or thin cloth takes the color of the light that it lets through | Stained glass, colored filters and thin cloth in sun or lamplight | `shadowTransmission` on the material that casts the shadow ([Tinted shadows](../concepts/shadows.md#tinted-shadows)). While a material has such a color, the whole frame draws without screen-space reflections, so choose one of the two for a scene |
| Many lamps | Any number of point and spot lights reach nearby surfaces, with no setting for each light | Streets, towns and halls | `scene.createPointLight` and `scene.createSpotLight` ([Lights](../api/lights.md)) |
| Area lights | Window, sign and tube lights light a surface softly, with a highlight that follows the light's shape | Windows, signs and long tubes | `scene.createRectAreaLight` and `scene.createTubeLight` ([Area lights](../api/lights.md#area-lights)). Rough surfaces take the sun's rough diffuse rule ([Rough surfaces](../api/materials.md#rough-surfaces)) |
| A picture in a lamp's light | A spot light throws a chosen picture, such as a window frame or a leaf pattern | Window frames and leaves | `map` on a spot light ([Spot light maps](../api/lights.md#spot-light-maps)) |
| Patterns of real lamps | A point light throws the pattern of a real lamp maker's file in every direction | Every wall lamp and street lamp close to a wall or a road | `readLampFile` and `map` on a point light ([Patterns of real lamps](../api/lights.md#patterns-of-real-lamps)) |
| Capsule shadows | A soft dark patch under a person or an upright object in shade | People and other upright objects in shade | `scene.setCapsuleShadows(capsules, count)` ([Capsule shadows](../concepts/post-processing.md#capsule-shadows)) |
| Ambient occlusion | Crevices, corners and contacts darken the ambient light. The shade behind thin posts and leaves stays clean | Every scene | `post.set({ ao: { radius: 0.5 } })` ([Ambient occlusion](../api/post.md#ambient-occlusion)) |
| Occlusion in color and on highlights | Occlusion darkens the ambient light in the surface's color, and leaves the sharp highlight separate | Every surface with an `aoMap`, and ambient occlusion everywhere | Nothing to set beyond the `aoMap` ([Warm corners](../api/materials.md#warm-corners)) |

## Sky and air

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Physical sky | The sky's light, haze and sun follow air scattering, and far hills turn blue | Every scene with open sky | `scene.setBackground({ atmosphere })` ([The physical sky](../api/environment.md#the-physical-sky)) |
| Layered clouds at real heights | Up to four layers of cloud at real heights, which the camera can stand under, inside or over. High and Ultra ray-march them; Low and Medium draw each as a flat plane, Low draws only the layer that hides most sky, and past 60 km every preset draws flat planes | Scenes with open sky, and views through or above cloud | `clouds: { layers: [...] }` in the atmosphere ([Layered clouds](../api/environment.md#layered-clouds)) |
| Volumetric clouds | Clouds light and shadow through their depth, and a thin cloud glows round the sun or moon behind it | Scenes with open sky | `clouds` in the atmosphere. High and Ultra march the clouds. Low and Medium draw a flat layer ([Layered clouds](../api/environment.md#layered-clouds)) |
| Air that turns far hills blue | Far land and sea lose contrast and turn blue with distance | Wide land and sea | `aerialPerspective` in the atmosphere |
| Shadows of the clouds on land and water | Cloud shade patches lie on land and water and drift with the clouds | Wide land and sea under broken clouds | `scene.setCloudShadows({ distance: 4000 })`. Do not also dim the sun by hand ([Shadows of the clouds](../api/environment.md#shadows-of-the-clouds)) |
| Sky light that dims under clouds | The sky's light and the bounce light fall as clouds close, so overcast scenes go flat and cool | Overcast scenes and storms | It comes with `scene.setCloudShadows` ([The sky's light under clouds](../api/environment.md#the-skys-light-under-clouds)) |
| Moon and stars | A moon with its phase, and stars, light and show at night | Night | `moonPosition`, `moonIntensity` and `stars` in the atmosphere |
| True constellations | The real star map shows at night, with the Milky Way | Nights with a clear, dark sky | `starMap` in the atmosphere, from `assets.starMapFromData` ([A map of the real stars](../api/environment.md#a-map-of-the-real-stars)) |
| One hour for sun, sky, fog and exposure | One value sets the light, colors, fog and exposure for a time of day, and the day passes smoothly | A day that passes | `timeOfDay(hours)` ([Time of day](../api/environment.md#time-of-day)) |
| Haze and height fog | Distance fades into tinted haze that is thicker near the ground | Every outdoor scene, for distance and scale. Leave the `background` of a fog with a `color` at 0 under a physical sky, or the blue turns gray | `scene.setFog` ([Fog](../api/environment.md#fog)) |
| Fog in the sky's color | The haze meets the sky in each direction, with the glow around a low sun | Every outdoor scene with a physical sky and fog | Leave `color` out of `scene.setFog` ([Fog in the sky's color](../api/environment.md#fog-in-the-skys-color)) |
| Volumetric light | Sun shafts and lamp cones light the air, with cells lit in volume | Sun between trees, windows, lamps and mist | `volumetric` in the fog ([Volumetric fog](../api/environment.md#volumetric-fog)) |
| Cloud shade in the fog | Rays between the clouds show in the lit fog, over land and sea | Wide land and sea under broken clouds with lit fog | `scene.setCloudShadows({ distance })` with `volumetric` in the fog ([Volumetric fog](../api/environment.md#volumetric-fog)) |
| Mountain shade in the evening air | Hills throw their shade through the lit fog | A low sun over hills or mountains, with fog | `volumetric` in the fog, which reads the terrain's height map ([Shadows from a height map](../api/environment.md#shadows-from-a-height-map)) |
| Local fog volumes and uneven mist | Mist lies in one place and drifts, and the rest of the air stays clear | A hollow, a doorway or a waterfall's foot | `volumes` in `scene.setFog` ([Local fog volumes](../api/environment.md#local-fog-volumes)) |
| A layer of your own in the sky | An extra layer draws over the core sky, such as an aurora, and can light the scene | Northern nights and stylized skies | `scene.setSkyLayer`. The [aurora add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/aurora) is one to copy |
| Rain, wet streets and puddles | Falling streaks, dark wet ground and rings where drops land in puddles | Rain scenes and the time after rain | Copy the [weather add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/weather). `rain` on water adds its rings ([Rain on the surface](../api/water.md#rain-on-the-surface)) |

## Surfaces

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Full material maps | Normal, roughness, metalness and occlusion maps let each surface catch light in its own way | Every surface near the camera | `map`, `normalMap`, `metalnessRoughnessMap` (roughness in green, metalness in blue) and `aoMap` ([Texture maps](../api/materials.md#texture-maps)) |
| Energy-compensated highlights | Rough metal keeps its brightness, and the highlight does not add light the material lacks | Every metal and glossy surface | Nothing to set. `materials.standard` uses it ([Materials](../api/materials.md)) |
| Dry plaster, clay and stone | Rough surfaces look chalky and flat, brighter with the sun behind the viewer and darker against it | Walls, unglazed tiles, bare rock and dry earth | `roughness` near 0.9 or above ([Rough surfaces](../api/materials.md#rough-surfaces)) |
| Warm corners on pale walls | Corners of pale plaster keep warmth and color where they would go gray | Plaster, pale stone, sand and snow | Nothing to set beyond the occlusion: an `aoMap` or ambient occlusion ([Warm corners](../api/materials.md#warm-corners)). A probe grid that holds later bounces warms them itself |
| Dark cracks in sunlit stone | Joints, cracks and moss gaps darken in direct sun, though no shadow map can hold them | Stone, brick, bark, roof tiles and moss with joints or cracks | `aoMapDirectIntensity: 1` with an `aoMap`, or `s.occlusionDirect = 1.0` in your own WGSL. Keep the map near white on open faces ([Cracks in direct light](../api/materials.md#cracks-in-direct-light)) |
| Specular anti-aliasing | The highlight widens where the normal turns fast across a pixel, so normal-mapped surfaces do not sparkle | Shiny surfaces with a normal map | Nothing to set. The filter uses the normal's change across a pixel ([Materials](../api/materials.md)) |
| Hex tiling | A tiled map takes a random place in each cell, so a wall or a floor shows no pattern | Long walls, floors and ground of tiled stone, plaster or earth. Leave it off for wood grain, cloth and cut-out cards | `hexTiling: true` ([Hiding a repeating map](../api/materials.md#hiding-a-repeating-map)) |
| Moss, dirt, rust and worn edges | One mask texture puts moss, dirt and rust where they collect, and wears the edges | Old stone, timber, plaster, metal and painted wood | `bunx @null3d/cli assets masks <model.glb> <folder>`, then `surfaceMasks: { texture, moss, dirt, rust, wear }` on `materials.standard` ([Surface masks](../api/materials.md#surface-masks)). `material.setSurfaceMasks(false)` turns it off during play |
| Wetness on every material | Wet surfaces turn darker, deeper in color and smoother, and keep their texture | Stone, wood, metal and paint in the rain and after it | `wetness: { amount }` on `materials.standard` ([Wetness and waterlines](../api/materials.md#wetness-and-waterlines)) |
| A waterline band | A surface is soaked at the water and dries above it | Walls, rocks, hulls, posts and steps at the water's edge | `wetness: { waterLevel, band }` on `materials.standard` ([Wetness and waterlines](../api/materials.md#wetness-and-waterlines)) |
| Snow, sand, ash or dust on upper faces | A surface function covers the faces that look up, first in the cracks, and lays snow, sand, ash or dust on them | Winter, deserts, ruins and rooms left alone | `cover_share` from `null3d::cover` in your own WGSL ([Snow or sand on upper faces](../shaders/surface-functions.md#snow-or-sand-on-upper-faces)) |
| Anisotropic filtering | Slanted ground, walls and roofs stay sharp into the distance | Ground, walls and roofs that the camera sees at a slant | `anisotropy: 8` when you load a texture or a model ([Textures](../api/textures.md#options)) |
| Bump maps | Bends the normals by the change of the height map, so fine grain catches light on a flat shape | Fine grain on stone and wood whose shape need not change | `bumpMap` ([Relief](../api/materials.md#relief)) |
| Relief | Parallax occlusion moves the surface's detail with the view, so stone, bark and paving show depth | Paving, bark and stone close to the camera | `displacementMap` with `parallax: true` ([Relief](../api/materials.md#relief)) |
| Shadows inside relief | Relief stones shade each other as the sun drops | Relief seen at a low sun | It comes with `parallax: true` ([Relief](../api/materials.md#relief)) |
| Real geometry for near relief | Actual bricks, stones and tiles show their edges and cast real shadows | Close objects where a flat edge would show | Geometry with instances and levels of detail ([Levels of detail](../concepts/lod.md)) |
| Roughness kept in the distance | Normal detail goes into the roughness mip levels, so sparkle does not break up far away | Every model with a normal map | `bunx @null3d/cli assets optimize` ([The roughness bake](assets-pipeline.md#the-roughness-bake)) |
| Leaves kept in the distance | Cut-out leaves keep their shape far away | Every plant with cut-out leaves | `bunx @null3d/cli assets optimize` ([Cut-out maps](assets-pipeline.md#cut-out-maps)) |
| Decals | Stains, cracks, leaves and signs project onto walls and floors and take the scene's light | Stains, cracks, leaves and signs on walls and floors | `materials.decal` ([Decals](../api/materials.md#decals)) |
| Stains and gloss films | A mark tints, wets or polishes the surface under it, and the surface keeps its texture | Oil and water stains, damp patches, wet smears and polished sheens | `materials.decal` with `mode: 'stain'`, `'multiply'` or `'gloss'` ([Decals that change the surface](../api/materials.md#decals-that-change-the-surface)) |
| Mesh decals | A blended mesh with a depth offset marks the surface under it | Marks that a projected decal cannot hold | A blended material on a mesh just over the surface |
| Marks of feet and wheels | The soles and tires press into snow, sand or mud and stay until they heal | Snow, sand and mud that something crosses | Copy the [ground marks add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/ground-marks) |
| Clear coat | A thin glossy layer adds lacquer highlights over the base material | Car paint, lacquer and glazed tiles | `clearcoat` ([Clear coat and sheen](../api/material-layers.md#clear-coat-and-sheen)) |
| Sheen | Soft fibers catch light at the edges, as on velvet, wool and moss | Velvet, wool and moss | `sheenColor` ([Clear coat and sheen](../api/material-layers.md#clear-coat-and-sheen)) |
| Iridescence | A thin film shifts color with the view, as on shells, soap and oil | Shells, soap and oil | `iridescence` ([Iridescence and anisotropy](../api/material-layers.md#iridescence-and-anisotropy)) |
| Stretched highlights | Highlights stretch along the brush or fiber direction | Brushed metal, hair and polished wood | `anisotropy` on the material ([Iridescence and anisotropy](../api/material-layers.md#iridescence-and-anisotropy)) |
| Glass, ice and gems | Light passes through, bends, tints and disperses | Anything that bends the light behind it | `transmission`, `ior`, `thickness` and `dispersion` ([Transmission](../api/material-layers.md#transmission)) |
| Light through leaves and cloth | Thin surfaces glow where light comes from behind them. Grass blades glow through from behind too | Plants, sails, curtains, paper and grass fields | `diffuseTransmission` ([Light through thin surfaces](../api/material-layers.md#light-through-thin-surfaces)), and `translucency` in `createGrass` ([Grass](../api/grass.md)) |
| Light under the surface | Light spreads inside skin, wax and marble, with a blur on High and Ultra and a soft lookup on Low, Medium and phones | Skin, wax and marble | `subsurfaceRadius` ([Light under the surface](../api/material-layers.md#light-under-the-surface)) |
| Glints in paint | Small bright flecks sparkle in metallic car paint | Metallic car paint | Copy the [car paint add-on](car-paint.md) |
| Rooms behind windows | A window shows a room behind it with depth and parallax | Towns and towers | Copy the [facades add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/facades) |
| Moss and lichen as soft fibers | A soft fibrous surface takes sky light from its own normal, for the open side of a stone. Build it from the surface function parts, with no ready recipe | Shaded rock, bark and roofs | `sheenColor`, `ambientNormal` and occlusion in a [surface function](../shaders/surface-functions.md) |
| Holograms and custom styles | A custom surface or lobe draws pure light, screens or a drawn style | Holograms, signs and stylized looks | `materials.shader` with an unlit surface or a custom lobe ([Surface functions](../shaders/surface-functions.md)) |

## Land, plants and cloth

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Terrain around the camera | The ground draws as blocks that follow the camera, detailed near and coarse far | Every terrain | `createTerrain` ([Terrain](../api/terrain.md)) |
| Terrain with full maps in each layer | Each ground layer has its own normal, roughness and occlusion, blended by height | Every terrain | `terrainMaps` and `maps` ([Full material maps](../api/terrain.md#full-material-maps)) |
| Repeats that do not show | Far tiles, variation and hidden repeats keep large ground from showing its pattern | Wide ground and far hills | `farTile`, `hideRepeat` and `variation` in the terrain ([Variation](../api/terrain.md#variation)) |
| Rock that does not stretch on steep ground | The rock layer maps from the sides on steep faces, so cliffs do not streak | Cliffs in a terrain | `steepFaces` |
| Wet ground at the water | Ground darkens and smooths near a water level, with each layer's porosity | Beaches and banks | `wetness` in the terrain, with `porosity` in each layer ([Wet ground](../api/terrain.md#wet-ground)) |
| Objects that blend into the ground | Rocks, walls, steps and roots wear the ground's maps up their foot and hide the hard join | Rocks, walls, steps and roots | `groundPicture` and `groundedMaterial`, and sink each object a little into the ground by hand ([Blending into the ground](../api/ground.md)) |
| Cliffs as meshes on the height field | Mesh cliffs stand on the height field and blend into its ground | Rocky slopes and outcrops | Meshes with `groundedMaterial` ([Blending into the ground](../api/ground.md)) |
| Grass blades made on the GPU | Dense tufts of bent blades build and draw on the GPU, with the preset's share | Every natural ground | `createGrass` ([Grass](../api/grass.md)) |
| Grass in clumps | Tufts in a clump share height, lean and color, so a meadow reads as plants and not a carpet | Every natural ground | `createGrass`, with `clump` for the size of the clumps ([Clumps](../api/grass.md#clumps)) |
| Wind that plants, cloth and water share | One field moves grass, leaves, cloth and water's crests, with gusts and long gusts | Every plant | `createWind`. Plants read the field in a vertex offset, as [sway.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/sway.ts) shows ([Wind](../api/wind.md)) |
| Leaves that look alike at each level | Card levels keep the crown's shape and density far off, and thin cards as they shrink | Trees and foliage seen through levels | `bunx @null3d/cli assets optimize --lod`, and `cardThinning` ([Leaf cards](../concepts/lod.md#leaf-cards)) |
| Levels of detail with a fade | Near meshes give way to lighter ones with a short cross-fade and no pop | Every large scene | `bunx @null3d/cli assets optimize --lod`, or `mesh.setLevels` ([Levels of detail](../concepts/lod.md)) |
| Cluster levels | A large static mesh draws in clusters of triangles, detailed near and coarse far | Large meshes that reach from near to far, such as a cliff | `bunx @null3d/cli assets optimize --clusters` ([Cluster levels](../concepts/lod.md#cluster-levels)) |
| Impostors | Far objects draw as camera-facing cards that blend a few stored views and light from baked normals | Far woods and far crowds of one object | `createImpostors`, with `leafLight` and `receiveShadows` for leaves that let light through ([Impostors](../api/impostors.md#create-the-cards)) |
| Far blocks as one mesh | Many copies of a far mesh draw in one draw for each far grid cell | Forest blocks and skylines of one mesh far off | `mergeFarGeometry` ([Merged far geometry](../api/impostors.md#merged-far-geometry)) |
| Cloth and ropes | Cloth solved near the camera and bent in the vertex shader far off, with thin-surface light | Flags, awnings, laundry, sails and bunting | `createCloth` ([Cloth](../api/cloth.md)) |

## Water and effects

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Rivers and lakes | Water with waves the current carries, depth color, refraction, a soft shore and foam | Still and running water | `createWater` ([Water](../api/water.md)) |
| Ripples and wakes | Boats, falls, fish and feet push ripples across the water | Anything that moves in or falls into the water | `state` in `createWater` or `createOcean`, and `water.state.push` in each frame ([Ripples, wakes and foam with a memory](../api/water.md#ripples-wakes-and-foam-with-a-memory)) |
| Foam with a memory | Foam drifts with the current and thins out | Wakes, falls, weirs and streams | `foam` on each `push`, and `foamLife` in `state` ([Ripples, wakes and foam with a memory](../api/water.md#ripples-wakes-and-foam-with-a-memory)) |
| The water's own reflection | The surface mirrors the scene above it at the preset's resolution and cadence | Every river, lake and sea that gives `camera` | It comes with `createWater` and `createOcean`. `reflectionEvery`, `reflectionFollowsBudget`, `reflectionScale` and `layers` set it ([The water's options](../api/water.md#the-waters-options)) |
| Caustics | Sunlight focuses on the bed in bright lines that follow the ripples | Clear water over a bed that the sun reaches | `water.setCaustics([0.6, 0.55, 0.4])`. They start at 0, which draws none |
| Open sea | A sea of spectral wave bands, transformed on the GPU, with breaking crests and a soft shore | Coasts and ships | `createOcean` ([The ocean](../api/water.md#the-ocean)) |
| Light through the tops of waves | A low sun behind a wave lights its thin crest green, and the light fades as the sun climbs | Seas with a low sun ahead of the camera | `glow: 0.4` in `createOcean` ([Light through the waves](../api/water.md#light-through-the-waves)) |
| Shore waves and wash | The swell slows, stands up and breaks on the beach. The wash runs up the sand and leaves it wet | Beaches and shallow coasts | `shore` in `createOcean`, with the water's depth from `depthAt` ([Shore waves and the wash](../api/water.md#shore-waves-and-the-wash)) |
| The color of deep water | Deep water takes a color of its own that hides the bed, and absorbs light with depth | Every sea, and lakes seen from under the surface | `body` in `createOcean`, and `absorption` in `createUnderwater` ([The color of deep water](../api/water.md#the-color-of-deep-water)) |
| Waterfalls | Falling water that thickens, spreads, turns white and dissolves into mist at its foot | Cliffs and weirs | `createWaterfall` ([Waterfalls](../api/water.md#waterfalls)) |
| The view from under the water | The surface seen from below mirrors the bed and bends the view | A camera that can dive | `createUnderwater` ([The view from under the water](../api/water.md#the-view-from-under-the-water)) |
| Rings of rain on water | Drops ring the surface where they land | Rain over a lake or a river | `rain` on the water, or `water.setRain(amount)` ([Rain on the surface](../api/water.md#rain-on-the-surface)) |
| Particles with soft edges and flipbooks | Spray, smoke, dust, sparks and falling leaves draw with soft intersections and animated sheets | Spray, smoke, dust, sparks and falling leaves | `createParticles`, with `softness` and `flipbook` ([Particles](../api/particles.md)) |
| Lit particles | Smoke, mist, spray and dust take the sun, the sky, lamps and the sun's shadow at each corner of their quads, so they glow in sun and go dark in shade | Smoke, mist, spray, dust and steam | `lit: true`, with `roundness` and `scattering` ([Lit particles](../api/particles.md#lit-particles)) |
| Trails that join up | Neighbouring records join into one smooth strip, for streaks behind cars, jets, blades and birds | Cars, jets, blades and birds | `joined: true` with `follow` ([Trails](../api/particles.md#trails)) |
| Sparks that light what is near them | A particle carries a point light that lights nearby surfaces | Fire, welding and crashes | `lights` in `createParticles` ([Sparks that give light](../api/particles.md#sparks-that-give-light)) |
| Dust and pollen in light | Fine motes show in sunbeams | Sunlit woods, windows and still air | `createParticles` with small sizes and `lit: true`, so they take the light at their place ([Lit particles](../api/particles.md#lit-particles)) |
| Leaves that settle | Leaves fall, land on ground and water, gather, float, go over a fall and blow away again | Ground under trees, gardens, streams and yards | `createLeaves`, with `from` for the crowns that drop leaves and `laid` for leaves that you place ([Leaves that settle](../api/particles.md#leaves-that-settle)) |
| Heat shimmer: air wobbles over hot things | Hot air bends the view behind it | Sunny paving, roofs, sand and fire | `createHeatShimmer` ([Heat shimmer](../api/particles.md#heat-shimmer)) |
| See-through surfaces with no sort | Overlapping blended surfaces draw in any order with no sorting faults | Smoke, glass and leaves that cross each other | `alphaMode: 'blend'` with `blending: 'weighted'` ([Weighted blending](../api/materials.md#weighted-blending)) |
| Gaussian splats | Captured places and objects draw as soft splats | Places and objects captured from photographs | [Gaussian splats](../api/splats.md) |

## Camera and finish

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Tone curve | Bright light rolls off to white with a chosen filmic shape, and the default is AgX Punchy | Every scene | `toneMapping`: `'agx-punchy'` (default), `'agx'`, `'aces'`, `'neutral'` or a custom curve ([Tone mapping](../api/post.md#tone-mapping-and-exposure)) |
| Grade and white balance | One mild grade sets the mood of each time of day, with a three-way grade or a lookup table | Every scene: one mild grade for each time of day | `grading`, or `lut` with a table ([Color grading](../api/post.md#color-grading)) |
| Night sight | Dim things lose color and lean to blue at night, while orange lamplight keeps its color | Moonlit scenes | A `lut` from `assets.lutFromData`, with `lutIntensity` rising as the light leaves the sky. Copy [night-eye.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/night-eye.ts) |
| Automatic exposure | The exposure follows the scene's brightness within narrow limits, without pumping | Routes between sun and shade | `autoExposure` with narrow `minEv` and `maxEv` ([Automatic exposure](../api/post.md#automatic-exposure)) |
| Local exposure | A bright sky and a shaded street both keep detail in one frame | A bright sky over a shaded street. Set `shadows: 1` where black must stay black, and raise `highlights` toward 1 where sunlit white turns gray | `localExposure` ([Local exposure](../api/post.md#local-exposure)) |
| Bloom | Sun glints, lamps and fire glow with a soft halo | Sun glints, lamps and fire. A white wall must not glow | `bloom` ([Bloom](../api/post.md#bloom)) |
| Light brighter than white | Lamps, glints, fire and the sun show brighter than white on an HDR screen, while other screens keep their picture | Lamps, glints, fire and the sun, on an HDR screen | `createEngine({ hdrDisplay: true })` ([Light brighter than white](../concepts/color-management.md#light-brighter-than-white)) |
| Smooth edges | Edges are anti-aliased: FXAA up to High, MSAA on Ultra, or the page's choice | Every scene. `antialias: 'msaa'` for wires, fences, railings, thin twigs and text in the scene | No call: the preset picks FXAA up to High, and MSAA on Ultra ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)) |
| Temporal anti-aliasing | Jittered history calms shimmer on leaves and highlights at some softness | Leaves and highlights that shimmer, where it looks better than MSAA in motion | `taa: true` ([Temporal anti-aliasing](../api/post.md#temporal-anti-aliasing)) |
| Sharpening | A light unsharp mask restores crispness lost to anti-aliasing and upscaling | Every scene. Reduce it when outlines look bright | `sharpen` ([Sharpening](../api/post.md#sharpening)) |
| Vignette | The frame corners darken a little, drawing the eye inward | Every scene, so weak that nobody sees it | `vignette` ([Vignette](../api/post.md#vignette)) |
| Dither | One step of fixed noise after the tone curve keeps smooth gradients from showing bands | Every scene | Nothing to set; the final pass dithers ([Color management](../concepts/color-management.md)) |
| Depth of field | A lens blurs what lies before and behind the focus point | Close shots. With `focusPoint`, the focus can follow a face's eyes. In a wide view, it makes the place look like a toy | `dof`, with `focusDistance` or `focusPoint` ([Depth of field](../api/post.md#depth-of-field)) |
| Motion blur | Fast motion leaves a shutter's streak | Fast scenes, such as races, with a switch for the player | `motionBlur` ([Motion blur](../api/post.md#motion-blur)) |
| Outlines | A slick rim marks an object that the player points at or picks | An object that the player points at or picks | `outline` ([Outlines](../api/post.md#outlines)) |
| A lens for each view | A real lens length sets the field of view and the compression of each view | Every scene with composed views | `camera.setFocalLength(mm)` ([Focal length](../api/cameras.md#focal-length)) |
| Film grain and an anamorphic streak | Slight noise and a horizontal streak from bright lights give a film character | Moody scenes | Copy the [lens kit](lens-kit.md) |
| Chromatic aberration | Color fringes grow at the frame's edges | Damage, speed and some lenses | Copy the [lens kit](lens-kit.md) |
| Reduced motion | Camera shake and scripted motion stop when the sketch checks `preferences.reducedMotion`. Motion blur is a post setting to change there too | Every scene with shake or motion blur | Check `preferences.reducedMotion` and turn shake, scripted motion and `motionBlur` off ([Motion](accessibility.md#motion)) |

The art of the scene decides two more effects of the lens. Color fringes at the edges suit damage and speed, and the [lens kit](lens-kit.md) draws them. Dirt on the lens suits a camera that is part of the story, and it needs a [custom effect](../api/post.md#custom-effects).

## Performance and pipeline

These techniques keep the list above on screen at a frame rate that holds. They are part of the AAA look, not a separate task.

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Quality presets and calibration | The engine picks Low, Medium or High from the device, then calibrates once up to High for the target frame rate. Ultra runs only when the page asks for it | Every scene | Leave the preset to the engine. `createEngine({ preset })` fixes one, and `quality.setPreset` switches in play ([Quality presets](../concepts/quality-presets.md)) |
| Frame-budget governor | When frames run long, the governor lowers the render scale and budgets first, then detail, one step at a time | Phones and tablets. Desktops can turn it on | On by default on phones and tablets. `quality.set({ governor: true })` turns it on elsewhere ([The frame-budget governor](../api/quality.md#the-frame-budget-governor)) |
| Dynamic resolution | The scene draws at a lower render scale when the GPU is slow, then scales the image up | Every scene on a slower device | No call. `minRenderScale` and `maxRenderScale` set the range ([Render scale](../api/quality.md#render-scale)) |
| GPU occlusion culling | Large opaque objects hide what lies wholly behind them before the draw list is built | Large scenes with big blockers | On at High and Ultra on WebGPU desktops. `setOccluder(true)` marks a blocker; WebGL2 has `softwareOcclusion` by option ([Occlusion culling](../concepts/culling.md#gpu-occlusion-culling-on-webgpu)) |
| Warm-up and build ahead | Pipelines build before the frame that needs them, so a preset switch or a new object does not freeze a frame | Every scene, and above all a first view on a phone | `await scene.warmUp()` and `engine.resident(group)` for later groups. The calibration builds the presets' shaders ahead ([Loading screens](loading-screens.md#pipelines-and-warm-up), [Start time](start-time.md)) |
| Fewer shader programs | Shared materials with values set per object or row need fewer pipelines, so a phone starts sooner | Every scene | Share one material and vary its values ([Fewer shader programs](start-time.md#fewer-shader-programs-a-faster-start)) |
| Instance batches | Many copies of one mesh draw in one draw from typed arrays | Many copies of one mesh | `scene.createInstances` ([Instance batches](../concepts/instances.md)) |
| Optimized assets | KTX2 textures and optimized glTF use less download, memory and bandwidth, with roughness mips and levels baked in | Every shipped scene | `bunx @null3d/cli assets optimize <in> <out>`, then `bunx @null3d/cli assets audit` ([Assets pipeline](assets-pipeline.md)) |
| Start budget and first view | A start stays within its download and build budget, and the first view draws before the rest loads | Every scene | List the first view's files in `downloads`, and start the rest after the first frame ([Start time](start-time.md), [Loading screens](loading-screens.md)) |
| Tile memory | Targets that live in one pass stay in the GPU's tile memory on phones, saving memory traffic and power | Every scene on phones and tablets | Nothing to set. The engine discards targets that no later pass reads and takes transient attachments where the browser has them ([Backends](../concepts/backends.md)) |

## Characters and small life

| Technique | What it does | When to use it | Setting |
| --- | --- | --- | --- |
| Skinned characters and morph targets | Characters bend at their joints, and faces move through morph targets | Animated people and animals | `assets.loadGltf`, animation clips and `setMorphWeight` ([Animation](../api/animation.md), [Morph targets](../api/animation.md#morph-targets)) |
| Crowds | Many far characters update less often, and skinned instances share draws | Crowds and distant people | `farAnimationInterval` sets the update cadence ([Crowds](../api/animation.md#crowds)), with instance batches ([Instance batches](../concepts/instances.md)) |
| Joint overrides and look-at | A pose can override one joint, and a head or a lamp can turn to look at a point | Characters that look at things, and props held at a joint | Joint overrides and look-at ([Joint overrides](../api/animation.md#joint-overrides), [Looking at a point](../api/animation.md#looking-at-a-point)) |

## Practices the engine leaves to you

The engine cannot check or draw these. They make as much difference to the look as the techniques above, so apply them on every scene.

| Practice | What to do |
| --- | --- |
| Placement by rules | Write the rules for slope, water, shade and neighbors before you place a plant |
| Effects placed by the same rules | Leaves fall only under trees, and mist lies only in hollows |
| Dressed edges | Grass at walls, leaves in corners, and moss on the shaded side |
| Small life | Birds, fish and insects as instances whose bodies bend in the shader. A sketch moves, turns and drives them; the engine supplies [instance batches](../concepts/instances.md) |
| Composition | Give each view a focal point, clear shapes and quiet areas |
| Trim sheets | Share one texture for cornices, sills and beams |
| Steady texel density | Choose one texel density target for each distance band |
| Scanned materials with light removed | Use CC0 scans, and remove their baked light |
| Correct base colors | Keep base colors in a measured range for the material |
| Crown normals bent outward | New tree models lose this easily, so check each crown |
| Light before color | Review each view in gray before any grade |
| Key, fill and rim light | Turn the sun to suit the main views |
| Focal point | Put the most contrast on the subject |
| Color plan for each time | Choose three to five colors for each time of day |
| Sky and land that agree | One sky drives the light, the fog and the reflections |
| Scale cues | Doors, steps, birds and haze tell the viewer the size of the place |
| Lights with a reason | Each lamp has a cause in the story |
| Quiet areas | Leave places where the eye can rest |
| Composed views | Choose five to eight named views for each scene, each with one subject |
| Photo match | Put each named view beside a photograph of a similar place |
| Fresh-eyes review | Judge full-size pictures with the checklist below, and never only your own |
| Quiet interface | Judge the picture with the interface hidden, then shown |
| Good sound | Give water, wind and sea their sound |
| Weather as one control | One helper sets the fog, the clouds, the wetness and the light together for each mood. Copy [stage.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/stage.ts) |
| Decals along a path | Draw a trail of marks as mesh strips along the path ([Decals](../api/materials.md#decals)) |
| Visual target, then one finished area | Agree on the picture before building, and finish one area to judge the rest by |
| Portrait focus on the eyes | Keep `dof.focusPoint` on the eyes as the head moves, so the background stays blurred |
| A camera that a person seems to hold | Move the point that the camera looks at by a few slow waves, under a tenth of a degree in all, and less with a long lens. Keep the camera's place and horizon level, compare the route with the plain one, and stop the sway when `preferences.reducedMotion` is set |

## What the presets turn off

You do not write a lighter version of the scene. The scene, its art and the light's colors stay the same at every preset. A preset changes how finely the engine computes the techniques and which of them it draws. The only reason is runtime speed: the calibration and the governor move the preset down when the measured frame rate requires it.

- **Low** turns off ambient occlusion, contact shadows, volumetric light, screen-space reflections and screen-space bounce light. It also turns off depth of field, parallax relief, soft particles and the soft edges of shadows. A lookup draws the light under skin in place of the blur. Low draws each cloud layer as a flat plane, only the layer that hides most sky. It uses the analytic sky in place of the physical sky's tables.
- **Low** also lowers settings: fewer shadow cascades and smaller shadow maps, fewer area lights and smaller probe maps. The reflection is a quarter of the size, and level-of-detail fades and point light shadows are off. Low uses FXAA. Full-WebGPU phones and tablets with transient attachments keep MSAA until a frame copies its scene in the middle, and anisotropic filtering stops at 2x.
- **Medium** draws the rest except ambient occlusion. On WebGPU, it also leaves contact shadows and screen-space bounce light off. It draws each cloud layer as a flat plane, draws the light under skin with the lookup, and starts volumetric fog at Medium. Cloud march steps and point light shadows wait for High and Ultra.
- **High and Ultra** draw the full list. They march the clouds, blur the light under skin, and draw the shadows of point lights. They also enable GPU occlusion culling on WebGPU desktops, full ambient occlusion, contact shadows, screen-space reflections and bounce light. Ultra raises the cascade count, shadow map size, hero shadow tile, area lights, anisotropic filtering and reflection scale above High.
- **Medium and above** draw the shadows of far hills from a terrain's height map, with more steps on a higher preset.

[Quality preset tables](../concepts/quality-preset-tables.md) lists the value of every setting at each preset.

The settings that no preset turns off, such as bloom, grading, local exposure, sharpening and the tone curve, draw on every preset. Some of them need [HDR color](../concepts/post-processing.md#effects-on-devices-without-hdr-color), which a few old devices lack. WebGPU's compatibility mode stops at Medium. To test a preset, pass it to `createEngine`, or call `quality.setPreset` during play ([Switching presets](../concepts/quality-presets.md#switching-presets)).

## What the engine does not have

These techniques are not in the engine. Each row says what works today instead. A scene still aims at the AAA look with what the engine has. Use the substitute, and apply every other technique in this guide as it is.

### Light and shadow

| Missing | What works today |
| --- | --- |
| A cached far shadow map for the sun | Far sun cascades redraw at the preset's interval. The sun keeps no cache |
| Hills that shade the sky and the clouds | Far hills shade the land and the lit fog. The sky and the marched clouds take no shade from them |
| Hair shadows from strands | Cut-out hair cards cast shadows from the shadow maps |
| Reflections that follow the hour, and probes lit again by traced rays | `probe.capture()` draws the scene into the probe again. The bounce follows the sun and sky from one bake |
| Nested probe grids, and a second coarse level | One light probe grid serves the place that the camera visits most |
| Shaped light beyond a spot light's still picture, and a moving light mask | A spot light takes a still picture as its `map`. The sun takes none |
| Light grids in two sizes, and sky light over the whole land | One probe grid serves the scene |
| Ambient light by open direction near the camera | A probe grid gives each place its open side, and a custom surface can name its own sky normal. Screen-space occlusion has no direction |
| Light that follows moving walls and carried lamps | The live bounce follows the sun, the moon and the sky from a bake that runs once |
| Later bounces in the probe bake | The bake holds the first bounce of the sun, the sky, lamps and glowing surfaces. Screen-space bounce light adds one more from what is in view |
| Sky visibility in the lit fog | The fog takes one sky light everywhere |
| Several fog layers | One height fog, with `volumes` for mist in one place ([Local fog volumes](../api/environment.md#local-fog-volumes)) |

### Sky and air

| Missing | What works today |
| --- | --- |
| Clouds in front of hills | Marched clouds draw in the sky behind the scene. A cloud sea in front needs a sky layer or a custom effect |
| Rainbow | `scene.setSkyLayer` can draw an arc in the sky |
| Lightning that lights clouds, fog and land together | A drawn bolt stands in for lightning. No flash lights the scene |
| Dry ground under roofs | The weather add-on's `roofs` keeps rain off covered ground. A scene leaves the wet ground and the splashes under them out itself |

### Surfaces, materials and weather

| Missing | What works today |
| --- | --- |
| One material for all tools (OpenPBR) | `materials.standard` and the material layers hold the glTF model |
| Occlusion that fades at glancing angles, and bumps that hide shade | Dark cracks show at a silhouette edge |
| Anisotropic highlights and glints in surface functions | `anisotropy` works on standard materials, and the car paint add-on draws glints. Surface functions have neither |
| Leaf cover kept in small mip levels | Impostors keep their cover, and `alphaToCoverage` smooths the edges. Mip levels take a plain average |
| Parallax relief on terrain layers | `displacementMap` with `parallax: true` works on meshes. Terrain layers do not take it |
| A random turn of the texture for each terrain vertex | Terrain layers hide repeats with `hideRepeat`, `farTile` and `variation` |
| Detail maps, and a second larger texture scale, as standard material options | A surface function can add a second read. Terrain layers have `farTile` |
| Mask-driven layers, height-based blending and three-sided projection on standard materials | Terrain blends four layers by height and maps its rock from the sides with `steepFaces`. A surface function blends other materials |
| Decals that change the normal alone, or the surface's own roughness | A `'gloss'` decal lays a film with a normal map of its own over the surface |
| Puddles that fill from the lowest point | The weather add-on places puddles by noise |
| Running water down surfaces | The weather add-on rings wet ground, and `rain` rings water. Running water is not there |
| Shadows inside deep relief beyond parallax | `parallax: true` draws relief shadows. A second march for deep relief is not there |
| Retroreflection, shiny road signs, and glints on signs | A bright `roughness` and light color come nearest. The car paint add-on draws glints in paint |
| A toon material | Custom `lobe` functions can draw a stylized light |
| Fine grain up close, as a second small texture pair | A surface function adds the second read |
| Displacement by compute, and hardware tessellation | `displacementMap` moves the vertices that the mesh has. Put the relief in the mesh |

### Water, particles, cloth and characters

| Missing | What works today |
| --- | --- |
| Flow maps for the waves of a surface | The current of the shapes carries the waves. The foam of `state` drifts along any `flow` that gives `currentAt` |
| River rapids and their standing waves | `createWater` with `current` or `speed`, `foamMap` and waterfalls |
| Things that float and rock | Read `surfaceHeight` at a few hull points and move the boat in the sketch |
| Plants that move when a body passes | `wind.push` moves the air, and only the three newest pushes last |
| Six-way lit smoke | `flipbook` plays smoke in one light |
| Sorting inside a particle system | `weighted` blending needs no sort for other surfaces |
| Flipbooks blended by motion vectors | `flipbook` cross-fades the frames |
| Particles as meshes or decals | An instance batch for debris. A particle carries a light with `lights` in `createParticles` ([Sparks that give light](../api/particles.md#sparks-that-give-light)) |
| Baked cloth in textures | A vertex offset can read a texture that another tool baked |
| Destruction and cutting of models | A model in parts with a physics library can break |
| Soft bodies | A physics library can move the vertices |
| Plants that can be cut | Hide or change the instances that a cut reaches |
| Eyes and tears | `clearcoat` on the eye gives the wet highlight |
| Wrinkles and sweat, and maps that follow the face's shape | Morph targets move the face, and no map follows them |
| Hair as strands, and hair shading on cards | Cut-out hair cards with `anisotropy` |
| Skin detail: pores and fine hair | `subsurfaceRadius`, sheen and a normal map |
| Secondary motion, and clothes that lag behind | A sketch can drive the joints with springs |
| People in weather: dirt, water and snow on characters | A second set of maps can show the dirty state |
| Crowds with baked poses | Far characters update less often. There are no baked poses |
| Foot placement by a limb solver | Joint overrides and look-at |
| Motion matching | Inertial transitions between clips ([Inertial transitions](../api/animation.md#inertial-transitions)) |

### Large worlds

| Missing | What works today |
| --- | --- |
| Many ground materials, beyond four layers on one terrain | Four layers per terrain, with `farTile` |
| Texture levels streamed by view | The texture memory budget drops levels, and loads are progressive. Levels do not follow the camera |
| A stored picture of the blended ground, and virtual texturing of the ground | Four terrain layers with `hideRepeat`, `farTile` and `variation` |
| One or two layers read per pixel on terrain | A terrain takes four layers at most |
| World streaming by grid cells | Levels stream by distance. There is no grid of world cells |
| HLOD that merges mixed buildings and bakes their textures | `mergeFarGeometry` merges copies of one mesh |
| Erosion and water-cut hills in the height field | Take the height map from a terrain tool |

### Color, output, tools and performance

| Missing | What works today |
| --- | --- |
| Richer screen colors (Display P3) | The canvas is 8-bit sRGB |
| Metering from the light rather than the surface color | Narrow `minEv` and `maxEv` limit the error |
| An exposure compensation curve and a metering mask | Center weights, limits and one `compensation` offset |
| A tone curve with a straight middle, two blended curves, and a natural sunset curve | A custom tone curve in WGSL, or a lookup table, draws one |
| Lens flare and ghosts | The [lens kit](lens-kit.md) has the streak. Ghosts need a custom effect |
| Lens dirt | A custom effect can draw it. The scene's art decides where it belongs |
| Temporal upscaling | The spatial upscaler and render scale do the job. Temporal anti-aliasing softens the picture |
| An even blend between fixed steps for frame pacing | Raise `fixedRate` for steadier steps |
| Spatiotemporal blue noise | Gradient noise inside ambient occlusion and depth of field |
| Exposure check views | Read each picture in gray in an image editor |
| Look checks in tools: wrong surface colors, uneven texel density, picture differences, and a gray and chrome ball scene | Compare colors with published values, and use `bunx @null3d/cli test` for changed pixels |
| A path-traced reference, and a FLIP comparison | `lighting-report` in the command line tool names lighting faults. `bunx @null3d/cli test` counts changed pixels |

## What a browser cannot run

These techniques need GPU features that browsers do not give a page. A web scene must look right without them, because the web build and older phones draw the same scene. Where a device has one, it is not optional either. It is on by default, and only the presets or the quality control turn it off.

| Technique | What a browser blocks | What works today |
| --- | --- | --- |
| Hardware ray tracing for shadows, reflections and bounce light | No browser ships ray hardware, and WebGPU has no ray tracing | The live probe grid, reflection probes, mirrors and screen-space reflections. A ray tree in a compute shader is too slow for every pixel of every frame |
| Surface caches for live bounce light (Lumen, surfels) | The fast form needs ray hardware | The live probe grid with a live sun and sky bounce, and screen-space bounce light near the camera |
| Path-traced light inside skin | The fast form needs ray hardware | `subsurfaceRadius` |
| Mesh shaders and micro-meshes | WebGPU has no mesh shader stage | Cluster levels and mesh pieces. Fine clusters that run in compute are not in the engine |
| Hardware tessellation | WebGPU has no tessellation stage | `displacementMap` moves the vertices that the mesh has |
| Variable-rate shading | WebGPU has no such feature | Effects at half size, such as ambient occlusion, reflections and depth of field |
| Async compute | WebGPU has one queue | Every pass runs in order in one queue |
| Sparse virtual textures and virtual shadow maps | WebGPU has no sparse textures | The texture memory budget and cascaded shadows |
| Neural texture compression | The WebGPU standard has no tensor hardware | KTX2 block-compressed textures |
| Learned upscaling (DLSS, XeSS, MetalFX and neural upscalers) | A page cannot load the vendor libraries | The spatial upscaler, and temporal anti-aliasing |
| Frame generation | A page does not control when the display shows a frame | None. The scene draws each frame |
| Even frame pacing from the display's clock | A page cannot plan when a frame shows | Fixed steps, with `fixedRate` for steadier steps |

## Judge the picture

Compare the scene with a photograph of a similar place. Ask these questions of a full-size picture:

1. Can you name the subject within two seconds?
2. Do shaded areas show detail and some color?
3. Does every object meet the ground with a contact shadow and a believable join?
4. Can you tell stone, wood, metal and water apart by how they reflect light?
5. Are repeats hidden?
6. Do the lens effects go unnoticed until you look for them?
7. Do leaves, water and shiny edges stay calm when the camera moves?
8. At noon, does sunlit white measure about 200 to 225 of 255, and is the 99th percentile above 200? If not, raise the exposure ([Local exposure](../api/post.md#local-exposure)).

## Related pages

- [Lights and exposure](../concepts/lighting.md): units, exposure and clustered lights.
- [The post-processing chain](../concepts/post-processing.md): the order of the effects and their cost.
- [Quality presets](../concepts/quality-presets.md): how the engine fits a scene to a device.
- [Performance](performance.md): how to measure a scene and find its cost.
- [Cookbook](../cookbook/index.md): recipes for common effects.
