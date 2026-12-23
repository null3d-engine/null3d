# 3D scenes on content pages

Product pages, marketing pages and landing pages that show a 3D scene next to text. The visitor came for the page. So the page must work without the scene, show its content at once, and stop the scene when nobody can see it. Stills stand in for the scene until it has built.

The engine docs page `guides/content-pages` has the full guide with code; this file gives the rules and the order to build in.

## Contents

1. Decide what the scene is for
2. Build order
3. Rules
4. Checks before you finish

## 1. Decide what the scene is for

| The scene | Consequences |
| --- | --- |
| Decorates the page | `aria-hidden="true"`, no focus, `pointer-events: none`; comes to rest under reduced motion; its stills have `alt=""` |
| Shows the subject, such as a product | `role="img"` and an `aria-label` that says what it shows; each still's `alt` says what its view shows |
| Is operated by the visitor, such as a configurator | HTML controls next to the canvas as well; state changes in an `aria-live` region; keyboard control (`guides/accessibility`) |
| Is the product, as in a game | Most rules below change: there is no page content to fall back to. The game keeps the progress loader (`guides/loading-screens`), and failures and crashes show a message and a retry |

## 2. Build order

1. The fallback page: the content, with a still of the first view in the canvas's place, and a `<noscript>` rule that hides the canvas. It is also what search engines and link previews see. Show a still as an `<img>`, never by drawing into the canvas. The engine moves the canvas to a worker, and a browser cannot move a canvas that has a context.
2. The stills: one for each scroll stop, in each color mode and each screen shape, with the live view's framing.
3. The head script: the checks that give the static page before the first paint.
4. The start: the engine starts once the first still has loaded. A `try` around `createEngine`, and `engine.onStop`, keep the scroll story with the stills.
5. The reveal: the canvas replaces the stills once `engine.settled` and `engine.presetChecked` resolve, and once a weak device passes the speed check.
6. The scene itself: the first view in the setup, the rest in later stages that the sketch names with `ctx.engine.settleAfter` (`references/performance.md`, section 11).
7. Pausing: off screen, under reduced motion, and a pause button for motion that lasts longer than five seconds.
8. Second visits: HTTP caching, `assets.cache` for generated data (`references/performance.md`, section 12), `detach` and `attach` in single-page apps.
9. The crash marker.

## 3. Rules

### Loading: stills first, no loader

- Show the text from the first paint, show no loader, and lock no scrolling. Hide content only inside `@media (scripting: enabled)`. A loader that stood alone for 5 seconds made every visitor wait, even where the first still was ready in under a second.
- Put a still in the scene's place: an `<img>` of that scroll stop's view, drawn by the engine. `bunx @null3d/cli shot --page "/?stop=<stop>" --size <width>x<height>` draws one in hold mode. There `engine.held` is true, and the sketch must then build its later stages in its setup, or the still misses them.
- Replace the still with the canvas only once the whole scene has built, with a short crossfade, which is a cut under reduced motion. That means every stage, and the pipelines that build late as a stage shows. The promise `engine.settled` waits for all of it, when the sketch names its staged work with `ctx.engine.settleAfter`. A canvas that shows at the first frame shows half-built stops on a weak device, and stalls as each later stage builds.
- Once the canvas shows, slow frames never bring a still back. A still that replaces a moving picture reads as a fault. Only an engine that stops drawing for good brings the stills back.
- Draw a still for every scroll stop, in each color mode and each screen shape. A shape is tall or wide, by height against width, as the sketch frames it. A `<picture>` with `orientation` and `prefers-color-scheme` media queries picks the first still before any code runs. The still follows the stop that the visitor is on.
- After the first still, load the rest of its set one file at a time, nearest stop first, so a scroll finds each one ready. One load at a time gives the nearest file the whole connection. Stop loading them once the canvas shows. A change of color mode or screen shape starts the new set from the stop on screen.
- Draw each still with the framing that the live view has on that screen shape: the same field of view and lens shift. A still framed differently makes the subject jump in the crossfade.
- Start the engine once the first still has loaded or failed, or at a time limit counted from navigation, such as 3 seconds. The picture that the visitor sees first then gets the connection first.
- Keep the still at `opacity: 0` until the page's own code runs and the picture has loaded. A Galaxy S24 (Exynos 2400, Xclipse 940, WebGL2) showed the cost on a repeat visit. A cached still drawn while the browser still read the page delayed `DOMContentLoaded` by 1.2 to 2.5 s. The engine's start came as much later.
- The static page (`scene-off`) is exempt from that rule. A timer in the head script shows the still after a few seconds, in case the page's code never downloads.
- Light words that stand over the scene keep the page's own ink until a still or the canvas stands behind them.
- Leave the preset to the engine: the first visit calibrates it, for 6 s at most once the scene has settled. Pass `calibrationScreen: false` to `createEngine`, because the still covers the canvas meanwhile. `engine.firstFrame` resolves before the calibration, so keep the still until `Promise.all([engine.settled, engine.presetChecked])` resolves. Otherwise the visitor sees the presets change.
- Show a small progress indicator in a corner of the scene's place, never over the text: one step for each start stage that `onProgress` reports, the `calibration` stage among them, moving forward only. A dotted outline pulses where the next step goes, so a long stage never reads as a hang. Show it only after about 0.5 s, so a quick start never flashes it, and remove it when the canvas fades in or the page gives up. `guides/content-pages` has a minimal one in code and CSS.
- Any failure keeps the stills: a start that throws, `engine.onStop`, a rejected `engine.settled`, or a time limit of the page's own.

