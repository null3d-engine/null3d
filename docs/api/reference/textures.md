---
id: api/reference/textures
title: "Textures: API reference"
generated: true
summary: "Every export of the Textures API, from the engine's doc comments."
---

# Textures: API reference

> [Textures](../textures.md) explains these exports. The engine's doc comments make this page.

## `CanvasRect`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `CanvasRect`.

A rectangle of a canvas: the column and row of its top-left texel, counted from the canvas's top-left corner, and how many texels it spans.

| Member | Description |
| --- | --- |
| `x: number` | The left column of the rectangle, from 0 to the canvas's width less one. |
| `y: number` | The top row of the rectangle, from 0 to the canvas's height less one. |
| `width: number` | Texels across, at least 1 and at most the canvas's width less `x`. |
| `height: number` | Texels down, at least 1 and at most the canvas's height less `y`. |

## `CanvasTextureOptions`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `CanvasTextureOptions`, which extends `TextureOptions`.

What `textures.fromCanvas` takes: the options of every texture, and how often the engine reads the canvas.

| Member | Description |
| --- | --- |
| `refreshHz?: number` | The most times per second that `texture.refresh` reads the canvas. A refresh that comes sooner does not read it: the next refresh covers its rectangle too. The default is 0, which reads the canvas at every call. |

## `CompressedTextureFormat`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type CompressedTextureFormat =
	| 'astc-4x4-unorm'
	| 'bc6h-rgb-ufloat'
	| 'bc7-rgba-unorm'
	| 'etc2-rgb8unorm'
	| 'etc2-rgba8unorm';
