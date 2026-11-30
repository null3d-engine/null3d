---
id: guides/assets-pipeline
title: "The asset pipeline (the `assets` command)"
summary: "optimize, convert, pack-orm, normal-from-bump, env, impostor; LODs; texture compression; blockers and stored trees; budget reports."
---

# The asset pipeline (the `assets` command)

```mermaid
flowchart LR
    source["Your glTF models:<br/>.glb or .gltf files,<br/>PNG and JPEG textures"] --> optimize["bunx @null3d/cli<br/>assets optimize"]
    optimize --> glb["One .glb per model:<br/>meshes in 8-bit and<br/>16-bit integers, clips at<br/>the engine's key rate,<br/>blockers and trees"]
    optimize --> ktx2["textures/*.ktx2:<br/>ETC1S and UASTC,<br/>every mip level"]
    optimize --> report["A budget report"]
    glb --> load["assets.loadGltf"]
    ktx2 --> load
```

The `assets optimize` command makes glTF models smaller and faster to load and draw. It stores each mesh's vertices as small integers, in the order that the GPU reads them fastest. It stores each animation clip in the form the engine keeps in memory. It encodes each texture as a KTX2 file, which the GPU keeps compressed. Your files download less, take less GPU memory and upload in fewer frames.

The command runs on your computer before you publish, from npm, with nothing else to install. The same files give the same output bytes on every computer.

The command's sub-commands:

