---
id: guides/offline-play
title: Offline play
summary: "Cache a null3D game's files in a service worker so it plays with no network, using the file list that a production build writes."
---

# Offline play

A game can play with no network after its first visit. Its own service worker caches the page and the build's files, and answers the page's requests from that cache. null3D ships no service worker. A production build with the null3D Vite plugin writes a list of the build's files for one, `null3d-files.json`, beside the page ([offline.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/offline.ts)):

```json
{
  "version": "3f9c2a7d41e0b865",
  "start": ["index.html", "assets/index-B1x9Qd2e.js", "assets/null3d_bg-webgpu-gnm1VqEU.wasm"],
  "features": {
    "skinning": ["assets/shaders-skinning-wgsl-Ck2dJx81.js"],
    "ktx2": ["assets/basis_transcoder-D165VYSC.wasm"]
  },
  "head": {}
}
```

- `start` holds every file that a page may need to start. These are the pages and their scripts, the engine's workers, the engine core of each build and GPU path, each GPU path's shaders and the files of your custom materials' builds (`material-*.js`).
- The start holds the cores and the renderers of both GPU paths. A page downloads only its own path's files, and a cached game holds four cores of about 0.5 MB each with Brotli. But a cached game also starts offline on the other path, as on a device whose GPU or browser changed since its first visit. A page that switches paths, such as a benchmark page, downloads each path's renderers the first time it draws with that path. Later loads take them from the browser's cache.
- `features` holds the files that each feature downloads on its first use, by the feature's name. A page that does not use a feature never downloads its files, so a game caches only the features that it uses.
- `head` holds the files for the head of a page that Vite does not build, by entry script. A page that Vite builds gets its tags from Vite, so this build's `head` is empty. A service worker needs no list of its own for them, because `start` holds each of them too. [Add null3D to an existing website](existing-websites.md#start-the-downloads-from-the-pages-head) shows the tags that they become.
- `version` changes whenever a file of the list changes. Each address is relative to the list.

| Feature | Files | The game uses it when it calls |
| --- | --- | --- |
| Every shader feature in [Shaders that load on first use](first-use-shaders.md), such as `skinning`, `bloom` or `color_copy` | The feature's shaders, and the code of sprites and lines | The call that the same page names for it |
| `gltf` | The glTF loader, its worker, and the meshopt and Draco decoders | `assets.loadGltf` |
| `ktx2` | The KTX2 loader and the Basis Universal transcoder | `assets.loadTexture` or `assets.loadGltf` with a KTX2 texture |
| `environment` | The readers of environment maps, the built-in environments and the code that prefilters them | `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment` |
| `lut` | The readers and makers of color grading tables | `assets.loadLut` or `assets.lutFromData` |

Read `features` in your build's own `null3d-files.json` to see every name that it holds.

Each feature's shaders come in a file for each GPU path and each device's settings. The start's files and the skinning shaders are the largest groups, several MB each as the cache keeps them, uncompressed. Your build's output lists each file with its size. With compression, the downloads are about a fifth of that.

<details>
<summary>Technical details: shader files for each device</summary>

A device can need another of them during play, for example when bloom turns on HDR color, so a feature's list holds them all. Shaders that need two features, such as a skinned mesh with a hashed material, have files of their own. The list puts such a file under each of its features, so a game that caches either feature has it.

</details>

This service worker caches the page, the start's files and the features that the game names:

```js
// public/sw.js
const FEATURES = ['skinning', 'gltf', 'ktx2'];
const PREFIX = 'game-';

self.addEventListener('install', (event) => event.waitUntil(update()));

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') event.waitUntil(update().catch(() => {}));
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => hit ?? fetch(event.request)),
  );
});

/** Caches the build that the server holds now, once, and deletes the caches of older builds. */
async function update() {
  const list = await (await fetch('null3d-files.json', { cache: 'no-store' })).json();
  const name = PREFIX + list.version;
  const cache = await caches.open(name);
  if (await cache.match('./')) return;
  const features = FEATURES.flatMap((feature) => list.features[feature]);
  // Two features can name one file, such as a shared table of shader paragraphs, and a cache
  // refuses a list that names a file twice.
  await cache.addAll([...new Set(['./', ...list.start, ...features])]);
  for (const old of await caches.keys())
    if (old.startsWith(PREFIX) && old !== name) await caches.delete(old);
}
```

The page registers it once the first frame has drawn, and in production builds only. The worker's downloads then leave the connection to the start's own files, and the dev server's pages stay out of the cache:

```ts
// page.ts, after createEngine
engine.firstFrame.then(
  () => {
    if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js');
  },
  () => {}, // the engine stopped before its first frame: cache nothing
);
```

A worker that starts with the page shares the connection with every file of the start, so the first frame comes later. Over HTTP/1.1, a long list holds every connection the browser opens to the host.

Put the game's own files that the build does not hold, such as its models in `public/`, in the list that `cache.addAll` takes. On each visit with a network, the worker checks the list. When the build changed, it caches the new build in one step and deletes the old caches. The new build then runs from the next visit.

`cache.addAll` keeps no file until every file of its list has arrived. A visitor who leaves before then starts the whole list again on the next visit, and each such visit shares its connection with the start. So keep the list to the files that the game needs. A build of many pages lists the files of every page in `start`.

## Keep the page isolated

The cache keeps each response with its headers, so the cached page keeps the [two isolation headers](../getting-started/hosting.md#the-two-headers) and the engine starts threaded offline. A service worker that makes a new response for the page, instead of one from `fetch` or the cache, must copy those headers. Without them the page loses its isolation, and the engine starts its single-threaded build with no error.

A development build of the engine warns in the console when a service worker controls a page that is not isolated ([isolation-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/isolation-check.ts)). To check a production build, reload the page offline and read `crossOriginIsolated` in the console.

## The preload list and the cache

The cache decides where the files come from, and `preload` decides when they load. Cache each feature that the game lists in `preload`, or an offline start fails while it waits for that feature's shaders. A feature that the game caches but does not preload loads from the cache on its first use, with no network. A feature that the game neither caches nor preloads needs the network on its first use.

The preset can also draw a feature that the sketch never asks for. High and Ultra, and WebGL2's Medium, draw [screen-space bounce light](../concepts/post-processing.md#screen-space-bounce-light), whose steps read `'ao'`'s depth and normals and the `'color_copy'` of the scene color from the first frame. WebGPU's High and Ultra also cull hidden objects on the GPU, which reads the `'occlusion'` shaders from the first frame. A game that plays offline on those presets caches these features as well as the ones that it preloads.

A game that calls `post.addEffect` caches `'effect_groups'` too. These shaders draw custom effects together in one pass. Without them each effect draws a pass of its own, which costs GPU time, and the engine warns in the console.

## Keep the engine's cache

The engine keeps its [cache of derived data](../api/assets.md#the-cache-of-derived-data) in the origin private file system, in a folder whose name starts with `null3d-derived-`. A service worker's cache never holds it, so the worker above can delete its old caches freely. A page that clears the origin's storage, for example with the `Clear-Site-Data` header, makes the engine transcode its textures again.

## Related pages

- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that the cached page keeps, and the caches between visits.
- [A fast start](start-time.md): the offline cache and the start.
- [Deploying](deploying.md): the build that writes `null3d-files.json`.