```

A compressed format, which stores blocks of 4 x 4 texels in a quarter or an eighth of the GPU memory of `rgba8unorm`. A texture from a KTX2 file takes the one that the device supports: `astc-4x4-unorm`, `bc7-rgba-unorm`, `etc2-rgb8unorm` without alpha or `etc2-rgba8unorm` with it. A KTX2 file of high dynamic range data becomes `bc6h-rgb-ufloat`, which holds three half floats per texel and no alpha, where the device has BC formats. The names are WebGPU's, and a texture's `colorSpace` says whether sampling decodes sRGB.

## `ProgressiveOptions`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `ProgressiveOptions`.

How a texture's first map uploads before its full chain, so the first frame draws reduced detail.

| Member | Description |
| --- | --- |
| `progressive?: boolean` | True to upload a chain without its largest levels first, and the full chain behind it: the first frame draws the reduced detail, and `engine.resident(group, { full: true })` resolves once every full chain is up. The default is false. It acts on textures loaded from a file, through `assets.loadTexture` and `assets.loadGltf`, and a KTX2 file's data counts as a file. `textures.fromData` brings one level, and `textures.fromImageBitmap`, `fromCanvas` and `fromVideo` make one whole image or follow a live source: there it uploads whole, and the option does nothing. A texture of one mip level, or an image with `mipmaps: false`, holds back nothing. |
| `holdBackLevels?: number` | The largest mip levels that the first map leaves out: a whole number from 1 to 3, or 1 by default. `2` holds back levels 0 and 1, so the first map is a quarter of the size each way. A small texture holds back what it can. Throws E1208 for a value out of range, and for this option without `progressive: true`. |

## `Texture`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Class `Texture`.

A texture: an image or data on the GPU, which materials sample. Its texels upload in the frames after the call that makes it, a band of rows per frame. A material draws with its color alone until they are on the GPU.

| Member | Description |
| --- | --- |
| `readonly depth: number` | Layers: 1, or more for a texture from data with a depth or a KTX2 file of layers. |
| `readonly format: TextureFormat \| CompressedTextureFormat \| EnvironmentFormat` | How the texture stores its texels on the GPU. A texture from a KTX2 file has the compressed format that the device supports, or `rgba8unorm` where it supports none. |
| `readonly colorSpace: TextureColorSpace` | Whether sampling turns the texels from sRGB into linear values, or reads them as they are. |
| `readonly uvSet: 0 \| 1` | The set of texture coordinates that materials read the texture at. |
| `readonly width: number` | Texels in each row. An update with an image of another size changes it. |
| `readonly height: number` | Rows in each layer. An update with an image of another size changes it. |
| `readonly bytes: number` | The GPU bytes of the texture: its layers, with every mip level that the GPU holds. A texture whose largest levels the memory budget dropped takes less. |
| `readonly decodedBytes: number` | The GPU bytes that the texture's texels take when the GPU holds every level, which the engine estimates from its format, size and levels. The memory budget may drop the largest levels, so `bytes` can be less. For a texture with no drops, the two are equal. |
| `readonly droppedLevels: number` | The largest mip levels that the GPU does not hold, which the texture memory budget dropped: 0 to 3. A progressive texture's held-back levels are not these: `heldBackLevels` gives them. `width` and `height` stay the texture's own size. |
| `readonly heldBackLevels: number` | The largest mip levels that a progressive first map leaves out: 0 to 3. The full chain's swap brings them back, so this is 0 once it is up, and on a texture that is not progressive. `width` and `height` stay the texture's own size. |
| `readonly uploaded: boolean` | True once the texture's texels are on the GPU, so its materials sample it. False while they wait their turn within the frame upload budget, which a large texture may take several frames to pass. A page that shows progress reads this as its upload phase. |
| `readonly layer: number` | The array layer that a map of the texture samples now. A pass that keeps two states samples the state that its last run wrote, so this is that state's first layer; another texture gives 0. A reader that names layers of a texture array reads this layer for the newest state. |
| `update(source: ImageBitmap \| TextureDataArray): void` | Gives the texture new texels, which upload in their turn. An image may have another size, and the texture then takes that size; the image moves to the thread that draws, so this thread can use it no more. Data must fit the texture's size and format. Until the new texels are on the GPU, materials draw with their colors alone. A texture from a KTX2 file takes no updates, and throws E1208: load the file again. A texture that several models share, because each names its image file, throws E1208 too. A model's texture that it holds alone takes the update and leaves the share, so a later load of the file makes the file's texture again. |
| `refresh(rect?: CanvasRect): boolean` | Reads the canvas again and gives the texture its pixels, in the rectangle `rect` or in the whole canvas. Only the rectangle uploads, in the texture's turn and within the frame's upload budget, and the rest of the texture keeps its texels. The last row of the canvas is the texture's first, so the canvas stands upright on a plane as on a page. A refresh that comes within the texture's `refreshHz` reads nothing: the next one covers its rectangle too. Returns true when it read the canvas, and false when the refresh rate skipped it or a read before it still waits to upload. In development builds, throws E1208 for a rectangle outside the canvas. Throws E1208 for a texture that does not follow a canvas, and E1101 after `destroy`. |
| `destroy(): void` | Frees the texture's GPU memory. Materials that map it draw with their colors alone. Calls on the texture after this throw E1101. |

## `TextureColorSpace`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureColorSpace = 'srgb' | 'linear';
```

`srgb` for colors, which sampling turns into linear values, or `linear` for data such as normals, roughness and metalness, which sampling reads as they are.

## `TextureData`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `TextureData`, which extends `TextureOptions`.

A texture's size and texels for `textures.fromData`, with its options.

