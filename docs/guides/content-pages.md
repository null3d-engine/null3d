---
id: guides/content-pages
title: 3D scenes on content pages
summary: "Product and marketing pages: the fallback pages, stills until the scene has built, a speed check on weak devices, pausing off screen, scroll-driven cameras, second visits and crashes."
---

# 3D scenes on content pages

On a product page or a marketing page, the visitor came for the page. The 3D scene supports it. So the page must work without the scene, show its content at once, and spend nothing on a scene that nobody can see. The Vite plugin that serves and builds the page is in [index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts).

A game or a full-screen app is different, because there the scene is the product. It keeps the [progress loader](loading-screens.md#the-progress-loader), and each section says where its advice changes for such pages.

## Build the fallback pages first

A content page has two fallbacks, and both keep the page's text:

| Fallback | What the visitor sees | When |
| --- | --- | --- |
| The static page | The content, laid out for a page without a scene, with a still in place of the canvas | A reason known before the first paint |
| The stills | The page as it already shows, with stills of the scene in its place for the rest of the visit | A failure after the page has shown |

A switch to the static page after the first paint would move the text under the visitor. So a later failure keeps the page as it is, and the visitor keeps their place. On a page without a scroll story, the two fallbacks can be the same.

Build these pages before the scene. Search engines and link previews see the page without the scene too.

```html
<figure class="hero">
  <img class="still" src="/stills/hero-wide-day.webp" alt="The chair in oak, seen from the front" fetchpriority="high" />
  <canvas class="scene" aria-hidden="true"></canvas>
</figure>
<noscript><style>.scene { display: none; }</style></noscript>
```

Show a still as an `<img>`, never by drawing into the canvas. The engine moves the canvas to a worker, and a browser cannot move a canvas that has a context.

### Before the first paint

A small script in the head checks the reasons that give the static page, before the page draws. The page then never downloads the engine for a device that will not run it:

- The browser has neither WebGPU nor WebGL2.
- The page crashed on its last visit (see [After a crash](#after-a-crash)).
- The visitor asks to save data, or the connection is very slow. Chromium browsers report both in `navigator.connection`.
- The address turns the scene off, such as `?scene=off`, so you can see and test the static page.

```html
<script>
  (() => {
    let off = /[?&]scene=off(&|$)/.test(location.search) ? 'asked' : '';
    try {
      if (!off && Date.now() - Number(localStorage.getItem('scene-start')) < 7 * 864e5) off = 'crashed';
    } catch {}
    if (!off && !navigator.gpu && !window.WebGL2RenderingContext) off = 'no-gpu';
    const c = navigator.connection;
    if (!off && c && (c.saveData || /^(slow-2g|2g)$/.test(c.effectiveType))) off = 'save-data';
    if (off) document.documentElement.classList.add('scene-off'); // CSS lays out the static page
  })();
</script>
```

### After the page has shown

Every later failure keeps the stills:

- `createEngine` rejects, for example because the browser is Safari before 18 ([E1306](../errors/E1306.md)), lacks WebAssembly SIMD ([E1303](../errors/E1303.md)) or has no usable GPU path ([E1301](../errors/E1301.md)).
- The engine stops drawing for good, which `engine.onStop` reports, such as for a GPU that the engine could not get back ([E1302](../errors/E1302.md)).
- A weak device draws the scene too slowly (see [A speed check on weak devices](#a-speed-check-on-weak-devices)).

The checks behind the first item are in [browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts).

Give up at `engine.onStop`, not at every `engine.onFailure`. After [E1304](../errors/E1304.md), [E1305](../errors/E1305.md) or [E1307](../errors/E1307.md), the engine draws on without the objects that failed, and the scene stays.

```ts
// page.ts
import type { Engine } from '@null3d/engine';

const root = document.documentElement;
const report = (data: object) => navigator.sendBeacon('/analytics', JSON.stringify(data));
let engine: Engine | null = null;
const giveUp = (reason: string) => {
  const running = engine;
  engine = null; // the stop that destroy causes finds no engine to give up
  root.classList.remove('ready');
  root.classList.add('stills-only'); // CSS keeps the stills, which follow the scroll
  report({ scene: false, reason });
  void running?.destroy({ release: true }); // the browser frees the engine's memory at once
};
try {
  const running = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });
  engine = running;
  running.onFailure((error) => report({ failure: error.code })); // the engine may draw on
  running.onStop(() => {
    if (engine === running) giveUp('stopped');
  });
  report({ scene: true, tier: running.capabilities.tier });
} catch (error) {
  giveUp((error as { code?: string }).code ?? 'start');
}
```

Report success as well as failure, once per page load. A count of failures alone cannot tell 2% from 40%.

Later page blocks run after a successful start, inside that `try`.

For a game, there is no page content to fall back to. There a failure or a crash shows a message and a retry.

### A backup video

A page can play a video of the scene where the scene cannot run or gave up. Never put it under the text, so that its own captions stay whole. Place it in the larger of the space beside the text and the space above it.

On a phone, let it run from edge to edge where it fits. Where there is no room for either place, keep the still.

Measure the text's real right edge from its lines. A block's box reaches past its longest line, so the box alone leaves the video too little room:

```ts
// page.ts: the right edge of the words in a block, at the end of their longest line.
function wordsRight(block: HTMLElement): number {
  const range = document.createRange();
  let right = 0;
  for (const child of block.children) {
    range.selectNodeContents(child);
    const lines = range.getBoundingClientRect();
    if (lines.width > 0) right = Math.max(right, lines.right);
  }
  return right;
}
```

- Measure again in a `ResizeObserver` on the text, which sees a resize, a font load and a new wrap of the words.
- Load the video's file only when it first plays, and pause it while it is off screen.
- Never crop a side-by-side comparison video to fill a tall screen. The crop cuts away part of one side.
- Save-Data and reduced motion keep the still.

## Show stills until the scene has built

The text shows from the first paint, and no loader shows. A still of the scene, a picture that the engine drew, stands in the scene's place. The canvas replaces it only once the whole scene has built, with a short crossfade.

A loader that stood alone for the first 5 seconds made every visitor wait, even where the first still was ready in under a second. A canvas that showed at the first frame showed half-built views on weak devices, and stalled while each later stage built.

- Never hide the page's text while the scene loads, and lock no scrolling. Where a rule must hide content, put it inside `@media (scripting: enabled)`, so a page without JavaScript still shows everything.
- Once the canvas shows, slow frames never bring a still back. A still that replaces a moving picture reads as a fault. Only an engine that stops drawing for good brings the stills back.

### A still for every stop

Draw a still for every stop of the scroll story, in each color mode and each screen shape: tall for phones, wide otherwise. The still follows the stop that the visitor is on, so the page shows the right picture at every scroll position.

Draw each still with the framing that the live view has on that screen shape, with the same field of view and [lens shift](../api/cameras.md#lens-shift). A still framed differently makes the subject jump in the crossfade. The [`shot` command](../cli/null3d.md#shot) draws one in hold mode, at a stop that the address names and at the window size you give: `bunx @null3d/cli shot --page "/?stop=city" --size 390x844`. In hold mode the sketch builds its later stages in its setup, because `engine.held` is true ([Sketch](../api/sketch.md#the-engine-field)).

After the first still, load the rest of its set one file at a time, nearest stop first. A scroll then finds each one ready, and the nearest file gets the whole connection. Stop once the canvas shows:

```ts
// page.ts: the stills of one color mode and screen shape, one file at a time, nearest stop first.
const shape = () => (innerWidth < 720 ? 'phone' : 'wide');
const stillUrl = (stop: string, mode: string) => `/stills/${stop}-${shape()}-${mode}.webp`;
let loading: HTMLImageElement[] = [];

function preloadStills(stops: string[], from: number, mode: string) {
  const order = stops.map((_, i) => i).sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
  const mine: HTMLImageElement[] = [];
  loading = mine;
  const next = () => {
    if (loading !== mine || mine.length === order.length) return;
    const pic = new Image();
    pic.onload = next;
    pic.onerror = next; // a file that fails holds back none of the rest
    pic.src = stillUrl(stops[order[mine.length]], mode);
    mine.push(pic);
  };
  next();
}
const stopStills = () => (loading = []);
```

A change of color mode or screen shape starts the new set from the stop on screen.

### Hide the still until the page's code runs

Load the first still from the first paint, but keep it at `opacity: 0` until the page's own code runs and the picture has loaded. A Galaxy S24 (Exynos 2400, Xclipse 940, WebGL2) showed the cost on a repeat visit. A cached still drawn while the browser still read the page delayed `DOMContentLoaded` by 1.2 to 2.5 seconds. The engine's start came as much later.

```css
@media (scripting: enabled) {
  html:not(.still-in) .still { opacity: 0; }
}
```

```ts
// page.ts
const still = document.querySelector<HTMLImageElement>('.still')!;
const showStill = () => root.classList.add('still-in');
if (still.complete && still.naturalWidth > 0) showStill();
else still.addEventListener('load', showStill, { once: true });
```

- Light words that stand over the scene keep the page's own ink until a still or the canvas stands behind them.
- Load third-party scripts, such as analytics, with `async`, never `defer`. Module scripts run in order with deferred scripts, so a deferred script holds the page's code back until it arrives. A slow analytics server held it back by over a second. A server that hangs holds it until the request fails.

### Start the engine after the first still

Start the engine once the first still has loaded or failed, with a time limit counted from navigation, such as 3 seconds. The picture that the visitor sees first then gets the connection first, and a still that never loads cannot hold the scene back:

```ts
// page.ts
await new Promise<void>((done) => {
  if (still.complete) return done();
  still.addEventListener('load', () => done(), { once: true });
  still.addEventListener('error', () => done(), { once: true });
  setTimeout(done, Math.max(0, 3000 - performance.now()));
});
const { createEngine } = await import('@null3d/engine');
```

The dynamic import keeps the engine's start code out of the first download too.

### Show the canvas once the scene has built

The whole scene has built when every stage has built, with the pipelines that a stage builds late, as it shows. `engine.settled` resolves then ([Engine](../api/engine.md#wait-for-the-whole-scene)). The engine sees its own loads and pipeline builds. The sketch names its staged work, which the engine cannot see, with `ctx.engine.settleAfter`:

```ts
// sketch.ts, in the setup: the later stages build after the first frame.
engine.settleAfter(engine.firstFrame.then(() => buildLaterStages()));
```

The page waits for the scene to settle, then for the sketch's answer to the speed check below. A strong device answers at once. The canvas then fades in over the still:

```ts
// page.ts
const answer = new Promise<string>((resolve) =>
  running.onSketchMessage((type) => {
    if (type === 'fast' || type === 'slow') resolve(type);
  }),
);
// False when the engine stopped first: the onStop handler above keeps the stills.
const built = await running.settled.then(() => true, () => false);
if (built) {
  running.postToSketch('check');
  if ((await answer) === 'fast') {
    root.classList.add('ready'); // CSS crossfades the canvas in over the still
    stopStills();
  } else giveUp('too-slow');
}
```

Keep the crossfade short, and make it a cut under reduced motion:

```css
.scene { opacity: 0; transition: opacity 0.4s; }
.ready .scene { opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  .scene { transition: none; }
}
```

### A speed check on weak devices

A weak device runs the scene's lightest level, such as the `low` preset, or draws with WebGL2. Once the scene has settled, its sketch measures the mean frame rate for about 4 seconds. Under about 12 frames a second, the stills stay. A strong device shows the canvas without the check:

```ts
// sketch.ts
const weak = engine.capabilities.tier === 'webgl2' || quality.preset === 'low';
let check: { frames: number; seconds: number } | null = null;
page.onMessage((type) => {
  if (type !== 'check') return;
  if (weak) check = { frames: 0, seconds: 0 };
  else page.post('fast');
});
return {
  onUpdate(dt) {
    if (!check) return;
    check.frames = dt === 0 ? 0 : check.frames + 1; // a pause starts the window again
    check.seconds = dt === 0 ? 0 : check.seconds + dt;
    if (check.seconds < 4) return;
    const fps = check.frames / check.seconds;
    check = null;
    page.post(fps < 12 ? 'slow' : 'fast', fps);
  },
};
```

- Run the check before the canvas shows. A check that starts after it can never stop a slow scene from showing.
- Do not wait for the governor's lowest tier, `quality.governor.lowest`, before you judge. It takes 15 to 25 seconds to reach.
- A paused engine neither settles nor measures, so the stills stay while the page pauses it.

### Devices that never finish building

A device whose stages never finish building keeps the stills for the whole visit. In one content page's device run, an iPad 10, an iPhone 16 on iOS 18 and a Moto G71 never finished. They took 90 to 140 seconds or more to build the scene, with warm-ups of over 20 seconds.

Decide whether that is acceptable for your page. If it is not, give those devices a lighter scene, with fewer stages and fewer pipelines ([A fast start](start-time.md#pipelines-on-phones)).

### A scene that builds in stages

- Start every value that the sketch eases at the page's own state, such as the hour of a day cycle. The first frame shows the ease. Pass the page's state in `sketchData`.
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

The sketch starts at the start data's position, and eases toward each later one. Its easing factor depends on the frame's time step, so the motion looks the same at 60 and at 144 frames per second. The browser can restore the scroll position after the start, so the sketch jumps to the first position it receives. A page that opens scrolled down then never shows a camera flight:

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

The sketch posts `placed` once, after it first places the camera. The canvas waits for that message as well as for the scene to settle. It then never shows a camera that stands away from the still:

```ts
// page.ts
const placed = new Promise<void>((resolve) =>
  engine.onSketchMessage((type) => { if (type === 'placed') resolve(); }),
);
const built = await Promise.all([engine.settled, placed]).then(() => true, () => false);
```

A page without scroll-driven cameras waits for `engine.settled` alone, as [Show the canvas once the scene has built](#show-the-canvas-once-the-scene-has-built) shows.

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

A phone can close a tab that uses too much memory, with no warning and no event. On the next visit, only a marker left behind shows it happened. Write the marker before the start, and clear it once the scene has run for a few seconds. The head script reads it before the first paint, and a marker younger than a week gives the static page ([Before the first paint](#before-the-first-paint)):

```ts
// page.ts
const MARKER = 'scene-start';
const write = (value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(MARKER);
    else localStorage.setItem(MARKER, value);
  } catch {}
};
write(String(Date.now()));
addEventListener('pagehide', () => write(null));
// ... createEngine, then:
await engine.firstFrame.catch(() => {}); // a start that failed cleanly is no crash
setTimeout(() => write(null), 5000);
```

Wrap every storage access, because private browsing can make it throw. A second tab of the same page can leave a marker behind too, so let a marker expire. For a game, show a message after a crash and offer a normal start, instead of the static page.

The engine keeps a note of its own for each sketch, in [start-marker.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/start-marker.ts). After a start that crashed the tab, the next start runs one quality preset lower, and `engine.mode.crashedStarts` gives the count ([Quality presets](../concepts/quality-presets.md#starts-that-crashed-the-tab)).

## Related pages

- [Accessibility](accessibility.md): the canvas, the keyboard and motion.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): headers and caching.
- [Performance guide](performance.md): measuring the scene.
