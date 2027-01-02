---
id: api/reference/assets
title: "Assets: API reference"
generated: true
summary: "Every export of the Assets API, from the engine's doc comments."
---

# Assets: API reference

> [Assets](../assets.md) explains these exports. The engine's doc comments make this page.

## `Assets`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Class `Assets`.

Loads files, and textures from image files. Every call runs outside the sketch's frames, so a frame never waits for a download or a decode. A sketch finds it as `ctx.assets`. Addresses resolve against the page's address.

| Member | Description |
| --- | --- |
| `loadTexture(url: string \| URL, options: LoadTextureOptions = {}): Promise<Texture>` | Downloads an image file or a KTX2 file, decodes it off the sketch's frames, and makes a texture from it. The browser decodes PNG, JPEG, WebP and AVIF files. A KTX2 file of ETC1S or UASTC data becomes the compressed format that the device supports, with the file's mip levels, and UASTC HDR data becomes BC6H or shared-exponent floats. The first KTX2 file loads the transcoder. The engine keeps the transcoded texels in its cache of derived data, so a later load of a file with the same bytes, on this visit or a later one, skips the transcoder. Throws E1411 when the file does not download, E1413 when a server of another origin does not allow the page to read it, E1412 when the file does not decode or passes a limit of the engine's (a KTX2 file larger than the device's textures, before it transcodes), E1406 when the transcoder does not load, and E1208 for options the engine does not know. |
| `registerGltfExtension(handler: GltfExtensionHandler): () => void` | Registers a handler for glTF extensions that an add-on reads. A file that carries one of the handler's extensions hands each primitive that holds one to the handler, and draws the parts that it returns. A file that requires such an extension loads with the handler and fails with E1417 without it. Register the handler before the first load that needs it. Returns a function that unregisters it. Throws E1213 for a handler without a list of extension names or a `load` function, and for one that reads an extension which another handler reads. |
| `loadGltf(url: string \| URL, options: LoadGltfOptions = {}): Promise<Prefab>` | Downloads a glTF 2.0 model, a `.glb` file or a `.gltf` file with the files it names, and makes a prefab of it: its meshes, materials, textures, lights and nodes, made once, which `scene.instantiate` copies. A worker parses the file off the sketch's frames, and the first call downloads the loader and its worker. The first file with meshopt compression also downloads the meshopt decoder. The loads count for `onProgress`, the files the model names too, and they take files that `preload` downloaded. Throws E1208 for an option's value, E1411 when a file does not download, E1413 when a server of another origin does not allow the page to read it, E1416 for a file that is not a glTF model the engine reads or that passes a limit on what one file may decode to, E1417 for a file that requires an extension the engine does not read, E1412 when an image does not decode, E1109 when a mesh does not fit engine memory, and E1406 when the loader or the meshopt decoder does not download. `options.rewriteUrl` checks the addresses that the file names. |
| `loadImageBitmap(url: string \| URL, options: LoadImageOptions = {}): Promise<ImageBitmap>` | Downloads an image file and decodes it into an `ImageBitmap`, off the sketch's frames. By default it decodes as `loadTexture` does, so `textures.fromImageBitmap` makes the same texture. Throws E1411, E1412 or E1413 as `loadTexture` does. |
| `loadCubemap(urls: readonly (string \| URL)[], options: LoadGroupOptions = {}): Promise<Cubemap>` | Downloads six images and makes a `Cubemap` from them, a sky box for `scene.setBackground`: the faces toward +X, -X, +Y, -Y, +Z and -Z, in that order, each square and of one size, at most 2,048 pixels a side. The engine reads the faces as seen from inside the cube, mirrored across x, so a common six-image sky box shows the right way round. The images decode off the sketch's frames and upload in the frames after the call. A cube map does not light the scene: for light, and for a background that blurs, make an environment with `bunx @null3d/cli assets env`. Throws E1411, E1412 or E1413 as `loadTexture` does, E1412 also when the faces are not square or not of one size, and E1208 when `urls` does not hold six addresses. |
| `loadLut(url: string \| URL, options: LoadGroupOptions = {}): Promise<Lut>` | Downloads a color grading table in a `.cube` or a `.3dl` file and makes a `Lut` from it, for `post.set({ lut })`. It reads tables of 2 to 256 texels a side. A `.cube` file's domain and title come along; a `.3dl` file's values are whole numbers of the depth that its largest value or its `Mesh` line gives. The first table loads the readers. Throws E1411 or E1413 as `loadTexture` does, E1412 when the file holds no table that the engine reads, and E1406 when the readers do not load. |
| `lutFromData(table: LutData): Promise<Lut>` | Makes a color grading table from numbers, for `post.set({ lut })`. It takes the numbers in the order of a `.cube` file: three or four per texel, red changing fastest. A file and its numbers make the same table. The first table loads the code that makes it, as `loadLut` does. Throws E1208 when the size is not a whole number from 2 to 256, when `data` does not hold three or four numbers per texel, or holds a number that is not finite, and when a domain is not three numbers whose maximum is above its minimum. Throws E1406 when the code does not load. |
| `starMapFromData(stars: Float32Array \| Float64Array \| readonly number[], options: StarMapOptions = {}): Promise<StarMap>` | Makes a map of the real stars for the physical sky, for `scene.setBackground({ atmosphere: { starMap } })`. It takes four numbers for each star: its right ascension and its declination in degrees, its magnitude, and the temperature of its color in kelvins, such as 9,900 for Sirius and 3,500 for Betelgeuse. Stars fainter than magnitude 6.5, which no eye sees, stay out. Stars closer than about a degree may move apart by as much, or shine as one. `options.glow` is a picture of the whole sky without its stars, such as the Milky Way. The first map loads the code that makes it. Throws E1208 for a list with no star, for a length that is not a multiple of four, for a glow whose data does not fill its size, and for a number that is not finite or a temperature that is not above 0. Throws E1406 when the code does not load. |
| `loadEnvironment(url: string \| URL, options: LoadGroupOptions = {}): Promise<Environment>` | Downloads an environment and makes an `Environment` from it, for `scene.setEnvironment`. It takes a KTX2 file that `bunx @null3d/cli assets env` made, the fast path, or an HDR file: a Radiance file (`.hdr`) or an OpenEXR file (`.exr`) of an equirectangular panorama. A KTX2 map's cube texture uploads in the frames after the call, and the scene draws without the environment until it is on the GPU. A worker reads an HDR file, off the sketch's frames. The GPU then filters it for each roughness, with the asset tool's filter, in the next frame, before that frame draws: call it while the scene loads, since a call during play makes one long frame. An HDR file always makes faces of 256 texels; for a sharper map, make a KTX2 file with `bunx @null3d/cli assets env --size`. Light brighter than a 16-bit float keeps its share of the rough reflections and the diffuse light, and the sharpest level stops at 65,408, as in the tool's files. The first file of each kind loads its reader. Throws E1411 or E1413 as `loadTexture` does, E1412 when the file is not one that the engine reads, and E1406 when a reader does not load. |
| `environmentFromData(image: EnvironmentData): Promise<Environment>` | Makes an `Environment` from light that your code computes, such as a sky of your own, for `scene.setEnvironment`. It takes an equirectangular image of linear light, laid out as an HDR file holds one, and a file and its pixels make the same environment. A worker reads the pixels, off the sketch's frames, and the GPU filters them as it filters an HDR file for `loadEnvironment`: the map has faces of 256 texels, light brighter than a 16-bit float keeps its share of the rough reflections and the diffuse light, and the next frame makes the whole map before it draws. Call it while the scene loads, since a call during play makes one long frame. It counts as a load of the group `'first-view'`, so the page's loading signals wait for it. The call copies the numbers once, and the copy moves to the worker. Your array stays yours: leave its numbers as they are until the promise resolves, then use it again. Each call makes a new environment, so destroy the one that it replaces. The first call loads the code that `loadEnvironment` loads for an HDR file. Throws E1208 when a side is not a whole number from 1 to 16,384, and when `data` is not a `Float32Array` of three or four numbers per pixel. Throws E1406 when the code does not load, and E1420 when the engine stops first. |
| `builtinEnvironment(name: BuiltinEnvironmentName): Promise<Environment>` | Makes a built-in environment: `room`, a white room with boxes and glowing panels, for soft, neutral light with no file of your own. No file downloads: the GPU draws the room into its cube map and filters it for each roughness. It resolves once the code and the shaders that make the map are ready. The next frame then makes the whole map before it draws, so the first frame with the environment already has its light. That frame takes longer, by the map's GPU time: call it while the scene loads, since a call during play makes one long frame. The first one loads the code and the shaders that make it, 18 to 19 KB after Brotli. When the engine starts with volumetric clouds, as at High and Ultra or with the `cloudSteps` option, the shaders of the sky's clouds come too: about 28 KB on WebGPU and 29 KB on WebGL2. Throws E1213 for a name that no built-in environment has, and E1406 when its code does not download. |
| `skyEnvironment(): Promise<Environment>` | Makes an environment of the scene's sky, the sky that `scene.setBackground({ sky })` draws. Light it with `scene.setEnvironment`. The map follows the sky: when the sketch moves the sun or changes the air or the clouds, the map refreshes over the next frames, and no call is needed. Until the scene's first sky background, it shows the sky's defaults. The map leaves out the sun's disc: the scene's directional light gives the sun's own light. The GPU draws the sky into the map and filters it for each roughness, and the CPU works out its diffuse light. It resolves once the code and the shaders that make the map are ready, and the next frame makes the whole map before it draws. The first call loads the code and the shaders that make environments, 18 to 19 KB after Brotli. When the engine starts with volumetric clouds, as at High and Ultra or with the `cloudSteps` option, the shaders of the sky's clouds come too: about 28 KB on WebGPU and 29 KB on WebGL2. Throws E1406 when that code does not download. |
| `loadLightProbeGrid(url: string \| URL, options: LoadGroupOptions = {}): Promise<LightProbeGridOptions>` | Downloads a probe grid that a tool outside the engine baked, in the [baked light file](../../guides/baked-light-data.md) format, and makes the texture and the placement that `scene.setLightProbeGrid` takes. The grid's coefficients are the four RGB values of L1 spherical harmonics per probe, in the shader's order. The first grid loads the reader, about 5.3 KB after Brotli. Throws E1411 or E1413 as `loadTexture` does, E1434 when the file is not a probe grid that this engine reads, and E1406 when the reader does not load. |
| `loadLightMap(url: string \| URL, options: LoadLightMapOptions = {}): Promise<LightMapData>` | Downloads a light map that a tool outside the engine baked, in the [baked light file](../../guides/baked-light-data.md) format. A light map is version 2: a small metadata file, which names a radiance payload and, for a directional map, a direction payload in binary files beside it. The parts download together through the asset loader, so each one counts in `onProgress`. The call gives the radiance as a texture for a material's `lightMap`, and the light's direction in that texture's second mip level at half the radiance's sides. `directionTexture` is that texture, for the same material's `lightMapDirection`; a 1 x 1 map, which has no second level, gives a texture of its own instead. An `rgb8` map loads as an 8-bit sRGB texture whatever its `scale`. A material that takes it as `lightMap` multiplies its `lightMapIntensity` by the scale where it samples the map. An `rgba16float` map stores its values times the scale. The texture reads the set of coordinates that `uvSet` names, which is the first set, 0, unless the options set 1. Each lit island extends into the unlit space by the ring that `padding` gives, 8 texels unless the options set another number, in memory alone. The first light map loads the reader, about 5.3 KB after Brotli, and the first load that checks its payloads loads the checks, about 2.3 KB more. Throws E1411 or E1413 as `loadTexture` does, E1434 when a file is not a light map that this engine reads or when `directionCheck: 'error'` refuses its direction, and E1406 when the reader or the checks do not load. The result keeps the metadata file's JSON with every member that the engine does not read, and lists the warnings that the load raised. Every build raises W1444 for a map whose metadata sets `proofOnly: true`, and W1445 for a map whose levels would pass the memory maximum, or the texture memory budget with the textures that the budget cannot shrink. A development build, or a load with `report: true`, also raises W1440 for zero radiance texels, and W1441 and W1442 for direction faults. |
| `lightProbeGridFile(grid: LightProbeGridData): Promise<Uint8Array>` | Makes the file of a probe grid that `bakeProbes` made, in the [baked light file](../../guides/baked-light-data.md) format, as bytes to save or send. The file holds the same values that `loadLightProbeGrid` reads, so a bake in the browser and a bake in another tool give one format. The first call loads the writer, about 5.3 KB after Brotli. Throws E1108 when the grid's coefficients do not hold 12 numbers for each probe in its counts, or its masks do not hold the numbers that each probe needs, and E1406 when the writer does not load. |
| `loadJson<T = unknown>(url: string \| URL): Promise<T>` | Downloads a JSON file and parses it. Throws E1411 or E1413 as `loadTexture` does, and E1412 when the file is not valid JSON. A file of several megabytes stalls the thread that runs the sketch while it downloads and parses, and on a page that runs the sketch on its main thread, it stalls the page too. Put large data in binary files beside a small metadata file, and load each part with `loadBinary`, as the baked light format does. In development builds, a response above 1 MiB prints a warning that names the file and this pattern. |
| `loadBinary(url: string \| URL): Promise<ArrayBuffer>` | Downloads a file as bytes. Throws E1411 or E1413 as `loadTexture` does. |
| `cache(name: string, version: string \| number): DerivedCache` | A namespace of the cache of derived data: bytes that a sketch or an add-on makes from its inputs, kept in the browser's storage across visits, such as a generated terrain or grown plants. `name` names the producer, such as an add-on's package name. `version` is the version of the bytes it makes: the first call with a new version deletes the entries of the others. Key each entry by every input that the bytes depend on, such as a hash of their content. The calls never reject, and answer no entry when the cache is off or the storage fails, so the caller makes its data again. The same name and version give the same namespace. The namespace comes from the store that `defineSketch`'s `cache` option names, or from the engine's own store when it names none. |
| `preload(urls: readonly (string \| URL)[]): Promise<void>` | Downloads files ahead of their loads, all at once, and resolves when every one has arrived. The next load of each address takes its file from memory. Pair it with `onProgress` for a loading screen. For the files that the setup loads, name them in `defineSketch`'s `downloads` option instead, which starts them sooner. Throws the error of the first file that fails, as `loadBinary` does, and the next load of that file downloads it again. |
| `onProgress(handler: ProgressHandler): () => void` | Calls `handler` as a download's bytes arrive and when one finishes or fails, with the bytes downloaded so far, the bytes expected so far and the address whose bytes moved, as `ProgressHandler` describes. The files of `defineSketch`'s `downloads` option count too, from before the setup adds the handler. Loads that take a file that `preload` or that option downloaded report no further. Returns a function that removes the handler. |