| Member | Description |
| --- | --- |
| `width: number` | Texels in each row, from 1 up to `textures.maxSize`. |
| `height: number` | Rows in each layer, from 1 up to `textures.maxSize`. |
| `depth?: number` | Layers, from 1 to 256. The default is 1. |
| `format?: TextureFormat` | The default is `rgba8unorm`. |
| `sourceFormat?: TextureSourceFormat` | The numbers in each texel of `data`: `'rgba8'`, the default, or `'rgb8'`, which needs a `Uint8Array` or a `Uint8ClampedArray` and gives every texel an alpha of 255. An `rgb8` source takes no `rgba16float` texture. |
| `flipY?: boolean` | True to read the rows of `data` from the top down, so its first row is the top of a plane. The default is false, which puts the first row at v = 0. The engine turns the rows over as it writes them into engine memory. |
| `data: TextureDataArray` | Four numbers per texel, from the first row to the last, layer after layer, or three for an `rgb8` source. The first row is at v = 0 unless `flipY` is true. A plane whose texture coordinates count v upward from its bottom shows that row at the bottom; a glTF mesh counts v from the top of its image, so it reads that row at the top. |
| `remake?: () => TextureDataArray` | Makes the texels again, in the size, format and row order of `data`. The engine calls it once after the browser takes the GPU away, before the first frame on the new device, and only where it kept no copy of the texels. Without it, such a texture draws without its map until `texture.update` gives it texels. Return the texels that the texture should hold at that time, and read no large arrays of your own, which would stay in memory for it. The first frame after the loss waits for the function, so a slow one delays the picture. When it throws, or returns data that does not fit the texture, `onSketchError` receives E1208, and the texture draws without its map. |

## `TextureDataArray`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureDataArray = Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array;
```

Texel data: bytes for `rgba8unorm`, and for `rgba16float` either half floats as 16-bit words or 32-bit floats, which the engine turns into half floats. A 32-bit float outside the half float range of -65,504 to 65,504 takes the nearer end of it, because an infinite texel would draw black.

## `TextureFilter`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureFilter = 'linear' | 'nearest';
```

How texels are read between their centers and between mip levels: blended (`linear`), or the nearest one (`nearest`), which keeps pixel art sharp.

