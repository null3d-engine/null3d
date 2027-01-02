---
id: api/features
title: Add-on feature descriptions
summary: "One description for an add-on's render work: the frame point, the reads and writes, the callbacks, the outputs with neutral defaults, the lighting slots, the order band and the view mask."
---

# Add-on feature descriptions

A feature description is one object that describes an add-on's part of a frame. It names the point where the feature records and the scene resources that it reads and writes. It also names the textures that it publishes, the lighting slot that it provides, and the callbacks that keep it in step with the engine.

Every add-on hook that records frame work uses this one shape. An add-on learns one API, and the engine documents and versions one shape.

<details>
<summary>Technical details: Add-on feature descriptions at a glance</summary>

```mermaid
flowchart LR
    description["defineFeature<br/>frame point, reads, writes"] --> registry["FeatureRegistry<br/>one owner for each name"]
    registry --> outputs[("published outputs<br/>a neutral value for readers")]
    registry --> slots["lighting slots<br/>one provider each"]
    registry --> adapters["the five adapters<br/>draw, instance, effect,<br/>compute, sky layer"]
    adapters --> frame["The frame's draw list"]
    adapters --> chain["The chain of custom effects"]
    registry --> host["FeatureHost<br/>preset values, budget, figures"]
    host --> overlay["The stats overlay<br/>one row for each feature"]
```

</details>

The kinds table gives the call that each kind of description becomes.

