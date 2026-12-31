---
id: api/wind
title: "Wind (@null3d/wind)"
summary: "createWind: one field of air that plants, flags, smoke and water read, from an analytic wind of place and time with traveling gusts, long gusts and pushes, held in a grid that follows the camera."
---

# Wind (@null3d/wind)

`@null3d/wind` makes the air in a scene. One field moves every plant, flag and smoke card that reads it, so a gust that crosses a field reaches all of them together. The air is solved: a grid that follows the camera carries it from frame to frame.

<details>
<summary>Technical details: Wind at a glance</summary>

```mermaid
flowchart LR
    base["setBase: speed<br/>and heading"] --> field["The field: a grid<br/>about the camera"]
    gust["gust, push<br/>and setSurges"] --> field
    field --> tex[("One texture<br/>of air")]
    tex --> plants["Plants and grass"]
    tex --> flags["Flags, smoke<br/>and water"]
    ask["read: the field's<br/>job worker"] --> page["Your sketch's<br/>own motion"]
    cpu["sample: the<br/>mirror on the CPU"] --> page
```

</details>

A gust therefore bends through the scene, and a body leaves a wake that outlives it. A steady wind slows near the ground, and swirls turn without piling up. A page can also shove the air at a point, as a body moving through it does.

The package's source is [`packages/wind`](https://github.com/null3d-engine/null3d/tree/main/packages/wind).

```sh
bun add @null3d/wind
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createWind } from '@null3d/wind';

export default defineSketch((ctx) => {
  const { scene } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 6, 18], target: [0, 1, 0] });
  scene.setActiveCamera(camera);

  const wind = createWind(ctx, { camera, box: 128 });
  wind.setBase(4, 0.4);

  let nextGust = 0;
  return {
    onUpdate() {
      // A gust every four seconds, sent where the air enters the scene.
      if (ctx.time.now > nextGust) {
        wind.gust([-40, 6], 6);
        nextGust = ctx.time.now + 4;
      }
      wind.update();
    },
  };
});
```

Call `update` once in each frame. It places the box about the camera and sends the field's values to the GPU. The add-on's calls make no object of their own, so a sketch may make them in every frame. A sketch that pushes in every frame keeps one two-number array for the place, rather than a new one each time.

<details>
<summary>Technical details: allocation in a frame</summary>

A `read` in each frame also takes the task's promise, which the engine makes. Until the browser has optimized the add-on's functions, a fraction that crosses one of its calls becomes an object, as in the engine's own steps.

</details>

## The calls

`createWind(ctx, options)` makes the field and the pass that fills it. `camera` is required, because the box follows its ground place. For a camera under a parent, such as one on a boat, call `update` in `onLateUpdate`, after the boat moves in `onUpdate`. Update what reads the field after it. In `onUpdate` the box follows such a camera one frame behind. The box that the setup makes stands about the world's origin until the first `update` in `onLateUpdate`. The field follows this one camera, also while another camera draws or a split screen shows a second view. Those views see the pushes and the gusts where the box stands, and the steady air beyond it. `box` is the box's width in meters, and `grid` its texels across each way.

By design, a scene has one wind, which every reader shares. A second wind whose grid has the same size as the first one's throws [E1220](../errors/E1220.md), as when one has a `grid` of 64 and the other takes Medium's 64.

