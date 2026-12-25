# Verifying a port: parity and performance

A port is done when each chosen camera view looks the same within an agreed tolerance on both GPU paths. It must also run at least as fast as the original on the same device. Engine docs: `porting/verification`, `guides/testing`, `cli/null3d`.

## Contents

1. Choose the views
2. Capture the three.js baseline
3. Compare the null3D port
4. Tolerances
5. Compare performance
6. The porting report

## 1. Choose the views

Pick 3 to 8 camera views that together show every material, light, effect and object type in the app. Write them to `views.json`:

```json
{
  "size": [800, 450],
  "pixelRatio": 1,
  "views": [
    { "name": "overview", "position": [8, 6, 10], "target": [0, 1, 0], "fov": 50, "time": 0 },
    { "name": "hero-closeup", "position": [1.2, 1.6, 2], "target": [0, 1.4, 0], "fov": 35, "time": 1.5 }
  ]
}
```

`time` is the animation time in seconds at which to capture. A fixed size and a pixel ratio of 1 make the two images comparable.

## 2. Capture the three.js baseline

Make the original deterministic first:

- Stop damping and auto-rotation in controls.
- Set animation mixers to the view's time with `mixer.setTime(view.time)`, and set any time uniforms to the same value.
- Replace `Math.random` with a seeded generator during capture, if the scene uses randomness.
- Keep anti-aliasing on (`antialias: true`), and start null3D with `createEngine({ antialias: 'msaa' })`. Both then draw 4 samples per pixel (MSAA) on every GPU tier.
- Match the tone mapping. null3D defaults to punchy AgX (`'agx-punchy'`), which three.js lacks, so an original with `NoToneMapping` needs `post.set({ toneMapping: 'none' })`. Any other curve needs the same curve and exposure in both.

Then add this temporary helper to the original app:

```js
// capture-baseline.js: temporary, remove after capturing
export function captureBaseline(renderer, scene, camera, config, renderFn = () => renderer.render(scene, camera)) {
  renderer.setPixelRatio(config.pixelRatio);
  renderer.setSize(config.size[0], config.size[1], false);
  const shots = {};
  for (const v of config.views) {
    camera.position.fromArray(v.position);
    camera.lookAt(v.target[0], v.target[1], v.target[2]);
    if (camera.isPerspectiveCamera && v.fov) camera.fov = v.fov;
    camera.aspect = config.size[0] / config.size[1];
    camera.updateProjectionMatrix();
    renderFn();                                                  // use composer.render() if the app has one
    shots[v.name] = renderer.domElement.toDataURL('image/png');  // same task as the render, so the buffer is still valid
  }
  return shots;   // save each data URL as baseline/<name>.png
}
```

With `WebGLRenderer`, reading the canvas in the same task as the render works without `preserveDrawingBuffer`. With `WebGPURenderer`, call `await renderer.renderAsync(scene, camera)` first; if the canvas reads back empty in that browser, render into a render target and read it with `readRenderTargetPixelsAsync` instead. Record the three.js version, browser and GPU next to the images.

## 3. Compare the null3D port

`bunx @null3d/cli test` compares the port with the baseline (engine docs `cli/null3d`). Make each view an image test, with the three.js image as its reference:

1. Let the sketch pose its camera from a view name in its module's address. In the setup, read `new URL(import.meta.url).searchParams.get('view')`, and set the camera from that view's `position`, `target` and `fov` (`guides/testing`).
2. List one test per view in `null3d.json`, with the view's time and the baseline's size:

   ```json
   {
     "tests": [
       { "name": "overview", "sketch": "sketch.ts?view=overview", "hold": 0, "size": "800x450" },
       { "name": "hero-closeup", "sketch": "sketch.ts?view=hero-closeup", "hold": 1.5, "size": "800x450" }
     ]
   }
   ```

3. Copy each baseline image to `tests/references/<environment>/<tier>/<name>.png`, once for each tier: `webgpu`, `compat` and `webgl2`. The environment is `chrome-real-gpu` on your computer's GPU, and `chromium-swiftshader` with `CI=1`.
4. Run `bunx @null3d/cli test`. A view passes when at most 0.1% of its pixels differ by more than 10% of the color range, as in three.js's own image tests. Edge pixels of anti-aliased shapes do not count. A view also fails when red, green or blue moves by more than one level of 255 per pixel on average: the whole view is lighter, darker or tinted, so check light intensities, tone mapping and color space first. For a view that fails, open its image and its `-diff.png` in `test-results/null3d/<environment>/<tier>/`.
5. To find the object that differs, open the port's view with `?inspect` on the dev server. The panel lists the scene, with each object's transform and material values. A coding agent reads the same values, and captures frames, through `bunx @null3d/cli mcp` (engine docs `guides/debugging`).

