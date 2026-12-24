---
id: guides/existing-websites
title: Add null3D to an existing website
summary: "Build the engine and sketch as static files, load them from a page your site builds, start the downloads from its head, pass state, handle navigation, record the shader list and choose the isolation header."
---

# Add null3D to an existing website

An existing website keeps its own build: Gatsby, Next.js, webpack or none at all. null3D needs no bundler in that build. A small Vite build writes the engine, its workers, its cores, its shader modules and the sketch into one folder of static files. The site serves that folder as it serves its other static files.

To add a scene to a product or marketing page, read [3D scenes on content pages](content-pages.md) too. That page covers the fallback page, the stills, the start and pausing.

## Build the engine folder

A Vite build with the null3D plugin turns a two-line entry into the folder. Keep the folder's sources beside the site, such as in `scene/`, with a `package.json` of their own. Install the engine, Vite and the plugin there:

```sh
bun add @null3d/engine
bun add -d vite @null3d/vite-plugin
```

```ts
// scene/engine-entry.ts
export { createEngine } from '@null3d/engine';
export const SKETCH = new URL('./sketch.ts', import.meta.url);
```

```ts
// scene/vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // the folder works from any address
  plugins: [null3d()],
  build: {
    outDir: '../static/scene', // Next.js: ../public/scene
    emptyOutDir: true,
    modulePreload: false, // the entry is a module that another module imports, not a page
    rollupOptions: {
      input: { entry: 'engine-entry.ts' },
      preserveEntrySignatures: 'exports-only', // keep the entry's exports
      output: { entryFileNames: 'entry.js' },
    },
  },
});
```

The entry exports `createEngine` and `SKETCH`. The sketch is an address that the plugin compiles for its worker. `base: './'` makes every file in the folder load from where the folder sits. The fixed name `entry.js` gives the page one address to import, and it is the entry's key in `null3d-files.json` too.

A site that checks its TypeScript as it builds, as `next build` does, also checks this folder. Name the folder in the `exclude` list of the site's `tsconfig.json`, since it has a config of its own.

Run `bunx vite build` in the folder. Build the folder before the site builds, so its static folder holds the files at publish time. `outDir` is relative to the folder's root. Gatsby serves `static/scene`, and Next.js serves `public/scene`. A webpack or other site copies the folder into its output, or into the folder that its server serves. A site with no bundler copies the folder to its web server.

