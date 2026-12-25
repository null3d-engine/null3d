---
id: getting-started/network-use
title: Network use
summary: "What null3D downloads, when each file loads, the build's one download, and how to keep a page on its own origin."
---

# Network use

null3D sends nothing to any server of its own. The engine and its add-ons have no telemetry, no analytics, no crash reporting and no update check. Every request they make is for a file that the page names, or a file that the build produced.

## What the engine downloads

The engine downloads its own files from the address where the page serves them. That address is the page's own origin, or a CDN that the page names. [Hosting](hosting.md#the-engines-files-on-a-cdn) covers the CDN case.

| File | When it loads |
| --- | --- |
| The core module | When a built page's HTML arrives, from the early script that the Vite plugin adds ([early-core.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/early-core.ts)). At `createEngine` on the dev server, for a page that imports the engine with `import()`, and for a page that another build makes [without the early script](../guides/existing-websites.md#start-the-downloads-from-the-pages-head) |
| The worker scripts | At `createEngine` |
| The chosen GPU path's renderer and start shader files | After the GPU probe, while the core downloads. The list comes from the early core script |
| The sketch module that the page passes | At `createEngine` |
| A feature's shader module | On the first use of that feature |
| The KTX2, meshopt and Draco decoders | On the first file that needs one |
| The area light tables | On the first rectangle or tube light |
| A feature's first-use code module, such as a decoder's wrapper or a pass's setup | On the first use of that feature |

The table names what the engine ships. A feature may have both a shader module and a code module, and each loads at its own first use. A page that never uses the feature downloads neither.

A page that may not start the engine imports it with `import()`, so no early script downloads the core.

The engine builds each address with `new URL(..., import.meta.url)`. The bundler then ships that file beside the engine's code.

A repeat visit downloads less. The HTTP cache keeps the build's files, and the engine's cache of derived data keeps what it made from them, such as transcoded textures, in the browser's own storage. [Caches between visits](hosting.md#caches-between-visits) shows each cache.

The `preload` option of `createEngine` moves a feature's shader download to before the first frame, for a game that must fetch nothing while it plays.

The vendored decoders hold a download path of their own, and the engine never uses it. The engine hands each decoder its compiled WebAssembly, so a page can block every other origin.

A native build reads the app's own files from the app's asset origin. The default is `https://appassets.androidplatform.net/`, which Android answers from the app's package. No null3D server is involved. The host interface's web side passes its reads to the browser's own `fetch`. Its native side reads only files from the app's asset origin and rejects network addresses. On Android the library declares no INTERNET permission and compiles against OkHttp as an optional client: an app that lets a sketch reach network addresses adds OkHttp 4.12.0 and the permission to its own app, and an offline app carries neither. The host's network services take a network URL that the page or the sketch names ([network.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/host/services/network.ts)). The web service passes the request and options to the browser's `fetch`. The native service forwards valid requests over HTTP or HTTPS to the platform's network hooks; the Android library declares no `android.permission.INTERNET` permission and packages no network client, so an offline app starts and reads its assets without them, and a network `fetch` fails with `network is not supported`. An app that needs network fetch adds OkHttp 4.12.0 and `android.permission.INTERNET` to its own Android app; its package then carries OkHttp and its notices.

## What your own code downloads

The engine downloads only the addresses that you give it ([downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts), [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts)):

