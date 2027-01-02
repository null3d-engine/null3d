---
id: api/reference/wind
title: "Wind (@null3d/wind): API reference"
generated: true
summary: "Every export of the Wind (@null3d/wind) API, from the engine's doc comments."
---

# Wind (@null3d/wind): API reference

> [Wind (@null3d/wind)](../wind.md) explains these exports. The engine's doc comments make this page.

## `createWind`

Source: [packages/wind/src/wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts).

```ts
function createWind(ctx: SketchContext, options: WindOptions): Wind
```

Import from `@null3d/wind`.

Makes the air in a scene: the field, the pass that fills it, and the calls that a page uses to set the wind, send a gust and push the air.

## `FieldState`

Source: [packages/wind/src/analytic.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/analytic.ts).

Interface `FieldState`.

Import from `@null3d/wind`.

The field's settings, which a page sets once or changes at any time.

| Member | Description |
| --- | --- |
| `speed: number` | The wind's speed in meters a second, at the top of the profile. |
| `heading: number` | The heading that the wind blows toward, in radians: 0 blows toward +x, pi/2 toward +z. |
| `ground: number` | How much slower the air is at the ground, from 0 to 1, over `GROUND_HEIGHT` meters. |
| `gustStrength: number` | The strength of the gust's turn, in meters a second. |
| `gustRadius: number` | How wide the gust is, in meters. |
| `gustWave: number` | How far apart the gust's turns sit, so the gust arrives as a wave rather than one eddy. |
| `gustSpeed: number` | How fast the gust travels, in meters a second. |
| `pushRadius: number` | How wide a push turns the air, in meters. |
| `swirl: number` | The strength of the noise-built swirl, in meters a second. |
| `swirlScale: number` | The swirl's size: larger makes wider, slower eddies. |
| `swirlDrift: number` | How fast the swirl's pattern drifts, in meters a second. |
| `seed: number` | The seed of the swirl's pattern and of the long gusts' times, so two pages may look different. |
| `surgeStrength: number` | The long gusts' strength, in meters a second, which adds to the wind while a gust blows. Zero sends none. |
| `surgeEvery: number` | The time from one long gust to the next, in seconds. Each gust starts at a random moment of its own slot of this length, so the calm between two gusts varies. A time shorter than the longest gust and its calm stretches to them. |
| `surgeHold: number` | How long a long gust holds its strength, in seconds; each gust holds up to 30% more or less. |
| `surgeTurn: number` | How far a long gust's heading may turn from the wind's, in radians. The gusts turn to the two sides of the wind in turn, each by a random share of this from about a third to all of it. |

## `NAMESPACE`

Source: [packages/wind/src/namespace.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/namespace.ts).

```ts
const NAMESPACE: AddonNamespace
```

Import from `@null3d/wind`.

The add-on's names, claimed once as the page loads: its shader library and its error codes.

## `Wind`

Source: [packages/wind/src/wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts).

Interface `Wind`.

Import from `@null3d/wind`.

The wind that a page reads and drives.

| Member | Description |
| --- | --- |
| `readonly field: WindField` | The field that a plant, a flag or a smoke card samples. |
| `setBase(speed: number, heading: number): void` | Sets the steady wind: its speed in meters a second and its heading in radians. |
| `gust(at: readonly [number, number], strength?: number): void` | Sends a gust of `strength` from a ground place, whose wave then travels along the heading, so the air turns as it passes over the scene. |
| `push(at: readonly [number, number], strength?: number): void` | Pushes the air about a ground place, as a body moving through it does. |
| `setSurges(surges: WindSurges \| null): void` | Turns the long gusts on, or off with `null`. A gust rises over about a second, blows hard along a heading of its own for a few seconds while its strength pulses, and falls back to the base wind; the next gust comes from another heading after a calm. A gust blows the same at every place, so the whole scene bends together. Its times and headings come from the air's seed and the sketch time, so a held frame at a given time always shows the same gust. A setting left out takes the value that the field was made with: the `air` option's, or the default. |
| `sample(x: number, y: number, z: number, out: [number, number, number]): [number, number, number]` | The air at a world place, in meters a second, written into `out`, from the analytic field that the solver pulls the air toward and the pushes and the gust it injects. The solved air itself is on the GPU, so a page's own motion follows the forces rather than the wakes. A page whose add-on module has loaded answers from its Rust form. Before that module loads, and in a test that reads the source from a file address, the TypeScript form answers the same numbers. A frame can use it for a level, such as a sound bed, and a test or a read outside a frame can use it too. A page that moves its own objects with the solved air asks `read` instead, whose work runs in a job worker. |
| `readonly settings: Readonly<Record<string, FeatureValue>>` | The feature's settings, as the preset and the frame-budget governor resolve them now: the step interval, the pressure steps and the grid. The object stays the same and its values change in place, so read it in a frame without allocating. |
| `readonly budget: { readonly ms: number; readonly scale: number; readonly allowedMs: number; }` | The field's budget, as the preset and the frame-budget governor leave it. The object stays the same, so read it in a frame without allocating. |
| `read(points: Float32Array, out: Float32Array): void` | Asks a job worker for the air at each place in `points`, three numbers a place across the ground, and puts the velocities in `out`, three numbers a place. The answer lands before the next frame's update, so a page reads it in its next `onUpdate`. One call takes up to 5,400 places; split a larger set across frames. Throws E2400 to E2402 for a call out of range. |
| `update(): void` | Places the box about the camera, runs the steps that the sketch time owes and sends the values to the GPU. Call once in each frame. For a camera under a parent, call it in `onLateUpdate`: in `onUpdate` the box follows such a camera one frame behind. |
| `destroy(): void` | Removes the pass and its texture. |

