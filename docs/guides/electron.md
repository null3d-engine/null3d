---
id: guides/electron
title: Desktop apps with Electron
summary: "Ship a null3D game in an Electron app, with the isolation headers that let the engine run on worker threads."
---

# Desktop apps with Electron

Electron ships Chromium, so a null3D game runs in it as it runs in Chrome. The threaded build needs the same [cross-origin isolation](../getting-started/hosting.md) as on a website. Two common setups do not give it:

- `win.loadFile('index.html')` opens the page at a `file://` address. Such a page cannot be isolated, so the engine runs single-threaded. With Vite's default `base`, the window also stays blank: the page's script addresses start with `/`, which a `file://` page reads from the root of the disk.
- A Chromium switch that turns on `SharedArrayBuffer` does not help. `crossOriginIsolated` stays `false`, and the engine reads that value to choose its build.

Serve the production build from a custom scheme, and send the two headers on each response. This main process serves the `dist/` folder that `bunx vite build` writes at `app://game/`. It needs Electron 25 or later, which has `protocol.handle`:

```js
// main.js (Electron main process)
const { app, protocol, net, BrowserWindow } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Call this before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

app.whenReady().then(() => {
  const root = path.join(__dirname, 'dist');
  protocol.handle('app', async (request) => {
    const file = path.join(root, decodeURIComponent(new URL(request.url).pathname));
    if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(response.body, { status: response.status, headers });
  });
  new BrowserWindow({ width: 1280, height: 720 }).loadURL('app://game/index.html');
});
```

Each of the three privileges is necessary:

- `standard` makes the scheme's addresses work as `https:` addresses do, with an origin. Without it, the browser refuses to start the engine's workers, and `createEngine` rejects with [E1405](../errors/E1405.md).
- `secure` makes the page a secure context, which isolation and WebGPU need. Without it, the page is not isolated, and the engine runs single-threaded.
- `supportFetchAPI` lets the engine download its `.wasm` files with `fetch`. Without it, `createEngine` rejects with [E1406](../errors/E1406.md).

The `startsWith` check refuses an address that points outside `dist/`. The game's own files come from the same scheme, so they need no other header. A file from a website, such as a model on a CDN, needs CORS or CORP headers, as [Files from other sites](../getting-started/hosting.md#files-from-other-sites) says.

To check the app, open its developer tools and read `crossOriginIsolated` in the console, or read `engine.capabilities.threaded` in the page's code. Both are `true` when the engine runs threaded.

An app that controls its browser frame can ship a subset of the GPU paths, which saves most of the shader set's size in its package and installer. Electron's Chromium draws with WebGPU where the device and its driver allow it, and that differs by operating system and Chromium version. Check each system that the app ships on, and test the built app there, before you rely on WebGPU alone ([Ship a subset of the GPU paths](shader-builds.md#ship-a-subset-of-the-gpu-paths)).

## Related pages

- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that isolation needs.
- [Deploying](deploying.md): the build, the headers and the cache.
