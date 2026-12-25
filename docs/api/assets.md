---
id: api/assets
title: Assets
summary: "loadGltf, registerGltfExtension, loadTexture, loadImageBitmap, loadLut, lutFromData, starMapFromData, loadEnvironment, environmentFromData, builtinEnvironment, skyEnvironment, loadCubemap, loadLightProbeGrid, loadLightMap, lightProbeGridFile, loadJson, loadBinary, preload, onProgress, cache."
---

# Assets

The `assets` object of the sketch context downloads files and decodes them. The calls that load and make data return promises. Their downloads and decodes run outside the sketch's frames, so a frame never waits for them. The browser decodes images off the main thread.

```ts
import { defineSketch } from '@null3d/engine';

const BRICKS = '/tex/bricks.png';
const NORMALS = '/tex/bricks-normal.png';
const LEVEL = '/levels/one.json';

export default defineSketch(
  async ({ assets, page }) => {
    assets.onProgress((loaded, total) => page.post('loading', Math.min(1, loaded / Math.max(total, loaded))));
    const [bricks, normals, level] = await Promise.all([
      assets.loadTexture(BRICKS, { wrap: 'repeat' }),
      assets.loadTexture(NORMALS, { colorSpace: 'linear', wrap: 'repeat' }),
      assets.loadJson<{ enemies: number }>(LEVEL),
    ]);
  },
  // The three files start to download as soon as the module has loaded.
  { downloads: [BRICKS, NORMALS, LEVEL] },
);
```

## The calls