Never run `--update-references` in this setup: it replaces the three.js baselines with the port's own images.

A sketch test draws with the engine's default options. When the page passes options to `createEngine` that change the image, give the test a `page` in place of `sketch`, such as `"page": "/?view=hero-closeup"`. Then make the page pass the view into the sketch module's address. To look at one view, `bunx @null3d/cli shot` draws it:

```sh
bunx @null3d/cli shot --page '/?view=hero-closeup' --time 1.5 --size 800x450 --gpu webgl2 --out compare/hero-closeup.webgl2.png
```

Match the original's settings: the same tone mapping and a pixel ratio of 1. `post.set({ toneMapping: 'none' })` matches an original with `NoToneMapping`. `createEngine({ antialias: 'none' })` matches an original without anti-aliasing.

A port of an app or a game also needs its browser tests. They start the real page, wait for a hook, drive the page and check its state. The null3d-develop skill's `references/e2e-testing.md` gives the setup.

## 4. Tolerances

| Scene content | Suggested tolerance | Why |
| --- | --- | --- |
| Geometry, unlit and smooth standard materials, ambient light, fog, tone mapping, no shadows or post effects | Under 0.1% of pixels differ by more than the 0.1 threshold | Most of null3D's own parity scenes stay under it on every GPU tier |
| The same with directional shadows | Under 0.5% of pixels | Shadow edges differ: three.js's `PCFShadowMap` takes five rotated taps of one map. null3D blends a square of 3 or 5 texels on each side of a cascade, as the `shadowFilter` quality setting gives |
| Rough surfaces in direct light | Review the diff image with the user | null3D lights them more naturally, so whole faces differ a little in brightness |
| Lambert, Phong or Toon materials ported by approximation | Review the diff image with the user | Differences are expected by design |
| Bloom, ambient occlusion, other effects | Review with the user | Effects are implemented differently |
| Text, HTML labels | Compare in the browser, not in images | Labels are HTML on the page |

three.js's own screenshot tests allow 0.1% of pixels over the threshold, which is a good target for simple views. Record every accepted difference in the report.

null3D checks its own parity with three.js r187 on scenes of each feature, on core WebGPU, compatibility mode and WebGL2. These differences are known, and a view that shows them may need its own tolerance or a matched setting:

- Shadows: edge pixels differ, as the table says. On SwiftShader the shadow scene differed in 0.18% to 0.22% of its pixels.
- Tone mapping with anti-aliasing: null3D averages an edge's samples before it tone maps them, and `WebGLRenderer` after. Where a very bright surface meets a dark one, the edge pixels differ. Compare such views with anti-aliasing off on both sides, or review those edges.
- Fog: null3D measures the straight-line distance from the camera, and three.js the depth along the view. A ported `Fog` or `FogExp2` matches within three.js's rule in null3D's fog scenes, whose view is narrow. A wide view takes more fog at its corners: in the S4 town, 2.9% to 3.3% of the pixels differed. Review the corners, or compare the middle of the view.
- The background color: null3D tone maps and exposes it with the scene. `WebGLRenderer` clears to `scene.background` as it is, with no tone mapping or exposure. With an exposure other than 1, or a curve that changes the background's color, the two backgrounds differ.
- Hemisphere lights: three.js points the sky from the light's position toward the origin, and null3D along the light's +Y axis. A `HemisphereLight` moved off the vertical needs the null3D light turned to match. An upright one matches as it is.

## 5. Compare performance

Measure both apps on the same device, browser, window size and pixel ratio, with the refresh rate fixed at 60 Hz. Time a production build of each app: `bunx vite build`, then `bunx vite preview`. `bunx @null3d/cli bench frames` builds one for the null3D app. Never time null3D on the dev server, from the CDN build's `lib-dev/index.js`, or from engine code built without the null3D plugin. Those run the development checks in every frame, so the port looks slower than it ships. For a null3D page with no bundler, time the CDN build's `lib/index.js` (engine docs `getting-started/cdn`).

1. Warm up for at least 5 seconds; this excludes shader compilation. `bunx @null3d/cli bench frames` warms up for 5 seconds by default.
2. Run 5 times for 30 seconds each. Report the median and the spread.
3. On phones, add one 10-minute run, because phones slow down as they heat up.

