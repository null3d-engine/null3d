---
id: api/reference/grass
title: "Grass (@null3d/grass): API reference"
generated: true
summary: "Every export of the Grass (@null3d/grass) API, from the engine's doc comments."
---

# Grass (@null3d/grass): API reference

> [Grass (@null3d/grass)](../grass.md) explains these exports. The engine's doc comments make this page.

## `createGrass`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

```ts
function createGrass(ctx: SketchContext, options: GrassOptions): Promise<Grass>
```

Import from `@null3d/grass`.

Makes the grass: one draw for each tuft shape, filled with the placed tufts, and the calls that draw a preset's share and give the blades the frame's air. A page awaits it in its setup.

| Parameter | Description |
| --- | --- |
| `ctx` | The sketch's context. |
| `options` | The ground, the area, the count and the seed. |

Returns: The grass's draws, ready to draw.

## `Grass`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

Interface `Grass`.

Import from `@null3d/grass`.

The grass that `createGrass` made: the draws, and the calls that draw a preset's share and give them the frame's air.

| Member | Description |
| --- | --- |
| `readonly draws: readonly GrassDraw[]` | The drives, one for each shape: WebGPU's compute list, or WebGL2's instance batch. |
| `readonly batches: readonly InstanceBatch[]` | The instance batches that draw, which is empty when a compute pass fills the rows. |
| `fit(preset: QualityPreset): void` | Draws the preset's share of the tufts. |
| `setSwayDistance(distance: number): void` | Changes the distance from the camera out to which the blades sway, in meters. A page that gives the grass a preset's distance calls it when the preset changes. |
| `setWindLayer(field: WindField): void` | Gives the blades the field's newest state for this frame. Call it once in each frame, before the frame draws. It also gives the blades the field's new texture and box after a preset change that makes the field's grid again. |
| `destroy(): void` | Removes the grass with its draws, its blade lists, its meshes and its materials. Any call on the grass after it throws E1101. |

## `GrassBladeShape`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

Interface `GrassBladeShape`.

Import from `@null3d/grass`.

The shape of a cover's blades, which `createGrass` gives every blade in place of its own narrowing strip.

| Member | Description |
| --- | --- |
| `readonly widthAt: (t: number) => number` | The blade's width in meters at a share of its length, from 0 at the root to 1 at the tip. A width of 0 at the tip closes the blade there. |
| `readonly fold: number` | The degrees that each half of the blade rises from its keel. Above 0, a row across the blade holds a third vertex at the keel and the two halves light apart. At 0 the blade is a flat strip. |

## `GrassDraw`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

Interface `GrassDraw`.

Import from `@null3d/grass`.

One shape's tufts: the rows that draw them and the draw that fills them.

| Member | Description |
| --- | --- |
| `readonly batch?: InstanceBatch` | The instance batch that WebGL2 draws, or undefined when a compute pass fills the rows. |
| `readonly material: GrassMaterial` | The material that the rows draw with. |

## `GrassMaterial`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

Interface `GrassMaterial`.

Import from `@null3d/grass`.

The part of a grass material that the grass itself sets.

| Member | Description |
| --- | --- |
| `setUniform(name: string, value: number \| readonly [number, number]): void` | Sets one of the material's uniforms, by the name of its WGSL's field. |
| `setSwaySpeed(flat: number, perScale?: number): void` | Gives the most that the blades' tips move in a second, in meters, as a material takes it. |

## `GrassOptions`

Source: [packages/grass/src/grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts).

Interface `GrassOptions`.

Import from `@null3d/grass`.

What `createGrass` takes: the ground, the area, the count at the High preset, and the seed.

