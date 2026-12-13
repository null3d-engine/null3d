# Testing your scene

Engine docs: `guides/testing`, `cli/null3d`, `concepts/backends`, `errors/E1301`, `getting-started/hosting`.

This reference says which tests a project on null3D needs, where each one runs, and which tool runs it. It splits them into two lanes: a push suite that asserts on state, and a visual lane that reads pixels. The test hook, readiness and determinism are in `references/e2e-testing.md`, and hold mode is in section 2 of `references/testing-and-debugging.md`.

Each rule names the failure that it prevents. The two costliest failures are a forced WebGPU path on a CI runner with no GPU, and pixel tests on every push.

## Contents

1. What the engine tests and what you test
2. Pick the lane
3. The push suite
4. The visual lane
5. Leave the GPU path to the engine
6. Headless CI
7. Tags and workflows
8. A worked example
9. Anti-patterns

## 1. What the engine tests and what you test

null3D's own tests draw the engine's features on WebGPU and WebGL2, on real GPUs and on a software GPU, against reference images. They also test how the engine picks a path, and its fallback to WebGL2. Do not test those again.

| The engine's own tests cover | Your tests cover |
| --- | --- |
| How lights, shadows, materials, post effects and culling draw | The models, materials, lights and cameras that your scene uses |
| Both GPU paths, and the engine's choice between them | That your page starts, and publishes its ready mark or its error |
| The engine's shaders on every tier | Your own WGSL: custom materials, effects and passes |
| | Your scene wiring: loading, input, messages, state and the progress loader |

Your own WGSL is the one case where your automated tests draw both paths. The engine builds it for each path, and only your tests draw it there. Give its image test `"tiers": ["webgpu", "webgl2"]`.

## 2. Pick the lane

The push suite runs on every push and pull request. It asserts on state and reads no pixels, so it passes on any renderer and any GPU path. The visual lane compares held frames with reference images. It runs nightly, and on pull requests that change what the scene draws.

Pixel and threshold tests on a software renderer are the slowest and most brittle part of a push CI. They fail whenever the renderer or the GPU tier differs. So no pixel test runs on a push.

| Assertion target | Lane | Tool |
| --- | --- | --- |
| The page starts, or fails with the engine's error | Push | Playwright: wait for the hook, then read its `error` |
| The scene holds the objects it needs | Push | The sketch reports the names that `scene.find(name)` finds |
| The models that loaded | Push | The sketch reports each model's `prefab.url` |
| The camera's place | Push | The sketch reports `camera.getPosition(out)` |
| Game rules, scores and state hashes | Push | `bun test` on plain modules, and Playwright on the hook (`references/e2e-testing.md`) |
| The scene looks right: framing, materials, light | Visual | `bunx @null3d/cli test` with `null3d.json`, or a Playwright test tagged `@visual` |
| Your own WGSL on each GPU path | Visual | A `null3d.json` test with both tiers |
| The shipped GPU path starts on real hardware | Real-GPU smoke test | `bunx @null3d/cli shot` on a machine with a GPU (section 5) |
| Frame rate and frame time | Not in CI | `bunx @null3d/cli bench frames` on a real machine (`references/performance.md`) |

## 3. The push suite

- Start the real page, wait for its test hook, and assert on what the hook reports (`references/e2e-testing.md`, sections 2 to 5).
- Publish a failed start as well as a ready one. Catch the rejection of `createEngine` and `engine.firstFrame`, and put the message on the hook. A page that sets only `ready` makes a failed start look like a slow one, so each test waits out its whole timeout.
- Wait for the hook, and fail with its error. The test then fails in seconds, with the engine's error code.
- Have the sketch report the scene from its setup with `page.post`: the models it loaded, the objects it found by name, and the camera's position. The engine keeps the sketch's newest 256 messages until the page's first handler (`api/page`).
- Open the page with no `?gpu=` and no `?hold=`. The engine picks the path, and a live page runs the wiring that players get.
- Assert no pixel, no GPU tier and no adapter. They change with the runner, and say nothing about your scene.

## 4. The visual lane

