---
id: guides/testing
title: Testing your sketch
summary: "Hold mode; image tests; reading results; frames that stay the same on every run; browser tests of a whole app; readiness marks for timing tools; a very large scene on a software renderer."
---

# Testing your sketch

An image test draws your sketch at a set time and compares the frame with a reference image. A live engine draws whenever the browser gives it a frame. The time and the steps of a live frame therefore change from run to run. Hold mode fixes both, and the same code then draws the same frame on every run.

<details>
<summary>Technical details: Testing your sketch at a glance</summary>

```mermaid
flowchart LR
    start["Page with ?hold=1.5"] --> setup["Sketch setup,<br/>random numbers seeded"]
    setup --> steps["Fixed steps of 1/60 s<br/>from 0 to 1.5 s"]
    steps --> draw["One frame drawn"]
    draw --> read["Pixels read back<br/>through the engine"]
    read --> result["window.__null3dHold"]
    setup -. "first error" .-> result
    steps -. "first error" .-> result
```

</details>

## Hold mode

Start hold mode with the `?hold=<seconds>` switch in the page's address, or with the `hold` option of `createEngine` ([hold.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/hold.ts)):

```ts
// page.ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  hold: 1.5, // seconds of sketch time
});
const { width, height, pixels } = await engine.captureFrame(); // RGBA8 rows, top row first
```

In hold mode, the engine does this:

