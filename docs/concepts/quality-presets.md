---
id: concepts/quality-presets
title: "Quality presets, dynamic resolution and frame budgets"
summary: "Low to Ultra; pixel-ratio caps; the calibration of a first run; switching presets; the frame-budget governor; quality events for sketch code."
---

# Quality presets, dynamic resolution and frame budgets

A quality preset is one row of settings: the pixel ratio cap, anti-aliasing, shadows, texture filtering and uploads, light limits and memory. null3D has four presets, from the lightest to the heaviest: Low, Medium, High and Ultra. The engine chooses one when it starts, from facts about the device and never from browser or GPU names. Each setting then starts at that preset's value.

<details>
<summary>Technical details: Quality presets, dynamic resolution and frame budgets at a glance</summary>

```mermaid
flowchart TD
    hints["Main pointer and smaller screen edge"] --> start["Starting preset"]
    memory["Memory reading under 4 GB,<br/>or of 4 GB on a tablet"] -- "one lower" --> start
    named["createEngine preset option,<br/>or the ?preset= switch"] -- "replaces" --> start
    kept["Stored calibration,<br/>or the player's pick"] -- "replaces" --> start
    start --> cap{"Highest preset<br/>of the GPU path"}
    cap --> crashes{"Starts that crashed<br/>the tab before"}
    crashes -- "none" --> preset["Preset"]
    crashes -- "one: a preset lower" --> preset
    crashes -- "two: Low" --> preset
    preset --> settings["Settings: the preset's values,<br/>then the page's options"]
    settings --> sketch["ctx.quality in the sketch"]
    sketch --> first{"A first run, at a preset<br/>that the engine chose?"}
    first -- "no" --> play["Play"]
    first -- "yes" --> calibrate{"Calibration:<br/>does the scene hold its frame rate?"}
    calibrate -- "yes: one preset heavier,<br/>to High at most" --> calibrate
    calibrate -- "no: one preset lower,<br/>to Low at most" --> calibrate
    calibrate -- "the heaviest that holds" --> play
    play --> governor{"Phone or tablet?"}
    governor -- "yes" --> guard["The governor starts"]
    governor -- "no, a desktop" --> fixed["The picture stays as it is"]
    play -- "quality.setPreset" --> play
```

</details>

Your sketch reads the preset and the settings from `ctx.quality`. Keep your own choices for each device in a table keyed by preset, as the engine does. Never check the device type in your own code. A sketch can switch presets with `quality.setPreset`.

```ts
import { defineSketch } from '@null3d/engine';

// Particles per preset, in one table, like the engine's own settings.
const PARTICLES = { low: 500, medium: 2000, high: 5000, ultra: 10000 };

export default defineSketch(({ quality }) => {
  let particles = PARTICLES[quality.preset];
  quality.onChange(() => {
    particles = PARTICLES[quality.preset];
  });
  return {
    onUpdate(dt) {
      // Move `particles` particles.
    },
  };
});
```

## How the engine chooses a preset

The engine starts from the kind of device. A coarse main pointer, as on a touch screen, marks a phone or a tablet, and the screen's smaller edge tells them apart. That edge stays the same when the device turns and when the browser's address bar hides.

A tablet that reports 4 GB of memory or less starts at Low, because it fills a large screen with a phone's memory. Low then also draws a smaller canvas there: at most one device pixel per CSS pixel, where Low allows 1.5 elsewhere. Every picture buffer has the canvas's size at any render scale, so the canvas is what saves the memory. The scene keeps at least half a device pixel per CSS pixel at Low, and a third in the lowest quality tier. A `maxPixelRatio` that the page or the sketch sets replaces both values, and a `minPixelRatio` replaces the second one. The other presets keep their values on such a tablet.

Such a tablet's first start also begins in the [lowest quality tier](#the-lowest-quality-tier), and runs no calibration. Every other start at Low with no calibration behind it begins there too, such as one whose preset the page or the player chose. A heavy scene's frame at the whole render scale can take seconds there, and a GPU driver ends a page's GPU after about two. The governor raises the picture from there within seconds when the frames have time to spare. Once play has kept lasting headroom at Low for 30 seconds, the next start runs the [calibration](#the-calibration), so a fast tablet still gets a heavier preset.

The engine never picks a preset from the GPU's name or from whether it draws in software. It uses the device's pointer, screen and memory, and the GPU path caps the preset it picks.

A software renderer, such as CI's SwiftShader, reports the hints of a desktop. The engine then starts it at High, or at Medium in compatibility mode, unless a low memory reading lowers it. [Testing your sketch](../guides/testing.md#run-a-very-large-scene-on-a-software-renderer) gives the settings for a test page on a software renderer.

