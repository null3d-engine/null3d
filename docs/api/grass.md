---
id: api/grass
title: "Grass (@null3d/grass)"
summary: "createGrass: tufts of bent blades over a ground, placed by integer hashes, built in a compute pass on WebGPU with the sun's shadows, swaying in the wind add-on's field, with a share for each quality preset."
---

# Grass (@null3d/grass)

`@null3d/grass` draws tufts of bent blades over a square of ground. One seed places the same tufts on every device, and the blades bend in the air of the [wind add-on](wind.md)'s field. On WebGPU a compute pass builds the blade list each frame, culls it to the view and thins the far tufts. WebGL2 draws the same rows as an instance batch. The grass casts and receives the sun's shadows on both paths.

<details>
<summary>Technical details: Grass at a glance</summary>

```mermaid
flowchart LR
    ground["The ground's height,<br/>a mask, a seed"] --> place["Tufts placed<br/>by integer hash"]
    place --> gpu["WebGPU: a compute pass<br/>writes the blade list"]
    place --> batch["WebGL2: one instance<br/>batch for each shape"]
    camera["The camera"] --> gpu
    gpu --> draw["The blades, with<br/>the sun's shadows"]
    batch --> draw
    wind["The wind add-on's field"] --> draw
    preset["The quality preset"] --> place
```

</details>

![A grove of oaks, birches and firs at the edge of a grassy meadow, all swaying in one wind field.](../images/api/grass/grass-grove.webp)

The plants in wind demo: oaks, birches, firs and grass in one wind field.

The package is built on the engine's public API. Its source is [`packages/grass`](https://github.com/null3d-engine/null3d/tree/main/packages/grass). Its two shaders ship compiled, so your build does not compile them. It reads the field of `@null3d/wind`, which it lists as a peer dependency.

```sh
bun add @null3d/grass @null3d/wind
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createGrass, swayDistanceFor } from '@null3d/grass';
import { createWind } from '@null3d/wind';

export default defineSketch(async (ctx) => {
  const { scene, quality } = ctx;
  // A camera above the ground. The first-scene guide adds the sun and the ground.
  const camera = scene.createPerspectiveCamera({ position: [0, 2, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);

  const wind = createWind(ctx, { camera, box: 128 });
  wind.setBase(3, 0.4);
  const grass = await createGrass(ctx, {
    height: () => 0,
    area: { x: 0, z: 0, size: 40 },
    count: 20000,
    seed: 7,
    wind: wind.field,
    camera,
    swayDistance: swayDistanceFor(quality.preset),
  });

  return {
    onUpdate() {
      wind.update();
      grass.setWindLayer(wind.field);
    },
  };
});
```

## Grass on the ground

