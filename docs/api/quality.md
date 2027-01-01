---
id: api/quality
title: Quality API
summary: "quality.preset, quality.set, quality.setPreset, the calibration, the frame-budget governor, budgets for a sketch's own systems, quality events."
---

# Quality API

`ctx.quality` gives a sketch the quality preset that the engine runs and its settings. The sketch can change the settings that change during play, switch to another preset, and hear when either changes ([Quality events](#quality-events)). [Quality presets](../concepts/quality-presets.md) explains how the engine chooses and checks the preset, and lists each preset's values. The quality calls are in [quality.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/quality.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ quality, page }) => {
  console.log(quality.preset); // 'low', 'medium', 'high' or 'ultra'
  console.log(quality.settings.maxPixelRatio); // 1.5 on Low, Infinity on Ultra
  console.log(quality.settings.antialias); // 'msaa' on Ultra, 'fxaa' on the presets below it

  // A menu on the page asks for a sharper or a faster picture.
  page.onMessage((type, data) => {
    if (type === 'sharpness') quality.set({ maxPixelRatio: data as number });
  });
  quality.onChange(() => page.post('quality', quality.settings));
});
```

## Choosing the preset on the page

The page names the preset with the `preset` option of `createEngine`, or leaves the choice to the engine with `auto`, the default. The page reads what the frames draw with now in [`engine.quality`](engine.md#what-the-engine-reports). The engine reports the preset that it runs in `engine.mode.preset`, and what the calibration measured in `engine.mode.presetCheck`. A calibration can end after `createEngine` resolves, so wait for `engine.presetChecked` before you read its choice. The chooser is in [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts), and the calibration in [calibration.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/calibration.ts):

```ts
const engine = await createEngine({ canvas, sketch, preset: 'auto' });
console.log(engine.mode.preset, engine.mode.crashedStarts, engine.mode.memoryMaximumMiB);
await engine.presetChecked;
console.log(engine.mode.presetCheck); // { from: 'high', targetFps: 60, rounds: [...], reused: false }, or null
```

| Option or switch | What it does |
| --- | --- |
| `preset: 'auto'` | The default, which we recommend. The engine chooses the preset for the device, and the game's first run calibrates it with the sketch's scene: [The calibration](../concepts/quality-presets.md#the-calibration). |
| `preset: 'low'` to `'ultra'` | Fixes the preset, as your choice: no calibration runs. The GPU path still caps it, and a crashed start lowers it. |
| `calibrationScreen: false` | Turns off the engine's own card during the calibration, for a game that shows its own screen, or a page's background scene behind a still picture. |
| `storageKey: 'my-game'` | The name under which the browser keeps the player's pick and the calibration's result. Without it, the page's address is the name, without its query and fragment. |
| `targetFps: 'display'` or a whole number | The minimum frame rate that the calibration and the governor defend. It never limits the frame rate. Without it, the minimum is 60, or the display's rate where that is lower. `'display'` defends the display's full rate, and a number sets the minimum to that rate: [The target frame rate](../concepts/quality-presets.md#the-target-frame-rate). |
| `maxPixelRatio` | Replaces the preset's pixel ratio cap. |
| `minPixelRatio` | Stops the render scale at that many device pixels per CSS pixel: [A floor in CSS pixels](../concepts/quality-presets.md#a-floor-in-css-pixels). |
| `antialias: 'msaa'`, `'fxaa'` or `'none'` | Replaces the preset's anti-aliasing mode: [GPU tiers and backends](../concepts/backends.md#color-and-anti-aliasing-on-each-tier). |
| `shadowCascades`, `shadowMapSize`, `shadowTiles`, `shadowTileSize`, `heroTileSize`, `pointLightShadows`, `momentTransparency`, `gpuOcclusion`, `morphTargets` | Replace the preset's values of these settings on every preset. `quality.set` does not take them. [Quality presets](../concepts/quality-presets.md#moment-transparency) explains `momentTransparency` and its `?moments=` switch. |
| `depthPrepass`, `cloudSteps`, `softwareOcclusion` | Replace the preset's values of these settings. A sketch can change them during play. |
| `textureMemoryMiB`, `geometryMemoryMiB`, `shadowMemoryMiB`, `maxPixels` | Lower the preset's [fixed limits](../concepts/quality-presets.md#fixed-limits). A larger value counts as the preset's own. A sketch can change them during play. |
| `raiseLimits: { maxPixels }` and the other three | Raises those fixed limits on purpose, on every preset whose own is lower: [Raising a fixed limit](../concepts/quality-presets.md#raising-a-fixed-limit). `quality.set` does not take it. |
| `memory: { maximumMiB }` | Replaces the preset's memory maximum: [Page API](engine.md#memory). |
| `?preset=low` to `?preset=ultra` | Fixes the preset for tests. It wins over the option, skips the calibration and starts outside the lowest tier. A crashed start does not lower it. |
| `?aa=msaa`, `?aa=fxaa` or `?aa=none` | Sets the anti-aliasing mode. It wins over the `antialias` option. |
| `?min-ratio=1` | Sets `minPixelRatio`, and `?min-ratio=0` takes the floor away. It wins over the option. A `quality.set` in the sketch wins over the switch. |
| `?tier=lowest` | Starts in the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier), for tests and weak devices. |
| `?tier=off` | Keeps the governor out of the lowest quality tier, so a test reads the presets' own settings and looks on a slow machine. |
| `?target-fps=display` or `?target-fps=90` | Sets the target frame rate. It wins over the `targetFps` option. |

## Settings

`quality.settings` holds the settings that a sketch can read. It always gives the settings in use, so a sketch can keep the object. It takes no write: a write to a setting, or to `quality.preset`, throws a `TypeError`. Each starts at the page's option for it, or else at the preset's value on the device's GPU path, within the device's caps. WebGL2 has its own values of `contactShadowSteps`, `bounceRays` and `depthPrepass`. Phones and tablets cap [texture memory](../concepts/quality-presets.md#texture-memory) and keep [GPU occlusion culling](../concepts/quality-presets.md#gpu-occlusion-culling) off, and a start in the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier) takes the tier's cuts. The presets' values are in [presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts).

The API reference lists every setting with what it takes and when it changes: [`QualitySettings`](reference/quality.md#qualitysettings). The engine's own doc comments make that list, so it holds every setting of this version. [Quality preset tables](../concepts/quality-preset-tables.md#settings-of-each-preset) gives each preset's value of each setting.

Most settings change during play. The preset tables' "Changes" column names the ones that change only with the preset, and the one that stays fixed from the start. The page's `createEngine` options set both kinds.

## Changing settings during play

`quality.set(settings)` changes the settings it gets and keeps the others. It takes the settings that change during play, applies them from the next frame on, and returns a promise that resolves at once. The call is in [quality.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/quality.ts).

Another setting, or a value outside the setting's range, throws [E1213](../errors/E1213.md) and changes nothing. E1213 is also thrown for a `minRenderScale` above `maxRenderScale`, so give both in one call to move the range past itself. A `minPixelRatio` never throws for the range: it raises the lowest scale up to `maxRenderScale`. It is also thrown for a `createEngine` option with a value that its setting does not take, and for a preset name that `createEngine` does not know.

<details>
<summary>Technical details: the render scale's range in the lowest tier</summary>

In the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier), a `minRenderScale` above the tier's cap on the scale raises the cap to it instead. Only a `maxRenderScale` that the sketch set itself throws.

</details>

## Switching presets

`quality.setPreset(preset)` switches to another preset at a point that the sketch picks, such as a menu or a loading screen. Every setting takes the new preset's value, apart from those that the page's options give. Anti-aliasing and the shadow sizes follow the preset too. The values that `set` gave end with the switch. Only `gpuOcclusion`, which is fixed at the start, keeps its value.

`quality.calibrate()` starts the calibration of a game's first run with the view on screen, in a sketch whose `calibrateOnCall` option is true. It waits 10 seconds at most for the scene to settle. The promise resolves with `true` when the calibration found a preset. It resolves with `false` when the scene still loads, when the display saves power, when a pick ends it, and at once when there is nothing to find: [The view to calibrate with](../concepts/quality-presets.md#the-view-to-calibrate-with).

### Automatic, and the player's pick

The browser keeps the preset of the last `setPreset` call as the player's pick. `quality.setPreset('auto')` forgets that pick and runs the engine's own choice: the preset that it measured on this device, or the device's default before it has. `quality.choice` says who chose, for a menu to mark: `'auto'`, or the preset that was picked. `quality.preset` is the one that runs.

```ts
page.onMessage(async (name, data) => {
  if (name === 'set-quality') await quality.setPreset(data as 'auto' | 'low' | 'medium' | 'high');
  page.post('quality', { choice: quality.choice, level: quality.preset });
});
```

The calibration is different: when it changes the preset after the setup, the settings that the setup changed with `set` keep their values.

WebGPU and WebGL2 run every preset. WebGPU's compatibility mode runs on a reduced GPU, so it runs Medium at most: `setPreset('ultra')` there runs Medium. `quality.highest` names that cap, so a menu shows the presets above it as unavailable. The [Skyway showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway) switches presets from a menu.

```ts
export default defineSketch(({ quality, page }) => {
  page.onMessage(async (name, data) => {
    if (name !== 'preset') return;
    await quality.setPreset(data as 'low' | 'medium' | 'high' | 'ultra');
    page.post('preset', quality.preset);
  });
});
```

The new preset can need new pipelines, for objects that the sketch's `quality.onChange` handlers create. The engine keeps the last frame on screen until the new preset's first frame has all of its pipelines built. The sketch's frames wait meanwhile. The promise resolves once that frame is on screen. A name that is no preset throws [E1213](../errors/E1213.md). A call that names the preset that runs gives each setting back the preset's value, and resolves at once.

## Render scale

`quality.renderScale` is the render scale that the engine draws the scene at: the part of the canvas's width and height, from `minRenderScale` to `maxRenderScale`. The [governor](#the-frame-budget-governor) lowers it when frames take too long, and raises it again when they have time to spare. The final pass scales the image up to the canvas. While the governor is off, as on desktops by default, the scale stays at `maxRenderScale`. Give both settings one value to fix the scale:

```ts
quality.set({ minRenderScale: 0.75, maxRenderScale: 0.75 });
console.log(quality.renderScale); // 0.75
```

`minPixelRatio` stops the scale at a number of device pixels per CSS pixel, on every device and after each resize: [A floor in CSS pixels](../concepts/quality-presets.md#a-floor-in-css-pixels).

A sketch that first goes below the whole canvas during play still draws the whole canvas for a few frames. The engine builds the shader that scales the picture up meanwhile.

[Quality presets](../concepts/quality-presets.md#dynamic-resolution) says when the engine moves the scale. The budget steps are in [budget.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/budget.ts).

## The frame-budget governor

The `governor` setting turns the frame-budget governor on. It is on by default on phones and tablets, and off on desktops, at every preset. So a desktop keeps the picture that the [calibration](../concepts/quality-presets.md#the-calibration) settled on. To run it on every device, call `quality.set({ governor: true })` in the sketch's setup.

When frames take too long, the governor lowers the sketch's budgets and the render scale first, then detail, shadow and effect settings, one step at a time. It raises them again once frames have time to spare. When frames still miss at the lowest render scale, it enters the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier). [Quality presets](../concepts/quality-presets.md#the-frame-budget-governor) lists every step in order.

The governor is in [governor.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/governor.ts).

`quality.settings` keeps the values that the preset and the sketch gave. `quality.governor` reports what the engine draws with now. [`QualityGovernor`](reference/quality.md#qualitygovernor) lists each of its members with the step that changes it.

<details>
<summary>Technical details: the order of the steps</summary>

After the budgets and the render scale, the governor lowers the levels of detail, the live shadow settings, bloom's size, ambient occlusion's scale and the scale of screen-space reflections. It then lowers the steps of contact shadows, the far characters' update interval and the slices of volumetric fog.

</details>

The `quality.onChange` handlers run after each of these steps. So a sketch can lighten its own work with the engine's, on the devices that run the governor:

```ts
import { defineSketch } from '@null3d/engine';