| Member | Description |
| --- | --- |
| `readonly height: (x: number, z: number) => number` | The ground's height at a point, in meters. The grass stands on it and avoids steep ground. |
| `readonly area: { readonly x: number; readonly z: number; readonly size: number; }` | The square that the grass fills, centered on `x` and `z`, with a side of `size` meters. |
| `readonly count: number` | The tufts at the High preset. Low, Medium and Ultra draw 0.35, 0.6 and 1.25 of it. |
| `readonly seed: number` | The seed that places every tuft and grows every blade, the same on every device. |
| `readonly blades?: number` | The size of each tuft: the count of tall blades whose triangles it may use. The default is 13. A tuft gives a part of those triangles to short blades near the ground, which take one each. A tuft of 1 or 2 is too small to hold a seed stem. |
| `readonly segments?: number` | The segments of each blade. The default is 3. |
| `readonly shapes?: number` | The shapes of tuft, each one draw. The default is 1. |
| `readonly where?: (x: number, z: number) => boolean` | Says whether grass grows at a point, as `mask` does, for ground that holds a road or a wall. A tuft grows only where both allow it. Without either, the slope alone decides. |
| `readonly color?: string` | The blades' color, which meets the ground's own at their roots. The default is a fresh green. |
| `readonly blade?: GrassBladeShape` | The shape that every blade takes: its width along its length and the fold of its keel. Give a plant's own blade with the plant's own color, so the cover reads as the same grass where the plant stands in it. Each blade draws it a little narrower or wider. Without it each blade narrows to a point. |
| `readonly clump?: number` | The distance between the middles of two clumps, in meters. The tufts of one clump draw toward its middle and share its height, its lean and its color, as wild grass grows. The default is 0.5. A mown lawn grows no clumps, so give it 0. It then keeps its color, with no dry tips. |
| `readonly translucency?: number` | How much light a blade lets through from behind at its tip, from 0 to 1, as a share of the light that it sends back. Grass between the camera and a low sun glows by it, in the blade's own color and more toward the tip. The default is 0.8, and 0 lets none through. The grass reads it once, when `createGrass` makes it. |
| `readonly maxSlope?: number` | The steepest ground that a tuft grows on, as rise over run. The default is 0.6. |
| `readonly mask?: (x: number, z: number) => boolean` | Where grass may grow. A candidate on ground that the mask refuses is skipped, as water, a rock or a footprint leaves no grass. The tufts near its edge often stay low. Leave it out to grow grass wherever the ground is not steep. |
| `readonly wind?: WindField` | The wind add-on's field, the one that the scene's other swaying things read. The blades bend in its air, and a page that leaves it out grows grass that stands still. |
| `readonly sway?: number` | How far a blade bends at its tip for each meter a second of air. The default is 0.04. |
| `readonly swayDistance?: number` | The distance from the camera out to which the blades sway, in meters. Past it they stand still, so a far shadow cascade that only the grass reaches keeps the layer it holds. The default, 0, sways at every distance. |
| `readonly drawDistance?: number` | The distance from the camera past which no grass draws, in meters. The tufts shrink into the ground one after another over the last fifth of it, so no line shows. The default draws as far as a tuft is taller than about one pixel. |
| `readonly shadowDistance?: number` | The distance from the camera past which the grass casts no shadow, in meters, with the same fade as `drawDistance`. The default casts as far as a tuft is taller than about one texel of the shadow map. While the `camera` is farther than this from every tuft, the shadow maps draw nothing of the grass, so its shadows cost nothing. |
| `readonly camera?: PerspectiveCamera` | The camera that draws the hill. Give it to cull the tiles outside the view and to thin the far tufts, which widens their blades so the ground stays covered. The tufts that are too small to see then draw nothing. Without it every tuft in the preset's share draws at full width, as on a page that does not draw the hill. |
| `readonly compute?: boolean` | True lets WebGPU build the blade list in a compute pass, and the grass's near shadows follow its count. The default is true. Give false for a page that drives the rows itself, which draws an instance batch on both GPU paths. |

## `hashAt`

Source: [packages/grass/src/hash.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/hash.ts).

```ts
function hashAt(seed: number, a = 0, b = 0, c = 0, d = 0): number
```

Import from `@null3d/grass`.

The hash of a seed and up to four choice keys. The keys are mixed in order, so a choice names the thing, its part and the value it picks with a key of its own.

| Parameter | Description |
| --- | --- |
| `seed` | The seed. |
| `a` | The first key. |
| `b` | The second key. |
| `c` | The third key. |
| `d` | The fourth key. |

Returns: A 32-bit hash.

## `pcg`

Source: [packages/grass/src/hash.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/hash.ts).

```ts
function pcg(value: number): number
```

Import from `@null3d/grass`.

The permutation of one 32-bit value, with the same bits as the shaders' `pcg`.

| Parameter | Description |
| --- | --- |
| `value` | The value to hash. |

Returns: The hashed value.

## `PLANT_SWAY_DISTANCE`

Source: [packages/grass/src/sway.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/sway.ts).

```ts
const PLANT_SWAY_DISTANCE: Readonly<Record<QualityPreset, number>>
```

Import from `@null3d/grass`.

The distance from the camera out to which plants and grass sway, in meters, for each preset. A page reads it from the engine's preset, so a governor step that lowers the preset shortens the distance with it.

## `swayDistanceFor`

Source: [packages/grass/src/sway.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/sway.ts).

```ts
function swayDistanceFor(preset: QualityPreset): number
```

Import from `@null3d/grass`.

The distance from the camera out to which plants and grass sway at a preset, in meters. Pass it as `swayDistance` to `createGrass` and to a swaying plant's material, and again to `grass.setSwayDistance` when the preset changes.

| Parameter | Description |
| --- | --- |
| `preset` | The engine's quality preset. |

Returns: The distance that {@link PLANT_SWAY_DISTANCE} gives the preset.

## `unitAt`

Source: [packages/grass/src/hash.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/hash.ts).

```ts
function unitAt(seed: number, a = 0, b = 0, c = 0, d = 0): number
```

Import from `@null3d/grass`.

A choice between 0 and 1, from a seed and its keys. The top 24 bits of the hash make the value, so every device gets the same fraction.

| Parameter | Description |
| --- | --- |
| `seed` | The seed. |
| `a` | The first key. |
| `b` | The second key. |
| `c` | The third key. |
| `d` | The fourth key. |

Returns: A value in [0, 1).