- Draw held frames at a fixed sketch time: the `hold` of a `null3d.json` test, or `?hold=<seconds>`. A live frame's time and steps change on every run, so its pixels never match twice.
- Keep one reference per renderer and GPU tier. `bunx @null3d/cli test` keeps `tests/references/<environment>/<tier>/<name>.png`. The environment is `chromium-swiftshader` or `chrome-real-gpu`.
- Draw one tier, such as `"tiers": ["webgpu"]`, unless the scene has WGSL of your own. A `null3d.json` test without `tiers` draws all three, and each tier adds a draw and a reference to keep.
- A reference made on one renderer is wrong on another. SwiftShader and a real GPU draw object edges differently, and so do the tiers. Never copy a reference to another renderer's folder, and never widen a tolerance to make it fit. Make a new reference on that renderer instead.
- State the tolerance. `bunx @null3d/cli test` fails an image when more than 0.1% of its pixels move more than 10% of the color range, or when red, green or blue moves by more than one level of 255 per pixel on average. Anti-aliased edges do not count. A Playwright test states its own with `maxDiffPixelRatio` and `threshold`.
- Make a reference on purpose. A reference that nobody looked at makes a bug the expected picture. Open the image first, then run `bunx @null3d/cli test --update-references`, or `bunx playwright test --grep @visual --update-snapshots`. Read the new images in the diff before you commit them.
- Take the software GPU's references from the images that the CI run saved, because the runner judges the test. On your own computer, `CI=1` draws close copies for a first look.
- Run the lane nightly, and on pull requests that change the sketch, its WGSL, models, textures, `null3d.json`, references or the lockfile. Keep it out of the per-push shards.

## 5. Leave the GPU path to the engine

- Do not force a GPU path in the push suite: no `?gpu=`, and no `gpu` option of `createEngine`. The engine picks WebGPU or WebGL2 from the browser's feature tests, and its own tests cover both paths.
- A forced path that the browser lacks does not fall back. The start fails with E1301, so a page that sets its ready mark after the start never sets it. On a GitHub runner with no GPU, `--enable-unsafe-webgpu` alone offers no WebGPU adapter, so a forced WebGPU path fails every scene test there.
- An image test that names its tiers forces each one, because each reference belongs to one tier. That is safe: a held page publishes a failed start at once, with its code.
- When the shipped path matters, run a small smoke test on a machine with a GPU, never per-push pixel tests on SwiftShader.
- `CI= bunx @null3d/cli shot --out smoke.png` checks that the page starts on the machine's GPU. It draws with the pinned Chrome, and exits with 1 when no frame draws. Check that `smoke.json`'s `tier` names the path you ship, because `shot` passes on any path. Clear `CI`, because the tool draws on SwiftShader whenever that variable holds a value.
- A build that ships one path through the Vite plugin's `shaders.gpuPaths` needs a smoke test of the production build. The `shot` command serves the dev server, which draws both paths, and only the build stops with E1308 on a device without the shipped path. Serve the build with `bunx vite build` and `bunx vite preview`, open it on the machine's GPU as section 6 says, wait for the ready mark, and check `engine.capabilities.tier`.

## 6. Headless CI

- Serve the page on `localhost`. The browser and the server share the runner, and `http://localhost` is a secure context. WebGPU and shared memory then work with no certificate.
- Use HTTPS only when the browser opens a network address, with `ignoreHTTPSErrors: true` for a local certificate. Over plain HTTP on such an address, the engine runs on one thread and draws WebGL2 (`getting-started/hosting`).
- Keep the null3D Vite plugin in the Vite config. It sends the cross-origin isolation headers on the dev server and on `vite preview`.
- On a machine with no GPU, start Chromium with the software GPU's flags. They are the list that `@null3d/cli` starts Playwright's Chromium with in CI, and they give SwiftShader both GPU paths. Keep them in one module that the config imports:

```ts
// e2e/software-gpu.ts
/** Chromium flags for WebGPU and WebGL2 on SwiftShader, a GPU in software. */
export const softwareGpu = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=swiftshader',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
  '--hide-scrollbars',
];
```

- Give them to both lanes, on CI and on your own computer, so every run draws on the same renderer.
- A test that must draw on a real GPU leaves them out, and launches Playwright's full Chromium with `channel: 'chromium'`. The default headless shell can draw on SwiftShader even on a machine with a GPU, as it does on a Mac.
- `bunx @null3d/cli test` reads no Playwright config. It draws on SwiftShader only when `CI` holds a value, and on your GPU otherwise. Run it as `CI=1 bunx @null3d/cli test` on your own computer, or it compares against real-GPU references that this setup never makes.
- Know their cost. SwiftShader draws every frame on the CPU, so a page takes seconds where a GPU takes milliseconds. Pages in parallel slow each other, so run one worker.
- `--no-sandbox` and `--enable-unsafe-swiftshader` lower Chromium's guard against a hostile page. Open only your own pages with them.
- `bunx @null3d/cli test` draws with the Chromium of its own Playwright version. Pin `@playwright/test` to the `playwright-core` version in `@null3d/cli`'s `package.json`, so one `bunx playwright install chromium` serves both. When they differ, the command prints the install command it needs.