const SPARKS = { low: 500, medium: 2000, high: 5000, ultra: 10000 };

export default defineSketch(({ quality }) => {
  let sparks = SPARKS[quality.preset];
  quality.onChange(() => {
    // Half the sparks for each step that the governor took past the render scale.
    sparks = SPARKS[quality.preset] >> quality.governor.steps;
  });
  return {
    onUpdate() {
      // Move `sparks` sparks.
    },
  };
});
```

A step of the render scale does not call the handlers: read `quality.renderScale` for it. Turn the governor off where every frame must draw the same way, such as a benchmark or a recorded video: `quality.set({ governor: false })`.

## Budgets for the sketch's own systems

`quality.setBudget(options)` registers a budget for a system of the sketch's own, such as its AI, its particles or its crowd. The governor lowers the budget's scale with its own steps, and the sketch decides what a lower scale means for the system. The call is in [quality.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/quality.ts), with its rules in [budget.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/budget.ts):

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ quality }) => {
  const searches: (() => void)[] = []; // path searches that the crowd asks for
  let thinkers = 200; // the crowd members that think in each frame
  const ai = quality.setBudget({
    name: 'ai',
    ms: 2,
    min: 0.25,
    onScale: (scale) => {
      thinkers = Math.round(200 * scale);
    },
  });
  return {
    onUpdate() {
      // Let `thinkers` crowd members think. Then search paths until the budget's time runs out,
      // and go on in the next frame.
      const end = performance.now() + ai.ms;
      while (searches.length > 0 && performance.now() < end) searches.shift()?.();
    },
  };
});
```