## `BuiltinEnvironmentName`

Source: [packages/engine/src/scene/environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts).

```ts
type BuiltinEnvironmentName = 'room';
```

The names of the built-in environments that `assets.builtinEnvironment` loads. `room` is a white room with six boxes and glowing panels, lit by one point light. It is slightly blurred, and gives soft, neutral light.

## `CacheStore`

Source: [packages/engine/src/scene/derived-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/derived-cache.ts).

Interface `CacheStore`.

A store of the cache of derived data. The engine uses one for its own data, such as transcoded KTX2 textures, and `assets.cache` gives a sketch a namespace of it. Pass one as `defineSketch`'s `cache` option to keep that data in a place of your own, or `false` to keep none.

A store answers with a namespace per producer and version. Its calls never reject: a miss, a failed read and a refused write all mean no entry, and the caller makes its data again. A store that keeps entries across visits must check each entry on read and cap how much it keeps, as the engine's stores do.

| Member | Description |
| --- | --- |
| `namespace(name: string, version: string): DerivedCache` | The namespace `name` at `version`. A namespace that the store already gave for the same name and version comes back, and another version deletes the entries of the others. |
| `clear(): Promise<void>` | Deletes every entry that the store keeps. |

## `Cubemap`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Class `Cubemap`.

A cube map of six images, which `assets.loadCubemap` loads, for a sky box behind every object: `scene.setBackground(cubemap)`. The engine reads the faces as seen from inside the cube, mirrored across x. It does not light the scene: light comes from an environment.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width of each face, in texels. |
| `readonly bytes: number` | The GPU bytes of its faces. |
| `destroy(): void` | Frees the faces' GPU memory. If `scene.setBackground` named the cube map last, the view shows the background color from then on. Passing it to `scene.setBackground` afterwards, or destroying it again, throws E1101. |

