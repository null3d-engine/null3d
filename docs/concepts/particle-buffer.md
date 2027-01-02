---
id: concepts/particle-buffer
title: The particle buffer
summary: "What a particle buffer holds: its 32-byte records, its values and its frame's values; how an emitter or sketch code writes births into it; and the limits that it meets."
---

# The particle buffer

A particle buffer is a scene object and a flat table of particle records. A record is written once, when a particle is born. The GPU then works out where that particle is and how it looks at its age, in closed form. No pass moves the particles, so a frame at a given time looks the same whatever frames came before it, on WebGPU and on WebGL2. The closed form is in [particle.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/particle.wgsl).

<details>
<summary>Technical details: The particle buffer at a glance</summary>

```mermaid
flowchart LR
    emitter["The core's emitter, or sketch code,<br/>writes a record for each particle born"] --> records[("The record table<br/>32 bytes for each particle")]
    frame["The frame's time and record count"] --> draw
    records --> draw["One instanced draw<br/>in the transparent pass"]
    draw --> vertex["The vertex shader works out<br/>each particle at its age"]
    vertex --> screen["Quads on screen"]
```

</details>

The `@null3d/particles` add-on builds its systems from buffers. Its emitters, bursts and sub-emitters decide where and when particles are born, then write the records in the engine's core ([Architecture](architecture.md)). Use the add-on for most work. The null3D agent skills always use the add-on. This page covers the buffer itself, for an emitter that the add-on does not fit.

## What the buffer holds

| Part | Size | What it is |
| --- | --- | --- |
| The object | one scene object | Its place, turn, scale, layers, visibility and bounds. Birth places are in its space, so moving the object moves every particle. |
| The records | 32 bytes for each of `capacity` | One record for each particle that the buffer holds at once. |
| The values | 608 bytes | The motion and the look of every particle of the buffer, and the wind field when it names one. It uploads when `set` or `setWind` changes it. |
| The frame's values | 20 bytes | The time, the record count, the time shift and the wind texture's number. The sketch or the core's emitter writes the time and count; `setWind` writes the wind texture's number. |
| The emitter | a block of numbers | The settings and the frame's numbers of an emitter in the core, when the buffer has one. |

Each frame's values have a slot of their own. `buffer.frame` is a view of these five numbers.

| Slot | Meaning | Who writes it |
| --- | --- | --- |
| 0 | The buffer's time in seconds. | The sketch, or the core's emitter. |
| 1 | How many records from the first the draw reads. | The sketch, or the core's emitter. |
| 2 | The first record that still counts from the old time base. | The core's emitter or the sketch, when it moves the time base. |
| 3 | The seconds to take off the birth times of those records. | The core's emitter or the sketch, when it moves the time base. |
| 4 | The wind texture's number. | `setWind`. |

<details>
<summary>Technical details: how the time base moves</summary>

Birth times are 32-bit floats, so their precision falls as the buffer's clock grows. Moving the time base rewrites the birth times on the new base, and `frame[2]` tells the shader how far that move has reached. The shader takes `frame[3]` off the birth time of each record from `frame[2]` up. So a record that the move has not reached still draws at its right age. The call `shiftRecords(from, to, seconds)` takes whole seconds off the birth times of rows `from` to `to`, and marks those rows for the next upload. The core's emitter moves its base after 1,024 seconds, by the seconds since the old base less its longest lifetime and one second, rounded down. It moves 16,384 records in each frame, so no frame uploads every record.

</details>

The engine gives the object one material, with the particle shading. It blends and writes no depth. The material takes a `map` for the particles' texture, and without one each particle is a soft round dot. The `blending` option is additive or normal, and it defaults to additive. `layers` chooses the layers that the buffer draws on.

## A record

A record is eight 32-bit numbers, or 32 bytes.

| Bytes | Contents |
| --- | --- |
| 0 to 11 | The birth place: x, y and z in the object's space. |
| 12 to 15 | The birth time, in the buffer's seconds. |
| 16 to 27 | The start velocity: x, y and z in the object's space. |
| 28 to 29 | The lifetime in seconds, as a 16-bit float. |
| 30 to 31 | A 16-bit seed, from 0 to 65,535. |

The seed picks the particle's random size, turn, spin, color and first flipbook frame. Two particles of one buffer get their own values from their own seeds. Call `write(index, record, seed)` with the eight numbers in that order: place, birth time, velocity, lifetime. The seed is the third argument. The record and its calls are in [particles.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/particles.ts).

## Write into the buffer

The sketch below writes a fountain straight into a buffer, and the GPU moves every particle.

```ts
const buffer = await scene.createParticleBuffer({
  capacity: 2_048,
  gravity: [0, -9.8, 0],
  size: [0.03, 0.07],
  colors: ['#ffd28a', '#ff6a2a'],
  alphaOverLife: [1, 0],
});
// Bounds around the particles, so a view that holds them draws them.
buffer.object.setBounds([0, -2, 0], 8);
```