| Measure | three.js | null3D |
| --- | --- | --- |
| Frame time at the 50th, 95th and 99th percentile | Intervals between `requestAnimationFrame` timestamps of frames that drew, checked against the frames that the GPU finished (below) | `intervalMs` from `engine.measure(seconds)` on the page, or `bunx @null3d/cli bench frames`, with `completedFps` beside it |
| CPU time per frame on the busiest thread | `performance.now()` around update and render in the loop | `cpuMs`, and each thread's phases in `threads` |
| Main-thread time per frame | Same as above: everything runs there | Close to zero; this is why pages stay responsive |
| Memory | Browser task manager or memory panel | `memory` from `engine.measure(seconds)`: WebAssembly memory and the JavaScript heap |
| Start on each phone, first and repeat visits apart | From navigation to the frame that shows the nearby scene, and to the frame that shows the complete scene | `load` from `engine.measure(seconds)`, and the time when your last stage shows |
| Download size | Network panel, compressed | Same |

A frame callback keeps firing while the GPU falls behind, and `WebGPURenderer` can return from a render with nothing drawn while its pipelines build. So a three.js frame rate from callbacks alone can look far better than the screen. Count the frames that drew and the frames that the GPU finished, and compare null3D's figures with the lower of the two rates:

```js
// three.js baseline with WebGPURenderer's WebGPU backend: frames that drew, and frames the GPU finished
let drawn = 0;
let finished = 0;
renderer.setAnimationLoop(() => {
  renderer.render(scene, camera);
  if (renderer.info.render.drawCalls > 0) drawn++;   // the loop resets the counts at each frame
  renderer.backend.device.queue.onSubmittedWorkDone().then(() => { finished++; });
});
```

With `WebGLRenderer`, place a fence with `gl.fenceSync` after each render, and count it as finished when a later frame finds it signaled. A GPU timer figure from three.js may sum several frames: check how many frames it covers before you compare it with a frame time.

If the original was not optimized, part of the gain comes from idiomatic rewrites rather than from the engine. Say so in the report. A faster start can come from the engine. three.js up to r186 builds each `InstancedMesh`'s shaders on its own, in every pass. null3D builds a pipeline once per shading model and vertex format. Also check the WebGL2 path with `?gpu=webgl2`: phones without WebGPU use it.

### Compare the start

Take the original's start before the port, since it is hard to measure once the page has changed. Then take the port's on the same devices, and compare before you call the port done.

1. Use a real iPhone and a real Android phone. Phone emulation on a computer builds shaders at the computer's speed, so it hides the largest part of a phone's start.
2. Time a first visit: clear the browser's data for the site, or use a new device session. Then time a repeat visit in the same browser. Take three of each, and never mix the two in one figure.
3. Record two times from navigation: the first frame that shows the nearby scene, and the frame that shows the complete scene. In the original, note the times where the app hides its loader and where it adds its last stage. A first frame after which most of the scene is still missing is not the same event in both apps.
4. Repeat one first visit on Chrome's Slow 4G profile, for the downloads.
5. Record where each app runs in Safari: on the page's thread or in a worker, and WebGPU or WebGL2.

A start that got slower usually waits for pipelines after the setup. `bunx @null3d/cli bench start` prints that wait and the count of WebGL2 programs, and the engine docs page `guides/start-time` gives the ways to shorten it.

## 6. The porting report

Write `PORTING-REPORT.md` in the project root:

```markdown
# Porting report: <project name>

Date: <date>. three.js <version> to null3d <version>.
Tested on: <device, OS, browser and version, GPU tier> for each device.

## Summary
- Ported: <scenes and features>
- Parity: <n> of <m> views pass on WebGPU, <n> of <m> on WebGL2
- Performance on <device>: frame time p50 <a> ms to <b> ms, p99 <c> ms to <d> ms; main-thread time <e> ms to <f> ms

## Parity per view
| View | WebGPU | WebGL2 | Differing pixels | Notes |
| --- | --- | --- | --- | --- |

## Performance
| Measure | three.js | null3d | Device and browser |
| --- | --- | --- | --- |

## Start
| Device, browser and GPU path | Visit | three.js nearby / complete | null3d nearby / complete |
| --- | --- | --- | --- |

## Visual differences accepted
| Where | Difference | Reason | Accepted by |
| --- | --- | --- | --- |

## Features not ported
| Feature | Status (unsupported) | Workaround used | Follow-up |
| --- | --- | --- | --- |

## Behavior changes
<anything users will notice, such as input handling, loading or quality presets>

## How to rerun the checks
<the exact commands>
```