- Every `assets.load*` call and `assets.preload` downloads the addresses that you pass. A load of a later [residency group](../api/engine.md#residency-groups) asks the browser for a low priority.
- A glTF file names more addresses inside it, for its buffers, images and extensions. The engine downloads those too. They may be on another origin, which must allow the page to read them.
- A page that replays a recording ([Record a session that went wrong](../guides/testing.md#record-a-session-that-went-wrong)) downloads that file from the address that the page gives. It uses no other address for it.
- The `downloads` option of `defineSketch` downloads the files that it names, as soon as the sketch's module has loaded. In [hold mode](../guides/testing.md#hold-mode), and while the engine records or replays a session, each file downloads only when the setup loads it. So every run stays the same.
- `@null3d/sound` downloads the sound files that the sketch names, each once, when the sound starts. It downloads its own mixer module, about 17 KB, from beside its code at the same time. So the files do not wait for the mixer. In a native app, the mixer is part of the app, so the add-on reads only the sound files.
- `@null3d/splats` downloads the SPZ file that you pass. A streamed cloud is fetched as its index and then only the chunk files that the view asks for, so a large cloud appears without the whole file. It contacts no other address for the cloud.
- The terrain, wind and splats add-ons each load a task module and a WebAssembly file from beside their own code on first use. The wind, water and particles add-ons also load their scene-math WebAssembly modules from beside their own code on first use; the wind task and scene math share one module. The files come from the same origin as the add-on.

A demo that loads a model makes these same calls. The file's address is the demo's choice.

A service worker can keep these files for a later visit. [Offline play](../guides/offline-play.md) shows how.

## The build's one download

The Vite plugin needs the engine's compiled shader modules to build a page. It looks for them in this order:

1. The folder that the `NULL3D_ENGINE_SHADERS` setting names. It must hold the engine's generated shader modules, including `shaders.ts`. With it set, the build makes no request.
2. The cache at `~/.cache/null3d/engine-shaders`, one folder for each release, which every project on the computer shares. The `NULL3D_BUILD_CACHE` setting names another root folder.
3. A release file of the engine's GitHub repository. The plugin saves it to a file beside the cache and checks its SHA-256 hash against the value in the engine package. Only then does it unpack it into the cache, one file at a time ([engine-shaders.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/engine-shaders.ts)). The release file is tens of megabytes and the unpacked set is gigabytes, so the build never holds either in memory.
4. The engine's own sources, built on the spot ([engine-shaders-local.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/engine-shaders-local.ts)). This happens once for each engine version on the computer. It takes many minutes, up to about an hour on one core, and needs no network.

So a build contacts GitHub only when `NULL3D_ENGINE_SHADERS` is unset and the cache holds no copy. The build machine makes that request, and a page never makes it. A CI job that keeps that folder between runs downloads nothing.

The release asset holds the full set of shader modules, which is thousands of files and gigabytes. A page downloads only the few that its device needs. A build without a list of permutation words copies every module into its output, and it warns with the size that it copied. A build with a list copies only the builds of the listed words, and downloads and compiles nothing more. [Build only the shader permutations you draw with](../guides/shader-builds.md#build-only-the-shader-permutations-you-draw-with) shows how to record the list.

In development, a page asks the dev server for each shader build of a custom material when it first draws with it ([word-builds.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/word-builds.ts)). A built page holds these builds as files and never sends that request.

In development, Vite keeps its own connection to the local dev server, for hot reload. That connection belongs to Vite, and it goes to the dev server, not to another server.

## The command-line tool

`bunx @null3d/cli` contacts no server of its own. It serves the page from a server on the same machine, and it drives a browser on that machine, unless you give `mcp` other addresses. When Playwright's browser is missing, the tool prints the command that installs it. You run that command yourself.

To draw on your computer's GPU, the tool uses one pinned version of Chrome for Testing ([browser.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/browser.js)). It downloads it once, from Google's Chrome for Testing releases on `storage.googleapis.com`, and checks its SHA-256 hash before it unpacks it. The tool makes no other request to that host, and a page never makes it.

| Case | What the tool downloads |
| --- | --- |
| First command that draws on the GPU | Chrome for Testing, once, hash checked |
| Hash does not match | The archive is deleted and nothing is installed ([E1437](../errors/E1437.md)). The command draws with the installed Google Chrome, or stops when `NULL3D_CHROME=testing` is set |
| `CI` is set | Nothing; it draws on the software GPU |
| `NULL3D_CHROME=installed` | Nothing; it draws with the installed Google Chrome |
| `mcp --connect` | Nothing; it starts no browser |

<details>
<summary>Technical details: the cache folder</summary>

The tool keeps the checked build in a cache folder that every project on the computer shares, with the hash that it checked. A copy in that folder without that record downloads again. The [command-line tool's page](../cli/null3d.md#chrome-for-testing) says where the folder is.

</details>

`check-addon` reads the allocations of an add-on's own code by asking the browser it started for a
heap profile. That browser listens on a loopback address on this machine, and the tool talks to it
over that address and its debugging socket. Nothing leaves the machine, and no address is a server
the tool chooses.

With `--url`, the `bench start` command downloads the engine core of the page that it measures a second time, from the address on your site that the page took it from ([core-size.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/bench/core-size.js)). It compresses that copy on your computer to compare the sizes.

The `mcp` command talks to the agent over its standard input and output. By default it serves the page and drives the browser on this machine, as `shot` does.

- `--url` opens the dev server at the address that you give.
- `--connect` attaches to the Chrome debugging endpoint at the address that you give, and starts no browser, so it downloads no Chrome.

Either address may be on another machine. The command contacts no other address of its own choice.

A command that builds the page also runs the build's one download, the engine's generated shader modules, as the section above says. Set `NULL3D_ENGINE_SHADERS` on that command to keep the tool's whole run off every network.

## Check the claim

Send a policy that allows only the page's own origin. The engine still runs:

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'
```

A request to another origin would fail, and the browser console would name the address. [Hosting](hosting.md#content-security-policy) gives the full policy and the error for a missing part.

## Related pages

- [Hosting and cross-origin isolation](hosting.md): the headers, CORS and CSP.
- [The CDN build](cdn.md): a page with no bundler.
- [The asset pipeline](../guides/assets-pipeline.md): the files that the asset tool writes.
- [Ship only the shaders you draw with](../guides/shader-builds.md): the shader list that a build writes.
- [Page API: start data](../api/page.md#start-data): what the page reports to the engine.