## `DerivedCache`

Source: [packages/engine/src/scene/derived-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/derived-cache.ts).

Interface `DerivedCache`.

A namespace of the cache of derived data, which `assets.cache` gives: bytes by key, kept in the browser's storage across visits. Keys name the inputs that the bytes were made from, such as a hash of a file's content, so an entry never goes stale. The calls never reject: a miss, a failed read, a refused write, a full disk or a page with the cache off all mean no entry, and the caller makes its data again.

| Member | Description |
| --- | --- |
| `readonly name: string` | The producer's name, such as an add-on's package name. |
| `readonly version: string` | The version of the bytes that the producer makes. Another version starts empty. |
| `get(key: string): Promise<Uint8Array \| undefined>` | The bytes kept under a key, after a check that they are whole, or undefined. |
| `put(key: string, bytes: Uint8Array): Promise<void>` | Keeps bytes under a key. The write starts after the call returns, so it never delays the caller, and the promise resolves when it ends or is dropped. The cache reads the bytes when it writes them, so leave them unchanged until then. |

## `Environment`

Source: [packages/engine/src/scene/environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts).

Class `Environment`.

An environment map, which `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` and `assets.skyEnvironment` make. It holds the light around a scene from every direction, filtered for each roughness, and the diffuse light that it gives. Give it to `scene.setEnvironment`, which lights standard materials with it.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width of the largest faces of its cube map, in texels. |
| `readonly levels: number` | The mip levels of its cube map: one for each roughness step, from a mirror up. |
| `readonly format: EnvironmentFormat` | How its cube map stores its texels. |
| `readonly bytes: number` | The GPU bytes of its cube map, with every mip level. |
| `destroy(): void` | Frees the cube map's GPU memory. If `scene.setEnvironment` named the environment last, the scene shows without it from then on. Passing it to `scene.setEnvironment` afterwards, or destroying it again, throws E1101. |

## `EnvironmentData`

Source: [packages/engine/src/scene/environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts).

Interface `EnvironmentData`.

The light around a point for `assets.environmentFromData`: an equirectangular image, laid out as a Radiance or OpenEXR file holds one.

| Member | Description |
| --- | --- |
| `width: number` | The image's width in pixels, a whole number from 1 to 16,384: one full turn about Y. |
| `height: number` | The image's height in pixels, a whole number from 1 to 16,384: from straight up to straight down. It is half the width for square pixels. |
| `data: Float32Array` | Linear light, three numbers per pixel, red, green and blue, or four, whose fourth the environment skips. The top row, toward +Y, comes first, and each row runs from left to right. The middle column faces +X, and the column three quarters of the way across faces +Z. A number that is negative or not finite counts as no light. |

## `EnvironmentFormat`

Source: [packages/engine/src/scene/environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts).

```ts
type EnvironmentFormat = 'rgb9e5ufloat' | 'rgba16float';
```