The calls are in [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

| Call | Gives |
| --- | --- |
| `loadGltf(url)` | A `Prefab`: a glTF model, whose objects `scene.instantiate` copies |
| `registerGltfExtension(handler)` | A function that unregisters the handler. The loader draws the primitives of the extension through it: [Extensions that add-ons read](#extensions-that-add-ons-read) |
| `loadTexture(url, options)` | A texture from a PNG, JPEG, WebP or AVIF file, or a KTX2 file of ETC1S, UASTC or UASTC HDR data, in the compressed format that the device supports. [Textures](textures.md) lists its options. |
| `loadImageBitmap(url, options)` | A decoded `ImageBitmap`, flipped for textures by default, as `loadTexture` decodes it |
| `loadLut(url)` | A color grading table from a `.cube` or a `.3dl` file, for `post.set({ lut })`. [Color grading tables](#color-grading-tables) says what it reads |
| `lutFromData({ size, data })` | A color grading table made from numbers in code, with no file. [Tables from numbers](#tables-from-numbers) says what it takes |
| `starMapFromData(stars, options)` | A map of the real stars for the physical sky, from a list of stars, and the Milky Way from a picture. [Star maps](#star-maps) says what it takes |
| `loadEnvironment(url)` | An `Environment` for `scene.setEnvironment`, from a file of `bunx @null3d/cli assets env` or from an HDR file: Radiance (`.hdr`) or OpenEXR (`.exr`). [Environments](#environments) says what it reads |
| `environmentFromData({ width, height, data })` | An `Environment` made from light that your code computes, with no file. [Environments from pixels](#environments-from-pixels) says what it takes |
| `builtinEnvironment('room')` | The built-in room, a white room with boxes and glowing panels for soft, neutral light, as an `Environment` |
| `skyEnvironment()` | The light of the scene's sky, as an `Environment` that follows the sky background |
| `loadCubemap(urls)` | A `Cubemap` of six images, a sky box for `scene.setBackground`. [Cube maps](#cube-maps) says what it reads |
| `loadLightProbeGrid(url)` | A version 1 probe grid baked outside the engine, as the options that `scene.setLightProbeGrid` takes. [Baked light](#baked-light) says what it reads |
| `loadLightMap(url, options)` | A version 2 light map baked outside the engine, as a texture for a material's `lightMap`, with the light's direction in its second mip level at half the radiance's sides. Its `uvSet` names the texture coordinates that the texture reads, its `padding` sets the ring that extends each lit island into the unlit space, `report` asks for the map's figures, and `directionCheck` sets what a direction fault does. The result keeps the metadata and lists the load's warnings |
| `lightProbeGridFile(grid)` | The bytes of the baked light file of a grid that `bakeProbes` made |
| `loadJson(url)` | The file parsed as JSON. [Large JSON files](#large-json-files) gives the limit |
| `loadBinary(url)` | The file's bytes, as an `ArrayBuffer` |
| `preload(urls)` | Nothing: it downloads the files ahead of their loads |
| `onProgress(handler)` | A function that removes the handler |
| `cache(name, version)` | A namespace of the browser's cache for data that the sketch or an add-on makes itself: [The cache of derived data](#the-cache-of-derived-data) |

The calls that make textures take a `group` option: `loadGltf`, `loadTexture`, `loadEnvironment`, `loadCubemap`, `loadLightMap`, `loadLut` and `loadLightProbeGrid`. The option names the [residency group](engine.md#residency-groups) of the textures that the load makes. The first frame waits only for the group `'first-view'`, which a load without the option joins. A later group's files download after the first view's files, and its textures upload after the first view's textures.

In [hold mode](../guides/testing.md#hold-mode), and while a recording replays, the calls run one at a time, so several loads take longer there.

<details>
<summary>Technical details: loads in hold mode and replays</summary>

Each load starts once the call before it has answered. A load makes its textures, meshes and materials as its files arrive, and the files arrive in another order on each run. A held frame would otherwise draw the scene's content in another order.

</details>

<details>
<summary>Technical details: when the assets code loads, and which calls answer at once</summary>

The `assets` API itself loads with its first call too, so a page that loads no file downloads none of it. Every promise answers once that code has arrived. Three calls answer at once. Both `registerGltfExtension` and `onProgress` give a function that removes the handler, and `onProgress` registers its handler when the code arrives. The `cache` call gives its namespace, whose reads and writes wait for the code.

</details>

## glTF models

`loadGltf` loads a glTF 2.0 model. It reads a `.glb` file, or a `.gltf` file with the buffers and images it names. It returns a `Prefab`, a template of the file's objects. The prefab makes each mesh, material and texture of the file once, and every copy of the model shares them. Then [`scene.instantiate`](scene.md#models-and-copies) creates a copy of its objects, or `scene.createInstances` draws many copies with instance batches. The [glTF model demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) loads one and lights it with the built-in room. The loader is in [gltf.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf.ts), its parser in [gltf-parse.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-parse.ts), and the prefab in [prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const lamp = await assets.loadGltf('/models/lamp.glb');
  scene.instantiate(lamp, { position: [0, 0, -2], castShadows: true });
  const { center, radius } = lamp.bounds; // frame the model with its bounds
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [center[0], center[1], center[2] + radius * 3], target: center }));
  return {};
});
```

A model that the tool wrote with `--stages` holds its coarsest level. Each finer level downloads from a file of its own. `loadGltf` returns once the coarse level is ready. The copies that you make then refine as the finer levels arrive.

The loader holds back a level that the camera never draws, and fetches it once the camera comes close enough to show it. So a page downloads the levels that its camera shows, and no others. `maxLevels` sets the most levels to load, the file's own counted first. Set 1 to draw the coarse level alone and download no stage.

A model with a cluster tree streams the tree's bands the same way, and a band counts as a level. [Levels of detail](../concepts/lod.md#levels-from-the-asset-tool) explains the files. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) loads models with levels and far cards.

A model's images may decode to more than the default 1 GiB. Set `decodedMemoryMiB` in the options to give the file a larger budget, from 64 to 16384 MiB. A scene of four 4096 material sets needs 2048 MiB, which leaves room for its arrays.

The budget caps two groups apart: each image that a material uses, at 4 bytes a pixel, and each array of the model. Each group may reach the budget. A file over the budget fails with E1416 before it decodes, and its message names the image and the total.

A worker parses the file outside the sketch's frames, and decodes the images that the file holds there. The files that a `.gltf` file names download through `assets`, so `preload` and `onProgress` cover them too.

A glTF sampler gives each texture its wrap modes and filters, but glTF has no field for anisotropic filtering. So a model's textures sample with none unless the load asks for it. Set `anisotropy` to keep floors, roads and walls sharp at a slant.

The option applies to every texture of the model: image files, images that the file holds and KTX2 textures. The quality preset's `maxAnisotropy` caps it, as it caps every texture, and a texture with a nearest filter takes none.

```ts
const street = await assets.loadGltf('/models/street.glb', { anisotropy: 8 });
```

| Option | Values | Default |
| --- | --- | --- |
| `maxLevels` | The most levels of detail to load, counting the file's own. A band of a cluster tree counts as a level. | Every level |
| `decodedMemoryMiB` | The most memory that one file may decode to, a whole number from 64 to 16384 MiB | 1024 |
| `rewriteUrl` | A function that checks or changes each address the file names, and returns null to refuse the file. [Models that users upload](#models-that-users-upload) shows it. | None |
| `lightMapUvCheck` | What the load does when the second texture coordinates of a node that draws a light map collapse triangles: `'warn'` logs one warning with the node names and counts, `'error'` refuses the file with E1416, and `'off'` skips the check. A node with no light map is not checked. A development build checks; `'error'` checks in either build. | `'warn'` |
| `anisotropy` | The anisotropic filtering of every texture of the model, a whole number from 1 to 16. The quality preset's `maxAnisotropy` caps it. Any other value throws E1208 before the file downloads. | 1, which is off |

<details>
<summary>Technical details: what the first load downloads</summary>

The first `loadGltf` call downloads the loader and its worker, about 15 KB after Brotli, so a page without glTF files downloads neither. The worker starts as soon as the loader has arrived, while the model file still downloads. The engine copies the vertex data into its own memory, and keeps no other copy of it.

</details>

The prefab turns each part of the file into the engine's own:

| In the file | In the engine |
| --- | --- |
| A node | A `Group`, or a `Mesh` for a node with a mesh of one material. A node with lights or a mesh of several materials becomes a group with one object for each |
| A mesh | One mesh for each material, with its vertex arrays in the types that the file holds them in, `KHR_mesh_quantization` types included. Points and lines are left out; development builds warn about them |
| A material | `materials.standard`, or `materials.unlit` with `KHR_materials_unlit`. [Material extensions](#material-extensions) lists what each extension sets. |
| A texture | A texture with the file's sampler and texture coordinates. `KHR_texture_basisu` textures load through the KTX2 transcoder |
| `EXT_texture_webp`, `EXT_texture_avif` | The texture's WebP or AVIF image, which the browser decodes in the loader's worker. A texture with a KTX2 image takes that first, then WebP, then AVIF. The texture's own image is a fallback for other loaders, and the engine does not download or decode it |
| `KHR_texture_transform` | Each map's own transform, in the material's `mapUvTransforms`: its offset, repeat and rotation. A map that the file gives no transform reads the texture coordinates as the mesh gives them |
| `KHR_lights_punctual` | Directional, point and spot lights, in glTF's units: lux for a directional light, and candela for a point or spot light |
| `KHR_node_visibility` | A node that the file hides draws nothing until a clip shows it |
| `NEEDLE_lightmaps`, `NEEDLE_components` | The light map that a node's Needle `MeshRenderer` names, on the material that draws the node: its radiance, read at the second texture coordinates, and the scale and offset that place it. The texture keeps its RGBM texels, which the material decodes as [Needle's viewer](../guides/baked-light-data.md#needle-light-maps) does. A skybox or reflection entry of the extension is left out |
| `KHR_animation_pointer` | Property tracks of a clip, which move a light's intensity, color or range, a material's values, the offset and scale of a base color or emissive texture's transform, and a node's visibility. A pointer the engine does not read leaves its value as the file has it, and development builds warn: [Property animation](animation.md#property-animation) |
| `EXT_mesh_gpu_instancing` | An instance batch for each copy, in `instance.batches` |
| A skin | Joints of the model's skeleton, which every copy's [animator](animation.md#models-from-gltf-files) poses. Joints are not objects. A skinned mesh goes in the copy's group |
| An animation | A clip that a copy's animator plays, with linear, step and cubic spline keys. The job workers resample it while `loadGltf` waits |
| A morph target | A morph target of the mesh, with the file's default weights. Clips that animate the weights play through the animator: [Morph targets](animation.md#morph-targets) |
| `KHR_meshopt_compression`, `EXT_meshopt_compression` | The decoded vertex and index data, as the uncompressed file holds it. The first file with meshopt data downloads the decoder, about 4 KB after Brotli. A fallback buffer never downloads |
| `KHR_draco_mesh_compression` | The decoded vertices and triangles. Normals and tangents become 8-bit integers, and texture coordinates between 0 and 1 become 16-bit integers. The first file with Draco data downloads Draco's decoder, about 60 KB after Brotli. Development builds warn about each such file and name the command that converts it to meshopt |

A mesh with vertex colors turns them on, and a mesh without normals shades flat. A mesh without tangents turns the normal map's green channel over. Blended materials write no depth. The engine finds the lights near each surface by their ranges. So a point or spot light without a range ends where its light falls below 0.001 lux.

`prefab.find(name)` reaches one node and its textures, and `prefab.bounds` frames the model. A custom shader of your own, such as one that bends leaves in the wind, can sample the node's textures through `maps`, by the standard material's option names such as `map`, `normalMap` and `emissiveMap`. [Prefab](reference/assets.md#prefab) lists every member.

### The materials of a model

`prefab.materials` holds the model's materials in the file's order. `prefab.materialValues` gives each of them as the loader read it, in the same order. Each entry has the material's `name`, whether it is `unlit`, the `values` that the loader gave `materials.standard`, and its textures in `maps`. Its `materials` lists every material that draws it. A test of `unlit` gives `materials` the type of its kind, so the materials of a lit entry take the standard material's values in `set`, such as `lightMapIntensity`.

The values leave out what depends on the part that draws the material. That is vertex colors, flat shading and the light map that the part's node names. They keep the normal map's green as the file gives it, and the loader turns it over for a part without tangents.

A part that draws the material another way, such as with vertex colors, draws a copy of it. The entry's `materials` holds the copies too, so one loop reaches every part. For any material that the load made, `prefab.mapsOf(material)` gives its textures.

A game reads a model's materials here, and fetches no file again. It can add baked light to one of them with [`setMaps`](materials.md#changing-the-maps), or make another material from its values:

```ts
const hall = await assets.loadGltf('/models/hall.glb');
const light = await assets.loadLightMap('/light/hall.json', { uvSet: 1 });
const floor = hall.materialValues.find((file) => file.name === 'floor');
if (floor) {
  for (const material of floor.materials)
    material.setMaps({ lightMap: light.texture, lightMapDirection: light.directionTexture });
  // Floor copies whose light map lies elsewhere in the texture need a material of their own.
  const { values, maps } = floor;
  const annex = materials.standard({ ...values, ...maps, lightMap: light.texture, lightMapOffset: [0.5, 0] });
}
```

### Textures that models share

Models that name one texture file share one texture. The levels of detail of one model are the usual case, when [the asset tool](../guides/assets-pipeline.md#models-that-share-a-picture) optimized them in one run. Three such levels then take the GPU memory of one texture set. The [shared textures demo](../../examples/shared-textures/sketch.ts) loads three levels of one pot and shows the texture memory with one shared texture and with one texture per level.

The texture is shared when the address that the file downloads from and the texture's options match. The address is the one after `rewriteUrl`. The options are color space, texture coordinate set, wrap modes, filter, mip levels, anisotropy and the progressive first map.

Two loads of one file with other `anisotropy` values each make their own texture. A load without the option shares with a load that gives 1. A texture with a nearest filter takes no anisotropy, so its loads share it whatever the value.

The first load makes the texture. A load that starts meanwhile waits for that texture alone, so the file downloads once. It does not wait for the first load's other files. The first load then makes the shared texture as soon as its image is ready, before its other textures.

Each model holds the texture once. `prefab.destroy()` gives the hold back, and the texture frees with the last model that holds it.

An image that the file holds, in its buffer or as a data address, belongs to that model alone. A call to `texture.destroy()` frees a shared texture for every model that holds it. The next load of the file makes it again.

A texture that several models hold takes no `texture.update()`: the call throws E1208. To change one model's look, make a texture of your own with `textures.fromImageBitmap` or `textures.fromData`, and set it on that model's material. A texture that one model holds alone takes the update and leaves the share. The next load of the file then makes the file's texture again.

### Material extensions

| Extension | What it sets | See |
| --- | --- | --- |
| `KHR_materials_unlit` | `materials.unlit` instead of `materials.standard` | |
| `KHR_materials_emissive_strength` | `emissiveIntensity` | |
| `KHR_materials_specular` | `specularIntensity`, `specularColor` and their maps | [Specular reflection](material-layers.md#specular-reflection-and-index-of-refraction) |
| `KHR_materials_ior` | `ior`. An `ior` of 0 becomes 1000, a surface that reflects nearly all light | [Specular reflection](material-layers.md#specular-reflection-and-index-of-refraction) |
| `KHR_materials_transmission` | `transmission`, and its map | [Transmission](material-layers.md#transmission) |
| `KHR_materials_volume` | `thickness`, `attenuationColor` and `attenuationDistance` | [Transmission](material-layers.md#transmission) |
| `KHR_materials_dispersion` | `dispersion`, which separates the light that passes through into colors | [Transmission](material-layers.md#transmission) |
| `KHR_materials_diffuse_transmission` | `diffuseTransmission`, `diffuseTransmissionColor` and their maps | [Light through thin surfaces](material-layers.md#light-through-thin-surfaces) |
| `KHR_materials_clearcoat` | `clearcoat`, `clearcoatRoughness`, `clearcoatNormalScale` and their maps | [Clear coat and sheen](material-layers.md#clear-coat-and-sheen) |
| `KHR_materials_sheen` | `sheenColor`, `sheenRoughness` and their maps | [Clear coat and sheen](material-layers.md#clear-coat-and-sheen) |
| `KHR_materials_iridescence` | `iridescence`, `iridescenceIor`, `iridescenceThicknessRange` and their maps | [Iridescence and anisotropy](material-layers.md#iridescence-and-anisotropy) |
| `KHR_materials_anisotropy` | `anisotropy`, `anisotropyRotation` and its map | [Iridescence and anisotropy](material-layers.md#iridescence-and-anisotropy) |
| `KHR_materials_volume_scatter` (a draft) | `subsurfaceRadius` and `subsurfaceColor`, each channel spreading `attenuationDistance` times its `multiscatterColor` | [Light under the surface](material-layers.md#light-under-the-surface) |

A material with many extensions can drop some textures, and development builds name each one that the loader drops. A coat or sheen roughness texture apart from the texture of its pair is never drawn, and neither is `scatterAnisotropy`.

<details>
<summary>Technical details: which textures a material with many extensions keeps</summary>

A masked material keeps its transmission, so its cut-out decides which pixels draw and the light from behind fills the rest. A material that also gives specular textures keeps both families: each transmission or thickness texture samples a specular slot's texture array.

A thickness texture stays out beside a specular color texture, whose sRGB texels never share its array. A layered material goes without its specular textures and its diffuse transmission, unless a layer map fills the array that it samples, and the loader notes the one that stays out. A coat roughness or sheen roughness texture that is not the texture of its pair is not drawn.

The coat's and the sheen's textures keep their places ahead of the iridescence's and the anisotropy's, whose textures are then noted. Transmission wins over diffuse transmission. A volume without an attenuation distance spreads no light, and `scatterAnisotropy` is not drawn.

</details>

### Freeing a model

`prefab.destroy()` frees every mesh, material and texture that the load made, and the model's skeleton and clips. A texture that another live model shares stays until that model goes too ([Textures that models share](#textures-that-models-share)). First destroy the copies that `scene.instantiate` made and the batches of `scene.createInstances`. They can go in the same frame, just before the model:

```ts
for (const copy of levelCopies) copy.destroy();
level.destroy();
const next = await assets.loadGltf('/levels/two.glb');
```

The next model takes the memory that the old one gave back, so a game that loads and drops levels keeps the same memory. While an object or batch still uses one of the model's meshes or materials, or plays its clips, `destroy` throws [E1111](../errors/E1111.md) and keeps the model. That covers objects of your own that you made with a mesh or material from `prefab.find`. Your own materials that map one of the model's textures draw with their colors alone after it. Calls that pass a destroyed model throw [E1101](../errors/E1101.md).

A load that fails frees everything that it made before the failure.

## Extensions that add-ons read

An add-on can read a glTF extension that the engine leaves out. It registers a handler before it loads a model. The loader then hands each primitive that carries one of the handler's extensions to the handler. The handler returns the meshes and materials that draw the primitive, and they join the model. The handler and its registry are in [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts), and the extension reader in [gltf-extensions.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-extensions.ts).

```ts
// A handler draws a marker at each primitive that carries the example extension.
const remove = assets.registerGltfExtension({
  extensions: ['EXT_example_marker'],
  load(data, context) {
    const mesh = context.geometry.box();
    const material = context.materials.unlit({ color: [1, 0.6, 0] });
    return { mesh, material };
  },
});
remove(); // the handler reads no more files
```

`assets.registerGltfExtension(handler)` returns a function that unregisters the handler. It throws [E1213](../errors/E1213.md) for an extension that another handler reads, for a handler that names no extension, and for a handler without a `load` function.

The loader calls `load` once for each primitive that carries one of the handler's extensions. It gets `data`, which describes the primitive, its node and the extension's JSON, and `context`, which holds the engine's `geometry` and `materials`. The primitive's attributes arrive as a `Float32Array` by their glTF name, unknown names included. [GltfExtensionData](reference/assets.md#gltfextensiondata), [GltfExtensionPrimitive](reference/assets.md#gltfextensionprimitive) and [GltfExtensionContext](reference/assets.md#gltfextensioncontext) list every member.

`load` returns one part, a list of parts, or nothing, which draws nothing. A part is `{ mesh, material }`. The loader places the parts at the primitive's node, so copies of the model draw them, and `prefab.destroy()` frees them. A primitive that a handler claims draws only what the handler returns.

The other primitives of the same mesh draw as usual. `load` may return a promise. In hold mode, `load` must not wait for another `assets` call, since that call waits for the load that runs the handler.

An add-on registers its own handler as its module loads, with the engine's `registerGltfExtension`, which serves every sketch of the thread. A page that imports the add-on then loads the add-on's files with no other call. `@null3d/splats` reads `KHR_gaussian_splatting` this way.

A handler that a sketch registers with `assets.registerGltfExtension` for the same extension reads its files in the add-on's place. A later add-on handler for the same extension replaces the earlier one, so a development reload of the add-on works. When two add-ons read one extension, the one that loaded last reads it.

A file that requires an extension which an add-on reads loads with that add-on's handler. Without it, the load fails with [E1417](../errors/E1417.md), and the message names the package to import. For example, the message for `KHR_gaussian_splatting` names `@null3d/splats`.

A file that only uses such an extension, and does not require it, draws without that extension's data when no handler reads it. Development builds warn about each name in a file's `extensionsUsed` that neither the loader nor a registered handler reads. When an add-on reads the extension, the warning names the package to import. Production builds print nothing.

## Color grading tables

`loadLut` reads two forms of file, `.cube` and `.3dl`, with tables of 2 to 256 texels a side. The table becomes a 3D texture of 4 bytes per texel: 144 KB for a table of 33, and 1.1 MB for one of 65. The readers are in [lut-files.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lut-files.ts), and the table itself in [lut.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lut.ts).

- A `.cube` file gives `LUT_3D_SIZE`, and the table's values from 0 to 1, red changing fastest. Its `TITLE` becomes the table's `title`. Its domain comes from `DOMAIN_MIN` and `DOMAIN_MAX`, or from DaVinci Resolve's `LUT_3D_INPUT_RANGE`, and becomes `domainMin` and `domainMax`. A table in 1D (`LUT_1D_SIZE`) fails with E1412.
- A `.3dl` file gives whole numbers, blue changing fastest, after an optional line of its input grid, such as `0 64 128 ... 1023`. The grid's points may differ from even steps by one, as rounding leaves them. The values' bit depth comes from a Lustre `Mesh` line, or else from the largest value.
- Values outside 0 to 1 are clamped, as the canvas would clamp them.
- The first table loads the readers, a file of about 2 KB. The thread that runs the sketch reads the file between frames: a table of 33 takes about 10 ms on a desktop.

`lut.destroy()` frees the table's GPU memory. Give `post.set` a table that lives. The comparisons build their color grade with `lutFromData`: the [night town](https://github.com/null3d-engine/null3d/tree/main/examples/compare/night-town), [battle](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) and [factory](https://github.com/null3d-engine/null3d/tree/main/examples/compare/factory) comparisons.

### Tables from numbers

`lutFromData` makes a table from numbers that your code computes. It takes the numbers in the order of a `.cube` file's lines, so a file and its numbers make the same table:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ assets, post }) => {
  // A warm grade: more red and less blue, 17 texels a side.
  const size = 17;
  const data = new Float32Array(size ** 3 * 3);
  let at = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        data[at++] = (r / (size - 1)) * 1.05;
        data[at++] = g / (size - 1);
        data[at++] = (b / (size - 1)) * 0.9;
      }
  post.set({ lut: await assets.lutFromData({ size, data }) });
  return {};
});
```

| Field | Values | Default |
| --- | --- | --- |
| `size` | The texels along each side, a whole number from 2 to 256. | Required |
| `data` | A `Float32Array`, a `Float64Array` or an array of numbers. It holds three numbers per texel, red, green and blue, or four, whose fourth the table skips. Red changes fastest, then green, then blue. The texel at red r, green g and blue b stands for the color (r, g, b) / (size - 1) of the domain. | Required |
| `domainMin`, `domainMax` | The colors that the first and the last texel along each axis stand for, as a `.cube` file's `DOMAIN_MIN` and `DOMAIN_MAX`. | `[0, 0, 0]` and `[1, 1, 1]` |
| `title` | A name, which becomes the table's `title`. | None |

- The values are display colors from 0 to 1. Values outside that range are clamped, as in a file. Divide 8-bit values by 255 first.
- The table becomes the same 3D texture of 4 bytes per texel that `loadLut` makes.
- The first table loads the code that makes it, the same file of about 2 KB that `loadLut` loads. The call's promise resolves once the texels are in engine memory, as `loadLut`'s does.
- Input that makes no table throws [E1208](../errors/E1208.md), and the message names the fault. That is a size outside 2 to 256, or data without three or four numbers per texel. It is also a number that is not finite, or a domain whose maximum is not above its minimum.

## Star maps

`starMapFromData` makes a map of the real stars from a list of numbers, for [`atmosphere.starMap`](environment.md#a-map-of-the-real-stars). It takes four numbers for each star:

| Number | Values |
| --- | --- |
| Right ascension | The star's place around the sky, in degrees from 0 to 360 |
| Declination | Its place above or below the sky's equator, in degrees from -90 to 90 |
| Magnitude | Its brightness as star lists give it: -1.46 for Sirius, and about 6 for the faintest star that an eye sees. Stars fainter than 6.5 stay out |
| Temperature | The temperature of its color, in kelvins: 3,500 for a red star, 9,900 for a white one |

The option `glow` adds the light between the stars, such as the Milky Way. It takes a picture of the whole sky without its stars: `width`, `height`, and `data` with four bytes for each pixel, as an `ImageData` has. The right ascension runs from right to left with 0 in the middle, and the sky's north pole is at the top. The map keeps details of about 0.7 degrees, so a picture 512 pixels wide is enough.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const picture = await assets.loadImageBitmap('/milky-way.jpg', { flipY: false });
  const { width, height } = picture;
  const canvas = new OffscreenCanvas(width, height).getContext('2d')!;
  canvas.drawImage(picture, 0, 0);
  const sirius = [101.29, -16.72, -1.46, 9900];
  const starMap = await assets.starMapFromData(sirius, {
    glow: canvas.getImageData(0, 0, width, height),
  });
  scene.setBackground({ atmosphere: { sunPosition: [0, -1, 0], stars: 1, starMap } });
});
```

The map is a small 3D texture of 393 KB, or 786 KB with a glow, whatever the number of stars. Stars closer than about a degree may move apart by as much, or shine as one. The first map loads the code that makes it.

`starMap.destroy()` frees the map. Take it off the sky first.

Where the engine keeps [no copies of textures](textures.md#when-the-browser-takes-the-gpu-away), as on a desktop by default, the sky shows no stars after a lost GPU until you make the map again.

## Environments

`loadEnvironment` reads two kinds of file:

- The KTX2 file that `bunx @null3d/cli assets env` writes, the fast path. It holds a cube map in `rgb9e5ufloat` or `rgba16float`, with one mip level for each step of roughness. It also holds the nine coefficients of its diffuse light.
- An HDR file of an equirectangular panorama: a Radiance file (`.hdr`) or an OpenEXR file (`.exr`). The engine filters it on the GPU at load, with the asset tool's steps.

The environments are in [environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts), the file reader in [environment-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment-file.ts), and the panorama reader in [panorama.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/panorama.ts) and [panorama-files.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/panorama-files.ts).

Prefer the tool's KTX2 file for maps that ship with a game; use an HDR file for maps that change, such as user uploads. The [environment light demo](https://github.com/null3d-engine/null3d/tree/main/examples/environment) shows the light of an HDR file, an EXR file, the generated sky and a computed dusk sky.

`builtinEnvironment('room')` makes a white room with six boxes, six glowing panels and one point light. It gives soft, neutral light. `skyEnvironment()` makes the light of the sky that [`scene.setBackground({ sky })`](environment.md#environments-cube-maps-and-the-sky) draws. The GPU draws each of them and filters it, so no file downloads. Give any of them to [`scene.setEnvironment`](environment.md#the-environment).

For a sky or a room of your own, [compute its pixels](#environments-from-pixels).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const [room, sunset, studio] = await Promise.all([
    assets.builtinEnvironment('room'),
    assets.loadEnvironment('/env/sunset.ktx2'),
    assets.loadEnvironment('/hdri/studio_2k.hdr'),
  ]);
  scene.setEnvironment(sunset, { intensity: 1.2 });
  return {};
});
```

- An `Environment` has its cube map's `size`, the width of the largest faces, its `levels`, its `format` and its GPU `bytes`.
- The first room, sky, HDR or pixel call starts the download of the code and shaders that make the room, and each call resolves once they are ready.
- A KTX2 file's cube map uploads in the frames after the load, and the scene draws without it until it is on the GPU. Load it while the scene loads.
- The first HDR file or image of pixels loads the panorama reader. The GPU filters the whole map in the next frame, before that frame draws. So no frame draws the scene without its light. Load HDR files and pixels while the scene loads.
- `builtinEnvironment` resolves once the code and the shaders that make the room are ready. The GPU then makes the whole map in the next frame, before that frame draws. Ask for the room while the scene loads. During play, the call makes one long frame.
- `skyEnvironment` loads the same code and shaders as the room, and resolves once they are ready. The next frame makes the whole map. Until the scene's first sky background, the map shows the sky's defaults.
- The sky's map follows the sky: a small change waits, and one last refresh captures the sky once it stops changing. The scene draws with the old map until the last stage. The map then blends into the new one over as many frames as the refresh took. It leaves out the sun's disc, whose light the scene's directional light gives.
- `environment.destroy()` frees the cube map's GPU memory. The scene then draws without it.
- Other KTX2 files, such as `loadTexture`'s, fail with E1412. So do supercompressed files.
- An HDR or EXR file always makes a map whose faces are 256 texels, and an image wider than 2,048 texels is averaged down first. For a sharper map, make a KTX2 file with `bunx @null3d/cli assets env --size` ([The asset pipeline](../guides/assets-pipeline.md#environment-maps)). The panorama reader reads single-part scanline files with every compression but DWAA and DWAB. Tiled, deep and multi-part files fail with E1412, as do Radiance files stored from the bottom row up.

<details>
<summary>Technical details: sizes, limits and GPU times</summary>

The first room, sky, HDR or pixel call downloads the code and shaders that make environment maps, 18 to 19 KB after Brotli. When the engine starts with volumetric clouds, the shaders that draw the clouds into the map come too. That is about 28 KB in all on WebGPU and 29 KB on WebGL2. The High and Ultra presets start with volumetric clouds, and the `cloudSteps` option turns them on at any preset.

The first HDR file or image of pixels loads the panorama reader and its worker, about 7 KB after Brotli. The worker reads each one outside the sketch's frames. The sky refreshes in stages, one a frame.

The first environment file loads the file reader, under 1 KB after Brotli. An unclipped sun, or other light beyond 65,408, keeps its share of the rough levels and the diffuse light. Only the sharpest level stops at 65,408, as in the tool's files.

The OpenEXR reader reads single-part files of scanlines with R, G and B channels, as half floats, floats or whole numbers. It reads every compression but DWAA and DWAB: none, RLE, ZIPS, ZIP, PIZ, PXR24, B44 and B44A.

The room's map takes about 20 ms of GPU time on a MacBook Pro, and 50 to 110 ms on recent phones. The sky's map takes about 10 ms on a MacBook Pro. The sky refreshes in 20 stages, each about 1 ms of GPU time on a MacBook Pro. It then blends the new map in over 20 frames, about 0.05 ms each. A sun that turns less than half a degree leaves the map as it is, and so does a color value that drifts by less than 2%.

After Brotli, Venice Sunset's 2K Radiance file takes 3.8 MB and its map 1.4 MB. A 1K OpenEXR file and its map take about 1.3 MB each. [Sky, fog and environment light](../concepts/environment.md#sky-and-backgrounds) gives the detail.

</details>

[Sky, fog and environment light](../concepts/environment.md#environment-maps) says how an environment lights the scene.

### Environments from pixels

`environmentFromData` makes an environment from light that your code computes, such as a sky of your own. It takes the pixels of an equirectangular image. A file and its pixels make the same environment:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  // A blue sky that pales toward the horizon, over dark ground, with a warm glow toward +X.
  const [width, height] = [256, 128];
  const data = new Float32Array(width * height * 3);
  let at = 0;
  for (let y = 0; y < height; y++) {
    const up = Math.cos(((y + 0.5) / height) * Math.PI);
    for (let x = 0; x < width; x++) {
      const toward = Math.max(0, Math.cos(((x + 0.5) / width - 0.5) * 2 * Math.PI));
      const glow = up > 0 ? 4 * toward ** 8 * (1 - up) ** 4 : 0;
      data[at++] = (up > 0 ? 0.6 - 0.4 * up : 0.08) + glow;
      data[at++] = (up > 0 ? 0.7 - 0.3 * up : 0.07) + glow * 0.6;
      data[at++] = (up > 0 ? 0.9 : 0.06) + glow * 0.3;
    }
  }
  const sky = await assets.environmentFromData({ width, height, data });
  scene.setEnvironment(sky);
  scene.setBackground(sky);
  return {};
});
```

- `data` is a `Float32Array` of linear light. It holds three numbers per pixel, red, green and blue, or four, whose fourth the environment skips.
- The top row, straight up, comes first. The middle column faces +X, and the column three quarters of the way across faces +Z. An HDR file holds its image the same way.
- A number that is negative or not finite counts as no light, as in a file. Light brighter than 65,408 keeps its share of the rough reflections and the diffuse light.
- Each side is a whole number from 1 to 16,384. An image wider than 2,048 pixels is averaged down first, so a larger one adds no detail. The map has faces of 256 texels, as an HDR file's has.
- The call copies the numbers once, and the copy moves to the worker. Leave the array's numbers as they are until the promise resolves. Then change it, and use it again.
- A worker reads the pixels outside the sketch's frames. The GPU filters the whole map in the next frame, before that frame draws. Make environments while the scene loads, because a call during play makes one long frame.
- The call takes no `group`. It counts as a load of the group `'first-view'`, so [`engine.settled`](engine.md) waits for it when the setup does not.
- Each call makes a new environment. To replace one, give the new one to `scene.setEnvironment`, and to `scene.setBackground` where the old one shows. Then call `destroy()` on the old one.
- For the sky that `scene.setBackground({ sky })` draws, use `skyEnvironment()`. It follows the sun with no pixels to compute.
- Each texel of the map spans about a third of a degree. A small, bright sun disc then shows the texels' square shape, most of all in a background with no blur. Draw the sun as a soft glow a few degrees wide. Or leave its disc out, and give its light with a directional light.
- Give the lower half of the image light too. Metal shows only what it reflects, so a ground or sea near black turns the lower half of every metal object black.
- An environment that only a later view shows can wait for `engine.firstFrame`, and the first frame then does not wait for its pixels. It still counts in `'first-view'`, so `engine.settled` waits for it. When [`engine.held`](sketch.md#the-engine-field) is true, await it in the setup instead: a held frame then shows it.
- The [environment light demo](https://github.com/null3d-engine/null3d/tree/main/examples/environment) computes a dusk sky in [`dusk.ts`](https://github.com/null3d-engine/null3d/blob/main/examples/environment/dusk.ts), with a soft sun and a sea that mirrors the sky. It makes the sky after the first frame, and shows it with no blur as its background.
- Input that makes no image throws [E1208](../errors/E1208.md), and the message names the fault. That is a side that is not a whole number from 1 to 16,384, an array that is not a `Float32Array`, or a wrong count of numbers.

## Cube maps

`loadCubemap` loads six images into a cube map. Give their addresses in this order: the faces toward +X, -X, +Y, -Y, +Z and -Z. The engine reads the faces as seen from inside the cube, mirrored across x, so a common six-image sky box shows the right way round. Each face is square, every face has the same size, and a face takes at most 2,048 pixels a side. Give the cube map to [`scene.setBackground`](environment.md#environments-cube-maps-and-the-sky).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((face) => `/sky/${face}.jpg`);
  scene.setBackground(await assets.loadCubemap(faces), { rotation: [0, Math.PI, 0] });
  return {};
});
```

- The images decode off the sketch's frames, as `loadTexture`'s do, with their first row at the top of each face. Each face keeps the sRGB colors of its image.
- The faces upload in the frames after the load. The view shows the background color until they are on the GPU.
- A `Cubemap` has its faces' `size` and its GPU `bytes`. `cubemap.destroy()` frees its GPU memory, and the view then shows the background color.
- A cube map does not light the scene, and it does not blur. For both, load an environment from an HDR or EXR image with `loadEnvironment`.
- Faces that are not square, or not of one size, fail with E1412. So does an image that does not decode. A list that does not hold six addresses fails with E1208.

## Baked light

`loadLightProbeGrid` reads a probe grid that a tool outside the engine baked. It gives the texture and the three placement values that [`scene.setLightProbeGrid`](environment.md#the-light-probe-grid) takes.

`loadLightMap` reads a light map from a small metadata file. The file names a binary radiance file and, for a direction, a binary direction file beside it. The loader gives a texture for a material's `lightMap`. A directional map also stores the light's direction in the texture's second mip level, at half the radiance's sides.

`directionTexture` is that same texture, which a material takes as `lightMapDirection`. The shader mirrors a direction below the surface into its hemisphere, and leans a zero direction to the mesh's normal. A missing or stale direction then does not draw black. [The direction's weight](../guides/baked-light-data.md#the-directions-weight) gives the formula.

`lightProbeGridFile` writes the file of a grid that `bakeProbes` made. The engine's own bake and a bake elsewhere therefore give one format. A grid with a [live bounce](environment.md#a-bounce-that-follows-the-sun) keeps that bounce in its file. The reader is in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

A light map's `scale` multiplies the radiance's linear values. An `rgb8` map keeps its 8-bit sRGB texture at any scale, and each material that maps it multiplies its `lightMapIntensity` by the scale. An `rgba16float` map stores its values times the scale. [Baked light data](../guides/baked-light-data.md#large-baked-maps) gives the memory of each.

A light map's texture reads the set of texture coordinates that the `uvSet` option names: 0, the first set, unless the option gives 1. Most bakes place a light map on a mesh's second set, so load those with `{ uvSet: 1 }`. A texture's `uvSet` is fixed when it loads, so the option is the only way to put the map on the second set.

The loader pads each lit island at load, so a sample beside it reads its edge instead of black. `padding` sets the ring's width in texels at the radiance's resolution, and the default is 8. The direction's ring is half as wide. Padding is in memory only, and the padded direction stays with the loaded map. [Baked light data](../guides/baked-light-data.md#when-a-light-map-draws-black-patches) shows how to trace a black patch.

The parts of a light map download together through `assets`, so each one counts in `onProgress`. [Baked light data](../guides/baked-light-data.md) gives a complete file of each kind and the members.

The loaded map keeps the metadata file's JSON as `metadata`, frozen, with the members that the engine does not read. A bake tool can keep its record of the scene it baked there. `warnings` lists the warnings that the load raised, as `{ code, message }`. The console prints each as `null3D <code>: <message>`.

Every build raises W1444 for a map whose metadata sets `proofOnly: true`; any other value raises nothing. Every build also raises W1445 when the map's levels, with those of other light-map loads in progress, need more engine memory than is left under the memory maximum, or when its levels, with those of other light-map loads in progress and the textures that the engine holds, take more GPU memory than the texture memory budget. The held textures count at the fewest levels that the budget can leave them, and it drops no level of a light map or of a texture made from data. Its message also gives the most that the load's arrays take on the JavaScript heap. A development build adds three checks of the payloads, and `report: true` runs them in any build. Their code downloads with the first load that runs them:

- W1440: zero radiance texels in holes that the padding could not fill.
- W1441: zero-length directions where the radiance is lit.
- W1442: directions that are not unit vectors.

`report: true` also gives the map's figures and memory as `report`. `directionCheck: 'error'` refuses a map with a W1441 or W1442 fault, with E1434 in every build, for an asset test. `'off'` skips the direction checks. [What the loader checks](../guides/baked-light-data.md#what-the-loader-checks) describes each code.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials, page }) => {
  // The metadata, the radiance file and the direction file each report their bytes.
  assets.onProgress((loaded, total, url) =>
    page.post('loading', {
      text: 'Loading the baked light',
      detail: `${loaded} of ${total} bytes`,
      value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
    }),
  );
  scene.setLightProbeGrid(await assets.loadLightProbeGrid('/light/probe-grid.json'));
  const map = await assets.loadLightMap('/light/light-map.json');
  materials.standard({ lightMap: map.texture, lightMapDirection: map.directionTexture });
  return {};
});
```

The first load of either kind loads the reader, about 5.3 KB after Brotli. A file that the engine cannot read rejects with [E1434](../errors/E1434.md), and the message names the fault.

The radiance and direction levels take GPU memory together and pass through the engine's shared memory, which has [a maximum](engine.md#memory). [Baked light data](../guides/baked-light-data.md#large-baked-maps) gives the figures, the memory limits and the choices for a very large venue.

## Addresses

A relative address resolves against the page's address, in every thread mode, as it would in a page's own script. So `assets.loadTexture('tex/bricks.png')` on `https://example.com/game/` loads `https://example.com/game/tex/bricks.png`. An address from `new URL('./bricks.png', import.meta.url)` resolves against the sketch module instead, and Vite then ships the file with the build.

## Loading screens

The files that the setup loads start sooner when `defineSketch`'s `downloads` option names them. A live start then begins to download them as soon as the sketch's module has loaded, before the setup runs ([The download list](sketch.md#the-download-list)). A development build warns when one of the setup's loads waited for another ([Loads one after another](sketch.md#loads-one-after-another)). The downloads are in [downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts).

`preload` downloads files ahead of the loads that use them, all at once, and resolves when every file has arrived. Use it for files that a later stage loads during play. The next load of each address takes its file from memory, so it downloads nothing. The files wait in memory until then.

`onProgress` calls its handler as a download's bytes arrive and when one finishes or fails. It passes two counts: the bytes downloaded so far and the bytes expected so far. The expected bytes are the lengths of the responses that gave one, and 0 while none has. A response with no length still counts its bytes into the first count, so a page draws `Math.min(1, loaded / Math.max(total, loaded))`.

A download that fails counts as finished too, so a loading bar reaches its end. It counts the bytes its response announced, or one byte when it announced none. Each call names the address whose bytes moved. The files of the download list count too, also the bytes that arrived before the setup added the handler.

`onProgress` counts every download that a loading call makes. That covers images, KTX2 files, environments, color grading tables, cube maps, glTF files and the files a model names. It also covers a baked light metadata file and each of its parts, JSON files, binary files, the `preload` list and the download list. A host that shows a byte bar therefore counts the whole load, not one kind of file.

`onProgress` counts downloads, not decodes. The engine also reports the start's texture decodes and uploads through `createEngine`'s `onProgress`, as `texture-decode` and `texture-upload` with counts in textures and each group's `fraction` of done work. A page that shows "Decoding textures 37 of 69" needs no counter of its own.

Each texture report gives its residency group, and a later group also reports after the setup ([Residency groups](engine.md#residency-groups)). The same counts arrive during a scene swap through `engine.swapScene`'s `onProgress`.

```ts
assets.onProgress((loaded, total, url) => page.post('loading', { loaded, total, url }));
await assets.preload(['/tex/a.png', '/tex/b.png', '/tex/c.png']);
// The handler gets each file's bytes as they arrive: (40_000, 120_000) while a.png downloads, then
// (120_000, 120_000) as the last of the three arrives.
```

[Loading screens and warm-up](../guides/loading-screens.md) shows a whole loading screen. The [glTF model demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) drives its loading bar this way, through the demos' shared helper.

## Large JSON files

A JSON file of several megabytes stalls a start. The thread that runs the sketch parses the whole text in one call. On a page that runs the sketch on its main thread, the page waits too. A base64 payload inside the JSON adds a second pass over the same bytes. `loadJson` warns in development builds when a response passes 1 MiB, and names the file.

Put large values in binary files beside a small metadata file, and load each part with `loadBinary`. The [baked light format](../guides/baked-light-data.md) does this: its metadata is a few hundred bytes, and its radiance and direction are binary files. The parts download together, each one counts in `onProgress`, and no step parses them as text.

`loadJson` is for small data, such as a level's layout or a list of names. A sketch that must parse a large text for a format of its own posts a phase of its own. It posts one before and one after the parse, so its loading bar names the step instead of stopping:

```ts
page.post('loading', { text: 'Reading the level' });
const level = await assets.loadJson('/level/large.json');
page.post('loading', { text: 'Building the level', value: 0 });
```


## Caching

Loads of one address at the same time share one download. Files that `preload` or the download list downloaded wait in memory until a load takes them. The HTTP cache keeps everything else, as it does for a page's own requests. The download code is in [downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts).

A download that the network rejects, or that a server answers with a 5xx, is tried once more after a short wait. A tunnel or a proxy can refuse the first request of a session while the same file serves a moment later. A refused answer such as a 404, and a body that arrived but will not read, are reported at once.

A game that plays with no network caches its files and the engine's in its own service worker, as [Offline play](../guides/offline-play.md) shows. [Caches between visits](../getting-started/hosting.md#caches-between-visits) shows how each cache fits in.

### The cache of derived data

The engine keeps the data that it makes from files in the browser's storage. A repeat visit reads the data back instead of making it again. The KTX2 loader keeps each file's transcoded texels there, and the glTF worker keeps each file's parsed data, its vertex arrays included.

A repeat load of a model reads that data and skips the parse. Its images still decode, because the browser's `ImageBitmap` cannot be stored. A page whose KTX2 files are all in the cache never downloads the transcoder. The cache is in [derived-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/derived-cache.ts).

`assets.cache(name, version)` gives a sketch or an add-on its own namespace in the same cache, for data that it makes itself, such as a generated terrain:

```ts
const tiles = assets.cache('my-game/terrain', 3);

async function tile(x: number, z: number): Promise<Float32Array> {
  const key = `${WORLD_SEED}:${x}:${z}`;
  const stored = await tiles.get(key);
  if (stored) return new Float32Array(stored.slice().buffer);
  const heights = makeHeights(WORLD_SEED, x, z);
  void tiles.put(key, new Uint8Array(heights.buffer));
  return heights;
}
```

- `name` names what makes the data, such as an add-on's package name. `version` is the version of the bytes that it makes. Change it whenever the same key would give other bytes. The first call with a new version deletes the entries of the name's other versions.
- The key names every input that the bytes come from, such as a seed, a hash of a file or a record's content. Then an entry never goes stale.
- Store bytes: numbers and typed arrays come back exactly as they went in. Never store engine objects.
- `get` never rejects. It answers `undefined` on a miss, a failed read, an entry that fails its check on read, and when the cache is off. Make the data on every such answer. The bytes may be a view of a larger buffer, so copy them, as `slice()` does above, before you read them as another typed array.
- `put` returns at once, and the write starts after the call. Leave the bytes unchanged until its promise resolves. A write that fails, or that would hold too much memory, is dropped.
- The cache works in the sketch worker and on the page's thread. In the sketch worker it reads fastest.
- Every namespace shares one budget, a tenth of the storage that the browser allows the page's origin. Past it, the cache deletes the entries used longest ago.
- The glTF worker keeps parsed models in the engine's own store only. A store that the sketch passes to `cache`, `cache: false` and the page's `?derived-cache=off` switch keep none, because the worker cannot reach a store of another thread. Each load then parses its file as a first visit does.
- An entry's version holds the engine's version, so an engine upgrade starts with no entries. A damaged entry, a failed read and a failed write are misses, and the load makes its data again.

<details>
<summary>Technical details: how much the cache keeps</summary>

Chrome and Firefox allow about 10 GiB, so the cache keeps about 1 GiB there, and Safari on an iPhone keeps about 3.8 GiB.

The browser can still delete the origin's storage. Under storage pressure, it deletes the storage of whole origins, the least recently used first. Safari deletes it after seven days of browsing without a visit to the site, unless the game runs from the Home Screen. The engine never asks for persistent storage, because Firefox asks the player with a prompt. A game can ask for it with `navigator.storage.persist()`.

</details>

### Choosing a store

The engine keeps the cache in the origin private file system. Pass a store to `defineSketch`'s `cache` option to keep it elsewhere, or `false` to keep none. The store interface is in [cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/cache.ts):

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { indexedDbCache } from '@null3d/engine/cache';

export default defineSketch(setup, { cache: indexedDbCache({ maxBytes: 512 * 2 ** 20 }) });
```

`indexedDbCache(options)` returns a store in IndexedDB. It comes from `@null3d/engine/cache`, so a page that names no store downloads none of it. `maxBytes` caps the bytes that all its namespaces share; without it, the store keeps a tenth of the storage that the browser allows the page's origin. Past the cap, it deletes the entries used longest ago, and a damaged entry is a miss that the load makes again. The store is in [indexed-db-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/indexed-db-cache.ts).

The browser reads the engine's own store faster on most devices. Choose IndexedDB when the data must sit beside a host's own records, or where the origin private file system is missing.

The store belongs to the thread that makes it. Create it in the sketch module, as above, or on the page when the sketch runs there. A store made on the page cannot reach a sketch worker.

### A store of your own

A store implements `CacheStore`. `namespace(name, version)` gives a `DerivedCache`, and `clear()` deletes every entry:

```ts
import { defineSketch, type CacheStore } from '@null3d/engine';

const entries = new Map<string, Uint8Array>();

const store: CacheStore = {
  namespace(name, version) {
    return {
      name,
      version,
      async get(key) {
        return entries.get(`${name}\n${version}\n${key}`)?.slice();
      },
      async put(key, bytes) {
        entries.set(`${name}\n${version}\n${key}`, bytes.slice());
      },
    };
  },
  async clear() {
    entries.clear();
  },
};

export default defineSketch(setup, { cache: store });
```

This store keeps its entries in memory, so they last one visit. A store that keeps them across visits saves whole entries, checks each entry on read, and caps its size. A read that finds a damaged entry returns `undefined`, and the caller makes the data again. The engine does not check or trim a store that it does not own.

- `get` and `put` never reject. A miss, a failed read and a refused write all answer `undefined` or end.
- `put` returns at once. Leave the bytes unchanged until its promise ends.
- A new version of a name starts empty. The store deletes the entries of the other versions.
- `clear` deletes every entry, so a user's request to free space can call it.

The `?derived-cache=off` switch turns every store off, so every load makes its data again, as on a first visit ([Testing](../guides/testing.md#switches-for-tests)).

## Errors

Each call rejects with an engine error that says how to fix the problem:

| Code | When |
| --- | --- |
| [E1411](../errors/E1411.md) | The file did not download: the server answered with an error, such as 404, or the network failed |
| [E1412](../errors/E1412.md) | The file downloaded, but the browser could not decode the image, the file was not a KTX2 file that the engine loads, the file was not valid JSON, it held no color grading table that the engine reads, or it was not an environment map of `bunx @null3d/cli assets env`. A KTX2 file also fails before it transcodes when it passes a limit, such as a side larger than `textures.maxSize` |
| [E1208](../errors/E1208.md) | An option value that the call does not take, such as a `decodedMemoryMiB` outside 64 to 16,384 or an `anisotropy` outside 1 to 16. A texture option that the engine does not know, or one that a KTX2 file cannot take. Also numbers that `lutFromData` cannot make a table from, or pixels that `environmentFromData` cannot make an environment from |
| [E1416](../errors/E1416.md) | `loadGltf` got a file that is not a glTF 2.0 model it can read: broken JSON, an offset or a count past the data, a missing buffer or image, or a loop of nodes. Or its Draco data does not decode to what its accessors say. Or the file passes a limit on what one file may decode to, as [Assets and prefabs](../concepts/assets.md#limits-on-each-file) lists |
| [E1109](../errors/E1109.md) | `loadGltf` made a mesh too large for engine memory |
| [E1417](../errors/E1417.md) | `loadGltf` got a file that requires an extension the engine does not read |
| [E1434](../errors/E1434.md) | `loadLightProbeGrid` or `loadLightMap` got a file that is not a baked light file that the engine reads: a version that is wrong for its kind, a count that does not match its payload, or text that stopped early. `loadLightMap` with `directionCheck: 'error'` also refuses a direction fault |
| [E1406](../errors/E1406.md) | The files of the KTX2 transcoder, the glTF loader or its decoders, the table makers, the environment map reader, the panorama reader or the baked light reader did not download, when the first such file, table, environment or grid loads |
| [E1213](../errors/E1213.md) | `builtinEnvironment` got a name that no built-in environment has |
| [E1413](../errors/E1413.md) | A file from another origin, whose server did not allow the page to read it |

`preload` rejects with the error of the first file that fails. The files that arrived stay in memory, and a later load of the failed file tries again. A file of the download list that fails has no caller to reject. The load that takes it rejects with its error, such as E1411, which names `defineSketch()`'s downloads.

## Models that users upload

A model file can name any address for its buffers and images, and the page downloads them with its cookies. A file from a user could name an address of your own API. So a page that loads such models should check each address with the `rewriteUrl` option of `loadGltf`. It gets each address that the file names, resolved, and returns the address to download, or null to refuse the file with E1416.

```ts
// sketch.ts: models from users may name only files beside them
const allowed = new URL('/uploads/', location.href);
const model = await assets.loadGltf(upload, {
  rewriteUrl: (address) => (address.href.startsWith(allowed.href) ? address : null),
});
```

Every loader also checks each file's limits before it allocates, as [Assets and prefabs](../concepts/assets.md#limits-on-each-file) lists. So a broken or hostile file fails with its code, and does not fill the tab's memory.

## Files from other origins

The browser reads a file from another origin, such as a CDN, only when its server allows the page's origin with an `Access-Control-Allow-Origin` header. The engine downloads with `fetch`, so the file needs that header on every page, threaded or not. [Hosting](../getting-started/hosting.md) covers the headers.

## Related pages

- [Assets and prefabs](../concepts/assets.md): formats, prefabs, budgets and memory.
- [The asset pipeline](../guides/assets-pipeline.md): the tool that writes the optimized files.
- [Scene API: models and copies](scene.md#models-and-copies): `instantiate` and prefabs.
- [Textures API](textures.md): GPU textures, KTX2 and canvases.
- [Baked light data](../guides/baked-light-data.md): the format that `loadLightProbeGrid` reads.

## API reference

[The API reference](reference/assets.md) lists every export of this page with its type and description. The engine's doc comments make it.
