---
id: guides/debugging
title: Debugging
summary: "Error codes; the in-page inspector; the MCP server; the render-graph dump; common failures."
---

# Debugging

The engine reports a problem in one of four places, as the diagram shows. Each message says what failed and how to fix it. Some problems raise no error, such as a canvas that shows only the background. [Common failures](#common-failures) lists them with their fixes.

<details>
<summary>Technical details: Debugging at a glance</summary>

```mermaid
flowchart TD
    start["createEngine"] -- "the start fails" --> rejects["createEngine rejects<br/>with an EngineError"]
    start --> running["The engine runs"]
    running -- "a sketch callback throws" --> logged["The console shows the error once,<br/>and the engine carries on"]
    running -- "the GPU is lost for good, an engine thread fails,<br/>or the GPU runs out of memory" --> failure["engine.onFailure<br/>receives the error"]
    hold["Hold mode"] -- "the first error" --> held["window.__null3dHold<br/>with ok: false"]
```

</details>

## Error messages

Every error that the engine throws is an `EngineError` ([engine-error.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/errors/engine-error.ts), [engine-error-core.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/errors/engine-error-core.ts)). Its message starts with a code ([codes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/errors/codes.ts)). It says what failed and how to fix it, and it links to the code's page:

```text
E1203: setPosition() got NaN for x on an object (slot 2). Check the value computed before this call. NaN often comes from dividing zero by zero, or from normalizing a zero-length vector. See https://github.com/null3d-engine/null3d/blob/generated/docs/errors/E1203.md
```

The error also holds the code in `error.code` and the page's address in `error.docs`. [Error codes](../errors/index.md) lists every code with its cause and fix.

The first error in a thread can show its fix a moment later, while the engine downloads the text that holds the fixes. A start's error waits for that text, so it arrives complete.

## Where problems appear

| When | What happens |
| --- | --- |
| The engine cannot start, for example without a usable GPU path ([E1301](../errors/E1301.md)) | `createEngine` rejects with an `EngineError` |
| The sketch module throws while it loads, for example when it reads `document` | `createEngine` rejects with [E1410](../errors/E1410.md), which quotes the module's error |
| The sketch module has no default export of `defineSketch(...)` | `createEngine` rejects with [E1401](../errors/E1401.md) |
| The setup function throws | `createEngine` rejects with [E1405](../errors/E1405.md), which quotes your error |
| During the start, an engine thread fails or the GPU is lost for good | `createEngine` stops the engine and rejects with [E1404](../errors/E1404.md) or [E1302](../errors/E1302.md) |
| During the start, a worker's script or core comes from another engine build than the page | `createEngine` stops the engine and rejects with [E1438](../errors/E1438.md), which names both versions. Install every `@null3d` package at one version, delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, and restart. A production deploy needs a new build and a purge of the host's cache |
| The GPU refuses a shader of the engine that the frames need, on WebGPU | `createEngine` rejects with [E1309](../errors/E1309.md), or `engine.firstFrame` rejects and `engine.onFailure` receives it. The next start in the page draws with WebGL2 on a new canvas ([GPU tiers](../concepts/backends.md)) |
| A callback such as `onUpdate` throws | The console shows each distinct error once, with its stack. The engine carries on, and calls the callback again when it next runs |
| Work that the sketch named with `ctx.engine.settleAfter` rejects | `engine.sceneBuilt` and `engine.settled` reject with [E1448](../errors/E1448.md), which quotes the work's error. `onSketchError` and the console get the work's error once. The engine carries on |
| After the start, the GPU is lost and cannot come back, an engine thread fails, or a job worker runs another engine build | `engine.onFailure` receives [E1302](../errors/E1302.md), [E1404](../errors/E1404.md) or [E1438](../errors/E1438.md). The first handler that attaches after the failure still receives it, and the console shows it too. The canvas keeps the last frame: destroy the engine. Start a new one at most once after E1404, on a new canvas; E1438 needs a cache purge and a reload |
| After the start, the WebGPU device runs out of memory or rejects the engine's work | `engine.onFailure` receives [E1304](../errors/E1304.md) or [E1305](../errors/E1305.md), once per GPU device. The engine draws on without the objects that failed |
| After the start, the GPU's driver refuses to build a pipeline that draws objects, such as a custom material's | The engine builds it once more, alone, after the other builds. When the driver refuses it again, `engine.onFailure` receives [E1307](../errors/E1307.md), once per GPU device, with the pipeline's name. The engine draws on without the objects that draw with that pipeline. A refused pipeline of a pass of the frame's own, such as the final pass, or a pipeline that the browser's validation refuses, ends the frames: with [E1309](../errors/E1309.md) for a shader of the engine on WebGPU, and with [E1404](../errors/E1404.md) otherwise |
| Sketch code runs after `destroy()`, from a timer, a promise or an event listener | The call throws [E1420](../errors/E1420.md). Remove such code in the sketch's `onDestroy` |
| Hold mode | The hold stops at the first error, and the result says why. [Testing your sketch](testing.md#when-a-hold-fails) lists the cases |

Catch the error of `createEngine`, and show the page without the scene:

```ts
// page.ts
import { createEngine, EngineError } from '@null3d/engine';

try {
  const engine = await createEngine({
    canvas: document.querySelector('canvas')!,
    sketch: new URL('./sketch.ts', import.meta.url),
  });
  engine.onFailure((error) => showFallback(error.message));
} catch (error) {
  showFallback(error instanceof EngineError ? error.message : String(error));
}
```

`showFallback` stands for your own code, such as a still image and a short message.

A failure that ends the frames after the start reaches `engine.onFailure`, so start again at most once, on a new canvas, and only after E1404 or [E1309](../errors/E1309.md). E1438 and E1424 are deterministic, so a retry meets them again. Show `error.docs` at once. Re-read the message for the fix, which the engine adds a moment later.

```ts
// page.ts
import { createEngine, type Engine, type EngineError } from '@null3d/engine';

let engine: Engine | undefined;
let retried = false;

/** True when the page may start again: once, and only after a failure that a new start can pass. */
const mayRetry = (error: EngineError) => {
  if (!['E1404', 'E1309'].includes(error.code) || retried) return false;
  retried = true;
  return true;
};

/** Shows a failure and its fix. A failure after the start gains the fix in the same message later. */
const showError = (error: EngineError, laterFix = false) => {
  showFallback(error.message, error.docs);
  if (!laterFix) return;
  const detail = error.message;
  const timer = setInterval(() => {
    if (error.message === detail) return;
    clearInterval(timer);                       // the fix arrived in the same message
    showFallback(error.message, error.docs);
  }, 100);
};

/** Puts a new canvas element in place: one that drew with WebGPU can never draw with WebGL2. */
const renewCanvas = () => {
  const old = document.querySelector('canvas')!;
  const fresh = document.createElement('canvas');
  fresh.className = old.className;              // copy what your page's CSS and scripts need
  old.replaceWith(fresh);
};

const start = async () => {
  try {
    engine = await createEngine({
      canvas: document.querySelector('canvas')!,
      sketch: new URL('./sketch.ts', import.meta.url),
    });
    engine.onFailure((error) => {
      if (!mayRetry(error)) return showError(error, true);
      void engine?.destroy().then(() => {
        renewCanvas();
        return start();
      });
    });
  } catch (error) {
    if (!mayRetry(error as EngineError)) return showError(error as EngineError);
    await engine?.destroy();
    engine = undefined;
    renewCanvas();
    return start();
  }
};
```

`showFallback` shows the message and links its docs page. A start's error arrives with its fix; a failure after the start gains it in the same message later, so the handler re-reads the message. [The retry test](https://github.com/null3d-engine/null3d/blob/main/tests/image/e1404-retry.spec.ts) proves that a page can start one more engine after a caught E1404, that a retry which fails again starts no third engine, and that E1438 and E1424 are not retried. After E1309 the second engine draws with WebGL2, and a start on the old canvas fails with [E1419](../errors/E1419.md). A page that needs no other retry can use [`startWithFallback`](../concepts/backends.md).

## Development checks

In the Vite dev server, the engine checks the arguments of each call. A value that is not a finite number throws [E1203](../errors/E1203.md). An object used after `destroy` throws [E1101](../errors/E1101.md). The error comes from the call itself, so its stack points at your line.

A production build from `bunx vite build` leaves the checks out, so it runs faster. Find problems in the dev server first. A bad value that reaches a production build draws a wrong frame, or no frame, and throws nothing.

A page that loads the engine from the [CDN build](../getting-started/cdn.md#production-and-development-entries) picks its build by the address it imports. `lib-dev/index.js` runs the checks, and `lib/index.js` leaves them out. Engine code built without the null3D plugin, or with no bundler at all, runs the checks too. Never time a page that runs them.

## Logs and breakpoints in the sketch

The sketch runs in a worker. The browser shows a worker's console messages in the page's console, so `console.log` in the sketch works as usual. In the browser's developer tools, the sketch worker is a thread of its own. Set breakpoints in the sketch's file there, or put a `debugger` statement in the sketch's code.

To debug on one thread, add `?threads=off` to the page's address. The engine then runs the single-threaded build, and the sketch runs on the page's thread. Compare with a normal run to find a fault that only one build shows.

## How the engine runs on this device

The engine picks a GPU path and a thread mode at the start ([capabilities.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/capabilities.ts)). Log what it picked:

```ts
console.log(engine.capabilities.tier, engine.mode);
// webgpu {build: 'threaded', latency: 'pipelined', sketchThread: 'worker', renderThread: 'render-worker', jobWorkers: 6, hold: null, preset: 'high', renderFallback: null, ...}
console.log(JSON.stringify(engine.report)); // every result of the start's tests
```

[EngineMode](../api/reference/engine.md#enginemode) lists every field of the object.

Add `engine.report` to a bug report. It holds the result of every test, and the GPU's name where the browser shows one.

When the page draws although a worker was meant to, `engine.mode.renderFallback` says why:

| Value | Meaning |
| --- | --- |
| `no-surface` | The browser cannot draw with the GPU path in a worker. |
| `no-answer` | The engine's test worker did not answer in time, twice, as on a stalled GPU or a very busy machine. |
| `failed-to-start` | The test worker's script did not load. |

A development build also logs a warning with the reason. Drawing on the page works, but the page's own code then shares its thread with the drawing ([Page API: createEngine](../api/engine.md#what-the-engine-reports)).

Switches in the page's address force a choice, so you can find which path shows a fault. The engine reads them in development builds. A production build reads them only when the Vite plugin's `urlSwitches` option is on:

| Switch | Effect |
| --- | --- |
| `?gpu=webgl2`, `?gpu=webgpu`, `?gpu=compat` | Draw with that GPU path, where the device has it |
| `?threads=off` | Run the single-threaded build |
| `?render=main` | Draw on the page's main thread |
| `?latency=low` | Use the low latency mode |
| `?inspect` | Open the in-page inspector, which lists the scene and edits it live, in a development build ([The in-page inspector](#the-in-page-inspector)) |
| `?view=<name>` | Draw the scene with a debug view, such as `?view=lightmap-zero`, in a development build ([Debug views](../api/debug.md#debug-views)) |
| `?lightmaps=off` | Draw every material without its light map, in a development build ([Light-map switches](../api/debug.md#light-map-switches)) |
| `?lightmap-direction=off` | Draw every light map without its direction, in a development build |
| `?metal-env=off`, `?metal-env=on` | Draw every metal without the environment's light, or with at least its full light, in a development build |
| `?cloud-reference` | Draw the volumetric clouds with a slow reference march at the noise's full detail, 256 steps blended over 256 frames, in a development build. Compare a still camera's clouds with it |

[Testing your sketch](testing.md#switches-for-tests) lists more switches.

## See the scene with debug drawing

`ctx.debug` draws lines over the scene for one frame ([draw.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/draw.ts)). Use it to see positions, directions, bounds and cameras:

```ts
// sketch.ts, in onUpdate
debug.axes(player);                                  // the player's own axes
debug.sphere([0, 1, 0], 2, '#ff0000');               // a trigger zone
debug.arrow(muzzle, aim, 10);                        // where a shot goes, from two vectors of yours
```

Only development builds draw the lines. [Debug drawing and views](../api/debug.md) lists every call.

To check normals, depth, overdraw, triangle edges, shadows, levels of detail or light maps, draw the whole scene with a debug view. In the sketch, `debug.view('wireframe')` draws every triangle's edges, and `debug.view('lit')` draws the materials again. `?view=levels` in the page's address shows a demo's levels with no code change. [Debug views](../api/debug.md#debug-views) lists the views.

A surface that draws black under a light map can lack light in the map itself, read the map on the wrong texture coordinates, or be a metal with no environment. `?view=lightmap-zero` shows the map's zero texels in magenta, its near-black texels in red, and a mesh that lacks the light map's coordinates in orange. `?view=lightmap-weight` shows the direction's weight after the normal map and the guard. `?view=environment-share` shows the share of the light from the environment and the reflection probes. `?lightmap-direction=off` shows whether the direction darkens it, and `?metal-env=on` whether a metal lacks the environment's light ([Light-map switches](../api/debug.md#light-map-switches)). `debug.probePixel(x, y)` reports the same values at one pixel, with a verdict that names the first cause ([The pixel probe](../api/debug.md#the-pixel-probe)).

To see whether shadow edges crawl as the camera moves, draw `'shadows'` from a still camera. Then let `debug.shadowCamera` place the cascades from the moving one ([Watch the shadow cascades from elsewhere](../api/debug.md#watch-the-shadow-cascades-from-elsewhere)).

## Reproduce a frame

A bug that shows at one moment is easier to fix when every run reaches it. Hold mode steps the sketch to a set time in fixed steps, with seeded random numbers and no input. The command `bunx @null3d/cli shot` holds your page in a headless browser. When the hold fails, it prints the sketch time and the frame of the first error:

```text
Drew no frame of /: E1408: hold mode stopped at 1 seconds, in frame 61: E1203: setPosition() got NaN for x on an object (slot 2). ...
```

The command's browser draws the WebGPU path where the device offers it. [Testing your sketch](testing.md#the-browser-and-the-gpu-path) gives the setup for a browser of your own.

It also saves the errors and warnings that the page logged, with their stacks, in a JSON file. [Testing your sketch](testing.md) explains hold mode.

## Measure

Show the stats overlay with `createEngine({ stats: true })`, `engine.stats(true)`, the `?stats` switch, or `debug.stats(true)` from the sketch. `debug.frameStats()` gives the sketch the engine's figures, and `engine.measure(seconds)` measures the running engine from the page. Both work in production builds too. [Stats overlay and frame measurement](../api/stats.md#stats-overlay-and-frame-figures) lists the figures and shows an example, and the [performance guide](performance.md) explains the numbers.

To test a page's handling of a lost GPU, call `engine.simulateGpuLoss()`. The engine starts a new GPU device and draws the whole scene again, as it does after a real loss. The [`onGpuChange`](loading-screens.md#when-the-gpu-goes-away) handlers of the page and the sketch hear both steps. The `gpuLosses` figure of `engine.measure()` counts the losses that the engine carried on after since it started, the simulated ones included.

## The in-page inspector

`?inspect` opens a panel at the left edge of the page, over the canvas ([inspector.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/inspector.ts)). The panel lists the scene as a tree, with each object's name and kind under its parent. A search box narrows the tree by name or kind. A click selects an object and outlines it in the view. It then shows the object's fields:

- position, rotation and scale;
- visibility and the static or dynamic flag;
- for a mesh, its base color, roughness, metalness and opacity.

The panel also shows the frame figures at its foot, which it reads every second.

The panel runs in a development build only, and its code loads when the page first asks for it. A held page and a replay open no panel and publish no bridge. A change lasts until the page reloads. Live edits are for exploring: write the final values into the sketch and its tests.

The page publishes the panel's bridge as `window.__null3dInspector`, and the engine's `inspect` method runs the same calls from your own code ([channel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/channel.ts)). Both exist in a development build only:

```ts
const objects = await engine.inspect?.('objects');
if (engine.inspect) {
  await engine.inspect('setObject', { selector: 'cr', position: [0, 1, 0] });
  await engine.inspect('setMaterial', { selector: 'cr', values: { color: '#ff0000' } });
}
```

Each call that names an object takes a selector, and each call returns a JSON-safe value. A selector is an object's name, its slot as `#<slot>`, `#camera` for the active camera, or a slot number.

| Call | Arguments | Answer |
| --- | --- | --- |
| `objects` | `{ filter?, limit? }` | `{ objects, count, truncated }`: the live objects, or those whose name or kind holds the filter, at most 50,000. Each gives its slot, handle, name, kind, static or dynamic flag, visibility, layers, parent, child count and, for a mesh, its material's id. `count` counts every match, and `truncated` is true when the list holds fewer |
| `object` | `{ selector }` | One object, with its position, rotation, scale, world position, flags and material values |
| `setObject` | `{ selector, position?, rotation?, rotationEuler?, scale?, visible?, dynamic?, layers? }` | The object after the change. `rotation` is a quaternion; `rotationEuler` is X, Y and Z angles in radians |
| `setMaterial` | `{ selector, values }` | The mesh after the change. `values` takes the material's values, such as `color`, `opacity`, `metalness` and `roughness` |
| `stats` | none | The frame figures that `debug.frameStats` returns |
| `errors` | none | The newest 50 errors that the sketch's code and the engine's frame calls reported, newest last |
| `graph` | none | The compiled render graph as DOT text |
| `setQuality` | `{ preset?, settings? }` | The preset and settings after the change |
| `highlight` | `{ selector? }` | The outlined object, or none |
| `info` | none | The GPU path, the preset and the render scale |
| `capture` | none | `{ png, bytes }`: the next frame as a PNG image in base64 text, and its size in bytes. The page answers this call itself |

A call that names no live object, an unknown call or arguments of the wrong shape throws [E1213](../errors/E1213.md). A number that is not finite throws [E1203](../errors/E1203.md).

## The MCP server

`bunx @null3d/cli mcp` starts a Model Context Protocol server that lets a coding agent list and change the scene over stdio ([mcp.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/mcp.js)). It needs a development build. [Working with AI agents](agents.md#the-mcp-server) sets it up, and [the command page](../cli/null3d.md#mcp) lists every option and tool.

## Common failures

| What you see | Cause | Fix |
| --- | --- | --- |
| The canvas shows only the background | The sketch set no active camera | Call `scene.setActiveCamera(camera)` |
| An object that should show does not | It is behind the camera, or outside the camera's near and far distances (0.1 to 2,000 meters by default) | Draw its place with `debug.axes`, and check the camera's `near` and `far` |
| Objects are black | The scene has no light, and `materials.standard` needs light | Add a light, or use `materials.unlit` |
| Parts of a custom material draw black | The shader computes NaN there, such as from `normalize` of a zero vector, `pow` of a negative number or a division of zero by zero. The engine draws NaN as black, so it cannot spread through bloom | Guard the math: `normalize` only vectors longer than 0, and `pow` only numbers of 0 or more |
| `document is not defined` or `window is not defined` | The sketch's code uses the page's DOM, which a worker does not have | Keep DOM code in the page, and send the sketch [messages](../api/page.md) |
| `engine.mode.build` is `single` | The page is not cross-origin isolated | Send the two headers that [Hosting and cross-origin isolation](../getting-started/hosting.md) lists |
| Rows written to an instance batch do not move | The batch is static, and the rows are not marked | Call `markDirty`, or create the batch with `dynamic: true` ([Instances and batching](../concepts/instances.md)) |
| Writes to instance rows stop working in the single-threaded build | The sketch kept the batch's arrays from the setup, and the engine's memory grew | Read `batch.positions` and the other arrays each time you use them |
| `createEngine` fails with [E1419](../errors/E1419.md) | Another engine still draws on the canvas | Call `destroy()` on the old engine. React's StrictMode starts, destroys and starts an effect's engine: the second start waits for the destroy |
| A new texture shows only its material's color for a few frames | Texels go to the GPU over several frames | Keep the first view's textures small, or wait for `engine.texturesResident` as well as `engine.firstFrame` before you remove the loading screen ([Loading screens and warm-up](loading-screens.md)) |

## Related pages

- [Error codes](../errors/index.md): every code, with its cause and fix.
- [Testing your sketch](testing.md): hold mode, image tests and switches.
- [Debug drawing and views](../api/debug.md): lines over the scene, the debug views and the in-page inspector.
- [Stats overlay and frame measurement](../api/stats.md): the overlay, `debug.frameStats` and `engine.measure`.
- [Performance guide](performance.md): what to do when frames take too long.
- [The objects demo](https://github.com/null3d-engine/null3d/tree/main/examples/objects): crates on a turntable that step between two parents.
- [Hold mode](https://github.com/null3d-engine/null3d/tree/main/examples/hold-mode): a frame that every run draws the same, for a test that compares pictures.
