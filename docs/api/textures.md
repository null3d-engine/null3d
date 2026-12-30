---
id: api/textures
title: Textures
summary: "loadTexture options; KTX2 files; fromData; fromImageBitmap; fromCanvas; fromVideo; fromPass."
---

# Textures

A texture is an image or a block of data on the GPU, which materials sample. The scene can also show a texture behind every object ([Sky, environment and fog](environment.md#the-background)). A sketch makes textures in six ways:

<details>
<summary>Technical details: Textures at a glance</summary>

```mermaid
flowchart LR
    file["An image file"] -->|"assets.loadTexture:<br/>downloaded and decoded<br/>outside the sketch's frames"| image["A decoded image<br/>(ImageBitmap)"]
    image -->|"textures.fromImageBitmap"| texture["A texture"]
    ktx2["A KTX2 file"] -->|"assets.loadTexture:<br/>transcoded in a worker to<br/>the device's compressed format"| texture
    data["Texel data<br/>(typed array)"] -->|"textures.fromData"| texture
    canvas["An OffscreenCanvas<br/>drawn in the sketch"] -->|"textures.fromCanvas,<br/>then texture.refresh<br/>for each change"| texture
    video["A video element<br/>on the page"] -->|"engine.registerVideo,<br/>then textures.fromVideo<br/>for the video's name"| texture
    texture -->|"uploads a band of rows per frame,<br/>within the frame's upload budget"| layer["A layer of a texture array<br/>on the GPU, with mip levels"]
```

</details>

- `assets.loadTexture(url, options)` downloads an image file or a KTX2 file and decodes it into a texture. [Assets](assets.md) covers the loading calls.
- `textures.fromImageBitmap(bitmap, options)` makes a texture from an image that is decoded already.
- `textures.fromCanvas(canvas, options)` makes a texture that follows an `OffscreenCanvas`, such as a score board or a map that the sketch draws. `texture.refresh(rect)` then sends the pixels that changed.
- `textures.fromVideo(name, options)` makes a texture that follows a video on the page, which `engine.registerVideo` registered under that name. Each frame that the video presents gives the texture new texels.
- `textures.fromData({ width, height, depth, format, data })` makes a texture from numbers, four per texel.
- `textures.fromPass(pass)` returns the texture that a scene pass of `render.addPass` draws into ([Textures of render passes](#textures-of-render-passes)).

The texture calls are in [textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ assets, textures }) => {
  const bricks = await assets.loadTexture('/tex/bricks.png', { wrap: 'repeat', anisotropy: 8 });
  const normals = await assets.loadTexture('/tex/bricks-normal.png', { colorSpace: 'linear', wrap: 'repeat' });

  // A checkerboard of 2 x 2 texels, sharp when it is magnified.
  const dark = [40, 40, 40, 255];
  const light = [220, 220, 220, 255];
  const checker = textures.fromData({
    width: 2,
    height: 2,
    data: new Uint8Array([...dark, ...light, ...light, ...dark]),
    colorSpace: 'srgb',
    filter: 'nearest',
  });
});
```

The `textures` calls return the texture at once, and `assets.loadTexture` resolves once the file has downloaded and decoded. In both cases the texels upload in the frames that follow, and a material draws with its color alone until they are there.

## Options

Every call that makes a texture takes these options:

| Option | Values | Default |
| --- | --- | --- |
| `colorSpace` | `'srgb'` for color maps, `'linear'` for data maps | `'srgb'` for images, `'linear'` for data |
| `wrap` | `'clamp'`, `'repeat'` or `'mirror'`, or `[u, v]` for each axis | `'clamp'` |
| `filter` | `'linear'`, or `'nearest'` for sharp texels such as pixel art | `'linear'` |
| `mipmaps` | True to make mip levels on the GPU | True for images, false for data |
| `anisotropy` | A whole number from 1 to 16 | 1, which is off |
| `uvSet` | 0 or 1: the set of texture coordinates that materials read the texture at | 0 |
| `group` | The name of the texture's [residency group](engine.md#residency-groups). The first frame waits only for `'first-view'` | `'first-view'` |
| `priority` | A whole number from -128 to 127, higher first, among the textures of one group and stage | 0 |
| `progressive` | True to upload a reduced first map, and the full chain behind it | false |
| `holdBackLevels` | The mip levels that a progressive first map leaves out: 1, 2 or 3 | 1 |

A `priority` orders the textures of one group and stage. The first view's first maps go before every later group and full chain whatever their priority, so it orders the loads within one group.

A `progressive` texture uploads a chain without its largest `holdBackLevels` levels first, so the first frame draws reduced detail. Its full chain uploads behind it and swaps in, from the same download or data. The visible chain starts at level `holdBackLevels`: a 64 x 64 texture with `holdBackLevels: 1` first draws a 32 x 32 chain.

A small texture, or one with a single mip level, holds back what it can. An image with `mipmaps: false` holds back none, because it has no level to leave. `texture.heldBackLevels` gives the levels that the first map leaves out, and it is 0 once the full chain is up. `droppedLevels` keeps its meaning of the memory budget's drops. A progressive hold is not a drop, and the budget neither restores it nor counts it.

`holdBackLevels` without `progressive: true`, or a value outside 1 to 3, throws [E1208](../errors/E1208.md) in every build. So does a `priority` outside -128 to 127.

`progressive` acts on the file loads, `loadTexture` and `loadGltf`. A texture made in code brings one image or one level, so it has no larger chain to hold back. The option does nothing there.

`loadTexture` also takes `flipY` and `premultipliedAlpha`, which say how the image decodes:

- `flipY: true`, the default, puts the image's top row at v = 1, the top of a plane. glTF textures use `flipY: false`.
- `premultipliedAlpha: true` stores each color multiplied by its alpha. It is false by default.

In development builds, an option that the engine does not know, such as `wrap: 'tile'` or `anisotropy: 32`, throws [E1208](../errors/E1208.md). A production build passes an unknown value on unchecked.

Each texture has its own sampler settings, from its options:

- What texture coordinates outside 0 to 1 read along each axis: the texel at the edge, a repeat of the texture, or a mirrored repeat. By default the edge texel repeats outward.
- The filter of magnified texels, of minified texels and between mip levels: linear or nearest. It is linear by default.
- Anisotropic filtering, which keeps a texture sharp on a surface seen at a slant, such as a floor. It reaches at most 16 samples, or the quality preset's cap (`maxAnisotropy`) when that is lower. A nearest filter turns it off. It is off by default.

A glTF file's samplers carry no anisotropy, so a model's textures take the `anisotropy` option of [`assets.loadGltf`](assets.md#gltf-models).

![A grid of texture samples. The bottom row applies repeat, clamp and mirror wrap to the same picture, then shows nearest and linear filters.](../images/api/reference/textures/texture-wrap.webp)

Wrap modes and the other texture checks.

Materials do not sample cube maps. A cube map can be a background: [Assets](assets.md) loads one with `assets.loadCubemap`.

Color maps, such as the base color of a surface, store sRGB colors. The GPU turns their texels into linear values as it samples them, so lighting works in linear color. Data maps, such as normal, roughness and metalness maps, store linear values, which the GPU reads as they are. Choose with the `colorSpace` option. [Color management](../concepts/color-management.md) explains the engine's color spaces.

The texture calls and their checks are in [textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts), and the loading calls in [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

## Mip levels

Mip levels are smaller copies of a texture. The GPU reads them where the texture covers few pixels on screen, so distant textures do not shimmer. The engine makes each texture's mip levels on the GPU, after its texels upload. Each level is the average of the level above it, in linear color. Textures in `rgba16float` have no mip levels. A texture from a KTX2 file has the mip levels of its file.

![A checkerboard drawn smaller and smaller: with mip levels the small copies fade to gray, without them they break into stray texels. Below, two receding floors; the right one uses anisotropic filtering and stays sharp further away.](../images/api/textures/mipmaps.webp)

Mip levels and anisotropic filtering.

## KTX2 files

`assets.loadTexture` also loads KTX2 files of Basis Universal data, in ETC1S, UASTC or UASTC HDR, as `basisu` and `toktx` write them. The GPU keeps such a texture in a compressed format. It takes a quarter or an eighth of the GPU memory of `rgba8unorm`, and uploads that many fewer bytes.

```ts
const bricks = await assets.loadTexture('/tex/bricks.ktx2', { wrap: 'repeat' });
console.log(bricks.format); // 'astc-4x4-unorm' on phones and tablets, 'bc7-rgba-unorm' on most desktop GPUs
```

The engine picks the best compressed format that the device supports: `texture.format` says which one it got, and `texture.bytes` its GPU memory. A device with none of these formats gets `rgba8unorm`.

<details>
<summary>Technical details: which compressed format each device gets</summary>

The engine turns the file's data into the first format on its list that the device supports:

| Data in the file | Formats, in order |
| --- | --- |
| UASTC | `astc-4x4-unorm`, `bc7-rgba-unorm`, `etc2-rgb8unorm` or `etc2-rgba8unorm`, `rgba8unorm` |
| ETC1S | `etc2-rgb8unorm` or `etc2-rgba8unorm`, `bc7-rgba-unorm`, `astc-4x4-unorm`, `rgba8unorm` |
| UASTC HDR | `bc6h-rgb-ufloat`, `rgb9e5ufloat` |

- UASTC keeps the most detail in ASTC and BC7. ETC1S data is ETC1 data, which ETC2 takes as it is. Without alpha, ETC2 also takes half the memory of the other formats.
- Phones and tablets have ASTC and ETC2. Desktop GPUs have BC7, and Macs with Apple chips have all three.
- On WebGL2, a device with BC7 gets `bc7-rgba-unorm` for both kinds of data. Some desktop drivers, such as Mesa on Linux, offer ETC2 and ASTC on GPUs without them. They then decode those textures in software on the page's thread, which stalls the page. WebGPU offers a format only where the GPU has it.
- UASTC HDR data holds colors brighter than white, with no alpha. A device with BC formats gets `bc6h-rgb-ufloat`, at 1 byte per texel. Devices without BC formats, such as the iPad and most phones, get `rgb9e5ufloat`: three 9-bit values with a shared exponent, at 4 bytes per texel. That is half the memory of `rgba16float`, and every device filters it. WebGPU and WebGL2 have no ASTC format for HDR data. The texture is always `linear`.

The transcoder is [ktx2-transcode.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2-transcode.ts).

</details>

- A texture whose width or height is not a multiple of 4 texels gets `rgba8unorm`, at 4 to 8 times the memory. HDR data then gets `rgb9e5ufloat`. WebGPU keeps compressed textures in whole blocks of 4 x 4 texels. Development builds warn when a file loads this way. `bunx @null3d/cli assets optimize` writes sides that are whole blocks.

A KTX2 file takes the texture options above, with these differences:

- The texture has the mip levels that the file holds. The GPU cannot make mip levels of compressed texels, so encode the file with them, as `basisu -mipmap` and `toktx --genmipmap` do. `mipmaps: false` keeps level 0 alone.
- The color space comes from the file, which `basisu` writes as sRGB unless you give it `-linear`. The `colorSpace` option overrides it. HDR data is always linear, so in development builds `colorSpace: 'srgb'` throws E1208 for it.
- The file's first row goes to v = 0, the bottom of a plane. glTF models expect that order. For a plane, encode the file flipped, as `basisu -y_flip` does. Compressed rows cannot turn over. So in development builds, `flipY: true` throws E1208, and so does `premultipliedAlpha: true`. A production build ignores both.
- A KTX2 file of several layers makes a texture of several layers. Cube maps, 3D textures and KTX2 files of other formats throw [E1412](../errors/E1412.md).
- A file whose sides pass `textures.maxSize` throws E1412 before the transcoder runs. So do files of more than 256 layers or more mip levels than the size has. A file of more than 256 MiB of texels in the device's format throws it too.
- `texture.update` throws E1208 on a texture from a KTX2 file. Load the file again instead.

The first KTX2 file starts the transcoder: a worker that runs the official build of Basis Universal. It downloads about 365 KB after Brotli, once. A page that loads no KTX2 file never downloads it. The worker transcodes outside the sketch's frames.

A build copies the transcoder's files beside the engine's other files, and the host serves them all alike. When they do not download, the load throws [E1406](../errors/E1406.md). It throws [E1423](../errors/E1423.md) when they come from another origin without a CORS header. A Content-Security-Policy that blocks them throws [E1418](../errors/E1418.md) or [E1422](../errors/E1422.md). The format choice and the transcoder load are in [ktx2.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2.ts), and the file reader and its limits in [ktx2-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2-file.ts).

## Images

`textures.fromImageBitmap` uploads an image as it is: the image's first row goes to v = 0, the bottom of a plane. To make a texture that stands upright on a plane, decode the image with its rows flipped. `assets.loadImageBitmap` does so by default. `createImageBitmap` does so with `imageOrientation: 'flipY'`:

```ts
const canvas = new OffscreenCanvas(256, 64);
const context = canvas.getContext('2d')!;
context.fillText('Score: 0', 8, 40);
const label = textures.fromImageBitmap(await createImageBitmap(canvas, { imageOrientation: 'flipY' }));
```

The image moves to the thread that draws, without a copy, so the sketch can use it no more. In development builds, an image that is closed, or that went to a texture already, has no pixels, and the call throws [E1208](../errors/E1208.md). A production build passes the image on without a check.

## Canvases

`textures.fromCanvas` makes a texture that follows an `OffscreenCanvas` drawn in the sketch, such as a score board, a map or a drawing surface. The canvas's last row goes to v = 0, the bottom of a plane, so the canvas stands upright on a plane as on a page. Its first pixels upload as any image's do. The [screens on a canvas demo](https://github.com/null3d-engine/null3d/tree/main/examples/canvas-screen) paints wall panels and a console this way, each at its own rate.

![A dark wall with three glowing screens that show numbers and bar gauges, and a small console panel with a wave trace below them.](../images/api/textures/canvas-screen.webp)

Screens painted on canvases.

`texture.refresh(rect)` reads the canvas again. Give it the rectangle that changed, in the canvas's own coordinates. The rectangle starts at the column and row of its top-left texel, counted from the canvas's top-left corner, and gives its width and height. Only that rectangle uploads, in the texture's turn and within the frame's upload budget. The rest of the texture keeps its texels. Without a rectangle, the call reads the whole canvas.

```ts
const canvas = new OffscreenCanvas(1024, 1024);
const context = canvas.getContext('2d', { willReadFrequently: true })!;
context.fillStyle = '#101820';
context.fillRect(0, 0, 1024, 1024);
const screen = textures.fromCanvas(canvas, { refreshHz: 30 });

return {
  onUpdate() {
    context.fillStyle = '#f0c040';
    context.fillRect(x, y, 256, 256);
    // Only the changed rectangle uploads, at most 30 times a second.
    screen.refresh({ x, y, width: 256, height: 256 });
  },
};
```

- Ask for the 2D context with `willReadFrequently: true`, so the browser keeps the pixels where the engine reads them cheaply.
- The rectangle must lie inside the canvas. In development builds, a rectangle outside it throws [E1208](../errors/E1208.md). A production build reads the part of the rectangle that the canvas holds.
- The `refreshHz` option caps how often the engine reads the canvas. A call that comes sooner reads nothing and returns false, and the next read covers its rectangle too.
- A call that comes while the rectangle read before it still uploads returns false as well. The next read covers both rectangles. The whole canvas goes only before the first upload reaches the GPU, when a rectangle cannot fill the rest.
- `texture.update` works on a canvas texture too. An update with another size gives the texture that size, and the next refresh sends the whole canvas.
- The upload budget counts the rectangle. A 256 x 256 rectangle is 256 KiB, so a 1024 x 1024 screen that refreshes at 30 Hz sends 7.5 MiB a second. The preset's `uploadBytesPerFrame` sets the budget.
- A refresh makes one `ImageData` for the rectangle, which the browser returns.

The screen shows the canvas with the sampling of any image. Give it mip levels of its own only where it shrinks on screen, since the GPU makes them again after each refresh. The [in-world screens add-on](../guides/screens.md) paints a screen this way, at its own refresh rate.

## Videos

A video element lives on the page, because no worker thread has a DOM. Register it there with `engine.registerVideo(video, { name })`, and follow it in the sketch with `textures.fromVideo(name)`. The page sends the sketch the image of each frame that the video presents, and the texture uploads the newest one in its turn.

```ts
// page.ts
engine.registerVideo(video, { name: 'intro', maxSize: 512 });
```

```ts
// sketch.ts
const screen = textures.fromVideo('intro');
```

- The first frame gives the texture its size. Until a frame is on the GPU, materials draw as without the map.
- The image stands upright on a plane, with v = 0 at its bottom row, as an image that `textures.fromImageBitmap` takes does.
- One texture follows each name, so two screens share one texture.
- The texture has mip levels, as an image's do, and the GPU makes them again after each frame. Give it `mipmaps: false` where it never shrinks on screen, to save that work each frame.

The page side, the upload budget and what a paused video sends are in [Video textures](../guides/video-textures.md). It also covers the video element's own settings, such as its file format and its cross-origin rules.

## Data

`textures.fromData` takes four numbers per texel, or three with an `rgb8` source, in rows that start at v = 0 unless `flipY` is true. It stores them in one of two formats:

| Format | Data | Use |
| --- | --- | --- |
| `rgba8unorm`, the default | A `Uint8Array` or `Uint8ClampedArray` of values from 0 to 255 | Colors and data from 0 to 1. It can be `srgb` or `linear`. |
| `rgba16float` | A `Uint16Array` of half floats, or a `Float32Array`, which the engine turns into half floats | Values outside 0 to 1, such as light levels above 1. It is always `linear`, and has no mip levels. |

These options change how the texture gets its texels:

| Option | Value | Effect |
| --- | --- | --- |
| `sourceFormat` | `'rgba8'`, the default, or `'rgb8'` | An `rgb8` source gives each texel an alpha of 255. It needs three bytes for each texel in the source, against four, so the host does not build a four-channel buffer. The engine writes the four channels into texture memory. An `rgb8` source takes no `rgba16float` texture. |
| `flipY` | `true` or `false`, the default | True reads the source's first row as the top of a plane, and the engine turns the rows over as it writes them. The host does not copy or reverse them. With the default, the first row is at v = 0: a plane shows it at its bottom, and a glTF mesh reads it at the top of its map. |
| `remake` | A function that returns the data again | The engine calls it after the browser takes the GPU away, where it kept no copy of the texels. The texture then draws with its map again, and no copy stays in memory. The first frame after the loss waits for the function, so a slow one delays the picture. When it throws, or returns data of another size, `onSketchError` receives [E1208](../errors/E1208.md) and the texture draws without its map: [When the browser takes the GPU away](#when-the-browser-takes-the-gpu-away). |

An `rgb8` source helps most with a large payload in the texture's row order, such as a baked light map. A payload of 4096 x 4096 texels holds 48 MiB as `rgb8`, against 64 MiB as `rgba8`. `flipY` costs one turn of the rows in the engine core, and no host loop.

A texture with `depth` above 1 holds that many layers, up to 256, one after another in `data`. Its layers are a texture array of their own, and `flipY` turns each layer's rows on its own. Materials read its first layer.

Data of the wrong length for the size and format throws [E1208](../errors/E1208.md) in every build, whether it is shorter or longer. Data of the wrong type throws E1208 in development builds only. A production build copies its numbers into the texels as they are, so the texture holds wrong values. It writes nothing past the texels.

Data textures have no mip levels unless `mipmaps` is true. The [security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera) makes its ground maps with `textures.fromData`.

## Textures of render passes

`textures.fromPass(pass)` returns the texture that a scene pass of `render.addPass` draws into. Materials and sprites take it as a map.

```ts
const map = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'minimap', size: [256, 256] });
const screen = materials.unlit({ map: textures.fromPass(map) });
```

- The texture has the pass's size. It holds linear color after the exposure, so its `colorSpace` is `'linear'`. Its `format` is `'rgba16float'` where the device draws high dynamic range color, and `'rgba8unorm'` elsewhere.
- The image stands upright on a plane, with v = 0 at its bottom row. A reflection pass's texture on the HDR WebGPU path is the one exception: its rows start at the top, so read it with `reflection_uv`.
- It samples as no texture until the pass first draws, and keeps the last image while the pass is switched off.
- A pass that keeps two states (`history: true`) samples the state that its last run wrote. `texture.layer` gives that state's first layer, which a reader of the texture array names for the newest state.
- `texture.update` throws E1208: the pass alone gives its texels. `render.removePass` destroys the textures of the pass.
- A pass runs only while a texture shows it. [Render graph API](render.md) covers passes.

## Updating and destroying

`texture.update(source)` gives a texture new texels, which upload in their turn:

- An image may have another size, and the texture then takes that size. Images fill textures of one layer in `rgba8unorm`.
- Data must fit the texture's size and format.

Until the new texels are on the GPU, materials draw with their colors alone. The scene shows its background color in place of a background texture. For a texture that changes often, follow the source that changes: a canvas with `textures.fromCanvas`, whose refresh uploads only the rectangle that changed, or a video with `textures.fromVideo`, whose page sends one frame at a time. Each image update uploads a whole image.

`texture.destroy()` frees the texture's GPU memory. Materials that map it draw with their colors alone, and the scene shows its background color in place of a background texture. Later calls on the texture throw [E1101](../errors/E1101.md).

A texture's `width`, `height` and `depth` give its size, and `bytes` its GPU memory. Its `format`, `colorSpace` and `uvSet` say how it was made. The widest and tallest texture the device takes is `textures.maxSize`. The GPU memory of every texture array is `textures.memoryBytes`.

## Texture arrays

Textures of one size, one format and one number of mip levels share a 2D texture array on the GPU. Each texture takes one layer of the array. Materials whose maps are in one array share one bind group when they sample their maps the same way. The GPU then switches textures less often between draws.

An array holds at most 256 layers, the most that an iPad allows, and at most 128 MiB. When a size has more textures than an array holds, another array holds the rest.

A directional light map is one texture of two mip levels: its radiance at level 0 and its direction at level 1. Level 1 holds half the radiance's sides. The engine reads both through the one layer. The texture store keeps both levels, because the texels come from the loader's data rather than from a file that it can load again.

<details>
<summary>Technical details: how texture arrays grow and shrink</summary>

An array starts with room for a few textures, at most 8 MiB of them, and doubles its layers when it is full. The GPU copies the old array into the new one, so the textures that it holds keep their texels. For one frame the GPU holds both, so the cap of 128 MiB keeps that extra memory small. When under a quarter of an array's layers hold textures, the array shrinks, and its textures move to its lowest layers.

A texture from data with several layers has an array of its own, with exactly its layers. So does a texture in a compressed format, because WebGPU's compatibility mode cannot copy compressed texels into a larger array. A texture in `rgb9e5ufloat` has one too, because WebGL2 cannot copy that format. A texture of one layer moves to an array of its own when a shader takes it for a `texture_2d_array` declaration, because such a shader names the layer itself.

</details>

Textures of many different sizes need many arrays. Give the textures of a scene a few common sizes where you can, such as 512 x 512 and 1024 x 1024. An update with an image of another size moves the texture to the array of that size.

On WebGL2, one standard material samples its maps through at most six texture units. Maps in one array that sample the same way share one unit, and each compressed map takes a unit of its own. A glTF material needs more than six only when its seven maps all differ in size, format or sampling. Past six, the material draws without the maps that change its look least.

<details>
<summary>Technical details: which maps WebGL2 drops first</summary>

WebGL2 promises each shader stage only 16 textures, so on WebGL2 the maps of one standard material share at most six. A material whose color maps have one size and whose data maps have one size takes two units. Past six, a material draws without the maps that change its look least.

It drops its specular intensity map first, then its specular color map, then its light map. A material that lets light through keeps its transmission map in the specular intensity map's place and its thickness map in the specular color map's, so they drop in that same order.

</details>

A texture can be at most 4096 texels wide and tall, the most that every GPU path holds. On a WebGL2 device that allows less, the device's own limit applies: at least 2048 texels. `textures.maxSize` gives the limit.

An image file larger than the limit throws [E1412](../errors/E1412.md) from `assets.loadTexture`, before it decodes. In development builds, `textures.fromImageBitmap` throws [E1208](../errors/E1208.md) for a larger image. A KTX2 file larger than the limit throws [E1412](../errors/E1412.md) before it transcodes, and the message names the format and the limit. The engine never loads such a file at a smaller size. [textures.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures.rs) holds the arrays and their growth, and [budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs) the texture memory budget.

## From texels to GPU

The engine spreads uploads over frames, so loading many textures does not make one frame slow. Each frame uploads no more texel bytes than the upload budget, the `uploadBytesPerFrame` setting of the [quality preset](../concepts/quality-presets.md#the-settings-of-each-preset). After the setup and until the scene first settles, a slow frame uploads as much as frames at 60 a second would have, up to 16 MiB, while no more than 32 MiB waits for the GPU. Uploads start during the setup, once more texels wait than one budget holds, so engine memory need not hold every texture of the scene at once.

The first view's first maps upload first. Then each later [residency group](engine.md#residency-groups) follows, in the order that the scene named the groups. Inside a group, a texture's first map uploads before any full chain, then by `priority`, higher first, then in the order that the textures got their texels. A progressive texture's common case is its reduced chain first and its full chain later; a texture without progressive has one chain, at its first-map place.

Until its texels are on the GPU, a texture draws as if the material had no map. A material then shows its base color alone. `texture.uploaded` is true once its first map is on the GPU.

A page that reports the scene fully detailed waits for `engine.texturesResident`, which resolves once every full chain of the setup's loads is up. Its loading screen hides after that, so every progressive texture has swapped in. A scene with a later group waits for `engine.resident()` instead, which covers the first view's first maps alone, or `engine.resident(group, { full: true })` for a group's full chains.

When the engine memory is full, a frame can stop before it uploads the textures that wait. If that lasts for 10 seconds of the scene's time, `engine.texturesResident` rejects with [E1109](../errors/E1109.md). A page that waits for its maps then reports the stall. The engine keeps running, and the uploads finish when memory frees.

- `textures.pendingUploads` counts the textures that still wait, for a page that shows an upload phase.
- `createEngine`'s `onProgress` reports the counts without any code in the sketch. `texture-decode` counts the textures that decoded or failed, and `texture-upload` the first maps that the GPU holds. Both count against the textures that the group's loads started. Each report names its residency group in `group`, and each group counts its own loads.
- The upload stage also gives `texelBytesDone` out of `texelBytesTotal`, the full-level bytes that decoded. A full chain counts once it is up. `fraction` gives the group's share of done work from 0 to 1, and it never falls ([Report the start's progress](engine.md#report-the-starts-progress)).
- A texture stage also gives its rate (`perSecond`), its estimate (`etaSeconds`) and the item that it waits for (`current`). `current` gives the item's `address`, its `reason`, its wait in `seconds`, and `stalled`. `stalled` is true after that stage has made no progress for 30 seconds. A page then shows which item holds the load, rather than a bar that never moves. A group reports once a second while its work remains.
- The engine warns in the console when the page hears no texture report for 30 seconds while a group has work left. A slow texture still reports, so such a silence has another cause. In a development build the warning names it: the setup has not started, an item waits, GPU programs still build, or a thread may be blocked. The warning ignores a hidden document, where the browser gives the page no frames.

<details>
<summary>Technical details: how texels reach the GPU</summary>

An image decodes off the main thread into an `ImageBitmap`, and then moves to the thread that draws without a copy. In the default pipelined mode, that thread is the render worker. Data goes into the engine's memory, which that thread reads.

A large texture goes up in bands of rows, one band per frame. The engine frees its copy of data once the upload is done. Texels from a KTX2 file go into the engine's memory as data does. They go up in bands of rows of blocks, each mip level in turn. A 4096 x 4096 texture takes several frames to upload, because each frame takes only its share of the upload budget.

A progressive data texture keeps its copy in engine memory until the full chain is up, because the kept levels read past the held ones and the full chain reads the whole copy. The hidden full texture uploads a frame after the first map lands, so the drawn frame after the first map shows the reduced chain. The swap frees the copy, unless the device keeps a recovery copy for a new GPU device.

</details>

## GPU memory

A texture takes the GPU memory of its layers, with every mip level.

| Format | Bytes per texel |
| --- | --- |
| `rgba8unorm` | 4 |
| `rgba16float` | 8 |
| `rgb9e5ufloat` | 4 |
| Compressed | 1 |
| `etc2-rgb8unorm` | 0.5 |

The mip levels add a third to the image: a texture of 1024 x 1024 texels, at 4 bytes each, takes about 5.3 MiB. The same texture from a KTX2 file then takes about 1.3 MiB or 0.7 MiB. A 4096 x 4096 texture takes sixteen times as much. It takes about 85.3 MiB at 4 bytes a texel, or about 21.3 MiB compressed with BC7 or UASTC.

Each texture's `decodedBytes` estimates the GPU bytes of all its levels. It takes the level count from its format, size and file. `textures.decodedBytes` adds those estimates up. `bytes` is the allocation that the GPU holds, and the two are equal when the budget dropped no level.

The asset tool's report gives the cost of each texture that it writes. An array also holds its free layers. The count in `textures.memoryBytes` holds them too. It also holds an array's old GPU texture after the array grows or shrinks, until the next frame frees it.

The asset tool counts texture bytes with the engine's own rules, which the package exports as `@null3d/engine/texture-memory`. They give the GPU format of a KTX2 file on each device, and a texture's bytes with its levels. [`assets budget`](../cli/null3d.md#assets-budget) counts a whole scene's textures with them.

On the page, `engine.measure()` gives the same counts as `textures`: the bytes that textures use, the bytes that they hold with the free layers, and the budget. It splits the used bytes into 2D maps, cube textures and 3D textures ([Texture memory](stats.md#texture-memory)).

The quality preset's texture memory budget, `textureMemoryMiB`, caps the GPU memory of every texture. Ultra has none on desktops. Past it, the engine drops the largest mip levels of textures from files, and loads them again when room returns. Each texture's `droppedLevels` gives the levels that it lost, from 0 to 3. A progressive texture's held-back levels are not a drop: `heldBackLevels` gives them, and the budget neither counts nor restores them. Its `width` and `height` keep its own size, and its `bytes` give the memory that it takes now. [Quality presets](../concepts/quality-presets.md#texture-memory) explains the order of the drops.

## Both GPU paths

WebGPU and WebGL2 store, upload and sample textures the same way, and make the same mip levels. They draw the same images. A compressed format needs its WebGPU feature or its WebGL2 extension, which the engine asks for by name: `WEBGL_compressed_texture_astc`, `EXT_texture_compression_bptc` and `WEBGL_compressed_texture_etc`.

## When the browser takes the GPU away

When the browser takes the GPU away, the engine starts a new device and uploads the texels that it still holds. A texture from a file loads its file again. So do a light map, a light probe grid, an environment map, a cube map and a color grading table. A star map comes back too. When a file does not load, the engine tries again a few times with longer waits, and once more after the next loss. On a phone or a tablet the engine also keeps its copy of an image or of data after their upload, so the texture draws with its map again.

The `keepTextureCopies` option of `createEngine` turns that on or off on any device ([Page API](engine.md#options)). Keeping the copies costs about one more copy of each image in memory. Where the engine keeps no copy, a texture whose texels it released draws without its map until the texture gets an update. A texture from `textures.fromData` avoids that with a `remake` function, which the engine calls for its texels on the new device. A texture from `textures.fromCanvas` reads its whole canvas again by itself. Make the canvas's context with `willReadFrequently: true`, as above, so that the browser keeps the pixels in main memory: a canvas on the GPU can lose them with the device. The textures that the null3D packages draw in code, such as the spray of a waterfall, all come back in that way. The setup releases texels too, as its uploads go to the GPU.

## Related pages

- [Assets](assets.md): loading texture files, KTX2 files and environment maps.
- [Materials](materials.md): the texture maps of a material, and their slots.
- [Video textures](../guides/video-textures.md): the page side of a video, its upload budget and a paused video.
- [Render graph API](render.md): the textures that a scene pass draws into.
- [The cookbook](../cookbook/index.md#screens-in-the-world): a recipe that refreshes an `OffscreenCanvas` texture.

## API reference

[The API reference](reference/textures.md) lists every export of this page with its type and description. The engine's doc comments make it.
