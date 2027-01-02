---
id: guides/assets-pipeline
title: "The asset pipeline (the `assets` command)"
summary: "optimize, convert, pack-orm, normal-from-bump, masks, env, impostor, pad, audit; LODs; texture compression; blockers and stored trees; budget reports; texture budget files."
---

# The asset pipeline (the `assets` command)

The `assets optimize` command makes glTF models smaller and faster to load and draw. It stores each mesh's vertices as small integers, in the order that the GPU reads them fastest. It stores each animation clip in the form the engine keeps in memory. It encodes each texture as a KTX2 file, which the GPU keeps compressed.

<details>
<summary>Technical details: The asset pipeline at a glance</summary>

```mermaid
flowchart LR
    source["Your glTF models:<br/>.glb or .gltf files,<br/>PNG and JPEG textures"] --> optimize["bunx @null3d/cli<br/>assets optimize"]
    optimize --> glb["One .glb per model:<br/>meshes in 8-bit and<br/>16-bit integers, clips at<br/>the engine's key rate,<br/>blockers and trees"]
    optimize --> ktx2["textures/*.ktx2:<br/>ETC1S and UASTC,<br/>every mip level"]
    optimize --> report["A budget report"]
    glb --> load["assets.loadGltf"]
    ktx2 --> load
```

</details>

Your files download less, take less GPU memory and upload in fewer frames.

The command runs on your computer before you publish, from npm, with nothing else to install. The same files give the same output bytes on every computer.

The command's sub-commands:

