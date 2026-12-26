---
id: getting-started/hosting
title: Hosting and cross-origin isolation
summary: "The headers that let the engine use threads, its files on your host or a CDN, and the single-threaded fallback."
---

# Hosting and cross-origin isolation

null3D runs on worker threads that share memory, and browsers allow shared memory only on pages that are cross-origin isolated. A page becomes isolated when its server sends two HTTP headers. Without them the engine still runs, on one thread.

<details>
<summary>Technical details: Hosting and cross-origin isolation at a glance</summary>

```mermaid
flowchart TD
    load["The page loads the engine"] --> check{"crossOriginIsolated<br/>is true?"}
    check -- "yes" --> threaded["Threaded build<br/>sketch, render and job workers share memory"]
    check -- "no" --> single["Single-threaded build<br/>the same code on one thread"]
```

</details>

Two guides cover the tasks that build on these headers: [offline play](../guides/offline-play.md) and [Electron apps](../guides/electron.md).

## The two headers

Send these on the HTML page's response:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Chrome and Firefox also accept `Cross-Origin-Embedder-Policy: credentialless`, which loads files from other sites without cookies instead of requiring each file to opt in. Safari does not support `credentialless`, so a page that must run threaded in Safari uses `require-corp`.

The null3D Vite plugin sends both headers on the dev server and on `vite preview` ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)).

To check a page, open the browser console and read `crossOriginIsolated`. It is `true` on an isolated page. The engine also reports the mode in `engine.capabilities.threaded`.

## Two builds

A WebAssembly module built for shared memory cannot load on a page without it, so null3D ships two builds. The engine's loader reads `crossOriginIsolated` and fetches the matching one ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts), [loader.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/loader.ts)), so you never pick a build yourself.

| Build | Loaded when | What you get |
| --- | --- | --- |
| Threaded | The page is isolated | Sketch code and rendering in workers, with parallel job workers |
| Single-threaded | Any other case | The same API and features, with one engine at a time. The sketch, the engine and the drawing all run on the page's main thread. |

Long work in a sketch's setup then blocks scrolling, taps and the page's own scripts. Split it into slices of a few milliseconds, and test the page without the headers on a mid-range phone.

In the single-threaded build, a page runs one engine at a time. A second `createEngine` fails with [E1415](../errors/E1415.md) until the first stops. Draw several views with one engine ([Multiple views](../guides/multiple-views.md)).

The single-threaded build is fully supported. Use it where you cannot set headers, such as some game portals and embeds.

A game starts in either build. Do not gate its Play button on `crossOriginIsolated`, and do not offer a single-threaded mode of its own: the engine falls back by itself. Read `engine.capabilities.threaded` to record which build a run used.

## Headers on common hosts

Netlify and Cloudflare Pages read a `_headers` file at the root of the site:

```text
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

Vercel reads `vercel.json`:

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
        { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" }
      ]
    }
  ]
}
```

nginx:

```nginx
add_header Cross-Origin-Opener-Policy same-origin always;
add_header Cross-Origin-Embedder-Policy require-corp always;
```

GitHub Pages cannot send custom headers, so a null3D page there runs single-threaded.