The update loop writes the frame's births:

```ts
const record = new Float32Array(8); // made once, never resized
const frame = buffer.frame;
let born = 0;

return {
  onLateUpdate(dt) {
    // About 240 births a second, at even times through the frame.
    const count = Math.min(Math.round(dt * 240), 512);
    for (let n = 0; n < count; n++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 1 + Math.random() * 1.5;
      record[0] = 0;
      record[1] = 0.1;
      record[2] = 0;
      record[3] = time.now - dt + ((n + 0.5) * dt) / count;
      record[4] = Math.cos(angle) * speed;
      record[5] = 3 + Math.random();
      record[6] = Math.sin(angle) * speed;
      record[7] = 1.5;
      buffer.write(born % capacity, record, born & 0xffff);
      born++;
    }
    frame[0] = time.now;
    frame[1] = Math.min(born, capacity);
    buffer.commit();
  },
};
```

Await the creation in the setup, because the first call downloads the particle code. If the code does not download, the promise rejects with [E1406](../errors/E1406.md).

Make the record array once. Every birth is then a write into engine memory, so a frame allocates nothing. The frame array is a view into that memory: take it once and assign its numbers. The count in `frame[1]` stops the draw at the rows that hold a record ([Layout in practice](#layout-in-practice) explains).

`commit()` marks the records written since the last call for the next frame's upload. A call in every frame is enough: writes that continue the run are marked there, and a write elsewhere marks its range at once.

The birth time counts from `frame[0]`, which must rise with the frame's time. Keep it smooth: a jump in the time makes every particle jump in its life.

`set(values)` changes the motion and the look for every particle from a later frame on. It takes the same options as creation.

`buffer.object` gives the object for every other object call. Move it, turn it, scale it, set its layers and visibility, or give it bounds. The bounds must cover the particles. Without bounds of your own, the object keeps a point at its origin, and a view that loses that point loses the whole buffer.

`buffer.destroy()` frees the records, the GPU buffers and the object.

### Write many births in one call

Call `writeRecords(block, count, first)` to write many births in one call. The block holds nine numbers for each birth: the eight above and the seed. Row `first` takes the first birth, and the rest follow, wrapping at the capacity.

The engine packs the records and marks them, so the sketch's loop fills the block and the call writes it. Pass a block that stays the same size from frame to frame, which keeps the engine's room for it.

### Long runs

Birth times are 32-bit floats, so their precision falls as the buffer's time grows. The core's emitter moves its time base by itself. A sketch that writes its own records moves its own, after about 1,024 seconds. The fountain example above does not, so its particles lose precision in a long run.

To move the base, pick whole seconds `S`, at most `frame[0]` less the longest lifetime. A small buffer moves it in one frame, after the frame's births:

1. Call `buffer.shiftRecords(0, count, S)`, where `count` is `frame[1]`.
2. From then on, take `S` off the time that you write in `frame[0]` and in each birth.

A large buffer spreads the move over frames, so no frame uploads every record:

1. Set `frame[3]` to `S` and `frame[2]` to 0. Take `S` off `frame[0]` from then on.
2. In each frame, call `shiftRecords(frame[2], end, S)` for a share of the records, then set `frame[2]` to `end`.
3. A birth that you write at a row at or past `frame[2]` counts from the old base: add `S` to its time.
4. When `frame[2]` reaches the count, set `frame[2]` and `frame[3]` to 0.

## Layout in practice

The records are one table, with a row for each particle that the buffer holds at once. An index from 0 to `capacity - 1` names a row. The buffer keeps no list of live particles. The shader reads each record's birth time and lifetime, so a particle draws nothing before its birth and nothing after its death.

`frame[1]` says how many records from the first the draw reads, at most the capacity. Set it to the number of rows that hold a record, so rows that the sketch never wrote do not draw. Rows past the count draw nothing even when they hold a live particle. Once the count reaches the capacity, every row runs the vertex shader in every frame. A record past its life leaves before it makes a quad.

An emitter usually fills the table in order, as the fountain example does, and then writes over the oldest rows. A capacity that fits the rate over the longest lifetime keeps that safe. A write over a row whose particle is still alive ends that particle early.

A buffer draws as one blended object. Its particles keep the order of their records, and the engine does not sort them among themselves. Additive blending needs no order, which suits most effects. With normal blending, keep the particles faint and soft, as smoke is.

## An emitter in the core

A buffer can also emit. Configure an emitter once, and the core writes a frame's records in one call. The particles add-on uses this path. The core makes every record of the frame. It plans and fires the sub-emitters, and moves the time base. The sketch runs no loop over the births. The core's draw of the buffer is in [particles.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/particles.rs).

```ts
buffer.configureEmitter({
  seed: 7,
  shape: { type: 'sphere', radius: 0.1 },
  speed: [2, 4],
  lifetime: [0.6, 1],
  bursts: [{ time: 0, count: 20 }],
  subEmitters: [{ buffer: sparks, on: 'death', count: 4 }],
});

// In each frame, after the objects have their world places. The five numbers are the frame's
// start and end, its rate, and 1 or 0 for whether it emits and whether it is a prewarmed first
// frame. Make the array once: a fraction passed as a call argument is boxed.
const emitNumbers = new Float64Array(5);

emitNumbers[0] = time.now - dt;
emitNumbers[1] = time.now;
emitNumbers[2] = 200;
emitNumbers[3] = 1;
emitNumbers[4] = 0;
buffer.emitFrame(emitNumbers);
```

`configureEmitter` takes the seed and the shape: point, sphere, cone, box or disc. It also takes the direction and its spread, with the speed and lifetime ranges. A velocity, the bursts, the duration, the loop, the followed object and the sub-emitters follow. The engine keeps the motion and the values, so the core's events follow the same closed form as the shader.

`emitFrame(numbers)` writes the rate's births and the bursts between the frame's two times. It fires the sub-emitters that fall due by the end. It moves the time base when the time calls for it. `emitBurst(count, at, velocity)` writes particles at once. `emitted` counts the particles that the emitter has made.

The core gives the object its culling sphere after each frame. The sphere covers the births of the last two lifetimes, grown by how far a particle can move, and holds a quarter more. Births that grow a little at a time keep the same sphere. The sphere changes when the births pass it, or when the births' box shrinks below four fifths of the radius the sphere was given with. A system such as the add-on's follows a moving object with `setEmitterFollow`, and gives each sub-emitter's world place with `setEmitterEvents`.

## The wind field

`setWind(field, time)` gives the buffer a field of air, as the wind add-on's field is, or removes it with `undefined`. Call it once per frame for a field: the box follows the camera and the texture's newest state moves. The vertex shader samples the field once for each particle, at the place where the particle passes. The field's air replaces the fixed `wind`. `time` is the sketch time, which the field's gust and swirl read. A buffer without a field binds one texel and takes no read.

![A row of dust carried sideways across the floor by the wind field.](../images/concepts/particle-buffer/particles-wind-field.webp)

Left: the field off. Right: the same scene with the field on; look at the dust row.

## What a frame sends

- The records written since the last frame, in up to four ranges. The first frame after creation sends the whole table. A fifth range merges with the nearest of the four, so writes scattered across the table send a wider range.
- The values, 608 bytes, only after `set` or `setWind` changes them.
- No other data uploads in a frame. The renderer reads the frame's values from the buffer's memory, then writes one small block for each view with the object's matrix and the shift.

A frame's upload therefore grows with the births it writes. The number of particles alive does not change it. The GPU still works out each record that the count covers, in every frame and in every view.

## Limits

- The capacity is a whole number from 1 to 4,194,304. Another value throws [E1108](../errors/E1108.md).
- A scene holds 256 particle buffers. Another throws [E1108](../errors/E1108.md).
- The engine's memory holds 32 bytes for each record, and the GPU holds a copy of the same bytes. A buffer that cannot get its memory throws [E1109](../errors/E1109.md).
- The count is rounded down to a whole number, at most the capacity. A count that is not finite, or that is 0 or less, draws nothing.
- The lifetime is a 16-bit float with about three digits of precision, rounded down. One above 65,504 seconds stores as 65,504. One below about 0.00003 seconds stores as zero, so the particle never draws.
- Birth times are 32-bit floats, so their precision falls as the buffer's time grows. The core's emitter moves its time base by itself. A sketch that writes its own records moves its own after about 1,024 seconds, as [Long runs](#long-runs) shows. The fountain example does not.
- A buffer with a map draws nothing in a frame where the map's image is not yet on the GPU.
- The `softness` value fades particles out over that distance, in meters, where they near the surfaces behind them ([Soft particles](../api/particles.md#soft-particles)). A value above 0 makes the camera copy its opaque depth in each frame, which is one full-screen pass. The Low preset turns soft particles off. The [particles demo](https://github.com/null3d-engine/null3d/tree/main/examples/particles) sets a softness of 0.25 on its campfire flames, so they meet the ground softly.
- The particles cast no shadow. Lights reach them only with the `lit` option ([Lit particles](../api/particles.md#lit-particles)). A raycast against the object tests its one triangle at the origin, which has no area, so it never hits a particle.
- After `destroy()`, the buffer's calls and arrays throw.

## Related pages

- [Particles](../api/particles.md): the add-on that makes systems from this buffer, with emitters and sub-emitters.
- [The particles demo](https://github.com/null3d-engine/null3d/tree/main/examples/particles): the campfire glade draws its flames, embers and smoke from particle buffers.
- [Instances and batching](instances.md): typed arrays that sketch code writes, row by row.
- [Culling](culling.md): how the engine culls the buffer by its object's bounds.
- [GPU tiers and backends](backends.md): the two paths that draw the same particles.
