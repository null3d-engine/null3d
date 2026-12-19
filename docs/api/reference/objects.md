---
id: api/reference/objects
title: "Objects and transforms: API reference"
generated: true
summary: "Every export of the Objects and transforms API, from the engine's doc comments."
---

# Objects and transforms: API reference

> [Objects and transforms](../objects.md) explains these exports. The engine's doc comments make this page.

## `Group`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `Group`, which extends `Object3D`.

An empty node, for hierarchy.

## `Mesh`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `Mesh`, which extends `Object3D`.

A drawn object: a mesh and a material.

| Member | Description |
| --- | --- |
| `readonly shaderId: number` | The number that a custom material's WGSL reads as `object.id` for this mesh. No other live mesh or batch has it. Pass it to a uniform to pick out this mesh in a shader. It is 0 once the mesh is destroyed. |
| `setMorphWeight(target: number \| string, weight: number): void` | Sets how far the mesh moves toward one of its morph targets, from the next frame: 0 keeps the target's shape out, 1 adds all of it, and other numbers scale it. `target` is the target's number, from 0, or its name. A clip that animates the weight blends its own value with this one while it plays, and this one holds when no clip moves it. A WebGL2 device draws a preset's count of each mesh's largest weights (the `morphTargets` quality setting). Throws E1218 for a target that the mesh does not have, and E1203 for a weight that is not a finite number. |
| `getMorphWeight(target: number \| string): number` | The weight of one of the mesh's morph targets, as `setMorphWeight` or the model's file set it, without what a playing clip adds. Throws E1218 for a target that the mesh does not have. |
| `destroy(): void` | Removes the object at the next frame, and frees its morph weights. Its children become roots. |
| `setMaterial(material: Material): void` | Changes the material from the next frame. |
| `setMesh(mesh: MeshGeometry): void` | Changes the shape from the next frame. The mesh's bounds replace the object's, so call `setBounds` again after this when the object needs bounds of its own. |
| `setCastShadows(cast: boolean): void` | Makes the mesh cast the shadows of the lights that cast them, or stop. The default is false. A change rebuilds the engine's tables of what it draws, as a new material does. |
| `setReceiveShadows(receive: boolean): void` | Makes shadows fall on the mesh, or stop. The default is false. Unlit materials show no shadows. A change rebuilds the engine's tables of what it draws, as a new material does. |
| `setOutlined(outlined: boolean): void` | Draws an outline around the mesh, or stops. The outline shows while `post.set({ outline })` turns outlines on, and every outlined mesh takes its settings. The default is false. A change rebuilds the engine's tables of what it draws, as a new material does. |
| `setOccluder(occluder: boolean): void` | Makes the mesh block the view, or keeps it from blocking. On WebGL2, while the `softwareOcclusion` quality setting is on, the job workers draw each blocker into a small depth buffer every frame, and the engine skips every object that lies wholly behind the blockers. Only meshes marked true block there, and the meshes of a model file that the asset tool gave blockers. Mark large, solid meshes that hide much of the scene, such as buildings and walls, whose mesh has at most 4,096 triangles. A mesh that the asset tool gave a blocker draws that blocker instead, a few boxes inside the mesh, whatever the mesh's own size. A blocker's mesh must lie inside what the object draws, as the object's own mesh does. On WebGPU, while the `gpuOcclusion` setting is on, every opaque mesh may block without a mark: the GPU draws the depth of those that showed in the last frame and look large on the screen, and skips every object wholly behind them. False keeps the mesh from blocking there too. Objects that blend, cut holes with an alpha mask or use a custom material never block, whatever this says, nor do skinned ones on WebGL2. A change needs no rebuild of the engine's tables. |
| `setRenderOrder(order: number): void` | Sets the order in which the mesh draws among blended objects, lower first. Objects of one order draw farthest first. The default is 0. The engine orders opaque and masked objects itself. |
| `setLevelBias(bias: number): void` | Raises or lowers the threshold that picks this mesh's levels of detail, as the inverse of Godot's `lod_bias`: a Godot bias of 2 is about a null3D bias of 0.5. A bias above 1 makes every switch happen nearer, so the object draws coarser levels. A bias below 1 keeps its detail, which a hero object wants. The bias multiplies the threshold of the level switches and of the distance at which the object hides, so both move by the same factor. The default is 1. The object's mesh needs levels (`setLevels`). A change rebuilds the engine's tables of what it draws, as a new material does. Throws E1203 for a value that is not finite, and E1108 for a bias of 0 or below. |
| `setDrawRange(start: number, end: number): void` | Sets the distances between which the mesh draws, as Godot's visibility range and Bevy's `VisibilityRange` do: nothing nearer than `start`, which is 0 for none, and nothing past `end`, which is `Infinity` for none. Each edge fades over a short band, so a mesh that fades in or out does not pop. A mesh whose bounds leave the range costs no draw at all. The default draws at every distance. The `lodFade` quality setting turns the bands off on Low. Throws E1203 for a start that is not finite, or an end that is neither finite nor `Infinity`. Throws E1108 for a start below 0 or an end not above the start. |
| `setFrustumCulled(culled: boolean): void` | With false, the engine draws the mesh even where its bounds are out of view. The default is true. For vertices that a shader moves, larger bounds from `setBounds` cost less. |

## `Object3D`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `Object3D`.

A node in the scene: position, rotation and scale, a parent, visibility.