The texel format of an environment map: `rgb9e5ufloat`, three 9-bit values with a shared exponent in 4 bytes, or `rgba16float`, four half floats in 8 bytes.

## `GltfExtensionContext`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionContext`.

The engine's makers, which an extension handler uses to make the parts that it returns.

| Member | Description |
| --- | --- |
| `readonly geometry: Geometry` | Makes the meshes that the handler returns, as the loader makes the file's own meshes. |
| `readonly materials: Materials` | Makes the materials that the handler returns. |

## `GltfExtensionData`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionData`.

What the loader hands a glTF extension handler for one primitive.

| Member | Description |
| --- | --- |
| `readonly extension: string` | The extension's name, one of the handler's `extensions`. |
| `readonly json: Readonly<Record<string, unknown>>` | The extension's JSON, as the file gives it. |
| `readonly node: GltfExtensionNode` | The node that holds the primitive. |
| `readonly primitive: GltfExtensionPrimitive` | The primitive that carries the extension. |

## `GltfExtensionHandler`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionHandler`.

A handler for the glTF extensions that an add-on reads. Register it with `assets.registerGltfExtension` before the first load of a model that carries the extension.

| Member | Description |
| --- | --- |
| `readonly extensions: readonly string[]` | The extension names that the handler reads, such as `'KHR_gaussian_splatting'`. |
| `load(data: GltfExtensionData, context: GltfExtensionContext): GltfExtensionPart \| readonly GltfExtensionPart[] \| void \| Promise<GltfExtensionPart \| readonly GltfExtensionPart[] \| undefined>` | Makes the parts that draw one primitive that carries one of `extensions`. The loader calls it once for each such primitive, and draws only the parts that it returns for that primitive. Return nothing to draw nothing. It may return a promise, for work that takes time. |

## `GltfExtensionNode`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionNode`.

The node that holds a primitive which an extension handler reads.

| Member | Description |
| --- | --- |
| `readonly name: string` | The node's name in the file. |
| `readonly position: readonly [number, number, number]` | The position relative to the node's parent. |
| `readonly rotation: readonly [number, number, number, number]` | The rotation relative to the node's parent, as a quaternion (x, y, z, w). |
| `readonly scale: readonly [number, number, number]` | The scale relative to the node's parent. |

## `GltfExtensionPart`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionPart`.

A part that a glTF extension handler draws in place of a primitive that it reads.

| Member | Description |
| --- | --- |
| `readonly mesh: MeshGeometry` | The mesh to draw at the primitive's node. The model frees it with its other meshes. |
| `readonly material: Material` | The material to draw it with. The model frees it with its other materials. |

## `GltfExtensionPrimitive`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `GltfExtensionPrimitive`.

One primitive that carries a glTF extension which an add-on reads, as a handler gets it.

| Member | Description |
| --- | --- |
| `readonly attributes: Readonly<Record<string, Float32Array>>` | Each attribute's values as floats, by the file's name. The loader reads every attribute, including names that the engine does not know, such as `KHR_gaussian_splatting:ROTATION`. |
| `readonly count: number` | The number of elements in each attribute. |
| `readonly indices: Uint16Array \| Uint32Array \| undefined` | The primitive's indices, which name triangles, or undefined when it gives none. |
| `readonly mode: number` | glTF's mode of the primitive: 0 for points, 4 for triangles. |
| `readonly material: Material \| undefined` | The material that the file gives the primitive, or undefined when it gives none. |

## `indexedDbCache`

Source: [packages/engine/src/scene/indexed-db-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/indexed-db-cache.ts).

```ts
function indexedDbCache(options: IndexedDbCacheOptions = {}): CacheStore
```

Import from `@null3d/engine/cache`.

A cache store in IndexedDB, for `defineSketch`'s `cache` option. It keeps the engine's derived data, such as transcoded KTX2 textures, and the namespaces that `assets.cache` gives, in the browser's IndexedDB. The engine's own store, in the origin private file system, reads faster, so use this one where the page must keep its data in IndexedDB, such as beside a host's own records.

A store keeps one budget across its namespaces. Past it, it deletes the entries used longest ago. A read that finds a damaged entry misses, so the load makes it again. Every failure of the database is a miss, never an error. The store object belongs to the thread that makes it, so create it in the sketch's module, where the sketch runs, or on the page's thread when the sketch runs there.

Throws E1213 when `maxBytes` is not a whole number of bytes above 0.

## `IndexedDbCacheOptions`

Source: [packages/engine/src/scene/indexed-db-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/indexed-db-cache.ts).

Interface `IndexedDbCacheOptions`.

The options of `indexedDbCache`.

| Member | Description |
| --- | --- |
| `maxBytes?: number` | The most bytes that the store keeps: a whole number of bytes above 0. Past it, the store deletes the entries used longest ago until the rest fit. Without it, the store keeps a tenth of the storage that the browser allows the page's origin, as the engine's own store does. |
| `database?: string` | The database's name. The default keeps one database for every store on the origin. Give each store its own name when their entries must not share a budget or a version. |

## `LightMapAxisStats`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapAxisStats`.

The least, the largest and the mean value of one axis of a light map's direction, in the payload's steps, where 127 is a unit vector.

| Member | Description |
| --- | --- |
| `readonly min: number` | The least value. |
| `readonly max: number` | The largest value. |
| `readonly mean: number` | The mean value. |

## `LightMapData`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapData`.

A light map from `assets.loadLightMap`: its radiance texture, ready for a material's `lightMap`, and the light's direction at each texel for a directional light map.

| Member | Description |
| --- | --- |
| `readonly width: number` | The texels across. |
| `readonly height: number` | The texels down. |
| `readonly scale: number` | The file's `scale`: the factor of the radiance's linear values. An `rgb8` map keeps its 8-bit texture. Each material that takes it as `lightMap` multiplies its `lightMapIntensity` by this factor where it samples the map. An `rgba16float` map holds its values already scaled. |
| `readonly texture: Texture` | The radiance, as a texture that a material takes as `lightMap`. |
| `readonly direction: Int8Array \| undefined` | Three signed bytes per texel, from -127 to 127: each axis of the direction times 127. It starts at the same row as the radiance: the row a mesh samples where its v = 0, which for glTF models is the map's top row. It is at the direction level's size: half the radiance's sides, or 1 where a side is 1. It is undefined for a light map without a direction. |
| `readonly directionTexture: Texture \| undefined` | The direction's texture: the light map's own texture when its direction lies in its second mip level, or a texture of its own for a 1 x 1 map, which has no second level. Give it to a material beside the radiance as `lightMapDirection`. It is undefined for a light map without a direction. |
| `readonly metadata: LightMapMetadata` | The metadata file's JSON as it holds it, frozen, with every member that the engine does not read, such as a bake tool's record of the scene it baked. |
| `readonly report: LightMapReport \| undefined` | What the load measured, with the load's `report` option, or undefined without it. |
| `readonly warnings: readonly EngineWarning[]` | The warnings that the load raised, which the console shows too. |