```ts
// page.ts: the outline of a background scene's start
const steps: StartupStage[] = ['core', 'sketch', 'texture-upload', 'pipelines', 'first-frame', 'calibration'];
const dots = steps.map(() => indicator.appendChild(document.createElement('i')));
const reach = (count: number) =>
  dots.forEach((dot, i) => { dot.classList.toggle('done', i < count); dot.classList.toggle('next', i === count); });
let reached = 0;
reach(0);
const showing = setTimeout(() => indicator.classList.add('shown'), 500);
try {
  const engine = await createEngine({
    canvas,
    sketch,
    calibrationScreen: false, // the still covers the canvas
    onProgress: (stage) => {
      const k = steps.indexOf(stage);
      if (k > reached) reach((reached = k)); // forward only; a stage that never reports is passed over
    },
  });
  engine.onStop(() => keepStills()); // any later failure keeps the stills
  await Promise.all([engine.settled, engine.presetChecked]); // firstFrame comes before the calibration
  root.classList.add('ready'); // CSS crossfades the canvas in over the still
} catch {
  keepStills();
} finally {
  clearTimeout(showing);
  indicator.remove();
}
```

```css
.indicator { position: absolute; right: 16px; bottom: 16px; display: flex; gap: 6px; opacity: 0; transition: opacity 0.4s; }
.indicator.shown { opacity: 1; }
.indicator i { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid currentColor; opacity: 0.25; }
.indicator i.done { background: currentColor; opacity: 1; }
.indicator i.next { border-style: dotted; opacity: 1; animation: next-step 0.9s ease-in-out infinite alternate; }
@keyframes next-step { to { opacity: 0.3; } }
```
- Load third-party scripts, such as analytics, with `async`, never `defer`. Module scripts run in order with deferred scripts, so a deferred script placed before the page's code holds it back until it arrives. Every deferred script also delays `DOMContentLoaded`. A slow analytics server held the page's code back by over a second, and a server that hangs holds it until the request fails.
- Start every value that the sketch eases, such as the hour of a day cycle, at the page's state. The first frame shows it.
- A fill light that only a plain first view needs fades with that view. A directional light lights every view, and a device that skips the rich stage keeps it.
- A part that an interaction needs builds in an early stage that every device gets. A device that skips a later stage loses the interactions of its parts.
- Report success and failure once per page load, with `error.code` or `engine.capabilities.tier`. In a single-page app, keep the flag that says so at module level, so a return to the view does not report again.
- Never call the loading wait "hold": in null3D, hold mode is the fixed-frame mode of image tests.

### Weak devices