| Member | Description |
| --- | --- |
| `readonly name: string` | The name from the create options, or an empty string. |
| `describe(): string` | The object's name and slot, as error messages show them. |
| `setPosition(x: number, y: number, z: number): void` | Sets the position relative to the parent. |
| `setPose(position: Vec3Like, rotation?: QuatLike): void` | Sets the position and, when `rotation` is given, the rotation (a quaternion, x y z w), each from an array of numbers. A caller that keeps a pose in arrays of its own writes it this way: passing an array crosses the call without a number, where a number passed to a setter that the browser does not inline becomes an object of its own. The controls write a camera's pose so in every frame. |
| `setRotation(x: number, y: number, z: number, w: number): void` | Sets the rotation as a quaternion (x, y, z, w). |
| `setRotationEuler(x: number, y: number, z: number, order: EulerOrder = 'XYZ'): void` | Sets the rotation from Euler angles in radians, turned about the axes in `order`. |
| `setScale(x: number, y: number, z: number): void` | Sets the scale on each axis. |
| `lookAt(x: number, y: number, z: number): void` | Turns the object toward a point. The point is in the parent's space: for a root object that is the world. Under a parent that is moved, turned or scaled, convert a world point with the parent's inverse world matrix first. |
| `rotateX(angle: number): void` | Turns the object by `angle` radians about its own X axis. |
| `rotateY(angle: number): void` | Turns the object by `angle` radians about its own Y axis. |
| `rotateZ(angle: number): void` | Turns the object by `angle` radians about its own Z axis. |
| `translate(x: number, y: number, z: number): void` | Moves the object by (x, y, z) along its own axes. The object's rotation turns the vector, and its scale leaves it as it is, so `translate(0, 0, -1)` moves a camera 1 m forward. |
| `getPosition(out: Vec3Like): void` | Copies the position relative to the parent into `out`. |
| `getRotation(out: QuatLike): void` | Copies the rotation relative to the parent into `out`, as a quaternion (x, y, z, w). |
| `getWorldPosition(out: Vec3Like): void` | Copies the world position of the frame that last ran into `out`. |
| `getWorldQuaternion(out: QuatLike): void` | Copies the world rotation of the frame that last ran into `out`, as a quaternion (x, y, z, w). It is the rotation part of the world matrix, which `mat4.decompose` splits off. |
| `getWorldMatrix(out: Mat4Like): void` | Copies the world matrix of the frame that last ran into `out`: 16 numbers, column by column, as `mat4` holds them. Its translation keeps full precision far from the origin when `out` is a plain array or a `Float64Array`. |
| `setParent(parent: Object3D \| null, options?: ParentOptions): void` | Moves the object under another, or to the root with null, from the next frame. By default it keeps its position, rotation and scale relative to the parent, so its place in the world changes with the new parent. With `keepWorld: true` it keeps its place in the world instead. |
| `getParent(): Object3D \| null` | The object's parent, or null for a root object. A destroyed parent leaves the object a root object. |
| `setVisible(visible: boolean): void` | Hides or shows the object and everything under it. |
| `setLayers(mask: number): void` | Puts the object on the layers of a 32-bit mask: bit n puts it on layer n, so `1 << 2` is layer 2 and `0b101` is layers 0 and 2. A camera draws the object only when their masks share a layer. The object's children keep their own layers. A new mask needs no rebuild. |
| `getLayers(): number` | The object's layer mask, as `setLayers` or its create options set it: bit n puts it on layer n. |
| `setDynamic(dynamic: boolean): void` | Makes the object dynamic or static from the next frame. See `NodeOptions.dynamic`. |
| `animator(): Animator` | The object's animator, which plays the clips of the model that created the object. An object without animation clips has none, and the call throws. |
| `destroy(): void` | Removes the object at the next frame. Its children become roots. |
| `on(type: ObjectEventType, handler: ObjectEventHandler): void` | Calls `handler` for each pointer event of `type` on the object: 'click', 'pointerdown', 'pointerup', 'pointermove', 'pointerenter' or 'pointerleave'. An event on a child goes on to its parents, so a handler on a model's group hears clicks on all its parts. The engine casts a ray from the frame that was on screen at each event, against objects where they are now. Handlers run on the sketch's thread at the start of the next frame, before `onUpdate`. |
| `off(type: ObjectEventType, handler: ObjectEventHandler): void` | Removes a handler that `on` added for events of `type`. |
| `setBounds(center: Vec3Like, radius: number): void` | Replaces the object's bounding sphere, which culling and the light's hero shadow test, with a sphere of your own: `center` relative to the object's origin, and `radius`, both before the object's scale. Use it when a shader moves vertices outside a mesh's sphere. A mesh takes its mesh's sphere at first, and `setMesh` gives that back; a group has none, so it needs a sphere of its own wherever one is read, as the hero shadow that names it reads it. In development builds, throws E1203 for a value that is not finite, and E1108 for a negative radius. |

## `ParentOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `ParentOptions`.

Options for `setParent`.

| Member | Description |
| --- | --- |
| `keepWorld?: boolean` | True keeps the object's place, rotation and size in the world: the engine gives it the position, rotation and scale that do that under the new parent. The default, false, keeps the values relative to the parent. |

## `Quat`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

```ts
type Quat = readonly [number, number, number, number];
```

A rotation as a quaternion (x, y, z, w).

## `Vec3`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

```ts
type Vec3 = readonly [number, number, number];
```

A vector (x, y, z).
