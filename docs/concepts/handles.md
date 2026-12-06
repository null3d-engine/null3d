---
id: concepts/handles
title: Handles and objects
summary: "30-bit handles; wrapper objects; stale-handle errors; keeping per-object data in your own arrays."
---

# Handles and objects

Every mesh, camera, group and light in null3D has a handle: a small integer that names it. The object's data lives in shared arrays, one array per field, and the handle's slot number is the object's index into each array.

<details>
<summary>Technical details: Handles and objects at a glance</summary>

```mermaid
flowchart LR
    handle["Handle<br/>a 30-bit integer"] --> slot["Slot index<br/>20 bits"]
    handle --> gen["Generation<br/>10 bits"]
    slot --> arrays["Shared arrays, one per field<br/>positions[slot * 3]<br/>rotations[slot * 4]<br/>scales[slot * 3]"]
    gen --> check["Development builds:<br/>catch use after destroy"]
```

</details>

## What a handle holds

A handle packs two numbers into 30 bits:

| Part | Bits | Purpose |
| --- | --- | --- |
| Slot index | 20 | The object's row in the data arrays. 20 bits give room for 1,048,575 objects, lights and cameras included, which is the most that a scene holds. A scene starts with room for fewer and grows as it needs: [Scene limits](../api/scene.md#limits). |
| Generation | 10 | A counter that changes when the slot's object is destroyed, so the engine can tell an old handle from the handle of a new object in the same slot. |

Each instance in an instance batch is a row of that batch, with no handle of its own. The limit therefore does not cap instance counts.

Handles are 30 bits because Chrome's JavaScript engine stores integers of up to 31 bits, sign included, directly in the value, with no memory allocation. A handle therefore never creates garbage, even in a loop that runs every frame. [handle.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/handle.rs) holds the layout and the generation check.

## Wrapper objects

`Mesh`, `Camera`, `Group` and the light classes are small classes that hold the scene and a handle ([scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts)). The engine creates one wrapper per object, at the moment you create the object, so frames allocate no wrappers.

```ts
const crate = scene.createMesh({
  mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
  material: materials.standard({ color: '#b5651d' }),
  position: [0, 0.5, 0],
});
crate.setPosition(2, 0.5, 0);

const out = new Float32Array(3); // made once, in the setup

// In onUpdate, from the second frame on:
crate.getWorldPosition(out); // writes into out, allocates nothing
```

Setters such as `setPosition`, `setRotation` and `setScale` write straight into the shared arrays. Getters take an output array, so a hot path allocates nothing. The engine adds a new object to the scene when it processes the frame, after `onUpdate` returns. Read the object's world position in that frame's `onLateUpdate`, or from the next `onUpdate` call on. An earlier read throws no error, but it does not give the object's position.

Each kind of object has its own class. Passing a mesh where the engine expects a camera, as in `scene.setActiveCamera(crate)`, fails at compile time.

## Slots stay put

A slot keeps its index until its object is destroyed. The engine reuses freed slots for new objects, but it never moves an object into another slot to close a gap. Error messages name an object by its name and slot, such as `"Crate" (slot 7)`, and `describe()` returns the same text.

<details>
<summary>Technical details: what a slot holds</summary>

Each slot holds the object's position (3 floats), rotation as a quaternion (4 floats) and scale (3 floats). It also holds the parent's slot, flags, the layer mask, the grid cell, and the mesh and material IDs. The last fields are the render order and the center and radius of the object's bounding sphere.

</details>

## Stale handles

When you destroy an object, its slot's generation changes. A handle you kept from before the destroy no longer matches:

```ts
crate.destroy();
crate.setPosition(0, 0, 0); // development build: throws E1101
```

In development builds, every call on an object apart from `describe` checks that the object still lives. A call on a destroyed object throws an `EngineError` with the code [E1101](../errors/E1101.md), which names the object and the frame it was destroyed in. Release builds leave this check out, so a transform setter costs only its memory writes.

A call on a destroyed object never changes the object that takes its slot, in any build. The call is still a bug in your sketch, so find it in a development build.

<details>
<summary>Technical details: what each build does with a destroyed object</summary>

Slot 0 is never used, so handle 0 means no object. When you destroy an object, its wrapper's setters switch to row 0. Its handle gets a generation that no live object gets, so it never matches a later object in its slot. In a release build, its setters then write to that unused row, and its light setters reach no light. A second `destroy()` frees nothing.

The engine core checks the generation of each change that waits for the next frame, and logs E1101 for a change to a destroyed object.

</details>

An instance batch's arrays throw [E1101](../errors/E1101.md) in every build once the batch is gone. The world getters throw it in every build from the frame after the destroy, and at once in development builds.

## Keep per-object data in your own arrays

A handle names engine data. Keep per-object state, such as velocity or health, in your own typed arrays, indexed the way your sketch counts objects. For an instance batch, index them by row:

```ts
const drones = scene.createInstances(droneMesh, 5_000, { material: droneMaterial, dynamic: true });
const velocity = new Float32Array(drones.count * 3); // your data, one row per drone
```

Your loops then read your arrays and write the engine's arrays, and neither side allocates.

## Related pages

- [Objects and transforms](../api/objects.md): every call on a mesh, camera or group.
- [Static and dynamic objects](static-dynamic.md): when a write reaches the GPU.
- [Instances and batching](instances.md): rows instead of handles, for many copies of one mesh.
- [Architecture: threads and the frame](architecture.md): where the shared arrays live.
- [Wrapper objects and setters](https://github.com/null3d-engine/null3d/tree/main/examples/objects): crates move with setters between a turntable and the stage.
- [Per-object data in your own arrays](https://github.com/null3d-engine/null3d/tree/main/examples/math): a drone swarm keeps a weight for each of its 300 rows.
