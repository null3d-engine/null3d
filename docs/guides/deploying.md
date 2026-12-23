---
id: guides/deploying
title: Deploying
summary: "Headers on common hosts; HTTP/2; asset caching; size budgets."
---

# Deploying

A null3D project ships as the static files of a Vite production build. This page lists what the host must do with those files, so that the engine runs on worker threads and starts fast. [Hosting and cross-origin isolation](../getting-started/hosting.md) explains each step in full.

<details>
<summary>Technical details: Deploying at a glance</summary>

```mermaid
flowchart LR
    build["bunx vite build<br/>with the null3D plugin"] --> dist["dist/<br/>the page, assets/, notices"]
    dist --> host["The host sends<br/>the two headers"]
    host --> cache["Long cache lifetime<br/>for assets/"]
    host --> brotli["Brotli for every file,<br/>.wasm included"]
```

</details>

## Build for production

```sh
bunx vite build
bunx vite preview
```

`bunx vite build` writes the build to `dist/`. The null3D Vite plugin ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)) compiles the sketch for its worker, ships the engine's WebAssembly core and drops the engine's development checks. It also writes these files beside the page:

| File | What it is for |
| --- | --- |
| `null3d-third-party-notices.txt` | The licenses of the code that the engine ships. Publish it with the build, or show its text in your credits ([Third-party notices](../getting-started/third-party-notices.md)). |
| `null3d-files.json` | The list of the build's files, for a service worker that caches the game for offline play ([Offline play](offline-play.md)). It also names the files for the head of a page that Vite does not build ([Start the downloads from the page's head](existing-websites.md#start-the-downloads-from-the-pages-head)). The plugin writes it in [offline.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/offline.ts). |

`bunx vite preview` serves the build with the same headers and caching as a well-set host. Test a start there, never on the dev server ([A fast start](start-time.md#test-a-production-build)).

## Add null3D to an existing website

A website that has its own build, or a game whose page module another build makes, can take null3D as one folder of static files. [Add null3D to an existing website](existing-websites.md) gives the folder's Vite build and the page's load of it. It also covers state, navigation and the shader list.

## Send the two headers

Worker threads need the page to be cross-origin isolated. The host sends two headers with the page:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

[Headers on common hosts](../getting-started/hosting.md#headers-on-common-hosts) gives the file or setting for each host. Without the headers, the engine loads its single-threaded build. The page still runs, with the same API and features, on one thread.

In the single-threaded build, a page runs one engine at a time. A second fails with [E1415](../errors/E1415.md) until the first stops, so draw several views with one engine ([Multiple views](multiple-views.md)). Files from other sites need CORS or `Cross-Origin-Resource-Policy` headers under isolation ([Files from other sites](../getting-started/hosting.md#files-from-other-sites)).

Serve the page over HTTPS. WebGPU and shared memory need a secure page. Over plain HTTP, the engine draws with WebGL2. Playwright's default headless Chromium draws WebGL2 without `--enable-unsafe-webgpu`, and [Testing your sketch](testing.md#the-browser-and-the-gpu-path) says when a test needs WebGPU.

## Let browsers keep the files

Vite names the files in `assets/` with a hash of their content, so a file under a given name never changes. Let browsers keep those files for a year, and have them check the HTML page on each visit. Send `.wasm` files with `Content-Type: application/wasm`, so Chrome keeps the compiled core. [Hosting](../getting-started/hosting.md#let-browsers-keep-the-build-files) gives the headers for each host, and its [compiled core](../getting-started/hosting.md#let-chrome-keep-the-compiled-core) section gives the rule.

## Compress with Brotli

Brotli shrinks the engine's files more than gzip does, because the engine's shader text repeats far apart. Compress every file of the build, `.wasm` included ([compress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/compress.ts)). [Send the files with Brotli](../getting-started/hosting.md#send-the-files-with-brotli) gives each host's settings and the sizes that a start downloads.

A host that compresses on the fly often uses a quicker level, and then the engine's core arrives about a quarter larger. Compare the core's size with Brotli's best level, with `bunx @null3d/cli bench start --url` and your page's address. The Vite plugin's `precompress` option writes copies at the best level, for hosts that can send them ([Compress the files in the build](../getting-started/hosting.md#compress-the-files-in-the-build)).

## Serve over HTTP/2

Over HTTP/1.1, a browser opens at most six connections to a host. The page, every engine worker and every download share them, and one large model holds a connection while the rest wait. Over HTTP/2 or HTTP/3, one connection carries every request at once.

Cloudflare Pages, Netlify, Vercel and most CDNs serve HTTP/2. On a host of your own, turn on HTTP/2 or HTTP/3. The browser's network panel shows `h2` or `h3` in each request's Protocol column.

The null3D Vite plugin serves its dev server over HTTP/1.1, because Safari on an iPad can stall over HTTP/2. Its `http2: true` option serves HTTP/2 there for other browsers ([During development](../getting-started/hosting.md#during-development)). [A fast start](start-time.md#serve-over-http2) gives the gain that HTTP/2 made on a simulated phone link.

## Size budgets

A page's start downloads the engine, then the files of the first view. [Send the files with Brotli](../getting-started/hosting.md#send-the-files-with-brotli) gives the engine's own figures. Keep the rest of the start small:

| Part | Budget or limit | How to check it |
| --- | --- | --- |
| Your own models and textures | Your choice | `bunx @null3d/cli assets optimize --report report.json` |
| An add-on's files after the start | The budgets of the `sizes` gate | `bunx @null3d/cli check-addon` |

The host stores the shader files of both GPU paths, and a page downloads one path's. A build that ships a subset copies no files of the paths it leaves out. That saves most of the shader set's size in the app package, the installer and the host. The start stays the same.

A visitor who downloads the whole app also downloads less: an Electron installer, a zip of the site, or the files that a service worker caches. [Ship a subset of the GPU paths](shader-builds.md#ship-a-subset-of-the-gpu-paths) gives the measured sizes.

`assets optimize` makes models and their textures smaller, and its report warns for each quality preset whose texture memory a model passes ([The budget report](assets-pipeline.md#the-budget-report)). Phones and tablets start at the Low and Medium presets, which give textures less memory.

To shorten the start, begin the first view's downloads at the top of the setup. Draw the first frame before the large models arrive ([A fast start](start-time.md)).

## Check the deployed page

1. Open the deployed page, and read `crossOriginIsolated` in the browser's console. It is `true` when the headers arrived.
2. Read `engine.capabilities.threaded` and `engine.capabilities.tier` in your page, to see which build and GPU path the engine took.
3. In the network panel, check that the `.wasm` files arrive compressed, with `Content-Type: application/wasm`. The engine's core is about 640 kB at Brotli's best level.
4. Reload the page. The files in `assets/` should come from the cache, with no request to the host.
5. Open the page on a phone, over the deployed HTTPS address. [Choose the devices that your game supports](choose-devices.md) shows how to test on more devices, and how to name them in a store.

## Related pages

- [Choose the devices that your game supports](choose-devices.md)
- [Hosting and cross-origin isolation](../getting-started/hosting.md)
- [Add null3D to an existing website](existing-websites.md)
- [Offline play](offline-play.md)
- [Desktop apps with Electron](electron.md)
- [A fast start](start-time.md)
- [Network use](../getting-started/network-use.md)
- [A page with no bundler: the CDN build](../getting-started/cdn.md)
- [Phones and tablets](phones.md)