| Option | What it takes |
| --- | --- |
| `name` | The system's name. A budget with the name of another replaces it. |
| `ms` | The time in ms that the system may take in each frame at full quality: a number above 0. The engine does not measure the system. It scales this time into the budget's `ms`. |
| `min` | The lowest scale that the governor gives the system, from 0 to 1. The default is 0. |
| `onScale` | A function that gets the budget's scale when the budget is set, and again at the start of each frame after the governor moves it. |

The call returns the budget. Its `scale` runs from `min` to 1, where 1 is full quality. Its `ms` is the time that the system may take now: the option's `ms` times the scale. `remove()` removes the budget. The governor then stops lowering the system, and `onScale` is not called again. Options that the call does not take throw [E1213](../errors/E1213.md).

The governor moves the budgets by these rules:

- All budgets share one scale, which moves in steps of 0.25: 1, 0.75, 0.5, 0.25 and 0. Each budget takes that scale, but never less than its `min`. The governor takes the steps down to the lowest `min` of all the budgets.
- When frames take too long, a step of the budgets comes before each step of the render scale, while both can go lower. So the sketch's systems scale down before the render scale reaches `minRenderScale`.
- Once the render scale is at `minRenderScale`, the budgets take the steps they have left. Then the governor takes the shadow and effect steps.
- When frames have time to spare again, the governor raises the settings in the reverse order. The budgets' first step down comes back last.
- Each step follows the governor's rules for the render scale. A step down needs about a second over budget, and a step up 5 seconds with time to spare. With the governor off, and in hold mode, every budget's scale is 1. Desktops leave the governor off by default, so a budget takes a step there only after `quality.set({ governor: true })`.