| Kind | Frame point | Call | Page |
| --- | --- | --- | --- |
| Draw | The description's frame point | `scene.addFeatureDraw` | [Add-on draws](feature-draws.md) |
| Instance draw | `'opaque'` | `scene.addComputeInstances` | [Instanced draws](feature-instances.md) |
| Full-screen effect | `'resolve'` | `post.addFeatureEffect` | [Add-on effects](feature-effects.md) |
| Compute pass | The description's frame point | `render.addPass({ kind: 'compute' })` | [Compute passes](render.md#compute-passes) |
| Sky layer | `'background'` | `scene.setSkyLayer` | [Sky layers](environment.md#sky-layers) |

## Writing a description

`defineFeature` checks a description and fills its defaults. `FeatureRegistry.add` registers it and checks the rules that one feature alone cannot check.

```ts
import { defineFeature, FeatureRegistry } from '@null3d/engine';

const registry = new FeatureRegistry();

const lensFlare = registry.add(
  defineFeature({
    name: 'lens-flare',
    frame: 'resolve',
    kind: 'fullscreen',
    band: 'after',
    reads: ['sceneColor', 'sceneDepth'],
    writes: ['sceneColor'],
    outputs: { flare: { default: 'transparent' } },
    views: ['main'],
    ready: () => true,
    quality: (preset, settings) => {
      // Map the engine's quality onto the feature's own settings.
    },
    resize: (size) => {
      // The render size changed. Make targets of the new size.
    },
    reset: (reason) => {
      // Drop history that the reason makes stale.
    },
    destroy: () => {
      // Free the feature's own objects.
    },
  }),
);
```

A description is data, apart from its callbacks. The engine can send the declarations to the thread that records the frame. The callbacks run on the sketch's thread, where the add-on's code runs.

The engine's [features.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/features.ts) holds the checks and the registry, and [feature-host.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/feature-host.ts) resolves a feature's settings, budget and figures.

## The fields

| Field | Meaning | Default |
| --- | --- | --- |
| `name` | The feature's name, from 1 to 64 characters without a line break. | Required |
| `frame` | The point in the frame where the feature records, from the list below. Leave it out for a feature that publishes data and records no frame work. | None |
| `kind` | How the feature records: `'draw'`, `'compute'` or `'fullscreen'`. | Required with a frame |
| `band` | Where the feature runs against the engine's own work: `'before'`, `'normal'` or `'after'`. | `'normal'` |
| `order` | The feature's place inside its band. A lower number runs first. | The band's first place |
| `reads` | The scene resources that the feature reads. An adapter refuses a read that it does not bind, as [Scene resources](#scene-resources) says. | None |
| `writes` | The scene resources that the feature writes. Only a full-screen effect binds one, of `'sceneColor'`. The other adapters refuse a write with E1223, as [Scene resources](#scene-resources) says. | None |
| `outputs` | The textures that the feature publishes, by name, each with a neutral default. A compute pass publishes its one output as a texture that materials, effects and passes read through `textures.fromPass`. | None |
| `provides` | The lighting slots that the feature claims. The registry keeps one owner for each slot, and no part of the engine reads the owner. | None |
| `debugViews` | The debug views that the feature adds, each with a name and a `set` callback. See [Debug drawing and views](debug.md#views-from-add-ons). | None |
| `views` | The views that the feature records in, as its view mask. | `['main']` |
| `ready` | Called when the engine needs to know whether the feature draws. `false` means no cost for the adapters that ask it, the full-screen and instance adapters. | Always ready |
| `settings` | The feature's own settings, by name, each with a value on every preset and the values it takes. | None |
| `budget` | The feature's time budget in each frame, on every preset. | None |
| `gpu` | The render passes that carry the feature's frame work, whose GPU time the overlay shows as its own. | None |
| `memory` | Returns the GPU bytes that the feature's own objects hold. | None |
| `quality` | A callback that maps the engine's preset and settings onto the feature's own. See [Callbacks](#callbacks). | None |
| `resize` | A callback that makes targets of a new size. See [Callbacks](#callbacks). | None |
| `reset` | A callback that drops history that the reason makes stale. See [Callbacks](#callbacks). | None |
| `destroy` | A callback that frees the feature's own objects. See [Callbacks](#callbacks). | None |

A feature with no `frame` records no frame work. It gives no `kind`, `reads`, `writes` or `views`. It can still publish outputs, provide a lighting slot, add debug views and receive the callbacks.

## Frame points

| Frame point | What runs there | Kinds |
| --- | --- | --- |
| `'shadow'` | The shadow passes, from a light's view. | `'draw'` |
| `'background'` | The background, before the opaque objects. A sky or atmosphere records here. | `'draw'`, `'compute'`, `'fullscreen'` |
| `'opaque'` | The pass that shades the opaque objects. | `'draw'`, `'compute'`, `'fullscreen'` |
| `'transparent'` | The pass that draws the blended objects. | `'draw'`, `'compute'`, `'fullscreen'` |
| `'resolve'` | The scene color as the camera's passes leave it, before the tone curve. Effects such as blur and bloom record here. A blended draw here lands over the camera's other blended objects, at one sample per pixel ([feature draws](feature-draws.md)). | `'draw'`, `'compute'`, `'fullscreen'` |
| `'post'` | The display image, after the tone curve. The engine's own steps record here. A sketch draws over the finished picture with an [overlay](overlays.md). | `'compute'`, `'fullscreen'` |

A `'compute'` feature publishes its results as outputs. It writes no scene resource.

## Order bands

The band places a feature against the engine's own work at its frame point. The order places it against other features in the same band.

| Band | Range of `order` | Meaning |
| --- | --- | --- |
| `'before'` | -1,048,576 to -1 | Runs before the engine's own work at the point. |
| `'normal'` | 0 to 1,048,575 | Runs with the engine's own work. |
| `'after'` | 1,048,576 to 2,097,151 | Runs after the engine's own work at the point. |

A feature without an `order` takes the first place of its band, which is 0 for `'normal'`.

## Scene resources

A description names the scene resources that a feature reads and writes in `reads` and `writes`. Only the full-screen effect binds one of either. Every adapter refuses a read or a write that it does not bind with E1223. The add-on then learns of the missing binding when it places the feature.

| Resource | Contents | The adapter that binds a read of it |
| --- | --- | --- |
| `'sceneColor'` | The scene's color, before the tone curve. | The full-screen effect |
| `'sceneDepth'` | The scene's depth. | The full-screen effect, when its WGSL reads the depth |
| `'normals'` | The scene's surface normals. No pass makes them. | None |
| `'motionVectors'` | How far each pixel's surface moved since the last frame. | None |
| `'history'` | The image of an earlier frame, which a temporal effect keeps. | None |
| `'shadowAtlas'` | The sun's cascades and the point and spot lights' shadow tiles. | None |

Only a full-screen effect binds a write. It writes `'sceneColor'`, because its pass returns the scene's new color. Every other adapter refuses a write with E1223, and its description leaves `writes` out. A compute pass publishes its result as an output texture in `outputs`, which is not a scene resource.

The draw, instance, compute and sky-layer adapters bind no read, so their descriptions leave `reads` out:

- A blended draw reads the opaque scene's depth through its material's `sceneInputs: ['sceneDepth']` ([Add-on draws](feature-draws.md#the-payload)).
- A compute pass reads the textures of its `textures` option ([Compute passes](render.md#compute-passes)).
- A sky layer's function reads its own input, `SkyLayerInput`.

The render graph orders a sketch's own passes from their reads and writes ([Render graph](../concepts/render-graph.md)). A feature description places its feature by its frame point, band and order, and its adapter binds or refuses the scene resources that it names.

The first four are the scene inputs (`SceneInput`). `FeatureResource` adds `'history'` and `'shadowAtlas'` to them. Of the scene inputs, a custom material declares only `'sceneDepth'` ([Materials](materials.md#the-scene-behind-a-surface)).

The motion pass runs only while one of the engine's own readers wants the motion vectors.

## Published outputs

An output is a texture that a feature publishes to materials, effects and passes, by name. Every output declares a neutral default:

- `'black'`: zeros in every channel.
- `'white'`: ones in every channel.
- `'transparent'`: zeros in every channel, alpha included.

A reader shows the neutral value while the feature is absent, switched off or not ready. A missing feature then breaks nothing downstream. Output names are unique across the engine's features.

No adapter binds a registered output to a texture. The compute pass publishes the texture that its description names, and a material reads it through `textures.fromPass`. The declared neutral default is checked and kept.

## Lighting slots

A feature can provide one or more lighting slots: `'shadow'`, `'ambient'`, `'sky'`, `'ao'`, `'reflection'` or `'fog'`. One feature provides each slot. A second provider throws, because the scene would then have two answers for one kind of light. No part of the engine reads a slot's provider: the rule keeps one owner for each slot.

## Views

The view mask chooses the views that the feature records in:

- `'main'`: the camera's view, which draws the canvas.
- `'scenePass'`: a scene pass's view, which draws into a texture.
- `'reflection'`: a reflection pass's view, which draws the mirrored scene.

The default is `['main']`.

## Namespaces

An add-on claims a namespace as its module loads, beside `checkAddonVersion`. The namespace gives it a name, a package, a shader library, an error-code range and quality keys. The engine's names and the other add-ons' names stay with their owners, so two add-ons cannot give one name two meanings.

```ts
import { declareAddonNamespace } from '@null3d/engine';

export const NAMESPACE = declareAddonNamespace({
  name: 'acme_water',            // The add-on's name in errors.
  package: '@acme/water',        // The package that owns the add-on. A reload gives the same value.
  shaderLibrary: 'acme_water',   // The library name that the engine reserves for the add-on. It defaults to name.
  errorCodes: [3100, 3199],      // The codes of the add-on's own errors.
  qualityKeys: [],               // Keys that it adds to the quality settings that a sketch reads.
  pluginInterface: { min: 1, max: 1 }, // The plugin interface versions it was built for. An engine add-on leaves this out.
});
```

The name and the package follow these rules:

- A name takes 1 to 32 lowercase letters, digits or underscore characters, and it starts with a letter.
- The package takes 1 to 128 characters with no spaces.
- The engine reserves `null3d` for both the name and the shader library.
- The engine's own error codes lie below 2000. An add-on's range therefore lies from 2000 to 9999, and two add-ons' ranges do not overlap. The engine's add-ons hold 2100 to 2699. Splats have 2100 to 2199, water 2200 to 2299 and wind 2400 to 2499. Sound has 2500 to 2599 and cloth 2600 to 2699.
- A quality key must not be a key of the engine's [quality table](../concepts/quality-presets.md#the-settings-of-each-preset) or another add-on's.

`FeatureHost` takes the namespace. A feature that the host registers exports its name, its outputs and its lighting slots to the whole thread. A second add-on that registers one of them is refused. The host's budgets carry the add-on's name and the host's own id, so two add-ons and two hosts of one add-on keep their budgets apart. A host refuses a namespace that the thread's registry does not hold.

Each refusal is an [E1225](../errors/E1225.md) that names both owners. A page and its sketches have one thread each, and the add-ons of one thread share one registry. A module that loads again, as a development reload does, gets the same namespace when it declares the same names under the same package. A second add-on that takes the name is refused, even when its other fields match, and the error names both packages.

The shader library name belongs to the add-on, so no other add-on can take it. The shader build resolves the engine's own library under `null3d::`, and an add-on's WGSL imports that library as any other shader does.

An add-on from another developer also declares the range of plugin interfaces that it was built for. A page whose engine lies outside the range stops with [E1433](../errors/E1433.md), which names the add-on and both versions. An add-on that ships with the engine leaves the range out and keeps its exact version pin through `checkAddonVersion`.

## Preset settings and the frame-budget governor

A feature declares its own settings with a value on each preset, in the form of the engine's own [quality table](../concepts/quality-presets.md#the-settings-of-each-preset). The engine's [feature-host.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/feature-host.ts) resolves them for the preset in use. The frame-budget governor's steps reach them too.

```ts
import { defineFeature, FeatureHost } from '@null3d/engine';

const features = new FeatureHost({
  quality,                        // ctx.quality
  tier: engine.capabilities.tier, // ctx.engine.capabilities.tier
  page,                           // ctx.page, for the stats overlay
  namespace: NAMESPACE,           // the add-on's namespace, from declareAddonNamespace()
});

const splats = features.add(
  defineFeature({
    name: 'splats',
    frame: 'transparent',
    kind: 'draw',
    settings: {
      budgetSplats: {
        presets: [250_000, 500_000, 1_000_000, 2_000_000],
        values: { min: 0, max: 4_000_000, whole: true },
        governor: 'scale',
      },
    },
    budget: { presets: [2, 4, 8, 12], min: 0 },
    memory: () => 12 * 1024 * 1024,
    quality: (preset, settings, own) => {
      // own.settings.budgetSplats, own.budgetScale and own.budgetMs hold this feature's values.
    },
  }),
);
```

A setting's row holds four values, from Low to Ultra. It can also hold a `webgl2` row for the presets where WebGL2 differs. `values` says which values the row takes: `'flag'` for true or false, a list of choices, or a range `{ min, max, whole }`. The engine checks every preset value against it.

`governor` says what each of the governor's budget steps does to the setting:

| `governor` | What a step does | Use it for |
| --- | --- | --- |
| `'none'` (the default) | Nothing. The preset's value stays. | A setting that a step does not reach |
| `'scale'` | Takes the budget's share of the value, rounded where the values are whole numbers | A count that costs its number, such as a splat budget |
| `'double'` | Doubles the value for each step taken, up to the range's highest value | An interval whose work happens less often, such as a reflection cadence |

A setting with a `governor` needs the feature's `budget`. Its steps happen only while the quality governor runs, by default on phones and tablets. The budget's scale is what the steps move. The steps follow the sketch's other budgets: each step of the budgets' scale comes before a step of the render scale. Each step lowers the share by a quarter. `min` stops the scale above 0, so the feature always keeps its share of work.

The `quality` callback runs once when the feature is added, and again whenever the preset, the GPU path's column or the budget's share changes its values. The feature reads its values in each frame from its handle: `splats.settings.budgetSplats`, `splats.budgetScale` and `splats.budgetMs`. The handle keeps the same objects, so a value read in a frame allocates nothing.

On a start that calibrates its preset, the callback also runs during the load. It hears the values of each other preset that the calibration can try: the lighter ones, for a step down, and the heavier ones up to the calibration's ceiling. The frames that follow draw nothing and build the shaders that those values need. So the calibration's switch to that preset finds them built.

During those frames, `preset` names that preset, and the budget stays that of the preset that runs. When the frames end, the callback hears the values of the preset that runs again. These frames run no update. So a feature whose value adds, removes or resizes a pass makes that pass when the callback asks, between frames, such as in a microtask.

A pass that only the add-on's update makes builds its shader at the switch instead. The wind add-on makes its grid pass from the callback. The callback also hears each preset that the calibration tries, even before play.

`features.destroy()` stops the link: it removes the features' budgets and the handler that follows the quality.

## Stats

The stats overlay shows a row for each feature in its Steps tab. The row's first line names the feature and shows its GPU time beside that name, such as `water` and `gpu 0.42 ms`. Its second line holds the feature's settings, its budget and the memory that it reports, such as `reflectionEvery 1 · budget 1.7 of 1.7 ms · memory 0.6 MiB`. A feature that reports none of them shows no second line.

A feature has one GPU timing scope. Its `gpu` option names the render passes that carry its work, and the overlay shows their GPU time added up as the feature's own. A pass comes from `render.addPass`, such as the reflection pass that draws a mirrored scene:

```ts
const mirror = render.addPass({ kind: 'reflection', writes: 'water', plane: { point: [0, 0, 0] } });

features.add(
  defineFeature({
    name: 'water',
    gpu: { passes: [mirror] },
    // settings, budget and the quality callback
  }),
);
```

A feature whose work records inside a pass of the engine's own, such as a draw among the transparent objects, names no scope, and its row reads `gpu not measured`. On WebGL2 the engine times the whole frame alone, so no feature has a figure there.

<details>
<summary>Technical details: how the engine samples GPU time</summary>

The engine times one frame in eleven and each pass of it one by one, up to sixty-four passes. A pass's figure is the time it adds to the frame, where a tile GPU overlaps its passes. Any passes after those share one figure, named `later passes`, which no scope names. A feature therefore never reads another step's time. A pass that draws in some frames only keeps the figure of the window that last timed it, so its row does not blank between them.

</details>

The overlay also lists the GPU time of each step of the frame that the GPU timed, under `GPU steps` in the same tab. A step is one of the engine's own passes, by its name, or a sketch's pass, by the feature that declares it.

The engine's [feature-host.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/feature-host.ts) holds `FeatureStats`, the same figures that `FeatureHost.stats` gives to the sketch, for tests and logs. The host sends them to the page, which the overlay reads, whenever one changes. The sketch's copy of a feature's `gpuMs` stays null, because the page is what reads the frame's GPU timings. Each host sends its own list. Two add-ons, or two hosts of one add-on, show side by side, and a host that stops keeps the others' rows.

A feature's `memory` callback runs when the engine reads the figures, which happens when the quality changes. Call `handle.refresh()` after the feature's objects change outside those moments. One example is a batch that takes its row count once the link has resolved the preset's value. The call reads the figures afresh and sends them; it allocates, so call it between frames.

## Callbacks

| Callback | What it gets | Who calls it, and when |
| --- | --- | --- |
| `ready` | Nothing | The full-screen adapter, when it places a feature and on each quality change, and `effect.refresh()` when the add-on calls it. The instance adapter asks it once each frame. The draw, compute and sky-layer adapters do not ask it. `false` means no cost for the adapters that ask it. |
| `quality` | The preset, the engine's settings, and the feature's resolved settings and budget share | `FeatureHost`, when the preset or its settings change. It runs once when the feature is added too. |
| `resize` | The render size in device pixels | Nothing in the engine. An add-on that keeps targets keeps its own size. |
| `reset` | `'resize'`, `'camera'` or `'exposure'` | Nothing in the engine. An add-on that keeps history keeps its own reset state. |
| `destroy` | Nothing | The full-screen adapter's handle, when the add-on destroys it. Otherwise the owner of the feature calls it. |

## Adapters

Adapters turn a checked description into work in the frame. Five exist:

- **Draws:** [`scene.addFeatureDraw(description, options)`](feature-draws.md) draws the add-on's WGSL over its own vertices, with its uniforms, at the description's frame point. The band and order place a blended draw among the transparent pass's objects. The adapter places the main view alone and binds no read or write.
- **Instance draws:** [`scene.addComputeInstances(description, options)`](feature-instances.md) draws a capacity of instances from the add-on's own buffer. The count comes from the GPU on WebGPU, and from the sketch on WebGL2. The adapter places the main view alone, at the opaque point, and binds no read or write.
- **Full-screen effects:** [`post.addFeatureEffect(description, options)`](feature-effects.md) runs the add-on's WGSL over the whole image, at the `'resolve'` point. The pass reads the scene's color, and its depth when the description declares it, and writes the color. The adapter draws it only while the feature is ready, and asks `ready` again when the quality changes.
- **Compute passes:** [`render.addPass({ kind: 'compute', description, ... })`](render.md#compute-passes) runs the add-on's compute shader over a storage texture, which materials, effects and passes sample in the same frame. The adapter places the main view alone, reads and writes no scene resource, and publishes the description's one output. A WebGL2 page runs the pass's fragment form, or the call throws.
- **Sky layers:** [`scene.setSkyLayer(description, options)`](environment.md#sky-layers) draws the add-on's WGSL over the background, at the `'background'` point as a `'draw'`, with the `'sky'` slot and the three views. The engine places it itself, because the background draws it before the opaque objects. Its function reads the core sky's values, and the adapter binds no read or write.

## Limits

The descriptions serve the five adapters alone. Some kinds of add-on have no hook:

| Kind of add-on | What the engine does |
| --- | --- |
| Material lobes and glTF extension handlers | They are not frame features. A custom material declares its own lobe ([A material's own lobe](../shaders/surface-functions.md#a-materials-own-lobe)), and `assets.registerGltfExtension` takes a handler ([Assets](assets.md#extensions-that-add-ons-read)). |
| Baked-data formats | They are not frame features, and no hook takes them. |
| An effect after the tone curve, and a pass in another view | The adapters refuse them with E1223. |
| A read of the normals, the motion vectors, the history or the shadow atlas | Every adapter refuses it with E1223. Only the full-screen effect binds a read: the scene's color and depth ([Scene resources](#scene-resources)). |
| A write of a scene resource on a draw, instance, compute or sky layer | The adapter refuses it with E1223. Only the full-screen effect binds a write, of `'sceneColor'` ([Scene resources](#scene-resources)). |
| A scene input behind a material | A custom material declares its depth input itself ([Materials](materials.md#the-scene-behind-a-surface)). |

## Checks

The engine's [features.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/features.ts) checks a description against this list. `defineFeature` returns it frozen, with the defaults filled. It throws [E1223](../errors/E1223.md) for:

- An option that a description does not take.
- A frame point or kind that does not go together.
- An order outside its band.
- A name that is too long.
- An output with no neutral default.
- A resource, view or slot that does not exist.
- A setting whose preset value is not one of its values.
- A setting with a governor but no budget.
- A budget whose four times are not above 0.
- A GPU scope pass that `render.addPass` did not return.

Each adapter then checks the fields that it reads. It throws E1223 for a description that it cannot place, such as a read or a write that it does not bind.

`FeatureRegistry.add` refuses a feature name that another feature has. It also refuses an output name that another feature publishes, a lighting slot that another feature provides, and a debug view name that another feature adds. `remove` gives those names back. A debug view name that names one of the engine's own views is refused too.

## Errors

| Code | Cause |
| --- | --- |
| [E1223](../errors/E1223.md) | A description that `defineFeature` or `FeatureRegistry.add` cannot take, or that an adapter cannot place, such as a read or a write that it does not bind. [Checks](#checks) lists each case. |
| [E1225](../errors/E1225.md) | A name, output, lighting slot or budget that two add-ons claim. |
| [E1433](../errors/E1433.md) | An add-on whose plugin interface range does not hold the page's engine. |

## Related pages

- [Building an add-on](../guides/add-ons.md): the package rules and the check.
- [The render graph](../concepts/render-graph.md): how the engine orders passes from their reads and writes.
- [Render graph API](render.md): the sketch's own scene, reflection and full-screen passes.
- [Quality API](quality.md): the preset and settings that a feature's `quality` callback receives, and the budgets' scale.
- [Stats overlay and frame measurement](stats.md#stats-overlay-and-frame-figures): the overlay's figures, the add-on rows among them.
- [Post-processing API](post.md): the engine's effects, which run at the resolve and post points.
- [The aurora demo](https://github.com/null3d-engine/null3d/tree/main/examples/aurora): its add-on file, [examples/addons/aurora/index.ts](https://github.com/null3d-engine/null3d/blob/main/examples/addons/aurora/index.ts), declares a sky layer at the background frame point and provides the sky slot.
- [The water demo](https://github.com/null3d-engine/null3d/tree/main/examples/water): the water add-on sets a cadence on its reflection pass.
- [The splats demo](https://github.com/null3d-engine/null3d/tree/main/examples/splats): the add-on's [feature.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/feature.ts) and [system.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/system.ts) make the feature and draw it.
- [The ocean demo](https://github.com/null3d-engine/null3d/tree/main/examples/ocean): the ocean's compute passes publish outputs that its material reads with `textures.fromPass`.

## API reference

[The API reference](reference/features.md) lists every export of this page with its type and description. The engine's doc comments make it.
