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
| `null3d-files.json` | The list of the build's files, for a service worker that caches the game for offline play ([Offline play](offline-play.md)). The plugin writes it in [offline.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/offline.ts). |

`bunx vite preview` serves the build with the same headers and caching as a well-set host. Test a start there, never on the dev server ([A fast start](start-time.md#test-a-production-build)).

## Build the engine files into one folder for a game

A game can take null3D's files as one folder: the engine's code, its workers, its cores, its shader modules and the sketch. This suits a game whose page module another build makes. A Vite build with the null3D plugin writes the folder from a two-line entry, and the game's own module imports the entry.

```ts
// engine-entry.ts
export { createEngine } from '@null3d/engine';
export const SKETCH = new URL('./sketch.ts', import.meta.url);
```

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // the folder works from any address
  plugins: [null3d()],
  build: {
    outDir: 'dist/engine',
    modulePreload: false, // the entry is a module that another module imports, not a page
    rollupOptions: {
      input: { entry: 'engine-entry.ts' },
      preserveEntrySignatures: 'exports-only', // keep the entry's exports
      output: { entryFileNames: 'entry.js' },
    },
  },
});
```

The game's module then imports `createEngine` and `SKETCH` from the folder's `entry.js`, and passes `SKETCH` as the `sketch` option. The plugin also writes `null3d-files.json`, which lists the files that the start loads and those of each feature, as [Offline play](offline-play.md) describes.

The shader modules decide most of the folder's size. Copy only the builds of the shader permutation words that the game draws with:

1. Build a development copy of the folder (`bunx vite build --mode development`). A production build ignores `?permutations`, `?gpu` and `?preset`, so a recording of it holds nothing.
2. Record the words from a run of the game's page, as [Build only the shader permutations you draw with](shader-builds.md#build-only-the-shader-permutations-you-draw-with) shows. The game's engine starts on a click, so name its page with `--live` and give the recorder the start control. Serve the game with its development folder, and give the recorder its address: `bunx @null3d/cli shaders record --base http://localhost:8080 --live /game.html --click "#play"`. The recorder's browser drives the page on each GPU path: WebGPU, its compatibility mode and WebGL2.
3. Name the list in the engine folder's config, as `null3d({ shaders: { list: 'shader-permutations.txt' } })`, and build the folder in production again. The build copies only the listed builds, from the release asset. It compiles none of the engine's shaders, and compiles the game's own custom materials, effects and tone curves for the listed words alone. Of those that its add-ons ship compiled, it ships the listed builds alone.
4. Record the states that a player opens, such as each level and menu. Use `--steps` with the game's own steps, `--manual`, or a browser test, as [Ship only the shaders you draw with](shader-builds.md) shows. A single load of the game reaches only its first state.

With null3D 0.1.0's shader set, a small scene drew with 6 words. Its build copied 218 shader files and 17 MB, against 7,597 files and 4,115 MB without a list. Build the set again after each engine upgrade.

The shader modules in a release asset are the full set. A game that builds against that asset without a list copies every module into its files folder. The build then warns with the size that it copied. That can exceed the folder's file and byte limits.

Record again after the game gains a feature that turns on a new word. Check the production build with `bunx @null3d/cli shaders verify`, which drives the pages on every GPU path: WebGPU, its compatibility mode and WebGL2. It fails on a word that the list lacks. The engine skips the pipeline or pass whose word is missing, and reports the word.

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
3. In the network panel, check that the `.wasm` files arrive compressed, with `Content-Type: application/wasm`.
4. Reload the page. The files in `assets/` should come from the cache, with no request to the host.
5. Open the page on a phone, over the deployed HTTPS address.

## Related pages

- [Hosting and cross-origin isolation](../getting-started/hosting.md)
- [Offline play](offline-play.md)
- [Desktop apps with Electron](electron.md)
- [A fast start](start-time.md)
- [Network use](../getting-started/network-use.md)
- [A page with no bundler: the CDN build](../getting-started/cdn.md)
- [Phones and tablets](phones.md)
