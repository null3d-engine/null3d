---
id: api/materials
title: Materials
summary: "standard, unlit, shader, shadowCatcher; every option."
---

# Materials

A material sets how the surfaces of the objects that use it look. `materials.standard` makes a lit material, and `materials.unlit` makes one that ignores lights. Create materials in the setup, and share each one between the objects that look alike. The material factories are in [resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, page }) => {
  // A camera and lights, as on the Scene page, go here.
  const paint = materials.standard({ color: '#e8554e', roughness: 0.35 });
  const chrome = materials.standard({ color: '#d8dce4', metalness: 1, roughness: 0.2 });
  const lamp = materials.unlit({ color: '#ffd35c' });
  const car = scene.createMesh({ mesh: geometry.box({ width: 2, height: 1, depth: 4 }), material: paint });
  scene.createMesh({ mesh: geometry.box({ width: 2.1, height: 0.2, depth: 0.2 }), material: chrome, parent: car, position: [0, -0.3, 2] });
  scene.createMesh({ mesh: geometry.sphere({ radius: 0.2 }), material: lamp, parent: car, position: [0, 0.6, 2] });

  // The page picks a color: every object that uses the material changes.
  page.onMessage((type, data) => {
    if (type === 'paint') paint.set({ color: data as string });
  });
});
```

## The materials

| Factory | How it looks |
| --- | --- |
| `materials.standard(options)` | Lit by the scene's lights, with glTF's metallic-roughness model |
| `materials.unlit(options)` | Its color as it is, whatever the lights. The exposure and the tone mapping still apply to it. |
| `materials.shader(options)` | A standard material whose WGSL changes its look before the engine lights it, or moves its vertices |
| `materials.shadowCatcher(options)` | Only the shadows that fall on it |
| `materials.decal(options)` | A standard material that a box projects onto the surfaces inside it ([Decals](#decals)) |

Without lights, a standard material draws black, apart from its emissive color. [Lights](lights.md) explains how light colors and intensities shade it. The factories are in [resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts), the material row in [materials.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/materials.rs), and the standard material's template in [lit.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lit.wgsl).

Every material on this page draws on WebGPU, WebGPU's compatibility mode and WebGL2.

## Material names

Every create call takes a `name`, and `material.name` gives it. The scene's [lighting report](scene.md#the-lighting-report), its warnings and its errors show it, so a test can find a material by its name. The name is fixed when the material is created.

A material from a model file takes the file's name for it. A material without a name shows as `material <n>`, with its number among the engine's materials.

<details>
<summary>Technical details: how the GPU paths differ</summary>

The layer, transmission, decal and alpha shaders build from the standard material's templates for each path. On the 8-bit path, the copy of the opaque scene that transmission reads is an sRGB texture. The copy writes the decoded color, so the blurred levels average linear color. A weighted surface draws farthest first where a device cannot draw into 16-bit float targets. [shaders.toml](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/shaders.toml) lists each path's builds.

</details>

## Standard values

![Fifteen spheres of one color: roughness rises left to right, metalness top to bottom.](../images/api/materials/standard-grid.webp)

Roughness and metalness.

| Option | Range | Default | What it does |
| --- | --- | --- | --- |
| `color` | A [color](#color) | White | The base color: the color of diffuse light, and of a metal's reflections |
| `opacity` | 0 to 1 | 1 | How opaque the surface is. The `mask` alpha mode tests it, and the `blend` alpha mode blends with it |
| `alphaCutoff` | 0 to 1 | 0.5 | With the `mask` alpha mode, the alpha below which the surface draws nothing |
| `metalness` | 0 to 1 | 0 | 0 is a surface such as paint or plastic, and 1 is a metal |
| `roughness` | 0 to 1 | 1 | 0 is a mirror finish with a small, sharp highlight, and 1 is dry and fully matte. See [Rough surfaces](#rough-surfaces) |
| `wetness` | A wetness object | Dry | Rain-wetness and a waterline band on the surface. See [Wetness and waterlines](#wetness-and-waterlines) |
| `emissive` | A [color](#color), which may go past 1 | Black | Light that the surface gives off itself, whatever the lights |
| `emissiveIntensity` | 0 or more | 1 | The factor of the emissive color |
| `normalScale` | Two finite numbers | `[1, 1]` | How strongly the normal map bends normals along u and v |
| `bumpScale` | A finite number | 1 | How strongly the bump map bends normals. Negative values turn bumps into dents |
| `displacementScale` | A finite number | 1 | How far the displacement map's white moves a vertex, in the mesh's units |
| `displacementBias` | A finite number | 0 | How far the displacement map moves every vertex, added to its height's share |
| `aoMapIntensity` | 0 or more | 1 | How much the occlusion map darkens the ambient light |
| `aoMapDirectIntensity` | 0 to 1 | 0 | How much the occlusion map also shades direct light. See [Cracks in direct light](#cracks-in-direct-light) |
| `lightMapIntensity` | 0 or more | 1 | The factor of the light map's light. A baked light map's `scale` multiplies it where the shader reads it |
| `lightMapMinRadiance` | 0 or more | 0 | The least light that the light map's texels draw, in the file's decoded light. It lifts a bake's darkest texels without a re-bake |
| `lightMapOffset` | Two numbers | `[0, 0]` | Where the light map's texture coordinates start |
| `lightMapRepeat` | Two numbers | `[1, 1]` | How the light map's texture coordinates stretch |
| `lightMapDecode` | `srgb` or `rgbm` | `srgb` | How the engine reads the light map's texels. `rgbm` decodes Needle's light maps; load that texture with `colorSpace: 'linear'`. Change it with a light map of the other kind that [`setMaps`](#changing-the-maps) gives |
| `ior` | 1 or more | 1.5 | The index of refraction of the non-metallic part. It sets how much light the surface reflects head on |
| `specularIntensity` | 0 to 1 | 1 | The strength of the non-metallic part's specular reflection, at every angle |
| `specularColor` | A [color](#color), or linear components of 0 or more | White | Tints the non-metallic part's specular reflection head on |
| `envIntensity` | 0 or more | 1 | The factor of the light around the surface: the scene environment's light and the reflection probes' light, their reflections and their diffuse light alike. It multiplies the intensity that `scene.setEnvironment` gives. It does not scale the light probe grid |
| `probeReflections` | `true` or `false` | `true` | Whether the surface takes the reflections and diffuse light of the scene's [reflection probes](../concepts/environment.md#reflection-probes) where it lies in their boxes. `false` leaves it the environment's light alone. |
| `environmentDiffuse` | `true` or `false` | `true` | Whether the surface takes the diffuse light of the environment, the reflection probes and the light probe grid. `false` drops it and keeps their reflections, for a surface whose light map holds that light. It keeps the [screen-space bounce light](../concepts/post-processing.md#screen-space-bounce-light), which `quality.set({ bounceRays: 0 })` turns off. See [Indoor metals](../guides/baked-light-data.md#indoor-metals) |
| `transmission` | 0 to 1 | 0 | How much of the light behind the surface passes through it, for glass and clear water. See [Transmission](material-layers.md#transmission) |
| `thickness` | 0 or more | 0 | The thickness of the volume under a surface that lets light through, in the mesh's own units |
| `attenuationColor` | A [color](#color) | White | The color that white light takes inside the volume over `attenuationDistance` |
| `attenuationDistance` | Above 0 | `Infinity` | The distance in world units over which light inside the volume takes `attenuationColor` |
| `diffuseTransmission` | 0 to 1 | 0 | How much of the surface's diffuse light passes through to its other side, for leaves, petals and ears. See [Light through thin surfaces](material-layers.md#light-through-thin-surfaces) |
| `diffuseTransmissionColor` | A [color](#color) | White | Tints the light that passes through to the other side |
| `shadowTransmission` | A [color](#color) | Black | The color that the light a shadow of this surface lets through takes, for stained glass, colored filters and thin cloth. Black casts the ordinary gray shadow. A decal has no such option: it casts no shadow. See [Tinted shadows](../concepts/shadows.md#tinted-shadows) |
| `subsurfaceRadius` | 0 or more, in meters | 0 | How far light spreads under the surface, for skin, wax, jade and marble. A blur on High and Ultra, and a pre-integrated lookup where the blur is off. See [Light under the surface](material-layers.md#light-under-the-surface) |
| `subsurfaceColor` | A [color](#color) | White | Each color channel's share of `subsurfaceRadius` |
| `clearcoat` | 0 to 1 | 0 | How much of a thin, shiny coat covers the surface, as on car paint or varnish. See [Clear coat and sheen](material-layers.md#clear-coat-and-sheen) |
| `clearcoatRoughness` | 0 to 1 | 0 | How rough the coat is |
| `clearcoatNormalScale` | Two finite numbers | `[1, 1]` | How strongly the coat normal map bends the coat's normals along u and v |
| `sheenColor` | A [color](#color) | Black | The color of the soft glow of cloth and velvet at grazing angles. Black gives none |
| `sheenRoughness` | 0 to 1 | 1 | How wide the sheen spreads |
| `iridescence` | 0 to 1 | 0 | How much a thin film above the surface tints its reflection, as on a soap bubble or a beetle's shell. See [Iridescence and anisotropy](material-layers.md#iridescence-and-anisotropy) |
| `iridescenceIor` | 1 or more | 1.3 | The thin film's index of refraction |
| `iridescenceThicknessRange` | Two thicknesses in nanometers | `[100, 400]` | The film's thinnest and thickest parts, which its map mixes between |
| `anisotropy` | 0 to 1 | 0 | How far the specular reflection stretches along one direction, as on brushed metal. See [Iridescence and anisotropy](material-layers.md#iridescence-and-anisotropy) |
| `anisotropyRotation` | Radians | 0 | The direction along which the reflection stretches |
| `uvTransform` | An offset, a repeat and a rotation | None | Where every map sits on the texture coordinates |
| `mapUvTransforms` | A transform for a map, by the map's option name | None | Where one map sits, where it differs from the others |
| `hexTiling` | `true` or `false`, or settings for `strength` and `scale` | false | Reads each surface map through three rotated, shifted copies, so a repeat stops showing. Set it on tiled stone, plaster and ground. See [Hiding a repeating map](#hiding-a-repeating-map) |

A number that takes 0 or more, or 1 or more, stops at the largest 32-bit float, about 3.4e38. So do the two thicknesses of `iridescenceThicknessRange`. Every other number stays within that float on either side, such as `anisotropyRotation`, each number of a scale or a texture transform, and the depth bias.

The engine holds a depth bias's `constant` as a 32-bit whole number on both GPU paths. WebGPU takes it as such a number. WebGL2 takes a fraction, and gets the whole number that the engine holds. A constant past the range of 32-bit whole numbers moves the surface as far as the end of the range does.

The material's values reach the GPU as 32-bit floats. A number a little past the largest 32-bit float rounds to that float there, such as 3.4028235e38, which is how Rust and numpy print it. A number that rounds past that float would be infinity there. A development build refuses such a number, as [Ranges](#ranges) says.

The next page, [Material layers](material-layers.md), explains the specular, transmission, diffuse transmission and layer values. The two diffuse transmission values follow glTF's `KHR_materials_diffuse_transmission`. A metal takes its color from what it reflects. Without an environment, a smooth metal shows little more than its highlights, so give the scene one with [`scene.setEnvironment`](environment.md#the-environment).

### Rough surfaces

Plaster, clay and dry stone look flat and chalky, because the small facets of the surface shade each other. The standard material draws that look from its `roughness`.

- With the sun behind the camera, a rough wall is brighter than a smooth one of the same color. A round shape looks flatter.
- Against the sun, the same wall is darker.
- A smooth surface keeps almost plain diffuse light. Only a thin curved rim changes a little, because the engine treats it as rougher to keep its highlight steady.
- The change moves light from one direction to another. It never makes the surface brighter on the whole, so the light from the sky needs no change.

So give plaster, clay, bare stone and unglazed roof tiles a `roughness` near 0.9 or above. Polished stone and paint go lower.

<details>
<summary>Technical details: the diffuse model</summary>

The model is Oren and Nayar's in Fujii's form, with an energy term after the EON paper by Portsmouth, Kutz and Hill. The tilt of the facets comes from the roughness, by the same distribution that shapes the highlight. The sun, the directional, point and spot lights use it. Rectangle and tube lights average the same factor over the light, weighted by the light's cosine. A small light then matches a directional light from that direction. A wide light blends the directions it covers. Their diffuse light leaves out the share that the specular layer reflects. Ambient light and light that passes through a surface keep Lambert's law. `rough_diffuse` in [`lighting.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/lighting.wgsl) holds the formula, and [`area_lights.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/area_lights.wgsl) averages it over the light.

</details>

### Wetness and waterlines

`wetness` darkens and glosses any standard surface that rain touches. It also draws a waterline band where a surface meets water: walls, rocks, hulls, posts, steps and bridges as well as the ground. It takes an object:

| Field | Range | Default | What it does |
| --- | --- | --- | --- |
| `amount` | 0 to 1 | 0 | How wet the surface is away from a water level: 0 is dry and 1 is soaked |
| `waterLevel` | A finite world height | None | The water's height in world units. Every part of the surface at or below it is soaked, and the parts above it dry over `band`. Leave it out for no waterline |
| `band` | Above 0 | 1.5 | The world units above `waterLevel` over which the damp surface dries. A noise in world space moves the band's upper edge and leaves the water line alone |
| `porosity` | 0 to 1 | The surface's own | How much water darkens the surface's color: 0 barely darkens a glazed or polished surface while the film still lowers its roughness, and 1 darkens a porous stone or bare wood most. Left out, the surface's roughness times 1 minus its metalness sets it at each pixel, after its maps |
| `roughness` | 0 to 1 | 0.16 | The perceptual roughness of the soaked surface. The film is satin rather than a mirror, so wet stone and wood do not look plastic. A surface already smoother than this keeps its roughness |

The surface is as wet as the wetter of `amount` and the waterline's band. Wet ground follows the same albedo and roughness law ([Wet ground](terrain.md#wet-ground)); the terrain also wets low height texels first and flattens its relief. Water in the pores sends light through the body more times before it leaves. So `baseColor` darkens by `pow(body, 0.6 × wet × porosity)`, where `body` is the color mixed 30% toward its own luminance. Dark texels therefore darken more than pale ones, the hue deepens, and the texture and normal map stay. The film lowers roughness toward `roughness` and never raises it, which gives the surface changed highlights without turning it into a mirror.

```ts
const sea = 0;
const brick = materials.standard({ map: brickMap, roughness: 0.85 });
brick.set({ wetness: { waterLevel: sea, band: 1.5 } });
// Rain on a wall above the water, with the same material:
brick.set({ wetness: { amount: 0.7 } });
```

A `set` call with `wetness` replaces the whole object, and the fields that it leaves out take their defaults. To dry a surface, set `{ wetness: { amount: 0 } }`, which also removes its waterline. Every standard material takes the values, including materials loaded from a model and standard materials made with `materials.shader`: call `material.set({ wetness })` on them. A custom surface function's returned surface takes the wetness after the function returns, so a surface that changes `baseColor` or `roughness` is still wetted.

[`@null3d/water`](water.md) and the terrain draw the water itself. For puddles, rain rings and a planar mirror on ground, the [weather add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/weather) keeps its own wet surface block. The same add-on drives this standard wetness from its look: `wet.apply(material, { waterLevel, band })` writes its rain as `amount` and its darkening as `porosity`, and a later `wet.set` takes another `wet.apply` call.

```ts
import { createWetSurface } from '../../addons/weather/index';

const wet = createWetSurface(ctx);
const stone = materials.standard({ map: stoneMap, roughness: 0.9 });
wet.apply(stone, { waterLevel: 0, band: 1.5 });
// When the rain changes:
wet.set({ rain: 0.4 });
wet.apply(stone, { waterLevel: 0, band: 1.5 });
```

## Color

`color`, `emissive` and `specularColor` take an sRGB color. That is a hex string such as `'#4a8cff'` or `'#48f'`, a number such as `0x4a8cff`, or three linear components. The engine converts the color to linear once, when the call receives it. Any other value, such as the name `'red'`, throws [E1204](../errors/E1204.md).

Linear components run from 0 to 1. `emissive` and the `color` of an unlit material are light themselves, so theirs run from 0 to 65504. The components of `specularColor` take any number from 0 to the largest 32-bit float, as glTF allows. The shader limits the reflectance that it gives to 1. `set`, `setUniform` and an animation's track take each color in the same range. See [The range of a color](../concepts/color-management.md#the-range-of-a-color).

For a glowing surface, give the hue in `emissive`, from 0 to 1. Give the strength in `emissiveIntensity`, as glTF files and three.js do. `emissive: [4, 1, 0]` and `emissive: [1, 0.25, 0], emissiveIntensity: 4` draw the same.

## Texture maps

Maps are textures that vary a material across a surface. `assets.loadTexture` and the `textures` calls make them, as [Textures](textures.md) explains. Give color maps the `srgb` color space and data maps the `linear` one.

```ts
// sketch.ts
const [color, packed, bumps] = await Promise.all([
  assets.loadTexture('/brick-color.png'),
  assets.loadTexture('/brick-orm.png', { colorSpace: 'linear' }),
  assets.loadTexture('/brick-normal.png', { colorSpace: 'linear' }),
]);
const brick = materials.standard({
  map: color,
  metalnessRoughnessMap: packed,
  aoMap: packed,
  normalMap: bumps,
  uvTransform: { repeat: [4, 2] },
});
```

| Option | Material | Channels | What it does |
| --- | --- | --- | --- |
| `map` | Both | RGBA, sRGB | Multiplies `color`, and its alpha multiplies `opacity` |
| `metalnessRoughnessMap` | Standard | G and B, linear | Green multiplies `roughness`, and blue multiplies `metalness`, as glTF packs them |
| `normalMap` | Standard | RGB, linear | Bends normals in tangent space, scaled by `normalScale` |
| `bumpMap` | Standard | R, linear | Bends normals by the change of its heights, scaled by `bumpScale`. See [Relief](#relief) |
| `displacementMap` | Standard | R, linear | Moves each vertex along its normal, by `displacementScale` and `displacementBias`. See [Relief](#relief) |
| `aoMap` | Standard | R, linear | Darkens the ambient light by `aoMapIntensity`, and [direct light in cracks](#cracks-in-direct-light) by `aoMapDirectIntensity` |
| `surfaceMasks` | Standard | RGBA, linear | Its texture fills the occlusion map slot with curvature, porosity and lowness beside occlusion, and runs the moss, dirt, rust and wear rules. See [Surface masks](#surface-masks) |
| `emissiveMap` | Standard | RGB, sRGB | Multiplies `emissive` times `emissiveIntensity` |
| `lightMap` | Standard | RGB | Adds baked light to the ambient light, times `lightMapIntensity` |
| `lightMapDirection` | Standard with `lightMap` | RGB, linear | The light map's own texture, whose second mip level holds each texel's light direction. It bends the light with the normal |
| `specularIntensityMap` | Standard | A, linear | Its alpha multiplies `specularIntensity` |
| `specularColorMap` | Standard | RGB, sRGB | Multiplies `specularColor` |
| `diffuseTransmissionMap` | Standard with `diffuseTransmission` | A, linear | Its alpha multiplies `diffuseTransmission` |
| `diffuseTransmissionColorMap` | Standard with `diffuseTransmission` | RGB, sRGB | Multiplies `diffuseTransmissionColor` |
| `transmissionMap` | Standard with `transmission` | R, linear | Its red multiplies `transmission`, sampling the specular intensity slot's texture array at a layer of its own |
| `thicknessMap` | Standard with `transmission` | G, linear | Its green multiplies `thickness`, sampling the specular color slot's texture array at a layer of its own |
| `clearcoatMap`, `clearcoatRoughnessMap`, `clearcoatNormalMap`, `sheenColorMap`, `sheenRoughnessMap` | Standard | See [Maps of the layers](material-layers.md#maps-of-the-layers) | The maps of the clear coat and the sheen, in place of the light map and the specular maps |
| `iridescenceMap`, `iridescenceThicknessMap`, `anisotropyMap` | Standard | See [Maps of iridescence and anisotropy](material-layers.md#maps-of-iridescence-and-anisotropy) | The maps of the thin film and the stretched lobe, in the same places |

A material with `diffuseTransmission` takes the two diffuse transmission maps in the places of the specular maps, and takes no specular maps. A material without it, or with a clear coat, a sheen, iridescence or anisotropy, takes no diffuse transmission maps. Development builds throw [E1217](../errors/E1217.md) for either.

A material with `transmission` may take `transmissionMap` and `thicknessMap` beside the specular maps or the layers' maps, except for a few pairs that share a texture array. The pairs that clash are `transmissionMap` with `clearcoatNormalMap` or `iridescenceThicknessMap`, and `thicknessMap` with `specularColorMap`, a sheen map or `anisotropyMap`. Two maps of one slot draw together only when their images have one size and format. Development builds throw E1217 for those pairs, and for the two maps without `transmission`.

<details>
<summary>Technical details: which maps share a texture array</summary>

| Array of the slot | Maps that may fill it | Clashes that throw E1217 |
| --- | --- | --- |
| Specular intensity | `specularIntensityMap`, `transmissionMap`, `clearcoatNormalMap`, `iridescenceThicknessMap` | `transmissionMap` with `clearcoatNormalMap` or `iridescenceThicknessMap` |
| Specular color | `specularColorMap`, `thicknessMap`, `sheenColorMap`, `sheenRoughnessMap`, `anisotropyMap` | `thicknessMap` with `specularColorMap` (sRGB and linear never share an array), or with a sheen map or `anisotropyMap` |

</details>

[`setMaps`](#changing-the-maps) changes a material's maps after you create it. A mesh needs texture coordinates to show them, and a mesh without them draws the material without its maps. A map reads the set of coordinates that its texture's `uvSet` names. Light maps usually use the second set, so load one with `assets.loadLightMap(url, { uvSet: 1 })`, or give its texture `uvSet: 1` where another call loads it.

A mesh without a second set gives its first set to such a map.

A light map adds baked light to the ambient light. A bake often places its light map on each mesh with its own scale and offset, which `lightMapOffset` and `lightMapRepeat` give; the other maps keep their coordinates. A light map's file scale takes a number of the material's row beside the map's transforms, and wetness takes the last vector of 16 bytes, which puts the row at 640 bytes.

A light map lights the diffuse color alone, so a metal takes nothing from it. By default, a light-mapped surface also takes the diffuse light of the environment and the probes. three.js does the same. `environmentDiffuse: false` drops that diffuse light and keeps the reflections, so the map's light does not count twice.

The option keeps the [screen-space bounce light](../concepts/post-processing.md#screen-space-bounce-light), which is not the environment's light. Where the bake holds the room's bounced light, the bounce light adds it a second time. Where that shows, turn it off for the page with `quality.set({ bounceRays: 0 })`.

[Indoor metals](../guides/baked-light-data.md#indoor-metals) shows a room lit this way.

A directional light map also stores the light's direction at each texel. Give the map's `directionTexture`, which is the light map's own texture, as `lightMapDirection`. The material's normal map then bends the baked light, so relief faces the light of the bake and turns away from it. A light map is fixed to the mesh and its bake. `hexTiling` leaves a material with a `lightMap` or `lightMapDirection` on the plain read, so the baked light and the color map keep the same coordinates.

A direction below the surface or of zero length does not darken the light. The weight is `(1 + s·u) / (1 + n·u)`. Here `n` is the mesh's unit normal.

With flat shading it is the triangle's face normal, and on a double-sided back face it is turned toward the camera. The shaded normal after the normal map is `s`.

The stored direction is `d`. Its mirror into the mesh's hemisphere is `m`. The lean of `m` toward `n`, when `d` is shorter than a quarter of unit length, is `v`. The unit vector `u` is `v` divided by its length.

[The direction's weight](../guides/baked-light-data.md#the-directions-weight) gives the steps. The direction sits in the texture's second mip level, at half the radiance's sides, and the engine reads the radiance at level 0 alone.

`assets.loadLightMap` reads a directional map from a [baked light file](../guides/baked-light-data.md). A material made from a model for Needle's viewer takes that model's light maps with their RGBM decode.

A normal map takes its frame from the mesh's tangents when the mesh has them, as `geometry.fromArrays` with `computeTangents` makes them. Otherwise the shader finds the frame from how the positions and the coordinates change between pixels.

Until a map's image reaches the GPU, the material draws as without that map.

On WebGL2, the maps of one material share at most six textures on the GPU. Maps with the same size, format and sampling count once, so a material rarely reaches the limit. [Texture arrays](textures.md#texture-arrays) says which maps a material drops past it.

### Warm corners

Light that enters a corner bounces between its walls before it comes out, and each bounce takes the color of the walls. So the shade in the corner of a cream wall is warm and light. A dark surface gives almost no light back, and its corner stays dark.

A [light probe grid that holds later bounces](environment.md#light-that-bounces-on) has that light in it already. Its light, and the sky's light that it lets through, then take the occlusion as it is.

The engine does this for every occlusion: the `aoMap`, `s.occlusion` and [ambient occlusion](post.md#ambient-occlusion). It uses the color of the surface itself, and there is nothing to set. Where [screen-space bounce light](../concepts/post-processing.md#screen-space-bounce-light) already brings light from the walls around a point, it takes the place of this estimate, so no light counts twice.

<details>
<summary>Technical details: the formula</summary>

`bounced_occlusion` in [`lighting.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/lighting.wgsl) holds the fit that Jimenez, Wu, Pesce and Jarabo published with ground-truth ambient occlusion. It takes the occlusion and the diffuse color, and it gives an occlusion for each color channel. Reflections keep their own occlusion.