## 7. Tags and workflows

Tag each test that reads pixels with `@visual`:

```ts
test('the harbor at dusk', { tag: '@visual' }, async ({ page }) => {
  // opens a held page and compares its frame
});
```

| Lane | Commands |
| --- | --- |
| Push | `bunx playwright test --grep-invert @visual` |
| Visual | `bunx playwright test --grep @visual`, then `bunx @null3d/cli test` |

The push workflow runs on every push to main and on every pull request:

```yaml
# .github/workflows/push.yml
name: push
on:
  push:
    branches: [main]
  pull_request:
jobs:
  push-suite:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bunx playwright install --with-deps chromium
      - run: bunx playwright test --grep-invert @visual
```

The visual workflow runs nightly, by hand, and on pull requests that change what the scene draws. Name your own paths in its filter:

```yaml
# .github/workflows/visual.yml
name: visual
on:
  schedule:
    - cron: '0 3 * * *'
  workflow_dispatch:
  pull_request:
    paths:
      - 'src/scene/**'
      - 'public/models/**'
      - 'public/textures/**'
      - 'null3d.json'
      - 'tests/references/**'
      - 'e2e/**'
      - 'playwright.config.ts'
      - 'vite.config.ts'
      - 'bun.lock'
jobs:
  visual:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - id: setup
        run: bunx playwright install --with-deps chromium
      - run: bunx playwright test --grep @visual --pass-with-no-tests
      - if: ${{ !cancelled() && steps.setup.outcome == 'success' }}
        run: bunx @null3d/cli test
      - if: ${{ !cancelled() }}
        uses: actions/upload-artifact@v4
        with:
          name: visual-images
          path: test-results/
```

The CLI step runs after the Playwright step, because Playwright empties `test-results/` when it starts. It runs when the Playwright tests fail too, but not after a failed install. The upload keeps each run's images, which section 4 uses as the software GPU's references.

## 8. A worked example

The page publishes a hook for tests, as `references/e2e-testing.md` section 4 shows. It publishes the hook once: ready with the sketch's report of the scene, or failed with the start's error.

```ts
// src/page.ts
import { createEngine } from '@null3d/engine';

interface SceneReport {
  models: string[];
  objects: string[];
  camera: number[];
}

/** Publishes the read-only test hook. */
function publish(hook: { ready: boolean; error?: string; scene?: SceneReport }): void {
  Object.defineProperty(window, '__app', { value: Object.freeze(hook) });
}
/** Publishes a failed start, so a test fails at once instead of at its timeout. */
function failed(error: unknown): never {
  publish({ ready: false, error: String(error) });
  throw error;
}

let scene: SceneReport | undefined;
const engine = await createEngine({
  canvas: document.querySelector('canvas') as HTMLCanvasElement,
  sketch: new URL('./scene/sketch.ts', import.meta.url),
}).catch(failed);
engine.onSketchMessage((name, data) => {
  if (name === 'scene') scene = data as SceneReport;
});
await engine.firstFrame.catch(failed);
publish({ ready: true, scene });
```

The sketch reports what its setup built. Each value comes back from the engine, not from the sketch's own constants:

```ts
// src/scene/sketch.ts, at the end of the setup
const cameraAt = [0, 0, 0];
camera.getPosition(cameraAt);
page.post('scene', {
  models: [ship.url, dock.url].map((url) => new URL(url).pathname), // url is the full address
  objects: ['Hull', 'Crane'].filter((name) => scene.find(name) !== undefined),
  camera: cameraAt,
});
```

A production build ignores `?hold=`, so a visual test on it would wait for a held frame that never comes. The Vite config turns on the plugin's `urlSwitches` for the suite's build alone. The other builds leave the option out, because an explicit `false` turns the switches off on the dev server too. Then `bunx @null3d/cli test`, `shot` and `bench` cannot set them.

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import null3d from '@null3d/vite-plugin';