The [starting preset of each device](quality-preset-tables.md#starting-preset-of-each-device) gives the preset for each kind of device. It also gives the memory reading that lowers the starting preset by one. The choice is in [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts), and the preset values are in [presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts).

Only Chromium browsers report the device's memory, and they report at most 8 GB. So memory can lower a preset, but it never raises one. The engine picks Ultra only when a page asks for it.

A tablet slows down as it heats up, so Medium and High can fall below 60 frames per second after a few minutes. A cool tablet holds Medium in the calibration, so the engine still starts tablets there. Medium and High trade frame rate for sharper shadows and edges. When a steady rate matters more, name Low: `createEngine({ canvas, sketch, preset: 'low' })`.

<details>
<summary>Technical details: an iPad Pro as it heats up</summary>

In the S4 benchmark, an 11-inch iPad Pro held 60 frames per second at Medium while cool. The benchmark is [a town of 5,000 still objects and 200 moving vehicles with a shadow-casting sun](../guides/performance.md#phones-and-tablets). After a few minutes it ran at about 45, with the governor at its lowest render scale and every shadow step taken. At Low, the same iPad held 60 frames per second in 298 of 299 seconds after 5 minutes of warm-up.

</details>

WebGPU and WebGL2 run every preset. Where WebGL2 lacks a feature that a heavier preset uses, that preset draws the closest look the path has. [Every preset on WebGPU and WebGL2](#every-preset-on-webgpu-and-webgl2) lists each one.

WebGPU's compatibility mode runs on a reduced GPU, so the engine caps it at Medium, whatever the page, the switch, a menu or the calibration asks for. For example, compatibility mode cannot draw multisampled float targets. The [highest preset of each GPU path](quality-preset-tables.md#highest-preset-of-each-gpu-path) gives each cap.

### Fixing a preset

A page can fix the preset with the `preset` option. That is your choice to make: for a test, a capture, a player's choice that your own code keeps, or a design that must look the same on every device. A fixed preset runs no [calibration](#the-calibration), and compatibility mode still caps it:

```ts
const engine = await createEngine({ canvas, sketch, preset: 'high' });
console.log(engine.mode.preset); // 'medium' in compatibility mode
```

For a choice that the player makes in the game's settings, [`quality.setPreset`](#switching-presets) is simpler, because the engine keeps that choice for the next start. A name that is not `auto`, `low`, `medium`, `high` or `ultra` fails the start with [E1213](../errors/E1213.md). The `?preset=low` switch in the page's address fixes the preset for tests, and wins over the option.

### Every preset on WebGPU and WebGL2

WebGPU and WebGL2 both run Low, Medium, High and Ultra. Most settings draw the same on both paths. A few of High's and Ultra's values meet a limit of WebGL2, and each of them draws the closest look that the path has:

| Setting | On WebGL2 |
| --- | --- |
| Bounce light and subsurface blur (`bounceRays`, `subsurfaceSamples`) | They need HDR color. They draw on HDR color with MSAA where the device draws multisampled 16-bit float targets. Where it draws them only at one sample, the engine moves to HDR color with FXAA in place of MSAA, as bloom does. The subsurface lookup draws on either path. |
| Anti-aliasing (`antialias`) | On a device that draws 16-bit float targets only at one sample, the frames draw FXAA once that move is made, and `engine.quality.antialias` reports it. The setting keeps the MSAA of Ultra or of the page. Otherwise the preset's mode. |
| Automatic exposure's meter (`exposureMeter`) | The 16 x 16 cells, since WebGL2 has no compute shaders. |
| GPU occlusion culling (`gpuOcclusion`) | Off, since it needs compute shaders. Every object then draws, and the picture is the same. |
| Shadow map and hero tile size (`shadowMapSize`, `heroTileSize`) | A device whose textures stop below a size draws the largest power of two that it holds. WebGL2 devices hold at least 2,048. |

Ambient occlusion, contact shadows, capsule shadows and every effect that needs HDR color need float render targets on WebGL2. A device without them draws none of these at any preset, so the preset does not change that.

The move to FXAA happens only when the light will really draw. The bounce light draws while the scene sets no light probe grid, which replaces it. The subsurface blur draws while a material has a scatter radius. A scene with a probe grid and no such material keeps MSAA. The move happens once, during the first frames or later in play when a scattering material arrives, and the engine keeps HDR color for its life. It holds even when the page's `antialias` option asks for MSAA.

At Low and Medium nothing moves for this light, because those presets draw no bounce light; the subsurface lookup draws there on either path. A page or a sketch that gives `bounceRays` or `subsurfaceSamples` itself moves the engine at any preset, once the light will draw. That holds in compatibility mode too, which keeps 8-bit color where the page asks for MSAA. Its presets stop at Medium, so this light draws there only where the page or the sketch asks for it.
## Starts that crashed the tab

A phone closes a tab that uses too much memory, and the page gets no event for it. So while the engine starts, it keeps a note in the page's `localStorage` ([start-marker.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/start-marker.ts)). It removes the note once the engine has drawn for its first few seconds, or when the page stops the engine or leaves before then. A note that the next start finds means that the tab crashed during that start:

- After one crashed start, the engine starts one preset lower than it would.
- After two in a row, it starts at Low, in the [lowest quality tier](#the-lowest-quality-tier). If the start that crashed drew with WebGPU, it draws with WebGL2, unless the page names a GPU path.

This also applies to a preset that the page's option names, so a device that crashed at the player's choice can start again. A crashed start still lowers a named preset by one, and two in a row still start it at Low.

The `?preset=` switch skips the calibration and the lowest-tier entry. It also wins over the crash marker: a crashed start does not lower it. The page can read the count in `engine.mode.crashedStarts` and tell the player.

When the browser refuses the storage, as in a sandboxed frame, each start counts as a normal one. Hold mode ([Testing your sketch](../guides/testing.md#hold-mode)) and the `?preset=` switch leave the note alone. The note belongs to one sketch module and one origin.

## The calibration

Device hints only suggest a preset. A laptop with a weak GPU and a desktop with a strong one both have a fine pointer. So where the engine chooses the preset, it calibrates it: at the game's first run on a device, it measures the scene that the sketch built at one preset after another, and keeps the heaviest preset that holds the [target frame rate](#the-target-frame-rate). Later starts run the stored result from their setup, and [calibrate again](#calibrating-again) after play showed lasting headroom or once the result is old.

The calibration is on by default, on phones, tablets and desktops, and we highly recommend it. It finds the preset that this GPU holds with your scene, which no table of device hints can do. Give the game its own name for the stored result:

```ts
const engine = await createEngine({ canvas, sketch, storageKey: 'my-game' });
```

[Fixing a preset](#fixing-a-preset) is your choice, and a fixed preset runs no calibration.

The calibration runs once the scene stands whole, for 6 seconds at most, and ends as soon as the answer is known. It takes up to 8 seconds, and never more, when a preset misses the target clearly and the 6 seconds end before the next lighter one was measured. A browser that builds shaders can hold the first frame after it, and the card leaves with that frame. When it begins depends on the game's load:

- A scene that the setup loads itself is measured before the sketch's first `onUpdate`, and `createEngine` resolves after it.
- A scene whose setup names later work with [`engine.settleAfter`](../api/sketch.md#the-engine-field) is measured when that work has ended, with the sketch updating. `engine.settled` and `engine.presetChecked` resolve after the calibration, so keep the loading screen up until then. A game that hides its loading screen earlier, at `engine.sceneBuilt`, at the first frame or after a time limit, would show the card and the changes of preset over play. Such a game starts the calibration itself, at a moment that it chooses: [The view to calibrate with](#the-view-to-calibrate-with).

The card of the calibration shows only while it measures. Before that, the game's own loading screen is up. A scene that never settles plays at the device's preset, and then neither `engine.settled` nor `engine.presetChecked` resolves.

A [texture stall](../errors/E1109.md), or named work that fails ([E1448](../errors/E1448.md)), ends the wait, and the next start tries again. After a stall, the engine can find the scene settled once memory frees, and a calibration that the game starts then measures it. `engine.settled` stays rejected. While the calibration measures, `engine.swapScene` throws [E1427](../errors/E1427.md).

1. It starts at the preset that the device's hints give: Low on a phone, Medium on a tablet, and High on a desktop, or Medium where the GPU path caps it.
2. It warms the settled scene up for half a second, and measures the frame rate for three quarters of a second. It reads two rates, the frames that it presented and the frames that the GPU finished, and takes the lower one, so frames that wait in a queue on the GPU cannot pass for a healthy rate. After a switch, a quarter of a second passes before the measurement.
3. While a preset holds the target, it goes up by one, to High at most. WebGPU's compatibility mode stops at Medium. It never tries Ultra, so a desktop that holds High stays there. Ultra runs only where the page names it.
4. A preset that misses by a little is measured once more while time is left, so one hitch does not decide. A preset that misses clearly, below three quarters of the rate that holds, is not measured again: a second measurement could not make it hold. When a heavier preset misses, the calibration ends, and the last preset that held comes back. A preset that makes the browser take the GPU away misses at once.
5. When the starting preset misses, the calibration goes down a step at a time until a preset holds, or to Low. Each step must gain 10% more frames per second than the last preset that the calibration kept. A step that gains less leads on to the next lighter preset. When no lighter preset gains that much, a lighter picture would buy nothing, so the calibration goes back to the kept preset and ends. A preset that holds without the gain also gives the kept one back. So a desktop that misses High tries Medium, then Low, and keeps the first that holds. A lighter preset that misses by a little gets its second measurement too. When no time is left for it, the calibration goes on to the next lighter preset, keeps it without a measurement, and calibrates again at the next start.

The sketch's `quality.onChange` handlers hear of each new preset in the next frame. A setting that the sketch changed with `quality.set` keeps its value on the new preset. Every other setting takes the new preset's value, the anti-aliasing mode and the shadow sizes too, so the calibration measures what a start at that preset draws. Only `gpuOcclusion` keeps the value that the engine started with. A sketch that asks for a preset itself with `quality.setPreset` while the calibration runs ends it. The sketch's choice then stands, and the calibration stores nothing.

The calibration's time starts when the scene has settled: its downloads, texture uploads and shader builds have ended. So a slow download takes none of them. During the load, once the first frame has drawn, the engine also builds the shaders of the presets that the calibration can try, lighter and heavier, so a switch draws within a few frames. It first reads a few frames of the preset that runs. When their GPU or CPU work leaves too little time for the next preset up, the engine builds no preset ahead, and the calibration tries no heavier preset. The GPU's work comes from its timer where the GPU path has one. Elsewhere it is the time from a frame's submit to the GPU's finish, which also counts the time that the frame waits behind others, so on such a path the engine can stop short of a preset that would hold. A preset that holds climbs on only while its own round leaves that room. Where shader builds freeze the frames, as in Safari, the calibration first counts the shaders that the next preset needs, and stays at the preset that holds when their build would not fit in the 6 seconds. A scene that names later work with `settleAfter` builds them again once that work has arrived, for the materials that it brought. The scene settles only after those builds, so they never fall inside a measurement. A frame of the preset that runs can meet a material that the builds did not see, and then the presets build ahead once more during the calibration. The calibration switches to no preset while its own builds ahead still run, so a switch builds nothing. The scene's own shader builds, such as those of content that streams in, do not hold a switch. But a shader build that starts after a preset's last builds ahead shows content that they did not see, so that preset builds ahead once more before the calibration switches to it. One such pass covers what started before the wait began, and what starts during it builds at the switch, so a scene that streams cannot hold every switch. Where a preset's builds outlast the time left for a measurement, a step up stops at the preset that runs, and `engine.mode.presetCheck.times.unbuilt` names the preset that it did not try. A step down switches anyway, since the preset that runs already missed its target, and builds the lighter preset's shaders in its first frames; `engine.mode.presetCheck.times.builtAtSwitch` names that preset. The frames go on while they build, and the picture never waits for them. On WebGL2 the engine builds them only where the browser compiles shaders in the background. Where a build holds the frames back, as in Safari, the engine finds that out while the first frame waits for its own shaders, before anything shows: it times how long the GPU takes to report work that asks for nothing. The time that the thread spends on its own work meanwhile, such as a large texture copy, does not count. A wait longer than one and a half seconds means that the visit builds none ahead, and the engine stores that for your page at once. `engine.mode.presetCheck.times.stallProbeMs` gives the longest wait. Otherwise it builds ahead, and stops at the first frame that stalls, longer than 150 ms and half again the recent frames. After two such stalls, in one visit or over two, it stores that for your page, so later visits in the same browser build none ahead. A visit whose builds end with no stall clears the count, so one long pause in another browser stops the builds of that visit alone. Each preset left then builds at the calibration's switch to it, while the last frame stays on the screen. Your loading screen stays until then, and the calibration's own card and its progress come after it. The shader builds of a heavier preset and the switches count, and time in the background does not. A heavier preset starts only while there is time left for its measurement. Where each preset builds at its switch, the time left must hold its build too, which the longest switch so far estimates. So the frames never freeze for a preset that nothing measures. In a browser whose builds hold the frames back, each preset that the climb gains costs one such freeze, once for your page in that browser. When its first frames take longer than that, the calibration stops, and the game plays at the last preset that held. The limit holds whatever the GPU does. Where the frames stop, as when a heavier preset freezes the GPU, the calibration ends a short time after its limit without them, and never past 8 seconds. The preset whose frames stopped counts as one that misses, the last preset that held is the result, and `engine.mode.presetCheck.times.stalled` names the preset that stopped. Where the frames stop in the late step down before its target got a round, the result is unfinished at the preset below the target, or Low. The next start measures it. The engine switches to the result once frames come again. A step down whose own switch builds its shaders and runs past the limit keeps that step's preset, and `engine.mode.presetCheck.times.overrunMs` gives how far past the limit it ended. A climb whose switch builds its shaders and freezes past the limit ends unfinished at the last preset that held, and the next start tries again. `engine.mode.presetCheck.times.overranSwitch` gives that switch's time, which the engine stores, so the next start's estimate holds it and that climb stops before it freezes again.

On a screen that caps the frame rate, a preset that reaches the cap holds. The calibration needs no GPU time, because not every device reports it: only the rule for a slower display below reads the GPU timer, where the GPU path has one. It also leaves no margin for heat: when a phone or a tablet gets hot during play, the [frame-budget governor](#the-frame-budget-governor) lowers the quality, as it does after any start. The governor starts from the preset that the calibration chose, at that preset's full settings, and it is off while the calibration measures.

The calibration measures the scene that the sketch built. So build the first view in the setup, and load its textures there: the calibration waits while textures upload. A scene that the setup leaves empty holds the target at any preset.

`engine.mode.presetCheck` reports what the calibration measured, once `engine.presetChecked` has resolved:

```ts
const engine = await createEngine({ canvas, sketch });
await engine.presetChecked;
const calibration = engine.mode.presetCheck;
if (calibration && calibration.from !== engine.mode.preset)
  console.log(`the calibration moved ${calibration.from} to ${engine.mode.preset}`);
// calibration.rounds: [{ preset: 'high', presentedFps: 31, completedFps: 29.6, gpuDelayMs: 33.1, gpuMs: 27.4, cpuMs: 4.2 }, ...]
// calibration.reused: true when the engine took the stored result of an earlier start
```

The calibration is in [calibration.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/calibration.ts), and its measurement in [preset-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/preset-check.ts). The [rules of the calibration](quality-preset-tables.md#rules-of-the-calibration) give its target, the share of the target that passes, and its times.

### The target frame rate

The calibration and the [frame-budget governor](#the-frame-budget-governor) defend one target frame rate. The target is a minimum and not a limit: the engine always draws as fast as the display refreshes and the GPU allows. By default the minimum is 60 frames per second, or the display's refresh rate where that is lower. So a 120 Hz display can show 120 frames per second, and the engine lowers the quality only when frames fall below 60.

On desktops the governor is off by default, so only the calibration defends the target there.

A preset that holds 60 plays smoothly on a faster display. A higher target would push 120 Hz tablets and laptops to lighter presets.

A game on a fast display can defend the display's full rate instead. The `targetFps` option of `createEngine` sets the minimum:

```ts
// 120 on a 120 Hz display, 144 on a 144 Hz one, and 60 on a 60 Hz one.
const engine = await createEngine({ canvas, sketch, targetFps: 'display' });
```

A whole number, such as `targetFps: 90`, sets the minimum to that rate, or to the display's rate where that is lower. A scene with `targetFps: 30` still draws at 60 or 120 where the device can: the 30 only lets the engine keep a heavier preset on a device that reaches no more. A higher minimum costs quality: the calibration picks a lighter preset where the GPU cannot hold it, and the governor, where it runs, lowers the render scale sooner. The `?target-fps=display` or `?target-fps=90` switch sets the target from the page's address, and wins over the option.

Until the engine has measured the display's rate, the target is 60, or the option's rate when that is lower. The [stats overlay](../api/stats.md#stats-overlay-and-frame-figures) shows the display's rate beside the target.

The calibration's target depends on what shows while it measures. A still loading screen lets a phone slow its display: on a Galaxy S24, the rate read 24 Hz and then 30 Hz under Creek's loading screen, and 60 Hz once the scene drew. The engine cannot see whether your loading screen covers the canvas, so a calibration that the engine starts itself, behind the loading screen, measures against the full rate: 60 frames a second, or your page's own target. Only a faster display raises it. A display that truly runs slower, as a phone that saves power at 30 Hz does, holds every preset's frames at its own rate. A preset then holds where its frames keep the display's rate and both the GPU's and the CPU's work for each frame fit in the full rate's frame time with the same margin, so a desktop on a screen limited to 30 Hz keeps High. The GPU's work comes from the GPU timer where the GPU path has one and it timed half of the round's frames, from 3 to 10, and from the time each frame took to finish elsewhere. The CPU's work counts the draw and the sketch's step, added where one thread runs both, so a page whose own work holds its frames to 30 does not read as a slow display. A GPU that holds the frames to 30 still misses. The governor follows the slower display in play.

A calibration that your game calls during play, with its own view shown, takes its target from the display's rate over its warm-up, while the scene's own frames draw. A GPU that falls behind slows the frame callbacks too, so the rate measured under the engine's own load can read as a slower display. On a Galaxy Tab A9 Plus with a 90 Hz display, that rate read 30 to 45 while the [Skyway showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway) drew. So where a worker draws, the target is the display's rate that the page's own frame callbacks measure, which the GPU does not hold back, from callbacks that came after the warm-up began: the calibration draws on for up to 3 seconds until such a reading came. Where the page's thread draws, a slower rate counts where the GPU finished the warm-up's frames within the full rate's frame time, or where the rate read before the calibration was as slow. A display that truly runs slower sets the target at its own rate, and the calibration measures the presets against it. The calibration never lowers its target while it runs, and play starts with the governor at the calibration's target.

The engine calibrates only a preset that it chose itself. A preset that the page names, the `?preset=` switch, hold mode, a replay, and a preset that the player picked in the game's settings run no calibration.

### The view to calibrate with

The calibration measures the view that it finds. Give it a demanding one: the busiest place of the game, with its enemies, effects and lights. A light view gives a preset that is too heavy for play, and the result stays until the next calibration, weeks later.

Without more code, the engine measures the view that the setup leaves. That fits a game that starts in its scene. A game that opens with a menu starts the calibration itself, with the `calibrateOnCall` option and `quality.calibrate()`:

```ts
export default defineSketch(
  async ({ page, quality }) => {
    // ... build the scene behind the menu
    page.onMessage(async (type) => {
      if (type !== 'play') return; // the player pressed the menu's button
      await loadLevel();
      showBusyView(); // the camera where the level costs most
      await quality.calibrate(); // at once, when a result or the player's pick exists
      startPlay();
    });
    return { onUpdate };
  },
  { calibrateOnCall: true },
);
```

The sketch goes on updating during that call, and `quality.setPreset` ends it. A game can call it on every start: it measures only where the engine chooses the preset, and this browser keeps no result or one that is due for a [calibration again](#calibrating-again). A setup can also wait for `quality.calibrate()` itself, after it has built the busy view and before it builds the menu. Hide the loading screen before a call during play, and show the busy view: the engine takes the view as shown then, so a display that saves power sets the target at its own rate. A call from the setup, and a calibration that the engine starts itself, measure against the full rate.

### After the calibration

The engine keeps the result in the page's `localStorage`, under the `storageKey` option's name and the GPU path that measured it ([calibration-store.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/calibration-store.ts)). One path's frame times say nothing of another's, so a start that moves to WebGL2 after crashes calibrates there anew. Later starts run that preset from the setup. A run whose time ended before the next preset was measured is repeated once, as the list below says, and two later events calibrate again: [Calibrating again](#calibrating-again). [Caches between visits](../getting-started/hosting.md#caches-between-visits) shows the other caches that a repeat visit uses. `engine.mode.presetCheck` gives the stored rounds, with `reused` true.

A preset that the player picks in the game's settings, through `quality.setPreset`, wins over the result for good. The engine overrules that pick only after a start that crashed the tab. So give every game that calibrates a quality setting. Put "Automatic" first in it, which `quality.setPreset('auto')` selects: the engine forgets the pick and runs the result. A strong phone that was busy when its calibration measured plays at a lighter preset until play shows lasting headroom, or until the result is old. The next start then calibrates again.

The pick and the result hold through every release of the game. Without `storageKey`, the page's address is the name, without its query and its fragment. Give the option when a page runs several games, as a gallery that picks the game from its query does, when a site shows the game at several addresses, or when a host puts each release in its own folder. The games of one page would otherwise share one result, and one game would calibrate at each address.

Nothing but the player's own pick and a later calibration change the stored preset for good. A phone that runs out of memory can end a game that plays at it. The game then starts one preset lower once, and tries the stored preset again after that. A page that vanished during the calibration or in its first seconds also costs one lighter start. The second such page in a row costs two, and each further one four.

Some normal closes look like such a death to the next start, and cost the same lighter starts. One is a browser window inside another app that closes while the game loads. In Safari, a visit to another site and back can lower the preset for the next start.

The engine cannot tell why a page died, so a page that hung counts too. The stored pick of a player is never lowered: the one start right after a crash runs a level below it, and the next good start runs the pick again. So a player who finds the game at a lighter preset can pick the heavier one again.

A game that dies late in play each time at the stored preset never settles at a lighter one. So test the heaviest preset that the calibration can pick, which is High on WebGPU and WebGL2, and Medium in compatibility mode. Use a phone with little memory, for as long as a long play session. If the game dies there, let that preset use less memory, or fix a preset with the page's `preset` option, which turns the calibration off.

Some starts give no result. The next start then calibrates again, but for the last case:

- The time limit ended before the next preset to try was measured. That happens, for example, when the first frames of that preset take seconds, which count in the limit. Downloads do not. The game plays at the last preset that held, and the next start calibrates once more. It begins at that preset and tries the next one up first, without measuring the held one again. When that one misses, the held preset is the result. When the preset that ran missed clearly and the lighter one got no measurement, the next start begins at the lighter preset and measures it. After two such runs the result stays. `engine.mode.presetCheck.unfinished` is true in each of the two runs, and absent once a later start gives the stored result.
- The player leaves during the calibration. A page that is hidden when it ends, as after a visit to the app switcher, never counts as a crash.
- The scene does not settle within 10 seconds after the setup, as one that loads parts of its world without end. It plays at the device's preset. After two such starts, a start waits 2 seconds and calibrates only when the scene has settled by then. Name loads that take longer with `engine.settleAfter`, and the calibration waits for them.
- Work that the sketch named with `engine.settleAfter` before the scene settled failed, such as the load of a model file. A scene without that part would give a preset that is too heavy for the whole one. So the engine keeps the device's preset for this start, and `engine.settled` rejects with [E1448](../errors/E1448.md) once no calibration runs. A sketch that catches the error to log it must throw it again, or the engine takes the work as done.
- The small file with the calibration's code does not arrive. The engine then reads no stored result either, so this start plays at the device's preset, which can be heavier than the calibrated one. No other check measures it. A stored result stays. The next start with the file runs that result, or calibrates when there is none.
- The start before crashed the tab. When that happened while a heavier preset was on trial, the next start runs the last preset that held, and a later one calibrates again. A picture that freezes on trial, and a GPU that does not come back, make the last preset that held the result.

A calibration that has already switched the preset when named work fails goes on to its end, and keeps its result. Work named after the scene settled does not stop a later calibration.

A device that reports less than 4 GB of memory never goes above the preset that its hints give. A preset that the page names and the `?preset=` switch skip the calibration. `?check=fresh` runs it again.

### Calibrating again

Two events make the next start calibrate again, before play, from the stored preset. The run has the same card, rules and time limit as the first one. It goes up while presets hold, to the same heaviest preset, and goes down when the stored preset misses.

- Play shows lasting headroom. During play at a stored preset below the heaviest one that the calibration can try, the engine watches the frames. It marks headroom when, for 30 seconds without a break, every setting of the preset applies, the frames hold the target on average, and the GPU's work for each frame is within 60% of the frame's time on average over the 30 seconds. Where the GPU times its frames, as with WebGPU's timestamp queries, the engine reads that work from the GPU's own timer. Elsewhere it reads the time from a frame's submit to the news that the GPU finished it, less the time that the news itself takes, which the engine measures before its first frame with work that asks the GPU for nothing. Then a preset that costs the GPU up to half again as much still holds the target. A quarter second over that line, such as a hitch, does not end the 30 seconds while such quarter seconds stay at one in twenty or fewer. More end it, and so do the last two seconds over the line together, and one quarter second in which the GPU finished no frame or needed the whole frame's time. The 30 seconds are the time that a step up of the [governor](#the-frame-budget-governor) stays on trial, which covers the heat that slows a tablet 9 to 15 seconds after a step. The governor need not run: on desktops, where it is off by default, the engine reads the same frames. A pause, a load, or a step that the governor took starts the 30 seconds again. On WebGL2 the engine checks whether the GPU finished a frame in steps of a tenth of the time to the next one, up to six tenths, each after the time that the news takes, so a frame that finished by then counts within 60%. A frame that finishes later reads as a whole frame, so on WebGL2 the engine asks that at least half of the frames finish within 60%, rather than averaging their times. That holds the median within 60%, which the next preset holds where frame times spread evenly; where a few frames run much longer, the next start calibrates, keeps the stored preset, and waits twice as long before the next try.
- The result is old: it is 4 weeks old, and 5 starts have run it. Four weeks is the time between two releases of Chrome, whose GPU drivers and shader compilers change a device's speed. The count of starts keeps a visitor who comes once a month from calibrating at every visit. This run can also go down, for a device that got slower.

A calibration again that ends at the preset that it began from backs off: the next one waits twice as long, for 60 seconds of headroom, or for 8 weeks and 10 starts. Each such run doubles the waits again, up to 16 times. A run that moves the preset ends the back-off. A run that gives no result, such as one that the player's pick ends, keeps the stored preset and backs off too. So does a run whose page vanished, once its rest is over: [After the calibration](#after-the-calibration) gives the rest.

Headroom never changes the preset during play: the mark waits for the next start. A preset that the page names, the `?preset=` switch, hold mode, a replay and the player's pick never calibrate again. Neither does a start after a crash, nor one that rests after a page that vanished. `engine.mode.calibrates` is true in a start that calibrates again, and `engine.presetChecked` resolves when it ends.

### The calibration screen

By default the engine shows a small card with one line of text and a bar over the canvas's lower edge, and the scene stays in view behind it. A game that has a screen of its own turns the card off and draws from the `calibration` stage of `onProgress`:

```ts
const engine = await createEngine({
  canvas,
  sketch,
  storageKey: 'my-game',
  calibrationScreen: false,
  onProgress(stage, progress) {
    if (stage !== 'calibration' || !progress) return;
    bar.value = progress.done / progress.total; // both in milliseconds
    label.textContent = `Testing ${progress.preset}`;
  },
});
```

The calibration can end sooner than its total, and its last report is always full. Hide the screen at that report. A full report says that the calibration ended, not that it found a preset, so do not tell the player that the quality is set. While a calibration that the sketch started waits for the scene, `done` is 0.

A scene in a page's background also sets `calibrationScreen: false`. There, a still picture of the scene covers the canvas until the calibration ends. For up to 8 seconds, the visitor sees the still, the page's text, and a small progress indicator in a corner. The canvas then fades in at the preset that the calibration chose. [Show stills until the scene has built](../guides/content-pages.md#show-stills-until-the-scene-has-built) gives the pattern, with the indicator.

## Switching presets

A game can let the player pick a preset in a menu. The `quality.setPreset` call switches presets at a point that the sketch picks, and every setting takes the new preset's value. [Quality API](../api/quality.md#switching-presets) shows the call. `quality.highest` names the heaviest preset that this device can run: Ultra on WebGPU and WebGL2, and Medium in compatibility mode. So a menu disables the presets above it and says why.

A change of preset can change pipelines and render targets, and building them takes time. So the engine keeps the last frame on screen until every pipeline of the new preset's frame is built, and the sketch's frames wait meanwhile. Switch presets at a menu or a loading screen, where the short wait does not show.

A single setting that `quality.set` or the governor changes during play may need other shaders too. The scene then goes on with the old setting, and every object stays on screen, until the shaders for the new one are ready. If a shader file does not load, the objects that need it keep their old look, and the console shows a warning. Area lights, cloud shadows and relief work in the same way: they come on once every shader that the scene needs for them is ready or has failed.

## The settings of each preset

Each value is a starting point, which measurements on phones, tablets and desktops tune from release to release. A setting that changes "during play" takes a new value at any time. One that changes "with the preset" takes each new preset's value, from `quality.setPreset` and from the calibration, and `quality.set` does not take it. One that changes "at the start" is fixed while the engine runs: the preset that the engine starts with gives its value. The page's options replace the presets' values of all three kinds.

![The same Skyway view at the Low, Medium, High and Ultra presets.](../images/concepts/quality-presets/presets-side-by-side.webp)

Each preset on one scene. Skyway draws less traffic and simpler car hulls on the lighter presets, and its lowest tier draws the near skyline alone, dry and without reflections or rain.

The memory maximum is fixed before the engine loads.

The [settings of each preset](quality-preset-tables.md#settings-of-each-preset) give each setting that the engine applies, with its value on each preset and when it changes. The preset values are in [presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts), and the rows that tools read too are in [settings.js](https://github.com/null3d-engine/null3d/blob/main/packages/engine/quality/settings.js).

The engine makes its memory while it tests the GPU paths. So the memory maximum follows the starting preset and the crashed starts, and the GPU path does not cap it. The `memory` option of `createEngine` replaces it: [Page API](../api/engine.md#memory).

The presets do not cap the count of point and spot lights. The camera lists up to 1,024 of them on every preset, and up to 128 in each cluster.

### Pixel ratio cap

The pixel ratio cap is the cheapest large saving on phones. The GPU fills each device pixel, and a screen's device pixels grow with the square of its ratio. So a ratio of 3 fills 2.25 times the pixels of a ratio of 2. The `maxPixelRatio` option of `createEngine` replaces the preset's cap, and `quality.set({ maxPixelRatio })` changes it during play.

A cap below the preset's own also [stops the render scale](#a-floor-in-css-pixels) at 1 device pixel for each CSS pixel.

### Shadow memory

The shadow settings set the GPU memory that shadows take. The shadow map stores 2 bytes per texel. The atlas stores 4: the tiles of spot and point lights, and the sun's hero tile. The table gives the memory with every tile in use, and the preset's [limit](#fixed-limits) on both together.

| Preset | Shadow map | Shadow atlas | Both | Limit |
| --- | --- | --- | --- | --- |
| Low | 4 MiB | 4 MiB | 8 MiB | 16 MiB |
| Medium | 24 MiB | 8 MiB | 32 MiB | 72 MiB |
| High | 24 MiB | 64 MiB | 88 MiB | 256 MiB |
| Ultra | 128 MiB | 96 MiB | 224 MiB | None |

The shadow map takes its memory once the directional light casts shadows. The atlas takes its own once a spot or point light casts. While the sun names a [hero shadow](shadows.md#a-hero-shadow), the atlas has one more layer.

Every layer then takes the size of the preset's `heroTileSize`: 1,024 texels on Low, 2,048 on Medium and High, and 4,096 on Ultra. So a hero with several lamps passes the preset's limit, and the engine halves the side of every tile, the hero's included. A spot light takes one tile and a point light six.

| Preset | The hero keeps its size with | Hero tile with every light tile in use |
| --- | --- | --- |
| Low | 2 light tiles | 512 texels |
| Medium | 2 light tiles | 1,024 texels |
| High | 13 light tiles | 1,024 texels |

On Ultra, an atlas above 1 GiB fails with [E1501](../errors/E1501.md), so a hero leaves room for 15 light tiles at most. [Shadows](shadows.md#what-shadows-cost) gives the cost of each.

### Texture filtering and uploads

The anisotropic filtering cap limits the `anisotropy` option of every texture, so surfaces seen at a slant cost fewer texture reads on the lighter presets. The upload budget sets the texel bytes that one frame sends to the GPU. [Hard limits on each device](#hard-limits-on-each-device) gives its values and the option that changes it. `quality.set({ maxAnisotropy })` changes the cap during play.

### Fixed limits

Low, Medium and High each hold four fixed limits, the same in every scene: the GPU memory of textures, of meshes and of shadow maps, and the pixels of the canvas. A page and a sketch can ask for less. Ultra has no such limit on desktops, so a scene that needs more names Ultra. A page can also [raise a limit on purpose](#raising-a-fixed-limit). [Hard limits on each device](#hard-limits-on-each-device) gives the numbers. The limits count for each engine, so two engines on one page each get the whole limit.

A scene that passes a limit draws at a lower quality, and nothing disappears:

| Limit | Setting | What happens past it |
| --- | --- | --- |
| Texture memory | `textureMemoryMiB` | Textures from files lose their largest mip levels, as [Texture memory](#texture-memory) explains |
| Geometry memory | `geometryMemoryMiB` | Models with levels of detail draw from a coarser level. The mesh that frees the most memory goes first, and a mesh loses at most 3 levels |
| Shadow map memory | `shadowMemoryMiB` | The [kept maps of still casters](shadows.md#kept-maps-of-still-casters) go first, and shadows look the same without them. Then the shadow map, or the atlas of spot and point lights, draws at half its side or less |
| Canvas pixels | `maxPixels` | The canvas keeps its shape and size on the page, and draws at a lower pixel ratio |

A finest level that the geometry limit dropped comes back once room returns. The engine keeps the mesh's whole data in its own memory meanwhile. So the limit frees GPU memory, and not WebAssembly memory. A finer level that a model [downloads later](../api/assets.md) waits for room first.

Some content cannot shrink. It is a mesh without levels of detail, with morph targets, with a cluster tree or with vertices that the sketch rewrites, and a texture that the sketch made from an image or from data. It goes over the limit and still draws.

A scene can also pass the geometry limit for a short time. A mesh drops no level before all its [levels of detail](lod.md) have arrived, and until then it takes the memory of its finest level and of those that arrived. When many models change at once, the drops spread over several frames. The browser can keep a buffer that the engine replaced until the GPU has finished with it, and no figure counts that.

A development build warns once at the first cut of each limit, with what the scene asks for and what it draws with. It warns only while the scene asks for more than the limit. For textures and meshes, the warning waits until no more levels drop, for 600 frames at most. It also warns once of content that cannot shrink and stays over a limit, and names the largest meshes or textures.

The option of `createEngine` with a setting's name lowers that limit from the start, and `quality.set` lowers it during play. A value above the preset's own counts as the preset's own, and a development build warns. The page's value stays, so a heavier preset gives the page as much of it as that preset allows. `quality.setPreset` drops the values that `quality.set` gave. `quality.settings` takes no write, so a sketch cannot raise a limit there.

[`engine.measure`](../api/stats.md#limits) reports what the scene takes of each limit, and the stats overlay's Memory tab shows the same figures.

### Raising a fixed limit

The `raiseLimits` option of `createEngine` raises the fixed limits that it names. No other option raises one, and neither does `quality.set`:

```ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  raiseLimits: { textureMemoryMiB: 1536, geometryMemoryMiB: 768 },
});
```

A raise helps a scene that must keep High's look, and needs more memory or pixels than High gives. First try the cheaper ways: compressed textures, smaller maps, levels of detail and shared meshes. Ultra also has no limits on desktops, and it draws with heavier settings.

A raise costs more than memory. The limits are part of what a preset promises, so with a raised limit the preset no longer promises its speed. On a device with too little GPU memory, frames can slow down, or the browser can take the GPU away. So measure before you raise. [`engine.measure`](../api/stats.md#limits) gives what the scene asks for beside each limit, and the raised number needs to be no larger than that. Then measure the frame rate again on the weakest device that the page serves.

- **Every preset.** Each number holds on every preset whose own limit is lower, and a preset with a larger limit keeps its own. With `geometryMemoryMiB: 400`, Low and Medium hold 400 MiB, High keeps its 512, and Ultra has no limit. So a change of the preset, by the player or by the calibration, never takes the raise away.
- **Lower values.** The option with the setting's name and `quality.set` still lower a limit, on every preset. A larger value counts as the raised limit.
- **During play.** `engine.raiseLimits({ textureMemoryMiB: 1536 })` replaces all the limits that the page raised before, and `engine.raiseLimits()` takes every raise back. To raise a limit on strong devices alone, read `engine.mode.preset` first.
- **The page alone.** A sketch has no call that raises a limit. It can send the page a message, and the page's own code then decides.
- **Phones and tablets.** Their textures still take at most 1,008 MiB. The other three limits rise there as on a desktop. A phone or a tablet closes a tab that takes too much memory, with no warning, so raise these only after a test on such a device.

A development build warns once for each page, and names the raised limits. A production build says nothing.

### Texture memory

The texture memory budget caps the GPU memory of the scene's textures. A phone or a tablet closes a tab that uses too much memory, with no warning, so the budget keeps textures well below that point. Each preset's budget stays under half the lowest point that the engine's tab memory test measured on the devices that the preset serves. The budget is in [budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs).

Phones and tablets take at most 1,008 MiB on any preset, Ultra included, and `raiseLimits` does not raise that cap. [Hard limits on each device](#hard-limits-on-each-device) gives the numbers.

```mermaid
flowchart LR
    over["Textures pass the budget"] --> pack["Free layers of texture arrays go first"]
    pack -- "still over the budget" --> drop["Drop the largest mip level of the next texture in order"]
    drop -- "still over the budget" --> drop
    room["Textures 5% under the budget"] --> back["Load a dropped level again from its file"]
```

When the textures pass the budget, the engine first frees the layers of texture arrays that hold no texture. If they still pass it, the engine drops the largest mip level of one texture at a time, and stops as soon as they fit. So textures that fit in the budget keep every level.

A texture that drops a level keeps its size, and the GPU samples its next level where it needed the largest. The engine drops levels from textures in this order:

1. A texture that holds more detail than any object on screen needs. The engine estimates the need from each object's size on screen.
2. The texture that the camera has not seen for the longest time.
3. The largest texture.

A texture loses at most 3 levels, so a texture of 1024 x 1024 texels keeps at least 128 x 128. A texture under 64 KiB keeps all its levels, because dropping them would save little. Only a texture that the engine can load again from its file drops levels: a texture from `assets.loadTexture` or from a glTF model. A texture that the sketch makes from an image or from data keeps its levels and counts toward the budget.

So do environment maps, the built-in room's among them.

The target of a render pass keeps the size that you give it, and no texture drops a level for one. The stats overlay's `GPU textures` line counts it. A development build warns once when the textures and these targets together pass the limit.

When room returns, 5% under the budget, the engine loads the dropped levels again from the texture's file. The browser's cache usually holds the file. The texture draws with the levels it has until the new ones are on the GPU. The band of 5% keeps the engine from dropping and loading the same levels in turn. So a level that went for content which left since can stay away while the textures take 95 to 100% of the budget.

The sketch reads the memory and the dropped levels in `quality.textureMemory`: [Quality API](../api/quality.md#texture-memory).

### Anti-aliasing

Low, Medium and High smooth edges with FXAA, on every kind of device, and Ultra smooths them with MSAA. FXAA draws one sample per pixel and smooths edges in the final pass. MSAA draws 4 samples per pixel. It keeps thin lines and the soft edges of cut-out leaves, and it costs more GPU time and memory.

MSAA multiplies the cost of a scene's light, and does not add a fixed time. In a light scene, it costs almost nothing. In a scene with costly light, such as soft shadows over dense ground, it can add more than half to the opaque pass. So the presets that the engine picks draw with FXAA, and only a page or a player that asks for Ultra pays for MSAA.

FXAA cannot restore what its one sample missed. Lines thinner than a pixel break into dots, and the dots crawl while the camera moves. Far leaves look thinner and noisier. Pass `antialias: 'msaa'` to `createEngine` when such parts carry the picture:

- wires, ropes, fences and railings
- thin twigs and grass blades seen from far away
- text that stands in the scene

A dense screen shows the breaks less, because a line covers more device pixels there.

`?aa=msaa` and `?aa=fxaa` compare the two modes on one page. Compare them while the camera moves, and read the GPU time of both. A change that makes the light cheaper makes MSAA cheaper too.

On phones, MSAA costs next to nothing in scenes with cheap light, and more in a scene that is all edges. It costs far more once a frame copies its scene in the middle, because its samples then leave the GPU's tile memory. Water and glass that let light through, decals, soft particles and materials that read the scene's depth make that copy.

The textures of [scene passes and reflections](../api/render.md#scene-passes), such as a minimap or a flat mirror, get no FXAA. They keep stepped edges on Low, Medium and High. MSAA smooths them, as it smooths the canvas. The line around [outlined objects](../api/post.md#outlines) shows steps on those presets too, because the engine draws it after FXAA.

`engine.quality.antialias` says which mode the frames draw with. [GPU tiers and backends](backends.md#color-and-anti-aliasing-on-each-tier) gives the cases that move the mode.

### Moment transparency

The `momentTransparency` option of `createEngine`, or the `?moments=on` or `?moments=off` switch, blends the camera's blended surfaces in the moment transparency layer, which needs no sort. [Moment transparency](../api/materials.md#moment-transparency) describes the layer and the materials that it draws. Every preset leaves it off, because it draws those surfaces twice, and the setting stays fixed while the engine runs. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) starts the engine with the layer on.

The layer costs memory and GPU time. On the Island showcase at High at 1920 x 1080, GPU textures grew by 40 MiB on WebGPU and by 52 MiB on WebGL2. In the [S1 benchmark](../guides/performance.md) at High, on a MacBook Pro in Chrome, it added about 0.6 ms of GPU time a frame on WebGPU. On WebGL2 it added about 1.1 ms.

It adds almost no processor time. A desktop GPU's fill rate is not a phone's, so measure on the phone.

<details>
<summary>Technical details: the moment layer's memory</summary>

The layer's moment store and color sum take 8 bytes per pixel each at the render size. Its surfaces write both, which is 16 bytes per pixel a frame, or 33 MB at 1920 x 1080.

The composite reads both and writes the scene color, and SMAA 1x's two 8-bit steps take 8 bytes per pixel more. Its resolve step writes a copy of the scene color, at 4 or 8 bytes per pixel by the scene color's format. A multisampled scene also needs a copy of one depth sample, at 4 bytes per pixel. So the targets that the layer adds come to 32 to 36 bytes per pixel before the render graph shares any with another pass.

The 33 MB counts the writes alone, and the memory is larger. The weighted blending writes 10 bytes per pixel into its two sums. SMAA smooths the layer's edges under the share that its moments cover, and the opaque geometry keeps MSAA's samples.

</details>

### The depth prepass

With the depth prepass, the engine first draws the depth of the opaque objects, with no color. The opaque pass then shades each pixel once, for its nearest surface. Without the prepass, a pixel can be shaded for several surfaces before the nearest one covers them.

The prepass costs a second pass over the objects' vertices. So it saves GPU time where objects hide many others and their shading costs much, such as in a lit street of buildings. It costs time where a scene has many vertices and little overdraw.

The mirrors of [planar reflections](../api/render.md#reflection-passes) draw no prepass. A mirror has few pixels and many vertices, and nothing reads its depth before it shades. Its picture is the same as with one.

Some objects stay out of the prepass and shade as they would without it. These are blended objects, line batches, and objects whose material skips depth writes or the depth test. A custom shader that discards pixels or writes its own depth or sample mask stays out too, unless it is a masked material whose shader names its mask, which joins the prepass below. If a material shares such WGSL but never reaches the `discard`, give it [`discards: false`](../shaders/surface-functions.md#drop-pixels-with-discard), and it draws in the prepass.

On every GPU path, the cutoff of the standard and basic materials joins the prepass, with displacement and parallax. So does a custom material whose shader names its mask.

On WebGL2 a masked custom material that reads the scene's depth stays out, as the prepass draws before that depth exists. The prepass keeps only the pixels that the cutoff keeps. Levels of detail of the standard and basic materials join it while they fade, with only the pixels that the fade keeps.

On WebGL2, every preset turns the prepass on, except on the [lowest quality tier](#the-lowest-quality-tier). On WebGPU and in its compatibility mode, every preset leaves it off, and only a tablet with 4 GB of memory or less that starts in that tier draws it. The Creek and the Island keep the engine's choice in the tier: on for a tablet with 4 GB of memory or less that starts in the tier on WebGPU, and off on WebGL2. The preset table shows this default. Ambient occlusion, [contact shadows](shadows.md#contact-shadows), [capsule shadows](post-processing.md#capsule-shadows), screen-space bounce light and screen-space reflections read the prepass's depth.

So they draw the prepass while they run, whatever the preset or the option says. Bounce light runs on High and Ultra on WebGPU and WebGL2, so those presets draw the prepass there.

Each opaque object then has a depth pipeline beside its own, which the first frame and a warm-up build too. The `depthPrepass` option of `createEngine` replaces the preset's choice. Compare the scene's GPU time with `?prepass=on` and `?prepass=off`, and `quality.set({ depthPrepass })` changes it during play.

The preset table's rows that the asset tool reads are plain JavaScript, which tools can import as `@null3d/engine/quality-presets`. They are `depthPrepass`, `aoScale`, `contactShadowSteps`, `bounceRays`, `ssrScale`, `gpuOcclusion` and `memoryMaximumMiB`, with the list of presets. Their `settingValue` gives a row's value on a preset and GPU path. [`assets budget`](../cli/null3d.md#assets-budget) counts a scene's pipelines at a preset with them.

WebGL2 draws the prepass because of Apple GPUs. On them, a depth prepass restores early rejection of hidden pixels in WebGL2, so each pixel is shaded about once. In the S4 benchmark on an iPad, WebGL2 went from 38 to 60 frames per second on Low. On Medium it went from 17 to 37 frames per second.

The images stay the same.

On Android phones that ran S4, WebGL2 kept its frame rate with the prepass, and its CPU time did not change. On WebGPU the GPU removes hidden surfaces itself, so the prepass only adds work. On the same iPad it added about 4 ms per frame to S4 on Medium.

Both GPU paths draw the prepass, and it gives the same image as a frame without it. The opaque pass shades a pixel only where its depth equals the prepass's depth exactly.

<details>
<summary>Technical details: why both passes compute the same depth</summary>

So both passes must compute each vertex's depth to the last bit. On WebGPU, the prepass uses one shader that computes positions only, with the same position code as the engine's materials. A custom material without a `vertexOffset` function keeps that code, so it draws with the same shader. A custom material that moves its vertices, a full shader and a sprite draw with their own vertex shader, and so does a surface with an alpha cutoff. On WebGL2, every object draws with the vertex shader of its own material. A fragment shader that writes nothing completes each such program. On WebGL2, two separate shader programs can compute slightly different depths for one triangle, and a surface would then vanish from the frame.

</details>

One case differs: two opaque surfaces at exactly the same depth. Without the prepass, the surface drawn first shows. With it, both pass the test for equal depth, so the surface drawn last shows. The engine chooses its own draw order, so an exact tie has no defined winner.

The winner may also differ between GPU paths, as WebGL2 draws the prepass by default and WebGPU does not. Give overlapping surfaces, such as decals and ground markings, a depth bias, or move one a little, so one is nearer.

### GPU occlusion culling

With GPU occlusion culling, each camera skips the opaque objects that others hide. It draws the depth of the large opaque objects that showed in its last frame, and builds a depth pyramid from it. Then it draws only the objects that show. [Culling](culling.md#gpu-occlusion-culling-on-webgpu) describes the two phases.

High and Ultra turn it on for desktops. Phones and tablets keep it off on every preset, because several mobile GPU drivers fail at GPU culling ([Culling](culling.md#when-it-is-on)). A check during play turns its passes off while they hide too little or make the GPU's frame longer, so a scene where they do not pay loses almost nothing.

The `gpuOcclusion` option of `createEngine` replaces the preset's choice, and `?occlusion=on` or `?occlusion=off` wins over the option, to compare the scene's GPU time. It is fixed while the engine runs. It runs only on WebGPU, so `quality.settings.gpuOcclusion` is false on WebGL2. It does not run on the direct-draw path, even where the setting reads true ([When it is on](culling.md#when-it-is-on)).

It runs beside the depth prepass, which ambient occlusion, capsule shadows and screen-space bounce light turn on.

## Hard limits on each device

The engine sets these limits. A page can lower the first four, or raise them [on purpose](#raising-a-fixed-limit). It can also change the upload budget and the memory maximum. The material table cannot change. Read them before you plan a scene's memory and its start.

| Limit | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Texture memory | 256 MiB | 512 MiB | 1,024 MiB | None |
| Geometry memory | 128 MiB | 256 MiB | 512 MiB | None |
| Shadow map memory | 16 MiB | 72 MiB | 256 MiB | None |
| Canvas pixels | 2560 x 1440 | 3840 x 2160 | 6016 x 3384 | None |
| Texel bytes that one frame uploads | 2 MiB | 4 MiB | 8 MiB | 16 MiB |
| Engine memory maximum | 1,024 MiB | 1,024 MiB | 1,024 MiB | 1,024 MiB |
| Places in the material table | 1,024 | 1,024 | 1,024 | 1,024 |

Phones start at Low, tablets at Medium and desktops at High. A tablet can name High, and a page can name a preset, though compatibility mode caps it at Medium.

- **The first four.** They are [fixed limits](#fixed-limits): a scene that passes one draws at a lower quality.
- **Texture memory on phones and tablets.** It is at most 1,008 MiB on any preset, Ultra included. That is half the 2,016 MiB at which an iPad Pro's tab closed.
- **Canvas pixels.** The limit counts the pixels of the canvas, whatever its shape. High's holds a 6K display, so High draws at the full resolution of every display up to that size.
- **Upload bytes a frame.** A frame sends at most this many texel bytes to the GPU, so loading many textures does not make one frame slow. A larger texture goes up over several frames. `quality.set({ uploadBytesPerFrame })` changes the budget during play. After the setup and until the scene first settles, a slow frame may send more: as much as frames at 60 a second would have sent in its time, up to 16 MiB. No more than 32 MiB waits for the GPU then, so a GPU that answers late holds the uploads back. A budget that the sketch sets itself holds for every frame.
- **Engine memory maximum.** The engine's WebAssembly memory is 1,024 MiB on every preset, and 1,024 MiB is the supported maximum. The `memory` option of `createEngine` takes up to 4,096 MiB, a measurement on each device. A scene that needs more memory than it has stops with [E1109](../errors/E1109.md).
- **Recovery copies.** On a phone or a tablet the engine keeps a copy of each image and data texture after upload. The texture then draws with its map again after the browser takes the GPU away. The copy costs about the texture's size in engine memory again, and it does not count toward the texture memory budget.
- **Turning copies off.** The `keepTextureCopies` option of `createEngine` turns it off. A texture without a copy draws without its map until the sketch gives it texels again ([When the browser takes the GPU away](../api/textures.md#when-the-browser-takes-the-gpu-away)).
- **Material table.** One engine holds 1,024 materials on both GPU paths and on every device, and no option changes it. A material past it fails with [E1501](../errors/E1501.md). A destroyed material keeps its place while an object, a batch, a mesh's level or the override uses it.

Plan the first view against these limits. [A fast start](../guides/start-time.md#budget-a-start) gives the time that each byte adds to the start.

## Dynamic resolution

```mermaid
flowchart LR
    frames["Frame rates and GPU delay"] --> controller["Render scale controller"]
    controller -- "down 0.05 after 1 s under 95% of the target rate" --> scale["Render scale, from<br/>minRenderScale to maxRenderScale"]
    controller -- "up 0.05 after 5 s with time to spare" --> scale
    scale --> scene["Scene passes draw into a corner<br/>of targets the canvas's size"]
    scene --> final["The final pass scales the corner<br/>up to the whole canvas,<br/>in two steps below it"]
```

The engine can draw the scene at a render scale below the canvas's size. Its final pass then scales the image up to the canvas. The render scale is a part of the canvas's width and height. At 0.5, the scene fills a quarter of the canvas's pixels.

Most of a frame's GPU work grows with the pixels that it fills. So a lower scale keeps the frame rate on a GPU that falls behind, and the image gets softer.

The [frame-budget governor](#the-frame-budget-governor) moves the scale, so by default it moves on phones and tablets only. A desktop draws at `maxRenderScale`, the whole canvas, until a sketch turns the governor on.

While the governor runs, the engine moves the scale between the `minRenderScale` and `maxRenderScale` settings:

- It watches how often frames reach the screen and how often the GPU finishes one. It also watches how long the GPU takes to finish each frame.
- A second of frames is over budget when its frame rate, on average, is under 95% of the target rate. At a target of 60, that is under 57 frames per second. After a second over budget, the scale drops by 0.05. The engine then waits a second, so it judges frames at the new scale.
- After 5 seconds at the target rate on average, with the GPU done with each frame within about one frame, the scale rises by 0.05. The average covers the whole 5 seconds.
- The target is the [target frame rate](#the-target-frame-rate): 60 frames per second, or the display's refresh rate where that is lower, unless the page sets another. The `?fps=` switch caps it at the rate that it holds.
- It takes no step in the first 2 seconds of play, or while textures wait to upload or shaders build. It starts to judge the frames again after a pause.

<details>
<summary>Technical details: how the controller judges frames and trials each step</summary>

The engine's benchmark reports count such a second as a miss too. Each quarter of the second must also run at least 2% slower than the target, so one short stall amid full-rate frames does not count. A second is over budget too when the GPU finishes each frame two frames late or later.

Safari calls a drawing worker from a timer, which slows when the GPU falls behind. There the engine takes the display's rate from the page's frame callbacks. In Safari, some frames wait an extra callback even at the full rate.

The governor's target starts at the display's rate that the engine measured when the sketch's setup returned, and at the full rate at least: a phone slows its display under a still loading screen. After a calibration it starts at the calibration's target, so play starts at the rate that the preset was chosen for, and a faster display raises it at once. A GPU that falls behind slows the frame callbacks, which then read as a slower display. So the target falls to a slower rate only while the GPU finishes each frame within the target's own frame time. Then the display or the browser slowed the frames, as a display that saves power does.

Frames at 57 to 59 frames per second hold the target but have no time to spare, so the scale stays where it is.

A rise is on trial for 30 seconds. If the scale drops back within that time, the next rise to that scale waits twice as long, up to 80 seconds. Each scale keeps its own wait, so a rise to a scale that has not failed still comes after 5 seconds. A phone that heats up can hold a higher scale for a few seconds and then fall behind. So the scale settles below the point where frames fall behind.

A step down is on trial too. The governor takes it back when the first second judged after it runs 10% slower than the frames before it. It also takes it back when no second can be judged within 4 seconds. That level then stays closed for 10 seconds, and the wait doubles with each failed step into it, up to 80 seconds. A step that changes nothing stays, as a step that saves little shows no gain within one second's noise.

A device that draws on the CPU, such as a software GPU in a test browser, keeps the whole canvas after its first failed step below it. There the two-step upscale costs about what the smaller scene saves.

The controller's rules are in [governor.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/governor.ts), and the scale step is in [budget.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/budget.ts).

</details>

The scene's render targets keep the canvas's size at every scale, and the scene draws into their top-left corner. So a new scale makes no GPU object and allocates no memory. The exception is a page whose render scale cannot drop, as on desktops by default and at Ultra. There the engine makes the objects that scale the picture up when the scale can first drop: when a sketch turns the governor on, or sets a lower scale. `engine.measure()` counts the GPU objects that the engine made, in `gpuObjects`.

A sketch reads the scale in `quality.renderScale`, and changes the range with `quality.set`:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ quality, page }) => {
  page.onMessage((type, data) => {
    // A menu fixes the scale, or gives the range back to the engine.
    if (type === 'resolution' && data === 'half') quality.set({ minRenderScale: 0.5, maxRenderScale: 0.5 });
    if (type === 'resolution' && data === 'auto') quality.set({ minRenderScale: 0.5, maxRenderScale: 1 });
  });
  return {
    onUpdate() {
      // quality.renderScale is the scale of the frame being drawn.
    },
  };
});
```

A `minRenderScale` of 1 keeps the whole canvas. [A floor in CSS pixels](#a-floor-in-css-pixels) follows the pixel ratio of each device instead.

Hold mode draws at `maxRenderScale`, so tests draw the same image on every run. Below a scale of 1, the final pass runs in two steps. [The post-processing chain](post-processing.md#below-the-whole-canvass-render-scale) gives both steps, the effect of `sharpen` and the two costs that a lowest scale of 1 avoids.

<details>
<summary>Technical details: the 8-bit GPU paths</summary>

Some GPU paths draw the scene's color in 8 bits: WebGPU's compatibility mode, and WebGL2 devices that cannot draw multisampled float targets. There, with MSAA, a lowest scale below 1 adds the final pass, which copies the image to the canvas. At a lowest scale of 1, the scene's render pass writes straight to the canvas.

</details>

### A floor in CSS pixels

The render scale is a part of the canvas, and the canvas already has fewer pixels where the pixel ratio is capped. The two multiply. A phone at a cap of 1 and a scale of 0.5 draws one device pixel for each two CSS pixels in each direction.

The `minPixelRatio` setting is a floor for the product of the two: the fewest device pixels per CSS pixel that the scene draws at. The engine works out the render scale for it from the canvas's pixel ratio. It does so again when a resize, a zoom or another display changes that ratio:

| Pixel ratio of the canvas | Lowest scale with `minPixelRatio: 1` |
| --- | --- |
| 1 | 1, the whole canvas |
| 1.5 | 0.667 |
| 2 | 0.5 |
| 3 | 0.334 |

```ts
const engine = await createEngine({ canvas, sketch, minPixelRatio: 1 });
```

`quality.set({ minPixelRatio })` changes the floor during play. The higher of this floor and `minRenderScale` holds, up to `maxRenderScale`. The floor also holds in the [lowest quality tier](#the-lowest-quality-tier), whose own floor is lower.

A page that sets no floor gets one only where it caps the pixel ratio below the preset's cap. That page chose fewer pixels already, so its floor is 1, or the cap where the cap is below 1. Every other page gets no floor. `minPixelRatio: 0` takes the default away, and so does a `minRenderScale` that the sketch sets itself.

A floor costs frame rate on a phone that cannot hold the target. There the governor still lowers the sketch's budgets, the shadows and the effects, but it takes no more pixels away. Where the floor is the whole canvas, the governor does not enter the lowest quality tier at all.

Two starts ignore the floor, because the next step down is a game that ends. They are a start after two crashes of the tab, and a start after a [lost GPU](../guides/loading-screens.md#when-the-gpu-goes-away). The floor holds again once the governor leaves the tier.

### Thin geometry at a low render scale

Stair treads, roof edges, railings, fence pickets and wires are often about a pixel wide on a phone. At a low render scale they become thinner than a pixel of the scene. A pixel then takes a line's color or misses it, so the line breaks into dashes and stripes. The breaks crawl along the line while the camera moves.

![The same fences and power wires three times. At a third of the scale, the wires are dots and the wire fence is broken bars. At the whole canvas with FXAA, the wires are dashes. With MSAA they are whole.](../images/concepts/quality-presets/thin-geometry.webp)

One view at one device pixel per CSS pixel: a third of the render scale with FXAA, the whole canvas with FXAA, and the whole canvas with MSAA.

Two settings prevent it:

- **`minPixelRatio: 1`** keeps enough pixels for a line that is one CSS pixel wide. Without it, no anti-aliasing brings the line back.
- **`antialias: 'msaa'`** takes 4 samples for each pixel, so a line thinner than a pixel still covers some of them. FXAA has one sample. It smooths an edge that the picture holds, and it cannot find a line that the sample missed. Every preset below Ultra draws with FXAA, so the page must ask for MSAA ([Anti-aliasing](#anti-aliasing)).

A line can also be a part of a texture, such as the boards of a far fence. Its mipmaps then blend it away smoothly at every scale. A [level of detail](lod.md) that leaves out the thinnest parts at a distance does the same for meshes.

`?min-ratio=1`, `?aa=msaa` and `?tier=lowest` try these settings on a phone without a code change ([Common switches](../guides/testing.md#common-switches)). On the page, [`engine.quality`](../api/engine.md#what-the-engine-reports) says what the frames draw with.

## The frame-budget governor

The governor lowers the quality during play when frames take too long, and raises it again when they have time to spare. Its default follows the kind of device, whatever preset runs:

| Device | Governor | When the device falls behind during play |
| --- | --- | --- |
| Phone, tablet | On | The quality drops step by step, and the frame rate holds |
| Desktop | Off | The picture stays the same, and the frame rate drops |

Phones and tablets slow down as they heat up, long after the [calibration](#the-calibration) has ended, so they need a guard during play. Low also has no lighter preset to fall to. On a desktop, the calibration settles the preset at the first run. After that, a computer that gets busy for a moment drops some frames, and the player never sees the graphics get worse.

A sketch changes the default with one line in its setup:

```ts
// Guard the frame rate on every device, and let the quality drop when the device falls behind.
quality.set({ governor: true });
```

`quality.set({ governor: false })` turns the governor off on phones and tablets too. Keep it on there, unless you have tested the page on a warm phone for 10 minutes. The choice holds while the calibration changes the preset.

`quality.setPreset` gives the governor the device's default again. If your page lets the player switch presets, set the governor again after each switch:

```ts
quality.onChange(() => {
  // The test stops the handler from calling itself again and again.
  if (!quality.settings.governor) quality.set({ governor: true });
});
```

```mermaid
flowchart LR
    over["1 s over budget"] --> budgets["Sketch budgets: 0.25 lower, and<br/>render scale: 0.05 lower, in turn,<br/>down to minRenderScale"]
    budgets -- "still over budget" --> detail["Detail, shadow and effect steps,<br/>in the order below"]
    detail -- "still over budget" --> effects["Then bloom, ambient occlusion,<br/>reflections, contact shadows,<br/>far animation and fog, one step each"]
    room["5 s with time to spare"] --> back["One step back up,<br/>in the reverse order"]
```

Dynamic resolution is the first part of the frame-budget governor ([governor.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/governor.ts)). A sketch can register budgets for its own systems with `quality.setBudget`. Then a step of their scale comes before each step of the render scale, and their remaining steps come once the render scale is at `minRenderScale`. [Quality API](../api/quality.md#budgets-for-the-sketchs-own-systems) gives the rule.

Where the [calibration](#the-calibration) missed the target and the GPU's work took longer than the target's frame, play starts at the lower render scale that this work asks for. The figure comes from the GPU timer. Where the timer gave none, the time of a frame stands in, but only when the GPU's work is clearly longer than the processor's. Once the render scale has held for 10 seconds of play, the engine stores it with the calibration's result. The next visit starts at the higher of the two scales, so one visit on a hot device does not blur the later ones. Where the measurement cannot tell that the GPU holds the frames, play starts at the whole scale.

The scale can stop at `minRenderScale` while frames still take too long. The governor then lowers the detail, the live shadow settings and the effects' settings, one step at a time:

1. The `lodThreshold` of the [levels of detail](lod.md) doubles, twice at most. The shadow maps' threshold doubles with it. Coarser levels then draw nearer the camera, and small objects hide nearer it. A level's error stays under the threshold, so two pixels look much as one does, while far objects lose most of their vertices. This step happens only while a mesh has levels. It leaves the thinning of [leaf cards](lod.md#leaf-cards) alone, so it never thins every plant's cards at once. `quality.set({ governorLevels: false })` skips it and keeps every model's level where its distance puts it.
2. The far shadow cascades draw half as often, for example every 4th frame instead of every 2nd, and at most every 8th frame. This step needs a directional light with two cascades or more, and the `followMovingCasters` setting on ([Update rates](shadows.md#update-rates)).
3. The shadow filter blends 3 x 3 texels instead of 5 x 5.
4. Bloom's chain halves its base, once, while the base has more than 64 texels on the canvas's shorter side. Each level draws into a corner of half its target, so the chain loses its finest level. The glow keeps its size, with a softer core, and no target is made. This step happens only while bloom is on.
5. Ambient occlusion draws at a quarter of the render size instead of half. This step happens only while ambient occlusion draws at half the size.
6. Ambient occlusion draws nothing, which removes its passes. The depth prepass stays while capsule shadows or screen-space bounce light draws. This step happens only while ambient occlusion draws, and only after the steps above. A device that holds its frame rate never reaches it.
7. Screen-space reflections trace at a quarter of the render size instead of half. This step happens only while reflections trace at half the size.
8. Contact shadows take 4 steps per ray. This step happens only while the directional light casts shadows and `contactShadowSteps` is above 4.
9. Far characters update their poses half as often, up to every 4th frame. Each step doubles the interval, so the step happens only while the `farAnimationInterval` setting is below 4. A sketch reads `quality.governor.farAnimationInterval` to give it to its far characters ([Animation](../api/animation.md#crowds)).
10. The volumetric fog draws half the slices of its grid, into the same textures, so its rays turn a little coarser along the view and no texture is made. This step happens only while the volumetric fog draws.

Each step follows the rules of dynamic resolution. Frames must stay over budget for a second before a step down, and keep time to spare for 5 seconds before a step up. A wait follows each step, and no step happens early in play, after a pause, or during uploads.

The governor raises the settings in the reverse order, so the render scale comes back last. The far cascades' step needs a directional light that casts shadows, and the filter's step needs any light that casts shadows. A lower render scale picks coarser levels of detail too, as the render height counts in each level's error in pixels. It never changes the preset, nor a setting that is fixed while the preset runs, such as the shadow map's size.

The governor responds to heat as it does to any slow frames: after a second over budget, it lowers the next setting. The target is the [target frame rate](#the-target-frame-rate): by default 60 frames per second, or the display's refresh rate where that is lower. When the browser lowers the rate of its frames to save battery, the rate that the engine measures falls.

The target falls with it, as long as the GPU keeps up with the frames.

`quality.governor` reports what the governor lowered, and the `quality.onChange` handlers run after each shadow step. So a sketch can lighten its own work at the same time: [Quality API](../api/quality.md#the-frame-budget-governor) shows how. With the governor off, the scene draws at `maxRenderScale`, every budget runs at full scale, and the shadow settings apply as set, as a benchmark or a recorded video needs.

Hold mode has no governor.

### The lowest quality tier

Some devices reach the lowest render scale and still miss the target. Below the four presets sits a lowest tier for the phones, tablets and other devices that cannot hold the target at their preset's floor. The governor enters it when the render scale has held at its floor for 5 seconds and frames still miss the target, and only where that floor is below the whole render size. Where the frames take four times their budget or longer, and the smaller picture could not make up for that, the governor does not wait: it takes the scale to its floor and enters the tier within a few seconds. So a desktop reaches the tier during play only when the sketch turns the governor on. A preset whose floor is the whole canvas, such as Ultra, never enters the tier: its drop to a third would be a cliff that a transient miss can trigger, and the picture would change while the preset name stayed the same.

The tier cuts the render scale's floor to one third of the canvas's width and height, on phones too. At a pixel ratio of 1.5, the scene then has half a device pixel per CSS pixel, and [thin geometry breaks up](#thin-geometry-at-a-low-render-scale). A [`minPixelRatio`](#a-floor-in-css-pixels) stops the scale earlier.

The tier also turns bloom off, draws reflection passes at a quarter of the render size and draws coarser detail: mesh levels take their coarser forms nearer the camera, leaf cards thin at a larger angle, and shadow casters draw coarser. It sets `lodThreshold` to 16, `cardThinning` to 64 and `lodShadowThreshold` to 16. A mesh with levels whose bounds cover fewer pixels than the threshold draws nothing, so small things show only nearer. WebGL2 draws no depth prepass in the tier, unless capsule shadows need one.

The sun's cast shadows stay on, because switching them off and on with the tier read as a flash in the picture. They get cheaper instead. Each pixel reads the shadow map once, with a `shadowFilter` of 1. Far cascades draw every 8th frame, also while something moves in them, so a far shadow can trail its object for a moment. A [hero shadow](shadows.md#a-hero-shadow) falls back to the cascades' own map.

The engine applies the bloom cut to its own drawing. Bloom stays off even when `post.set` turns it on, and the sketch's `quality.onChange` handler hears of it.

The water add-on and the showcase scenes lighten their own work in the tier. The water add-on draws a lighter surface: the waves, the foam round stones, a single-tap mirror, the caustics and the soft shore, without the mirror's gather, the white-water strands and bubble lace, the bent view of the bed, the rain rings or the wind's crests. It reads no state grid: a grid that the water owns is not made while the tier draws, and a shared grid keeps stepping for its page while the surface reads none of it. The Creek clears its air, with no fog, no lit shafts and no haze on far things, draws hard sun shadow edges, hides its litter decals and draws no baked light probe grid. A Creek page that starts in the tier also builds its ground, cliff walls, creek sheet, lip ledges and rocks at a coarser mesh, stands half its ground cover and every other tree of each kind, and draws the sky alone into the water's mirror, so no scene object reflects. The Island also clears its haze on far things, draws the analytic sky in place of the physical one, turns off its cloud shade and its baked light probe grid, draws its far shadow cascades every eighth frame, stops its far sun shadows, draws no local exposure passes and keeps Low's own anisotropic filtering. Its sea reads no state grid: an owned grid does not step in the tier and is made when the tier ends, and a shared one keeps stepping with the sea's reads left out. The tier stands a quarter of the Island's planting (its trees, shrubs, undergrowth, turf, weeds, crops, flowers and vines); a page that starts in the tier hands its trees over to their cards twice as near, gives its sea half the surface segments and draws the sky alone into the sea's mirror, so no scene object reflects, lets its cliff tiles take their coarse level from nearer, leaves out the loose stones on the dry walls' tops, leaves out the town's small props (its coast and rubble stones, rocks, boats, parasols and loungers) and objects (the cafes' tables and chairs, pots, flowers, lamp posts and doorstep plants), draws its ground with the terrain add-on's coarse material, which reads each layer's color alone with no hidden repeat, variation patches or relief maps. Most cuts come back when the tier ends and apply when the tier enters during play; the Island's terrain shore band, far height map and coarse ground material, and its town's small props and objects left out, the Creek's plain ground and rock materials, the Island's plain town, cliff, lawn, object and coast-stone materials, the plain plants without their bark, normal and occlusion maps, translucency or thickening, the plain grass without the light through its tips, the Island's omitted people and vehicles on a live page (held pictures and `?grown` keep them) and its pools that keep their flat quads instead of a water body are set only when the page starts in the tier. A tier start also loads fewer files: the Creek loads neither its scan arrays nor its ground picture, and the Island loads none of its town scan arrays or ground picture, draws its coast stones without the waterline mask and leaves out the cut-out leaf cards of its potted plants. The plain builds of the plants and the grass belong to the shared helpers of `examples/lib/sway.ts` and the grass add-on, so every page that uses them draws them at a tier start. In the tier the Island loads its trees and town before its first frame on either GPU path. The four presets keep their look.

<details>
<summary>Technical details: the measurements behind the tier</summary>

On a Galaxy Tab S8, the four cuts took a scene from 4.5 to 5.3 frames a second to 18.4 on WebGPU, and from 9.0 to 24.9 on WebGL2. A Galaxy Tab A9 Plus lost its graphics process at Low. The measured cuts that the tier leaves out are plants, the creek, the cloud sea, particles, the falls and the fog, because each loses more of the look than it gains in frame rate.

</details>

The tier changes live settings that a sketch can read. These are `minRenderScale`, `bloom`, `reflectionScale`, `shadowFilter`, `farCascadeInterval`, `followMovingCasters`, `lodThreshold`, `cardThinning`, `lodShadowThreshold` and `depthPrepass` where the GPU path draws it. The four presets keep their values, so no other look changes. `quality.governor.lowest` reports whether the tier applies.

A `minRenderScale` that the sketch sets itself wins over the tier's floor and cap. The scale stays at or above it in the tier and after it, and the tier keeps its other cuts.

<details>
<summary>Technical details: how the tier enters and leaves</summary>

The entry goes on trial as a step down does. Frames that come clearly slower after it take the tier back, and close it for a wait that doubles with each failed entry. The governor leaves the tier when the frames keep time to spare for as long as a step up waits. That is 5 seconds at first, and longer after failed step ups. It then waits 5 seconds before the tier can enter again, so a device cannot flap.

</details>

A lost GPU can start the tier too, on every device. The engine then begins again in the tier when the pictures before the loss had held for less than a minute, or when the losses repeat. It goes below a fixed preset and below `lowestTier: false`, because the other way is the end of the game. It leaves the tier as described above, and stores nothing. [When the GPU goes away](../guides/loading-screens.md#when-the-gpu-goes-away) has the rules.

A stored calibration can start it as well. When the calibration ended at Low, and Low ran under a quarter of its target there, the next start that runs this result begins in the tier. A [tablet with 4 GB of memory](#how-the-engine-chooses-a-preset) or less begins there at Low until it has a result.

`?tier=lowest` starts a page in the tier, for tests, devices and a known weak class. A page that starts in the tier also caps the render scale at one third, or at the scale of its `minPixelRatio`, so it draws at that scale from the first frame. On a tablet with 4 GB of memory or less, whose canvas is smaller, the scale starts at a half, and the governor takes it to a third when the frames still miss by far. Such a start also draws the [depth prepass](#the-depth-prepass) on WebGPU. The governor then runs on every device, because only the governor can leave the tier. The governor stays the default path to the tier.

A sketch whose own thread limits its frames keeps the tier out. Its smaller render cannot make the sketch work cheaper, so the picture only loses detail. `defineSketch(setup, { lowestTier: false })` sets that. A small tablet then starts such a sketch at Low's whole render scale, so check that its first frame there takes well under two seconds. The [Sea of cloud example](https://github.com/null3d-engine/null3d/tree/main/examples/sea-of-cloud) opts out this way.

A lost GPU can start the tier too. A GPU that went away before its picture held for a minute may not be able to draw the scene at its level, and one such loss is enough. The third loss within ten minutes counts too, however long the pictures held. The engine then starts the new device in the tier, also below a preset or a `minRenderScale` that the page or the sketch fixed, and with `lowestTier: false`. It says so in the console, and it changes no stored choice. The governor may raise the level again when the frames have time to spare. If the GPU goes away again within a minute after that, the tier stays until the next start of the page. [When the GPU goes away](../guides/loading-screens.md#when-the-gpu-goes-away) says what the page hears. `?tier=off` keeps the tier out here too.

### Settings of an add-on's feature

An add-on's feature declares its own settings in the same form as the engine's table: a value on each preset, an optional WebGL2 column, and the values it takes. The feature's budget joins the sketch's budgets. A step of the budgets' scale then lowers the feature's share of full quality with the sketch's own systems.

A setting that names a `governor` follows that share: a count shrinks with it, and an interval doubles with each step. The stats overlay shows the feature's values and its budget beside the engine's figures. [Add-on feature descriptions](../api/features.md#preset-settings-and-the-frame-budget-governor) shows how a feature declares them.

## Related pages

- [The AAA look](../guides/aaa-look.md): the techniques to turn on, which the presets then scale.
- [Quality API](../api/quality.md): `ctx.quality`, its settings, `setPreset` and its errors.
- [Loading screens and warm-up](../guides/loading-screens.md): the calibration during loading, and a preset change behind a loading screen.
- [Phones and tablets](../guides/phones.md): pixel ratios, memory and testing on real devices.
- [GPU tiers and backends](backends.md): how the engine picks the GPU path.
- [Page API: createEngine](../api/engine.md): the `preset`, `maxPixelRatio`, `minPixelRatio` and `memory` options, `engine.mode` and `engine.quality`.
- [The Skyway showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway): a demo that runs each preset on a real scene.