## `LightMapDirectionStats`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapDirectionStats`.

The figures of a light map's direction. Lengths and axes are in the payload's steps, where 127 is a unit vector, and leave the zero-length texels out.

| Member | Description |
| --- | --- |
| `readonly width: number` | The texels across. |
| `readonly height: number` | The texels down. |
| `readonly texels: number` | The texels in all. |
| `readonly zero: number` | The texels whose three axes are zero. |
| `readonly zeroUnderLit: number` | The zero texels that any part of a lit radiance texel overlaps. For the loaded direction, the file's own radiance decides which texels are lit, so the padding's ring does not count. |
| `readonly down: number` | The texels whose y axis is below zero. |
| `readonly offUnit: number` | The texels whose length lies more than 2 steps from 127. |
| `readonly lengthMin: number` | The shortest length, or 0 when every texel is zero. |
| `readonly lengthMax: number` | The longest length, or 0 when every texel is zero. |
| `readonly x: LightMapAxisStats` | The x axis. |
| `readonly y: LightMapAxisStats` | The y axis. |
| `readonly z: LightMapAxisStats` | The z axis. |

## `LightMapEncoding`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

```ts
type LightMapEncoding = 'rgb8' | 'rgba16float';
```

How a light map's file encodes its radiance.

## `LightMapMemory`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapMemory`.

The memory that a light map takes as it loads, in bytes.

| Member | Description |
| --- | --- |
| `readonly radianceLevelBytes: number` | The GPU bytes of the radiance level. |
| `readonly directionLevelBytes: number` | The GPU bytes of the direction level, or 0 for a map without a direction. |
| `readonly gpuBytes: number` | The GPU bytes of both levels. |
| `readonly engineBytes: number` | The bytes of the engine's memory that hold both levels until their upload ends. |
| `readonly hostBytes: number` | The bytes of every array that the load makes on the page's JavaScript heap, at the most that each can take: the downloaded payloads; while padding is on, the padding's mask, padded copy and list of unlit texels for each payload; the direction resampled to its level when the file holds another size; the buffer of both levels; and, for a load that measures its payloads, the measure's masks and working arrays. A map with fewer unlit texels takes less. |
| `readonly peakBytes: number` | `engineBytes` and `hostBytes` together. |

## `LightMapMetadata`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapMetadata`.

A light map file's metadata as the file holds it: the engine's own members, which the load checked, and every member that the engine does not read, such as a bake tool's record of the scene it baked. A page or a test can read such a member to refuse a stale bake. `proofOnly: true` marks a map that a bake made to check its pipeline, and the load logs W1444 for it in every build. The object and every object in it are frozen.

| Member | Description |
| --- | --- |
| `readonly format: 'null3d.baked-light'` | The format's marker. |
| `readonly version: 2` | The format's version for a light map. |
| `readonly kind: 'light-map'` | The file's kind. |
| `readonly width: number` | The radiance's texels across. |
| `readonly height: number` | The radiance's texels down. |
| `readonly encoding: LightMapEncoding` | How the radiance file encodes its texels. |
| `readonly radianceFile: string` | The radiance file's name. |

## `LightMapPayloadStats`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapPayloadStats`.

The figures of a light map's radiance and of its direction, if it has one.

| Member | Description |
| --- | --- |
| `readonly radiance: LightMapRadianceStats` | The radiance's figures. |
| `readonly direction: LightMapDirectionStats \| undefined` | The direction's figures, or undefined for a map without a direction. |

## `LightMapRadianceStats`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapRadianceStats`.

The zero and near-black texels of a light map's radiance.

| Member | Description |
| --- | --- |
| `readonly width: number` | The texels across. |
| `readonly height: number` | The texels down. |
| `readonly texels: number` | The texels in all. |
| `readonly zero: number` | The texels whose three color channels are exactly zero. |
| `readonly zeroShare: number` | `zero` as a share of `texels`, from 0 to 1. |
| `readonly enclosed: number` | The zero texels whose zero region touches no edge of the page, through the texels beside each other across and down: holes that lit texels enclose, rather than gutter. |
| `readonly minRadiance: number` | The near-black line, in linear light after the map's scale: the midpoint between the decodes of sRGB bytes 7 and 8 at scale 1, the same for both encodings. |
| `readonly nearBlack: number` | The texels whose largest channel, in linear light after the map's scale, is below `minRadiance`. The compare is strict, so at a line above 0 the zero texels count too. A dark bake is no fault, so no warning reads this figure. |
| `readonly nearBlackShare: number` | `nearBlack` as a share of `texels`, from 0 to 1. |
| `readonly dimmest: number` | The texels whose largest channel, decoded from the stored code at scale 1, is at or below the light of sRGB byte 8: the file's dimmest step that the encoder writes as light. The map's scale multiplies both values, so the count is of the stored step. At a dim exposure these texels can draw black, so the report counts them apart from the near-black ones. The zero texels and the near-black ones count too, and at scale 0 every finite texel counts. |
| `readonly dimmestShare: number` | `dimmest` as a share of `texels`, from 0 to 1. |
| `readonly nonFinite: number` | The texels with a channel that is not finite, such as a half float's NaN or infinity. Only a half-float payload holds one, and no warning reads the count. |

## `LightMapReport`