## `TextureFormat`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureFormat = 'rgba8unorm' | 'rgba16float';
```

How a texture stores its texels on the GPU: `rgba8unorm`, four 8-bit channels, or `rgba16float`, four 16-bit floats for values outside 0 to 1.

## `TextureOptions`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `TextureOptions`, which extends `UploadOrderOptions`, `ProgressiveOptions`.

How a texture stores and samples its texels. Every call that makes a texture takes them.

| Member | Description |
| --- | --- |
| `colorSpace?: TextureColorSpace` | `srgb` for color maps, such as a base color, and `linear` for data maps, such as normal, roughness, metalness and occlusion maps. The default is `srgb` for images and `linear` for data. |
| `wrap?: TextureWrap \| readonly [TextureWrap, TextureWrap]` | Along u, then v, or one value for both. The default is `clamp`. |
| `filter?: TextureFilter` | The filter of magnified and minified texels and between mip levels. The default is `linear`. |
| `mipmaps?: boolean` | True to make mip levels on the GPU after each upload, so the texture does not shimmer where it covers few pixels. The default is true for images and false for data. `rgba16float` textures have no mip levels. |
| `anisotropy?: number` | Samples along the direction of steepest change, a whole number from 1 to 16, which keeps a texture sharp on a surface seen at a slant. The quality preset caps it, and a `nearest` filter turns it off. The default is 1, which is off. |
| `uvSet?: 0 \| 1` | The set of texture coordinates that materials read the texture at: 0 for the first, 1 for the second. The default is 0. |
| `group?: string` | The residency group that the texture belongs to, a name of your choice. The first frame waits only for the textures of `'first-view'`, the default. A later group's textures upload after those of each group that the scene named before it, and `engine.resident(group)` resolves once they are on the GPU. A scene names at most 30 groups, the first view among them. Throws E1226 for a name that is not a non-empty string, and for a 31st group. |

## `Textures`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Class `Textures`.

Makes textures from decoded images and from data, and reads what the GPU holds. A sketch finds it as `ctx.textures`. `ctx.assets.loadTexture` loads and decodes image files into textures.

| Member | Description |
| --- | --- |
| `fromPass(pass: RenderPass): Texture` | The texture that a render pass draws into, which materials and sprites take as a map. It holds linear color, after the exposure and before the tone curve: high dynamic range color where the device draws it. The image stands upright on a plane, with v = 0 at its bottom row. A reflection pass's texture on the HDR WebGPU path is the one exception: its rows start at the top, so read it with `reflection_uv`. It samples as no texture until the pass first draws, and keeps the last image while the pass is switched off. `render.removePass` destroys it. Throws E1101 for a pass that was removed. |
| `fromImageBitmap(image: ImageBitmap, options: TextureOptions = {}): Texture` | A texture from a decoded image. The image's first row goes to v = 0, the bottom of a plane. Decode images with `imageOrientation: 'flipY'`, as `assets.loadImageBitmap` does by default, so that they stand upright on a plane. The image moves to the thread that draws, so this thread can use it no more. In development builds, throws E1208 for an image without pixels, one larger than `maxSize`, and options the engine does not know. |
| `fromCanvas(canvas: OffscreenCanvas \| HTMLCanvasElement, options: CanvasTextureOptions = {}): Texture` | A texture that follows a canvas, such as the `OffscreenCanvas` that the sketch draws a score, a map or a video frame on. The canvas's last row goes to v = 0, the bottom of a plane, so the canvas stands upright on a plane as on a page. Its texels upload as any image's do. `texture.refresh` then gives the texture the canvas's new pixels, and only those of the rectangle that changed. Throws E1208 for a canvas without a 2D context, or with no pixels. Call `getContext('2d', { willReadFrequently: true })` on the canvas, so the browser keeps its pixels where the engine reads them. |
| `fromVideo(name: string, options: TextureOptions = {}): Texture` | A texture that follows a video on the page, which `engine.registerVideo` registered under `name`. The page sends the image of each frame that the video presents, and the texture uploads the newest one in its turn, within the frame's upload budget. A paused video presents no frames, so its texture costs nothing then. The image stands upright on a plane, with v = 0 at its bottom row, as an image that `textures.fromImageBitmap` takes, and the first frame gives the texture its size. Until a frame is on the GPU, materials draw with their colors alone. Call this once for each video, and `texture.destroy` to stop the page's frames. Throws E1208 for a name that is not a string with at least one character, or that another texture follows. |
| `fromData(texture: TextureData): Texture` | A texture from data: four numbers per texel, or three for an `rgb8` source, in rows from v = 0 unless `flipY` is true, layer after layer. A texture of several layers is a texture array of its own. Throws E1208 in every build when the data holds the wrong number of values for the size and format. In development builds, also throws E1208 for data of the wrong type, and for options the engine does not know. |
| `readonly decodedBytes: number` | The GPU bytes that textures from images, data and files take when the GPU holds every level, which the engine estimates from each texture's format, size and levels. The memory budget may drop levels, so `memoryBytes` can be less. A texture's own `decodedBytes` gives its share. |
| `readonly memoryBytes: number` | The GPU bytes that every texture holds, with the free layers of their texture arrays. It counts what the GPU holds already, so it grows as uploads finish. |
| `readonly maxSize: number` | The widest and tallest texture this device takes: 4096 texels, or less on a WebGL2 device that allows less. |
| `readonly pendingUploads: number` | The textures whose texels still wait to upload. A load finishes when its texels reach engine memory; the GPU takes them over the frames that follow, within the upload budget. A page that shows progress reads this as its upload phase. |

## `TextureSourceFormat`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureSourceFormat = 'rgb8' | 'rgba8';
```

The numbers in each texel of `textures.fromData`'s data: four, red, green, blue and alpha, or three, red, green and blue, which the engine gives an alpha of 255.

## `TextureWrap`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

```ts
type TextureWrap = 'clamp' | 'repeat' | 'mirror';
```

What texture coordinates outside 0 to 1 read. `clamp` reads the texel at the edge, `repeat` repeats the texture, and `mirror` repeats it with every other copy mirrored.

## `UploadOrderOptions`

Source: [packages/engine/src/scene/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

Interface `UploadOrderOptions`.

The order that a load's textures take among their residency group's own. A higher priority uploads earlier, before lower-priority textures of the same group and stage.

| Member | Description |
| --- | --- |
| `priority?: number` | A whole number from -128 to 127, higher first. The default is 0. The queue keeps the first view's first maps before later groups and full chains whatever the priority; among the textures that share a group and stage, it orders by this number. Throws E1208 for a value out of range. |