Each budget step adds a step before a step of the render scale. So with budgets, the render scale reaches `minRenderScale` some seconds later. When a lower budget does not make the frames faster, the governor's next step lowers the render scale. This happens, for example, when the GPU and not the system sets the frame rate.

## Texture memory

The `quality.textureMemory` object reports the GPU memory of textures against the `textureMemoryMiB` budget, and how many mip levels the engine dropped to stay under it. `budgetBytes` is `Infinity` on Ultra, which has no limit on desktops. [`TextureMemory`](reference/quality.md#texturememory) lists its fields, and each texture's own `droppedLevels` gives its count. [Quality presets](../concepts/quality-presets.md#texture-memory) explains which levels drop and how they come back.

```ts
quality.onChange(({ textureMemory }) => {
	if (textureMemory.droppedLevels > 0)
		console.log(`textures: ${textureMemory.bytes} of ${textureMemory.budgetBytes} bytes`);
});
```

Some textures never drop levels: those that the sketch made from images or data, and those under 64 KiB. A scene whose textures stay over the budget holds too many of them. Destroy the textures that the scene no longer shows, or load large ones from KTX2 files.

## Quality events

`quality.onChange(handler)` returns a function that removes the handler. The engine calls the handler:

- At the start of the first frame after `quality.set` or `quality.setPreset` changes the settings or the preset. After a preset change, that frame waits for its pipelines, so objects that the handler makes for the new preset appear with it.
- After each step of [the frame-budget governor](#the-frame-budget-governor), apart from a step of the render scale.
- After the [texture memory](#texture-memory) budget drops mip levels or asks for them again.
- After the geometry memory limit drops a mesh's finest level of detail, or brings one back.

A step of the [budgets](#budgets-for-the-sketchs-own-systems) calls their `onScale` functions, not these handlers. Keep handlers cheap: they run when quality changes, not every frame. The [instancing demo](https://github.com/null3d-engine/null3d/blob/main/examples/instances/sketch.ts) follows the events.

## Related pages

- [Quality presets](../concepts/quality-presets.md): how the engine chooses the preset, and every preset's settings.
- [Phones and tablets](../guides/phones.md): pixel ratios, memory and testing on real devices.
- [Sketch API: defineSketch and the context](sketch.md): the other fields of the context.

## API reference

[The API reference](reference/quality.md) lists every export of this page with its type and description. The engine's doc comments make it.