The plugin also writes `null3d-files.json` into the folder. It names the files for the page's head, which [Start the downloads from the page's head](#start-the-downloads-from-the-pages-head) uses. It also lists the files that the start loads and those of each feature, as [Offline play](offline-play.md) describes.

## Load the entry from the page

The site's page creates the engine from the folder's entry. In a site that webpack or Turbopack builds, such as Gatsby or Next.js, the `webpackIgnore` comment stops the bundler from resolving the address. The browser then loads it:

```ts
// page.ts, in the page that shows the scene
const ENTRY = '/scene/entry.js';
const entry = await import(/* webpackIgnore: true */ ENTRY);
const engine = await entry.createEngine({
  canvas: document.querySelector('canvas')!,
  sketch: entry.SKETCH,
});
```

The address is in a constant for TypeScript. TypeScript looks for a module at an address that is written in the `import()` itself. It cannot find one, so a type check fails with TS2307, and `next build` stops. From a constant, the entry's type is `any`.

A site with no bundler uses the same `import()` without the comment. A site that another bundler builds uses its own syntax for an address it must leave alone, or imports from a variable. The folder can sit at a sub-path, such as `/app/scene/entry.js`.

`createEngine` starts the rest of the downloads: the workers, the sketch, and the renderer and shader files for the GPU path that its probe picks. With the tags of [the page's head](#start-the-downloads-from-the-pages-head), those downloads overlap the core's. So call it as soon as the page has its canvas.

## Start before hydration

On a site that React or another framework draws, do not start the engine from `useEffect`, `onMounted` or a similar hook alone. Those run after hydration: after the browser has downloaded the framework and the page's code, and run both. On a phone's first visit, that can take seconds, and the engine's shader builds wait behind them.

Start it from a small script in the HTML that the server sends, right after the canvas. Give the folder's entry one function that starts each canvas once, so the script and the component share one engine:

```ts
// scene/engine-entry.ts
import { createEngine, type Engine } from '@null3d/engine';

const SKETCH = new URL('./sketch.ts', import.meta.url);
const started = new WeakMap<HTMLCanvasElement, Promise<Engine>>();

/** The engine of a canvas, which the first call starts. */
export function startScene(canvas: HTMLCanvasElement): Promise<Engine> {
  let engine = started.get(canvas);
  if (!engine) {
    engine = createEngine({ canvas, sketch: SKETCH });
    started.set(canvas, engine);
  }
  return engine;
}
```

The component renders the canvas and the script, and takes the same engine once it has hydrated:

```jsx
// scene.jsx
import { useEffect, useRef } from 'react';

const ENTRY = '/scene/entry.js';
// The browser runs this as it reads the server's HTML, before the framework arrives. The component
// reports a failed start, so the script leaves the error to it.
const START = `import('${ENTRY}').then((entry) =>
  entry.startScene(document.getElementById('scene'))).catch(() => {});`;

export function Scene() {
  const canvas = useRef(null);
  useEffect(() => {
    import(/* webpackIgnore: true */ ENTRY)
      .then((entry) => entry.startScene(canvas.current))
      .then((engine) => engine.postToSketch('page', 'ready')) // the page's state goes here
      .catch((error) => console.error(error)); // show the fallback here
  }, []);
  return (
    <>
      <canvas id="scene" ref={canvas} suppressHydrationWarning />
      <script dangerouslySetInnerHTML={{ __html: START }} />
    </>
  );
}
```

- The engine writes attributes to its canvas, so the canvas has `suppressHydrationWarning`. React then keeps the canvas as it is.
- After a client-side navigation, the browser does not run a script that the framework adds. The component's own call then starts the engine. It does the same where a Content-Security-Policy blocks inline scripts.
- A loader that moves before hydration must be in the server's HTML too, as a constant string in `dangerouslySetInnerHTML`. React then leaves it to `startScene`, which moves it from `onProgress`. [Keep a stage for the wait after the setup](loading-screens.md#keep-a-stage-for-the-wait-after-the-setup) says which stages it needs.
- A page that shows stills of the scene in place of a loader starts the engine after its first still, and checks the device first ([Start the engine after the first still](content-pages.md#start-the-engine-after-the-first-still)). There, call `startScene` from the page's own check, and leave out the script above and the tags in the page's head.
- React's strict mode mounts a component twice in development. So do not stop the engine in the effect's cleanup at once: wait a moment, and keep it when the same canvas starts again.
- When the visitor leaves the route, detach or destroy the engine ([Handle navigation in a single-page app](#handle-navigation-in-a-single-page-app)). A destroyed engine cannot start again, so `startScene` must then forget its canvas.
- Listen for start progress inside `startScene`, with `onProgress`, because the start is under way before the component exists.
- To check it, record a load in the browser's performance panel. The engine's workers must start before the framework hydrates the page.

## Start the downloads from the page's head

A page that Vite builds gets a small script in its head, the early core script. The script starts the engine core's download as soon as the HTML arrives. It also holds the list of the renderer and shader files that each GPU path needs. Here your site makes the page, so your site adds the script.

Without it, the browser asks for the core only after your page's scripts, the entry and the entry's imports have arrived. With the tags of this section, the browser asks for the core as soon as the page's HTML arrives, while those scripts download.

The build names the files for the head in `null3d-files.json`. Its `head` field has a list for each entry, by the entry's file:

```json
{
  "head": {
    "entry.js": ["assets/early-core-4c1f0e9a.js", "entry.js", "assets/src-tUb5QWNE.js"]
  }
}
```

1. Add the first file as `<script type="module" src="...">`, before the page's other scripts. This is the early core script, the only one that runs early. Do not add `async`: Safari can then run it after the page's own scripts, too late to help.
2. Add each other file as `<link rel="modulepreload" href="...">`. The browser downloads the entry and its imports at once, and runs them when the page imports the entry.

Put the folder's address in front of each path, because the paths are relative to the folder. The file names change with each build, so read the list when the site builds. This helper writes the tags for a site whose build runs JavaScript:

```js
// scene-head.js, which the site's build runs
import { readFileSync } from 'node:fs';

/** The tags for a page that loads the folder's entry from `address`, such as '/scene/'. */
export function sceneHead(folder, address) {
  const { head } = JSON.parse(readFileSync(`${folder}/null3d-files.json`, 'utf8'));
  const list = head['entry.js'];
  if (!list) throw new Error('No head list for entry.js: import @null3d/engine at its top.');
  const [early, ...modules] = list;
  return [
    `<script type="module" src="${address}${early}"></script>`,
    ...modules.map((file) => `<link rel="modulepreload" href="${address}${file}">`),
  ].join('\n');
}
```

In Gatsby, `gatsby-ssr.js` adds the tags to the HTML of the page that shows the scene:

```jsx
// gatsby-ssr.js
const React = require('react');
const { head } = require('./static/scene/null3d-files.json');

exports.onRenderBody = ({ pathname, setHeadComponents }) => {
  if (pathname !== '/product/') return;
  const list = head['entry.js'];
  if (!list) throw new Error('No head list for entry.js: import @null3d/engine at its top.');
  const [early, ...modules] = list;
  setHeadComponents([
    <script key={early} type="module" src={`/scene/${early}`} />,
    ...modules.map((file) => <link key={file} rel="modulepreload" href={`/scene/${file}`} />),
  ]);
};
```

In the App Router of Next.js, a server component calls React's `preinitModule` for the early core script and `preloadModule` for each other file. React writes the tags into the page's head: the script first, then the links in the order of the calls:

```tsx
// app/product/scene-head.tsx, which app/product/page.tsx renders
import { preinitModule, preloadModule } from 'react-dom';
import files from '../../public/scene/null3d-files.json';

export function SceneHead() {
  const list = files.head['entry.js'];
  if (!list) throw new Error('No head list for entry.js: import @null3d/engine at its top.');
  const [early, ...modules] = list;
  preinitModule(`/scene/${early}`, { as: 'script' });
  for (const file of modules) preloadModule(`/scene/${file}`);
  return null;
}
```

React writes the script's tag with `async`. So in Safari it can run after the page's own scripts, and it then downloads nothing.

Use the calls, not `<script>` and `<link>` elements. React also moves such elements into the head, but in Next.js each `modulepreload` link then appears there twice.

- Add the tags only to pages that start the engine as they load. On a page that starts it on a click, the early core script downloads the core for visitors who never click.
- The folder can sit at another address than the page, such as `/app/scene/` or `https://cdn.example.com/scene/`. The early core script finds the core and the start's files from its own address, which `base: './'` makes relative. Files on another origin need the CORS header that [Files from other sites](../getting-started/hosting.md#files-from-other-sites) describes.
- `head` has no list for an entry that loads the engine later, with `import()`, or never. The examples then stop with an error that says so.

## Pass the page's state

The page passes the state it knows before the start in `sketchData`, which the setup reads as `ctx.data`. Later changes go by message: `engine.postToSketch` sends to the sketch, and `page.onMessage` in the sketch receives them. The sketch sends progress and other replies with `page.post`.

```ts
// page.ts
const ENTRY = '/scene/entry.js';
const entry = await import(/* webpackIgnore: true */ ENTRY);
const canvas = document.querySelector('canvas')!;
const theme = () => document.documentElement.dataset.theme ?? 'light';
const running = await entry.createEngine({
  canvas,
  sketch: entry.SKETCH,
  sketchData: { scroll: scrollProgress(), theme: theme() },
  onSketchMessage: (name, value) => {
    if (name === 'progress') showProgress(value as number);
  },
});
window.addEventListener('scroll', () => running.postToSketch('scroll', scrollProgress()), {
  passive: true,
});
```

The `onSketchMessage` option of `createEngine` receives every message from the start of the setup, so progress sent during setup arrives. Register its handler before the start, or use the option, when setup messages matter ([Page API: messages](../api/page.md)).

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch<{ scroll: number; theme: string }>(({ data, page, scene, geometry, materials }) => {
  let scroll = data?.scroll ?? 0;
  let theme = data?.theme ?? 'light';
  const paint = () => scene.setBackground(theme === 'dark' ? '#101820' : '#f4f1ea');
  page.onMessage((name, value) => {
    if (name === 'scroll') scroll = value as number;
    if (name === 'theme') {
      theme = value as string;
      paint();
    }
  });
  page.post('progress', 0.5);
  paint();
  const camera = scene.createPerspectiveCamera({ fov: 45, position: [0, 1.5, 4], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  const cube = scene.createMesh({
    mesh: geometry.box(),
    material: materials.standard({ color: '#4a8cff' }),
  });
  return {
    onUpdate() {
      cube.setRotationEuler(0, scroll * Math.PI, 0);
    },
  };
});
```

[3D scenes on content pages](content-pages.md) shows the scroll-driven camera, the speed check and the fallback stills for a marketing page.

## Handle navigation in a single-page app

Gatsby, Next.js and other single-page sites change routes without a page load. The engine holds its worker threads, GPU resources and scene until you stop it. Choose the call by what the next route needs:

| The view | Call | What happens |
| --- | --- | --- |
| Stays on the page, hidden, off screen or paused | `engine.setPaused(true)`, then `engine.setPaused(false)` | Frames and input stop and resume; the canvas and scene stay |
| Leaves, and the visitor may come back | `engine.detach()` on leave, then `engine.attach(container)` on return | Detach takes the canvas off the page and pauses; attach puts the canvas at the end of `container` and resumes unless a pause holds |
| Leaves for good, or another engine takes the view | `await engine.destroy({ release: true })` | Stops the threads and frees the GPU and shared memory; that engine cannot start again |

Use `setPaused` for a modal, a hidden tab or an off-screen canvas ([Pause when the scene is off screen](content-pages.md#pause-when-the-scene-is-off-screen)). Use `detach` when the visitor moves to another route and may return, and `attach` with the new route's container. On phones and tablets, destroy a detached engine after about 3 minutes away; on desktops, after about 30 minutes ([Second visits and navigation](content-pages.md#second-visits-and-navigation)).

Remove the page's scroll listeners, observers and timers that post to the sketch when the route leaves. Keep the canvas element with the engine while it is detached, so `attach` puts the same canvas back. A view whose engine was destroyed creates a new engine on its next visit.

## Record the shader list

The shader modules decide most of the folder's size. Copy only the builds of the shader permutation words that the site draws with. [Ship only the shaders you draw with](shader-builds.md#build-only-the-shader-permutations-you-draw-with) explains the list and every option of the recorder.

1. Build a development copy of the folder (`bunx vite build --mode development`) and put it in the site's static folder. A production build ignores `?permutations`, `?gpu` and `?preset`, so a recording of it holds nothing.
2. Serve the site with that copy, and record the words from the site's page: `bunx @null3d/cli shaders record --base http://localhost:8080 --live / --scroll`. Name each page with `--live`. Use `--click "#play"` when the engine starts on a click, and `--steps` with the site's own steps. The recorder's browser drives the page on each GPU path: WebGPU, its compatibility mode and WebGL2.
3. Name the list in the engine folder's config, as `null3d({ shaders: { list: 'shader-permutations.txt' } })`, and build the folder in production again. The build copies only the listed builds, from the release asset. It compiles none of the engine's shaders, and compiles the site's own custom materials, effects and tone curves for the listed words alone. Of those that its add-ons ship compiled, it ships the listed builds alone.
4. Record each state that a visitor can open, such as a menu or a route. Use `--steps`, `--manual` or the site's browser tests, as [Ship only the shaders you draw with](shader-builds.md) shows. A single load of the site reaches only its first state.

With null3D 0.1.0's shader set, a small scene drew with 6 words. Its build copied 218 shader files and 17 MB, against 7,597 files and 4,115 MB without a list. Build the set again after each engine upgrade.

The shader modules in a release asset are the full set. A site that builds against that asset without a list copies every module into its files folder. The build then warns with the size that it copied. That can exceed the folder's file and byte limits.

Record again after the site gains a feature that turns on a new word. Check the production build with `shaders verify`, which drives the pages on every GPU path and fails on a word that the list lacks. For a site whose page is not a Vite build, build a check copy of the folder with `null3d({ shaders: { list }, urlSwitches: true })` and serve it with the site.

Run `bunx @null3d/cli shaders verify --base http://localhost:8080 --live / --steps ./steps.mjs`. The check reads the engine's switches to force each GPU path, so keep `urlSwitches` off in the copy you publish.

The engine skips the pipeline or pass whose word is missing, and reports the word.

## Choose the isolation header

The engine runs threaded on a cross-origin isolated page and single-threaded otherwise. The host sets that with HTTP response headers. The site's own bundler does not decide it.

| The page | Header | Browsers |
| --- | --- | --- |
| Embeds no frames from other sites | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` | Chrome, Firefox and Safari |
| Embeds frames from another site that you cannot change | `Document-Isolation-Policy: isolate-and-credentialless` in place of the two | Chrome for desktop 137 and later, and Chrome for Android 146 and later |

Under `require-corp`, files from other origins need CORS or `Cross-Origin-Resource-Policy` headers. `Cross-Origin-Embedder-Policy: credentialless` loads those files without that requirement on Chrome and Firefox, but Safari does not support it.

`Document-Isolation-Policy: isolate-and-credentialless` isolates the page alone, so its frames from other sites load as before. Firefox and Safari ignore the header, so the engine runs single-threaded there. The page's own scripts, worker scripts and `.wasm` files need no header of their own. [Hosting and cross-origin isolation](../getting-started/hosting.md#pages-that-embed-other-sites) gives the header on each host and its effect on files from other sites.

Read `engine.capabilities.threaded` on the deployed page to record which build ran. A page on a host that cannot set headers, such as GitHub Pages, runs single-threaded.

## Related pages

- [3D scenes on content pages](content-pages.md)
- [Ship only the shaders you draw with](shader-builds.md)
- [Hosting and cross-origin isolation](../getting-started/hosting.md)
- [Deploying](deploying.md)
- [Offline play](offline-play.md)
