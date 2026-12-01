---
id: guides/content-pages
title: 3D scenes on content pages
summary: "Product and marketing pages: the fallback page, a load deadline, pausing off screen, scroll-driven cameras, second visits and crashes."
---

# 3D scenes on content pages

On a product page or a marketing page, the visitor came for the page. The 3D scene supports it. So the page must work without the scene, show its content on time, and spend nothing on a scene that nobody can see. The Vite plugin that serves and builds the page is in [index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts).

A game or a full-screen app is different, because there the scene is the product. Each section says where its advice changes for such pages.

## Build the fallback page first

Every failure leads to the same page: the content, with a poster image in place of the canvas. Four things lead there:

- JavaScript is off.
- `createEngine` rejects, for example because the browser is Safari before 18 ([E1306](../errors/E1306.md)), lacks WebAssembly SIMD ([E1303](../errors/E1303.md)) or has no usable GPU path ([E1301](../errors/E1301.md)).
- `engine.onFailure` reports a failure after the start, such as a GPU the engine could not get back ([E1302](../errors/E1302.md)).
- The page crashed on its last visit (see [After a crash](#after-a-crash)).

The checks behind these are in [browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts).

Build this page before the scene. Search engines and link previews see it too.

```html
<figure class="hero">
  <img class="poster" src="/poster.webp" alt="The chair in oak, seen from the front" />
  <canvas class="scene" aria-hidden="true"></canvas>
</figure>
<noscript><style>.scene { display: none; }</style></noscript>
```

```ts
// page.ts
const report = (data: object) => navigator.sendBeacon('/analytics', JSON.stringify(data));
const fallBack = (reason: string) => {
  document.documentElement.classList.add('no-scene'); // CSS hides the canvas and keeps the poster
  report({ scene: false, reason });
};
try {
  const engine = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });
  engine.onFailure((error) => fallBack(error.code));
  report({ scene: true, tier: engine.capabilities.tier });
} catch (error) {
  fallBack((error as { code?: string }).code ?? 'start');
}
```

Report success as well as failure, once per page load. A count of failures alone cannot tell 2% from 40%.

## Set a load deadline

Decide how long a visitor waits for the scene, and count it from the moment the page began to load. `performance.now()` counts from there. The page moves through three states:

| State | What the visitor sees |
| --- | --- |
| Waiting | The page, with the poster in the scene's place |
| Late | The deadline passed: the page as it is, with the poster, while the scene keeps loading behind it |
| Ready | `engine.firstFrame` and `engine.texturesResident` resolved: the canvas replaces the poster in one transition |

- Keep the waiting state short. Largest Contentful Paint, the time until the largest content appears, should come within 2.5 seconds. Measure your own cold load on a slow connection before you pick a deadline.
- Never hide the page's text while the scene loads. Where a rule must hide content, put it inside `@media (scripting: enabled)`, so a page without JavaScript still shows everything.
- Show no loading indicator for the first half second or so. A fast load then never flashes one.
- Within a phase, never let a progress value move back. Keep the largest value shown so far in that phase. When a new phase starts, name it beside its number ([Loading screens](loading-screens.md#draw-the-bar-on-the-page)).
- Reveal the canvas only when `engine.firstFrame` and `engine.texturesResident` resolve. Before that, it shows nothing. Either promise rejects when drawing stops before the first frame, and the page then keeps its poster.
- Chromium browsers report `navigator.connection.saveData`. When it is true, go straight to the late state.

The two promises are in [first-frame.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/first-frame.ts).

```ts
// page.ts
const DEADLINE_MS = 2000;
const root = document.documentElement;
setTimeout(() => {
  if (!root.classList.contains('ready')) root.classList.add('late');
}, Math.max(0, DEADLINE_MS - performance.now()));
try {
  await Promise.all([engine.firstFrame, engine.texturesResident]);
  root.classList.add('ready'); // CSS fades the canvas in over the poster
} catch {
  // Drawing stopped before the first frame: the onFailure handler above keeps the poster.
}
```

For a game, the late state has no page content to show. There it changes the message, and opens the menus and settings that do not need the scene.

Later page blocks run after a successful start, inside that `try`.

### A scene that builds in stages

A scene whose later stages build after the first frame still reveals its canvas at the first frame. A canvas held back for a later stage makes the visitor wait for that stage's whole build.

Hide the place of a stage that has not built yet. Fog that lies thick on the ground and thins with height hides empty ground, and leaves a subject high above it in clear air. Once the stage shows, clear the fog over a second or two. Clear it by the clock, because the next warm-up can hold the frames back.

```ts
// sketch.ts: fog over the place of the city, which builds after the first frame.
const mist = { color: '#5a6472', density: 0.2, height: 0, heightFalloff: 0.03, background: 1 };
scene.setFog(mist);
let clearFrom = 0;
void engine.firstFrame.then(async () => {
  await buildCity(); // creates the city hidden, warms it up, then shows it
  clearFrom = performance.now();
});
return {
  onUpdate() {
    if (clearFrom === 0 || mist.density === 0) return;
    mist.density = 0.2 * Math.max(0, 1 - (performance.now() - clearFrom) / 2000);
    scene.setFog(mist);
  },
};
```

- Give the fog the tone of what it hides. Light words over a pale fog do not read, and a darker fog keeps the page's contrast.
- Start every value that the sketch eases at the page's own state, such as the hour of a day cycle. The first frame shows the ease. Pass the page's state in `sketchData`.
- After the deadline, the poster shows the finished scene. When the first frame comes later, keep the poster until the canvas shows as much as the poster does.
- Words styled to stand over the scene need the page's own ink while a loader stands on a plain background. Fade them to their color as the canvas comes in.
- A fill light that only a plain first view needs fades with that view. A directional light lights every view, and a device that skips the richer stage keeps it.
- Build each part that an interaction needs in an early stage that every device gets. A part that a lighter device skips takes the interaction with it. For example, a cube that opens round a glowing heart never opens where the heart is missing.

## Mark a decorative canvas

A scene that only decorates gets `aria-hidden="true"`, so screen readers skip it. It takes no keyboard focus. Give it `pointer-events: none` when it does not react to the pointer, so clicks reach the page. [Accessibility](accessibility.md) covers a canvas the visitor operates.

## Bring the scene to rest for reduced motion

When the visitor's system asks for less motion, a decorative scene stops moving. It shows a still, composed view. Once at rest, it can pause the engine and save battery:

```ts
// sketch.ts
let spin = preferences.reducedMotion ? 0 : 0.4;
page.post('motion', spin > 0);
preferences.onChange(() => {
  spin = preferences.reducedMotion ? 0 : 0.4;
  page.post('motion', spin > 0);
});
```

```ts
// page.ts
engine.onSketchMessage((type, moving) => {
  if (type === 'motion') engine.setPaused(!moving);
});
```

## Pause when the scene is off screen

A scene below the fold, or scrolled past, still costs power while it runs. Pause it while no part of it is on screen:

```ts
// page.ts
const onScreen = new IntersectionObserver(([entry]) => engine.setPaused(!entry?.isIntersecting));
onScreen.observe(canvas);
```

When the page also has a pause button, or pauses for reduced motion, combine the reasons, and pause while any of them holds. The first frame after a pause counts no time, so the scene resumes where it stopped.

## Drive the camera from the scroll position

The page reads the scroll position, and the sketch moves the camera. Pass the first position as [start data](../api/page.md#start-data), so the first frame already shows it. A held frame of a page that opens partway down then shows it too. After the start, send the position only when it changes, at most once per animation frame:

```ts
// page.ts
const progress = () => {
  const range = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  return Math.min(1, Math.max(0, window.scrollY / range));
};
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  sketchData: { scroll: progress() }, // the first frame's position
});
let queued = false;
const sendScroll = () => {
  queued = false;
  engine.postToSketch('scroll', progress());
};
window.addEventListener('scroll', () => {
  if (!queued) requestAnimationFrame(sendScroll);
  queued = true;
}, { passive: true });
sendScroll(); // a position that the browser restored during the start
```

The sketch starts at the start data's position, and eases toward each later one. Its easing factor depends on the frame's time step, so the motion looks the same at 60 and at 144 frames per second. The browser can restore the scroll position after the start, so the sketch jumps to the first position it receives. A page that opens scrolled down then never shows a camera flight. The page reveals the canvas once `engine.firstFrame` and `engine.texturesResident` resolve:

```ts
// sketch.ts
export default defineSketch<{ scroll: number }>(({ data, page, preferences }) => {
  let target = data?.scroll ?? 0;
  let current = target;
  let placed = false;
  let toldPage = false;
  page.onMessage((type, value) => {
    if (type !== 'scroll') return;
    target = value as number;
    if (!placed) current = target;
    placed = true;
  });
  return {
    onUpdate(dt) {
      // Closes 99.9% of the gap in one second, at any frame rate.
      const k = preferences.reducedMotion ? 1 : 1 - Math.pow(0.001, dt);
      current += (target - current) * k;
      if (Math.abs(target - current) < 0.0001) current = target;
      placeCamera(current);
      if (!toldPage) {
        toldPage = true;
        page.post('placed');
      }
    },
  };
});
```

The sketch posts `placed` once, after it first places the camera. The page then waits for both that message and the first frame:

```ts
// page.ts
const placed = new Promise<void>((resolve) =>
  engine.onSketchMessage((type) => { if (type === 'placed') resolve(); }),
);
await Promise.all([engine.firstFrame, engine.texturesResident, placed]);
root.classList.add('ready');
```

A page without scroll-driven cameras awaits `engine.firstFrame` and `engine.texturesResident`.

A canvas behind the page's text often wants its subject beside the text, not under it. Shift the lens rather than turn the camera: `camera.setLensShift(-0.25, 0)` puts the camera's target three quarters of the way across, and upright lines stay upright. A section can change the shift as the scroll moves, in the same `onUpdate` ([Cameras](../api/cameras.md#lens-shift)). The [camera lens demo](https://github.com/null3d-engine/null3d/tree/main/examples/camera-lens) shifts one.

## Second visits and navigation

| Lifetime | What keeps it | How |
| --- | --- | --- |
| Between visits | The HTTP cache | Hosts that let browsers keep the hashed build files: [Hosting](../getting-started/hosting.md) |
| Between visits | Data the sketch generates | The engine's cache of derived data, through `assets.cache`, as below |
| Views of a single-page app | The running engine | `engine.detach()` and `engine.attach(element)`: [Architecture](../concepts/architecture.md) |
| Back and forward | The browser's back/forward cache | Listen for `pagehide`, never `unload`, and do not send `Cache-Control: no-store` on the page |

Browsers decide whether they can keep a page with a running engine in the back/forward cache. Build the page so that a full reload works too. On phones and tablets the engine gives its GPU back while the page sits in that cache. It builds the scene's GPU objects again when the page shows ([When the GPU goes away](../concepts/backends.md#when-the-gpu-goes-away)). [Caches between visits](../getting-started/hosting.md#caches-between-visits) shows every cache that a repeat visit uses.

A sketch that generates data, such as a terrain or a scatter of objects, can keep it in the engine's cache of derived data. The call `assets.cache(name, version)` gives the sketch a namespace of it ([Caching](../api/assets.md#the-cache-of-derived-data)). Follow these rules:

- Store numbers and typed arrays as bytes. They come back exactly as they went in. Never store engine objects.
- Change the version whenever the code that makes the data changes. In a production build, `import.meta.url` names the sketch's file with a hash of its content, so a new deploy never reads old data.
- Key each entry by every input of the data, such as a seed.
- Run the same code on a hit and a miss after the lookup, so the two cannot differ.
- Skip the cache in development, where the file name has no hash.

```ts
// sketch.ts
const store = assets.cache('my-page/scatter', import.meta.url);

async function cached(key: string, generate: () => Float32Array): Promise<Float32Array> {
  const found = import.meta.env.DEV ? undefined : await store.get(key);
  const values = found ? new Float32Array(found.slice().buffer) : generate();
  if (!found && !import.meta.env.DEV) void store.put(key, new Uint8Array(values.buffer));
  return values;
}
```

The cache writes after the call that asks for it, off the sketch's frames, and a failed or slow storage counts as a miss. So the sketch needs no timer of its own, and no message from the page. The cache is in [derived-cache.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/derived-cache.ts).

## After a crash

A phone can close a tab that uses too much memory, with no warning and no event. On the next visit, only a marker left behind shows it happened. Write the marker before the start, and clear it once the scene has run for a few seconds:

```ts
// page.ts
const MARKER = 'scene-start';
const WEEK_MS = 7 * 24 * 3600 * 1000;
const read = () => { try { return Number(localStorage.getItem(MARKER)); } catch { return 0; } };
const write = (value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(MARKER);
    else localStorage.setItem(MARKER, value);
  } catch {}
};
if (Date.now() - read() < WEEK_MS) fallBack('crashed'); // the last start never finished
else {
  write(String(Date.now()));
  addEventListener('pagehide', () => write(null));
  // ... createEngine, then:
  await engine.firstFrame.catch(() => {}); // a start that failed cleanly is no crash
  setTimeout(() => write(null), 5000);
}
```

Wrap every storage access, because private browsing can make it throw. A second tab of the same page can leave a marker behind too, so let a marker expire. For a game, show a message after a crash and offer a normal start, instead of the fallback page.

The engine keeps a note of its own for each sketch, in [start-marker.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/start-marker.ts). After a start that crashed the tab, the next start runs one quality preset lower, and `engine.mode.crashedStarts` gives the count ([Quality presets](../concepts/quality-presets.md#starts-that-crashed-the-tab)).

## Related pages

- [Accessibility](accessibility.md): the canvas, the keyboard and motion.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): headers and caching.
- [Performance guide](performance.md): measuring the scene.