- Treat a device as weak when it runs the scene's lightest level, such as the `low` preset, or draws with WebGL2 or WebGPU's compatibility mode. Then `engine.capabilities.tier` is not `'webgpu'`. Judge it once `engine.presetChecked` resolves: the calibration can change the preset after the setup.
- On a weak device, the canvas waits for a speed check once `engine.settled` resolves. The sketch counts frames in `onUpdate` over about 4 seconds of the real clock (`performance.now()`). The sketch's step is capped at a quarter of a second, so a sum of steps overstates the rate. Under about 12 frames a second, the stills stay.
- A `dt` of 0 marks a pause and starts the window again. A strong device shows the canvas without the check.
- Run the check before the canvas shows. A check that starts after it can never stop a slow scene from showing.
- Do not wait for the governor's lowest tier (`quality.governor.lowest`) before you judge: it takes 15 to 25 seconds to reach.
- A paused engine neither settles nor measures, so the stills stay while it is paused. A scene that pauses for reduced motion from its start keeps its stills for good, so it can skip the engine.
- A device whose stages never finish building keeps the stills. An iPad 10, an iPhone 16 on iOS 18 and a Moto G71 took 90 to 140 s or more, with warm-ups over 20 s.
- Meanwhile the engine runs unseen, and a canvas that fades in minutes later surprises the reader. So a page can give up after a limit of its own. Decide whether stills alone are acceptable for your page. If they are not, give those devices a lighter scene.

### Failures

- Reasons known before the first paint give a separate static page. They are no WebGPU and no WebGL2, the crash marker, and Save-Data. A slow connection (`effectiveType` `'slow-2g'` or `'2g'`) is one too, and so is an address that turns the scene off, such as `?scene=off`. A small script in the head checks them before the page draws.
- The page's code reads the head script's choice first. On the static page it never imports the engine and never writes the crash marker.
- A failure after the page has shown keeps the scroll story with the stills, so the visitor's place and the layout stay. That covers a `createEngine` that rejects, an engine that stops drawing for good (`engine.onStop`), and a weak device that fails the speed check. Then call `engine.destroy({ release: true })`, so the browser frees the engine's memory at once.
- Give up at `engine.onStop`, not at every `engine.onFailure`. After E1304, E1305 or E1307, the engine draws on without the objects that failed.
- Give up too when `engine.settled` rejects while the engine runs on: after E1448, when a stage that the sketch named failed, or after E1109, when uploads stall on full memory. Otherwise the engine draws unseen behind the stills for the whole visit. A stage that the scene can do without catches its own rejection in the sketch.
- A backup video, if the page has one, plays only where the scene cannot run or gave up. It never sits under the text, so its own captions stay whole. Put it in the larger of the space beside the text and the space above it.
- Measure the text's real right edge from its lines: `Range.getBoundingClientRect()` over each child's contents. A block's box reaches past its longest line.
- On a phone, let the video run from edge to edge where it fits. Where there is no room for it, keep the still. Never crop a side-by-side comparison video to fill a tall screen: the crop cuts away part of one side. Save-Data and reduced motion keep the still.
- Load the video's file only when it first plays, and pause it while it is off screen.

### Scroll and layout

- Scroll-driven cameras: the page passes the first scroll progress as `createEngine`'s `sketchData`, so the first frame and a held frame show it. After the start, it sends the progress at most once per animation frame, and only when it changes. The sketch eases with `k = 1 - Math.pow(0.001, dt)` and jumps to the first message's value, which the browser's scroll restoration can move. The canvas shows only once the sketch has placed the camera (`guides/content-pages`).
- Read layout, such as heights, offsets and computed styles, in a `ResizeObserver` callback, and keep the numbers. Each scroll then reads only `scrollY`. The observer also sees font loads, translations that reflow text, and breakpoints.
- Keep each section's scroll position in one place: a CSS custom property on the section. CSS places the section by it, and code reads it back on resize. A copy of the number in code goes stale at the first edit. Check the positions in your longest language.
- Shape the camera's path as a curve plus named corrections, each a smoothstep over a range of scroll progress. Moving the curve's points to fix one moment moves every other moment too.
- On a route change in a single-page app, restore the saved position on back and forward. Jump to an anchor when the address has one, and go to the top otherwise. Scroll with `behavior: 'instant'`, and put `scroll-behavior: smooth` only inside `@media (prefers-reduced-motion: no-preference)`. A smooth reset that runs while the new page swaps in stops partway down.
- The field of view is vertical, so a canvas taller than wide shows less from side to side. Widen it with `camera.setFov` when `ctx.engine.viewport` turns portrait.
- To put the subject beside the text, shift the lens with `camera.setLensShift(x, y)`, never turn the camera: a turn makes upright lines lean. Drop the shift when the text moves above the canvas, as on a phone held upright (`api/cameras`).
- Give text panels over an interactive scene `pointer-events: auto`. A panel with `pointer-events: none` passes taps to the scene, so a tap on its text selects an object.
- A panel's padding or background band can reach over the subject on a phone, and then takes the taps meant for it. Give such a panel `pointer-events: none`, and its words, links and buttons `auto`.
- Labels that `engine.labels.bind` places need the same content as an HTML list, with its own heading, in the fallback page.

