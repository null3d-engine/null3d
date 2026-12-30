---
id: concepts/assets
title: Assets and prefabs
summary: "glTF, KTX2, meshopt, Draco; prefabs and instantiate; upload budgets; memory."
---

# Assets and prefabs

Assets are the models, textures and meshes that a scene draws. A glTF model loads into a prefab, a template whose meshes, materials and textures exist once on the GPU. Each copy of the model creates only its objects, and draws with the prefab's data. Files download and decode outside the sketch's frames, so a large model never stalls one.

<details>
<summary>Technical details: Assets and prefabs at a glance</summary>

```mermaid
flowchart LR
    gltf["glTF files"] -->|"assets.loadGltf:<br/>parsed in a worker"| prefab["A prefab: meshes,<br/>materials, textures<br/>and nodes, made once"]
    prefab -->|"scene.instantiate,<br/>scene.createInstances"| copies["Copies that share<br/>the prefab's GPU data"]
    files["Image and KTX2 files"] -->|"assets.loadTexture:<br/>decoded or transcoded<br/>outside the frame"| textures["Textures in the<br/>device's own format"]
    arrays["Vertex arrays:<br/>floats or 8-bit and<br/>16-bit integers"] -->|"geometry.fromArrays"| meshes["Meshes that keep<br/>their integer types"]
    prefab --> textures
    prefab --> meshes
    textures -->|"a byte budget<br/>per frame"| gpu["GPU memory"]
    meshes --> gpu
```

</details>

## Models and prefabs

`assets.loadGltf` loads a glTF 2.0 model. A worker parses the file outside the sketch's frames, so a large model never stalls a frame. The loader then makes each mesh, material and texture of the file once, and returns a prefab. Then `scene.instantiate(prefab)` creates the model's objects under one new group, with one batch of queued changes. Each copy shares the prefab's GPU data, so ten copies of a model add only their own objects. The skins, clips and morph targets of glTF files load and animate.