Where a page embeds other sites, send `Document-Isolation-Policy: isolate-and-credentialless` in place of the two headers, as [Pages that embed other sites](#pages-that-embed-other-sites) explains. In `_headers`:

```text
/*
  Document-Isolation-Policy: isolate-and-credentialless
```

On Vercel, give one header entry that key and value in place of the two. In nginx, use `add_header Document-Isolation-Policy isolate-and-credentialless always;`.

## What isolation changes

`Cross-Origin-Opener-Policy: same-origin` cuts the link between your page and any cross-origin window it opens. A sign-in flow that opens a popup on another site and waits for a message through `window.opener` stops working. Check such flows before you turn isolation on. Under `require-corp`, files from other origins also need to opt in, as [Files from other sites](#files-from-other-sites) explains.

## Files from other sites

With `require-corp`, the browser loads a file from another origin only when that file allows it. This covers models, textures, fonts and scripts from a CDN or a separate asset domain. Each such file needs one of these:

- A CORS response (`Access-Control-Allow-Origin`) to a request in CORS mode. `fetch` uses CORS mode for other origins by default.
- The header `Cross-Origin-Resource-Policy: cross-origin`.

Files from the page's own origin need nothing.

## Pages that embed other sites

The two headers also restrict the frames on a page. A booking calendar or a payment form from another site can stop loading. Where you cannot change that site, send this header in place of the two:

```http
Document-Isolation-Policy: isolate-and-credentialless
```

It isolates the page alone, so its frames load as before. Chrome for desktop isolates the page from version 137, and Chrome for Android from version 146. Firefox and Safari ignore the header, so the engine runs single-threaded there.

The page's own scripts, worker scripts and `.wasm` files need no header of their own. A cross-origin file that the page loads without CORS loads without its cookies and credentials. With `isolate-and-require-corp` in place of `isolate-and-credentialless`, cross-origin files need CORS or `Cross-Origin-Resource-Policy`, as [Files from other sites](#files-from-other-sites) explains. Files on a CDN that the page loads in CORS mode, such as the engine's build files, still need the CDN's CORS header.

## Content-Security-Policy

The engine starts under a strict policy ([wasm.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/wasm.ts), [worker-start.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/worker-start.ts)). Send this one, or add its parts to your own:

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'
```

- `script-src 'self' 'wasm-unsafe-eval'`: the engine core, the meshopt and Draco decoders and the KTX2 transcoder are WebAssembly, and a policy blocks WebAssembly unless it holds `'wasm-unsafe-eval'`. This keyword allows WebAssembly and no JavaScript `eval`. Without it, `createEngine` rejects with [E1418](../errors/E1418.md). The engine needs no `'unsafe-eval'`.
- `worker-src 'self'`: the engine's sketch, render, job and probe workers, and its helper workers. These are the glTF loader's worker, the panorama worker for HDR and EXR files and for environments from pixels and the task worker.
- `connect-src`: the engine downloads its `.wasm` files and your sketch module from the page's origin, which `default-src 'self'` allows. Add the origin of each CDN that your sketch loads models or textures from.

The engine needs no inline script and no inline style. It sets styles from code, which a policy does not block. A page's own inline `<style>` element needs `style-src 'self' 'unsafe-inline'`.

A worker follows the policy of its own script's response, not the page's. A host that sends the header on every file, as the examples above do for the isolation headers, applies the same policy to the workers.

## The engine's files on a CDN

A page can also load the engine from a CDN with no build step of its own. [A page with no bundler: the CDN build](cdn.md) gives that page, and the build folder it imports.

The production build's files, `dist/assets/`, may come from another origin than the HTML page, such as a CDN. Point Vite's `base` option at the CDN, and serve the HTML page from your own origin:

```ts
// vite.config.ts
export default defineConfig({ base: 'https://cdn.example.com/my-game/', plugins: [null3d()] });
```

A browser starts a worker only from a script of the page's own origin. So for each worker, the engine makes a small script in the page's memory, at a `blob:` address, which has the page's origin ([worker-start.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/worker-start.ts)). That script imports the worker's real script from the CDN. You copy no worker file to your own origin.

A worker's script from another origin gets one try. When it does not load, the engine starts no second copy, as it does for a script on the page's own origin. The start then fails, and the error names the cause that the engine found. If the script of the worker that tests the graphics device is lost, the start goes on, and the page draws on its own thread. A very slow line can cause both. Your page can offer a reload.

The CDN must send this header on every file of the build: the scripts, the workers' scripts and the `.wasm` files.

```http
Access-Control-Allow-Origin: *
```

It may name the page's origin in place of `*`. `Cross-Origin-Resource-Policy` alone does not serve, because the engine imports modules and downloads `.wasm` files in CORS mode. The HTML page still sends the two isolation headers. Without them the engine runs single-threaded, as on any host.

The CDN also sends each `.wasm` file with `Content-Type: application/wasm`, and lets browsers keep it. Chrome then keeps the compiled engine core between visits ([Let Chrome keep the compiled core](#let-chrome-keep-the-compiled-core)).

A worker that starts from a `blob:` address follows the page's policy. Add these parts to the page's policy, with your CDN's origin:

```http
Content-Security-Policy: default-src 'self'; script-src 'self' https://cdn.example.com 'wasm-unsafe-eval'; worker-src 'self' blob: https://cdn.example.com; connect-src 'self' https://cdn.example.com
```

- `blob:` in `worker-src`: the engine starts each worker from a `blob:` address.
- The CDN in `worker-src`: Firefox checks the modules that a worker imports, such as your sketch, against `worker-src`.
- The CDN in `script-src`: the page's and the workers' scripts come from there.
- The CDN in `connect-src`: the engine downloads its `.wasm` files from there.

When an item is missing, `createEngine` rejects with a code that names it, or a load that needs a file from the CDN does:

| Missing | Error |
| --- | --- |
| `blob:` or the CDN in `worker-src`, or the CDN in `connect-src` | [E1422](../errors/E1422.md), which names the directive |
| `Access-Control-Allow-Origin` on a file | [E1423](../errors/E1423.md), which names the CDN |
| `'wasm-unsafe-eval'` in `script-src` | [E1418](../errors/E1418.md) |

Without the CDN in `script-src`, the browser blocks the page's own script before the engine runs, and the browser's console names the directive.

[Desktop apps with Electron](../guides/electron.md) shows how to serve the build from a custom scheme that isolates the page.

## Send the files with Brotli

The engine's shader text compresses well with Brotli, which finds text that repeats far apart. gzip finds only repeats that are close together. So the host's compression changes what a page downloads at its start. On a threaded page, in the default latency mode ([Architecture](../concepts/architecture.md#latency-modes)), the engine's part of the start downloads about:

| The host sends | The engine's JavaScript | The engine core | Together |
| --- | --- | --- | --- |
| Brotli at level 11, its best | 243 KB | 650 KB | 893 KB |
| Brotli at level 4, a common setting for compression on the fly | 303 KB | 836 KB | 1.1 MB |
| gzip at level 9 | 332 KB | 849 KB | 1.2 MB |
| gzip at level 6, a common setting for compression on the fly | 340 KB | 850 KB | 1.2 MB |
| Files as they are | 2.2 MB | 2.1 MB | 4.3 MB |

The figures are for a pipelined page on WebGL2, the largest start. They come from the repository's size report of a production build.

<details>
<summary>Technical details: what the start figures count</summary>

- The JavaScript counts the engine's code for the page and its workers, the WebGL2 renderer, and the largest shader file that a start can load. A WebGPU start downloads about 15 KB less after Brotli. Its shader file is about 19 KB smaller, and its renderer is a little larger.
- The core counts the core's WebAssembly file, 624 KB after Brotli, and its JavaScript glue, 26 KB.
- Neither counts the page's own code or the scene's files.
- A kilobyte here is 1,024 bytes. The browser's network panel counts 1,000 bytes to the kB, so it shows figures about 2% larger.

</details>

The core's WebAssembly file is the start's largest file. A build holds four cores: one for WebGPU and one for WebGL2, each with threads and without. Each visitor downloads the one that their browser needs. Many servers compress only text, and send `.wasm` files as they are. Hosts that send Brotli often compress at a quicker level, so a core that arrives with `br` can still be too large. Compare the size that arrives with the size that Brotli's best level gives:

```sh
bunx @null3d/cli bench start --url https://example.com/ --profile desktop
```

The command downloads the core from the page's host, and prints both sizes ([bench start](../cli/null3d.md#bench-start)). In the browser's network panel, a core at Brotli's best level shows about 500 kB transferred. A live Cloudflare Pages site sent the core of version 0.3.5 as 816 kB, where Brotli's best level gives 640 kB. On a link of 1.44 Mbit/s, those 176 kB take about 1 second.

Netlify, Cloudflare Pages and Vercel send Brotli to browsers that accept it, at a level that they choose. GitHub Pages sends gzip only. nginx sends gzip with its own module, and Brotli with the `ngx_brotli` module.

### Compress the files in the build

Set the plugin's `precompress` option, and a production build writes a copy of each file at Brotli's best level beside it, with `.br` after its name ([precompress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/precompress.ts)):

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [null3d({ precompress: true, shaders: { list: 'shader-permutations.txt' } })],
});
```

- The copies cover scripts, styles, WebAssembly, JSON, SVG, glTF and text files of 1 KB or more that Brotli shrinks by at least 5%. Pages have no copy, since a host may change them.
- Give the build a [shader list](../guides/shader-builds.md) too. Without one, a build holds every shader file of the engine, which takes very long to compress. The copies then leave the engine's shader files out, and the build says so.
- The build of a scene with 10 custom materials wrote 630 copies in about a minute, 6.2 MB in place of 66 MB.

The copies change nothing until the host sends them. A host must send a copy with the type of the original file and `Content-Encoding: br`, and only to a browser whose `Accept-Encoding` holds `br`.

#### Cloudflare Pages

Rules in a `_headers` file cannot do this: they send the same file to every browser, and Cloudflare would compress the copy once more. A Pages Function can. Put this file at `functions/assets/[[path]].js`, beside the folder that you deploy:

```js
export async function onRequestGet({ request, env, next }) {
	// Cloudflare rewrites the request's own header, and keeps what the browser sent in `cf`.
	const accepted = request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding') ?? '';
	const plain = await next();
	if (plain.status !== 200 || !/\bbr\b/.test(accepted) || request.headers.has('Range')) return plain;
	const address = new URL(request.url);
	address.pathname += '.br';
	const packed = await env.ASSETS.fetch(new Request(address));
	// A site with no 404 page answers a missing file with its home page.
	const type = packed.headers.get('Content-Type') ?? '';
	if (packed.status !== 200 || type.startsWith('text/html')) return plain;
	await plain.body?.cancel();
	// The first answer has the file's type and the headers of the `_headers` file.
	const headers = new Headers(plain.headers);
	headers.delete('Content-Length');
	headers.set('Content-Encoding', 'br');
	headers.append('Vary', 'Accept-Encoding');
	return new Response(packed.body, { headers, encodeBody: 'manual' });
}
```

An engine folder that a site of another build serves, such as `/scene/`, needs the function at that path: `functions/scene/[[path]].js`, with `/scene/*` below.

Then limit the function to the build's files, with a `_routes.json` at the root of the folder that you deploy:

```json
{ "version": 1, "include": ["/assets/*"], "exclude": [] }
```

- `encodeBody: 'manual'` tells Cloudflare that the bytes are compressed already.
- Each request for a file under `/assets/` counts as one call of a function, against your plan's limit. A browser that keeps the files asks for each one once.
- On a live Cloudflare Pages preview, a browser that accepts Brotli got the build's own copy of the core, 495,173 bytes on WebGL2 and 500,661 on WebGPU, on the release that follows 0.3.5. It came as `application/wasm`, with the headers of `_headers` kept. A client that accepts gzip alone got gzip, and one that accepts neither got the file as it is. A missing file still gave status 404. Check your own site with `bench start --url` after you deploy.

#### nginx

Send the copies with `brotli_static on;`. Without the plugin's option, compress the files once when you deploy them, with `brotli -q 11` on each file in `dist/assets/`, the `.wasm` files included. nginx's own gzip compresses only the types that `gzip_types` lists, so add `application/wasm` there.

The null3D Vite plugin's own servers compress with Brotli too ([compress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/compress.ts)), as [During development](#during-development) says. [A fast start](../guides/start-time.md) gives the other steps that shorten a start.

## Publish the third-party notices

The engine and some add-ons ship code from other projects, under their licenses. A production build with the null3D Vite plugin collects every package's notices into `null3d-third-party-notices.txt` beside the page ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)). Keep that file with the build when you publish it, or show its text in your game's credits.

[Third-party notices](third-party-notices.md) lists every part and its license.

## Caches between visits

A repeat visit starts sooner when the browser keeps what the first visit downloaded and made. Eight caches do that, and each keeps something else:

| Cache | What it keeps | Who sets it up |
| --- | --- | --- |
| The HTTP cache | The build's files: the engine, its workers, the shaders and your own files | The host, with the headers below |
| Chrome's code cache | The machine code that Chrome compiled from the engine core | Chrome, for each `.wasm` file that the host sends as `application/wasm` and that the HTTP cache keeps ([Let Chrome keep the compiled core](#let-chrome-keep-the-compiled-core)) |
| A service worker's cache | Every file the game needs, so it plays with no network | Your game, as [Offline play](../guides/offline-play.md) shows |
| The cache of derived data | Data that the engine and add-ons make from files, such as transcoded KTX2 textures and parsed glTF models, and data that your sketch makes itself | The engine, with no setup ([derived-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/derived-cache.ts), [indexed-db-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/indexed-db-cache.ts)). `assets.cache` gives your sketch its own namespace, and `defineSketch`'s `cache` option takes a store of your own or `false` ([Caching](../api/assets.md#caching)) |
| The stored calibration | The quality preset that the device held, or that the player picked | The engine, in `localStorage` ([Quality presets](../concepts/quality-presets.md#after-the-calibration)) |
| The stored pipeline list | Which GPU pipelines the first frame needed, so the next start builds them while it loads | The engine, in `localStorage` ([Loading screens](../guides/loading-screens.md#repeat-visits)) |
| The build order | The answer that this browser builds WebGPU pipelines one after another, so the next start hands it two at a time from its first one | The engine, in `localStorage` |
| The back/forward cache | The whole running page, for the browser's back and forward buttons | The browser ([Content pages](../guides/content-pages.md#second-visits-and-navigation)) |

The HTTP cache and a service worker's cache keep files, so a repeat visit downloads less. The code cache and the cache of derived data keep the work done on those files, so a repeat visit skips it. A page whose KTX2 files are all in it never downloads the transcoder, and a repeat load of a model skips the parse. The browser can delete any of them to free space, and the engine then downloads or makes the data again.

## Let browsers keep the build files

Every engine thread loads its own copy of its script and of the core's loader. When the host lets the browser keep those files, each copy after the first comes from the cache. When the host asks the browser to check each file again, the copies wait for one another, one round trip each. A computer with many cores starts many threads, and on a slow phone connection one round trip can take more than half a second.

With worker threads, the sketch worker imports the sketch module while the engine core downloads. The page also downloads the job worker's script then, and the job workers that start later take it from the cache. That saves a round trip only when the host lets the browser keep the file.

A sketch that names its files in the `downloads` option of `defineSketch` starts them as soon as its module has loaded ([The download list](../api/sketch.md#the-download-list)). The engine's own files, such as the first frame's shaders, then still find a free connection.

<details>
<summary>Technical details: listed downloads over HTTP/1.1 and HTTP/2</summary>

Over HTTP/1.1 a browser opens at most six connections to one server, and each large file holds one until it has arrived. So two listed files download at a time, and four at most while the setup's loads wait for them. Over HTTP/2 every request shares one connection. The listed files ask for low priority there, so a server that follows priorities sends the engine's own files first.

</details>

Vite names its own files in `assets/` with a hash of their content. The null3D plugin does the same for the shader copies and the tables of shared shader paragraphs that it emits. Such a file under a given name never changes, and a changed file has a new name.

A script that names a shader copy also takes a new name when the copy changes.

A page that is already open still asks for the files of its own build, such as the shaders of a feature that it uses for the first time. Keep each earlier build's files in `assets/` on the host while a browser may still run that build's page. Without such a file, the engine warns and draws without that shader.

Serve one build's files together. Serve them with a long cache lifetime, and serve the HTML page so that browsers check it each time:

```text
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/*.html
  Cache-Control: no-cache
```

That is the `_headers` form for Netlify and Cloudflare Pages. In nginx, add `add_header Cache-Control "public, max-age=31536000, immutable" always;` inside a `location /assets/` block. The Vite plugin's preview answers with these headers ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)).

Send no `Vary: Origin` header with the build's files when they come from the page's own origin. A worker's request for a module carries an `Origin` header that the page's own download of the same file does not. With `Vary: Origin`, the browser then checks the file again, one round trip, instead of taking its copy. A CDN that answers with `Access-Control-Allow-Origin: *` needs no `Vary: Origin` either.

### Let Chrome keep the compiled core

The engine core is about 1.6 MB of WebAssembly, and the browser compiles it as it downloads. Chrome then keeps the machine code that it compiled, beside the file in the HTTP cache. A repeat visit that takes the core from the HTTP cache reads that code and skips most of the compile. The engine loads its other `.wasm` files, such as the KTX2 transcoder, the same way. Chrome keeps the code only when the host does both of these:

- Send each `.wasm` file with `Content-Type: application/wasm`, with nothing after it. Chrome refuses a parameter such as `; charset=utf-8`. Most hosts send this type already. To check, read the headers with `curl -I` and the address of a `.wasm` file in your build's `assets/` folder.
- Let the HTTP cache keep the file, as the headers above do. A file served with `no-cache` keeps its code too, when the server answers the browser's check with `304 Not Modified`. A file served with `no-store` keeps nothing.

With another type the engine still starts: it compiles the file as it downloads, but Chrome compiles it again on each visit.

Chrome writes the code while the page runs, not when the download ends. It first compiles each function quickly, and optimizes the functions that run most. The engine keeps optimizing for its first seconds, so a repeat visit gains only after an earlier visit ran the engine for a while. Chrome 157 and later keep it; Chrome 156 and earlier rarely do.

<details>
<summary>Technical details: when Chrome writes the compiled core</summary>

Once Chrome has new optimized code, it waits until no further function has been optimized for two seconds. It then writes that code. With 1 MB of new optimized code, it writes at once.

On the engine's test page in Chrome 158, the write came about 6 seconds after the first frame. A repeat visit that read it compiled none of the core again, and its optimizing work fell from about 110 ms to 30 ms. In the engine's startup benchmark at full speed, a repeat visit that read the compiled core finished its first frame at 160 ms. Without it, the first frame took 176 to 180 ms. It compiled 3 of the core's functions again, against 273.

Chrome 156 and earlier have a fault in this wait, which can put the write off for up to about half an hour.

</details>

[Offline play](../guides/offline-play.md) shows the service worker that caches the game's files.

## During development

The null3D Vite plugin sends both isolation headers on every response from `vite` and `vite preview` ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)). That includes the `.wasm` files and the worker scripts. `vite preview` also lets the browser keep the hashed files in `assets/`, as a well-set host does.

Both servers compress what a phone or tablet on the network downloads, with Brotli, or with gzip for a browser that lacks Brotli ([compress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/compress.ts)).

<details>
<summary>Technical details: what the dev server and the preview compress</summary>

The dev server compresses its answers to every request from another device, and leaves requests over `localhost` as they are. The preview compresses the build's scripts, WebAssembly, glTF models and other text for every request. After its first answers, it compresses each file again at Brotli's best level while no request waits. Later visits then download the same sizes as from a host that compresses its files ahead of time.

</details>

Serve every development page and every preview over HTTPS. The exception is a page on `localhost` or `127.0.0.1`, which is a secure context already. A phone or tablet reaches the page over a network address, and that address needs HTTPS. Without a secure context the engine runs single-threaded and falls back to WebGL2, with no error. WebGL2 runs every preset, but with less of the GPU's help.

HTTPS alone does not give a test browser WebGPU. Playwright's default headless Chromium reports `navigator.gpu` but offers no adapter without `--enable-unsafe-webgpu`, so the engine draws WebGL2. A suite that asserts state passes on either path. [Testing your sketch](../guides/testing.md#the-browser-and-the-gpu-path) says when a test needs WebGPU, and gives the switches for a machine with no GPU.

An Android phone connected by USB can reach your computer's `localhost` through `adb reverse tcp:5173 tcp:5173`.

To test on a phone or tablet over your local network, add a local certificate. Make one with [mkcert](https://github.com/FiloSottile/mkcert), for `localhost` and your computer's network name:

```sh
mkdir certs
mkcert -cert-file certs/cert.pem -key-file certs/key.pem localhost my-computer.local
```

Keep the `certs` folder out of version control, because it holds a private key. Turn on the plugin's `https` option, and the dev server serves HTTPS on your local network:

```ts
// vite.config.ts
export default defineConfig({ plugins: [null3d({ https: true, certDir: 'certs' })] });
```

Without `certDir`, the plugin reads `cert.pem` and `key.pem` from `target/dev-cert` in the project.

With `https` on, the server listens on every network your computer is in. To keep it on your computer alone, set `server.host` to `'127.0.0.1'` in `vite.config.ts`, or start it with `vite --host 127.0.0.1`.

The plugin serves this HTTPS over HTTP/1.1, because Safari on an iPad sometimes stops over HTTP/2. For other browsers, the `http2: true` option serves HTTP/2, which sends every request at once.

<details>
<summary>Technical details: why HTTP/2 loads the dev server faster</summary>

The dev server sends each module as its own file, and every engine thread loads its own copy of each. So a page asks for hundreds of files, and HTTP/1.1 sends six at a time.

</details>

The device must trust mkcert's root certificate. `mkcert -CAROOT` prints its folder. Copy `rootCA.pem` to the device and install it. On an iPhone or iPad, also turn on full trust in Settings > General > About > Certificate Trust Settings.

Install the root certificate on every device that tests a page. A browser without it shows a warning; accepting the warning stops Chrome caching any file from the site. Every reload is then as slow as a first visit, and every timing of a start is wrong.

The dev server also asks the browser to check every module on each load. So time a start only on a production build that a host serves, as [A fast start](../guides/start-time.md#test-a-production-build) explains.

## Related pages

- [Architecture: threads and the frame](../concepts/architecture.md): what the worker threads do.
- [GPU tiers and backends](../concepts/backends.md): which browsers get WebGPU.
- [Offline play](../guides/offline-play.md): a service worker that lets the game play with no network.
- [Desktop apps with Electron](../guides/electron.md): the custom scheme that isolates an app's page.
- [A fast start](../guides/start-time.md): what a host, a page and a sketch do for a fast start.