1. It seeds the engine's random generator, [`math.random`](../api/math.md#random-numbers), in the sketch's thread, and makes `Math.random` draw from it too. This happens before the sketch module loads.
2. It runs the sketch's setup. The sketch's `assets` calls run one at a time, in the order the sketch made them.
3. It steps the sketch from time 0 to the held time. The first frame is at time 0 and its `onUpdate` gets a step of 0. Each later frame adds a fixed step of 1/60 second, and the last one lands on the held time exactly. The sketch's own fixed steps fall due from the sketch time, so every hold runs the same ones. At the default rate, each frame after the first runs one.
4. The sketch reads `preferences.reducedMotion` as `false`, so the frame does not depend on the computer's settings.
5. It draws the last frame on the canvas and reads its pixels back. The GPU passes of the other frames never run, and [`time.drawn`](../api/time.md#the-time-object) is false in them.
6. It publishes the frame, or the error that stopped it, as `window.__null3dHold`.

`createEngine` resolves once the frame is read back, and `engine.captureFrame()` returns that frame. `engine.mode.hold` gives the held time, and it is `null` for a live engine. After the held frame, the engine draws nothing more: it runs no frame loop, so `engine.measure()` finds no frames. The hold's result gives the held frame's own figures instead. The engine draws no frame before the held one, so the held frame creates every GPU object and uploads the whole scene.

A hold at 1.5 seconds runs 91 frames: frame 1 at time 0, then 90 steps. In the last `onUpdate`, `time.now` is 1.5 and `time.frame` is 91.

Motion vectors need the frame before the last one, so with them the engine draws that frame too.

Some effects show their result one frame late: screen-space reflections, screen-space bounce light and light probes. Tasks on the job workers can also answer after the last step. In these cases the engine draws one more frame at the held time. That frame runs none of the sketch's code, so the hold still reports the last step's frame number.

With motion vectors, the engine draws no such extra frame, because it would show no motion. The frame before the held one already gives the effects what they read. Hold mode waits for the tasks before each of the two frames, and before the frame ahead of them. Each of the two then draws the answers of the frame before it, one step apart. This works for a sketch that queues a task in every frame, and for one that queues its next task only when the last one has answered. The tasks that the held frame queues are not in its picture.

Hold mode waits for the sketch's tasks on the job workers, and for the levels of detail that meshes made in code plan. Each of its waits for the tasks lasts up to 10 seconds, and then it warns and draws anyway. It waits up to five minutes for the plans, then stops with [E1408](../errors/E1408.md). Give a mesh `levels: false` when a test should draw it without levels.

<details>
<summary>Technical details: what hold mode waits for</summary>

- Hold mode waits after the setup, before the first step. It waits again after the last step, before the extra frame. A task that never answers delays the hold twice. With motion vectors, it waits after the setup, before each of the two drawn frames and before the frame ahead of them. Such a task then delays the hold up to four times.
- With motion vectors, a mesh made in code that first draws in the held frame draws without its levels, because no frame follows that could show them.
- While plans are still running, the console says every 10 seconds which meshes still plan.
- The plans hand over their levels one at a time, in the order they started, whatever order the job workers answer in. So the steps find the same scene on every run, and the levels' meshes take the same places in engine memory.
- The extra frame draws the debug lines of the last `onUpdate` again, so the picture shows the same lines as the frame before it.
- The held frame creates every GPU object and uploads the whole scene.

</details>

The switch wins over the option. A bare `?hold` holds at the time of the `hold` option, or at 0 without one. The time must be from 0 to 600 seconds, or the start fails with [E1407](../errors/E1407.md).

Hold mode works in every thread mode and on every GPU tier. The single-threaded build runs the sketch on the page's thread, so there the page's `math.random` is seeded too. The page's `Math.random` draws from it until the engine stops.

## A held frame from the command line

`bunx @null3d/cli shot` draws one held frame of your page, with no test code ([shot.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shot.js)). It starts your project's own Vite dev server and opens the page with `?hold` in a headless browser. Then it saves the frame as a PNG file:

```sh
bunx @null3d/cli shot --out shot.png --time 1.5 --gpu webgl2
```

Beside the image, it saves `shot.json` with the frame's time, number, GPU tier and figures, and with what the page logged. When the hold fails, it prints the error and saves no image. [The `null3d` command](../cli/null3d.md) lists its options.

A time on its own cannot show a state that a key press or a click causes. `--script` drives the page with a timed script. Its keys, pointer and property writes land at sketch times, and each shot step draws one image:

```sh
bunx @null3d/cli shot --script drive.script --out tour.png
```

[Timed scripts](../cli/null3d.md#timed-scripts) gives the steps and the addresses of objects and properties.

## Image tests from the command line

`bunx @null3d/cli test` runs your image tests with no test code ([test.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/test.js)). List them in `null3d.json` in your project's folder:

```json
{
  "tests": [
    { "name": "start", "sketch": "sketch.ts", "hold": 1.5 },
    { "name": "harbor", "sketch": "sketch.ts?view=harbor", "hold": 4, "tiers": ["webgpu", "webgl2"] }
  ]
}
```

`test` type checks the project and runs its lint script. Then it holds each sketch at its time on each of its GPU tiers, 320 x 180 pixels unless the test gives a `size`. It compares each image with its reference in `tests/references/`, and prints one line per result, with the image files:

```text
PASS  start on webgl2: it matches the reference (image test-results/null3d/chrome-real-gpu/webgl2/start.png)
```

A test can give `script` instead of `hold`. It then draws each shot step of the script, under the name `<test>-<shot>`, and each state keeps its own reference.

The first run of a new test fails, because the test has no reference yet. Open its image, and when it is right, keep it with `bunx @null3d/cli test --update-references`. [The `null3d` command](../cli/null3d.md#test) gives the settings of a test, where the files go, and what each line says.

## Frames that stay the same on every run

![Glossy balls bouncing in a stone pen, the frame that a hold at 3 seconds draws.](../images/guides/testing/hold-mode-frame.webp)

A held frame is the same on every run.

- Move things with `time.now`, the frame's step (`dt` or `time.dt`), or in `onFixedUpdate`. `Date.now()` and `performance.now()` change from run to run.
- Use `math.random` or `Math.random`: hold mode seeds both. Random numbers from another source, such as `crypto.getRandomValues`, are not seeded.
- Expect no input, unless the test gives a timed script. A plain hold reads none: every key and button stays up, and the pointer stays at the canvas's top-left corner. A script's key and pointer steps reach the sketch at their times.
- Finish loading in the setup. Await every asset there, because the hold starts when the setup's promise resolves. A sketch that adds large models after the first frame on a live page waits for them when `engine.held` is true ([A fast start](start-time.md#draw-the-first-frame-before-the-large-models)).
- Pass test settings in the sketch module's address, such as `new URL('./sketch.ts?view=harbor', import.meta.url)`, and read them in the sketch with `new URL(import.meta.url).searchParams`. The page's messages reach the sketch only after the hold, because `createEngine` resolves after it. Put code that the sketch shares with a module it loads later in a file of its own. In a build, a later module that imports from the sketch's file itself can take the settings away.
- Keep a reference image per GPU tier, and force the tier with `?gpu=webgpu`, `?gpu=compat` or `?gpu=webgl2`. The tiers can differ slightly at edges.
- Compare with a small tolerance. A software GPU in CI and a real GPU differ at object edges. `bunx @null3d/cli test` counts a pixel as different past 10% of the color range ([compare.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/compare.js)). It fails an image when more than 0.1% of its pixels differ, or when red, green or blue moves by more than one level of 255 per pixel on average ([References and results](../cli/null3d.md#references-and-results)).

Loads that run side by side are safe in a held frame or a replay. The engine then runs the sketch's `assets` calls one at a time ([Hold mode](#hold-mode)), and a model makes its textures in the file's order.

The [hold mode demo](https://github.com/null3d-engine/null3d/tree/main/examples/hold-mode) drops 400 balls from random places, and moves them by each frame's step. Every live run differs. With `?hold=3`, every run draws the same frame.

## When a hold fails

Hold mode stops at the first error and publishes it with `ok: false`:

| Failure | What the result says |
| --- | --- |
| The time is not a number of seconds from 0 to 600 | [E1407](../errors/E1407.md) |
| The sketch or the engine failed during a step | [E1408](../errors/E1408.md), with the sketch time and the frame of the failure |
| The frame could not be drawn or read back | E1408, with the reason |
| The sketch's setup threw, or a thread did not start | The same error that a live start gives, such as [E1405](../errors/E1405.md) |
| The browser took the GPU away | [E1302](../errors/E1302.md). Hold mode draws on one device, so it does not start a new one. |
| A level-of-detail plan did not answer after five minutes | [E1408](../errors/E1408.md), naming the meshes that still plan |
| Work that the sketch named with `ctx.engine.settleAfter` rejected | [E1408](../errors/E1408.md), with the work's message, because the held frame would miss that part. The steps run with no wait, so the hold hears of the rejection only at the held frame, or before the first step, and E1408 gives that time. With the motion debug view, it hears at the step before the held frame |
| The recording cannot be downloaded or read, or it is of another sketch | [E1435](../errors/E1435.md) |

A live engine logs an error in `onUpdate` and carries on. Hold mode stops instead, so a test fails at once. The console shows the sketch's error with its stack.

## Reading the result in a test

A test runner opens the page with `?hold` and waits for `window.__null3dHold` ([hold.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/hold.ts)). The engine sets it the moment the hold ends, so a runner never waits out a timeout on a page that failed. The page needs no test code of its own.

| Field | Held frame | Failed hold |
| --- | --- | --- |
| `ok` | `true` | `false` |
| `time`, `frame` | The sketch time in seconds, and the frame's number | Absent |
| `tier` | The GPU path that drew the frame | Absent |
| `width`, `height`, `pixels` | The frame's size, and its pixels as RGBA8 rows in a `Uint8Array`, top row first | Absent |
| `stats` | The frame's figures in the form that `engine.measure()` returns: CPU time by thread and phase, draw calls, uploads and pipelines. GPU time is null: the engine times the GPU only while `engine.measure` runs | Absent |
| `directDraws` | `true` when the engine drew with the direct-draw path, `false` otherwise, as on WebGL2 | Absent |
| `clusterPatches` | `true` when the frame drew a cluster tree's patches as ranges on the job workers, `false` when it drew the whole levels, and `null` where the GPU path picks the patches itself or the count belongs to another frame | Absent |
| `script` | What a timed script's dump steps read, and the steps that failed, when the page gave a script | Absent |
| `replay` | What a replay gave, when the held frame is a recording's last frame | Absent |
| `code`, `error` | Absent | The error's code, or `null` for an error without one, and its message |

With Playwright, a test reads the result like this:

```ts
// tests/boat.spec.ts
await page.goto('/?hold=1.5&gpu=webgl2');
await page.waitForFunction(() => (window as any).__null3dHold);
const result = await page.evaluate(() => {
  const held = (window as any).__null3dHold;
  if (!held.ok) return held;
  let binary = '';
  for (let i = 0; i < held.pixels.length; i += 0x8000)
    binary += String.fromCharCode(...held.pixels.subarray(i, i + 0x8000));
  return { ...held, pixels: btoa(binary) };
});
if (!result.ok) throw new Error(result.error);
const pixels = Buffer.from(result.pixels, 'base64'); // compare with the reference image
```

The engine reads the pixels back with its own GPU code and takes no screenshot of the canvas. Some browsers change what a page reads from a canvas, to stop fingerprinting.

## Record a session that went wrong

A bug on a phone can replay on this computer. Open your page with `?record`: the engine records each frame's step and the input that the sketch read, from the page's first frame, and a **Save recording** button appears ([record-button.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/record-button.ts), [recording.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/recording.ts)). The page must be a development build, or a production build with `null3d({ urlSwitches: true })` ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts), [dev.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/dev.ts)).

Reproduce the bug, tap it, and copy the file to the computer. The recording keeps the sketch's random seed and [start data](../api/page.md#start-data), so the setup builds the same scene on the replay.

Open the same page with `?replay=<file>` ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)), or replay a file from anywhere with the command line. The page must run the sketch module that recorded the session, or the start fails with [E1435](../errors/E1435.md).

```sh
bunx @null3d/cli shot --replay bug.n3dr --out bug.png
```

The replay runs the recording's frames in order, with their recorded steps and input, and draws the last one. It reads no live input. Its pixels differ from the phone's as any two GPUs' do, so a replay proves the frames and not the picture. A recording stops at 600 seconds of sketch time.

## Browser tests of a whole app

Image tests check pictures. A game or an app also needs a suite that opens its real page in a browser, drives it and checks what it did.

The null3d-develop agent skill's [`references/e2e-testing.md`](https://github.com/null3d-engine/null3d/blob/main/skills/null3d-develop/references/e2e-testing.md) gives the whole setup, with a worked spec. Its [`references/scene-testing.md`](https://github.com/null3d-engine/null3d/blob/main/skills/null3d-develop/references/scene-testing.md) gives the Playwright config, the two lanes and the CI workflows. Their main rules:

- Run Playwright Test with its own pinned Chromium, installed with `bunx playwright install chromium`. Use one browser version on every machine, and never the installed Google Chrome.
- Start the real app with Playwright's `webServer`: the dev server, and the production build through `vite preview`. CI tests the production build.
- Serve the page from `localhost` or over HTTPS, with the null3D Vite plugin, which sends the isolation headers.
- Wait for `engine.firstFrame`, for `window.__null3dHold` in a held page, or for the app's own hook. Never wait with a fixed sleep.
- Give the page a read-only test hook. It holds the state, a hash of it and the input recording, and the same input functions that the UI calls. The sketch has no DOM, so input starts on the page and reaches the sketch by [message](../api/page.md).
- Assert game logic on state and hashes. Assert pictures with hold-mode image tests, never with browser screenshots.
- Split the tests into two lanes. A push suite asserts state on every push. A visual lane compares held frames with references per renderer and GPU tier, nightly and on pull requests that change what the scene draws.
- Step the logic in fixed ticks, seed every random number with [`math.seed`](../api/math.md#random-numbers), and keep `Date.now()` and `performance.now()` out of it. A recording then replays to the same hash.
- Give each copy of the project its own port, fail a test on any console error, and record a trace on the first retry.
- Keep real phones and tablets, and frame-rate timing, out of CI.

### Record the shader words that a test reaches

A suite that drives the game's states can also write the list of shader permutation words that a production build copies. Open the page with `withRecordingSwitch(address)` from `@null3d/cli/shaders`, drive it, then call `saveRecordedWords(page, 'shader-permutations.txt')`. It ends the page's recording and adds the words to the list. [Record from your browser tests](shader-builds.md#record-from-your-browser-tests) shows a spec.

## Readiness marks

At each step of its start, the engine writes a data attribute on its canvas. It also writes a performance mark with the same name on the page's timeline ([readiness-marks.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/readiness-marks.ts)). A timing tool then reads the start from the page alone, with no hook in the app and no knowledge of its UI. The names are fixed.

Each value is the step's time in milliseconds from the page's navigation, on the clock of `performance.now()`, with one decimal, such as `1834.6`. The mark's name is the attribute's name without `data-`.

| Attribute | The step |
| --- | --- |
| `data-null3d-engine-start` | `createEngine` began the start. A start on the canvas of an engine that is still stopping begins once that engine has stopped |
| `data-null3d-core-ready` | The WebAssembly core has downloaded and compiled |
| `data-null3d-setup-start` | The sketch's setup function started |
| `data-null3d-decode-done` | Every texture load of the first view's [residency group](../api/engine.md#residency-groups) that the setup started has decoded, or failed. A setup that loads no such texture marks it when it returns |
| `data-null3d-setup-end` | The setup function returned, so the scene is built |
| `data-null3d-pipelines-ready` | The first frame's pipelines are built |
| `data-null3d-upload-done` | The GPU holds the first maps that the first frame waits for, those of the first view's residency group. In a scene with no later group and no progressive texture, these are every texture that the setup loads, so this mark has the same time as `data-null3d-textures-resident` |
| `data-null3d-textures-resident` | Every texture of the scene holds its full mip chain on the GPU, when `engine.texturesResident` resolves |
| `data-null3d-first-frame` | The GPU finished the first frame, when `engine.firstFrame` resolves |
| `data-null3d-scene-built` | The scene is built after its first frame, when `engine.sceneBuilt` resolves: every load, upload, pipeline build and piece of work that the sketch named with `ctx.engine.settleAfter` has ended, without waiting for the preset check |
| `data-null3d-settled` | The scene finished loading after its first frame, when `engine.settled` resolves: every load, upload, pipeline build and piece of work that the sketch named with `ctx.engine.settleAfter` has ended, and the preset check has ended |
| `data-null3d-pipelines-count` | How many distinct pipelines the GPU built up to and including the first frame: the figure that `engine.measure()` gives as `load.firstFramePipelines`, and the pipelines of the start's [stored list](start-time.md#pipelines-on-phones). It is a whole number, not a time, and has no performance mark |

A tool waits for `data-null3d-first-frame` and `data-null3d-textures-resident`. Once both are on the canvas, the other marks are too. A step that a start never reaches, such as a first frame after a failed setup, has no mark. `bunx @null3d/cli bench start` reads the marks of cold starts of your production build under phone and desktop profiles ([The `null3d` command](../cli/null3d.md#bench-start)).

The canvas takes neither `data-null3d-scene-built` nor `data-null3d-settled` after work that the sketch named has failed ([E1448](../errors/E1448.md)). So give a wait for them a time limit. After a texture stall ([E1109](../errors/E1109.md)), the canvas still takes both marks once memory frees and the scene settles, but `engine.sceneBuilt` and `engine.settled` stay rejected. So a timing tool must also read the two signals, because a mark does not tell that the scene loaded whole.

```ts
// tests/start.spec.ts
await page.goto('/');
const canvas = page.locator('canvas');
for (const step of ['first-frame', 'textures-resident'])
  await expect(canvas).toHaveAttribute(`data-null3d-${step}`, /\d/, { timeout: 60_000 });
const marks = await canvas.evaluate((element) => ({ ...(element as HTMLElement).dataset }));
// { null3dEngineStart: '212.4', null3dCoreReady: '640.1', ..., null3dPipelinesCount: '23' }
```

The table lists the marks in the order of a start whose first frame waits for its textures. Its setup awaits its texture loads, names no later residency group, makes no texture progressive and runs no warm-up, and its preset is fixed. In such a start:

- `engine-start`, `core-ready`, `setup-start`, `decode-done` and `setup-end` come in that order.
- `pipelines-ready` and `upload-done` both come after `setup-end`, in either order.
- `upload-done` and `textures-resident` have one time.
- `first-frame` comes last.

These orders hold for every start:

- `engine-start`, `core-ready` and `setup-start` come in that order, and every other mark comes after `setup-start`.
- `pipelines-ready` comes no later than `first-frame`.
- `decode-done` comes no later than `upload-done`, and `upload-done` no later than `textures-resident`.

Some starts change the rest of the order:

- A scene with a later residency group marks `upload-done` once the first view's textures are on the GPU. Its `textures-resident` waits for the later groups too, so it can come after `upload-done` and after `first-frame`.
- A scene whose first view is progressive marks `upload-done` when its reduced first maps are up. Its `textures-resident` waits for their full chains, so it comes after `upload-done`, even when the scene names no later group.
- A setup that starts a texture load and does not await it can return first. The first frame does not wait for a texture that is still decoding, so `decode-done`, `upload-done` and `textures-resident` can come after `setup-end` and after `first-frame`.
- A setup that awaits `scene.warmUp()` builds the pipelines and draws the first frame while it runs, so `pipelines-ready` and `first-frame` come before `setup-end`.
- Some frames draw while textures upload. The first frame then does not wait for them, so `upload-done` and `textures-resident` can come after `first-frame`. A scene draws such frames when it reads the frame before, with temporal anti-aliasing, screen-space reflections or bounce light.
- A warm-up in the setup, a probe that captures a frame's draws and a GPU pick that waits for a frame also draw such frames. So do hold mode, `?load-frames=off` and the [preset check](../concepts/quality-presets.md#the-preset-check) while it runs. The engine runs that check on a preset that it chose itself, when a lighter one exists and no earlier start stored a result.
- Where a browser compiles WebGL2 programs without `KHR_parallel_shader_compile`, the first frame waits for the programs that it draws with, one at a time, and `pipelines-ready` holds that time. The other programs compile after it, between frames. `engine.measure()`'s `load.warmUpMs` and `load.firstDrawMs` say the same.

The marks describe one start. A scene swap with `engine.swapScene` leaves them as they are: time a swap with its promise and its `onProgress` stages. A destroyed engine leaves its marks on the canvas.

A new engine on the same canvas removes them when its start begins, and writes its own. A GPU loss after the first frame changes no mark.

The page's timeline keeps the old performance marks beside the new ones. So once the canvas holds the new start's first-frame and textures-resident attributes, read the entries that come after the newest `null3d-engine-start`. With several engines on one page, read each canvas's attributes, since the timeline mixes the engines' marks.

<details>
<summary>Technical details: where the marks come from</summary>

The page writes `engine-start` and `core-ready` itself. The sketch thread and the thread that draws keep the times of the other steps in the shared metrics header, once per engine ([metrics.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/metrics.ts)). The page reads them in its check for the first frame, once per animation frame until that frame, and again when the textures are resident. Each mark is written once per start, so the page's thread does no work for the marks in the frames after the first.

`pipelines-ready` is the end of the warm-up that `load.warmUpMs` measures, and `data-null3d-pipelines-count` is `load.firstFramePipelines`.

</details>

## Run a very large scene on a software renderer

CI's Linux runners have no GPU, so Chromium draws with SwiftShader, a GPU in software ([The browser and the GPU path](#the-browser-and-the-gpu-path)). Every frame runs on the CPU. A scene with thousands of KTX2 files can spend minutes decoding them there, and its textures then upload within the preset's budget.

The engine uploads the first view's textures in frames that draw nothing. So the first drawn frame holds a map for every texture of the first view. A progressive texture draws its reduced chain there. Those frames clear the canvas to the background, which a loading screen covers.

A page that turns that off with `?load-frames=off` can capture the scene before its maps are resident. So can a frame that a pass, a pick or a waiting probe keeps drawing.

### Name the lowest preset

Pass `preset: 'low'` to `createEngine` ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)). The engine picks a preset from the device's pointer, screen and memory. It never reads the GPU's name ([chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts)).

The GPU path caps the preset it picks at Medium on WebGL2. A software runner reports the hints of a desktop, so the engine starts it at High. A memory reading under 4 GB lowers the start by one. The preset check then spends seconds measuring frames that the CPU cannot draw in time.

Naming the preset skips the preset check. `presetCheck` takes only `'during-play'`, `'before-play'` or `'first-run'`, and the API has no value that turns the check off ([check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/check.ts)). The check runs only when the engine chooses the preset itself, so a named preset skips it ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)). Hold mode skips it too.

### Draw few pixels

Give the canvas a small CSS size, such as 320 x 180 or 640 x 360, and pass `maxPixelRatio: 1`. The drawing buffer is the CSS size times the lower of that cap and the screen's pixel ratio. A cap of 1 therefore makes it the CSS size ([canvas-watch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/canvas-watch.ts)).

SwiftShader fills pixels on the CPU, so the frame's cost grows with the pixel count. A 320 x 180 canvas draws one sixteenth of the pixels of 1280 x 720.

### Raise the upload budget

`uploadBytesPerFrame` is a quality setting, not a `createEngine` option. Change it in the setup with `quality.set({ uploadBytesPerFrame })` ([presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts)). It takes a whole number from 65,536 (64 KiB) to 67,108,864 (64 MiB), and Low starts it at 2 MiB.

A higher budget uploads more texel bytes in each frame, so every texture reaches the GPU in fewer frames. Those frames draw nothing and run fast. The switch `?load-frames=off` makes each upload frame draw the scene too, which takes longer. For a test that waits for residency, 64 MiB is the fastest choice.

### Keep the texture files small

The KTX2 loader transcodes each image at the size that its file stores, with every mip level ([ktx2.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ktx2.ts)). It never downsamples a texture at load.

A file larger than the device's maximum texture size fails with [E1412](../errors/E1412.md). The [texture memory budget](../concepts/quality-presets.md#texture-memory) can still drop the largest mip levels of a texture from a file ([budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs)). The GPU then samples a smaller size, such as 2048 x 2048 or less for a 4096 x 4096 map.

Low sets that budget to 256 MiB. Keep the scene under it, or raise it with the `textureMemoryMiB` option of `createEngine` or `quality.set({ textureMemoryMiB })` ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)). Give the test fewer maps and smaller ones, and leave out the maps that its check does not need.