The loader is in [gltf.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf.ts), its worker in [gltf-worker.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/workers/gltf-worker.ts), and the prefab in [prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

![The Khronos BoomBox on a polished turntable in a dark studio.](../images/concepts/assets/gltf-model.webp)

The glTF models demo: the Khronos BoomBox on a turntable.

```ts
// sketch.ts
const ship = await assets.loadGltf('/models/ship.glb');
const first = scene.instantiate(ship, { position: [0, 0, 0] });
const second = scene.instantiate(ship, { position: [8, 0, 0] });
const many = scene.createInstances(ship, 200); // one row places a whole ship
```

For hundreds or thousands of copies, `scene.createInstances(prefab, count)` draws them with instance batches instead of objects, one batch for each mesh of the model. The batches share their rows, so one write to a row moves every part of that copy. [Scene](../api/scene.md#models-and-copies) covers the three ways to copy, and [Assets](../api/assets.md#gltf-models) lists what each part of a file becomes. The [glTF models demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) loads a model into a prefab.

Before you publish a model, run it through `bunx @null3d/cli assets optimize`. The command stores its meshes as integers compressed with meshopt, and its textures as KTX2 files. The model then downloads less and takes less GPU memory. [The asset pipeline](../guides/assets-pipeline.md) covers it.

The loader reads `.glb` files, and `.gltf` files with the files they name. It reads the common extensions for compressed meshes and textures, physically based materials, lights, animation, instancing and levels of detail. It reads the asset tool's own extensions too. A file that requires an extension the loader does not read fails with [E1417](../errors/E1417.md). The loader leaves out other extensions that a file only uses, and the model draws without them. [Assets](../api/assets.md#gltf-models) says what each extension becomes.

<details>
<summary>Technical details: the glTF extensions the loader reads</summary>

| Group | Extensions |
| --- | --- |
| Meshes | `KHR_mesh_quantization`, `KHR_meshopt_compression`, `EXT_meshopt_compression`, `KHR_draco_mesh_compression`, `EXT_mesh_gpu_instancing`, `MSFT_lod` |
| Textures | `KHR_texture_basisu`, `EXT_texture_webp`, `EXT_texture_avif`, `KHR_texture_transform` |
| Materials | `KHR_materials_unlit`, `KHR_materials_emissive_strength`, `KHR_materials_specular`, `KHR_materials_ior`, `KHR_materials_transmission`, `KHR_materials_volume`, `KHR_materials_dispersion`, `KHR_materials_diffuse_transmission`, `KHR_materials_volume_scatter`, `KHR_materials_clearcoat`, `KHR_materials_sheen`, `KHR_materials_iridescence`, `KHR_materials_anisotropy` |
| Lights and light maps | `KHR_lights_punctual`, `NEEDLE_lightmaps`, `NEEDLE_components` |
| Animation and visibility | `KHR_animation_pointer`, `KHR_node_visibility` |
| The asset tool's own | `NULL3D_mesh_bvh`, `NULL3D_occluder`, `NULL3D_clusters`, `NULL3D_pieces` |

</details>

The extension lists are in [gltf-parse.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-parse.ts).

An add-on can read an extension that the engine leaves out. It registers a handler with `assets.registerGltfExtension`, and the loader draws the primitives that carry the extension through that handler. Without the handler, a file that requires such an extension fails with E1417, and the message names the package to import. [Assets](../api/assets.md#extensions-that-add-ons-read) gives the handler's shape.

### Compressed meshes

meshopt compression makes a model's vertex and index data several times smaller to download. The loader decodes it in its worker with meshoptimizer's own decoder, so the meshes match what any other meshopt decoder reads from the file.

| Format | Decoder after Brotli | Use it for |
| --- | --- | --- |
| meshopt | About 4 KB | Every model, and the only choice that also compresses animation clips and morph targets |
| Draco | About 60 KB | Large static meshes, such as scans and product models on a page that loads several hundred KB of them, where it is 14 to 27% smaller |

Each decoder downloads with the first file that needs it, and compiles once per page. The decoders are in [gltf-meshopt.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-meshopt.ts) and [gltf-draco.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-draco.ts).

```ts
// sketch.ts: the same call loads a compressed model
const city = await assets.loadGltf('/models/city-meshopt.glb');
scene.instantiate(city);
```

The loader reads both names of the meshopt extension: `KHR_meshopt_compression`, and the older `EXT_meshopt_compression`.

A file whose compressed data breaks the extension's rules, or does not decode, fails with [E1416](../errors/E1416.md).

The loader reads Draco compression too, `KHR_draco_mesh_compression`, which many older models use. It decodes each mesh in its worker with Draco's own decoder for glTF files.

In development builds, the loader warns about each Draco file and names the command that converts it.

Convert Draco files to meshopt with `bunx @null3d/cli assets optimize` when you can. Draco does not compress animation clips or morph targets, so an animated or morphed file is 3 to 4 times larger than its meshopt copy. Blender 5.2 reads and writes meshopt. Keep a Draco copy only for older Blender versions, which read Draco and not meshopt.

<details>
<summary>Technical details: what the loader keeps from a compressed mesh</summary>

A file can carry a fallback buffer with the uncompressed data, for loaders without a decoder. The engine never downloads that buffer, because it always decodes.

The loader stores the decoded normals and tangents as 8-bit integers, and texture coordinates between 0 and 1 as 16-bit integers. These are the types that the asset tool writes, and they take half the GPU memory of the floats that other loaders keep, or less. Positions stay floats.

</details>

## Textures

`assets.loadTexture` loads PNG, JPEG, WebP and AVIF images, and KTX2 files of Basis Universal data. The browser decodes images off the main thread. Every browser that runs null3D decodes WebP and AVIF, so the engine ships no decoder for them. An image that does not decode fails with [E1412](../errors/E1412.md).

Workers transcode KTX2 data into the compressed format that the device supports. A frame never waits for them. The GPU then keeps it at a quarter or an eighth of the memory of plain RGBA. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) loads models whose textures the asset tool stored as KTX2 files. The KTX2 path is in [ktx2.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2.ts) and its transcoder in [ktx2-transcode.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2-transcode.ts).

<details>
<summary>Technical details: which workers transcode KTX2 data</summary>

These are the engine's job workers, which take the work between frames, or one worker of its own where no job worker can.

</details>

The transcoder downloads when the first KTX2 file loads, so a page without KTX2 files does not download it. The engine keeps each transcoded texture in its cache of derived data, so a repeat visit skips the transcoder ([Caching](../api/assets.md#the-cache-of-derived-data)).

A KTX2 file of UASTC HDR data holds colors brighter than white, such as a sky or a lamp. It becomes BC6H on a device with BC formats, at one byte per texel. Devices without BC formats, such as the iPad and most phones, get `rgb9e5ufloat`: shared-exponent floats at four bytes per texel, half the memory of `rgba16float`, which every device filters. Its values are linear, so use it for emissive maps and unlit materials, with tone mapping on.

A glTF texture takes the first image it has of these: `KHR_texture_basisu`'s KTX2 image, `EXT_texture_webp`'s WebP image, `EXT_texture_avif`'s AVIF image, its own image. Its own image is a fallback for loaders without the extensions, so the engine does not download or decode it.

```ts
// sketch.ts
const bricks = await assets.loadTexture('/tex/bricks.ktx2', { wrap: 'repeat' });
scene.createMesh({ mesh: geometry.box(), material: materials.standard({ map: bricks }) });
```

[Textures](../api/textures.md) lists the formats that each kind of KTX2 data becomes on each device.

## Meshes and vertex data

A mesh's vertex attributes can be 32-bit floats, or the 8-bit and 16-bit integers that glTF's `KHR_mesh_quantization` extension allows. Integer positions, normals and texture coordinates take less memory and upload faster. The GPU reads them back as floats in the shader, so the materials do not change.

```ts
// sketch.ts: positions as 16-bit integers from 0 to 1,000, and normals as 8-bit integers
const tile = geometry.fromArrays({
  positions: new Uint16Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0]),
  normals: new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127, 0, 0, 127]),
  indices: [0, 1, 2, 0, 2, 3],
});
scene.createMesh({ mesh: tile, material: materials.standard(), scale: [0.001, 0.001, 0.001] });
```

Integer positions keep their own units. The object's transform turns them into meters, as a glTF node's transform does for a quantized mesh. So the bounds that culling tests are in meters, and the scene draws as the file intends. [Geometry](../api/geometry.md#integer-attributes) lists the types that each attribute takes. `geometry.fromArrays` is in [mesh-arrays.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/mesh-arrays.ts). The [meshes from arrays demo](https://github.com/null3d-engine/null3d/tree/main/examples/mesh-arrays) builds an island and a crystal with `geometry.fromArrays`. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) draws models whose meshes the asset tool stored as quantized integers.

Meshes whose attributes have the same types share GPU buffers, and they draw with few changes of GPU state. Keep the meshes of a scene in few such formats.

## Large data

The loaders keep large values out of JSON. A JSON file of several megabytes takes one long parse on the thread that runs the sketch. A base64 payload adds a decode over the same bytes. Put the values in binary files beside a small metadata file, and load each part with `assets.loadBinary`. The [baked light format](../guides/baked-light-data.md) does this for a light map. Its metadata takes a few hundred bytes, then a radiance file and a direction file follow. `assets.loadJson` warns in development builds when a response passes 1 MiB.

## Limits on each file

A model or texture file can come from a user, or be broken. So the loaders check every count in a file before they allocate memory for it. A file that passes a limit fails at once with its error code. It never holds a worker for minutes, and it never fills the tab's memory.

| What | Limit | Error |
| --- | --- | --- |
| One array of a model: an accessor, an array of decoded Draco data, or the triangles of a strip or a fan | 256 MiB, the largest buffer that every WebGPU device takes | E1416 |
| All the arrays and images that one model file decodes to, with each block of meshopt data | 64 MiB, plus 32 bytes for each byte of the file and its buffers, up to the `decodedMemoryMiB` budget, 1 GiB by default | E1416 |
| One animation clip | 4,194,304 keys, its frames times its tracks, at the clip's key rate | E1416 from `loadGltf`, E1218 elsewhere |
| A mesh that the engine builds from a file or from arrays | What engine memory holds. The call fails, and the engine runs on | E1109 |
| The sides of a KTX2 texture | `textures.maxSize`, checked before the transcoder runs | E1412 |
| The layers of a KTX2 texture, and its texels | 256 layers, and 256 MiB of texels in the format that the device gets | E1412 |
| The sides of a PNG, JPEG, WebP or AVIF image inside a model, from its header before it decodes | 4,096, the largest texture of the engine | E1416 |
| The pixels of every image that a model's materials decode | The `decodedMemoryMiB` budget, 1 GiB by default, 4 bytes per pixel | E1416 |
| The sides of an image that `loadTexture` decodes, or that a model names by address | `textures.maxSize`, from the header before it decodes | E1412 |
| The sides of an image that `loadImageBitmap` decodes | 16,384, the largest canvas of browsers | E1412 |

The limits are in [file-limits.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/file-limits.ts).

The model limit grows with the file, because compressed data decodes to several times its size. The sample models decode to at most 3 times their bytes, so a real model stays far below the limit. A model that does pass it is broken, or holds more than a scene can draw. Split it into several files.

A scene of large textures may need a larger budget. One 4096 x 4096 image decodes to 64 MiB. Four material sets of four such images decode to 1 GiB, which is the default.

The `decodedMemoryMiB` option of `loadGltf` sets the budget, as a whole number of MiB from 64 to 16384. The default 1 GiB holds exactly sixteen 4096 images, so a scene at that size also needs room for its arrays: set 2048.

The option changes no image's own limit: each side stays at most 4096 texels. An image that a material uses twice counts twice, because each use decodes its own copy. The budget caps two groups apart: the model's arrays, and the images that its materials decode. Each group may reach the budget.

A block of meshopt data can hold many arrays. Each array that the engine reads from the block must still stay within 256 MiB. `bunx @null3d/cli assets optimize` writes no model that passes either limit. Its error tells you to split the scene into several files.

<details>
<summary>Technical details: limits inside meshopt blocks</summary>

The asset tool packs every index list of one width into one block, so a large scene's block can pass 256 MiB. No GPU buffer holds the block whole, so only the file's total limits it.

</details>

A primitive that names an accessor another primitive also names shares that accessor's arrays. So a file pays once for data that it uses many times.

## Uploads and memory

Each frame sends at most the preset's texture upload budget to the GPU: 2 MiB on Low, up to 16 MiB on Ultra. A slow frame may send more until the scene first settles ([Quality presets](quality-presets.md#texture-filtering-and-uploads)). A larger texture goes up over several frames, and the engine then makes its mip levels on the GPU. While the setup runs, textures of more texels than one budget start to go up as they land, in frames that draw nothing. A mesh goes up whole in the frame after the call that makes it. [Quality presets](quality-presets.md) lists the budget of each preset, and `quality.set({ uploadBytesPerFrame })` changes it. The budgets are in [presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts).

Each texture reports its GPU memory in `bytes`, and `textures.memoryBytes` counts every texture. Its `decodedBytes` estimates the bytes of all its levels, and `textures.decodedBytes` adds the estimates up. A texture whose budget dropped no level has equal `bytes` and `decodedBytes`.

The quality preset's texture memory budget holds textures under `textureMemoryMiB`. Past it, the engine drops the largest mip levels of textures from files. It loads them again from the file once room returns, as [Quality presets](quality-presets.md#texture-memory) explains. `geometry.memoryBytes` gives the GPU memory of all meshes. The preset limits that too, and models with levels of detail draw from a coarser level past it ([Fixed limits](quality-presets.md#fixed-limits)).

`prefab.destroy()` frees a model with its meshes, materials, textures, skeleton and clips, and `mesh.destroy()` frees one mesh. The next models and meshes take the memory that they gave back. [Freeing a model](../api/assets.md#freeing-a-model) gives the order of the calls.

## Related pages

- [The asset pipeline](../guides/assets-pipeline.md): the commands that compress and optimize files.
- [Assets](../api/assets.md): the calls, the extensions and the cache.
- [Textures](../api/textures.md): the formats and memory of textures.
- [Geometry](../api/geometry.md): `geometry.fromArrays` and the integer attributes.
- [The glTF models demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model): a model loaded into a prefab.
- [The meshes from arrays demo](https://github.com/null3d-engine/null3d/tree/main/examples/mesh-arrays): an island and a crystal built from arrays.
- [The Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island): models with KTX2 textures and quantized meshes.