Source: [packages/engine/src/scene/baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

Interface `LightMapReport`.

What a light map's load measured, with the `report` option of `assets.loadLightMap`. `file` describes the payloads as the bake wrote them. `loaded` describes the textures that the GPU reads: the radiance after the load's padding, and the direction at its level after the padding and the resample. The two agree for a map loaded with `padding: 0` whose direction file is at half the radiance's sides.

| Member | Description |
| --- | --- |
| `readonly file: LightMapPayloadStats` | The payloads as the files hold them. |
| `readonly loaded: LightMapPayloadStats` | The payloads as the textures hold them. |
| `readonly memory: LightMapMemory` | The memory that the load takes. |

## `LoadGltfOptions`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `LoadGltfOptions`, which extends `LoadGroupOptions`, `ProgressiveOptions`.

The options of `assets.loadGltf`.

| Member | Description |
| --- | --- |
| `rewriteUrl?: (address: URL) => URL \| string \| null` | Checks or changes each address that the file names, for a buffer or an image, before it downloads. It gets the address resolved against the file's own, and returns the address to download, or null to refuse the file with E1416. A model that a user uploads can name any address, which the page then requests with its cookies, so a page that loads such models should allow only the addresses it expects. |
| `maxLevels?: number` | The most levels of detail to load from a file that stores its levels as separate downloads, counting the level in the file itself. A band of a cluster tree counts as a level. The default loads every level, and the loader skips a level that the camera never draws. A page whose objects never come close enough to show the finest level sets 1, or the number of levels that show, and downloads less. A file whose levels are all in the file itself ignores the option. |
| `decodedMemoryMiB?: number` | The most memory that one file may decode to, in MiB: a whole number from 64 to 16384. It covers the images that its materials decode and the model's arrays, each group apart. The default is 1024, which holds about sixteen images of 4096 x 4096 texels. Raise it for a scene whose images need more, such as four material sets at 4096. Each image side is still at most 4096 texels. Throws E1416 when the file decodes to more than the budget. |
| `lightMapUvCheck?: 'warn' \| 'error' \| 'off'` | What the load does when the second texture coordinates of a node that draws a light map the file registers have triangles with no area: `'warn'` logs one warning for the load with the node names and counts, `'error'` refuses the file with E1416, and `'off'` skips the check. Another use of the set, such as a sway weight, is not checked. The default is `'warn'`, which checks in a development build alone. A release build checks nothing for `'warn'` or `'off'`, and an asset test can ask for `'error'` in either build. The check reads the file's own coordinates, never a light map's contents, and it runs on the glTF worker. |
| `anisotropy?: number` | The anisotropic filtering of every texture that the model uses: a whole number from 1 to 16, as the `anisotropy` of a texture. glTF's samplers carry no anisotropy, so the load sets it. It keeps textures sharp on surfaces seen at a slant, such as floors and roads. The quality preset's `maxAnisotropy` caps it, and a texture with a `nearest` filter takes none. The default is 1, which is off. Throws E1208 for another value, before the file downloads. |

## `LoadGroupOptions`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `LoadGroupOptions`, which extends `UploadOrderOptions`.

The residency group of a load, for the loads whose other options are none.

| Member | Description |
| --- | --- |
| `group?: string` | The residency group of the textures that the load makes, a name of your choice. The first frame waits only for the group `'first-view'`, the default. Until the first frame, a later group's downloads start once no other download runs, a few at a time; from it on, at once. They fetch at low priority, and their textures upload after the first view's. `engine.resident(group)` resolves once the group's textures are on the GPU. A scene names at most 30 groups, the first view among them. Throws E1226 for a name that is not a non-empty string, and for a 31st group. |

## `LoadImageOptions`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `LoadImageOptions`.

The options of `assets.loadImageBitmap`, which decode an image as `loadTexture` would.

| Member | Description |
| --- | --- |
| `colorSpace?: TextureColorSpace` | `srgb` keeps the browser's color management, which converts images with a color profile to sRGB. `linear` turns it off, so data such as normal maps keeps its values. The default is `srgb`. |
| `flipY?: boolean` | True to put the image's top row last, as textures read it. The default is true. |
| `premultipliedAlpha?: boolean` | True to multiply each color by its alpha. The default is false. |

## `LoadLightMapOptions`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `LoadLightMapOptions`, which extends `LoadGroupOptions`.

The options of `assets.loadLightMap`.

| Member | Description |
| --- | --- |
| `uvSet?: 0 \| 1` | The set of texture coordinates that a material reads the light map at: 0 for the first set, 1 for the second. The default is 0. A light map that a bake placed on the second set, as most bakes do, needs 1. Both the radiance and the direction textures take the set. |
| `padding?: number` | The texels of the ring that each lit island's edge extends into the unlit space around it, at the radiance's stored resolution. The direction takes a ring of half as many texels, rounded up, since its level has half the radiance's sides; a direction payload of another size takes a ring scaled to its own resolution. The default is 8, which keeps mip filtering and a stray sample beside an island from reading black. 0 turns the padding off. Throws E1208 for a value that is not a whole number of 0 or more. |
| `report?: boolean` | True to measure the map as it loads and give the figures as `LightMapData.report`: the zero texels of the radiance, the direction's lengths, axes and zero texels under lit radiance, both as the files hold them and as the textures hold them, and the memory that the load takes. It also raises W1440, W1441 and W1442 in a release build. The measure reads each payload once or twice, which takes tens of milliseconds for a map of 4096 x 4096 texels. The default is false. |
| `directionCheck?: 'warn' \| 'error' \| 'off'` | What the load does when the direction has a fault: zero-length texels under lit radiance, or a file of zero-length texels alone (W1441), or texels that are not unit vectors (W1442). `'warn'` raises the warnings in a development build, and in any build that asks for the report. `'error'` refuses the map with E1434 in every build, for an asset test. `'off'` skips the direction checks. The default is `'warn'`. Throws E1208 for another value. |

## `LoadTextureOptions`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

Interface `LoadTextureOptions`, which extends `TextureOptions`.

The options of `assets.loadTexture`: how the image decodes, and the texture's options. A KTX2 file takes its color space from the file unless `colorSpace` gives one, and its mip levels from the file unless `mipmaps` is false.

| Member | Description |
| --- | --- |
| `flipY?: boolean` | True to put the image's top row at v = 1, the top of a plane. The default is true. glTF textures use false. A KTX2 file keeps the rows as it holds them, its first row at v = 0: encode it flipped, as `basisu -y_flip` does, for a plane. It takes no `flipY: true`. |
| `premultipliedAlpha?: boolean` | True to store each color multiplied by its alpha. The default is false. A KTX2 file takes no `premultipliedAlpha: true`. |

## `Lut`

Source: [packages/engine/src/scene/lut.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lut.ts).

Class `Lut`.

A color grading table, which `assets.loadLut` loads from a file and `assets.lutFromData` makes from numbers. It is a 3D texture that maps each color of the picture to its graded color. Give it to `post.set({ lut })`, which applies it to every pixel after the tone mapping.

| Member | Description |
| --- | --- |
| `readonly size: number` | The texels along each side of the table, such as 33 or 65. |
| `readonly title: string \| undefined` | The title that a `.cube` file or `lutFromData` names, or undefined. |
| `readonly domainMin: LutDomain` | The color that the first texel along each axis stands for: 0 in most files. |
| `readonly domainMax: LutDomain` | The color that the last texel along each axis stands for: 1 in most files. |
| `readonly bytes: number` | The GPU bytes of the table: four for each texel. |
| `destroy(): void` | Frees the table's GPU memory. If `post.set` named the table last, the picture shows without grading from then on. Passing the table to `post.set` afterwards, or destroying it again, throws E1101. |

## `LutData`

Source: [packages/engine/src/scene/lut.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lut.ts).

Interface `LutData`.

A color grading table's size and colors for `assets.lutFromData`, in the order of a `.cube` file's lines.

| Member | Description |
| --- | --- |
| `size: number` | The texels along each side of the table, a whole number from 2 to 256. |
| `data: Float32Array \| Float64Array \| readonly number[]` | The graded color of each texel: three numbers per texel, red, green and blue, or four, whose fourth the table skips. Red changes fastest, then green, then blue, as in a `.cube` file. The texel at red r, green g and blue b stands for the color (r, g, b) / (size - 1) of the domain. Values are display colors from 0 to 1, and values outside that range are clamped. |
| `domainMin?: LutDomain` | The color that the first texel along each axis stands for. The default is [0, 0, 0]. |
| `domainMax?: LutDomain` | The color that the last texel along each axis stands for. The default is [1, 1, 1]. |
| `title?: string` | A name for the table, which becomes its `title`. |

## `LutDomain`

Source: [packages/engine/src/scene/lut.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lut.ts).

```ts
type LutDomain = readonly [number, number, number];
```

The colors that a table's first and last texels stand for along each axis: red, green and blue.

## `Prefab`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Class `Prefab`.

A model that `assets.loadGltf` loaded: a template whose meshes, materials and textures exist once, on the GPU. Every copy shares them. `scene.instantiate` creates a copy of its objects. `scene.createInstances` draws many copies with instance batches. A prefab does not change until `destroy` frees it.

| Member | Description |
| --- | --- |
| `readonly url: string` | The address the model was loaded from. |
| `readonly bounds: PrefabBounds` | The bounds of the whole model, around the origin of its copies. |
| `readonly materials: readonly Material[]` | The model's materials, in the file's order: for each, the one that its parts draw. Where no part draws a material plainly, that is the one that draws it with vertex colors, a light map or the normal map's green turned over, for a part without tangents. |
| `readonly textures: readonly Texture[]` | The model's textures, in the order that its materials first sample them: each material's base color, then its metalness and roughness, its normals, its occlusion and its emission. A texture that an earlier material or slot already samples comes once. `find` gives a node's own textures by slot. |
| `destroy(): void` | Destroys the model. It frees the GPU memory and the engine data of every mesh, material and texture that the load made, and of its skeleton and animation clips. A texture that another live model shares, because both name its image file, stays until that model goes too. Destroy the copies that `scene.instantiate` and `scene.createInstances` made first, and the objects that use one of its meshes or materials, in the same frame or before. Throws E1111 while one still does, and E1101 for a model that is destroyed already. Materials of your own that map one of the model's textures draw with their colors alone afterwards. Later calls that pass the model throw E1101. |
| `readonly materialValues: readonly PrefabMaterialValues[]` | Each material of the model's file, in the file's order, as the loader read it: its name, its values and its textures. It lines up with `materials`. Read a material's values here rather than fetch the file again, to make another material from them or to choose the materials whose maps `setMaps` changes. |
| `mapsOf(material: Material): PrefabMaps \| undefined` | The textures of a material that the model's load made, by the standard material's options: a material of `materials`, or another that draws the same file material on some parts, with vertex colors, flat shading, a light map or the normal map's green turned over. It is undefined for a material that the load did not make. |
| `readonly clips: readonly string[]` | The names of the model's clips, which a copy's animator plays. |
| `find(name: string): PrefabNode \| undefined` | The first node with `name`, in the file's order, or undefined when no node has it. The nodes of a copy have the same names, and its `find` gives them. |

## `PrefabBounds`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabBounds`.

The bounds of a whole model, in the space of its copies' root: a box, and the sphere around the box's center that holds it.

| Member | Description |
| --- | --- |
| `readonly min: readonly [number, number, number]` | The box's lowest corner. |
| `readonly max: readonly [number, number, number]` | The box's highest corner. |
| `readonly center: readonly [number, number, number]` | The box's center. |
| `readonly radius: number` | The radius of the sphere around the center that holds the box. |

## `PrefabFileMaterial`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabFileMaterial`.

The parts of a file's material that the loader reads for either kind: its name, its values and its textures.

| Member | Description |
| --- | --- |
| `readonly name: string` | The material's name in the file, or an empty string where the file gives none. |
| `readonly values: Readonly<StandardBaseOptions>` | The options that the loader gives `materials.standard` besides the textures: the file's factors, such as `color`, `metalness`, `roughness` and `emissive`, its extensions' values, its alpha mode, its faces and each map's transform. It leaves out what depends on the part that draws the material: vertex colors, flat shading, the normal map's green turned over for a part without tangents, and a light map that the part's node names. An unlit material's values hold the options of `materials.unlit` alone. |
| `readonly maps: PrefabMaps` | The material's textures, by the standard material's options. |

## `PrefabLitMaterialValues`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabLitMaterialValues`, which extends `PrefabFileMaterial`.

A lit material of a model's file, which the loader makes with `materials.standard`.

| Member | Description |
| --- | --- |
| `readonly unlit: false` | False: the file does not mark the material unlit. |
| `readonly materials: readonly Material<StandardValues>[]` | Every material of the model that draws it: the one that `prefab.materials` holds, and a copy for each other way that the model's parts draw it, such as with vertex colors or with the normal map's green turned over. A change to all of them, such as a light map that `setMaps` gives, reaches every part that draws the file's material. |

## `PrefabMaps`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabMaps`.

The textures of a material that a model's file gives, by the standard material's option that each fills. A slot that the file leaves empty is undefined.

| Member | Description |
| --- | --- |
| `readonly map?: Texture \| undefined` | The base color texture, with the alpha that a masked or blended material reads. |
| `readonly metalnessRoughnessMap?: Texture \| undefined` | The metalness in blue and the roughness in green. |
| `readonly normalMap?: Texture \| undefined` | The tangent-space normal map. |
| `readonly aoMap?: Texture \| undefined` | The ambient occlusion in red, often the same texture as the metalness and roughness. |
| `readonly emissiveMap?: Texture \| undefined` | The emitted light's color. |
| `readonly specularIntensityMap?: Texture \| undefined` | `KHR_materials_specular`'s specular strength, in alpha. |
| `readonly specularColorMap?: Texture \| undefined` | `KHR_materials_specular`'s specular color. |
| `readonly diffuseTransmissionMap?: Texture \| undefined` | `KHR_materials_diffuse_transmission`'s share of light through the surface, in alpha. |
| `readonly diffuseTransmissionColorMap?: Texture \| undefined` | `KHR_materials_diffuse_transmission`'s color of the light through the surface. |
| `readonly transmissionMap?: Texture \| undefined` | `KHR_materials_transmission`'s share of the light behind the surface, in red. |
| `readonly thicknessMap?: Texture \| undefined` | `KHR_materials_volume`'s thickness, in green. |
| `readonly clearcoatMap?: Texture \| undefined` | `KHR_materials_clearcoat`'s coat, in red. |
| `readonly clearcoatRoughnessMap?: Texture \| undefined` | `KHR_materials_clearcoat`'s coat roughness, in green. |
| `readonly clearcoatNormalMap?: Texture \| undefined` | `KHR_materials_clearcoat`'s coat normals. |
| `readonly sheenColorMap?: Texture \| undefined` | `KHR_materials_sheen`'s sheen color. |
| `readonly sheenRoughnessMap?: Texture \| undefined` | `KHR_materials_sheen`'s sheen roughness, in alpha. |
| `readonly iridescenceMap?: Texture \| undefined` | `KHR_materials_iridescence`'s share of the thin film, in red. |
| `readonly iridescenceThicknessMap?: Texture \| undefined` | `KHR_materials_iridescence`'s film thickness, in green. |
| `readonly anisotropyMap?: Texture \| undefined` | `KHR_materials_anisotropy`'s direction and strength. |

## `PrefabMaterialValues`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

```ts
type PrefabMaterialValues = PrefabLitMaterialValues | PrefabUnlitMaterialValues;
```

A material of a model's file, as the loader reads it: its name, its values, its textures and the materials that draw it. The loader makes the model's materials from them, so a material made again from them draws as the model's does, such as `materials.standard({ ...values, ...maps, lightMap })`. The file is not read again. A test of `unlit` gives `materials` the material type of the kind, so a lit entry's materials take the standard material's values in `set`.

## `PrefabNode`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabNode`.

A node of a prefab: its name, its place relative to its parent, and the mesh and material it draws, if any. `prefab.find` gives it. A mesh with several materials comes as one node per material under its node.

| Member | Description |
| --- | --- |
| `readonly name: string` | The node's name in the file. |
| `readonly position: readonly [number, number, number]` | The position relative to the node's parent. |
| `readonly rotation: readonly [number, number, number, number]` | The rotation relative to the node's parent, as a quaternion (x, y, z, w). |
| `readonly scale: readonly [number, number, number]` | The scale relative to the node's parent. |
| `readonly mesh: MeshGeometry \| undefined` | The node's mesh, which `scene.createMesh` and `scene.createInstances` take too. |
| `readonly material: Material \| undefined` | The node's material. |
| `readonly maps: PrefabMaps` | The textures of the node's material, by the standard material's options, such as `map` and `normalMap`. A material of your own, such as a custom shader, can sample the same textures. |
| `readonly occluder: boolean` | True when the asset tool gave the node's mesh a blocker, so its copies block the view. Pass it as `createMesh`'s `occluder` option to keep the tool's choice for a mesh made from the node. |

## `PrefabUnlitMaterialValues`

Source: [packages/engine/src/scene/prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

Interface `PrefabUnlitMaterialValues`, which extends `PrefabFileMaterial`.

A material that a model's file marks unlit with `KHR_materials_unlit`, which the loader makes with `materials.unlit`. It takes no light map.

| Member | Description |
| --- | --- |
| `readonly unlit: true` | True: the file marks the material unlit. |
| `readonly materials: readonly Material<UnlitValues>[]` | Every material of the model that draws it, the copies for vertex colors among them. |

## `ProgressHandler`

Source: [packages/engine/src/scene/assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

```ts
type ProgressHandler = (loaded: number, total: number, url: string) => void;
```

Called as a download's bytes arrive and when one finishes or fails. It gets the bytes downloaded so far, the bytes expected so far, and the address whose bytes moved. The second is the lengths of the responses that gave one, and 0 while none has: a page that draws a fraction takes `Math.min(1, loaded / Math.max(total, loaded))`, and draws no fraction while the total is 0. A response with no length still counts into the bytes downloaded.

## `registerGltfExtension`

Source: [packages/engine/src/scene/gltf-extensions.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-extensions.ts).

```ts
function registerGltfExtension(handler: GltfExtensionHandler): () => void
```

Registers a handler for the glTF extensions that an add-on reads, for every sketch of this thread. An add-on calls it once as its module loads, so a page that imports the add-on loads the add-on's files with no other call. Returns a function that unregisters the handler.

A later handler for an extension replaces the earlier one, which a development reload of the add-on's module needs. Two add-ons that read one extension therefore give it to the one that loaded last. A sketch that reads one extension in one scene alone uses `assets.registerGltfExtension` instead.

Throws E1213 for a handler without a list of extension names or a `load` function.

## `StarGlow`

Source: [packages/engine/src/scene/star-map.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/star-map.ts).

Interface `StarGlow`.

A picture of the whole sky without its stars, for `assets.starMapFromData`: the glow between them, such as the Milky Way's. It is a plate carrée: the right ascension runs from right to left with 0 in the middle, and the sky's north pole is at the top. An `ImageData` has this form.

| Member | Description |
| --- | --- |
| `width: number` | The pixels across the picture. |
| `height: number` | The rows of the picture. |
| `data: ArrayLike<number>` | The pixels from the top left, four bytes each: red, green and blue as sRGB, and one unused. |

## `StarMap`

Source: [packages/engine/src/scene/star-map.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/star-map.ts).

Class `StarMap`.

A map of the real stars, which `assets.starMapFromData` makes. Give it to `scene.setBackground({ atmosphere: { starMap } })`.

| Member | Description |
| --- | --- |
| `readonly count: number` | The stars that the map holds. |
| `readonly bytes: number` | The GPU bytes of the map. |
| `destroy(): void` | Frees the map's GPU memory. A sky that draws the map scatters its own stars from the next frame on. |

## `StarMapOptions`

Source: [packages/engine/src/scene/star-map.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/star-map.ts).

Interface `StarMapOptions`.

The options of `assets.starMapFromData`.

| Member | Description |
| --- | --- |
| `glow?: StarGlow` | The glow between the stars. The default is none. |