`setBase(speed, heading)` sets the steady wind in meters a second, and the heading it blows toward in radians. `gust(at, strength)` sends a gust from a ground place `[x, z]`, whose wave travels along the heading. `push(at, strength)` shoves the air about a place, as a body moving through it does; a negative strength turns the other way. `setSurges({ strength, every, hold, turn })` turns on [long gusts](#long-gusts). `setSurges(null)` turns them off.

`sample(x, y, z, out)` gives the analytic air at a world place, from the add-on's WebAssembly module or the TypeScript form before the module loads, for a level or a test. In the first minutes of a page, the browser makes a few small number objects for each call that passes changing fractions. `update()` places the box about the camera and sends the values. The [API reference](reference/wind.md#wind) lists every member with its type.

The ring holds the three newest pushes, and each fades over three seconds. A page that pushes often therefore keeps a wake behind the body it moves. The newest gust has a slot of its own, so a page's pushes never push its gust out. A gust's wave travels for as long as its reach holds it.

`read(points, out)` works out the air at many places in a job worker, through [field-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/field-task.ts) and [the Rust crate](https://github.com/null3d-engine/null3d/tree/main/crates/null3d-wind-wasm). `points` holds three numbers a place across the ground, and `out` takes three numbers a place.

One call takes up to 5,400 places; split more across frames. The answer gives the air at the frame's own time and lands before the next frame's update. Use it in a frame, which is what moves a sketch's own objects with the air.

At most one ask waits behind the one in flight. A newer call replaces it, and the replaced call's `out` keeps its old numbers. Make one `read` call per frame.

<details>
<summary>Technical details: how read queues its asks</summary>

The field's walk over the pushes runs in the add-on's WebAssembly, on the engine's job workers. A call that arrives while an answer is still on its way sends one more ask when that answer comes. A third call that arrives before either answer replaces the queued one: the newest ask wins, the one it replaces is dropped, and its array keeps the numbers it held. A page that asks in every frame therefore queues about one ask a frame, and the add-on reports a dropped ask once.

</details>

## Long gusts

A long gust is the wind blowing hard in one direction for a few seconds. It rises over 1.2 seconds, then holds while its strength pulses between 0.8 and 1.2 of `strength`. It falls back to the base wind over 1.2 seconds. After at least two calm seconds, the next gust comes from the other side of the base wind, at least a third of `turn` from it, so each gust blows from a new direction.

Plants lean with a gust and swing back past rest as it dies. A grove therefore moves the way trees do in gusty weather.

```ts
const wind = createWind(ctx, { camera, air: { speed: 2.5 } });
// A light breeze, with a gust of 8 m/s on top about every 13 seconds.
wind.setSurges({ strength: 8 });
```

| Setting | What it sets | Default |
| --- | --- | --- |
| `strength` | How much a gust adds to the wind at its height, in meters a second | Required |
| `every` | The time from one gust to the next, in seconds. Each gust starts at a random moment of its own slot of this length, so the calm between gusts varies. The slot stretches to fit the longest gust and its calm | 13 |
| `hold` | How long a gust holds its strength, in seconds. Each gust holds up to 30% longer or shorter | 4.5 |
| `turn` | How far a gust's heading may turn from the base wind's, in radians. The gusts turn to the two sides in turn, each by 0.35 to 1 of this | 1.2, about 70° |

A gust blows the same at every place, so the whole scene leans together and the air keeps its volume. The gusts' times and headings come from integer hashes of the air's `seed` and the sketch time. A held frame at a given time therefore shows the same gust on every device. Two pages with other seeds gust at other times.

Every reader of the field takes the gusts in the fifth vector of its settings, `surge`. It adds them over the grid's air or the steady field, because the grid itself holds no long gust. `sample` and `read` include them. The water's surface, the grass, the particles that take the field and the demos' plants all answer them.

A reader that bends a plant can make it spring back. `wind_surge_spring(air, frequency, damping)` in the sampling block gives how far a plant leads or trails the gusts, as air across the ground. Add it to the sampled air before the bend. The plant then overshoots as a gust arrives and swings back past rest as it dies.

- A frequency near 0.4 Hz suits a tall tree, near 1 Hz a shrub, and near 1.5 Hz a fern. The grass package's blades spring back at 1.4 Hz.
- A damping of 0.2 swings back two or three times. A tall tree at 0.4 Hz then swings past rest by about a third of its lean, and overshoots by about a third as the gust arrives.
- The swing is worked out from the gusts' times, so it keeps no state from frame to frame.
- The swing follows the gusts alone. The base wind, the swirl, a sent gust and a push still move a plant directly, with no swing after them.
- The swing counts the current gust and the one before. A plant that still rings after two gusts jumps a little as a new slot starts. With a damping of 0.2 or more and the default timing, the jump is too small to see. A damping near zero and a very short `every` make it visible.

`setSurges` takes effect at once. A new `every` or `hold` times the whole schedule again, and a call in the middle of a gust ends or changes that gust at once, so the plants snap to the new air. The settings are rounded to half precision, as every reader holds them.

## What the field is

The field keeps its state between frames. One pass holds two states and steps the air forward by the preset's step interval at a time. [grid.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/grid.wgsl) holds the solver, and [field.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/field.ts) makes the field.

The air starts when a page makes the wind, so a field made late in a sketch runs no air from before it.

In [hold mode](../guides/testing.md#hold-mode), the engine steps the sketch's updates up to the held time. The first frame that draws runs the air that the hold owes, so a held picture carries the air that the hold built. [Costs and limits](#costs-and-limits) gives the hold's limit.

Beyond its box the field carries on. The box sets the detail, not the field's extent. So a plant past the box reads the air at its own place.

The far field is the steady field: the base wind, the swirl and the field's own traveling gust, at the height that the grid samples at. The box's edge takes that field, so the grid and the far field meet there instead of stepping where a push reached the edge. A cell beside the edge carries advected air, which lags a push.

`field.steadyAt(place, out)` gives a page the steady field at a ground place: `place` holds x, z and the time, and `out` takes the air's x and z. A page uses it to follow a surface that a shader moves by the steady field, as the water does.

A page's pushes and its sent gust reach readers as [Costs and limits](#costs-and-limits) says.

<details>
<summary>Technical details: how the field steps</summary>

A live frame runs the steps that the sketch time owes, up to a few. Each cycle pulls the air toward an analytic field of place and time. It injects the pushes and the gust, and keeps the eddies with vorticity confinement. It solves the pressure, and takes the pressure's slope out of the air. A wake therefore lasts after the body that made it has gone, and a gust sent upwind crosses the scene.

A hitch is a frame longer than a fifteenth of a second, for example a garbage collection or a first shader build. So is every slow frame of a page that chooses its own preset, because no calibration then runs.

</details>

## Presets and the governor

The add-on declares its work to the engine as one feature. [wind.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/wind.ts) holds the preset rows. Where the [frame-budget governor](../concepts/quality-presets.md#the-frame-budget-governor) runs, by default on phones and tablets, it lightens them when frames take too long.

| Setting | Low | Medium | High | Ultra | Governor |
| --- | --- | --- | --- | --- | --- |
| `windStepMs`, the time between field steps | 66 | 33 | 33 | 16 | `double`, up to 133 ms |
| `windPressureSteps`, the pressure iterations of a cycle | 8 | 16 | 24 | 40 | `scale` |
| `windGrid`, the grid's texels across each way | 0, no grid | 64 | 128 | 256 | `none` |

Low keeps no grid: every reader works the air out from the steady field. A page that gives `grid` keeps it, whatever the preset says. At Low, that grid steps at Low's own rows: 15 times a second, with 8 pressure steps, on both GPU paths.

That is the cheapest field of any preset, and the governor lightens it as it lightens the others. WebGL2 takes its own step row, 66 ms at every preset, because a step costs far more there.

The grid is one flat slice at the crown's height, with no layered or volume grid. High and Ultra use the flat 128 and 256 grids.

The field's own budget is 0.5, 1.2, 4.9 and 6.25 ms a frame from Low to Ultra.

- While the governor runs, by default on phones and tablets, it lowers the field's share by a quarter at each of its steps, down to a quarter of the budget. The field still moves at the lowest step: the step interval reaches at most 133 ms, and the pressure count stays above zero.
- The overlay row reads the field's cost in a frame, which grows when a slow display owes the field more than one cycle in that frame. This example is the Medium row, with an example GPU time: `wind  gpu 0.62 ms  windStepMs 33 · windPressureSteps 16 · windGrid 64 · budget 1.2 of 1.2 ms · memory 0.1 MiB`.

A preset change that changes the grid makes the grid again at the new size. The new grid takes the steady field and its gusts in its first cycle, and wakes start again. The texture is a new one, and `field.size` is 0 on Low, which keeps no grid. So a reader of your own gives its material both again:

```ts
if (wind.field.texture !== texture) {
  texture = wind.field.texture;
  leaf.setMaps({ wind: texture });
  leaf.setUniform('size', wind.field.size);
}
```

- Make this check once in each frame, before or after `wind.update()`. The old texture lives until the next update, so no frame draws without a texture. If your page already has the most [render passes or views](render.md) that the engine takes, the old grid must go first. The new one then comes one update later. Until then `field.size` is 0 with a texture of its own, and the readers take the steady air. A page that had no grid before the change, such as one that started at Low, has no pass to give up: the field keeps the steady air, with `field.size` 0, until a later preset change makes the grid again. A frame that finds the same texture allocates nothing.
- [`setMaps`](materials.md#changing-the-textures-of-a-custom-material) keeps the material's shaders, so nothing compiles again.
- The grass, the water and the particles of the add-ons make this check themselves, in the call that you make in each frame. The grid of a page's own `grid` option never changes.

## Reading the field in your own WGSL

A material reads the field with one texture. `field.texture` holds the air over `field.origin` and `field.size`. The shader build resolves the engine's library and your project's own modules, and no module of an add-on. So your WGSL holds copies of the add-on's two blocks: the steady field, which every reader shares, and the sampling function. Copy both from [the package's `shaders/field.wgsl`](https://github.com/null3d-engine/null3d/blob/main/packages/wind/shaders/field.wgsl), or open the two blocks below. When more than one of your materials reads the field, put the copies in [a shared module](../guides/custom-shaders.md#share-functions-between-shaders).

<details>
<summary>Technical details: the steady field block to copy (wind-steady)</summary>

```wgsl
#import null3d::noise::{lattice, to_unit, value3}

var wind: texture_2d_array<f32>;

// <wind-steady>
/// The height over which the air slows to the ground, in meters.
const WIND_GROUND_HEIGHT: f32 = 2.0;
/// The distance over which the noise's curl is measured, in noise cells.
const WIND_CURL_STEP: f32 = 0.02;
/// How long a gust that a page sends keeps its strength, in seconds, before the air is steady again.
const WIND_SENT_LIFE: f32 = 8.0;
/// The height that the grid samples at, where the air moves at its full speed. The grid stores the
/// air at this height, and a reader outside the grid's box works it out at the same height, so the
/// two meet at the box's edge.
const WIND_FULL_HEIGHT: f32 = 100.0;
/// How long a long gust takes to rise to its strength, in seconds.
const WIND_SURGE_RISE: f32 = 1.2;
/// How long a long gust takes to fall back to the steady wind, in seconds.
const WIND_SURGE_FALL: f32 = 1.2;
/// The least calm between two long gusts, in seconds.
const WIND_SURGE_REST: f32 = 2.0;
/// The share of the set hold by which one long gust's hold may differ, either way.
const WIND_SURGE_SPREAD: f32 = 0.3;
/// The least share of the turn by which a long gust's heading leaves the wind's.
const WIND_SURGE_LEAST_TURN: f32 = 0.35;

/// The air's settings: its rule of place and time, the preset's gust and the swirl, and the gust
/// that a page sends. The grid's pass takes the first three vectors from its values and solves a
/// sent gust itself; a reader takes all four from its own settings.
struct WindAir {
    /// The time in seconds, the wind's speed and its heading in radians, and how much slower the
    /// air is at the ground.
    time: f32,
    speed: f32,
    heading: f32,
    ground: f32,
    /// The gust's strength, its radius in meters, its wave number and how fast it travels.
    gustStrength: f32,
    gustRadius: f32,
    gustWave: f32,
    gustSpeed: f32,
    /// The swirl's strength, its size, how fast its pattern drifts and its seed.
    swirl: f32,
    swirlScale: f32,
    swirlDrift: f32,
    seed: f32,
    /// The gust a page sent: its ground place in x and z, its strength in meters a second, and the
    /// time it was sent. Its strength is zero until a page sends one, and after it fades.
    sentX: f32,
    sentZ: f32,
    sentStrength: f32,
    sentBorn: f32,
    /// The long gusts: their strength in meters a second, the time from one to the next in
    /// seconds, how long each holds in seconds, and how far each one's heading may turn from the
    /// wind's, in radians. A strength of zero sends none.
    surgeStrength: f32,
    surgeEvery: f32,
    surgeHold: f32,
    surgeTurn: f32,
}

/// One long gust of the schedule: the time it starts, how long it holds, and its heading.
struct WindSurge {
    start: f32,
    hold: f32,
    heading: f32,
}

/// The field's settings read from three value vectors: the air, the gust and the swirl.
fn wind_air(v0: vec4f, v1: vec4f, v2: vec4f) -> WindAir {
    var air: WindAir;
    air.time = v0.x;
    air.speed = v0.y;
    air.heading = v0.z;
    air.ground = v0.w;
    air.gustStrength = v1.x;
    air.gustRadius = v1.y;
    air.gustWave = v1.z;
    air.gustSpeed = v1.w;
    air.swirl = v2.x;
    air.swirlScale = v2.y;
    air.swirlDrift = v2.z;
    air.seed = v2.w;
    // The grid solves a gust that a page sends itself, from the ring of pushes and gusts, so its
    // readers hold no sent gust here.
    air.sentX = 0.0;
    air.sentZ = 0.0;
    air.sentStrength = 0.0;
    air.sentBorn = 0.0;
    // The long gusts blow the same at every place, so the grid holds none: a reader adds them over
    // the grid's air.
    air.surgeStrength = 0.0;
    air.surgeEvery = 0.0;
    air.surgeHold = 0.0;
    air.surgeTurn = 0.0;
    return air;
}

/// The height's factor of the wind: one at the top, and one less the ground's share at the ground.
fn wind_profile(air: WindAir, y: f32) -> f32 {
    return 1.0 - air.ground * exp(-max(y, 0.0) / WIND_GROUND_HEIGHT);
}

/// The stream function of the swirl, in noise cells, at a place and a time.
fn wind_stream(air: WindAir, p: vec3f) -> f32 {
    let drift = air.swirlDrift * air.time;
    let q = vec3f(
        p.x * air.swirlScale + drift + air.seed,
        p.y * air.swirlScale,
        p.z * air.swirlScale + drift * 0.5,
    );
    return value3(q);
}

/// The turn that one gust gives the air at a place, in meters a second: a wave of turns that travels
/// along the heading. The turns are rings about the gust's center and depend only on the distance to
/// it, so a ring of air turns without piling up.
fn wind_gust_wave(air: WindAir, center: vec2f, strength: f32, p: vec3f, height: f32) -> vec3f {
    let g = vec2f(p.x - center.x, p.z - center.y);
    let distance = length(g) / air.gustRadius;
    let reach = distance * distance;
    if (reach >= 9.0) {
        return vec3f(0.0);
    }
    let envelope = exp(-reach) * cos(distance * air.gustWave) * strength * height;
    return vec3f((g.y / air.gustRadius) * envelope, 0.0, -(g.x / air.gustRadius) * envelope);
}

/// The longest that one long gust and the calm after it last, in seconds.
fn wind_surge_longest(air: WindAir) -> f32 {
    return WIND_SURGE_RISE + air.surgeHold * (1.0 + WIND_SURGE_SPREAD) + WIND_SURGE_FALL
        + WIND_SURGE_REST;
}

/// The time from one long gust's slot to the next, in seconds: the set time, or the longest gust
/// and its calm when the set time is shorter. Each slot holds one gust.
fn wind_surge_cycle(air: WindAir) -> f32 {
    return max(air.surgeEvery, wind_surge_longest(air));
}

/// The long gust of slot k. Its start within the slot, its hold and its heading come from
/// integer hashes of the slot and the seed, so every reader works out the same gust. The gusts
/// blow from the two sides of the wind in turn, each at least about a third of the turn from it,
/// so each gust comes from a new direction.
fn wind_surge_of(air: WindAir, cycle: f32, k: i32) -> WindSurge {
    let seed = i32(floor(air.seed));
    let offset = to_unit(lattice(vec3i(k, 1, seed)).x);
    let stretch = to_unit(lattice(vec3i(k, 2, seed)).x);
    let veer = to_unit(lattice(vec3i(k, 3, seed)).x);
    var surge: WindSurge;
    surge.start = f32(k) * cycle + offset * (cycle - wind_surge_longest(air));
    surge.hold = air.surgeHold * (1.0 + WIND_SURGE_SPREAD * (2.0 * stretch - 1.0));
    let side = select(-1.0, 1.0, (k & 1) == 0);
    surge.heading = air.heading + air.surgeTurn * side * (WIND_SURGE_LEAST_TURN + (1.0 - WIND_SURGE_LEAST_TURN) * veer);
    return surge;
}

/// How far a long gust has risen, from 0 to 1, an age in seconds after it starts: a straight rise,
/// the hold and a straight fall.
fn wind_surge_level(age: f32, hold: f32) -> f32 {
    let rise = clamp(age / WIND_SURGE_RISE, 0.0, 1.0);
    let fall = clamp((WIND_SURGE_RISE + hold + WIND_SURGE_FALL - age) / WIND_SURGE_FALL, 0.0, 1.0);
    return min(rise, fall);
}

/// The long gust's pulse: a slow noise in time from 0.8 to 1.2, so a gust swells and eases while it
/// holds.
fn wind_surge_flicker(air: WindAir) -> f32 {
    let at = air.time * 1.3;
    let whole = floor(at);
    let f = at - whole;
    let seed = i32(floor(air.seed));
    let a = to_unit(lattice(vec3i(i32(whole), 4, seed)).x);
    let b = to_unit(lattice(vec3i(i32(whole) + 1, 4, seed)).x);
    return 0.8 + 0.4 * mix(a, b, f * f * (3.0 - 2.0 * f));
}

/// The long gusts' air across the ground, in meters a second. A gust blows the same at every
/// place, so it adds no pile-up to the air. A slot's gust ends before the next slot starts, so only
/// the gust of the time's own slot blows.
fn wind_surge(air: WindAir) -> vec2f {
    if (air.surgeStrength <= 0.0) {
        return vec2f(0.0);
    }
    let cycle = wind_surge_cycle(air);
    let surge = wind_surge_of(air, cycle, i32(floor(air.time / cycle)));
    let level = wind_surge_level(air.time - surge.start, surge.hold);
    if (level <= 0.0) {
        return vec2f(0.0);
    }
    let strength = level * air.surgeStrength * wind_surge_flicker(air);
    return vec2f(cos(surge.heading), sin(surge.heading)) * strength;
}

/// A damped spring's answer, an age in seconds after the air's slope changes by one: zero before
/// the change, then a swing that dies away.
fn wind_spring_kick(age: f32, decay: f32, swing: f32) -> f32 {
    if (age <= 0.0) {
        return 0.0;
    }
    return exp(-decay * age) * sin(swing * age) / swing;
}

/// How far a springy plant leads or trails the long gusts, as air across the ground in meters a
/// second. A plant adds it to the air before it bends, so it overshoots as a gust arrives and
/// swings back past rest as the gust dies. The frequency is the plant's own swing in hertz, and the
/// damping its share of the damping that stops a swing at once. The gust rises and falls in
/// straight lines, and a spring answers each bend of such a line with a swing of its own, so the
/// swing comes from the gusts' times alone and needs no state. The swings of this slot's gust and
/// the one before it may both still move.
fn wind_surge_spring(air: WindAir, frequency: f32, damping: f32) -> vec2f {
    if (air.surgeStrength <= 0.0 || frequency <= 0.0) {
        return vec2f(0.0);
    }
    let omega = 6.2831853 * frequency;
    let decay = damping * omega;
    let swing = omega * sqrt(max(1.0 - damping * damping, 0.01));
    let cycle = wind_surge_cycle(air);
    let now = i32(floor(air.time / cycle));
    let rise = 1.0 / WIND_SURGE_RISE;
    let fall = 1.0 / WIND_SURGE_FALL;
    var v = vec2f(0.0);
    for (var back = 0; back < 2; back = back + 1) {
        let surge = wind_surge_of(air, cycle, now - back);
        let age = air.time - surge.start;
        let top = WIND_SURGE_RISE + surge.hold;
        let lead = rise * (wind_spring_kick(age - WIND_SURGE_RISE, decay, swing)
            - wind_spring_kick(age, decay, swing))
            + fall * (wind_spring_kick(age - top, decay, swing)
            - wind_spring_kick(age - top - WIND_SURGE_FALL, decay, swing));
        v += vec2f(cos(surge.heading), sin(surge.heading)) * lead;
    }
    return v * air.surgeStrength;
}

/// The wind's steady velocity at a world place, in meters a second: the base wind, the gust that
/// travels through it, the long gusts, the swirl, and the gust that a page sent, which travels from
/// its own place. A page's pushes reach readers only through the grid.
fn wind_steady(air: WindAir, p: vec3f) -> vec3f {
    let height = wind_profile(air, p.y);
    let cosHeading = cos(air.heading);
    let sinHeading = sin(air.heading);
    var v = vec3f(cosHeading * air.speed * height, 0.0, sinHeading * air.speed * height);
    let surge = wind_surge(air) * height;
    v.x += surge.x;
    v.z += surge.y;

    let travel = air.gustSpeed * air.time;
    v += wind_gust_wave(air, vec2f(cosHeading * travel, sinHeading * travel), air.gustStrength, p, height);

    // The gust that a page sent: the same wave, from the place it was sent, carried along the
    // heading and fading over its life so the air comes back to its steady state.
    if (air.sentStrength != 0.0) {
        let age = air.time - air.sentBorn;
        if (age >= 0.0 && age < WIND_SENT_LIFE) {
            let sentTravel = air.gustSpeed * age;
            let wane = 1.0 - age / WIND_SENT_LIFE;
            v += wind_gust_wave(
                air,
                vec2f(air.sentX + cosHeading * sentTravel, air.sentZ + sinHeading * sentTravel),
                air.sentStrength * wane,
                p,
                height,
            );
        }
    }

    // The swirl: the curl of one stream function in the ground plane. The function varies slowly,
    // so a short step measures the slope.
    let step = WIND_CURL_STEP / air.swirlScale;
    let front = wind_stream(air, p + vec3f(0.0, 0.0, step));
    let back = wind_stream(air, p - vec3f(0.0, 0.0, step));
    let right = wind_stream(air, p + vec3f(step, 0.0, 0.0));
    let left = wind_stream(air, p - vec3f(step, 0.0, 0.0));
    let scale = air.swirl * height / (2.0 * step);
    v.x += (front - back) * scale;
    v.z -= (right - left) * scale;
    return v;
}
// </wind-steady>
```

</details>

<details>
<summary>Technical details: the sampling block to copy (wind-sample)</summary>

```wgsl
// <wind-sample>
/// The air's steady settings as a reader holds them: the base wind in the first vector, the gust in
/// the second, the swirl in the third, the gust that a page sent in the fourth and the long gusts
/// in the fifth, with the time that the reader's own frame gives.
fn wind_reading(
    base: vec4f, gust: vec4f, swirl: vec4f, sent: vec4f, surge: vec4f, time: f32,
) -> WindAir {
    var air: WindAir;
    air.time = time;
    air.speed = base.x;
    air.heading = base.y;
    air.ground = base.z;
    air.seed = base.w;
    air.gustStrength = gust.x;
    air.gustRadius = gust.y;
    air.gustWave = gust.z;
    air.gustSpeed = gust.w;
    air.swirl = swirl.x;
    air.swirlScale = swirl.y;
    air.swirlDrift = swirl.z;
    air.sentX = sent.x;
    air.sentZ = sent.y;
    air.sentStrength = sent.z;
    air.sentBorn = sent.w;
    air.surgeStrength = surge.x;
    air.surgeEvery = surge.y;
    air.surgeHold = surge.z;
    air.surgeTurn = surge.w;
    return air;
}

/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>
```

</details>

Inside the box, the sampling function gives the air with one texture read. Outside it, it works the air out from the steady field, at the height that the grid samples at. So the two meet at the box's edge, and a plant past the box moves with the air at its own place.

Pushes and a sent gust reach readers as [Costs and limits](#costs-and-limits) says.

```ts
const leaf = ctx.materials.shader({
  wgsl: leafShader,
  textures: { wind: wind.field.texture },
  uniforms: {
    origin: wind.field.origin,
    size: wind.field.size,
    layer: wind.field.texture.layer,
    base: wind.field.air.base,
    gust: wind.field.air.gust,
    swirl: wind.field.air.swirl,
    sent: wind.field.air.sent,
    surge: wind.field.air.surge,
  },
});
let texture = wind.field.texture; // the texture that the material has
```

The first three vectors hold the air's steady settings. They hold the base wind's speed, heading, ground sink and seed, the gust's strength, radius, wave number and speed, and the swirl's shape. A material takes them once, and again after `setBase` or a change to the air. The fourth, `sent`, holds the gust that the page sent last: its place, its strength and the time it was sent. Give it to the material again after each `wind.gust` call. The fifth, `surge`, holds the long gusts: their strength, the time from one to the next, their hold and their turn. Give it to the material again after `setSurges`.

Uniforms hold these numbers in full. A half-float texture rounds the time of a sent gust to a second or more after an hour. A reader that keeps the settings in such a texture should split that time in two. The grass and the water put a multiple of 32 s in `sent`, and the rest in the last number of `swirl`, which the field leaves free. Their shaders add the two.

The pass keeps two states, so the texture is an array. `layer` names the first layer of the newest state, which `field.texture.layer` gives. Give it to the material once and again in each frame, through `setUniform`. That call allocates nothing. After a preset change, `field.texture` can be another texture, so [compare it in each frame](#presets-and-the-governor) and give the new one with `leaf.setMaps({ wind: wind.field.texture })`.

A vertex offset reads the air at the vertex's own place and moves the vertex with it. The material's WGSL declares the field's texture and the uniforms above, then the two sampling blocks, then the offset:

```wgsl
var wind: texture_2d_array<f32>;

struct Uniforms {
    base: vec4f,
    gust: vec4f,
    swirl: vec4f,
    sent: vec4f,
    surge: vec4f,
    origin: vec2f,
    size: f32,
    layer: f32,
}

// The two sampling blocks go here.

fn vertexOffset(input: VertexInput) -> vec3f {
    let place = object.position + input.position;
    // The settings come from the material's five vectors, and the time from the engine's frame.
    let air = wind_reading(
        material.base, material.gust, material.swirl, material.sent, material.surge, frame.time,
    );
    let air_at_place = wind_sample(place, material.origin, material.size, i32(material.layer), air);
    // A plant's top leans more than its foot. The share is meters of lean for each meter a second
    // of air: a steady wind of 4 leans the top of a 1 meter plant by about 0.3 meters.
    return vec3f(air_at_place.r, 0.0, air_at_place.b) * (0.08 * input.uv.y);
}
```

The offset is in the mesh's own space, and the air is in the world's. A plant that is turned or scaled must undo that, or it leans the wrong way. Multiply the offset by `object.normalMatrix` from the right: `return lean * object.normalMatrix;`. The example leaves it out because its cards are not turned.

The box follows the camera, so give the material the field's `origin` and the texture's `layer` in each frame, after `wind.update()`: `material.setUniform('origin', wind.field.origin)`. Do not work the box out from the camera in the shader, because another camera can draw the scene. `field.origin` holds the box's near corner across the ground.

A vertex offset that reads the field orders the pass before every pass that draws the material. The shadows and the motion vectors therefore move with the plant.

Trees and plants sway through such a material. The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) draws the bark of its trees made in code with one custom material, and their leaf cards with a standard material. The bark's vertex offset samples this field's block at each vertex, as the example above does. Its sway fades to nothing at the material's `swayDistance`. So a tree past it stands still, and its far shadow cascades keep their layers.

Nearer plants sway, but by little between two frames. `field.pace(spring, damping, out)` writes the most that the air may do now at any place: its top speed, then how fast it may change in a second. `spring` and `damping` are those of the plant's own swing after a long gust, and a `spring` of 0 leaves the swing out. Turn the two numbers into the most that a tip moves in a second, and give that to the material in each frame. For the material above, whose tips lean by 0.08 meters for each meter a second of air:

```ts
const pace = [0, 0];
onUpdate(() => {
	wind.update();
	wind.field.pace(0, 0, pace);
	plants.setSwaySpeed(0, 0.08 * pace[1]);
});
```

The far shadow cascades then draw in their turns, and more often only while a gust moves the shadows by a texel or more ([Update rates](../concepts/shadows.md#update-rates)).

A tree loaded from a glTF file sways the same way: give its meshes such a material with `setMaterial`. The grass package, [`@null3d/grass`](grass.md), reads the field for its blades. Its `swayDistanceFor(preset)` gives each quality preset's sway distance.

Every reader takes the field as a plain texture and its box, so it needs no code from this add-on. A page's own material reads it, as the forest demo's does. The grass package's blades read it, and the water add-on's `wind` option lifts a water surface. They read the same sampling block, and each copy costs the reader one of its material's six texture slots. Tests hold the readers' blocks equal to this page's.

## Costs and limits

- The pass fills one `rgba16float` texture of `grid` by `grid` texels, and holds two states of it. A reader spends one texture slot on it.
- One cycle takes the preset's pressure steps and two more runs, the advection and the projection. The add-on runs one cycle for each step interval that the sketch time owes, so a page at sixty frames a second runs one cycle a frame at a 16 ms step.
- A live frame runs at most the cycles that a frame of a fifteenth of a second can owe: 2 at a 66 ms step, 3 at 33 ms and 5 at 16 ms. Any frame longer than that runs those cycles and drops the rest, so a slow frame never makes the next frame owe more.
- On a device whose frames take longer than a fifteenth of a second, the grid's air runs slower than the sketch's time. The grid follows the pushes and the gusts more loosely there. A push leaves a fainter wake, which travels and fades more slowly. The steady field, and every reader past the box, keep the sketch's time. A frame there runs at most 2 cycles at Low's step, so the field adds at most 20 runs of the pass to it.
- A vertex inside the box costs one texture read. A vertex outside it costs the steady field's arithmetic instead: four reads of the engine's value noise, with a few trigonometric and exponential calls.
- A WebGL2 device whose float targets fail the engine's probe cannot hold the grid, so it keeps no pass. There `field.size` is zero and a reader's samples are the steady field worked out, so a plant still moves. The texture it declares holds a single black texel that it never reaches.
- With no grid, every reader works the steady field out: the base wind, the swirl, the preset's own traveling gust, the gust that a page sends and the long gusts. A reader takes the sent gust in the fourth vector of its settings, so the surface, the leaves or the blades it draws answer it. The sent gust travels from the place it was sent and fades over 8 s. A push reaches readers only through the grid, so a point with no grid, or beyond the box, reads no push. A sent gust reaches every reader, through the grid inside the box and the steady field outside it.
- A held frame runs at most ten seconds of air, and a longer hold skips the air before that.
- Long gusts cost a reader at most five integer hashes and a sine and a cosine at each vertex, and nothing while `setSurges` is off. A plant's swing works out the gusts of two slots: at most six more hashes, eight exponentials and twelve sines or cosines.
- The add-on makes no object of its own in a frame, and its texture exists only while something reads it. `read` sends one request to a job worker and takes the task's promise; [field-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/wind/src/field-task.ts) and [the wind crate](https://github.com/null3d-engine/null3d/tree/main/crates/null3d-wind-wasm) hold the walk. The engine's repository measures the bytes with `bun run bench:allocation --wind`.

<details>
<summary>Technical details: what the calls allocate</summary>

Where the page shares its memory, the worker writes the answer in place; otherwise the answer comes back as one buffer. The add-on's WebAssembly holds the walk over the pushes and the places, so a page's own motion costs the sketch's thread one message and one copy of the answer. Each fraction that the add-on works out reaches a call in an array that the add-on made once, so a call the browser does not inline boxes none of them.

</details>

## Errors

`read` throws an `Error` whose code runs from E2400 to E2402:

- E2400: `points` holds a number of values that is not a multiple of three.
- E2401: a call names more than 5,400 places. Ask the rest in the next frame.
- E2402: `out` holds fewer numbers than the places take.

## Related pages

- [Grass](grass.md): reads the field for its blades.
- [Water](water.md): its `wind` option lifts a water surface.
- [Materials](materials.md): a custom material's vertex offset reads the field.
- [Add-on feature descriptions](features.md): the feature that declares the field's work.
- [Quality API](quality.md): the presets that set the field's grid and steps.
- [Plants in the field](https://github.com/null3d-engine/null3d/tree/main/examples/vegetation-wind): a grove of oaks, birches and firs that sway in the field. The plant material lives in the shared helper [`examples/lib/sway.ts`](https://github.com/null3d-engine/null3d/blob/main/examples/lib/sway.ts), which the sketch imports.

## API reference

[The API reference](reference/wind.md) lists every export of this page with its type and description. The engine's doc comments make it.
