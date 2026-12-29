---
id: guides/aaa-look
title: The AAA look
summary: "The rendering techniques of the AAA look, grouped, with when to use it and the setting that turns it on, and what the engine does not have."
---

# The AAA look

Read this guide when you start a scene that must look like the best current games. It lists the engine's techniques, when a scene needs each one, and the setting that turns it on.

These techniques are not optional. Apply every one whose subject your scene contains, wherever the engine and the device can run it. Only a quality preset or the engine's quality control turns one off, while the scene runs, when the measured frame rate requires it.

Many of them are off until you ask, because the engine does not know what your scene contains.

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
- MSAA, which the preset picks, or temporal anti-aliasing. Compare the two on a moving picture: the temporal one calms leaves and softens everything else.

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

| Technique | When to use it | Setting |
| --- | --- | --- |
| Lights in real units | Scenes with a sun and lamps, or a day that passes | `ev100` in `post.set`, with lights in [lux and candela](../api/post.md#lights-in-real-units) |
| Light from the sky | Every outdoor scene | `scene.setEnvironment(await assets.skyEnvironment())` ([The environment](../api/environment.md#the-environment)) |
| Light from an HDRI | Products, rooms and scenes with a fixed hour | `assets.loadEnvironment` and `scene.setEnvironment` ([Environments](../api/assets.md#environments)) |
| Bounce light that follows the sun | Every outdoor scene with shade | `liveBounce: true` in `bakeProbes` ([A bounce that follows the sun](../api/environment.md#a-bounce-that-follows-the-sun)) |
| Lamps and lit windows in the bounce | Night streets, lit rooms, lamps and glowing panels | Set `emissive` and `emissiveIntensity` on the glowing standard materials, and create the point, spot, rectangle and tube lights before `bakeProbes` ([Lamps and lit windows](../api/environment.md#lamps-and-lit-windows)) |
| Reflections that dim in the shade | Wet stone, glass and metal in streets and under trees | It comes with `liveBounce` |
| Bounce light in screen space | Colored surfaces close to each other | No call. The preset sets `bounceRays` ([Quality presets](../concepts/quality-presets.md#the-settings-of-each-preset)) |
| Light maps | Fixed light on fixed walls, such as an interior | `assets.loadLightMap` ([Baked light](../api/assets.md#baked-light)) |
| Reflection probes | Rooms, shaded streets and polished objects | `scene.createReflectionProbe` ([Reflection probes](../api/environment.md#reflection-probes)) |
| Sun shadows | Every sunlit scene | `castShadows: true` on the directional light ([Shadows](../concepts/shadows.md)) |
| Shadow edges that soften with distance | Tall objects in sun, and street lamps | `shadow: { angularSize: 0.0093 }` on the sun, or about `0.06` on a lamp ([Soft edges](../concepts/shadows.md#soft-edges-that-follow-the-distance)) |
| Shadows of far hills and mountains | Land past the shadow distance under a low sun, and mountain shade in the evening air | A terrain gives its height map by itself. Other scenes call `scene.setHeightMap` ([Shadows from a height map](../concepts/shadows.md#shadows-from-a-height-map)). The presets set `landShadowSteps` |
| Ground that casts its own shadow | Ground meshes that are open sheets, over a cellar or under a low sun. Terrain does it by itself | `shadowSide: 'both'` on the ground's material ([Ground that casts shadows](../concepts/shadows.md#ground-that-casts-shadows)) |
| Simple shapes that cast the shadow of detailed ones | Trees and models with many triangles | `colorWrite: false`, `depthWrite: false` and `shadowSide: 'both'` on the simple shape's material ([Objects that only cast shadows](../api/materials.md#objects-that-only-cast-shadows)) |
| Contact shadows | Small objects on the ground | On with the sun's shadows. `contactDistance` sets the reach ([Contact shadows](../concepts/shadows.md#contact-shadows)) |
| One finer shadow for the main subject | A statue, a car or a character close to the camera | `sun.setShadow({ hero: mesh })` ([A hero shadow](../concepts/shadows.md#a-hero-shadow)) |
| Many lamps | Streets, towns and halls | `scene.createPointLight` and `scene.createSpotLight` ([Lights](../api/lights.md)) |
| Area lights | Windows, signs and long tubes | `scene.createRectAreaLight` and `scene.createTubeLight` ([Area lights](../api/lights.md#area-lights)). Rough surfaces take the sun's rough diffuse rule ([Rough surfaces](../api/materials.md#rough-surfaces)) |
| A picture in a lamp's light | Window frames, leaves and patterned lamps | `map` on a spot light ([Spot light maps](../api/lights.md#spot-light-maps)) |
| Ambient occlusion | Every scene | `post.set({ ao: { radius: 0.5 } })` ([Ambient occlusion](../api/post.md#ambient-occlusion)) |

## Sky and air

| Technique | When to use it | Setting |
| --- | --- | --- |
| Physical sky | Every scene with open sky | `scene.setBackground({ atmosphere })` ([The physical sky](../api/environment.md#the-physical-sky)) |
| Air that turns far hills blue | Wide land and sea | `aerialPerspective` in the atmosphere |
| Volumetric clouds | Scenes with open sky | `clouds` in the atmosphere. A thin cloud glows around the sun or the moon behind it. High and Ultra march the clouds ([Layered clouds](../api/environment.md#layered-clouds)) |
| Shadows of the clouds on land and water | Wide land and sea under broken clouds | `scene.setCloudShadows({ distance: 4000 })` ([Shadows of the clouds](../api/environment.md#shadows-of-the-clouds)) |
| Sky light that dims under clouds | Overcast scenes and storms | It comes with `scene.setCloudShadows` ([The light under clouds](../api/environment.md#the-skys-light-under-clouds)) |
| Moon and stars | Night | `moonPosition`, `moonIntensity` and `stars` in the atmosphere |
| True constellations | Nights with a clear, dark sky | `starMap` in the atmosphere, from `assets.starMapFromData` ([A map of the real stars](../api/environment.md#a-map-of-the-real-stars)) |
| One hour for sun, sky, fog and exposure | A day that passes | `timeOfDay(hours)` ([Time of day](../api/environment.md#time-of-day)) |
| Haze and height fog | Every outdoor scene, for distance and scale. Leave the `background` of a fog with a `color` at 0 under a physical sky, or the blue turns gray | `scene.setFog` ([Fog](../api/environment.md#fog)) |
| Volumetric light | Sun between trees, windows, lamps and mist | `volumetric` in the fog ([Volumetric fog](../api/environment.md#volumetric-fog)) |
| Fog in the sky's color | Every outdoor scene with a physical sky and fog: the haze meets the sky in each direction, with the glow around a low sun | Leave `color` out of `scene.setFog` ([Fog in the sky's color](../api/environment.md#fog-in-the-skys-color)) |
| Cloud shade and land shadows in the fog | Wide land and sea under broken clouds with lit fog: rays between clouds and the sun's shadows show in the haze | `scene.setCloudShadows({ distance })` with `volumetric` in the fog; the sun's shadow cascades shade the land inside their reach ([Volumetric fog](../api/environment.md#volumetric-fog)) |
| Local fog volumes and uneven mist | Mist in one hollow, doorway or at a waterfall's foot while the rest of the air stays clear | `volumes` in `scene.setFog` ([Local fog volumes](../api/environment.md#local-fog-volumes)) |
| Mountain shade in the evening air | Low sun over hills or mountains, with fog | `volumetric` in the fog, which reads the terrain's height map ([Shadows from a height map](../api/environment.md#shadows-from-a-height-map)) |
| A layer of your own in the sky, such as an aurora | Northern nights | `scene.setSkyLayer`. The [aurora add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/aurora) is one to copy |

## Surfaces

| Technique | When to use it | Setting |
| --- | --- | --- |
| Full material maps | Every surface near the camera | `map`, `normalMap`, `metalnessRoughnessMap` (roughness in green, metalness in blue) and `aoMap` ([Texture maps](../api/materials.md#texture-maps)) |
| Dry plaster, clay and stone | Walls, unglazed tiles, bare rock and dry earth | `roughness` near 0.9 or above, so the surface looks chalky ([Rough surfaces](../api/materials.md#rough-surfaces)) |
| Warm corners on pale walls | Plaster, pale stone, sand and snow | Nothing to set beyond the occlusion: an `aoMap` or ambient occlusion ([Warm corners](../api/materials.md#warm-corners)) |
| Moss, dirt, rust and worn edges | Old stone, timber, plaster, metal and painted wood | `bunx @null3d/cli assets masks <model.glb> <folder>`, then `surfaceMasks: { texture, moss, dirt, rust, wear }` on `materials.standard` ([Surface masks](../api/materials.md#surface-masks)). Turn it off at run time with `material.setSurfaceMasks(false)` |
| Dark cracks in sunlit stone | Stone, brick, bark, roof tiles and moss with joints or cracks | `aoMapDirectIntensity: 1` with an `aoMap`, or `s.occlusionDirect = 1.0` in your own WGSL. No shadow map can hold cracks this small. Keep the map near white on open faces: one that is dark all over loses sunlight everywhere ([Cracks in direct light](../api/materials.md#cracks-in-direct-light)) |
| Anisotropic filtering | Ground, walls and roofs that the camera sees at a slant | `anisotropy: 8` when you load a texture or a model ([Textures](../api/textures.md#options)) |
| Relief | Paving, bark and stone close to the camera | `displacementMap` with `parallax: true` ([Relief](../api/materials.md#relief)) |
| Repeats that do not show | Long walls, floors and ground of tiled stone, plaster or earth. Leave it off for wood grain, cloth and cut-out cards | `hexTiling: true` ([Hiding a repeating map](../api/materials.md#hiding-a-repeating-map)) |
| Roughness kept in the distance | Every model with a normal map | `bunx @null3d/cli assets optimize` ([The roughness bake](assets-pipeline.md#the-roughness-bake)) |
| Decals | Stains, cracks, leaves and signs on walls and floors | `materials.decal` ([Decals](../api/materials.md#decals)) |
| Stains and gloss films | Oil and water stains, damp patches, wet smears and polished sheens | `materials.decal` with `mode: 'stain'`, `'multiply'` or `'gloss'` ([Decals that change the surface](../api/materials.md#decals-that-change-the-surface)) |
| Clear coat | Car paint, lacquer and glazed tiles | `clearcoat` ([Clear coat and sheen](../api/material-layers.md#clear-coat-and-sheen)) |
| Sheen | Velvet, wool and moss | `sheenColor` |
| Iridescence | Shells, soap and oil | `iridescence` ([Iridescence and anisotropy](../api/material-layers.md#iridescence-and-anisotropy)) |
| Stretched highlights | Brushed metal, hair and polished wood | `anisotropy` on the material |
| Glass, ice and gems | Anything that bends the light behind it | `transmission`, `ior`, `thickness` and `dispersion` ([Transmission](../api/material-layers.md#transmission)) |
| Light through leaves and cloth | Plants, sails, curtains and paper | `diffuseTransmission` ([Light through thin surfaces](../api/material-layers.md#light-through-thin-surfaces)) |
| Tinted shadows | Stained glass, colored filters and thin cloth in sun or lamplight | `shadowTransmission` on the material that casts the shadow ([Tinted shadows](../concepts/shadows.md#tinted-shadows)) |
| Light under the surface | Skin, wax and marble, with a blur on High and Ultra and a soft lookup on Low, Medium and phones | `subsurfaceRadius` ([Light under the surface](../api/material-layers.md#light-under-the-surface)) |
| Glints in paint | Metallic car paint | Copy the [car paint add-on](car-paint.md) |
| Rooms behind windows | Towns and towers | Copy the [facades add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/facades) |
| Wet streets | Rain and the time after it | Copy the [weather add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/weather). Standard surfaces take `wetness` from it or from `material.set` ([Wetness and waterlines](../api/materials.md#wetness-and-waterlines)) |
| Wetness on every material | Wet stone, wood, metal and paint in the rain, after rain | `wetness` on `materials.standard`, with `porosity` from the material or set by hand ([Wetness and waterlines](../api/materials.md#wetness-and-waterlines)) |

## Land, plants and cloth

| Technique | When to use it | Setting |
| --- | --- | --- |
| Terrain with full maps in each layer | Every terrain | `terrainMaps` and `maps` ([Full material maps](../api/terrain.md#full-material-maps)) |
| Repeats that do not show | Wide ground and far hills | `farTile`, `hideRepeat` and `variation` in the terrain |
| Rock that does not stretch on steep ground | Cliffs in a terrain | `steepFaces` |
| Wet ground at the water | Beaches and banks | `wetness` in the terrain, with `porosity` in each layer ([Wet ground](../api/terrain.md#wet-ground)) |
| A waterline band on surfaces other than terrain | Walls, rocks, hulls, posts and steps at a water edge | `wetness: { waterLevel, band }` on `materials.standard` ([Wetness and waterlines](../api/materials.md#wetness-and-waterlines)) |
| Objects that blend into the ground | Rocks, walls, steps and roots | `groundPicture` and `groundedMaterial` ([Blending into the ground](../api/ground.md)) |
| Grass in clumps | Every natural ground | `createGrass`, with `clump` for the size of the clumps ([Clumps](../api/grass.md#clumps)) |
| Wind that plants, cloth and water share | Every plant | `createWind` ([Wind](../api/wind.md)) |
| Levels of detail with a fade | Every large scene | `bunx @null3d/cli assets optimize --lod`, or `mesh.setLevels` ([Levels of detail](../concepts/lod.md)) |
| Cluster levels | Large meshes that reach from near to far, such as a cliff | `bunx @null3d/cli assets optimize --clusters` ([Cluster levels](../concepts/lod.md#cluster-levels)) |
| Impostors | Far woods and far crowds of one object | `createImpostors`, with `leafLight` and `receiveShadows` for leaves that let light through ([Impostors](../api/impostors.md#create-the-cards)) |
| Cloth and ropes | Flags, awnings, laundry, sails and bunting | `createCloth` ([Cloth](../api/cloth.md)) |

## Water and effects

| Technique | When to use it | Setting |
| --- | --- | --- |
| Rivers and lakes with foam and refraction | Still and running water | `createWater` ([Water](../api/water.md)) |
| Caustics | Clear water over a bed that the sun reaches | `water.setCaustics([0.6, 0.55, 0.4])`. They start at 0, which draws none |
| Open sea | Coasts and ships | `createOcean` ([The ocean](../api/water.md#the-ocean)) |
| The color of deep water | Every sea, and lakes seen from under the surface | `body` in `createOcean`, and `absorption` in `createUnderwater` ([The color of deep water](../api/water.md#the-color-of-deep-water)) |
| Waterfalls | Cliffs and weirs | `createWaterfall` ([Waterfalls](../api/water.md#waterfalls)) |
| The view from under the water | A camera that can dive | `createUnderwater` ([The view from under the water](../api/water.md#the-view-from-under-the-water)) |
| Rings of rain on water | Rain over a lake or a river | `rain` on the water ([Rain on the surface](../api/water.md#rain-on-the-surface)) |
| Mirror images of what is in view | Wet stone, polished floors and water | `post.set({ ssr: {} })` ([Screen-space reflections](../api/post.md#screen-space-reflections)) |
| True mirrors | Still pools and mirrors | A pass of kind `'reflection'` ([Reflection passes](../api/render.md#reflection-passes)) |
| Particles with soft edges and flipbooks | Spray, smoke, dust, sparks and falling leaves | `createParticles`, with `softness` and `flipbook` ([Particles](../api/particles.md)) |
| Leaves that settle | Ground under trees, gardens, streams and yards | `createLeaves`, with `from` for the crowns that drop leaves and `laid` for leaves that you place ([Leaves that settle](../api/particles.md#leaves-that-settle)) |
| See-through surfaces with no sort | Smoke, glass and leaves that cross each other | `alphaMode: 'blend'` with `blending: 'weighted'` ([Weighted blending](../api/materials.md#weighted-blending)) |
| Gaussian splats | Places and objects captured from photographs | [Gaussian splats](../api/splats.md) |

## Camera and finish

| Technique | When to use it | Setting |
| --- | --- | --- |
| Tone curve | Every scene | `toneMapping`. The default is `'agx-punchy'` ([Tone mapping](../api/post.md#tone-mapping-and-exposure)) |
| Grade and white balance | Every scene: one mild grade for each time of day | `grading`, or `lut` with a table ([Color grading](../api/post.md#color-grading)) |
| Night sight: dim things lose color and lean to blue, and lamps keep theirs | Moonlit scenes | A `lut` from `assets.lutFromData` that changes the dim colors but not the orange of lamplight, with `lutIntensity` rising as the light leaves the sky. Copy [night-eye.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/night-eye.ts) |
| Automatic exposure | Routes between sun and shade | `autoExposure` with narrow `minEv` and `maxEv` ([Automatic exposure](../api/post.md#automatic-exposure)) |
| Local exposure | A bright sky over a shaded street. Set `shadows: 1` where black must stay black, and raise `highlights` toward 1 where sunlit white turns gray | `localExposure` ([Local exposure](../api/post.md#local-exposure)) |
| Bloom | Sun glints, lamps and fire. A white wall must not glow | `bloom` ([Bloom](../api/post.md#bloom)) |
| Smooth edges | Every scene | No call. The preset picks MSAA or FXAA ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)) |
| Temporal anti-aliasing | Leaves and highlights that shimmer, where it looks better than MSAA in motion | `taa: true` ([Temporal anti-aliasing](../api/post.md#temporal-anti-aliasing)) |
| Sharpening | Every scene. Reduce it when outlines look bright | `sharpen` ([Sharpening](../api/post.md#sharpening)) |
| Vignette | Every scene, so weak that nobody sees it | `vignette` ([Vignette](../api/post.md#vignette)) |
| Depth of field | Close shots. In a wide view, it makes the place look like a toy | `dof` ([Depth of field](../api/post.md#depth-of-field)) |
| Motion blur | Fast scenes, such as races, with a switch for the player | `motionBlur` ([Motion blur](../api/post.md#motion-blur)) |
| Outlines | An object that the player points at or picks | `outline` ([Outlines](../api/post.md#outlines)) |
| A lens for each view | Every scene with composed views | `camera.setFocalLength(mm)` ([Focal length](../api/cameras.md#focal-length)) |
| Film grain and an anamorphic streak | Moody scenes | Copy the [lens kit](lens-kit.md) |
| A camera that a person seems to hold | Slow tours and scenic shots | Move the point that the camera looks at by a few slow waves, under a tenth of a degree in all, and less with a long lens. Leaves and thin lines flicker more, so compare it with the plain route |

The art of the scene decides two more effects of the lens. Color fringes at the edges suit damage and speed, and the [lens kit](lens-kit.md) draws them. Dirt on the lens suits a camera that is part of the story, and it needs a [custom effect](../api/post.md#custom-effects).

Some people get sick from motion on the screen. Turn camera shake and motion blur off when `preferences.reducedMotion` is true ([Accessibility](accessibility.md#motion)).

## What the presets turn off

You do not write a lighter version of the scene. The presets do this work:

- **Low** turns off ambient occlusion, contact shadows, volumetric light and screen-space reflections. It also turns off screen-space bounce light, depth of field, relief, soft particles and the soft edges of shadows.
- **Medium** draws them all but ambient occlusion. On WebGPU, it also leaves contact shadows and screen-space bounce light off.
- **High and Ultra** draw them all. Only these two march the clouds, blur the light under skin and draw the shadows of point lights.

Every preset keeps the height-map far shadow on where a terrain has a height map. Its trace takes 16 steps on Low, 20 on Medium, 24 on High and 32 on Ultra. Only Medium and above draw it in the volumetric fog, since Low draws no volumetric fog.

Low and Medium turn off the subsurface blur. The lookup form of light under the surface draws there instead, on every GPU path and on both color paths.

[Quality preset tables](../concepts/quality-preset-tables.md) lists each setting.

The settings that no preset turns off, such as bloom, grading and local exposure, draw on every preset. Some of them need [HDR color](../concepts/post-processing.md#effects-on-devices-without-hdr-color), which a few old devices lack. To test a preset, pass it to `createEngine`, or call `quality.set` during play ([Switching presets](../concepts/quality-presets.md#switching-presets)).

## What the engine does not have

These techniques are missing. Some have a substitute.

| Missing | What to use |
| --- | --- |
| Several fog layers | One height fog, with `volumes` for local additions ([Local fog volumes](../api/environment.md#local-fog-volumes)). There is no second fog layer |
| Light profiles of real lamps (IES) | Draw the profile into a picture, and give it to a spot light as its `map` |
| Particles that take light and shadow | Color each effect for its place. The leaves of `createLeaves` take both |
| Trails and ribbons | Lines, or a mesh that you update |
| Shared masks for moss, dirt and worn edges | A [surface function](../shaders/surface-functions.md) with noise and slope |
| Detail maps on standard materials | A surface function |
| Hair, eyes and skin detail | Cut-out cards with `anisotropy`, and `subsurfaceRadius` |
| Lens flares | The streak of the lens kit |
| Wide color and HDR output | Nothing. The canvas is 8-bit sRGB |
| Hardware ray tracing | A live bounce, reflection probes, mirrors and screen-space reflections. Browsers do not give a page the ray hardware |
| Mesh shaders | Cluster levels. Browsers do not give a page this GPU stage |
| Learned upscaling | The spatial upscaler, which the presets run |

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