</details>

### Cracks in direct light

A mortar joint, a crack in stone and the gaps in moss are too small for a shadow map. So the sun lights them as brightly as the stone around them, and the surface looks flat. The `aoMap` holds their shade, and `aoMapDirectIntensity` lets the sun and the lamps read it too:

```ts
const paving = materials.standard({ map, normalMap, aoMap, aoMapDirectIntensity: 1 });
```

- Set it to 1 for scanned stone, wood and ground, whose maps hold real cracks. The default is 0, as glTF has it: the map then darkens the ambient light alone.
- The deeper a gap is for its width, the darker it gets. In the deepest gaps, about a third of the light still bounces in from its walls, so it never turns black.
- A dip a little less than half as deep as it is wide keeps the full light. Stone tops and gentle hollows therefore stay bright.
- The effect is the same at each height of the sun.
- A map that is dark all over takes sunlight from the whole surface, so its open faces should be near white. Divide the map's values by the value of its open faces and cut them off at 1, in the image or in a custom material's `s.occlusion`. A lower `aoMapDirectIntensity` helps too, but it also makes the cracks lighter.
- A material with [`parallax`](#relief) already shades its joints from the sun, and the two shades multiply. Use a lower value there if the joints turn too dark.
- It costs a few multiplies and adds for each pixel, no work for each light, and no read of another texture.

A custom material sets [`s.occlusionDirect`](../shaders/surface-functions.md#occlusion-in-direct-light) instead. The highlight of a clear coat keeps its full light, because the lacquer fills the cracks. So does a sheen, whose fibers stand above the surface. [Ground](ground.md) and [terrain with maps](terrain.md#full-material-maps) always use the full shade.

<details>
<summary>Technical details: the formula</summary>

Each light is multiplied by `mix(1, crack, aoMapDirectIntensity)`, where `crack` is `mix(0.3, 1, smoothstep(0.3, 0.75, occlusion))`. The occlusion is the share of the sky that a point sees. From the floor of a long gap, that share is about 0.7 where the gap is half as deep as it is wide. It is about 0.3 where the gap is one and a half times as deep as it is wide. Past that depth the floor hardly sees the sun, and only light from the gap's own walls reaches it. `crack_light` in [`lighting.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/lighting.wgsl) holds it.

Light that passes through a surface from behind takes no such shade.

</details>

## Surface masks

Moss, dirt, rust and pale worn edges can come from rules over one shared mask map instead of painted layers. The map holds four channels:

| Channel | Meaning |
| --- | --- |
| Red | Ambient occlusion. It shades light as `aoMap` does |
| Green | Signed curvature: 0.5 is flat, above 0.5 is a convex edge and below 0.5 is a cavity |
| Blue | Porosity, from 0 for a sealed surface to 1 for a porous one |
| Alpha | Lowness, from 0 at the top of the model to 1 at its bottom |

Bake the map from a glTF model with [`assets masks`](../cli/null3d.md#assets-masks):

```sh
bunx @null3d/cli assets masks models/wall.glb public/masks/wall
```

It writes one PNG for each material and a manifest beside them. Load a PNG with `colorSpace: 'linear'` and give it to a standard material:

```ts
const masks = await assets.loadTexture('/masks/wall_material_0_masks.png', { colorSpace: 'linear' });
const wall = materials.standard({
  map: color,
  normalMap: normals,
  surfaceMasks: { texture: masks, moss: 0.6, dirt: 0.5, rust: 0.4, wear: 0.7 },
});
```

`moss`, `dirt`, `rust` and `wear` are shares from 0 to 1, with the defaults shown above. The rules layer dirt first, then rust, moss and wear. Each changes the surface before the engine lights it, in world space, so WebGPU, compatibility mode and WebGL2 draw the same layers:

- Dirt gathers low and in cavities. It darkens and warms the base color and raises the roughness.
- Rust runs down porous vertical faces in streaks, in a red-brown tone with a high roughness. It starts above a porosity of 0.22 and is full from 0.75, so a mask with less porosity shows none.
- Moss gathers on top faces in patches set by noise, and more where occlusion is low. It takes the color toward moss green, raises the roughness and cuts the metalness and occlusion.
- Wear lightens convex edges and lowers their roughness.

The mask fills the occlusion map slot. Its red channel is the material's occlusion, and the other three channels carry curvature, porosity and lowness. A material therefore takes `aoMap` or `surfaceMasks`, never both: it throws [E1217](../errors/E1217.md) for both. The mask samples the coordinates that its texture's `uvSet` names, as `aoMap` does; load it with `uvSet: 1` when the model was baked with `--uv 1`. The mask takes no new texture unit, sampler or binding, because it shares the occlusion map's place. On a material with [`hexTiling`](#hiding-a-repeating-map) the mask reads once, in place, while the other maps turn: the bake fits one model's own shape. A material without `surfaceMasks` samples and runs nothing of the rules. The rules' shader code loads on the first nonzero amount, as with wetness.

Change the amounts at run time with `material.setSurfaceMasks({ moss, dirt, rust, wear })`. Omitted fields keep their amounts. `material.setSurfaceMasks(false)` turns the rules off while the mask's red channel keeps shading occlusion; give amounts again to turn them on. A development build throws E1217 for a material created without `surfaceMasks`, and `setMaps` refuses `aoMap` on a masked material. An amount outside 0 to 1 throws [E1108](../errors/E1108.md).

## Texture coordinate transform

`uvTransform` places every map of a material on the texture coordinates: `offset`, `repeat` and `rotation` in radians. The engine turns the coordinates by `rotation` about their origin, scales them by `repeat`, and then adds `offset`: u' = repeat.u × (u cos r + v sin r) + offset.u, and v' = repeat.v × (v cos r − u sin r) + offset.v. A transform that leaves a value out takes its default. `set` changes the transform at any time.

`mapUvTransforms` places one map by its option name, such as `emissiveMap`, where it differs from the others. A map without one keeps the transform that `uvTransform` gives it. Two maps that share a slot, as a sheen map and an anisotropy map do, share one transform too. A glTF file keeps a transform for each of its textures, so the loader places each map with its own.

## Hiding a repeating map

A map that repeats across a large wall, floor or hillside shows its repeat. The eye finds the same stone or patch again and again. `hexTiling` reads each map through three copies on a triangular lattice and blends them. Each cell turns and shifts its copy. The three cells around each pixel blend with smooth weights, so no seam shows.

Set `hexTiling: true` as the default practice for a tiled standard material of stone, plaster or ground.

```ts
// sketch.ts
const stone = materials.standard({
  map: color,
  normalMap: bumps,
  metalnessRoughnessMap: packed,
  roughness: 0.95,
  hexTiling: true,
});
```

- The engine default is false. Leave it off for a map whose direction must follow the mesh, such as wood grain. Leave it off for cloth weave, cutout cards, foam and decals.
- A standard material with a height map in the normal map slot (`bumpMap` or `displacementMap`) keeps the plain read. So does a material with `displacementMap` beside a `normalMap`, with or without `parallax`, and one with `lightMap` or `lightMapDirection`. Those maps stay on the mesh's grid and cannot turn with the color pattern. A material whose `alphaMode` is `'mask'` or `'hash'` keeps it too, so the holes of its shadow match the holes that you see. Decals ignore `hexTiling`. `materials.shader` rejects it in a development build, because a custom material takes no standard maps.
- One cell covers one repeat of the map by default. `hexTiling: { strength, scale }` tunes it. `strength` runs from 0 to 1, with a default of 1. A strength of 0 lines the copies up and draws exactly as without hex tiling. `scale` is above 0, with a default of 1; larger values make smaller, more frequent cells. `set` changes either at any time.
- The material's `uvTransform` and `mapUvTransforms` apply before hex tiling. Each map gets its cells in its own transformed coordinates. Maps that share a transform, as most do, share cells and weights, so a normal map stays lined up with the color map.
- The clear coat normal map turns with its cell. The anisotropy map's direction turns back into the map's first coordinates before the blend. A direction that cancels between cells fades the lobe by the summed length, and a short sum takes the first tap's direction.
- Every surface map is read three times in place of once. This covers base color, metalness and roughness, occlusion, emissive, normal, the layer maps, the specular maps and the transmission, thickness and diffuse transmission maps.
- Hex tiling costs three reads for each active map. It also costs a hash, a sine and a cosine for each cell that places a map's copies. It adds no shader variant: the setting is a material value. A material with it off pays the branch that skips it, and on WebGL2 one more read of the material's values. It works on every GPU path and every quality preset.
- The engine does not switch hex tiling off by itself. A scene that needs the time on a weak device turns it off for the preset, as below.

```ts
// sketch.ts: keep hex tiling on except at the lowest tier or the governor's lowest tier
const stone = materials.standard({ map, normalMap, roughness: 0.95, hexTiling: true });
quality.onChange((now) => {
  stone.set({ hexTiling: now.preset !== 'low' && !now.governor.lowest });
});
```

## Changing a material

`set(options)` changes a material's values at any time, and every object that uses the material changes with it. It changes only the options that you pass. The others keep their values, so `set({ roughness: 0.5 })` keeps the color. A standard material's `set` takes every value in the Standard values table.

An unlit material's `set` takes `color`, `opacity`, `alphaCutoff`, `uvTransform` and `mapUvTransforms`. Its `color` may go [past 1](#color).

`set` is for setup, and for several values at once. Change the values that a frame changes with `setUniform(name, value)`, which allocates nothing: `material.setUniform('roughness', 0.5 + 0.1 * Math.sin(t))`. On a standard material it takes these numbers: `opacity`, `alphaCutoff`, `metalness`, `roughness`, `emissiveIntensity`, `aoMapIntensity`, `aoMapDirectIntensity`, `lightMapIntensity`, `lightMapMinRadiance`, `specularIntensity`, `envIntensity`, `transmission`, `thickness`, `dispersion`, `diffuseTransmission`, `subsurfaceRadius`, `clearcoat`, `clearcoatRoughness`, `sheenRoughness`, `iridescence`, `iridescenceIor`, `anisotropy`, `anisotropyRotation` and, on a decal, `edgeFade`. It also takes these colors: `color`, `emissive`, `specularColor`, `attenuationColor`, `shadowTransmission` and `sheenColor`.

Give a color in an array that you change in place. Every other value goes through `set`, and `setUniform` throws [E1216](../errors/E1216.md) for it. A custom material's `setUniform` also changes one of its WGSL uniforms, by the name in its `struct Uniforms`. The engine's allocation benchmark checks `setUniform` in every frame and `set` at setup.

<details>
<summary>Technical details: why set can allocate</summary>

`set` reads each number from a field of the options object that you pass. The browser boxes such a read when it cannot keep the field's number unboxed. This happens when the object's fields hold other kinds of value too, and when one call site sees objects of more than a few shapes. `setUniform` takes the value itself, so nothing is read from an object.

</details>

`set` checks every value before it changes any, so a call that throws changes nothing. It converts a color without allocating, and it reads each number by its name. Keep one options object for each material that changes. To change one object alone, give it another material with `mesh.setMaterial(material)`.

### Changing the maps

`setMaps(maps)` changes the maps of a standard material or a decal. A texture sets a map, `null` takes a map away, and a map that you leave out stays. The material keeps its place in the table of materials, so a model that takes baked light needs no new materials. Every object that uses the material changes with it, and the next frame rebuilds the draw tables once.

```ts
// sketch.ts
const light = await assets.loadLightMap('/light/hall.json', { uvSet: 1 });
floor.setMaps({ lightMap: light.texture, lightMapDirection: light.directionTexture });
floor.set({ lightMapRepeat: [0.5, 0.5], lightMapOffset: [0.5, 0] });
```

It takes the maps of the Texture maps table and `lightMapDirection`. The bump map, the displacement map and `parallax` stay as the material was created. The other maps follow the rules of a new material, so the material draws as one created with them would:

- A light map's `scale` multiplies the material's `lightMapIntensity`. A light map with another scale keeps the intensity that you gave. It also keeps `lightMapMinRadiance`, which counts in the file's decoded light and is written again divided by the new scale.
- A light map that goes takes its direction with it, unless the call gives a direction too. The light map's placement and decode stay in the material for the next light map.
- A map that comes to fill a slot takes its own entry of `mapUvTransforms`, or else `uvTransform`.
- Some maps need a feature that a material gets only at creation. A layer's map needs its layer: a coat, sheen, iridescence or anisotropy. A `transmissionMap` or `thicknessMap` needs `transmission`, and the diffuse transmission maps need `diffuseTransmission`. Create the material with the feature, even as `clearcoat: 0`, to change such a map later.
- A development build throws [E1217](../errors/E1217.md) for such a map, and for a normal map on a material created with a bump map. It also throws for a map that a new material refuses, such as `lightMapDirection` without a `lightMap`. The call then changes nothing, and a production build keeps the old map.
- A light map reads its texels as the material's `lightMapDecode` says, as sRGB unless you gave `rgbm`. To swap a plain light map for an RGBM one, also call `set({ lightMapDecode: 'rgbm' })`.
- An unlit material and a shadow catcher keep the maps that they were created with. Their `setMaps` throws E1217 in development builds. A custom material changes [the textures that its WGSL declares](#changing-the-textures-of-a-custom-material).

A material whose first map comes with `setMaps` draws with the pipeline of a material with maps, as a new one would. Until a map's image reaches the GPU, the material draws as without that map.

A prefab gives the values and the maps of each material of its file, as [The materials of a model](assets.md#the-materials-of-a-model) shows. A game reads them there to choose the materials that take a light map, with no second download.

## Destroying a material

`material.destroy()` frees a material that the sketch no longer needs. From the next frame, objects and instance batches that still use it draw nothing, until `setMaterial` gives them another material. When the last material of a custom material's WGSL goes, the engine also frees that WGSL's pipelines.

The material's place in the engine's table of materials goes to the next material that you create. That happens at once when nothing uses the material. Otherwise it happens when the last object, batch, mesh level or override material that uses it lets it go.

`destroy` leaves the material's textures, which other materials may share. Destroy them apart with `texture.destroy()`. Calls on a destroyed material, and calls that pass it, such as `createMesh`, throw [E1101](../errors/E1101.md). Destroying a material changes which objects draw, so the next frame rebuilds the engine's draw tables, as creating one does.

## Options fixed at creation

These options are fixed when you create the material. Most of them choose the material's shader or its pipeline, and a change would compile a new pipeline, which can make a frame late. Make one material for each combination instead.

| Option | Materials | Default | What it does |
| --- | --- | --- | --- |
| `doubleSided` | Both | false | Draws both faces of each triangle. A back face lights as if it faced the camera |
| `vertexColors` | Both | false | Multiplies the base color by the mesh's vertex colors, on meshes that have them. [Geometry](geometry.md) makes meshes with colors |
| `flatShading` | Standard | false | Lights each triangle with the normal of its face, so the mesh looks faceted |
| `alphaMode` | Both | `'opaque'` | How the material uses its alpha: `'opaque'`, `'mask'`, `'hash'` or `'blend'`. See [Alpha modes](#alpha-modes) |
| `alphaToCoverage` | Both | `'centered'` | With the `mask` alpha mode, smooths the cut edges with MSAA. `false` gives hard cut edges, and `'three'` fades from the cutoff up as three.js does. See [Alpha to coverage](#alpha-to-coverage) |
| `blending` | Both | `'normal'` | With the `blend` alpha mode, how the surface meets what lies behind it: `'normal'`, `'additive'`, `'multiply'` or `'weighted'`. See [Blending](#blending) |
| `depthWrite` | Both | true | False writes no depth, so the surface hides nothing that draws after it |
| `depthTest` | Both | true | False draws the surface whatever lies in front of it. It then writes no depth either |
| `colorWrite` | Both | true | False writes no color, so the surface shows nothing itself and hides what lies behind it. See [Invisible surfaces that hide](#invisible-surfaces-that-hide) |
| `depthBias` | Both | No bias | Moves the surface's depth before the depth test. See [Depth bias](#depth-bias) |
| `shadowSide` | Both | `'auto'` | Which faces cast shadows. `'both'` suits ground that is an open sheet. See [Ground that casts shadows](../concepts/shadows.md#ground-that-casts-shadows) |
| `forceSinglePass` | Both | false | With the `blend` alpha mode and `doubleSided`, draws both faces in one draw. See [Double-sided blended surfaces](#double-sided-blended-surfaces) |
| `transmission` | Standard | None | Given at all, even as 0, lets light through the surface, and `set` can then change its value. See [Transmission](material-layers.md#transmission) |
| `diffuseTransmission` | Standard | None | Given at all, even as 0, lets light through to the surface's other side, and `set` can then change its value. See [Light through thin surfaces](material-layers.md#light-through-thin-surfaces) |
| `subsurfaceRadius` | Standard | None | Given at all, even as 0, spreads the surface's light under it, and `set` can then change its value. See [Light under the surface](material-layers.md#light-under-the-surface) |
| The layer values and maps | Standard | None | Any of them gives the material its layers above the surface, even a coat of 0, and `set` can then change their values. See [Clear coat and sheen](material-layers.md#clear-coat-and-sheen) and [Iridescence and anisotropy](material-layers.md#iridescence-and-anisotropy) |
| `fog` | Both | true | Takes the scene's fog. With `false`, the material keeps its color at every distance. [Sky, environment and fog](environment.md#fog) sets the fog |
| `toneMapped` | Both | true | With `false`, the tone curve leaves the color alone, so it shows as the display shows it. The exposure still scales it, so it shows brighter than the same color tone mapped. On the HDR path a blended surface keeps the curve. [Color management](../concepts/color-management.md#materials-that-keep-their-display-color) explains each path |
| `contactShadows` | Standard | true | Takes the main directional light's contact shadows. With `false`, the surface takes none and keeps the shadow map's shadows. Use it on grass, leaf cards and other thin surfaces that crowd together or sway, where contact shadows make them dark and grainy and flicker as they move. [Shadows](../concepts/shadows.md#grass-and-other-thin-surfaces) explains why |
| `wireframe` | Both | false | Draws the edges of each triangle as lines one pixel wide, with the material's own shading. See [Wireframe](#wireframe) |
| `parallax` | Standard | false | With a `displacementMap`, adds parallax occlusion mapping. See [Relief](#relief) |
| `surfaceMasks` | Standard | None | Given at all, fills the occlusion map slot with the mask texture and runs the moss, dirt, rust and wear rules; `setSurfaceMasks` changes the amounts or turns them off. See [Surface masks](#surface-masks) |
| `name` | All | `material <n>` | The material's name, which `material.name` gives and the lighting report shows. See [Material names](#material-names) |
| `sceneInputs` | Custom | None | The scene inputs that the material's WGSL reads, which fix its shader. `['sceneDepth']` binds the copy of the opaque scene's depth. See [The scene behind a surface](#the-scene-behind-a-surface) |

A material with `vertexColors` draws a mesh without colors in its base color alone. The kind of material, standard or unlit, is fixed too.

### Wireframe

A material with `wireframe: true` draws each triangle's three edges as lines. An edge that two triangles share draws twice. The engine keeps an edge list for each mesh from the first wireframe on, which takes twice the GPU memory of the mesh's triangle indices. Its shadows draw lines too.

Flat shading and bump maps have no effect, because lines have no faces. Lines are one pixel wide on every GPU path. For wide lines, or for a mesh's outline edges alone, use [Lines](lines.md). The [relief demo](https://github.com/null3d-engine/null3d/tree/main/examples/relief) draws a geodesic frame with `wireframe: true`, and its shadow is a shadow of lines.

## Alpha modes

A surface's alpha is its `opacity`, times the alpha of its base color map. With `vertexColors`, the alpha of the mesh's vertex colors multiplies it too. `alphaMode` says how the material uses the alpha. [cutout.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/cutout.wgsl) holds the mask, hash and coverage cut, and [shaders.toml](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/shaders.toml) its builds:

| Mode | What it draws |
| --- | --- |
| `'opaque'` | The whole surface, opaque. The alpha has no effect |
| `'mask'` | Nothing where the alpha is below `alphaCutoff`, and the rest opaque |
| `'hash'` | Each point of the surface opaque or not at all, so the alpha sets how much of the surface draws |
| `'blend'` | The surface blended over what lies behind it, as far as the alpha says |

A masked surface has hard edges, and it hides what lies behind it as an opaque one does, so its objects draw in any order. Use it for leaves, fences and cut-out shapes. Only masked and hashed materials draw with the shader that drops fragments, so opaque ones keep the GPU's early depth test.

A hashed surface draws a share of its points that its alpha sets: half of them at an alpha of 0.5. A hash of each point's place on the mesh picks the points. So the pattern moves with the object and does not crawl as the camera moves. The hash uses integer math, so every GPU draws the same pattern.

Hashed objects draw in any order, as masked ones do. They suit fades and see-through surfaces that cross each other, where blending would need a sort. The pattern is noisy up close. `alphaCutoff` has no effect in this mode.

A blended surface lets what lies behind it show through. Blended objects draw after the opaque ones, farthest first, so each one blends over the objects behind it. A call to `mesh.setRenderOrder(order)` draws an object before or after the others, whatever its depth. The rows of an instance batch sort one by one.

The page [Materials and pipelines](../concepts/materials.md#the-transparent-pass) explains the sort. It also says where the sort cannot help.

A blended material writes depth by default. Give particles, glows and other surfaces that cross `depthWrite: false`, so they never hide each other.

```ts
// sketch.ts: leaves whose vertex alpha cuts their shape.
const leaves = materials.standard({ color: '#5bc27a', vertexColors: true, alphaMode: 'mask', alphaCutoff: 0.4 });
// Later: a lower cutoff grows the leaves, at no cost.
leaves.set({ alphaCutoff: 0.2 });
```

### Alpha to coverage

A masked surface's cut edges are as smooth as its outer edges, as `alphaToCoverage` is on by default. The alpha fades over about one pixel across `alphaCutoff`. With MSAA, the surface then covers that share of each edge pixel's samples. Foliage and fences lose their stair steps, and their objects still draw in any order.

This is the best technique for cut-out shapes, so it is the default, as in Filament. For hard cut edges, give `alphaToCoverage: false`. The option needs MSAA, which Ultra draws with, or a page that passes `antialias: 'msaa'`. With FXAA, as on the presets below Ultra, or with no anti-aliasing, the mask cuts as without it ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)).

The fade centers on `alphaCutoff` by default, as Bevy, Godot and Filament center it (Ben Golus, "Anti-aliased Alpha Test"): each pixel covers what a cut at the cutoff keeps, on average. A far crown reads several texels of its leaf map in each pixel, so the centered fade keeps the cover that it has near. `alphaToCoverage: 'three'` starts the fade at the cutoff instead, as three.js does; that only takes coverage away, so a far surface thins as it shrinks. Use it for a scene that must match three.js. The setting is a value of the material, so it loads no shader builds of its own.

On WebGPU, where the scene's colors have no alpha channel, the shader sets the covered samples itself, with the same look.

The first such material loads the shader builds of alpha to coverage, and the first hashed material those of the hash. To load them before the first frame instead, list `'coverage'` and `'hash'` in `createEngine`'s `preload` option.

A [custom material](materials.md#custom-materials) takes both, but only where its WGSL sets or reads the surface's `alpha`. Such a material's shadow caster and motion build run that alpha too, so its shadow and its motion keep the mask's holes. WGSL that never names the alpha throws [E1217](../errors/E1217.md) for `alphaToCoverage` and for the `hash` mode, and it casts its mesh's whole shape.

```ts
// sketch.ts: grass cards whose cut edges MSAA smooths, a fence with hard pixel edges, and
// leaves that keep their cover far away.
const grass = materials.standard({ map: grassTexture, alphaMode: 'mask', alphaCutoff: 0.5 });
const fence = materials.standard({ map: fenceTexture, alphaMode: 'mask', alphaToCoverage: false });
const leaves = materials.standard({ map: leafTexture, alphaMode: 'mask', alphaToCoverage: 'centered' });
```

## Invisible surfaces that hide

`colorWrite: false` draws a surface that shows nothing itself. It still writes depth, so it hides what lies behind it. Its objects draw before the opaque objects that write color, so the depth it writes holds back their color. Use it for a plane that hides the scene behind a page.

With the `mask` or `hash` alpha mode, the parts that the alpha drops write no depth either. The surface then cuts a shape out of the space it holds.

A blended surface that writes no color keeps its place among the blended objects, which `setRenderOrder` orders. It hides only the surfaces that draw after it.

```ts
// sketch.ts: a plane at a page's plane, which holds back the frame's faces behind the page.
const holdout = materials.unlit({ colorWrite: false });
scene.createMesh({ mesh: geometry.plane({ width: 8, height: 6 }), material: holdout });
```

### Objects that only cast shadows

Give an opaque material `colorWrite: false`, `depthWrite: false` and `shadowSide: 'both'`, and its surface only casts shadows. An object with `castShadows` and such a material draws in the shadow maps, and costs nothing in the camera's passes, on every layer. Raycasts pass through it. Use it for a simple shape that casts the shadow of a detailed one.

```ts
// sketch.ts: a plain box that casts the shadow of a detailed crate, which casts none itself.
const caster = materials.unlit({ colorWrite: false, depthWrite: false, shadowSide: 'both' });
scene.createMesh({ mesh: geometry.box(), material: caster, castShadows: true });
```

## Mirrored objects and negative scales

An object with an odd number of negative scale axes, such as `scale: [-1, 1, 1]`, mirrors its mesh. It draws as the same mesh with its vertices mirrored and its triangles wound back, so one model serves for a left and a right door. A parent's scale counts too, and so does the scale of each row of an instance batch.

- The outside of the mesh keeps its light, its bump and displacement maps, and the relief of its normal map. three.js turns the slopes along v over when the mesh has tangents and a negative scale.
- A one-sided material shows the outside of the mesh and leaves the inside out, and the object's shadow follows.
- A blended two-sided material draws the mesh's back faces first, then its front faces.
- A custom material's `input.frontFacing` is true on the outside of the mesh.
- A light probe inside a mirrored closed mesh counts as inside a solid, as it does in any closed mesh.

One batch may hold rows of both signs. It then draws in two parts, one for each sign, where its material is one-sided, or is blended and two-sided without `forceSinglePass`. A level of detail with a one-sided material of its own counts too.

Other batches keep one draw. A batch with room for more rows than it draws counts as one of both signs once a row of it mirrors. A static batch of both signs also culls each row on its own on WebGL2, not in groups of near rows. Give a very large static batch rows of one sign.

Rows of `scene.addComputeInstances` that mirror a shape get the right light and `input.frontFacing`. On WebGPU, one draw keeps one cull state for all its rows, so a one-sided material shows the inside of the mirrored rows. Give that material `doubleSided: true`, or draw the rows with `scene.createInstances`, which tells their signs apart. See [instances counted on the GPU](feature-instances.md#the-count-and-the-instances-without-compute).

You may change the sign of a scale at any time, and the next frame follows it. That frame builds the engine's draw tables again, as adding an object does, so do not change signs in every frame in a scene of many objects. The first mirrored object of a one-sided material may need a new GPU pipeline, and draws nothing until it is built. Make one in the setup when a scene mirrors objects later, as [Loading screens and warm-up](../guides/loading-screens.md) describes.

The sign comes from the object, the row and their parents. A skeleton with a mirrored bone does not turn the faces of a skinned mesh around.

## Double-sided blended surfaces

A blended surface with `doubleSided: true` draws in two draws. Its back faces draw first, then its front faces. So the near side of a glass box or a sphere always covers its far side, whatever the order of the mesh's triangles. Neighbors that share the mesh and the material draw together: all their back faces, then all their front faces.

`forceSinglePass: true` draws both faces in one draw. The triangles then cover each other in the mesh's order. Use it for flat surfaces, such as leaves and planes of glass, whose two faces never overlap on screen: it saves one draw per object. The second draw costs about as much as the first, so it is the speed setting for scenes with many double-sided blended objects.

Solid double-sided materials always draw once. The [depth-only demo](https://github.com/null3d-engine/null3d/tree/main/examples/depth-only) sets it on its double-sided glass panes.

```ts
// sketch.ts: a glass globe that shows its far side, and a flat pane that needs one draw.
const globe = materials.standard({ color: '#a8d8ff', opacity: 0.3, alphaMode: 'blend', doubleSided: true });
const pane = materials.standard({ color: '#a8d8ff', opacity: 0.3, alphaMode: 'blend', doubleSided: true, forceSinglePass: true });
```

## Blending

`blending` says how a blended surface meets what lies behind it. It has an effect with the `blend` alpha mode only.

| Blending | What it does | Use it for |
| --- | --- | --- |
| `'normal'` | Covers what lies behind, as far as the alpha says | Glass, fading objects, smoke |
| `'additive'` | Adds the surface's light to what lies behind, times the alpha | Glows, fire, sparks, lasers |
| `'multiply'` | Tints what lies behind by the surface's color, as far as the alpha says | Stains, shadows painted on, tinted film |
| `'weighted'` | Covers what lies behind as `'normal'` does, but blends with the other weighted surfaces in any order | Smoke, dust, clouds of particles, many panes of glass that cross |

The engine blends colors multiplied by their alpha (premultiplied alpha). Textures loaded with `premultipliedAlpha: true` blend correctly too.

The engine blends in linear color, before the tone mapping. The [8-bit path](../concepts/color-management.md#the-8-bit-path) of some devices is the exception: it tone maps each surface and encodes it as sRGB first, and then blends it. On the HDR path, a see-through surface over a different color therefore looks a little lighter than on the 8-bit path, and an additive glow a little weaker.

```ts
// sketch.ts: a pane of glass and a glow that never hides what it crosses.
const glass = materials.standard({ color: '#a8d8ff', opacity: 0.3, roughness: 0.1, alphaMode: 'blend' });
const glow = materials.unlit({ color: '#ffb040', alphaMode: 'blend', blending: 'additive', depthWrite: false });
```

### Weighted blending

Blended objects draw farthest first, and the sort orders whole objects, or the rows of a batch. Surfaces that cross, a large surface around a small one, and puffs of smoke inside each other have no right order. The sort then puts some of them in the wrong order, and they pop as the camera moves. Additive and multiply blending give the same result in any order, so only normal blending needs the sort.

`blending: 'weighted'` blends such surfaces without a sort. The engine uses weighted blended order-independent transparency (McGuire and Bavoil, 2013), in [weighted.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/weighted.rs) and [weighted.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/weighted.wgsl). Each weighted surface adds its color and its coverage into two targets, in any order, and near surfaces weigh more than far ones. A full-screen step then blends the average color over the scene, as far as the surfaces cover it.

```ts
// sketch.ts: smoke puffs that cross each other, and panes of glass that cross, without popping.
const smoke = materials.unlit({ color: '#9a9590', opacity: 0.35, alphaMode: 'blend', blending: 'weighted', depthWrite: false });
const glass = materials.standard({ color: '#a8d8ff', opacity: 0.3, roughness: 0.1, alphaMode: 'blend', blending: 'weighted', doubleSided: true });
```

- The result is an average. Where a dark and a bright surface overlap at a similar depth, both show. The nearest surface shows most. Where an exact order exists, a sorted blend shows it.
- Weighted surfaces draw as one layer after the camera's other blended surfaces and its surfaces that let light through. They show where nothing nearer wrote depth.
- A weighted surface writes no depth, and both faces of a double-sided one draw in one draw.
- The layer draws at one sample per pixel, so MSAA does not smooth the edges of weighted surfaces. Soft surfaces, such as smoke, look the same. FXAA smooths the edges as it smooths the rest.
- Views other than the camera's, such as [scene passes](render.md#scene-passes) and [reflection passes](render.md#reflection-passes), draw weighted surfaces farthest first, as `'normal'` ones. So do WebGL2 devices that cannot draw into 16-bit float targets, and frames before the layer's shaders have loaded.
- Materials with `transmission`, custom materials and lines do not take the `weighted` blending. They throw [E1217](../errors/E1217.md).

The layer costs nothing until the first weighted surface draws. To load its shaders before the first frame, list `'weighted'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what weighted blending costs</summary>

Each frame then draws the camera's weighted surfaces into two targets of the render size, 10 bytes per pixel together. A full-screen step blends them over the scene. With MSAA, the layer first copies one sample of each pixel's depth. The camera's other blended objects and the weighted layer draw in separate render passes.

</details>

### Moment transparency

The quality setting `momentTransparency` blends the blended surfaces in a second layer that needs no sort. It is nearer an exact back-to-front blend than the weighted blending.

<details>
<summary>Technical details: how moment transparency blends, and how close it comes</summary>

In the engine's test of five overlapping glass panes, [moment-transparency.spec.ts](https://github.com/null3d-engine/null3d/blob/main/tests/image/moment-transparency.spec.ts), it is more than twice nearer when the panes sit within a few meters, and about two and a half times nearer when they spread from 1 to 30 meters.

The engine stores four depth moments of each pixel, then draws the surfaces a second time and weights each fragment's color by the light that the moments say survives in front of it. A last step blends the result over the scene. The fit is exact for one surface and for two, and closest to the exact blend of every method the engine has for overlapping glass, foliage and particles. [moment.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/moment.rs) and [moment.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/moment.wgsl) hold it.

</details>

```ts
// The page turns the layer on when the engine starts, and every blended material draws in it.
const engine = await createEngine({ canvas, sketch, momentTransparency: true });
// Or the engine's own switch does: ?moments=on
```

- The setting covers standard and unlit materials, and [sprite batches](sprites.md), whose blending is normal or weighted. A surface with another feature that the layer has no shader for, such as `transmission`, a custom material, a line or a masked surface, keeps the transparent pass's sort.
- The layer draws at one sample per pixel, so MSAA does not smooth its surfaces' edges. SMAA 1x smooths them under the share that the layer covers, and the opaque edges keep MSAA's samples.
- It costs more than the weighted blending: two draws of the surfaces, 16 bytes per pixel written a frame at the render size, one more full-screen pass, and SMAA's three steps. It is off on every preset, and [Quality presets](../concepts/quality-presets.md#moment-transparency) gives its cost.
- A page without the setting sorts its blended surfaces in the transparent pass. Views other than the camera's, and devices that cannot draw into 16-bit float targets, draw blended surfaces farthest first, as `'normal'` ones.

The layer's shaders load with its first blended surface. To load them before the first frame, list `'moment'` in `createEngine`'s `preload` option.

## Depth bias

`depthBias: { constant, slopeScale }` moves a surface's depth before the depth test. A decal that lies on a wall has the wall's depth, so without a bias the two fight pixel by pixel. Where the depths are exactly equal, no surface is defined to win, and the winner may differ between GPU paths ([The depth prepass](../concepts/quality-presets.md#the-depth-prepass)). A bias toward the camera makes the decal win.

| Field | What it does |
| --- | --- |
| `constant` | Steps of the depth buffer's smallest difference. A fraction rounds to the nearest whole number |
| `slopeScale` | A factor of how steeply the surface's depth changes across the screen. It moves surfaces seen at a grazing angle further |

Negative values pull the surface toward the camera, and positive values push it away. The engine draws with reversed depth, and it turns the signs for you. Both fields default to 0.

```ts
// sketch.ts: a poster on a wall, pulled toward the camera so that it wins the depth test.
const poster = materials.standard({ color: '#e8554e', depthBias: { constant: -4, slopeScale: -4 } });
```

## Relief

Three maps give a surface relief. Each reads heights from its red channel, in the `linear` color space. [shaders.toml](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/shaders.toml) holds their builds, and [relief.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/relief.wgsl) the parallax march.

![Hills, boulders, a brick wall and a wireframe frame drawn with displacement, parallax and bump maps.](../images/api/materials/relief.webp)

Relief maps.

```ts
// sketch.ts
const [color, normal, height] = await Promise.all([
  assets.loadTexture('/rock-color.png'),
  assets.loadTexture('/rock-normal.png', { colorSpace: 'linear' }),
  assets.loadTexture('/rock-height.png', { colorSpace: 'linear' }),
]);
const rock = materials.standard({
  map: color,
  normalMap: normal,
  displacementMap: height,
  displacementScale: 0.4,
  displacementBias: -0.2,
});
scene.createMesh({ mesh: geometry.sphere({ radius: 1, widthSegments: 128, heightSegments: 64 }), material: rock });
```

| Option | What it does | Cost |
| --- | --- | --- |
| `bumpMap` | Bends the normals by the change of its heights from one pixel to the next, times `bumpScale`. The shape stays flat | Three texture reads per pixel |
| `displacementMap` | Moves each vertex along its normal by its height times `displacementScale`, plus `displacementBias`, in the mesh's units. The shape changes | One texture read per vertex in each pass that draws it, and three per pixel where it bends the normals |
| `parallax: true` | With a displacement map, shifts where each pixel reads the maps, so relief finer than the vertices hides and shows the surface behind it as the view turns. Joints lie in shade under a low sun | 9 to 30 texture reads per pixel, more at grazing views, and up to 8 more for the shade. The relief flattens in fewer reads as it gets finer than two pixels, and takes no reads from half a pixel on |

A bump map gives fine relief to a flat surface, such as the grain of stone. Its bend depends on the surface's size on the screen. A normal map wins over a bump map, so a material draws one or the other. These height maps stay on the mesh's grid. `hexTiling` leaves a material with a `bumpMap` or `displacementMap`, with or without `parallax` and even beside a `normalMap`, on the plain read, because turned relief would not match the vertices or the depth prepass.

A displacement map changes the shape itself, so its silhouette and its shadows move too. The vertex shader reads the map at its full size. So the mesh needs about as many vertices as the detail it should show. `geometry.plane` and `geometry.sphere` take segment counts for this.

The map moves vertices after skinning and morph targets.

- Without a normal map or a bump map, the displacement map's slope also bends the normals, so the light follows the moved surface.
- With a normal map, the normal map bends the normals. A normal map made from the same heights already holds their slope.
- Shadows and the depth prepass follow the moved vertices. A pass that writes the map of an object that casts makes [each shadow map that holds the object draw again](../concepts/shadows.md#update-rates) while it runs, and so does a `displacementScale` or `displacementBias` that changes in each frame. An object that casts no shadow, or that no shadow map holds, may change its map or its scale at no cost to the shadows. Culling grows each object's bounds by the farthest that the material has moved a vertex, so no `setBounds` call is needed.
- Raycasts, outlines and debug views see the mesh before it moves.

`parallax` adds the detail that the vertices cannot hold, such as the joints between bricks or cobbles. Silhouettes and the shadows that the object casts keep the vertices' shape. The relief shades itself where the sun casts shadows and the object receives them. It needs a `displacementMap`, and takes only opaque and masked surfaces. The `blend` alpha mode, `transmission` and `diffuseTransmission` with it throw [E1217](../errors/E1217.md).

A material of your own can march through its own height texture with the same functions: [Relief in a surface function](../shaders/surface-functions.md#relief-in-a-surface-function).

The quality preset's `parallax` setting turns it off on Low, where such materials draw with their displacement alone. When it changes during play, each object keeps its old look until the shaders for the new one are ready.

A page without relief pays nothing for it. The first material with a bump map loads the shader builds of bump maps, and the first with a displacement map those of displacement, with `parallax` or without. To load them before the first frame instead, list the ones that the scene uses in `createEngine`'s `preload` option: `'bump'`, `'displacement'`, and `'parallax'` for displacement with `parallax`.

## Decals

A decal material projects a standard material onto every opaque surface inside a box. [resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts) makes it, and [materials.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/materials.rs) holds its builds. Use decals for scorch marks, mud, puddles, road paint, moss, cracks and posters. Give the material to a mesh of `geometry.box()`: the object's position, rotation and scale place the box.

![A zebra crossing, road paint, puddles and posters on a street at dusk.](../images/api/materials/decals.webp)

Decals.

```ts
// sketch.ts: a scorch mark on the ground, and cracks on a wall. The maps come from textures.
const box = geometry.box();
const scorch = materials.decal({ map: scorchColors, normalMap: scorchBumps, roughness: 0.95 });
// Turned so that the box's z axis points up, out of the ground: the decal looks down onto it.
const down: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
scene.createMesh({ mesh: box, material: scorch, position: [2, 0, 1], rotation: down, scale: [3, 3, 1] });
// A wall that faces +z takes a box that is not turned.
const cracks = materials.decal({ map: crackColors, normalMap: crackBumps });
scene.createMesh({ mesh: box, material: cracks, position: [0, 1.5, -2], scale: [2, 2, 0.5] });
```

The box's z axis is the decal's direction: it points out of the surfaces that the decal marks. The maps lie across the box's x and y sides, with u along x and v along y. The box's z size sets how far into and out of a surface the decal reaches, so a deep box marks a bumpy or curved surface all over.

A decal takes the standard material's values and maps. The table below lists every value a decal draws. A decal ignores the material layers: clear coat, sheen, iridescence and anisotropy.

It ignores the light map, the reflection probes, the light through the surface, the subsurface, the relief maps and hex tiling. They light it as they light any surface, at the place where the decal lies:

| Values | What they do |
| --- | --- |
| `map`, `color`, `opacity` | The decal's color. The map's alpha times the opacity sets how much of the decal covers the surface |
| `metalnessRoughnessMap`, `metalness`, `roughness` | How the decal reflects light. A puddle is smooth, and scorch is rough |
| `normalMap`, `normalScale` | Bumps of the decal, such as the edges of a crack or the grain of moss |
| `specularIntensity`, `specularColor`, `specularIntensityMap`, `specularColorMap`, `ior` | The strength, color and dielectric reflectance of the decal's specular reflection, and the maps |
| `envIntensity` | The factor of the scene environment's light on the decal |
| `uvTransform`, `mapUvTransforms` | Where the decal's maps sit on the texture coordinates |
| `aoMap`, `aoMapIntensity`, `aoMapDirectIntensity`, `emissive`, `emissiveMap`, `emissiveIntensity` | Occlusion and light of the decal's own, such as glowing paint |
| `angleFade` | The angles from the decal's direction at which it starts to fade and past which it shows nothing, in radians. Two angles from 0 to π, the first no larger than the second. The default, 60 and 80 degrees, keeps a decal on the ground from smearing up a wall |
| `edgeFade` | The share of the box's depth, from 0 to 1, over which the decal fades toward each end along z. The default is 0.2 |
| `mode` | How the decal changes the surface under it. The default, `'replace'`, draws its own material over the surface. `'multiply'`, `'gloss'` and `'stain'` change the surface instead ([Decals that change the surface](#decals-that-change-the-surface)). It is fixed when the material is created |

A batch of boxes with one decal material draws in one draw (two for `stain`). With `colors: true`, each row's color tints its decal, and the row's alpha fades it, as for bullet holes that fade with time.

### Decals that change the surface

A decal with `mode` `'multiply'`, `'gloss'` or `'stain'` changes the surface under its box instead of covering it. The surface keeps its own color, texture, light and shadows, so a stain sinks into a wall instead of hiding it.

```ts
const box = geometry.box();
const down: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
// ripples and dirtMask are textures from your project.
// Dark oil that sinks into the floor and adds a smooth sheen: the box draws twice.
const stain = materials.decal({ mode: 'stain', color: '#5a4028', roughness: 0.2 });
scene.createMesh({ mesh: box, material: stain, position: [1, 0, 0], rotation: down, scale: [1.8, 1.4, 0.4] });
// A wet smear that adds only its gloss film over a wall.
const smear = materials.decal({ mode: 'gloss', roughness: 0.15, normalMap: ripples, opacity: 0.7 });
scene.createMesh({ mesh: box, material: smear, position: [0, 1.2, -1], scale: [1.2, 1.6, 0.4] });
// Dirt that darkens the floor without adding gloss.
const dirt = materials.decal({ mode: 'multiply', color: '#7a6a58', map: dirtMask });
scene.createMesh({ mesh: box, material: dirt, position: [-1, 0, 0], rotation: down, scale: [2, 2, 0.4] });
```

| Mode | What it changes | Values it uses |
| --- | --- | --- |
| `'multiply'` | Multiplies the lit surface by the decal's color and base color map, unlit. The surface's texture, light, shadows and reflections stay, darkened or tinted. The tint grows weaker with the fog and the sky's haze over the surface | `color`, `map`, `opacity` and the row's color and alpha; `angleFade` and `edgeFade` |
| `'gloss'` | Adds only the decal's specular reflection over the surface, as a smooth dielectric film. The surface keeps its color and texture, and its own gloss stays under the film | `roughness`, `metalnessRoughnessMap`, `normalMap`, `normalScale`, `specularIntensity`, `specularColor`, `specularIntensityMap`, `specularColorMap`, `ior`, `aoMap`, `aoMapIntensity`, `aoMapDirectIntensity`, `envIntensity`, the alpha of `map`, `opacity` and the row's alpha; `angleFade` and `edgeFade` |
| `'stain'` | Does both: darkens the surface as `'multiply'` does, then adds the `'gloss'` film over it, in two draws of the box | The values of both modes |

A gloss decal is a film over the surface, not a change to the surface's own roughness: the surface's own highlight stays under the film, as a wet layer lies over it. The film reflects the scene's lights, the environment and the screen, as far as the fog and the sky's haze let the light through. It takes no reflection probes, as the surface below it reflects them already. A decal cannot tilt the surface's normal or light it again, since it draws after the lighting with the scene's depth and color alone. Use a [surface function](../shaders/surface-functions.md) or the material's own normal map for that.

On the HDR color path, both blends work in linear light. On the 8-bit path, the tint multiplies the display color, and the gloss is tone mapped on its own before it adds. The scene's color under a decal holds the light of the fog too, so the tint's share in fog is an estimate: it is exact without fog, and right where the fog is as bright as the surface. A stain draws its box twice, so it costs two decal draws for that box.

### Objects that show no decals

`scene.setDecalLayers(mask)` sets the layers whose objects decals mark. By default, decals mark every layer. An object that is also on a layer outside the mask shows no decals, so a character on a layer of its own walks through mud and puddles clean.

```ts
const PEOPLE = 1 << 1;
scene.setDecalLayers(~PEOPLE);  // decals mark every layer but the people's
const walker = scene.createMesh({ mesh: body, material: coat, layers: 1 | PEOPLE });
```

Such objects draw a second time after the decals, over their own pixels. That costs one more draw of them in each frame that shows decals, so keep the layers that decals skip to the objects that need it. The mask is the same for every decal.

### How decals draw

After the camera's view draws its opaque objects, the decals draw in a pass of their own. For each pixel of its box, a decal reads the scene's depth there and finds the surface that the pixel shows. It lights its own material at that surface, with the scene's lights, shadows, ambient occlusion, environment and fog. Then it covers the surface as far as its alpha says.

- Decals mark opaque surfaces only. Blended surfaces and surfaces that let light through draw after the decals.
- A `'replace'` decal covers the surface below it with its own color. A `'multiply'`, `'gloss'` or `'stain'` decal changes the surface instead and keeps its own map ([Decals that change the surface](#decals-that-change-the-surface)).
- Under a decal, the surface's normal comes from the scene's depth. A curved mesh of few triangles shows its flat faces there.
- Decals of one render order draw in the order you made them. `setRenderOrder` puts one decal over another.
- Only the camera's view shows decals. [Scene passes](render.md#scene-passes) and [reflection passes](render.md#reflection-passes) show none.
- A decal casts no shadow. Raycasts and pointer events hit its box, as they hit any mesh. Put decals on a layer of their own, and leave that layer out of the raycast's `layers`.

Nothing runs until the first decal material. To load its shaders before the first frame, list `'decals'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what decals cost</summary>

Then each frame culls the decals on the engine's workers and draws them in one render pass, with one draw for each run of decals that share their maps. Each pixel that a decal covers reads five depths and lights the surface once more. A stain draws its pixels twice, once to tint and once to add its gloss.

</details>

## Shadow catchers

`materials.shadowCatcher({ color, opacity })` draws a surface that shows only the shadows that fall on it, as [resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts) makes it. It shows its `color` where the main directional light's shadow falls, and nothing at all where the light reaches it. The shadows of point and spot lights do not show on it. The mesh must receive shadows with `setReceiveShadows(true)`.

The default color is black and the default opacity is 1. The material blends, so it draws in the transparent pass after the opaque objects, and the scene's fog leaves it alone. It takes no texture maps. Its shadows are the main directional light's, so a scene needs a directional light that casts shadows.

```ts
const FLAT = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;
const ground = scene.createMesh({
  mesh: geometry.plane({ width: 20, height: 20 }),
  material: materials.shadowCatcher({ opacity: 0.6 }),
  position: [0, 0.01, 0],
  rotation: FLAT,
});
ground.setReceiveShadows(true);
```

Put the catcher a little above the surface it lies on, so its shadows show over that surface. [Shadows](../concepts/shadows.md) explains the light's shadow settings.

## Custom materials

`materials.shader(options)` takes every option of `materials.standard` but the texture maps, and a `wgsl` option: WGSL that the null3D Vite plugin compiled. The WGSL declares a surface function, which starts from the look that the standard options make. The options are in [resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts), and [material.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/material.rs) joins the WGSL to the template:

![Crystals in one batch colored by their row, and stones with bands, both drawn by custom materials.](../images/api/materials/shader-inputs.webp)

A custom material that reads row and object values.

```ts
const rings = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = mix(s.baseColor, vec3f(1.0), step(0.5, fract(input.uv.y * 6.0)));
    return s;
}
`;
const red = materials.shader({ wgsl: rings, color: '#e04040', roughness: 0.5 });
red.set({ roughness: 0.2 });
```

A surface function can declare a lobe, a second normal for the sky's light, occlusion counted once, vertex offsets, shadows and reflections. [Surface functions](../shaders/surface-functions.md) gives each WGSL rule, its inputs and its field.

The WGSL can declare uniforms as the fields of `struct Uniforms`. The `uniforms` option gives their first values, and `set` changes them with the standard values. TypeScript reads the names and types from the WGSL. Each name takes a value of its kind, and a misspelled name fails the type check ([Typed uniforms](../guides/custom-shaders.md#typed-uniforms)).

[Uniforms](../shaders/surface-functions.md#uniforms) gives the packing rules and the 32-number limit.

The WGSL can sample up to 6 textures of its own. It declares each one as `var name: texture_2d<f32>;`, and samples it with the sampler `nameSampler`, which the engine declares. The `textures` option gives the textures by name, and [`setMaps`](#changing-the-textures-of-a-custom-material) changes them later. [Textures](../shaders/surface-functions.md#textures) gives the texture array, the sampler and the six-texture limit.

A texture samples as white until its image is on the GPU.

- A material made with `alphaMode: 'mask'` draws nothing where the surface function's `alpha` is below `alphaCutoff`.
- Materials made from the same WGSL share one shader. Each one has its own uniforms.
- A mesh needs texture coordinates to draw with a custom material.
- WGSL as plain text, which the plugin did not compile, throws [E1215](../errors/E1215.md). So does a whole shader that is not a [full shader](../guides/custom-shaders.md#full-shaders) of a material.
- A uniform or a texture that the WGSL does not declare, or a value of the wrong kind, throws [E1216](../errors/E1216.md).

### Changing the textures of a custom material

`setMaps(textures)` on a custom material changes the textures that its WGSL declares, by name. A texture replaces the texture of that name, `null` takes it away, so the shader samples white, and a texture that you leave out stays:

```ts
// sketch.ts, with the `worn` material whose WGSL declares detail and wear
worn.setMaps({ detail: other });
```

- Use it when a texture that the material samples goes away and a new one takes its place. An example is the wind's field [after a preset change](wind.md#presets-and-the-governor). The old texture may be destroyed after the call.
- The material keeps its place and its shaders, so nothing compiles again. Every draw of the material changes with it: the camera's, the shadows', the reflections' and the depth's.
- A call that changes a texture rebuilds the draw tables once, so do not change a texture in every frame. A call with the textures that the material has does nothing.
- The call checks every texture before it changes any. A name that the WGSL does not declare throws [E1216](../errors/E1216.md), and fails the type check where TypeScript sees the WGSL. A value that is not a texture throws it too. So do a cube texture, a volume texture, and a texture of several layers for a `texture_2d<f32>`.
- A destroyed texture and a destroyed material throw [E1101](../errors/E1101.md). A development build throws [E1103](../errors/E1103.md) for a texture of another engine.

A variable can hold the material as `CustomMaterial<typeof wgsl>`, which types both `set` and `setMaps`.

### The scene behind a surface

A surface function can read the depth of the opaque scene behind it. This gives water its shallow color near a shore and its deep color farther out, and foam where a rock nearly touches the surface. Call `sceneDistance(uv)` for the distance in front of the camera of the surface behind the point at the screen's place `uv`, or `sceneDepth(uv)` for its depth value. Declare the input in the `sceneInputs` option, then give the material its uniforms, with the WGSL from [Surface functions](../shaders/surface-functions.md#the-scenes-depth).

[lit.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lit.wgsl) holds the depth copy's binding.

```ts
const sheet = materials.shader({
    wgsl: water, // the surface function from the Surface functions page
    sceneInputs: ['sceneDepth'],
    alphaMode: 'blend',
    depthWrite: false,
    uniforms: { shallow: '#8fe0d2', deep: '#0b4a63', foam: '#f2fbff' },
});
```

The [water demo](https://github.com/null3d-engine/null3d/tree/main/examples/water) shows the whole surface.

- `sceneDepth(uv)` gives the scene's depth with 1 at the camera's near plane and 0 at its far plane, and 0 where nothing drew.
- `sceneDistance(uv)` gives the distance in front of the camera of that surface, in world units.
- The water's depth is the gap between the sheet and the surface behind it. Convert the sheet's own depth, `input.fragCoord.z`, to a distance with `camera.near` and `camera.far`, and subtract it from `sceneDistance(uv)`. A shore that fades over that gap ends softly against the bank instead of on the sheet's edge.
- `input.fragCoord` counts pixels from the top left of the render target on both GPU paths, so `input.fragCoord.xy / frame.resolution` is the `uv` of the point.
- The engine copies the opaque scene's depth after the opaque pass and before the transparent pass. A blended surface therefore reads the surfaces behind it.
- A surface in the opaque pass reads 0, the far plane, because the copy comes later. A surface in a scene pass or a reflection pass reads 0 too, because its view makes no copy.
- The copy is made while a material that declares the input draws, whatever the quality preset says. It costs one full-screen pass and one texture of four bytes for each pixel.
- On WebGL2 the copy holds the depth that the device stores. Where the device draws `reversed-gl` depth, `sceneDistance` is less precise. The engine draws `reversed` depth where the browser has `EXT_clip_control`.
- A material that reads the scene's depth samples up to 6 textures of its own, as every custom material does. The copy of the depth binds in a group of its own, so it takes none of their slots. The fragment stage then stays under WebGPU's limit of 16 sampled textures.
- The declaration and the WGSL must agree. Development builds throw [E1217](../errors/E1217.md) for a declaration that the WGSL never uses, and for WGSL that reads the depth without the declaration. They throw it too for a scene input that custom materials do not read.

[Surface functions](../shaders/surface-functions.md#the-scenes-depth) shows the helpers among the WGSL.

A surface function can set a clear coat and a sheen too, such as a coat where a stone is wet. The WGSL sets the surface's `clearcoat`, `clearcoatRoughness`, `clearcoatNormal`, `sheenColor`, `sheenRoughness`, `iridescence`, `iridescenceIor` or `iridescenceThickness`. Only WGSL that names one of them has the shaders that light the layers. The layer options of such a material give `defaultSurface` its values, and WGSL that never names them throws E1217 when you give it a layer option.

[Layers](../shaders/surface-functions.md#clear-coat-and-sheen) on the Surface functions page shows the WGSL.

### Values per row of a batch

The WGSL reads values of each draw through `frame`, `camera` and `object` ([Built-in values](../shaders/builtins.md)). On the rows of an instance batch made with `values: true`, `object.values` holds the row's four numbers from the batch's `values` array. So one material can sway each blade of grass in its own phase, and tint each one:

```ts
const sway = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    return vec3f(sin(frame.time + object.values.x) * 0.2 * input.uv.y, 0.0, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= mix(vec3f(0.3, 0.6, 0.1), vec3f(0.8, 0.7, 0.2), object.values.y);
    return s;
}
`;
const grass = materials.shader({ wgsl: sway, doubleSided: true });
```

A batch made with `colors: true` tints each row by its color in every material, as vertex colors do: `defaultSurface` takes it in `input.vertexColor`. [Instances and batching](../concepts/instances.md#per-row-values) shows a whole sketch.

A material with a vertex offset moves its shadows too, and it can declare `castsStill`, `swayDistance` or `fn coverage` for them, and give its speed with `setSwaySpeed`. [Vertex offsets](../shaders/surface-functions.md#vertex-offsets) and [Shadows](../shaders/surface-functions.md#shadows) on the Surface functions page give those rules, `s.shadowOffset` and `s.lampOffset`.

### Mirrors, polished floors and water

A custom material can reflect a [reflection pass](render.md#reflection-passes). Its surface function reads the pass's texture where the surface shows on the screen, and sets the surface's `reflection`. The engine lights that color as the light from the mirror direction. The material's Fresnel, metalness and specular values weigh it as they weigh the environment's reflection.

[Surface functions](../shaders/surface-functions.md#reflections) shows the WGSL, and [Custom passes](../guides/custom-passes.md#a-water-recipe) a water recipe. Standard materials take no reflection: give a polished floor a custom material with the floor's values.

## Ranges

When a factory, `set` or `setUniform` gets a value that the tables above do not allow, development builds throw an error:

- A number that is not finite, such as NaN or infinity, throws [E1203](../errors/E1203.md). This applies to each number of the Standard values and Decals tables, and to a depth bias. It also applies to the numbers of a pair or a transform, such as `lightMapRepeat` or `uvTransform`, and to a custom material's `swayDistance`. Only `attenuationDistance` takes Infinity.
- A finite number outside its range throws [E1108](../errors/E1108.md). A number that becomes infinity as a 32-bit float is outside every range.
- An `alphaMode` or `blending` that the engine does not know throws [E1217](../errors/E1217.md). So does a `lightMapDirection` without a `lightMap`, and the `weighted` blending on a custom material or on a material with `transmission`. A map that `setMaps` cannot give throws E1217 too: [Changing the maps](#changing-the-maps) lists them.

A release build leaves these number checks out, so a number outside its range reaches the GPU as it is. The color checks run in every build: a color outside its range throws [E1204](../errors/E1204.md) from a factory, `set` or `setUniform`, release builds included.

## Limits

One engine holds up to 1,024 materials at once, on both GPU paths and on every device. No option of `createEngine` changes the number, so the table cannot grow at the engine's start.

One more material throws [E1501](../errors/E1501.md), and its message gives the places taken. A material lasts until `destroy`, or as long as the engine. Create materials once in the setup and share them, and never create one per object or per frame.

- A destroyed material keeps its place only while something uses it: an object, an instance batch, a mesh's level or the override material. The place comes back when the last of them lets the material go, with no frame between. A user lets go through `setMaterial`, its own `destroy`, or a change of the levels or the override.
- So a setup can give each object of a model a new material and destroy the old one as it goes. It never holds both sets. Change a material with `set` and its maps with `setMaps` where you can, which take no new place.
- A place that comes free in `onLateUpdate` comes back when the engine has recorded that frame's draws. Until then, the frame may still draw an object with it.
- A scene swap destroys the old scene's objects before its materials, so their places come back before the new setup runs.
- A loaded model takes a place for each material of its file. A material whose parts differ in vertex colors, flat shading or light maps takes one place for each kind. A material with a normal map or a coat normal map takes two places when some of its parts have tangents and some lack them.
- Some features that the sketch uses make materials of their own and take places too, such as `scene.createVertexDraw` and the draws of add-ons.
- `engine.capabilities.maxMaterials` gives the number of places. `engine.measure()` reports the places in use as `materials.used`, and of those, the places of destroyed materials that something still uses as `materials.waiting`. In the sketch, `debug.frameStats().materials` gives the places in use.
- A development build warns once when three quarters of the places are taken, 768 of 1,024. The warning names the address of the sketch module.

```ts
const { materials } = await engine.measure(1);
console.log(`${materials.used} of ${materials.capacity} materials`);
```

## Related pages

- [Scene](scene.md): creating meshes with a material.
- [Objects and transforms](objects.md): `setMaterial` on a mesh.
- [Lights](lights.md): what lights a standard material.
- [Material layers](material-layers.md): specular reflection, transmission, subsurface, clear coat, sheen, iridescence and anisotropy.
- [Surface functions](../shaders/surface-functions.md): the WGSL of a custom material.
- [Math helpers](math.md#colors): sRGB and linear colors.
- [Decals](https://github.com/null3d-engine/null3d/tree/main/examples/decals): road paint, posters and stains projected onto a street.
- [Bump, displacement and parallax](https://github.com/null3d-engine/null3d/tree/main/examples/relief): hills and a brick wall whose depth comes from maps made in code.
- [Weighted blending](https://github.com/null3d-engine/null3d/tree/main/examples/weighted-transparency): eight crossing glass panes and 600 smoke puffs blend in any order.
- [Custom materials](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs): 900 crystals from one material that reads each row.
- [Scene depth behind a surface](https://github.com/null3d-engine/null3d/tree/main/examples/water): the water add-on reads the bed's depth through the surface.
- [Invisible surfaces that hide](https://github.com/null3d-engine/null3d/tree/main/examples/depth-only): a plane with `colorWrite: false` holds back a hall while the page shows through.

## API reference

[The API reference](reference/materials.md) lists every export of this page with its type and description. The engine's doc comments make it.