- [`optimize`](#optimize-a-model): quantizes a model and encodes its textures.
- [`convert`](#convert-other-formats): turns another format into glTF.
- [`pack-orm`](#pack-occlusion-roughness-and-metalness): packs occlusion, roughness and metalness into one texture.
- [`normal-from-bump`](#normal-maps-from-bump-maps): makes a normal map from a bump map.
- [`masks`](../cli/null3d.md#assets-masks): bakes the shared surface masks for moss, dirt, rust and edge wear.
- [`env`](#environment-maps): filters an HDR image into an environment map.
- [`impostor`](../cli/null3d.md#assets): bakes impostor atlases for the `@null3d/impostors` cards ([Impostors](../api/impostors.md#load-a-baked-atlas)).
- [`pad`](../cli/null3d.md#assets-pad): fills the space between UV islands in a finished model's textures.
- [`audit`](#audit-the-images-of-your-models): lists the images of your models and checks them against a budget file.
- [`uv-audit`](../cli/null3d.md#assets-uv-audit): measures the light map coordinates of one model, or of every model on a shared page. It names the triangles without area and the overlapping pairs. It also names the corners outside 0 to 1, a welded corner, a stacked copy and the least gap between charts. Its `--repair` moves at most `--max-pairs` pairs for each mesh, and its JSON report keeps the page's figures under `page`.
- [`texture-audit`](../cli/null3d.md#assets-texture-audit): measures the space between UV islands in each texture of a model, and names the islands that black or another color there would give seams.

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

Each `.glb` and `.gltf` file in the input folder and its subfolders becomes one `.glb` file in the output folder, at the same place. The textures of every model go into one `textures` folder in the output folder. Each texture file takes its name from its contents.

So models that share a texture share its file, and a host can let browsers keep the files for good. Then load a model as any other:

```ts
// sketch.ts
const ship = await assets.loadGltf('/models/ship.glb');
scene.instantiate(ship);
```

The options and their defaults are in [the command page's table](../cli/null3d.md#assets).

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

The first import of a model encodes it. The plugin keeps the result in `node_modules/.cache/null3d-assets`, keyed by the model's files, the tool's version and the options. Later starts and builds take it from there, until one of those changes. A production build writes the files into its assets folder.

The plugin's `assets` option takes the command's options: `lod`, `clusters`, `stages` (the levels and bands as separate downloads, with `lod` or `clusters`), `simplify`, `simplifyError`, `maxTextureSize`, `textureQuality`, `roughnessBake` (false for `--no-roughness-bake`), `plainCutOuts` (a list of material names, or `'all'`, for `--plain-cut-outs`), `meshopt` (false for `--compression none`), `blockers` (false for `--no-blockers`) and `bvh`:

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
| Texture coordinates | 16-bit integers when every value of the mesh and its levels of detail lies from 0 to 1, else floats in all of them. A set also keeps its floats when 16-bit steps would collapse one of its triangles | Values past 1 would need a texture transform per material. A light map chart can be narrower than a step of 1/65,535. A level draws only when its vertices are stored as the mesh's are |
| Vertex colors | 8-bit integers when every value of the mesh and its levels of detail lies from 0 to 1, else floats in all of them | A quarter of the size |
| Joint weights | 8-bit integers | Weights still add up to one |
| Indices | 16 bits when a mesh has at most 65,535 vertices | Half the size |
| Buffers | Compressed with meshopt (`EXT_meshopt_compression`) | Smaller downloads. The engine decodes them on load, with no loss, and fetches the decoder only for such files |

The integers need a transform that turns them back into positions. The command puts it in the mesh's node when nothing else moves with the node. A node with children, a light, a camera or an animation keeps its transform. Its mesh then moves to a new child node of the same name.

Each instance of an instancing node takes the transform too, and so do the bind matrices of a skin.

The steps follow the mesh's longest side. So a mesh that spreads small parts over a large space gets coarse steps. One mesh that holds a city's buildings of one material, 760 m across, gets steps of 4.6 cm, and buildings that meet can open gaps. The extras `"quantizePositions": false` keep that mesh's positions as 32-bit floats.

Its other vertex data still takes integers, and meshopt still compresses its buffers.

Models with Draco or meshopt compression load too. The command writes their meshes with meshopt, or with no compression when you give `--compression none`. The engine loads Draco files as well. It then downloads Draco's decoder, about 60 KB after Brotli, and development builds warn about each such file.

[Compressed meshes](../concepts/assets.md#compressed-meshes) says when a Draco file is worth keeping.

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

The command takes the ground into account. The ground hides a model that stands upright from below. So a mesh that is open at its bottom still gets a blocker. Most buildings are open at the bottom.

Such a blocker stops a little above the mesh's lowest point. A model that is turned or tipped gets no help from the ground.

| Mesh | Blocker |
| --- | --- |
| Closed, such as a building, a rock or a wall | Yes, when one fills at least 5% of the mesh's box |
| Open at its bottom, standing upright | Yes, as above |
| Flat, thin or open to the sky, such as a floor, a sign or a fence | None, and the report says why |
| Skinned, with morph targets, blended or with an alpha mask | None: its drawn shape can change or have gaps |

A mesh's glTF extras can override the choice. The extras `"occluder": false` give the mesh no blocker. The extras `"occluder": true` make a mesh without a blocker block with its own triangles, up to 4,096 of them. That suits a mesh that is solid but too thin for a box.

In the scene, `scene.instantiate(model, { occluder: false })` keeps a copy's meshes from blocking. Later, `setOccluder` changes an object.

### Stored raycast trees

Raycasts walk a tree over each mesh's triangles. The `--bvh` option stores the trees in the file instead, for each mesh part of at least that many triangles.

<details>
<summary>Technical details: what a stored tree costs</summary>

The engine builds a mesh's tree on the job workers when a query first meets the mesh, in about 0.2 to 0.3 µs per triangle. A stored tree takes about 20 bytes per triangle, as much as the mesh's positions and indices together. meshopt compresses it to about 12.

</details>

So a stored tree pays only for large meshes, whose build would hold up the first ray that meets them. The engine checks each stored tree against the mesh in about a tenth of the time of a build. It builds its own tree where a stored one does not fit.

## Textures

The command encodes each PNG and JPEG texture of a model as a KTX2 file of Basis Universal data, with every mip level ([textures.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/textures.js)). KTX2 images that the model already had move to files of their own, unchanged, unless [padding](#padding-between-uv-islands) encodes them again. The engine turns each file into the compressed format that the device supports, as [Textures](../api/textures.md) lists.

| Texture | Format | Color space |
| --- | --- | --- |
| Base color and emissive maps | ETC1S, or UASTC with `--texture-quality high`. A map that an alpha cutoff cuts keeps [its cover at every level](#cut-out-maps) | sRGB |
| Normal maps | UASTC always, since ETC1S blurs their detail | Linear |
| Metal-rough maps of materials with normal maps | UASTC, with [the roughness bake](#the-roughness-bake) | Linear |
| Other metal-rough, occlusion and other maps | ETC1S, or UASTC with `--texture-quality high` | Linear |

With the default cap, each side of a texture becomes its nearest power of two, and then both halve together until the longer side fits `--max-texture-size`. A 1000 x 600 image becomes 1024 x 512. Every level of a mip chain then halves exactly. A side is never less than 4 texels, so each texture is whole blocks of 4 x 4 texels.

A texture in part blocks would load uncompressed, at 4 to 8 times the GPU memory.

A cap above 2048 keeps a source that fits at its own size, in whole blocks. A 3840 x 2160 photo stays 3840 x 2160, and a 4096 x 4096 source stays 4096. A source that fits is never enlarged. A source larger than the cap takes its nearest power of two, and both sides halve until they fit, which can enlarge its shorter side.

The command resizes a KTX2 image that the model already had only when padding encodes it again. When such an image is not whole blocks, the report names it and counts it as uncompressed. Give the command its PNG or JPEG source instead.

Textures are at most 4096 x 4096, the largest that every GPU path holds. The option raises the cap. The default stays 2048, because four times the side is sixteen times the texels and the GPU memory.

Each texture's cost depends on its size, its format and each device's compressed format. One 4096 x 4096 texture takes the following GPU memory, with every mip level:

| Texture | ETC2 or ASTC (MiB) | BC7 (MiB) | Uncompressed (MiB) |
| --- | --- | --- | --- |
| ETC1S color, without alpha | 10.7 | 21.3 | 85.3 |
| UASTC data, or ETC1S with alpha | 21.3 | 21.3 | 85.3 |

The report lists the largest textures' costs, and the whole set's cost on each family of devices. Spend 4096 on the hero surfaces that the camera comes close to: a wall, a floor or a prop at play distance. Smaller surfaces stay at 2048 or less. Load a hero texture with `anisotropy: 16` when the camera sees it at a slant, as for a floor or a wall.

Compare the set's cost with the texture memory budget of the quality preset that the scene runs, which starts at 256 MiB. A scene that passes the budget drops the largest mip levels of its textures during play.

In 40 sets of photographed materials at 1024 x 1024, each ETC1S color map took about 110 KB to download. Each UASTC normal map took about 670 KB. On the GPU, ETC1S takes an eighth of the memory of RGBA8 where the device has ETC2, and UASTC takes a quarter.

### Padding between UV islands

A texture that a mesh unwraps into UV islands has space between them that no triangle reads, often black. The mip levels average texels together. So at a distance that black mixes into the edges of each island, and the surface shows dark seams.

Before the encoder makes the mip levels, the command fills that space. It reads the triangles that each material slot draws with the texture. It reads them through the slot's texture coordinate set, texture transform and wrap modes.

Faces that read one color of a palette often have all three corners on one point. Such a face keeps the texels it reads too, and so does a face whose corners lie on a line.

An island is the texels whose centers the triangles cover, and the report counts the rest as space between islands. The output stores most texture coordinates as 16-bit integers. A texel is then an island texel only when the triangles cover its center both before and after rounding.

The fill copies outward every texel that a triangle touches, except dark texels of two kinds. A dark texel whose center no triangle covers first takes the colors of the island's covered texels, and then spreads with them. A dark edge texel beside a bright inside texel keeps its value, and does not spread.

Quantized texture coordinates and edges that fall inside a texel touch such texels, and their dark would otherwise spread into the space. The island texels keep their colors, and a thin dark island stays a source of the fill. Each step reads only texels that the fill keeps, so a second fill of its output changes nothing.

A texel is dark when each channel is at most 16 of 255 in a PNG. A lossy encode lifts black further. So a JPEG or KTX2 source takes its encode noise as its limit: 24 for JPEG and UASTC, and 40 for ETC1S ([assets pad](../cli/null3d.md#assets-pad)).

A ring of `--texture-padding` texels around each island, 8 by default, copies the island's edge. Every texel past the ring takes the averages of the islands nearby. A ring alone does not remove the seams: each mip level halves it, so 8 texels last only four levels.

Base color, normal, metal-rough and every other map take the same fill. Color maps, such as base color and emissive maps, average in linear light, as their mip levels do. So two far colors do not mix into a darker one.

A source image larger than its texture shrinks first, and each texel of the texture mixes only the island texels under it. The fill then works at the texture's size, so a large scanned image costs little more memory than without padding.

A KTX2 image of Basis Universal data is encoded again from its top level when its space still holds black that a mip level would show beside an island. So a model whose source images are lost loses its seams too. The image keeps its own format, ETC1S or UASTC, unless the roughness bake needs UASTC.

The second encode loses a little detail, so the command keeps every other KTX2 image byte for byte. Each texture that the command pads carries its ring in a key-value entry of the file, `null3d.texturePadding`. A later run decides by the pixels: it fills an image whose space still holds such black, and keeps an image that holds none. The mark records the ring and never blocks a repair.

The command also keeps an image that its islands cover whole. It also keeps KTX2 data that the transcoder cannot read, such as uncompressed texels. And it keeps an image whose color space differs from its slot's.

A metal-rough map that the command baked on an earlier run keeps its bake, and the report still counts it as baked. Any other metal-rough map that the command keeps does not take the roughness bake, and the report names its material.

The report gives each texture's ring and the share of its source image that lay between islands. In the file that `--report` writes, they are each texture's `padding` and `gutter` fields and the model's `texturePadding` field. The report also names each texture that it did not pad. No triangle reads such a texture, or the command keeps its KTX2 file.

The command reads islands from every kind of primitive: triangle lists, strips and fans, and the texels under points and lines. It also reads the primitives that draw a material only as one of their variants.

### Models that share a picture

The models of one run that read one picture share one texture file, even when their islands differ. The levels of detail of one model are the usual case, as each level reads the same atlas through other triangles. Before any texture encodes, the command reads the triangles of every model in the run. It then pads each picture once, around the islands of every model that reads it.

Each model's own islands keep their texels, and only the texels that no model reads take the fill. So the shared file holds no seam for any of the models.

A PNG counts as the same picture when its pixels match. So models that each hold their own PNG file of one picture share it too. A JPEG or KTX2 image counts as the same picture only when its file matches. Two encodes of one lossy picture rarely give equal pixels.

After the models, the report prints a line for each texture file that several models read:

```text
texture textures/09bed82dc47a5a79.ktx2 shared by 3 models: chair-lod0.glb, chair-lod1.glb, chair-lod2.glb
```

The file that `--report` writes lists them in its `sharedTextures` field, each with its `file` and its `models`.

The share covers one run, so models of two runs that read one picture with different islands get a file for each run. The [Vite plugin](#in-a-vite-project) optimizes each imported model by itself, so there each such model gets a file of its own. Optimize such models together with the command, into one folder.

The engine shares the texture too. Models that name one texture file hold one texture on the GPU ([Textures that models share](../api/assets.md#textures-that-models-share)).

The command places the islands as the engine samples them. For a map with a texture transform, the engine rotates the coordinates, then scales them, then offsets them, as three.js does. The glTF extension scales before it rotates. The two orders differ only for a rotated map whose scale differs between its two axes.

`assets optimize` reorders each mesh's vertices for the GPU's vertex cache, so it rewrites the index arrays. A tool that maps light map coordinates or another vertex stream across the step must match vertices by 3D position, never by index.

It pads each texture as it encodes the texture to KTX2, and it rewrites the meshes too. For a model whose geometry must stay as another tool made it, run `bunx @null3d/cli assets pad <input> <output>` instead.

It runs the same fill on the same islands. It writes only the images that change, each in its own format. Its report gives each image's share of pure black texels before and after. [assets pad](../cli/null3d.md#assets-pad) gives its options and limits.

To check a model's textures without writing anything, run `bunx @null3d/cli assets texture-audit <model>`. It finds the same islands, and names those that black or another color between them would give seams. It also gives how much of each texture the padding's ring would cover. It reads the KTX2 files of an optimized model too ([assets texture-audit](../cli/null3d.md#assets-texture-audit)).

### The roughness bake

A normal map adds small bumps to a surface ([roughness.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/roughness.js)). Far away, many bumps fall in one pixel. The GPU then reads a lower mip level of the normal map, which averages the bumps into one flat normal. The surface looks smooth and sharp, and its highlights flicker as the camera moves.

A real surface of tiny bumps looks rougher from far away.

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

UASTC keeps the three channels of a metal-rough map apart, which ETC1S blurs together. The command shrinks the UASTC data for Zstandard, at a cost of about one step of 255 in roughness.

</details>

The bake skips a material, and the report says why, when:

- its normal map and metal-rough map read different texture coordinates, or different texture transforms;
- its roughness factor is 0, since no texture value can change its roughness;
- one of the two maps is a KTX2 image that the model already had.

`--no-roughness-bake` turns the bake off.

### Cut-out maps

A map of leaves cuts its outlines with its alpha: a material with `alphaMode: 'MASK'` draws the texels at or above its `alphaCutoff` ([cut-levels.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/cut-levels.js)). A plain mip level averages the leaves with the gaps around them. Once a texel is wider than a leaf, the average falls under the cutoff, and the cut drops the whole leaf. A tree then loses its crown as it shrinks on the screen.

So the command makes the smaller levels of such a map itself. It scales the alpha of each level up until the cut keeps the same share of the map as at the full size. A texel that a plain level shows always stays, so a fence or a cloth with few holes stays as solid as it was. The full size stays as it is. The color of a smaller level is the mean of the leaves alone, so the ground color between them does not tint them. The map keeps its format and its size in memory, and the file changes by about one percent.

A map that `--max-texture-size` shrinks keeps the share of its source, at its new full size too. The levels of 8 texels and less on a side gain contrast as well, so the texture format cannot blur the few texels that show. The last level is one texel, which shows whole or not at all.

The command does this for a base color map that masked materials alone read. It leaves out a map that a blended or an opaque material reads as well, and a map that packs values for another slot. The alpha of a material's base color factor counts in the cut, and the alpha of vertex colors does not. When masked materials with different cutoffs read one map, each keeps at least its share.

Each level takes one scale for the whole map. An atlas that holds dense leaves beside thin ones keeps the share of the whole, so its thin leaves still fade first. Give thin twigs a map of their own. A strictly regular pattern, such as a wire fence or lace, averages to one even gray, so its smallest levels show whole or not at all.

Some shaders grow the alpha of a small level themselves. Such a material would grow the leaves twice, so name it: `--plain-cut-outs needles,fern` leaves the maps of these materials with plain levels, and `--plain-cut-outs all` leaves every map. A map that a named material shares with others stays plain too. The command warns about a name that no material with a cut-out map has.

The file carries the cutoffs in a key-value entry, `null3d.alphaCutoff`, so [assets pad](../cli/null3d.md#assets-pad) makes such levels again when it encodes the file again. A KTX2 image that the model already had keeps its bytes, unless [padding](#padding-between-uv-islands) encodes it again. To give an old model these levels, optimize it from its source images.

A texture that the engine loads as a PNG or JPEG gets plain levels, which it makes on the GPU. Fine leaves need the command.

### Encode time

Each texture encodes on its own worker thread, so a set of textures uses every CPU core. The same 40 sets, 144 textures in all, took 18 to 26 seconds on a MacBook Pro with 18 cores. A texture of 2048 x 2048 takes several seconds on its core. A 4096 x 4096 texture takes about four times as long.

The command prints each model's time.

## Levels of detail

`--lod` adds levels of detail to each mesh of 64 triangles or more ([levels.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/levels.js)). Each level has about half the triangles of the level above, down to about 32 triangles, in up to 15 levels. So a far copy that covers a few pixels draws a few dozen triangles. The levels stop early when a level would keep more than three quarters of the level above.

They also stop when a level's error reaches the mesh's size.

<details>
<summary>Technical details: how the command plans levels</summary>

The command plans the levels as follows:

1. It welds the vertices of each mesh part for planning. Copies of a vertex at one place merge when their texture coordinates and colors match and their normals lie within 20 degrees. Exporters often leave such copies, and they stop the simplifier.
2. It simplifies with meshoptimizer, with the normals and the vertex colors in the error. Texture seams and the borders between mesh parts stay in place. Normal seams may move, so a model of flat faces still simplifies.
3. A skinned mesh simplifies in its skeleton's rest pose, as it draws. Meshes with joints or morph targets keep their triangles more even, so they bend well.
4. Each level stores its error: the largest distance between its surface and the full mesh's, in the units of the mesh's positions. Each level's error is at least 1.5 times the error of the level above, so the levels change at distances well apart.

A large mesh also gets pieces: `--lod` sorts each of its levels of 32,768 triangles or more into 8 to 16 runs that each face about one way, and stores each run's bounds in `NULL3D_pieces`. Each copy then skips the pieces of its level that lie outside the view or face away from the camera, as [Levels of detail](../concepts/lod.md#pieces-of-a-large-level) explains. Only the order of the triangles changes, so other viewers draw the same mesh.

</details>

A simplified level shares the mesh's vertices, so only its indices add to the file. The engine loads such a level over the base mesh's own vertices too. The level then costs the GPU its indices alone.

### Leaf cards

A tree's crown is often a mesh of separate cut-out quads, called leaf cards. A simplifier keeps each card's edges, so such a mesh gets no levels from it. `--lod` finds these meshes and makes them thin their cards with distance instead. The engine draws fewer cards as the plant gets smaller on the screen, and grows the cards that stay, so the crown keeps its look ([Leaf cards](../concepts/lod.md#leaf-cards)).

A mesh counts when one of its triangle lists meets three tests:

- It draws with a cut-out (`MASK`) material.
- It is mostly separate cards. A card is a quad, a folded quad or a tent of four triangles.
- Its cards, added up, cover the largest face of their box at least 1.25 times.

A crown's cards overlap. A low clump of broad leaves covers its box about one and a half times, and a dense tree thirty times. A floor, a wall or a fence of separate quads covers its box once at most, so it keeps its cards and simplifies the usual way. Pieces that are not cards, such as a branch in the same list, stay at every distance.

The command ranks the cards so that every leading share of them spreads evenly over the crown. It stores each vertex's card anchor and rank in a vertex attribute, `_CARD`. Each level keeps a leading share of the ranked cards, from 70% down to the crown's width floor. It draws the mesh's own vertices with an index list of its own, so the levels add indices alone.

The node's extras hold the median card size, the floor and each level's share, as `NULL3D_cards`. Each level also stores an error, so a reader that picks levels by error switches near where the engine does.

The report lists the meshes that thin their cards, with their card count, median card size and levels. It also names each mesh of cut-out cards that keeps them, with the reason:

- Its cards cover their box too little.
- Its cards blend.
- A skin poses the mesh, or it has morph targets.
- The file gives it levels of its own.
- It holds two lists of cards.

`--no-cards` keeps every mesh's cards, so the command simplifies those meshes the usual way.

Each node with levels stores the errors in its extras, as `NULL3D_lod_error`. A level is good enough where its error covers less than one pixel. The engine can then pick the level from the real screen height and the render scale. A file whose levels the command wrote keeps them, with or without `--lod`.

<details>
<summary>Technical details: how the file stores levels</summary>

The levels go into the file with `MSFT_lod`. The extras also hold `MSFT_screencoverage` for other readers of `MSFT_lod`, made for a screen 1080 pixels high. The loader reads that coverage as the mark of a measured error. The loader switches these measured levels at once while the threshold stays small, because their switch does not show; the governor can raise the threshold past about one and a half pixels, where the level fades.

A model whose file already has levels keeps them. Their meshes take the steps of their base mesh, so they line up when drawn in its place. Their errors in `NULL3D_lod_error` change to those steps. A file that gives errors alone, without the coverage, holds levels whose author set the switches by hand. The loader fades those levels.

</details>

[Fading between levels](../concepts/lod.md#fading-between-levels) explains the switch.

Over the 213 models of four Kenney city kits, `--lod` gives levels to 162. The 45 models of under 64 triangles get none, and so do six flat road pieces that cannot lose a quarter of their triangles.

`assets.loadGltf` gives each mesh its levels. So every copy of the model and every instance batch of it picks its level in each frame, as [Levels of detail](../concepts/lod.md) explains. A skinned mesh draws its levels too, because the tool's levels name the mesh's own vertices and the skin moves them. A glTF reader that ignores `MSFT_lod` draws the full mesh.

The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) draws 16,000 trees whose files hold their levels, and the engine picks one for each tree in every frame. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) loads models with levels and far cards.

### Levels as separate downloads

`--stages` writes the levels as separate files, so a model shows its coarse shape at once and gets finer while the page draws it. The command keeps the full vertex stream and the coarsest level in the model file, and writes each finer level to a file beside it, named after the model. Each node that draws the mesh names its stages in its extras, with the error of each level, as `NULL3D_stages`.

The engine downloads the stages in order, from the next coarsest down to the finest, and draws each as it arrives. A copy that a page already made refines in place, with no new object and no flicker. A stage holds indices alone, because every level names the mesh's own vertices.

A mesh of leaf cards keeps its levels in the file, as `MSFT_lod` gives them, since each level draws only a few of its triangles. So does a mesh with one level.

The loader downloads a finer stage only after a view has drawn the level that the mesh has now, so a camera that never comes close downloads no finer stages.

The loader's `maxLevels` option stops the downloads after that many levels, the file's own counted first. A page whose camera never comes close enough to show the finest level sets it to 1, or to the number of levels that show. Other glTF readers draw the coarsest level, since the finer ones are not in the file.

The same stage file layout carries a cluster tree's bands. The model file holds the tree's first band, and that band draws the first picture. Each later band appends its patches below the patches that arrived before it, so the patches that a page holds always form a whole tree from the root. `maxLevels` counts a band as it counts a level.

The loader holds a band until a view draws a patch of the band above it.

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

The tree holds about twice the mesh's triangles. Every patch's indices name the mesh's own vertices, so the tree adds no vertex. On WebGL2, a mesh of more than 65,535 vertices draws its tree from a copy of its vertices, as [cluster levels](../concepts/lod.md#cluster-levels) describes. The tree goes into the file with `NULL3D_clusters`.

Other glTF loaders ignore it and draw the whole mesh.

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

`--simplify` lowers the full mesh itself, as gltfpack's `-si` does. `--simplify 0.5` aims to keep half of each mesh's triangles. The surface may move by no more than `--simplify-error` times the mesh's size, so a mesh may keep more. A mesh that cannot lose triangles within that limit keeps them all.

The vertices that no triangle uses then leave the file.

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

A run of several models then prints a line for each texture file that two or more of them read. The line names the models ([Models that share a picture](#models-that-share-a-picture)).

`--report` writes the same figures as JSON, with each texture's source size, output size and encode time. Its `sharedTextures` field lists the shared texture files.

The warning is a guide: a scene that loads several models adds their texture memory together.

## Audit the images of your models

`assets audit` reads the models that you publish and lists each image: its type, size, bytes and place. For a KTX2 file it gives the mip levels and the format, ETC1S or UASTC.

It names each image that nothing reads. For each base color map it gives the share of texels between UV islands and the share of pure black. In a folder, it also lists the loose images that no model names, and the engine's light maps with their pages.

```sh
bunx @null3d/cli assets audit public/models/ --budget texture-budget.json
```

A budget file sorts your models into classes by globs of their paths, such as tables, a room and small props. Paths start from the budget file's folder, so a run on one model gives it the same class as a run on its folder. The file gives each class its limits:

- the largest side of an image, by map role and by material if needed, light maps included;
- the bytes of the class's images;
- the image types it takes, such as KTX2 alone;
- no images inside a model, and no image that nothing reads;
- the largest share of pure black in a base color map.

The command exits with 1 when a limit fails, so a script or a CI job can run it after `assets optimize`. Its `--report` JSON holds every image and failure for your own tools.

Pure black in a base color map is often space between UV islands that no fill reached. The texture filter blends it into the surface at a distance, as dark seams. Run [`assets pad`](../cli/null3d.md#assets-pad) on the model, or name the image in an exception with its reason when the black is painted.

[assets audit](../cli/null3d.md#assets-audit) gives the budget file's format and every limit.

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
- The list names only what the model itself decides. Bits that a device fixes, such as tone mapping in the shader, and bits that the scene decides, such as receiving shadows, are not part of it.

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

The asset commands read PNG, JPEG and TGA images of at most 16,384 pixels a side, the largest canvas that browsers draw. A larger image, or one that is damaged or cut short, stops the command with a message that names the file.

STL files hold facets with no other data. The command joins corners at the same place and leaves the facets' normals out, so glTF readers shade the faces flat, as the facets say. PLY and STL colors in bytes are sRGB, and the output stores them as linear values, as glTF requires.

The glTF loader leaves points out, and development builds warn. To draw a PLY point cloud, read its positions and colors in code and pass them to `scene.createPoints` ([Points](../api/points.md)).

The command's option and its default are in [the command page's table](../cli/null3d.md#assets).

## Pack occlusion, roughness and metalness

glTF reads a material's roughness from the green channel of one texture and its metalness from the blue. Its occlusion map may share the texture, in the red. Many texture sets come as separate gray maps. `assets pack-orm` packs them ([pack-orm.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/pack-orm.js)):

```sh
bunx @null3d/cli assets pack-orm textures/brick_orm.ktx2 \
  --occlusion textures/brick_ao.png --roughness textures/brick_rough.png --metalness textures/brick_metal.png
```

Each map is a PNG, JPEG or TGA image, read from its red channel. Give at least one. A missing occlusion map is white, for no occlusion. A missing roughness map is white, so the material's roughness factor applies as it is.

A missing metalness map is black, for no metal. The texture takes the size of the largest map, and the others stretch to it, so the maps must have one shape.

A `.ktx2` output is UASTC with every mip level, each side at its nearest power of two, as `assets optimize` encodes data maps. A `.png` output keeps the size of the largest map, for a model that `assets optimize` then encodes. Use the texture as the material's metal-rough map and, when you packed occlusion, as its occlusion map too:

```ts
const orm = await assets.loadTexture('/textures/brick_orm.ktx2', { colorSpace: 'linear' });
const brick = materials.standard({ metalnessRoughnessMap: orm, aoMap: orm });
```

The options and their defaults are in [the command page's table](../cli/null3d.md#assets).

## Normal maps from bump maps

A bump map gives each texel a height. A normal map gives the slope that the heights make, which the GPU reads with no extra work. The engine draws bump maps too ([materials](../api/materials.md)), at three texture reads per pixel, and a normal map saves those. The `assets normal-from-bump` command makes one from a bump map, such as a material's `bumpMap` ([normal-from-bump.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/normal-from-bump.js)):

```sh
bunx @null3d/cli assets normal-from-bump textures/stone_bump.png textures/stone_normal.ktx2 --scale 2
```

White stands high and black low. The height map is a PNG, JPEG or TGA image, read from its red channel. A 16-bit PNG keeps its full depth, so gentle slopes do not show steps. The normal map follows glTF: X to the right and Y up the image.

`--scale` works as a material's `bumpScale`. At 1, a slope of the whole height range per texel tilts the surface 45 degrees. A bump map measures its slope per pixel of the screen, so its bumps look stronger when a texel covers less than a pixel. The normal map keeps the strength that the bump map shows where one texel covers one pixel.

Give the material's `bumpScale` as `--scale`, and check the look up close.

The map tiles: the texels at each edge take their neighbors from the opposite edge. `--clamp` stops that, for a map that does not tile.

The options and their defaults are in [the command page's table](../cli/null3d.md#assets).

A `.ktx2` output is UASTC with every mip level, as `assets optimize` encodes normal maps. A `.png` output keeps the height map's size.

## Surface masks

`assets masks` bakes the shared surface masks of a model's materials ([masks.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/masks.js), [materials](../api/materials.md#surface-masks)). It reads the model's positions, normals and texture coordinates, then writes one RGBA8 linear PNG for each material and a JSON manifest beside them:

```sh
bunx @null3d/cli assets masks models/wall.glb public/masks/wall
```

The red channel holds ambient occlusion, green signed curvature, blue porosity and alpha lowness along the model's up axis. Texels outside the UV islands take their nearest covered texel's value; a material with no covered texels gets a neutral map with open occlusion, flat curvature, zero porosity and top lowness. Give a PNG to a standard material's `surfaceMasks` option with `colorSpace: 'linear'`, and match its `uvSet` to the `--uv` option of the bake. The mask fills the occlusion map slot, so the material takes `aoMap` or `surfaceMasks`, not both. The options and their defaults are in [the command page's table](../cli/null3d.md#assets-masks).

## Environment maps

The `assets env` command turns an HDR image of the light around a point into an environment map ([env.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/env.js), [prefilter.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-assets-wasm/src/environment/prefilter.rs)). Metal and glossy surfaces reflect it, and every surface takes its diffuse light. The image is an equirectangular Radiance (`.hdr`) or OpenEXR (`.exr`) file, such as those of [Poly Haven](https://polyhaven.com/hdris). It holds scene-linear radiance:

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

The [environment light demo](https://github.com/null3d-engine/null3d/tree/main/examples/environment) shows the light of an HDR file, an EXR file, the generated sky and a computed dusk sky.

The options and their defaults are in [the command page's table](../cli/null3d.md#assets).

| Size | GPU memory, `rgb9e5ufloat` | For |
| --- | --- | --- |
| 128 | 512 KB | Rough and diffuse surfaces only |
| 256 | 2.0 MB | Most scenes |
| 512 | 8.0 MB | Mirror reflections that fill the screen |

Both formats filter on every GPU the engine supports. `rgb9e5ufloat` stores three 9-bit values with one shared exponent, in half the memory of `rgba16float`. In tests, the two formats differed by under a tenth of a step of 255 after tone mapping. Both hold light up to about 65,000, and the command clamps brighter texels, such as the middle of an unclipped sun.

The command filters the image once, before you publish. Your page then downloads the filtered file and does no work before it draws. The same file gives the same bytes on every computer.

`assets.loadEnvironment` also takes the HDR file itself, for maps that change, such as files that users upload. A worker reads the file, and the GPU filters it at load with this command's steps, so the two maps match. `assets.environmentFromData` does the same with pixels that your code computes, so a generated sky needs no file. [Assets](../api/assets.md#environments) gives what each reads and costs.

`--builtin room` writes the engine's built-in room: a white room with six boxes, six glowing panels and one point light. It blurs the room by 0.04 radians first, which softens the edges of the panels' reflections. The engine makes the same room on the GPU when `assets.builtinEnvironment('room')` asks for it, so its package ships no file. The engine's tests compare its map with this command's.

A sketch loads the file with `assets.loadEnvironment`, and lights the scene with it through `scene.setEnvironment`:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setEnvironment(await assets.loadEnvironment('/env/venice.ktx2'));
  return {};
});
```

[Sky, fog and environment light](../concepts/environment.md#environment-maps) says how the environment lights each surface.

## Shader builds

A production build copies the engine's whole shader set unless you name a list of the permutation words that your pages draw with. [Ship only the shaders you draw with](shader-builds.md) shows how to record that list, check the build and ship a subset of the GPU paths.

## Related pages

- [Assets and prefabs](../concepts/assets.md): formats, prefabs, budgets and memory.
- [Assets API](../api/assets.md): the calls that load the optimized files.
- [The `null3d` command](../cli/null3d.md#assets): every option of `assets`.
- [Ship only the shaders you draw with](shader-builds.md): the build's shader list and its GPU paths.
- [Levels of detail](../concepts/lod.md): what the runtime does with the levels that the tool plans.
- [Loading screens and warm-up](loading-screens.md): when a staged level or a pipeline arrives.
- [Impostors API](../api/impostors.md#load-a-baked-atlas): the atlas that `assets impostor` bakes.
- [assets audit](../cli/null3d.md#assets-audit): the budget file and its limits.