- [`optimize`](#optimize-a-model): quantizes a model and encodes its textures.
- [`convert`](#convert-other-formats): turns another format into glTF.
- [`pack-orm`](#pack-occlusion-roughness-and-metalness): packs occlusion, roughness and metalness into one texture.
- [`normal-from-bump`](#normal-maps-from-bump-maps): makes a normal map from a bump map.
- [`env`](#environment-maps): filters an HDR image into an environment map.
- [`impostor`](../cli/null3d.md#assets): bakes impostor atlases for the `@null3d/impostors` cards ([Impostors](../api/impostors.md#load-a-baked-atlas)).

## Optimize a model

Give the command a model, or a folder of models, and a folder for the output ([optimize.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/optimize.js), [pipeline.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/pipeline.js)):

```sh
bunx @null3d/cli assets optimize models/ public/models/
```

```text
BoomBox.glb: 10.1 MB to 2.2 MB (the model 107.0 KB), in 9.6 s
  draws 1 object of 1 part in 1 mesh: 6,036 triangles, 3,575 stored vertices
  size 0.0198 x 0.0195 x 0.0202
  4 textures: 2 of 2048x2048 etc1s srgb, 1 of 2048x2048 etc1s linear, 1 of 2048x2048 uastc linear
  texture memory: 13.3 MB with ETC2 and ASTC, 21.3 MB with BC7 only, 85.3 MB uncompressed
  shader permutations: VERTEX_TANGENT
  draw buckets: 1 pipeline key, one pipeline each:
    standard_maps uv0+tangent VERTEX_TANGENT: 1 object
```

That is Khronos's BoomBox sample model, whose four PNG textures of 2048 x 2048 made most of its 10.1 MB. Under the set's total, the report lists each texture's own cost, largest first, so a model with a 4096 hero surface names it. The [glTF model demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) loads the same BoomBox from a file.

Each `.glb` and `.gltf` file in the input folder and its subfolders becomes one `.glb` file in the output folder, at the same place. The textures of every model go into one `textures` folder in the output folder. Each texture file takes its name from its contents. So models that share a texture share its file, and a host can let browsers keep the files for good. Then load a model as any other:

```ts
// sketch.ts
const ship = await assets.loadGltf('/models/ship.glb');
scene.instantiate(ship);
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--lod` | Adds levels of detail to each mesh of 64 triangles or more | No levels |
| `--stages` | With `--lod` or `--clusters`, writes finer levels and cluster bands as separate files beside the model. The page then draws a coarse first picture | Levels and bands in the file |
| `--clusters` | Adds a tree of cluster patches to each large static mesh, and gives that mesh the levels that `--lod` makes. [Cluster levels](#cluster-levels) says which meshes get a tree | No trees |
| `--simplify <share>` | Keeps this share of each mesh's triangles, above 0 and up to 1, as far as `--simplify-error` allows | 1: every triangle |
| `--simplify-error <share>` | The most that `--simplify` may move a mesh's surface, as a share of the mesh's size | 0.01 |
| `--max-texture-size <pixels>` | The largest side of a texture: a power of two up to 4096 | 2048 |
| `--texture-quality <size\|high>` | `high` encodes color and data maps in UASTC, several times larger than ETC1S, with less loss | `size` |
| `--no-roughness-bake` | Leaves the roughness levels of metal-rough maps as plain averages, with no detail from the normal maps | [The roughness bake](#the-roughness-bake) |
| `--compression <none\|meshopt>` | `none` leaves the file's buffers uncompressed | `meshopt` |
| `--no-blockers` | Gives no mesh a blocker for software occlusion culling ([Blockers](#blockers)) | Blockers for meshes that enclose space |
| `--bvh <triangles>` | Stores the tree that raycasts walk for each mesh part of at least this many triangles, or for none with 0 ([Stored raycast trees](#stored-raycast-trees)) | 20000 |
| `--jobs <count>` | The worker threads that encode textures | One per CPU core |
| `--report <file.json>` | Also writes the budget report as a JSON file | No file |

The command writes no model that the engine would refuse to load. One array may hold at most 256 MiB, and one file may decode to at most 1 GiB ([Limits on each file](../concepts/assets.md#limits-on-each-file)). A model that passes a limit fails with an error that names it. Split such a scene into several files, each with a part of its meshes, and load each one with `assets.loadGltf()`.

## In a Vite project

A Vite project with the null3D plugin can encode a model as a module imports it, with no command of its own. The null3D Vite plugin runs the same steps on a model that a module imports with `?optimized` ([assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/assets.ts)). The import gives the address of the optimized model:

```ts
// sketch.ts
import shipUrl from './models/ship.glb?optimized';

const ship = await assets.loadGltf(shipUrl);
```

The plugin uses the tool of `@null3d/cli`, so add the command-line tool to your project first. With Bun, use Bun 1.4.3 or newer ([Install null3D](../getting-started/install.md) says why):

```sh
bun add -d @null3d/cli
```

The first import of a model encodes it. The plugin keeps the result in `node_modules/.cache/null3d-assets`, keyed by the model's files, the tool's version and the options. Later starts and builds take it from there, until one of those changes. A production build writes the files into its assets folder. The plugin's `assets` option takes the command's options: `lod`, `clusters`, `stages` (the levels and bands as separate downloads, with `lod` or `clusters`), `simplify`, `simplifyError`, `maxTextureSize`, `textureQuality`, `roughnessBake` (false for `--no-roughness-bake`), `meshopt` (false for `--compression none`), `blockers` (false for `--no-blockers`) and `bvh`:

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ assets: { lod: true, maxTextureSize: 1024, bvh: 5000 } })],
});
```

For TypeScript, add `@null3d/vite-plugin/client` to the `types` of your `tsconfig.json`, so `?optimized` imports have the type `string`.

## What it does to meshes

| Data | In the output | Why |
| --- | --- | --- |
| Equal meshes, materials, textures and vertex data | One copy, which every node that used a copy then uses | The engine draws all objects of one mesh and material together, and uploads each mesh once |
| Triangle order | Reordered for the GPU's vertex cache, and vertices in the order that triangles use them | The GPU shades fewer vertices and reads memory in order |
| Positions | 16-bit integers in 16,384 steps across each mesh, with `KHR_mesh_quantization`, unless the mesh's extras keep them as floats | Half the size of floats. A mesh 100 m long gets steps of 6 mm |
| Normals and tangents | 8-bit integers | A quarter of the size. Directions stay within about 1 degree |
| Texture coordinates | 16-bit integers when every value of the mesh and its levels of detail lies from 0 to 1, else floats in all of them | Values past 1 would need a texture transform per material. A level draws only when its vertices are stored as the mesh's are |
| Vertex colors | 8-bit integers when every value of the mesh and its levels of detail lies from 0 to 1, else floats in all of them | A quarter of the size |
| Joint weights | 8-bit integers | Weights still add up to one |
| Indices | 16 bits when a mesh has at most 65,535 vertices | Half the size |
| Buffers | Compressed with meshopt (`EXT_meshopt_compression`) | Smaller downloads. The engine decodes them on load, with no loss, and fetches the decoder only for such files |

The integers need a transform that turns them back into positions. The command puts it in the mesh's node when nothing else moves with the node. A node with children, a light, a camera or an animation keeps its transform. Its mesh then moves to a new child node of the same name. Each instance of an instancing node takes the transform too, and so do the bind matrices of a skin.

The steps follow the mesh's longest side. So a mesh that spreads small parts over a large space gets coarse steps. One mesh that holds a city's buildings of one material, 760 m across, gets steps of 4.6 cm, and buildings that meet can open gaps. The extras `"quantizePositions": false` keep that mesh's positions as 32-bit floats. Its other vertex data still takes integers, and meshopt still compresses its buffers.

Models with Draco or meshopt compression load too. The command writes their meshes with meshopt, or with no compression when you give `--compression none`. The engine loads Draco files as well. It then downloads Draco's decoder, about 60 KB after Brotli, and development builds warn about each such file. [Compressed meshes](../concepts/assets.md#compressed-meshes) says when a Draco file is worth keeping.

## What it does to clips

The engine keeps each animation clip at one fixed rate of keys, so it never searches for the keys around a time ([clips.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/clips.js)). A file from another tool can hold keys at any times, so the loader resamples its clips on the job workers. The command stores each clip at the engine's rate already, and the loader then copies the keys instead.

| Data | In the output | Why |
| --- | --- | --- |
| Key times | One list of evenly spaced times per clip. The file's own spacing when every key lies on one grid of up to 30 keys a second, else 30 keys a second | The rate that the engine picks for the clip at load |
| Rotations that change | One key per time, as 16-bit integers, compressed with meshopt's quaternion filter | A quarter of the size of floats. The engine keeps rotations in 16 bits as well |
| Translations, scales and morph weights that change | One key per time, as 32-bit floats | glTF asks for floats. meshopt compresses them with no loss |
| A track whose value never changes, or moves by under a millionth of its size | One key, at the clip's last time | The clip keeps its length. Exporters leave rounding noise of that size in tracks that do not move, and the engine counts such a track as constant in every file |
| Step tracks | Step tracks, with a key at each time | The engine steps at the same times |
| Cubic spline tracks | Linear keys on the curve | The engine stores the same keys from the curve at load |

The command drops no key and no track. A clip blends only where it has tracks, so a dropped track would change how the clip blends. Poses stay as accurate as the source file's: the KayKit Knight's skinning matrices from either file differ from three.js's by at most 7e-5.

For the Knight and its 76 clips, the file's binary part falls from 838 KB to 405 KB after Brotli. On the engine's test page, its clips were ready in 8 ms on two job workers, against 16.5 ms for the source file. The [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) loads the KayKit Knight and its clips.

## Blockers and stored trees

The file keeps both in extensions of the engine's own, which other loaders ignore: `NULL3D_occluder` and `NULL3D_mesh_bvh`. A file optimized again gets new ones.

### Blockers

On WebGL2, objects that block the view hide the objects behind them from the GPU, as [Culling](../concepts/culling.md#software-occlusion-culling-on-webgl2) explains. The command gives each mesh that encloses space a blocker ([spatial.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/spatial.js), [blocker.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-assets-wasm/src/blocker.rs)): one or two boxes that fill its inside, joined into one closed surface. The engine draws the blocker in place of the mesh, for the cost of a few dozen triangles. A copy of the model blocks with those meshes from the start.

A blocker that bulged out of its mesh would hide objects that show, so the command checks each blocker against the mesh's triangles and drops one that fails.

<details>
<summary>Technical details: how the command checks a blocker</summary>

The command keeps a blocker only when:

- It is closed and faces outward.
- No blocker triangle touches or crosses a triangle of the mesh.
- Each corner of the blocker, and points spread over its faces, lie inside the mesh. From each point, rays in 48 directions meet the mesh, and the last face that each ray meets faces away from the point.

</details>

The command takes the ground into account. The ground hides a model that stands upright from below. So a mesh that is open at its bottom still gets a blocker. Most buildings are open at the bottom. Such a blocker stops a little above the mesh's lowest point. A model that is turned or tipped gets no help from the ground.

| Mesh | Blocker |
| --- | --- |
| Closed, such as a building, a rock or a wall | Yes, when one fills at least 5% of the mesh's box |
| Open at its bottom, standing upright | Yes, as above |
| Flat, thin or open to the sky, such as a floor, a sign or a fence | None, and the report says why |
| Skinned, with morph targets, blended or with an alpha mask | None: its drawn shape can change or have gaps |

A mesh's glTF extras can override the choice. The extras `"occluder": false` give the mesh no blocker. The extras `"occluder": true` make a mesh without a blocker block with its own triangles, up to 4,096 of them. That suits a mesh that is solid but too thin for a box. In the scene, `scene.instantiate(model, { occluder: false })` keeps a copy's meshes from blocking. Later, `setOccluder` changes an object.

### Stored raycast trees

Raycasts walk a tree over each mesh's triangles. The engine builds a mesh's tree on the job workers on the first query, in about 0.2 to 0.3 µs per triangle. The `--bvh` option stores the trees in the file instead, for each mesh part of at least that many triangles. A stored tree takes about 20 bytes per triangle, as much as the mesh's positions and indices together. meshopt compresses it to about 12.

So a stored tree pays only for large meshes, whose build would hold up the first raycast. The engine checks each stored tree against the mesh in about a tenth of the time of a build. It builds its own tree where a stored one does not fit.

## Textures

The command encodes each PNG and JPEG texture of a model as a KTX2 file of Basis Universal data, with every mip level ([textures.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/textures.js)). KTX2 images that the model already had move to files of their own, unchanged. The engine turns each file into the compressed format that the device supports, as [Textures](../api/textures.md) lists.

| Texture | Format | Color space |
| --- | --- | --- |
| Base color and emissive maps | ETC1S, or UASTC with `--texture-quality high` | sRGB |
| Normal maps | UASTC always, since ETC1S blurs their detail | Linear |
| Metal-rough maps of materials with normal maps | UASTC, with [the roughness bake](#the-roughness-bake) | Linear |
| Other metal-rough, occlusion and other maps | ETC1S, or UASTC with `--texture-quality high` | Linear |

With the default cap, each side of a texture becomes its nearest power of two, and then both halve together until the longer side fits `--max-texture-size`. A 1000 x 600 image becomes 1024 x 512. Every level of a mip chain then halves exactly. A side is never less than 4 texels, so each texture is whole blocks of 4 x 4 texels.

A texture in part blocks would load uncompressed, at 4 to 8 times the GPU memory.

A cap above 2048 keeps a source that fits at its own size, in whole blocks. A 3840 x 2160 photo stays 3840 x 2160, and a 4096 x 4096 source stays 4096. A source that fits is never enlarged. A source larger than the cap takes its nearest power of two, and both sides halve until they fit, which can enlarge its shorter side.

The command cannot resize a KTX2 image that the model already had. When such an image is not whole blocks, the report names it and counts it as uncompressed. Give the command its PNG or JPEG source instead.

Textures are at most 4096 x 4096, the largest that every GPU path holds. The option raises the cap. The default stays 2048, because four times the side is sixteen times the texels and the GPU memory.

Each texture's cost depends on its size, its format and each device's compressed format. One 4096 x 4096 texture takes the following GPU memory, with every mip level:

| Texture | ETC2 or ASTC (MiB) | BC7 (MiB) | Uncompressed (MiB) |
| --- | --- | --- | --- |
| ETC1S color, without alpha | 10.7 | 21.3 | 85.3 |
| UASTC data, or ETC1S with alpha | 21.3 | 21.3 | 85.3 |

The report lists the largest textures' costs, and the whole set's cost on each family of devices. Spend 4096 on the hero surfaces that the camera comes close to: a wall, a floor or a prop at play distance. Smaller surfaces stay at 2048 or less. Load a hero texture with `anisotropy: 16` when the camera sees it at a slant, as for a floor or a wall.

Compare the set's cost with the texture memory budget of the quality preset that the scene runs, which starts at 256 MiB. A scene that passes the budget drops the largest mip levels of its textures during play.

In 40 sets of photographed materials at 1024 x 1024, each ETC1S color map took about 110 KB to download. Each UASTC normal map took about 670 KB. On the GPU, ETC1S takes an eighth of the memory of RGBA8 where the device has ETC2, and UASTC takes a quarter.

### The roughness bake

A normal map adds small bumps to a surface ([roughness.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/roughness.js)). Far away, many bumps fall in one pixel. The GPU then reads a lower mip level of the normal map, which averages the bumps into one flat normal. The surface looks smooth and sharp, and its highlights flicker as the camera moves. A real surface of tiny bumps looks rougher from far away.

So when a material has both a normal map and a metal-rough map, the command makes the metal-rough map's mip levels itself. A baked map is always UASTC, so it downloads larger: BoomBox's 2048 x 2048 metal-rough map takes 1.65 MB, against 269 KB in ETC1S.

```mermaid
flowchart LR
    normal["Normal map:<br/>bumps under<br/>each texel"] --> spread["How far the<br/>normals spread"]
    spread --> levels["Roughness of each<br/>mip level below<br/>the full size"]
    metal["Metal-rough map"] --> levels
    levels --> file["One UASTC<br/>KTX2 file"]
```

<details>
<summary>Technical details: how the bake measures roughness</summary>

In each mip level below the full size, the command measures how far the normal map's normals under each texel spread, and adds that spread to the texel's roughness, the green channel. A smooth texel becomes at most 0.4 rough, and a rough texel gains less. Occlusion and metalness keep their plain averages. The full size stays as you made it, because up close the GPU reads the normal map's own bumps.

The added roughness takes the material's normal scale and roughness factor into account. A bumpier normal map adds more. A metal-rough map that two materials read with different normal maps, or one with a normal map and one without, gets one file for each.

ETC1S stores all mip levels with one shared set of colors, so the command cannot write its own levels in ETC1S. UASTC also keeps the three channels of a metal-rough map apart, which ETC1S blurs together. The command shrinks the UASTC data for Zstandard, at a cost of about one step of 255 in roughness.

</details>

The bake skips a material, and the report says why, when:

- its normal map and metal-rough map read different texture coordinates, or different texture transforms;
- its roughness factor is 0, since no texture value can change its roughness;
- one of the two maps is a KTX2 image that the model already had.

`--no-roughness-bake` turns the bake off.

### Encode time

Each texture encodes on its own worker thread, so a set of textures uses every CPU core. The same 40 sets, 144 textures in all, took 18 to 26 seconds on a MacBook Pro with 18 cores. A texture of 2048 x 2048 takes several seconds on its core. A 4096 x 4096 texture takes about four times as long. The command prints each model's time.

## Levels of detail

`--lod` adds levels of detail to each mesh of 64 triangles or more ([levels.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/levels.js)). Each level has about half the triangles of the level above, down to about 32 triangles, in up to 15 levels. So a far copy that covers a few pixels draws a few dozen triangles. The levels stop early when a level would keep more than three quarters of the level above. They also stop when a level's error reaches the mesh's size.

<details>
<summary>Technical details: how the command plans levels</summary>

The command plans the levels as follows:

1. It welds the vertices of each mesh part for planning. Copies of a vertex at one place merge when their texture coordinates and colors match and their normals lie within 20 degrees. Exporters often leave such copies, and they stop the simplifier.
2. It simplifies with meshoptimizer, with the normals and the vertex colors in the error. Texture seams and the borders between mesh parts stay in place. Normal seams may move, so a model of flat faces still simplifies.
3. A part of separate cards, such as a tree's leaves, takes a step of its own. A card is a quad of four vertices and two triangles, or a folded card of six vertices and four triangles, alone in the part. Each level keeps half of the cards, spread over the crown. It grows each kept card about its middle, so the cards cover the same surface. The level's error is the size of the largest card that it drops. A part of any other shape simplifies the usual way.
4. A skinned mesh simplifies in its skeleton's rest pose, as it draws. Meshes with joints or morph targets keep their triangles more even, so they bend well.
5. Each level stores its error: the largest distance between its surface and the full mesh's, in the units of the mesh's positions. Each level's error is at least 1.5 times the error of the level above, so the levels change at distances well apart.

A large mesh also gets pieces: `--lod` sorts each of its levels of 32,768 triangles or more into 8 to 16 runs that each face about one way, and stores each run's bounds in `NULL3D_pieces`. Each copy then skips the pieces of its level that lie outside the view or face away from the camera, as [Levels of detail](../concepts/lod.md#pieces-of-a-large-level) explains. Only the order of the triangles changes, so other viewers draw the same mesh.

</details>

A simplified level shares the mesh's vertices, so only its indices add to the file. The engine loads such a level over the base mesh's own vertices too. The level then costs the GPU its indices alone. A card level stores its own positions, because its kept cards grew. Its position stream adds to the file, and the engine keeps a copy of it.

Each node with levels stores the errors in its extras, as `NULL3D_lod_error`. A level is good enough where its error covers less than one pixel. The engine can then pick the level from the real screen height and the render scale. A file whose levels the command wrote keeps them, with or without `--lod`.

<details>
<summary>Technical details: how the file stores levels</summary>

The levels go into the file with `MSFT_lod`. The extras also hold `MSFT_screencoverage` for other readers of `MSFT_lod`, made for a screen 1080 pixels high. The loader reads that coverage as the mark of a measured error. The loader switches these measured levels at once while the threshold stays small, because their switch does not show; the governor can raise the threshold past about one and a half pixels, where the level fades.

A model whose file already has levels keeps them. Their meshes take the steps of their base mesh, so they line up when drawn in its place. Their errors in `NULL3D_lod_error` change to those steps. A file that gives errors alone, without the coverage, holds levels whose author set the switches by hand. The loader fades those levels.

</details>

[Fading between levels](../concepts/lod.md#fading-between-levels) explains the switch.

Over the 213 models of four Kenney city kits, `--lod` gives levels to 162. The 45 models of under 64 triangles get none, and so do six flat road pieces that cannot lose a quarter of their triangles.

`assets.loadGltf` gives each mesh its levels. So every copy of the model and every instance batch of it picks its level in each frame, as [Levels of detail](../concepts/lod.md) explains. A skinned mesh draws its levels too, because the tool's levels name the mesh's own vertices and the skin moves them. A glTF reader that ignores `MSFT_lod` draws the full mesh. The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) draws 56,000 trees whose levels the engine picks in every frame. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) loads models with levels and far cards.

### Levels as separate downloads

`--stages` writes the levels as separate files, so a model shows its coarse shape at once and gets finer while the page draws it. The command keeps the full vertex stream and the coarsest level in the model file, and writes each finer level to a file beside it, named after the model. Each node that draws the mesh names its stages in its extras, with the error of each level, as `NULL3D_stages`.

The engine downloads the stages in order, from the next coarsest down to the finest, and draws each as it arrives. A copy that a page already made refines in place, with no new object and no flicker. A stage holds indices alone, because every level names the mesh's own vertices.

A mesh whose levels hold positions of their own, such as a level of cards, keeps its levels in the file, as `MSFT_lod` gives them. So does a mesh with one level.

The loader downloads a finer stage only after a view has drawn the level that the mesh has now, so a camera that never comes close downloads no finer stages.

The loader's `maxLevels` option stops the downloads after that many levels, the file's own counted first. A page whose camera never comes close enough to show the finest level sets it to 1, or to the number of levels that show. Other glTF readers draw the coarsest level, since the finer ones are not in the file.

The same stage file layout carries a cluster tree's bands. The model file holds the tree's first band, and that band draws the first picture. Each later band appends its patches below the patches that arrived before it, so the patches that a page holds always form a whole tree from the root. `maxLevels` counts a band as it counts a level. The loader holds a band until a view draws a patch of the band above it.

<details>
<summary>Technical details: how the loader schedules stages</summary>

The tool orders each mesh's vertices coarsest level first, so a level's triangles name a stretch at the start of the vertex buffer. A staged download can send that stretch first, then the finer levels' parts.

The stage after the file's own level always arrives. Each later stage waits until a view has drawn the level that the mesh has now, during a warm-up of about two seconds. A level that never draws cannot lead to a finer one. The loader looks again about every second and a half, so a camera that comes close later brings those stages back.

</details>

<details>
<summary>Technical details: the stage file layout</summary>

A kind 1 stage holds one band. Its header comes first, then the patch count, each patch's sphere, run, parent and error, and last the band's indices. Parents come before children across the file and its bands. A patch whose children have not arrived draws where the camera is close, so the first picture is coarse. The first picture still covers the whole surface.

</details>

### Cluster levels

`--clusters` stores a tree of small patches for each large static mesh ([clusters.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/clusters.js)): a scan, a cliff, a building or a CAD model. Every patch holds about 128 triangles, and the patches above it replace groups of patches below. One mesh can then draw fine triangles near the camera and coarse triangles far from it. The whole levels draw one detail for the whole object instead.

The command splits each mesh part into patches and builds the tree above them with meshoptimizer.

<details>
<summary>Technical details: how the tree is built</summary>

1. The patches are compact pieces of the surface, so each one covers a small part of the screen.
2. A patch above a group simplifies its children's triangles to about half of them. The vertices that the group shares with other groups stay in place, so two patches of different detail still meet. The mesh's own open edge simplifies too, but its corners stay.
3. Each patch stores its error and a sphere. The error is the patch's measured distance from the full mesh below it, and never less than a child's error. The sphere holds the spheres of the patch's children, and a leaf's sphere holds its triangles. So a patch never passes the view's threshold where one of its children fails, and the patches that draw cover the mesh once.

</details>

The tree holds about twice the mesh's triangles. Every patch's indices name the mesh's own vertices, so the tree adds no vertex. On WebGL2, a mesh of more than 65,535 vertices draws its tree from a copy of its vertices, as [cluster levels](../concepts/lod.md#cluster-levels) describes. The tree goes into the file with `NULL3D_clusters`. Other glTF loaders ignore it and draw the whole mesh.

The build also gives the mesh the whole levels that `--lod` makes, even without `--lod`. Each level has about half the triangles of the level above, and the levels share the mesh's vertices. A viewer that draws no patches draws these levels.

The engine draws the patches on both GPU paths when one copy of the mesh draws: WebGPU picks them in a compute pass, and WebGL2 with `WEBGL_multi_draw` picks them on the job workers. Each shadow map picks its own patches too, in its own texels. The WebGPU path that draws objects directly and WebGL2 without `WEBGL_multi_draw`, such as Firefox, draw the whole levels.

A mesh gets no tree in four cases. It has fewer than 20,000 triangles, or a skin or a morph target bends it. It also gets none when its material blends or masks, or more than four copies draw it. Those meshes keep whole levels.

The tool counts only the copies that the file places. It cannot see the copies that page code places in an instance batch. So a mesh that a page draws thousands of times, such as a rock, still gets a tree. An instance batch always draws whole levels, so those copies draw the levels and never the patches.

A tree streams when the command takes `--stages` as well. Each band below the one that the file holds becomes a file of its own, and each node names its bands in `NULL3D_stages`. The tree then refines as the bands arrive. The mesh's whole levels stay in the file, for the readers and the paths that draw the mesh whole.

```sh
bunx @null3d/cli assets optimize models/ public/models/ --lod --clusters
bunx @null3d/cli assets optimize models/ public/models/ --clusters --stages
```

### Fewer triangles in the full mesh

`--simplify` lowers the full mesh itself, as gltfpack's `-si` does. `--simplify 0.5` aims to keep half of each mesh's triangles. The surface may move by no more than `--simplify-error` times the mesh's size, so a mesh may keep more. A mesh that cannot lose triangles within that limit keeps them all. The vertices that no triangle uses then leave the file.

The default limit, a hundredth of each mesh's size, changes little that a viewer can see. A model that draws small on the screen, such as the characters of a crowd, can take a larger limit.

## The budget report

The command writes the report ([report.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/report.js)):

| Line | What it says |
| --- | --- |
| First line | The model's files before and after, the `.glb` file alone, and the time the command took |
| `draws` | The objects that the scene draws, with each instance of an instancing node, the parts and meshes they draw, the triangles at full detail, and the vertices the file stores |
| `size` | The scene's size in its own units, from the meshes' bounds |
| `levels of detail` | The meshes that got levels, and their triangles at each level, the full meshes first |
| `cluster trees` | The meshes that got a tree of patches, the patches, the leaf patches, the tree's triangles against the full meshes', and the bytes the trees take |
| `after the first picture` | The stage files that the model downloads after itself, their bytes, and their share of the model's whole download. Each file follows with its bytes and whether it holds a level or a band |
| `merged copies` | The meshes, materials, textures and vertex data that merged into an equal copy |
| Textures | Each group of textures that share a size, a format and a color space |
| `texture memory` | The textures' GPU memory with every mip level: where the GPU takes ETC2 and ASTC, as phones, tablets and Macs do; where it takes only BC7, as most Windows PCs do; and with no compressed format |
| `roughness levels baked` | The metal-rough maps that took the roughness bake |
| `no roughness bake` | Each material with a normal map and a metal-rough map that got no bake, with the reason |
| Textures not in whole blocks | Each KTX2 image of the model whose sides are not whole blocks of 4 texels, which the engine loads uncompressed |
| `shader permutations` | The permutation bits that the model's materials and meshes turn on |
| `shader files that load on first use` | The shader files that the engine downloads when it loads the model, one per feature it uses |
| `draw buckets` | Each pipeline key that the model's draws need, with the objects that draw with it. Every object of one key shares one pipeline |
| `warning` | Each quality preset whose texture memory budget the model's textures pass, with the memory that passes it. Low and Medium count the ETC2 and ASTC bytes, as phones and tablets run them. High and Ultra count the BC7 bytes, as computers run them |
| `blockers` | The meshes that got blockers, and their triangles |
| `no blocker` | Each mesh that could block but got no blocker, with the reason |
| `stored trees` | The mesh parts whose trees the file stores, and their bytes before compression |

`--report` writes the same figures as JSON, with each texture's source size, output size and encode time.

The warning is a guide: a scene that loads several models adds their texture memory together.

## The shader list

A feature that changes what a shader costs is a permutation bit, so a pipeline without the feature does not pay for it. The engine builds a pipeline the first time an object that needs it draws. The files of some features load on first use instead of with the engine's start. A page that never uses the feature downloads none of it ([Loading screens and warm-up](loading-screens.md#loading-everything-up-front) lists them).

The command knows which features and bits each model needs, because it has just walked its materials and meshes ([shaders.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/shaders.js)). It records them in the model's `asset.extras`, under `NULL3D_shaders`:

```json
"NULL3D_shaders": { "permutations": ["VERTEX_COLOR", "ALPHA_MASK"], "features": ["cutout", "coverage"] }
```

The engine reads the list as it loads the file and downloads those shader files beside the textures. It holds back a file that the page's settings cannot use, and downloads it later if the settings change to use it. So `scene.warmUp()` builds the pipelines that the model's objects need, and nothing new downloads while the game plays at a preset's own threshold.

<details>
<summary>Technical details: which listed files the engine holds back</summary>

- Alpha to coverage (`coverage`) needs MSAA.
- A distance band's fading edges (`lod_fade`) need the `lodFade` setting, which Low turns off.
- A hand-set level's own fade always needs the `lod_fade` file, whatever the setting, because its switch would pop without it.
- The list names `lod_fade` only for levels that fade. A level with a measured error switches at once while the threshold stays small, so a model whose levels the command cut names no fade file.
- A pipeline that needs a held feature still loads its file on first use. So the fade file downloads once the governor raises the threshold past the point where a measured switch shows.
- The list names only what the model itself decides. Bits that a device fixes, such as half precision, and bits that the scene decides, such as receiving shadows, are not part of it.

</details>

The report ends with the list and the pipeline keys it gives.

## Convert other formats

The engine loads glTF files only. The `assets convert` command turns models of other formats into binary glTF (`.glb`) files ([convert.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/convert.js)):

```sh
bunx @null3d/cli assets convert models/hero.fbx models/hero.glb
```

```text
models/hero.fbx to models/hero.glb: 51.5 KB to 11.4 KB, in 0.0 s
  1 mesh, 34 triangles, 2 materials, 1 texture, 1 skin, 1 clip
```

| Input | What the output holds |
| --- | --- |
| `.gltf` | The file, its buffers and its images, in one `.glb` file, as they are |
| `.glb` with Draco | The meshes with meshopt compression instead of Draco |
| `.obj` | The meshes by object and material, with the materials of the MTL files that the file names, and their textures |
| `.fbx` | Binary and text FBX from version 3000 (FBX 2006 on): meshes, materials, textures, skins, blend shapes as morph targets, and clips |
| `.stl` | Binary and text STL: one mesh for each solid, with Materialise's face colors |
| `.ply` | Text and binary PLY, with normals, colors and texture coordinates. A file without faces becomes points |

Then run `assets optimize` on the output, which quantizes the meshes and encodes the textures for the GPU. `convert` changes the format only and keeps the texture images. The same input gives the same bytes on every computer.

FBX and OBJ files read with [ufbx](https://github.com/ufbx/ufbx), the reader that Blender and Godot use, built into the command as WebAssembly. Nothing else needs installing:

- Units become meters, and Y points up, as in glTF. A model made in centimeters, with Z up, keeps its size and stands up.
- Each clip of the file becomes a glTF clip. Curves that glTF cannot hold, such as Bézier and step keys, get keys at up to 30 a second.
- Cameras and lights are left out, and the command says so.

FBX and MTL materials become glTF's metal-rough materials:

| Source | glTF |
| --- | --- |
| Diffuse color and its texture | Base color. A texture replaces the color, as in the program that made the file |
| Physically based roughness and metalness, and their textures | Roughness and metalness. Separate roughness, glossiness, metalness and occlusion textures join into one texture, as [`pack-orm`](#pack-occlusion-roughness-and-metalness) packs them |
| A Phong exponent (FBX Phong, MTL's `Ns`), without physically based values | Roughness of `(2 / (exponent + 2))^(1/4)`, the roughness whose highlight matches the exponent's |
| Normal map | Normal map |
| Bump map, and a gray image in a normal map's place | A normal map made from the heights, as [`normal-from-bump`](#normal-maps-from-bump-maps) makes one, with the file's bump factor as its scale |
| Opacity | Base color alpha, blended. An opacity texture other than the base color's alpha is left out |
| Emissive color and its texture | Emission, with `KHR_materials_emissive_strength` above 1 |

Textures go into the file as PNG and JPEG images. TGA images become PNG. The command looks for each texture file where the model names it, then by its name in the model's folder. A missing file gets a note, and the material keeps its other maps.

STL files hold facets with no other data. The command joins corners at the same place and leaves the facets' normals out, so glTF readers shade the faces flat, as the facets say. PLY and STL colors in bytes are sRGB, and the output stores them as linear values, as glTF requires.

The glTF loader leaves points out, and development builds warn. To draw a PLY point cloud, read its positions and colors in code and pass them to `scene.createPoints` ([Points](../api/points.md)).

| Option | Effect | Without it |
| --- | --- | --- |
| `--compression <none\|meshopt>` | `meshopt` stores vertices as integers and compresses the buffers, as `assets optimize` does. `none` leaves them as floats | `meshopt` for a Draco or meshopt input, else `none` |

## Pack occlusion, roughness and metalness

glTF reads a material's roughness from the green channel of one texture and its metalness from the blue. Its occlusion map may share the texture, in the red. Many texture sets come as separate gray maps. `assets pack-orm` packs them ([pack-orm.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/pack-orm.js)):

```sh
bunx @null3d/cli assets pack-orm textures/brick_orm.ktx2 \
  --occlusion textures/brick_ao.png --roughness textures/brick_rough.png --metalness textures/brick_metal.png
```

Each map is a PNG, JPEG or TGA image, read from its red channel. Give at least one. A missing occlusion map is white, for no occlusion. A missing roughness map is white, so the material's roughness factor applies as it is. A missing metalness map is black, for no metal. The texture takes the size of the largest map, and the others stretch to it, so the maps must have one shape.

A `.ktx2` output is UASTC with every mip level, each side at its nearest power of two, as `assets optimize` encodes data maps. A `.png` output keeps the size of the largest map, for a model that `assets optimize` then encodes. Use the texture as the material's metal-rough map and, when you packed occlusion, as its occlusion map too:

```ts
const orm = await assets.loadTexture('/textures/brick_orm.ktx2', { colorSpace: 'linear' });
const brick = materials.standard({ metalnessRoughnessMap: orm, aoMap: orm });
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--occlusion <image>` | The occlusion map | White |
| `--roughness <image>` | The roughness map | White |
| `--metalness <image>` | The metalness map | Black |
| `--max-texture-size <pixels>` | The largest side of a `.ktx2` texture: a power of two up to 4096 | 2048 |

## Normal maps from bump maps

A bump map gives each texel a height. A normal map gives the slope that the heights make, which the GPU reads with no extra work. The engine draws bump maps too ([materials](../api/materials.md)), at three texture reads per pixel, and a normal map saves those. The `assets normal-from-bump` command makes one from a bump map, such as a material's `bumpMap` ([normal-from-bump.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/normal-from-bump.js)):

```sh
bunx @null3d/cli assets normal-from-bump textures/stone_bump.png textures/stone_normal.ktx2 --scale 2
```

White stands high and black low. The height map is a PNG, JPEG or TGA image, read from its red channel. A 16-bit PNG keeps its full depth, so gentle slopes do not show steps. The normal map follows glTF: X to the right and Y up the image.

`--scale` works as a material's `bumpScale`. At 1, a slope of the whole height range per texel tilts the surface 45 degrees. A bump map measures its slope per pixel of the screen, so its bumps look stronger when a texel covers less than a pixel. The normal map keeps the strength that the bump map shows where one texel covers one pixel. Give the material's `bumpScale` as `--scale`, and check the look up close.

The map tiles: the texels at each edge take their neighbors from the opposite edge. `--clamp` stops that, for a map that does not tile.

| Option | Effect | Without it |
| --- | --- | --- |
| `--scale <number>` | The strength of the slopes, as a material's `bumpScale` | 1 |
| `--clamp` | The edge texels take no neighbors from the opposite edge | The map tiles |
| `--max-texture-size <pixels>` | The largest side of a `.ktx2` texture: a power of two up to 4096 | 2048 |

A `.ktx2` output is UASTC with every mip level, as `assets optimize` encodes normal maps. A `.png` output keeps the height map's size.

## Environment maps

The `assets env` command turns an HDR image of the light around a point into an environment map ([env.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/env.js), [prefilter.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-assets-wasm/src/environment/prefilter.rs)). Metal and glossy surfaces reflect it, and every surface takes its diffuse light. The image is an equirectangular Radiance (`.hdr`) or OpenEXR (`.exr`) file, such as those of [Poly Haven](https://polyhaven.com/hdris):

```sh
bunx @null3d/cli assets env hdri/venice_sunset_2k.hdr public/env/venice.ktx2
```

```text
hdri/venice_sunset_2k.hdr to public/env/venice.ktx2, in 4.7 s
  cube map: 256 x 256 faces, rgb9e5ufloat, 6 levels for roughness 0.00, 0.11, 0.23, 0.37, 0.55, 1.00
  file: 2.0 MB; GPU memory: 2.0 MB
  average light: 0.509, 0.480, 0.611 (red, green, blue)
```

The output is one KTX2 file:

- A cube map. Level 0 holds the image. Each smaller level holds the light that a rougher surface reflects, filtered with the GGX distribution of the engine's materials. The smallest level has faces of 8 x 8 texels. More levels go to low roughness, where reflections change fastest.
- Nine spherical harmonics coefficients of the light, for diffuse surfaces, in the file's key-value data.

The [environment light demo](https://github.com/null3d-engine/null3d/tree/main/examples/environment) shows the light of an HDR file, an EXR file and the built-in room.

| Option | Effect | Without it |
| --- | --- | --- |
| `--size <texels>` | The width of the largest faces: a power of 2 from 32 to 2048 | 256 |
| `--format <format>` | `rgba16float` stores half floats, at twice the memory | `rgb9e5ufloat` |
| `--builtin room` | Writes the engine's built-in room instead of reading an image | An input file |

| Size | GPU memory, `rgb9e5ufloat` | For |
| --- | --- | --- |
| 128 | 512 KB | Rough and diffuse surfaces only |
| 256 | 2.0 MB | Most scenes |
| 512 | 8.0 MB | Mirror reflections that fill the screen |

Both formats filter on every GPU the engine supports. `rgb9e5ufloat` stores three 9-bit values with one shared exponent, in half the memory of `rgba16float`. In tests, the two formats differed by under a tenth of a step of 255 after tone mapping. Both hold light up to about 65,000, and the command clamps brighter texels, such as the middle of an unclipped sun.

The command filters the image once, before you publish. Your page then downloads the filtered file and does no work before it draws. The same file gives the same bytes on every computer.

`assets.loadEnvironment` also takes the HDR file itself, for maps that change, such as files that users upload. A worker reads the file, and the GPU filters it at load with this command's steps, so the two maps match. [Assets](../api/assets.md#environments) gives what it reads and costs.

`--builtin room` writes the engine's built-in room: a white room with six boxes, six glowing panels and one point light. It blurs the room by 0.04 radians first, which softens the edges of the panels' reflections. The engine makes the same room on the GPU when `assets.builtinEnvironment('room')` asks for it, so its package ships no file. The engine's tests compare its map with this command's.

A sketch loads the file with `assets.loadEnvironment`, and lights the scene with it through `scene.setEnvironment`:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setEnvironment(await assets.loadEnvironment('/env/venice.ktx2'));
  return {};
});
```

[Lighting and environment](../concepts/lighting.md#environment-maps) says how the environment lights each surface.

## Build only the shader permutations you draw with

The engine's shader set holds every build of every permutation word, which is thousands of files and gigabytes. A page downloads only the few files that its device needs. A production build still copies every file into its output, and the host stores them all. A list of the words that your pages draw with makes the build copy only the builds of those words.

The list is a text file with one hexadecimal word on each line. A word leaves out the bits that a device fixes when it starts: the draw index, tone mapping in the shader and half precision. So one list serves every device. The build keeps each listed word's builds for every value of those bits.

The list belongs to one set of pages. A project that adds a scene records again, because the build compiles only what the list holds. `bun run build` without a list is a full build.

### When to ship the full set

A list holds only the words that a recording saw. An app whose content arrives while it runs cannot record its words, because nobody knows that content at build time. Examples are models that users upload, a catalogue from a CMS, and glTF files from another server. A new model can need a word that no recording saw, and the page that draws it then stops.

Build such an app without a list. The build copies the whole set, and each page still downloads only the files that its device needs.

An app whose content is all in the build can ship a list. Keep the list complete:

- Run `bunx @null3d/cli shaders verify` against the production build with the list. It drives every page on both GPU paths and fails when the engine reports a missing word. [Check the production build](#check-the-production-build) shows the command.
- Run your browser tests against the production build with the list too. A missing word leaves the pipeline or pass without its shader, and the engine reports the word. [Record from your browser tests](#record-from-your-browser-tests) shows how the same tests can write the list.
- Record again after you add a feature, a material or a level. The dev server also warns about a word that the list lacks, as [When the list lacks a word](#when-the-list-lacks-a-word) says.

### Record the list

`shaders record` loads your pages in a headless browser and writes the words that their pipelines ask for ([shader-record.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-record.js)). Run it in the project's folder. It starts the project's own Vite dev server:

```sh
bunx @null3d/cli shaders record --page / --live /
```

A held page (`--page`) loads in hold mode at the low and high quality presets, on WebGPU and on WebGL2. A preset turns on a few bits, and each GPU path lists bits of its own. WebGL2 has the morph targets, and WebGPU has the instance index.

A live page (`--live`) loads on both GPU paths and draws until its word set stops growing. It draws at least fifteen seconds, then until five seconds pass with no new word, and at most sixty seconds. `--live-ms`, `--settle-ms` and `--max-ms` set those times. The recorder presses every button of the page's controls HUD, when it has one, so the words of those states reach the list. Without either option, the command records `/` both ways. It writes `shader-permutations.txt`, or the file that `--out` names. [The `null3d` command](../cli/null3d.md#shaders-record) lists every option.

Some states arrive only after the page has drawn for a while. An idle camera can turn a mesh into a level of detail's fading band. A day and night cycle can change the look. A stage can load after the first frame. Give such a page a longer `--live-ms`, and a longer `--max-ms`, so the recorder is still drawing when the state arrives.

A state that waits for a visitor's action needs a person or a test. Play it with `--manual`, or drive it from a browser test, as [Record by hand](#record-by-hand) and [Record from your browser tests](#record-from-your-browser-tests) show. A project can also give the recorder its own steps with `--steps <file>`: a module whose function of `{ page, log, path }` drives the page, so the same steps record and verify its states.

A page that builds more of its scene as the visitor scrolls needs `--scroll`. The recorder then scrolls each live page down to its end, one window's height at a time. After each step, it waits until the page has asked for nothing for half a second. `--scroll-dwell <ms>` also rests each step for a state that arrives with time. So each stage that a scroll reveals has loaded its shaders, and its pipelines have asked for their words.

A game page that starts its engine on a click needs `--live` pages and `--click <selector>`, such as `--click "#play"`. Pages that another server serves take `--base <url>`. That server must serve a development build, because a production build ignores the recording switch. The [deploying guide](deploying.md#build-the-engine-files-into-one-folder-for-a-game) gives the full sequence for a game.

A state that no page reaches during the recording goes into the list by hand. An example is a feature that a visitor turns on later. Add its word with `--extra`, or add a line to the file:

```sh
bunx @null3d/cli shaders record --page / --extra 0x00000010
```

`0x00000010` is the alpha mask bit, for a masked material that a visitor's action shows. A word that you add by hand leaves out the device bits, as the recorded words do.

Each run adds its words to the list that `--out` names, once each, in order. So each level or mode of a game can be recorded in a run of its own into one list. The `--replace` option writes the run's words alone, for a list that starts afresh.

### Record at setup

A game that creates every material and object variant at setup, hidden, records nearly every word in one load. Its setup creates the objects that later states show, hides them, and awaits `scene.warmUp()`, as [Loading screens](loading-screens.md#a-later-loading-stage) advises. The engine builds the pipelines of hidden objects too, and each build reaches the recording. A hidden object with a clear coat added its 16 words to a scene's list, held and live, with or without the warm-up.

A game that loads its levels on demand can add a switch of its own that loads every level at setup, such as `?all-levels`. Record with that switch, such as `--page '/?all-levels'`. Ship the game without it.

### Record by hand

`--manual` opens one page in a browser window on your own screen, with the recording switch. Play through every menu, setting, level and mode that the page offers. Then press Enter in the terminal, and the command adds the words to the list. Ctrl-C asks whether to discard them.

```sh
bunx @null3d/cli shaders record --manual --gpu webgpu --preset low
bunx @null3d/cli shaders record --manual --gpu webgpu --preset high
bunx @null3d/cli shaders record --manual --gpu webgl2 --preset low
bunx @null3d/cli shaders record --manual --gpu webgl2 --preset high
```

Run it on both GPU paths at the low and high presets, as the automatic run records them. A path and a preset each turn on words of their own. The `--live <path>` option names another page than `/`. A recording covers one load of the page. A reload or a link to another page starts a new recording, and the command says so. Record each page in a run of its own: each run adds to the list.

### Record from your browser tests

A project's own browser tests already drive its states. `@null3d/cli/shaders` adds the words that a test reached to the list. Open the page with the recording switch, drive it, then save:

```ts
// tests/record-shaders.spec.ts, a Playwright test
import { saveRecordedWords, withRecordingSwitch } from '@null3d/cli/shaders';
import { test } from '@playwright/test';

test('plays the first level', async ({ page }) => {
  await page.goto(withRecordingSwitch('/?gpu=webgl2&preset=low'));
  // ... the steps that play the level ...
  await saveRecordedWords(page, 'shader-permutations.txt');
});
```

The `saveRecordedWords` call ends the page's recording, waits until the engine publishes its words, and adds them to the list. With `{ replace: true }` it writes them alone. The page must run a development build, such as the dev server. A production build ignores the recording switch, unless the plugin's `urlSwitches` option is on. Run the tests on both GPU paths at the low and high presets, as the switches in the address above do for one of them.

The test browser must take the WebGPU path, or the WebGPU words never reach the list. [Testing your sketch](testing.md#the-browser-and-the-gpu-path) gives the setup.

### Build with the list

Name the list in the plugin's options ([shader-list.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/shader-list.ts)). The path is relative to Vite's root:

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ shaders: { list: 'shader-permutations.txt' } })],
});
```

A production build then copies only the builds of the listed words. A shader file whose builds the list leaves out gives way to one small module that holds no build. A table of shared paragraphs keeps only the paragraphs that the kept builds read. The build compiles no shader. It takes the engine's set from the same place as before: the release asset, or the folder that `NULL3D_ENGINE_SHADERS` names.

The dev server serves the whole set, so a recording sees every word. It compares each word that a page draws with against the list, as [When the list lacks a word](#when-the-list-lacks-a-word) says.

The build prints what it copied, such as:

```text
null3D: copied 218 shader files, 17 MB: the builds of the 6 permutation words of shader-permutations.txt.
```

A build without a list warns with the size of the whole set, which it copies.

A list names words alone. A listed word keeps its builds in every shader that has one, in the files of features that your pages never use too. The word without any bit set keeps the most, because the engine's own passes and the passes of many features draw with it. Every page draws with it, so a list without `0x00000000` stops the build.

With null3D 0.1.0's shader set, the builds copied these shader files:

| List | Shader files | Size |
| --- | --- | --- |
| None, so the whole set | 7,597 | 4,115 MB |
| The 270 words of null3D's examples | 795 | 257 MB |
| The 6 words of a small scene | 218 | 17 MB |

### When the list lacks a word

A listed word that no shader build of the project holds stops the build, and the message names the word. The builds are those of the engine's set and of the project's own shaders, such as its custom materials and its add-ons' shaders. Such a word comes from a typing mistake, or from a list that another version of the engine recorded. Record the list again.

A page that asks for a word that the list lacks draws without it. A pipeline whose word is missing draws nothing, and an engine pass whose shader is missing does nothing. A later pass that reads a skipped pass's target draws from a blank target, so that part of the scene can be lost. The engine reports the word once and keeps drawing.

A shader file that fails to load leaves the pipeline or pass without its shader. The engine warns once and draws without it.

A table of shared shader paragraphs can also fail to load, and that fault is not a missing word. The browser reports that the module "does not provide an export named ...". This happens to a page that an older version of the plugin built: its modules name a fixed table file. A mixed deploy can then pair that page with a table from another build.

Recording the list again does not fix it. Rebuild the page with this version of the plugin, or purge those files from the host's cache. Each table's name carries a hash of its content, so a current build never asks for an old table.

The engine publishes each missing word on `window.__null3dMissingWords`, and logs it once:

```text
null3D: engine template 7 asks for the permutation word 0x00000010, which the shader list lacks. The engine draws without it. Record the pages again with bunx @null3d/cli shaders record.
```

### Check the production build

`shaders verify` builds your project for production with its shader list, serves the build, and drives each page on both GPU paths ([shader-verify.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-verify.js)). It fails when the engine reports a word that the list lacks:

```sh
bunx @null3d/cli shaders verify --live / --live /game.html --steps ./steps.mjs
```

`--base <url>` checks a build that another server holds. Build it with `null3d({ urlSwitches: true })`, so that it reads the check's switches. `--gpu` narrows the paths, and `--click`, `--scroll` and `--steps` drive a page's states.

The command names each missing word, the page and the path. A page that does not load, start or take its drive fails the check too, unless the device lacks that GPU path. Run it in CI before the build ships, with the same list, so a missed word fails there and not in front of a player. [The null3D command](../cli/null3d.md#shaders-verify) lists every option.

The dev server names such a word before a build ships the page. It still draws with the whole set. When a page first draws with a word that the list lacks, the terminal and the browser's console show a warning:

```text
null3D: /level.html draws with the permutation word 0x00000010, which the shader list shader-permutations.txt lacks. The dev server draws it, but a production build with this list skips the pipeline or pass that asks for the word and reports it. Record the page again with bunx @null3d/cli shaders record, add the word by hand with bunx @null3d/cli shaders record --extra 0x00000010, or check the build with bunx @null3d/cli shaders verify.
```

The terminal shows each word once, until the list changes. The dev server reads the list again after each change, so a word that a new recording adds stops the warning at once. A recording run shows no warning, because it adds its words to the list.

Record again after a scene gains a feature that turns on a new permutation bit.

The file that the asset command writes into a model, `asset.extras.NULL3D_shaders`, names the bits that the model turns on. The list of words that your pages draw with is different: it holds whole words. [Loading screens](loading-screens.md#loading-everything-up-front) describes the model's list.

## Ship a subset of the GPU paths

The engine draws with WebGPU where the browser offers it, and with WebGL2 everywhere else ([GPU tiers and backends](../concepts/backends.md)). A production build copies the shaders of both paths, so a host or a desktop app stores both. Most of that is the WebGL2 half: GLSL text is about nine tenths of the shader set's bytes.

A deployment that knows which paths its devices offer can ship a subset of them. An Electron app ships Chromium, and Chromium draws with WebGPU where the device lets it. A kiosk, a game inside a WebView, and a game that requires Chrome all know the same. Such a build drops the other path's shader files, and its app package holds no WebGL2 shader files.

The build, the app package and the installer get smaller. The download shrinks too, wherever a visitor downloads the whole app. That covers an Electron installer, an archive of the site, and the files that a service worker caches for offline play. A page's own start download does not change, because a page already downloads one path's files.

Ship a subset only when every device that runs the app offers the paths it keeps. A page on a device without WebGPU stops with [E1308](../errors/E1308.md), and the engine cannot fall back. Check the devices and the operating systems that the app ships on, with a run of `navigator.gpu` or `engine.capabilities.tier` on each.

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ shaders: { gpuPaths: ['webgpu'] } })],
});
```

The option takes `'webgpu'` and `'webgl2'`, and it must include `'webgpu'`. The shader compiler builds every shader for WebGPU, so a project's own shaders and its add-ons' shaders have no other form. That leaves `['webgpu']` as the one path a build can ship, and leaving the option out ships both.

A build with the option does these things:

- It copies only the WebGPU files of the engine's shader set. The set keeps its module of loader tables, which name the WebGL2 files, so those tables resolve to one empty module instead.
- It compiles your own custom shaders and their materials for WebGPU alone, and drops the WebGL2 sets of a custom material, effect or sky layer.
- It drops the WebGL2 builds of an add-on package's compiled shaders.
- It writes the shipped paths into the engine's marker module, which is how the engine knows its build's choice.

The examples' production build, with the whole set and no list, shows the difference:

| GPU paths that the build ships | Shader files | Size |
| --- | --- | --- |
| Both, the default | 8,689 | 4,118 MB |
| WebGPU alone | 1,967 | 330 MB |

The files that remain of the dropped path are eight stub modules of about 60 bytes. Each stands in for a module that a page would load by name, and a page never reads one on the WebGPU path.

The option combines with `shaders.list`: a build with both copies only the listed words' builds of the shipped path.

The dev server keeps both paths, so you can test the other one with `?gpu=webgl2`. When a page draws with a path that a production build does not ship, the dev server warns. It warns in its terminal and in the browser's console, once for each page.

Test the production build on the shipped path before you ship it. Run your browser tests against it, and check that each page draws. A test that forces the other path with `?gpu=webgl2` fails with E1308, which is the message that a device without WebGPU shows.

The build still holds the JavaScript of both GPU paths, which is a small part of the engine's code. It also holds the engine's own passes' GLSL text, which is in the shared shader module. An add-on that a page loads from a CDN at run time keeps both paths, because the plugin narrows only what the build bundles.