## `WindField`

Source: [packages/wind/src/wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts).

Interface `WindField`.

Import from `@null3d/wind`.

The field that a reader samples: a texture of the air, and the box it covers.

| Member | Description |
| --- | --- |
| `readonly texture: Texture` | The texture. A reader declares it as `var wind: texture_2d_array<f32>;` and samples it through the sampling function, which gives the air back: the wind across the ground, the wind's rise, which is zero while the field is flat, and how fast the air moves. The grid keeps its state in the texture's own numbers, so a reader does not decode them itself. A preset change that changes the grid makes a new texture, and `size` is 0 on a preset that keeps no grid. So compare this with the texture that the material has, once in each frame. When it differs, give the material both: `material.setMaps({ wind: field.texture })` and `material.setUniform('size', field.size)`, by the names that your WGSL declares. The old texture lives until the next `wind.update()`, so a reader may do this before or after the update. Where the page has as many passes or views as the engine takes, the new grid comes one update later, after the old pass goes. A page that had no grid before the change, such as one that started at Low, has no pass to give up: the field then keeps the steady air, with `size` 0, until a later preset change makes the grid again. Until then a reader takes the steady air. |
| `readonly origin: [number, number]` | The box's near corner across the ground, in meters: x and z. |
| `readonly size: number` | The box's width across the ground, in meters, or zero on a device that keeps no grid. A reader that is given zero works out the air from `air` everywhere. That is the steady field which the grid's edge and the far field hold where a device keeps one. |
| `readonly air: WindReading` | The steady settings that a reader works out beyond the box. Give them to a material as the sampling function's five vectors, and give them again when `setBase`, `setSurges` or the air changes. The fourth holds the gust that the page sent last, and the fifth the long gusts, which a reader adds over the grid's air too. |
| `steadyAt(place: ArrayLike<number>, out: { [index: number]: number; }): void` | The steady air at a ground place, in meters a second, written into `out` as x and z. `place` holds x, z and the sketch time. A shader works out the same numbers from `air`, so a page can follow a surface that a shader moves by the steady field. It holds no push and no wake. |
| `pace(spring: number, damping: number, out: { [index: number]: number; }): void` | The most that the air may do now at any place, written into `out`: its top speed in meters a second, then how fast it may change, in meters a second each second. It rises while a long gust comes and goes, and falls in the calm between two. A material that bends in the wind turns it into the most that its vertices move in a second and gives that to `material.setSwaySpeed`, so the far shadow maps draw again only when a shadow has moved far enough to see.; `spring`: The plant's own swing after a long gust, in hertz, or 0 for one that follows the air alone.; `damping`: The share of the damping that would stop that swing at once.; `out`: The two numbers. |

## `WindOptions`

Source: [packages/wind/src/wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts).

Interface `WindOptions`.

Import from `@null3d/wind`.

What a page gives the wind, at the start or later.

| Member | Description |
| --- | --- |
| `camera: Camera` | The camera whose ground place the box follows. The field is centered on it in every frame. It follows a camera under a parent, such as one on a boat, when `update` runs in `onLateUpdate`. |
| `box?: number` | The box's width across the ground, in meters. Zero keeps no grid, so every reader works the air out from the steady field. |
| `grid?: number` | The grid's texels across each way. A page that gives it keeps it; otherwise the preset's `windGrid` row sets it, and 0 keeps no grid. |
| `air?: Partial<FieldState>` | The air's settings: its speed, heading, gust, push, swirl and long gusts. |

## `WindReading`

Source: [packages/wind/src/analytic.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/analytic.ts).

Interface `WindReading`.

Import from `@null3d/wind`.

The steady settings that a reader works out beyond the box, as the five vectors that its shader takes: the base wind, the gust, the swirl, the gust that a page sent, and the long gusts. A page gives them to a material once, and again when `setBase` or one of the air's settings changes; a frame changes nothing here.

| Member | Description |
| --- | --- |
| `readonly base: [number, number, number, number]` | The speed, the heading in radians, how much slower the air is at the ground, and the seed. |
| `readonly gust: [number, number, number, number]` | The gust's strength, its radius in meters, its wave number and how fast it travels. |
| `readonly swirl: [number, number, number, number]` | The swirl's strength, its size, how fast its pattern drifts, and a number it does not use. |
| `readonly sent: [number, number, number, number]` | The gust a page sent: its ground place in x and z, its strength, and the time it was sent. |
| `readonly surge: [number, number, number, number]` | The long gusts: their strength in meters a second, the time from one to the next, how long each holds, and how far each one's heading may turn from the wind's, in radians. |

## `WindSurges`

Source: [packages/wind/src/wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts).

Interface `WindSurges`.

Import from `@null3d/wind`.

The long gusts that `setSurges` turns on.

| Member | Description |
| --- | --- |
| `strength: number` | How much a gust adds to the wind at its height, in meters a second. |
| `every?: number` | The time from one gust to the next, in seconds. Each gust starts at a random moment of its own slot of this length, so the calm between two gusts varies. The default is 13. |
| `hold?: number` | How long a gust holds its strength, in seconds, up to 30% more or less. The default is 4.5. |
| `turn?: number` | How far a gust's heading may turn from the wind's heading, in radians. The gusts turn to the two sides of the wind in turn, each by a random share of this from about a third to all of it, so each gust blows from a new direction. The default is 1.2, about 70 degrees. |