### Motion and power

- Pause with `engine.setPaused` while an `IntersectionObserver` sees no part of the canvas. Combine every pause reason, and pause while any holds.
- Only the first `engine.onSketchMessage` handler gets the messages that the sketch sent in its setup, such as the reduced-motion one. Register that handler first, and remove the others with the function that each call returns.
- Under `preferences.reducedMotion`, a decorative scene shows a still view. It can post a message so the page pauses the engine. Shader motion that reads `frame.time` keeps going until then (`references/shaders.md`, section 2).
- A decorative scene passes `powerPreference: 'low-power'` to `createEngine`. The engine asks for the high-performance GPU by default, which wakes the faster GPU of a laptop that has two, and drains its battery. Keep the default where the scene is the page's subject.

### Lifetime and crashes

- Cache generated data as `references/performance.md` section 12 says.
- Listen for `pagehide`, never `unload`, and never send `Cache-Control: no-store` on the page. Browsers decide whether they can keep a page with a running engine in the back/forward cache, so a reload must work too.
- In a single-page app, call `engine.detach()` when the visitor leaves the view, and `engine.attach(container)` on return. A kept engine holds its memory and GPU buffers. So `destroy` it after about 3 minutes on phones and tablets, and after about 30 on desktops. The engine told the two apart by `engine.report.coarsePointer` when it chose the preset, so use the same fact. Each mount adds its handlers, and removes them with the function that each `on...` call returns.
- Crash marker: write a time stamp to `localStorage` before `createEngine`, clear it a few seconds after the first frame and on `pagehide`. A marker younger than a week on the next load means the last start never finished: show the static page. Wrap every storage access in `try`. The engine keeps a note of its own: after a start that crashed the tab, it starts one quality preset lower, and `engine.mode.crashedStarts` counts such starts.
- Check the marker, and the connection, in the head script, so a refused device never downloads the engine's WebAssembly. A static import of the engine still downloads its start code. Import it dynamically after the check to save that too, and confirm in the network panel.

## 4. Checks before you finish

- The page reads fully with JavaScript off.
- With the engine failing to start, the scroll story keeps its stills and its layout. Point `sketch` at a missing file to force the failure.
- With a fresh time stamp written to the marker by hand, the page shows the static page and downloads none of the engine's WebAssembly.
- Follow "Test the page" in `guides/content-pages`, which gives the reasons for the timing, throttling and device checks below.
- Measure from the page's own timings: when the still shows, when the engine starts, when the canvas shows, and `DOMContentLoaded`. Record each with `performance.now()`. First paint alone hid a still that held the page's code back by seconds.
- Test slow connections locally with Chrome's throttling, such as its Slow 4G profile, against a production build (`bunx vite build`, then `bunx vite preview`). Never use the dev server: its unbundled modules make it seconds slower on a throttled link.
- Test on a real weak GPU, and compare with the live page under the same conditions, two runs each at least (`references/testing-and-debugging.md`, section 4).
- The still and the canvas match at each stop, in each color mode and on each screen shape: the crossfade shows no jump.
- The scene stops when scrolled out of view, and under reduced motion.
- The canvas's markup matches its purpose (section 1), and nothing hidden takes keyboard focus.
- The framing works on a phone held both ways, and in a tall, narrow window.
- A second visit loads from the HTTP cache: the build files under `assets/` come back from the browser's cache. It is faster than the first, and after a deploy the cache holds no entries of the old build.