export default defineConfig({
  plugins: [null3d(process.env.NULL3D_E2E === '1' ? { urlSwitches: true } : {})],
});
```

The Playwright config draws on the software GPU everywhere, and keeps each renderer's references in a folder of its own:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
import { softwareGpu } from './e2e/software-gpu';

const port = Number(process.env.APP_PORT ?? 4173);
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: 1, // the software GPU uses every core
  // A reference made on one renderer is wrong on another, so each project keeps its own.
  snapshotPathTemplate: '{testDir}/references/{projectName}/{arg}{ext}',
  updateSnapshots: 'none', // a missing reference fails; --update-snapshots writes it on purpose
  use: { baseURL: `http://localhost:${port}/`, trace: 'on-first-retry' },
  projects: [
    {
      name: 'chromium-swiftshader',
      use: { browserName: 'chromium', launchOptions: { args: softwareGpu } },
    },
  ],
  webServer: {
    command: ci
      ? `bunx vite build && bunx vite preview --port ${port} --strictPort`
      : `bunx vite --port ${port} --strictPort`,
    env: { NULL3D_E2E: '1' }, // this build reads ?hold=; the build you ship does not
    url: `http://localhost:${port}/`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
```

The push test asserts on the hook. The visual test holds the page at 2 seconds and forces no path. It compares the frame with the reference of the tier that the engine chose.

```ts
// e2e/harbor.spec.ts
import { expect, test } from '@playwright/test';
import type { HoldResult } from '@null3d/engine';

interface AppHook {
  ready: boolean;
  error?: string;
  scene?: { models: string[]; objects: string[]; camera: number[] };
}
declare global {
  interface Window {
    __app?: AppHook;
    __null3dHold?: HoldResult;
  }
}

test('the harbor loads its models and frames the dock', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__app !== undefined);
  const app = await page.evaluate(() => window.__app);
  expect(app?.error).toBeUndefined();
  expect(app?.scene?.models).toEqual(['/models/ship.glb', '/models/dock.glb']);
  expect(app?.scene?.objects).toEqual(['Hull', 'Crane']);
  expect(app?.scene?.camera).toEqual([0, 8, 20]);
});

test('the harbor at 2 s matches its reference', { tag: '@visual' }, async ({ page }) => {
  await page.goto('/?hold=2');
  await page.waitForFunction(() => window.__null3dHold !== undefined);
  const held = await page.evaluate(async () => {
    const result = window.__null3dHold;
    if (!result?.ok) return { error: result?.error }; // the message starts with the error code
    const canvas = new OffscreenCanvas(result.width, result.height);
    const image = new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height);
    canvas.getContext('2d')?.putImageData(image, 0, 0);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    return { tier: result.tier, png: [...new Uint8Array(await png.arrayBuffer())] };
  });
  if ('error' in held) throw new Error(held.error);
  expect(Buffer.from(held.png)).toMatchSnapshot(`harbor-${held.tier}.png`, {
    maxDiffPixelRatio: 0.001, // at most 0.1% of the pixels may differ
    threshold: 0.1, // a pixel differs past this color distance, from 0 to 1
  });
});
```

The first run of the visual test fails, because it has no reference. Playwright saves the image in `test-results/`, under a name that ends in `-actual.png`. Open it, and run `bunx playwright test --grep @visual --update-snapshots` only when it shows what you meant to draw.

The PNG keeps the held frame exactly on an opaque canvas, which is the default. On a transparent canvas, the 2D canvas can round the colors of pixels that are not fully opaque.

## 9. Anti-patterns

- **Full-frame diffs on every push.** They are the slowest and most brittle part of a push CI, and they fail when the renderer or tier changes. Put them in the visual lane.
- **Pixel checks for logic.** A test that reads a pixel to learn a score or a selection fails on another renderer. It also passes a wrong state of the same color. Read the state from the hook.
- **An adapter or a tier as proof of the scene.** `engine.capabilities.tier` says which path drew, and nothing about your models or lights. A runner with no GPU changes it, and the scene stays the same.
- **A forced GPU path in the push suite.** A path that the runner lacks fails the start with E1301. Let the engine choose, and run a real-GPU smoke test when the shipped path matters. A build that ships one path stops with E1308 on a device without it.
- **Screenshots of animation.** A live frame's time differs on every run, and a browser screenshot holds the page's layout too. Playwright's `toHaveScreenshot` takes such a screenshot. Hold the frame at a fixed sketch time, read its pixels through the engine, and compare them with `toMatchSnapshot`, as section 8 does.