### Start the loads together

In a live page, the setup's `assets` calls run side by side, and each KTX2 transcode runs on a job worker ([runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts)). Start them together, as with `Promise.all`, before the first `await`, so the transcodes queue behind one another and the workers stay busy. Awaiting each load before starting the next leaves the transcoder idle between files. Hold mode runs the calls one at a time instead, for a repeatable picture.

### Wait for the textures

`engine.firstFrame` resolves when the GPU finishes the first frame that draws. By default that frame holds a map for every texture of the first view, because the uploads ran in frames that drew nothing. A progressive texture draws its reduced chain there. The textures of a later [residency group](../api/engine.md#residency-groups) upload after it.

With `?load-frames=off` a large texture can still be uploading in the frames after it. So can a frame that a pass, a pick or a waiting probe keeps drawing ([Wait for the first frame](../api/engine.md#wait-for-the-first-frame)).

`engine.texturesResident` resolves only when every load has decoded or failed and no texture waits to upload ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)). Await it before a screenshot on either kind of device, and give the test a timeout of minutes:

```ts
await engine.firstFrame;
await Promise.race([
  engine.texturesResident,
  new Promise((_, fail) => setTimeout(() => fail(new Error('textures not resident')), 10 * 60_000)),
]);
```

A scene that starts the loads of a later residency group at the first frame resolves `engine.texturesResident` before those loads start. A capture of the whole scene then also awaits `engine.resident(group)` for that group.

For a capture from a live page, also turn the governor off in the setup with `quality.set({ governor: false })`. Phones and tablets run it by default. It lowers the render scale and settings when frames run long, so the picture can vary ([Quality API](../api/quality.md#the-frame-budget-governor)).

A recorder that steps the scene's clock still runs long in real time, as each frame waits for its screenshot. Each step of the render scale then shows as a one-frame jump. It lines up with whatever the scene does in that frame.

### Draw once with hold mode

A screenshot test needs one frame rather than a live loop. Open the page with `?hold=<seconds>`, or pass the `hold` option, and wait for `window.__null3dHold` ([Hold mode](#hold-mode)).

Hold mode draws one frame, and every texel that is ready is on the GPU by then. A setup with more texels than one frame's budget uploads them in steps while it runs, and the held frame uploads the rest at once ([runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts)). It also waits for the sketch's tasks and level plans before that frame. So a software renderer pays for one slow drawn frame instead of many, and the picture is the same on every run.

Hold mode runs the sketch's load calls one at a time, so a large set of files loads more slowly than a live page. Their textures upload in steps while the files load, and all of them are on the GPU before the picture draws. A test that must load thousands of files can use a live page with the settings above. It turns the governor off for the capture, then takes its screenshot after `engine.texturesResident`.

Keep these settings in the test page, not in the page that ships, so the shipped preset and pixel ratio stay as you chose them.

## Check every rendering mode

A scene that looks right and runs well in one setup can fail in another. Before you call a scene done, check frame rate, memory and looks in each of these:

| Switch | What it shows |
|---|---|
| `?gpu=webgpu&direct=off` | WebGPU with indirect draws |
| `?gpu=webgpu&direct=on` | WebGPU with direct draws, which holds more memory on some devices |
| `?gpu=compat` | WebGPU's compatibility mode, with fewer features |
| `?gpu=webgl2` | WebGL2, where the CPU culls and the draw calls cost more |
| `?preset=low` to `?preset=ultra` | Each quality preset. High on WebGL2 and compatibility runs at Medium. With no preset, the start-up check picks one |

Follow these rules when you measure:

- **Measure the whole camera path.** A part of it can read far better than the worst moment, so never quote a part as the whole.
- **Repeat each run.** One run misleads: two like runs can differ by a third. Fix the pixel ratio, and note what else the machine is doing.
- **Watch it move.** A held frame shows no popping, flicker or lag. Record a live camera and look at the frames.
- **Test on real devices.** Use phones and tablets of different form factors, and large and small screens. [Phones and tablets](phones.md#testing-on-real-devices) says how.

To read the numbers, open the stats overlay with `?stats=open`:

- **Frames per second:** read the average and the slowest second, and count the seconds under your target. An average hides a stall.
- **Frame work:** `Sketch`, `Drawing` and `GPU` say which side is slow. A bar past the mark is over the frame's budget.
- **Scale:** under 1.00, the frame-budget governor has lowered the render scale to keep the time, so the frame rate alone flatters the scene.
- **Memory:** read `GPU textures` and `GPU buffers` on each path, and the page's limit in [Phones and tablets](phones.md#memory).

## Switches for tests

The engine reads these switches from the page's address in development builds ([switches.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/switches.ts)): the dev server, the `null3d` command's runs and the CDN build's development entry, `lib-dev/index.js`. A production build and the CDN build's production entry, `lib/index.js`, ignore them. A production build of the Vite plugin without the `urlSwitches` option writes one warning to the console at start when the page's address holds any, with their names. The warning names only words that the engine reads, so a game's own setting such as `?mode=` gets none. A game's own setting with the name of a switch, such as `?fps=` or `?check=`, counts as that switch and gets the warning. `null3d({ urlSwitches: false })` keeps the switches off in every build without the warning, and the CDN build's production entry writes none.

To use them in a production build of test pages, turn on the Vite plugin's `urlSwitches` option: `null3d({ urlSwitches: true })`. For a benchmark page that loads the CDN build, `bun run build:cdn --url-switches` does the same ([A page with no bundler: the CDN build](../getting-started/cdn.md#production-and-development-entries)).

The engine's switches reach the engine itself. A page's own switch reaches its sketch only as start data: the setup runs in the sketch worker, where `window` and `document` do not exist. Read `location.search` on the page and pass the values as `createEngine`'s `sketchData` ([Start data](../api/page.md#start-data)). A setup that reads `window.location` finds nothing, so its switch silently does nothing.

### The browser and the GPU path

Let the engine pick the GPU path in a test that asserts state, as it does for your players. The engine's own tests cover WebGPU and WebGL2, so such a suite passes on either path. An image test names its tiers, because each reference belongs to one tier.

A forced path that the browser lacks does not fall back: the start fails with [E1301](../errors/E1301.md). A page that sets its ready mark only after the start then never sets it, and each test waits out its timeout.

Playwright's default headless Chromium reports `navigator.gpu`, but its adapter request resolves to null without `--enable-unsafe-webgpu`. The engine then draws WebGL2 at Medium. On a Linux CI runner with no GPU, that switch alone offers no adapter. There, start Chromium with the switches that the `null3d` command uses for SwiftShader, a GPU in software:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

/** Chromium switches for WebGPU and WebGL2 on SwiftShader, a GPU in software. */
const softwareGpu = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=swiftshader',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
  '--hide-scrollbars',
];

export default defineConfig({
  workers: 1,
  use: { launchOptions: { args: softwareGpu } },
});
```

SwiftShader draws every frame on the CPU. A page takes seconds where a GPU takes milliseconds, and pages in parallel slow each other, so run one worker. The switches `--no-sandbox` and `--enable-unsafe-swiftshader` lower Chromium's guard against a hostile page, so open only your own pages with them.

`ignoreHTTPSErrors` lets the test browser open a page on a local certificate. It does not turn on WebGPU, and a plain `http://localhost` page is a secure context already.

`engine.capabilities.tier` in the page, or the `tier` field of `window.__null3dHold`, names the path that drew a frame. Record it beside a result, but never take it as proof that the scene is right.

The default headless Chromium can draw on SwiftShader even on a machine with a GPU, as it does on a Mac. A test that times frames or must draw on the real GPU launches Playwright's full Chromium with `channel: 'chromium'` and none of the switches above. Then it checks that the tier is `webgpu`. A WebGL2 tier proves nothing there, because WebGL2 can draw on SwiftShader with no switch at all.

To time frames without a test of your own, run `bunx @null3d/cli bench frames`. It times a production build on the real GPU by itself, when `CI` holds no value.

When the path that you ship matters, test it once on a machine with a GPU. There `CI= bunx @null3d/cli shot` draws on the real GPU, and `shot.json` names the tier that drew. The command serves the dev server, which draws both paths. A build that ships one path through `shaders.gpuPaths` stops with [E1308](../errors/E1308.md) on a device without it, so check the production build there too.

### Common switches

| Switch | Effect |
| --- | --- |
| `?hold=1.5` | Hold mode at 1.5 seconds of sketch time; a bare `?hold` holds at the `hold` option's time, or at 0 |
| `?gpu=webgpu`, `?gpu=compat`, `?gpu=webgl2` | Force a GPU tier, where the device has it |
| `?direct=on`, `?direct=off` | On WebGPU, force the direct or the indirect draw path on any device, in place of the start-up probe's choice, to compare GPU time. The probe runs only on an Apple GPU in WebKit. `engine.capabilities.directDraws` says which path the engine took, and `engine.capabilities.drawPath` says why ([Performance guide](performance.md#how-the-engine-batches-builds-pipelines-and-times-frames)) |
| `?preset=low`, `?preset=medium`, `?preset=high`, `?preset=ultra` | Fix the quality preset, within the GPU path's highest, and it wins over the crash marker: a crashed start does not lower it |
| `?aa=msaa`, `?aa=fxaa`, `?aa=none` | Set the anti-aliasing mode, in place of the `antialias` option. A phone or tablet without transient attachments still draws FXAA for `msaa` on WebGPU ([Anti-aliasing](../concepts/backends.md#color-and-anti-aliasing-on-each-tier)) |
| `?min-ratio=1`, `?min-ratio=0` | Set the fewest device pixels per CSS pixel that the scene draws at, in place of the `minPixelRatio` option, or take that floor away ([A floor in CSS pixels](../concepts/quality-presets.md#a-floor-in-css-pixels)) |
| `?target-fps=display`, `?target-fps=90` | Set the frame rate that the preset check and the governor defend, in place of the `targetFps` option: the display's full rate, or at most that many frames per second ([The target frame rate](../concepts/quality-presets.md#the-target-frame-rate)) |
| `?preset-check=during-play`, `?preset-check=before-play`, `?preset-check=first-run` | Set when the preset check measures, in place of the `presetCheck` option: in the first frames of play, before play, with `createEngine` waiting for it ([The preset check](../concepts/quality-presets.md#the-preset-check)), or once at the game's first run ([The calibration of a first run](../concepts/quality-presets.md#the-calibration-of-a-first-run)) |
| `?check=fresh` | Measure the quality preset again, as on a first visit, instead of taking the stored result of an earlier [preset check](../concepts/quality-presets.md#repeat-visits) |
| `?builds=fresh` | Start each pipeline build when the first frame asks for it, as on a first visit, instead of building the [stored list](loading-screens.md#repeat-visits) of an earlier start's first frame ahead of it |
| `?shaders=fresh` | Compile every shader again, as on a first visit, instead of reusing what the browser compiled before |
| `?jobs=<count>` | Set the most job workers in a development build, up to the logical cores, so runs on different machines compare one count ([Architecture](../concepts/architecture.md#when-the-job-workers-start)) |
| `?latency=pipelined`, `?latency=low` | Pick the latency mode |
| `?threads=off` | The single-threaded build |
| `?view=levels` | Draw a debug view, here the levels of detail, with no code change ([Debug views](../api/debug.md#the-view-from-the-address)). The switch takes any view name that `debug.view` takes |

### Act like another browser

| Switch | Effect |
| --- | --- |
| `?depth=reversed`, `?depth=reversed-gl`, `?depth=standard` | Force a WebGL2 depth mode. `reversed-gl` draws as browsers without the `EXT_clip_control` extension do, such as Firefox |
| `?uploads=copy` | On WebGL2, upload a copy of the data, as browsers that refuse to read shared memory need |
| `?multidraw=off` | On WebGL2, draw as a browser without the `WEBGL_multi_draw` extension does: the engine probes none and draws the whole levels of a cluster tree in place of its patches ([Levels of detail](../concepts/lod.md#cluster-levels)) |
| `?compile=wait` | On WebGL2, compile shader programs one at a time between frames, the drawn ones first, as on browsers without the `KHR_parallel_shader_compile` extension |
| `?compression=bc`, `?compression=astc,etc2`, `?compression=none` | Keep KTX2 textures to the compressed formats that the list names, of those the device has, as on a device with only those. `none` gives every KTX2 texture `rgba8unorm` |
| `?wake=message` | Make the worker threads wake each other with messages, as browsers without `Atomics.waitAsync` need, such as Firefox before 145 |
| `?render=main` | Draw on the page's main thread |

### Switches for measuring

These change what a run measures. [Measure fairly](performance.md#measure-fairly) gives the method.

| Switch | Effect |
| --- | --- |
| `?fps=<rate>` | Draw at most this many frames a second, so that displays of different rates compare |
| `?queue=<count>`, `?queue=off` | Let this many frames wait on the GPU, or no limit; the engine keeps two by default |
| `?gpu-samples=every` | Time every drawn frame instead of one in eleven, for `engine.measure`'s slow-frame figures |
| `?prepass=on`, `?prepass=off` | Turn the depth prepass on or off, in place of the preset's choice |
| `?occlusion=on`, `?occlusion=off` | Turn GPU occlusion culling on or off |
| `?load-frames=on`, `?load-frames=off` | Force or stop the frames that run texture uploads without drawing, to measure their effect. Without a switch the engine keeps them on ([Loading screens](loading-screens.md#the-first-frame)) |

Other switches measure what one engine saving costs.

<details>
<summary>Technical details: switches that measure one engine saving</summary>

| Switch | Effect |
| --- | --- |
| `?display-check=off` | Where the page's main thread draws, stop the checks of the display. While the frames run slower than the display, two frame callbacks now and then draw nothing, and the time between them measures the display's refresh rate. The switch measures what they cost |
| `?cells=off` | Cull every object, with no [grid cell](../concepts/culling.md) out of view skipped first, to measure what skipping cells saves |
| `?skinning=compute` | On WebGPU, skin every skinned mesh once per frame in the skinning pass, a compute pass, instead of in the vertex shader of each pass that draws it, to compare the two ([Animation](../api/animation.md#skinned-meshes)) |
| `?skinning=full`, `?skinning=skip`, `?skinning=narrow` | On WebGPU, skin in the skinning pass with fewer of its savings, to measure each one. `full` skins every character that a view draws in every frame, with normals and tangents as 32-bit floats. `skip` keeps only the skip of unchanged poses, and `narrow` keeps only the 8-bit normals and tangents |
| `?scene-format=rg11b10`, `?scene-format=rgba16f` | Draw the HDR scene color in the packed small float format, 4 bytes a pixel, or in 16-bit floats, 8 bytes a pixel, where the device can draw it. A transparent canvas always takes 16-bit floats ([GPU tiers and backends](../concepts/backends.md#color-and-anti-aliasing-on-each-tier)) |
| `?shadowdepth=32` | Store the directional light's shadow map in 32-bit float depth, instead of 16-bit depth, to compare the two ([Shadows](../concepts/shadows.md#bias)) |
| `?half=on`, `?half=off` | Do the scene shaders' color math at half precision, or at full precision. WebGPU needs the device feature `shader-f16`, and a device without it keeps full precision. `engine.capabilities.halfPrecision` says which one the engine took |
| `?still-camera=off` | Draw every frame of a view that holds still, without the [still-camera accumulation](../concepts/post-processing.md#still-camera-accumulation): the view neither blends nor rests. Hold mode draws without it too |
| `?derived-cache=off` | Turn the [cache of derived data](../api/assets.md#the-cache-of-derived-data) off, so every load makes its data again, as on a first visit: KTX2 files transcode, and `assets.cache` keeps nothing |
| `?join=off` | Keep each custom effect in a pass of its own, with none joined into a group or folded into the final pass, to measure what joining saves |
| `?prepass-color=load`, `?prepass-color=clear`, `?prepass-color=none` | Set how the depth prepass starts the stand-in color that it never draws, to compare the three on a device |
| `?mirror-prepass=on` | Draw the [depth prepass](../concepts/quality-presets.md#the-depth-prepass) in the mirrors of [planar reflections](../api/render.md) too, to compare the time with it and without it. Both draw the same picture |
| `?instances=index` | On core WebGPU, read each culled instance by index from storage buffers instead of a copy of its matrix, to measure the two |
| `?gl-timing`, `?gl-timing=sync` | Time each WebGL2 call on the thread that draws, for a benchmark page. `sync` waits for each call |
| `?sketch-thread=main` | Run the sketch on the page's main thread, over the `sketchThread` option |

</details>

## Related pages

- [The `null3d` command](../cli/null3d.md#test): the test command and its image references.
- [Debugging](debugging.md): error codes, the inspector and the MCP server.
- [Stats API](../api/stats.md): the stats overlay and frame measurement.
- [GPU tiers and backends](../concepts/backends.md): the paths that a test draws.
- [Performance guide](performance.md): what a slow frame costs and how to measure it.