`await createGrass(ctx, options)` draws tufts of bent blades over a square of ground. Await the call in the sketch's setup, so that the first frame shows the grass. Grass that arrives later draws from the next frame on. The package's [grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts) places the tufts and their draws. The [`GrassOptions` table](reference/grass.md#grassoptions) lists every option with its default.

![The same hill of grass at the Low, High and Ultra presets.](../images/api/grass/grass-presets.webp)

Grass counts follow the preset.

The tufts stand on `height(x, z)` and skip ground steeper than `maxSlope`. They also skip ground that `mask` refuses, such as water or a footprint, and ground that `where` refuses, such as a road. A tuft grows only where both allow it.

`count` is the tufts at the High preset. Low, Medium and Ultra draw 0.35, 0.6 and 1.25 of it, and the engine's lowest quality tier draws 0.6 of the preset's share. `createGrass` fits the engine's starting preset, and `grass.fit(preset)` takes a new one. A page that offers a preset menu changes the cover and the sway distance together:

```ts
quality.onChange(() => {
  grass.fit(quality.preset);
  grass.setSwayDistance(swayDistanceFor(quality.preset));
});
```

`grass.destroy()` removes the grass and frees everything that `createGrass` made for it. The wind field and the camera stay. A call on the grass after it throws [E1101](../errors/E1101.md).

<details>
<summary>Technical details: how the tufts are placed</summary>

Each tuft's turn and size come from integer hashes, so one seed places the same grass on every device.

</details>

### Clumps

Within a tuft, the blades start close together under the ground and fan out. A few tall blades of several segments stand among more short ones of one triangle each, which hide the soil. The blades of wild grass are 1 to 2 cm wide, and those of a lawn about 1 cm. The outer blades are shorter and droop more, and no two have the same height, width or bend. The roots of wild grass are dark and dry, and a few blades are dead straw. In about a third of the tufts, a thin seed stem stands clear above the rest. From close by, each blade shows a fold along its middle and fine ribs along its length.

Wild grass grows in clumps. The tufts of one clump draw toward its middle, and they share its height, its lean and its color. A tall clump is a deep green. A short one is pale, and its tips are dry. Each tuft differs a little from its neighbors.

Where a `mask` ends the grass, the tufts near the edge often stay low. So a patch ends in a ragged low rim, not a wall.

`clump` is the distance between the middles of two clumps, in meters, and the default is 0.5. Take less for short turf and more for tall reeds. A mown lawn grows no clumps, so give it `clump: 0`: every tuft then stands upright at close to one height, and raises no stem. A lawn stays green: it keeps the `color` that you give it, with no dry tips or roots and almost no straw.

```ts
const meadow = await createGrass(ctx, {
  height,
  area: { x: 0, z: 0, size: 40 },
  count: 20000,
  seed: 7,
  clump: 1.1,
});
```

<details>
<summary>Technical details: how the clumps are made</summary>

Each cell of a square grid holds the middle of one clump, at a place that the seed picks. A tuft belongs to the nearest middle, so the clumps have uneven outlines. It moves at most 0.2 meters toward it along each axis, so wide clumps leave no bare ground between them. All the shapes of tuft grow in the same clumps.

The placement gives each tuft its clump's height and lean, and both GPU paths draw them from the tuft's matrix. The shader reads the clump's color from the tuft's height. A little of the tint comes from a hash of the tuft's own place.

</details>

The blades bend in the wind add-on's field. Give `createGrass` its `wind` field, and call `grass.setWindLayer(field)` in each frame with the field's newest state. A page that gives no field grows grass that stands still.

## The blade shape

Without a shape, each blade narrows to a point from its root. The `blade` option gives every blade one shape. Each blade draws it a little narrower or wider. Its `widthAt(t)` is the blade's width in meters at a share `t` of its length, from 0 at the root to 1 at the tip. Its `fold` is the degrees that each half rises from the keel.

A blade with a fold draws a vertex at its keel, so its two halves light apart. Give a plant's own blade with the plant's own `color`, so the cover reads as the same grass where the plant stands.

```ts
const grass = await createGrass(ctx, {
  height,
  area: { x: 0, z: 0, size: 40 },
  count: 20000,
  seed: 7,
  color: '#648e29',
  blade: { widthAt: (t) => 0.008 * Math.sqrt(1 - t * t), fold: 25 },
});
```

## Light through the blades

Grass lets sunlight shine through its blades. With a low sun behind a field, the tips glow in the grass's own color: wild grass turns a little yellower, and a mown lawn keeps the color that it is given. The glow grows from nothing at the root to its full strength at the tip. The sun's shadow falls on the glow too, so a wall or a tree that shades the blades takes it away. With the sun behind the camera, the glow adds little: only the light of the sky beyond the blades passes through.

The `translucency` option sets the share of light that a blade lets through from behind, from 0 to 1, as a share of what it sends back. The default is 0.8: the glow is clear without looking like a lamp. 0 turns it off, and the grass then draws the engine's plain shaders, which cost less.

```ts
const grass = await createGrass(ctx, {
  height,
  area: { x: 0, z: 0, size: 40 },
  count: 20000,
  seed: 7,
  color: '#648e29',
  translucency: 0.4,
});
```

`createGrass` reads the option once. To change the glow of grass that is made with a value above 0, set the uniform on each draw's material. Give it a value from 0 to 1:

```ts
for (const draw of grass.draws) draw.material.setUniform('translucency', 0.6);
```

Do not set it on grass that is made with 0. That grass draws the plain shaders. The call raises no error, and the blades only get brighter toward their tips, with no light from behind them. Create the grass again to give it a glow.

Fill lights, point lights and spot lights shine through the blades as the sun does, and area lights do not. The light that a blade sends back does not change: its upper face takes the sun, the sky and the lamps.

## The two GPU paths

On WebGPU and compatibility mode a compute pass builds the blade list, in [grass-blades.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass-blades.wgsl). It writes each tuft's row and the count into a draw that the frame culls no further. The engine copies the count into the main view and every drawn shadow view.

Give the pass the drawing `camera`, and it follows that camera in each frame by itself, with wind or without. Keep that camera for as long as the grass draws. When the page destroys it, the grass keeps the last view, and a development build warns once. The pass culls the tiles outside the view and thins the far tufts. A far tuft draws the share that its root's hash picks. Its blades widen by the inverse of that share, but gain no more than about one and a half pixels. The tuft also spreads out from its root, which keeps most of the ground covered.

The draw shader, [grass.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.wgsl), then culls each view to its own box, from that view's matrix. The camera's view draws its frustum. A light's view draws its cascade, whose box reaches toward the light over the casters. So a shadow view does not draw the whole kept list.

WebGL2 fills one instance batch for each tuft shape on the CPU. Its vertex shader applies the same share and the same per-view cull, so both paths draw the same hill. The rows are built for Ultra's share once. A preset change then changes only how many rows draw, not the memory. A page that drives the rows itself gives `compute: false`, which keeps the instance batch on both paths.

The tuft meshes plan no levels of detail: the wind bends their blades in the shader, and the tufts thin with distance by themselves.

## How far the grass draws

Give the grass its `camera`, and it stops by itself where nobody can see it. A tuft less than two pixels tall begins to shrink into the ground, and at one pixel it is gone. A shadow map counts its own texels in the same way, so a tuft smaller than a texel casts no shadow there. Most scenes need no number.

Two options end the grass sooner. Both are in meters from the camera:

| Option | What ends there | Default |
| --- | --- | --- |
| `drawDistance` | The grass and its shadows | None |
| `shadowDistance` | Its shadows alone | None |

```ts
const banks = await createGrass(ctx, {
  height,
  area: { x: 0, z: 0, size: 900 },
  count: 50000,
  seed: 7,
  camera,
  drawDistance: 300,
  shadowDistance: 60,
});
```

The tufts shrink one after another over the last fifth of the distance, so no line shows where the grass ends. Give the ground under it a color close to the blades' own. Then the far ground looks as if the grass went on.

<details>
<summary>Technical details: what a limit saves</summary>

On WebGPU and compatibility mode, the compute pass leaves out the tufts that are gone, so they cost no vertex in any view. On WebGL2 the engine skips groups of 64 rows past `drawDistance`, and the vertex shader collapses the rest. `shadowDistance` and a shadow map's texels are tests in the vertex shader of the shadow views, on every path. They save the pixels of those tufts there, but not their vertices. While the camera is farther than `shadowDistance` from every tuft of a draw, that draw leaves the shadow maps, so it costs them nothing. For a wide field, make several smaller beds: each one then leaves by itself.

</details>

## Shadows and the sway distance

The grass casts and receives the sun's shadows on both paths. Far shadow cascades draw only every few frames, unless a moving caster touches them. The grass tells the engine how fast its blades may move in the wind of the moment, so the far cascades keep their turns until a blade's shadow may have moved by a texel of their map ([Shadows](../concepts/shadows.md#update-rates)).

![Long blade shadows on a hill under a low sun.](../images/api/grass/grass-shadow.webp)

Near grass shadows.

Give the grass a `swayDistance` to stop the blades past that distance. Then a far cascade that only the grass reaches keeps its turns even in a storm. The default, 0, sways at every distance. Call `grass.setSwayDistance(distance)` when the preset changes.

`swayDistanceFor(preset)` gives each preset's distance from `PLANT_SWAY_DISTANCE`, in [sway.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/sway.ts): 8, 16, 24 and 32 meters from Low to Ultra. Give a swaying plant's material the same distance, so plants and grass stop at one line. The ground's own color and the blades' root colors should meet at the hill's foot.

## The placement hash

`@null3d/grass/hash`, in [hash.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/hash.ts), holds the integer hash that places the tufts. It gives `pcg(value)`, `hashAt(seed, a, b, c, d)` and `unitAt(seed, a, b, c, d)`, a choice from 0 to 1. It has the same bits as the shaders' `null3d::noise::pcg`, so a page can reproduce a choice in WGSL. The entry imports nothing, so code that runs on the job workers can use it.

## Costs and limits

- A frame runs one compute pass for each tuft shape, which writes the blade list, and one draw for each shape. The draws run in the main view and in each shadow view that the cover reaches.
- On WebGL2 the CPU fills one instance batch for each tuft shape. It holds Ultra's share of the tufts, 1.25 times `count`. Each row takes about 210 bytes of engine memory, so 20,000 tufts take 25,000 rows, about 5.3 MB. A preset change draws fewer rows but frees none.
- The two shaders ship compiled. The page downloads the blade-list pass, about 2 KB after Brotli, and one set of material builds for the blades, about 37 to 42 KB on WebGPU or 37 to 44 KB on WebGL2. A [list of shader permutations](../guides/shader-builds.md#build-only-the-shader-permutations-you-draw-with) makes the set smaller.
- With the glow, every blade reads the sun's shadow map, also a blade that faces away from the sun. The add-on's shader reads no texture for the glow. A light probe grid and reflection probes add a few reads ([Light through thin surfaces](material-layers.md#light-through-thin-surfaces)). `translucency: 0` saves all of it.
- Lower `count` for a phone. Give `swayDistance` to stop the blades far away, so the far cascades keep their turns in strong wind too.
- On wide ground, give `drawDistance` to stop the grass where it no longer matters.

<details>
<summary>Technical details: the grass hill's frame cost</summary>

On a Galaxy Tab A9 Plus, the 20,000-tuft hill at High, with its shadows, took 961.54 ms a frame. The engine's vegetation benchmark measured it. The cost follows the tufts that draw, the blades in each tuft, and the shadow views that reach the cover.

</details>

## Related pages

- [Wind](wind.md): the field of air that the blades bend in.
- [Add-on instance draws](feature-instances.md): the draw whose count the blade list writes.
- [Shadows](../concepts/shadows.md#update-rates): how the far cascades keep their layers.
- [Quality API](quality.md): the preset and the frame-budget governor.
- [Grass in the wind](https://github.com/null3d-engine/null3d/tree/main/examples/vegetation-wind): a grove whose grass and plants sway in the wind field.
- [Grass in a scene](https://github.com/null3d-engine/null3d/tree/main/examples/contact-shadows): tufts of grass that cast contact shadows in a stone garden.

## API reference

[The API reference](reference/grass.md) lists every export of this page with its type and description. The engine's doc comments make it.
