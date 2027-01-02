---
id: api/reference/scene
title: "Scene: API reference"
generated: true
summary: "Every export of the Scene API, from the engine's doc comments."
---

# Scene: API reference

> [Scene](../scene.md) explains these exports. The engine's doc comments make this page.

## `ChunkRowData`

Source: [packages/engine/src/scene/chunk-rows.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/chunk-rows.ts).

Interface `ChunkRowData`.

One chunk's rows, in the order that a coarser level keeps: its count, and its arrays.

| Member | Description |
| --- | --- |
| `readonly count: number` | The number of rows. Every array holds this many entries. |
| `readonly positions: Float32Array` | The rows' positions, three floats each. |
| `readonly rotations: Float32Array` | The rows' rotations as unit quaternions, four floats each. |
| `readonly scales: Float32Array` | The rows' scales, three floats each. |
| `readonly colors: Float32Array` | The rows' linear RGBA colors, four floats each. |
| `readonly coverage: Float32Array` | The share of the chunk's surface that each prefix covers, at the prefix lengths that halve every two steps: index 0 is the whole chunk. The add-on measures it when it cuts the chunk. |

## `ChunkRowWriter`

Source: [packages/engine/src/scene/chunk-rows.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/chunk-rows.ts).

Class `ChunkRowWriter`.

Packs chunked rows into an instance batch's rows. Store each chunk once with [`write`], then call [`pack`] with one chosen count for each slot. The pack writes the chosen prefix of each chunk, in slot order, and sets the batch's active count.

The batch must own its rows' transforms. A batch that reads another batch's rows, such as a part of a model, or a sprite or line batch, takes no chunked rows: a pack on one writes nothing and keeps its active count.

The writer keeps one plan array in the engine's memory, so a frame's pack allocates nothing once the slot count is set.

| Member | Description |
| --- | --- |
| `reserve(slots: number): void` | Makes room for `slots` chunks, each with its own chosen count. Call it at setup, and again when the cloud grows more chunks. |
| `write(slot: number, rows: ChunkRowData): void` | Stores a chunk's arrays at `slot`, replacing what the slot held. Call it once when the chunk arrives, never in a frame. |
| `forget(slot: number): void` | Forgets a chunk at `slot`, so it takes no row. |
| `pack(counts: ArrayLike<number>): number` | Packs each chunk's chosen prefix into the batch's rows, in slot order, and sets the batch's active count. `counts` gives one chosen count for each slot; a slot past its end, or with a count of zero, takes no row. Returns the count that the batch draws after the pack, which is the rows it wrote, or the count it kept when it owns no transform rows. |
| `destroy(): void` | Forgets every chunk of this writer's cloud, and drops its plan view. |

## `GroundCover`

Source: [packages/engine/src/scene/ground-cover.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ground-cover.ts).

Class `GroundCover`.

Ground that hides the surfaces of a reflection pass, which `scene.createGroundCover` makes.

| Member | Description |
| --- | --- |
| `show(finest: number, eye?: Vec3Like, perMeter = 0): void` | Says how the ground draws from the next frame on, so that the engine knows how far the drawn surface may lie from the heights between two of its vertices. `finest` is the distance between two neighboring vertices, in meters. Ground that draws wider cells far from the camera also gives the camera's place `eye` that it picked its cells for, and `perMeter`, the widest cell for each meter of its distance from there. Call it again when the ground picks other cells. |
| `hide(): void` | Says that the ground does not draw from the next frame on, so it hides nothing. |
| `destroy(): void` | Takes the ground away. |

## `GroundCoverOptions`

Source: [packages/engine/src/scene/ground-cover.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/ground-cover.ts).

Interface `GroundCoverOptions`.

The ground that `scene.createGroundCover` takes.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width and the depth of the ground, in meters. Its middle is the world's origin. |
| `readonly cells: number` | The cells along each side, from 1 to 512. |
| `readonly lows: Float32Array` | The lowest height of the ground in each cell, in meters, row by row from the least z and each row from the least x. A height above the ground that draws could hide what shows. |

## `InstanceBatch`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `InstanceBatch`.

Many copies of one mesh and material. Write rows straight into the typed arrays; a dynamic batch updates every row every frame, and a static batch updates the rows you mark dirty.

| Member | Description |
| --- | --- |
| `readonly count: number` | The number of rows: the batch's capacity. |
| `readonly shaderId: number` | The number that a custom material's WGSL reads as `object.id` for every row of the batch. No other live batch or mesh has it. The WGSL tells the rows apart by `input.instance`. |
| `readonly positions: Float32Array` | Positions, 3 floats per row. |
| `readonly rotations: Float32Array` | Rotations as quaternions (x, y, z, w), 4 floats per row. |
| `readonly scales: Float32Array` | Scales, 3 floats per row. |
| `readonly colors: Float32Array \| undefined` | Linear RGBA colors, 4 floats per row, when the batch was created with `colors`. Each multiplies its row's base color and opacity. |
| `readonly values: Float32Array \| undefined` | The rows' own values, 4 floats per row, when the batch was created with `values`. A custom material's WGSL reads its row's as `object.values`. |
| `readonly ranges: Float32Array \| undefined` | The rows' distance ranges, two floats per row: the start distance at `2i` and the end distance at `2i + 1`, when the batch was created with `ranges`. A row draws between them, with a fade at each edge. `setDrawRange` sets every row's, and a later write to this array changes one row. Mark the rows that you change with `markDirty`, and the next frame takes their new ranges. |
| `setDrawRange(start: number, end: number): void` | Sets the distances between which every row draws, as `Mesh.setDrawRange` does for one mesh: nothing nearer than `start`, which is 0 for none, and nothing past `end`, which is `Infinity` for none. The rows take a fade at each edge. A batch created with `ranges` gets the same range in its own array. Throws E1203 for a start that is not finite, or an end that is neither finite nor `Infinity`. Throws E1108 for a start below 0 or an end not above the start. |
| `setFrustumCulled(culled: boolean): void` | Keeps every row of the batch whatever a camera's frustum says, or culls its rows again. An add-on whose own cull or count decides what draws marks its batch unculled. A change recomputes every row's bounds and takes effect in the frame that makes it; it rebuilds no draw table. |
| `createChunkRows(): Promise<ChunkRowWriter>` | Makes the writer that packs chunks of rows into this batch's rows, for an add-on whose rows arrive as chunks. The writer stores each chunk once when it arrives, then packs the chosen prefix of each into the rows in the core's memory, so a frame copies no rows through the sketch's heap. The batch must own its rows' transforms: a pack on a part of a model, or on a sprite or line batch, writes nothing. The code loads on first use. |
| `setActiveCount(count: number): void` | Draws only the first `count` rows. |
| `setBoundingRadius(radius: number): void` | Makes every row's bounding sphere, which culling tests, hold the sphere of `radius` meters around the row's origin, in place of the mesh's own sphere. Each sphere keeps the mesh's center (`mesh.center`), so its radius grows by that center's distance from the origin. A vertex shader that carries rows away from their origins, such as traffic along a lane, needs this: the engine culls a row moved beyond the mesh's own sphere while it is still on the screen. A later change of the mesh's radius, which a displaced material makes, replaces it. Every row is marked for update, and the call builds the engine's draw tables again, so make it at setup. Throws E1203 for a value that is not a finite number, and E1108 for 0 or below. |
| `setLayers(mask: number): void` | Puts every row on the layers of a 32-bit mask, as `Object3D.setLayers` does for one object. A new mask needs no rebuild. |
| `setCastShadows(cast: boolean): void` | Makes every row cast the shadows of the lights that cast them, or stop, as `Mesh.setCastShadows` does for a mesh. The default is false. A change rebuilds the engine's tables of what it draws. |
| `setReceiveShadows(receive: boolean): void` | Makes shadows fall on every row, or stop, as `Mesh.setReceiveShadows` does for a mesh. The default is false. Unlit materials show no shadows. A change rebuilds the engine's tables of what it draws. |
| `setOccluder(occluder: boolean): void` | Lets every row hide what lies behind it in GPU occlusion culling on WebGPU, or keeps every row from it. Rows of an opaque mesh may hide others by default, when they look large enough on the screen. Rows never block on WebGL2. A change rebuilds the engine's tables of what it draws. |
| `on(type: ObjectEventType, handler: ObjectEventHandler): void` | Calls `handler` for each pointer event of `type` on a row of the batch, as `Object3D.on` does. The event's `instance` names the row. |
| `off(type: ObjectEventType, handler: ObjectEventHandler): void` | Removes a handler that `on` added for events of `type`. |
| `markDirty(start = 0, count = this.count - start): void` | Marks rows of a static batch to update and upload. |
| `destroy(): void` | Removes the batch and frees its rows. Its typed arrays are not valid after this: another batch can take their memory. |

## `InstanceOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `InstanceOptions`.

Options for `scene.createInstances`.

| Member | Description |
| --- | --- |
| `material: Material` | The material of every row. |
| `dynamic?: boolean` | Every row updates and uploads every frame; a static batch updates rows marked dirty only. |
| `colors?: boolean` | Adds a color per row (RGBA, linear) in `batch.colors`, white at first. It multiplies the material's base color and opacity, as a mesh's vertex colors do. A material that lets light through draws its rows without it. |
| `values?: boolean` | Adds four numbers per row of the sketch's own in `batch.values`, 0 at first, such as a wind phase, an age or a tint. A custom material's `surface`, `vertexOffset` and `lobe` functions read the row's as `object.values`. A masked material tests its alpha as it does without rows. |
| `ranges?: boolean` | Adds a start and an end distance per row in `batch.ranges`, so each row draws in a band of its own. Leave it out for a range that every row shares, which costs no memory. |
| `layers?: number` | The layers every row is on, as a 32-bit mask. The default, 1, is layer 0. |
| `origin?: Vec3` | The point that every row's position is relative to. The default is (0, 0, 0). The engine keeps the origin at full precision, so rows near it keep the precision of 32-bit floats at any distance from the world's origin. Give a batch far from the origin, such as a forest on a planet, an origin among its rows. |
| `castShadows?: boolean` | True makes every row cast the shadows of the lights that cast them, as `castShadows` does for a mesh. The default is false. |
| `receiveShadows?: boolean` | True makes shadows fall on every row, as `receiveShadows` does for a mesh. The default is false. |
| `occluder?: boolean` | False keeps every row from hiding what lies behind it in GPU occlusion culling on WebGPU, like `setOccluder(false)`. Left out, or true, a row of an opaque mesh hides what lies behind it whenever it looks large enough. Rows never block on WebGL2. |

## `InstantiateOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `InstantiateOptions`, which extends `NodeOptions`.

Options for `scene.instantiate`: where the copy's group goes, and settings for all its meshes.

| Member | Description |
| --- | --- |
| `castShadows?: boolean` | True makes every mesh of the copy, and every row of its instance batches, cast the shadows of the lights that cast them. The default is false. |
| `receiveShadows?: boolean` | True makes shadows fall on every mesh of the copy, and on every row of its instance batches. The default is false. |
| `occluder?: boolean` | True makes every mesh of the copy block the view for occlusion culling, like `setOccluder(true)`, and false makes none block, on WebGL2 or WebGPU, nor any row of its instance batches on WebGPU. Left out, the meshes that the asset tool gave blockers block on WebGL2, and on WebGPU every opaque mesh and row may hide what lies behind it. |
| `layers?: number` | The layers of every object of the copy and of its instance batches, as a 32-bit mask. Left out, they keep the default, 1, which is layer 0. |

## `LightingReport`

Source: [packages/engine/src/scene/lighting.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lighting.ts).

Interface `LightingReport`.

The scene's lighting, as `scene.lightingReport()` gives it.

| Member | Description |
| --- | --- |
| `readonly environment: { readonly on: boolean; readonly intensity: number; }` | The scene's environment, from `scene.setEnvironment`. |
| `readonly reflectionProbes: number` | The reflection probes that light the scene: 0 on a device that draws no half-float targets. |
| `readonly probeGrid: { readonly on: boolean; readonly intensity: number; readonly environmentWeight: number; }` | The scene's light probe grid, from `scene.setLightProbeGrid`. |
| `readonly materials: readonly LightingReportMaterial[]` | Each material that draws a listed mesh, once. |
| `readonly meshes: readonly LightingReportMesh[]` | Each mesh object and each part of an instance batch, hidden or not, by slot. |
| `readonly warnings: readonly EngineWarning[]` | W1443, W1446 and W1447 for each visible mesh or light that raises them, as the check finds them. |

## `LightingReportMaterial`

Source: [packages/engine/src/scene/lighting.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lighting.ts).

Interface `LightingReportMaterial`.

A material that draws a mesh of the scene, as `scene.lightingReport()` describes it.

| Member | Description |
| --- | --- |
| `readonly name: string` | The material's name: the one that its create call or its model file gave, or `material <n>`. |
| `readonly kind: 'standard' \| 'unlit' \| 'custom' \| 'shadowCatcher'` | `'standard'` for a lit material, `'unlit'` for one that draws its color as it is, `'custom'` for a custom material, and `'shadowCatcher'` for one that draws only the shadows that fall on it. |
| `readonly meshes: readonly string[]` | The meshes that it draws, each by its name, or by its description for a mesh without one. |
| `readonly lightMap: { readonly address: string \| null; readonly uvSet: 0 \| 1; readonly intensity: number; readonly minRadiance: number; readonly scale: number; readonly directional: boolean; } \| null` | The light map that the material draws, or null for none or for one that was destroyed. |
| `readonly envIntensity: number` | The factor of the light of the scene's environment and reflection probes on the material. |
| `readonly environmentDiffuse: boolean` | True when the material takes the diffuse light of the environment, the reflection probes and the probe grid, as `environmentDiffuse` sets it. False keeps their reflection alone. |
| `readonly probeReflections: boolean` | True when the material takes the light of the scene's reflection probes. |
| `readonly metalness: number` | The metalness factor, from 0 to 1. A metalness map can lower it texel by texel. |
| `readonly roughness: number` | The roughness factor, from 0 to 1. |
| `readonly emissiveStrength: number` | The emissive color's brightest component times the emissive intensity. |
| `readonly transparency: { readonly blend: boolean; readonly alphaTest: boolean; readonly transmission: number; }` | How the material lets the scene behind it show. |

## `LightingReportMesh`

Source: [packages/engine/src/scene/lighting.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lighting.ts).

Interface `LightingReportMesh`.

A mesh that the scene draws, as `scene.lightingReport()` describes it: a mesh object, or one part of an instance batch.

| Member | Description |
| --- | --- |
| `readonly name: string` | The mesh's name, or its description for a mesh without one, such as an instance batch. |
| `readonly slot: number \| null` | The object's slot, which the inspector selects it by, or null for an instance batch. |
| `readonly material: string` | The name of the material that draws it: the scene's override material while one is set. |
| `readonly visible: boolean` | True when it draws: neither it nor a parent is hidden, a camera draws one of its layers, and its mesh has the vertex attributes that its material reads. An instance batch with no active rows does not draw. |
| `readonly paths: readonly LightPath[]` | The paths by which light reaches it, empty for a mesh that draws black. |
| `readonly lightMap: string \| null` | The address of the light map that lights it, with the path `'lightMap'`. It is null without that path, or for a light map that no file load made. |
| `readonly lights: readonly string[]` | The scene lights that give it light, as the path `'directLights'` counts them, by name. |

## `LightPath`

Source: [packages/engine/src/scene/lighting.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lighting.ts).

```ts
type LightPath =
	| 'lightMap'
	| 'emissive'
	| 'environment'
	| 'probeGrid'
	| 'reflectionProbe'
	| 'directLights'
	| 'transmission'
	| 'unlit'
	| 'custom';
```

A path by which light reaches a mesh, as `scene.lightingReport()` lists them. A path counts only where it reaches a part of the material that carries its color. A material has a diffuse part when its color is above black and its metalness is below 1, or a metalness map can lower it. It has a colored reflection when its color is above black and its metalness is above 0. A dielectric's reflection takes no color of its own, so it is not a path.

- `'lightMap'`: the material's light map, at an intensity above 0, on a material with a diffuse
part, on a mesh with texture coordinates. A mesh with only its first set reads a map of the second set there, which W1443 names.
- `'emissive'`: the material's emissive color, at an emissive intensity above 0.
- `'environment'`: the scene's environment from `scene.setEnvironment`, at an intensity above 0,
on a material with an `envIntensity` above 0. It lights a colored reflection, and a diffuse part whose `environmentDiffuse` is not false. The probe grid takes the place of its diffuse light at an `environmentWeight` of 1.
- `'probeGrid'`: the scene's light probe grid, at an intensity and an `environmentWeight` above
0, on a diffuse part whose `environmentDiffuse` is not false. The material's `envIntensity` does not scale it. Every lit standard material takes it, whatever else its surface draws: a rectangle or tube light in the scene, transmission, weighted blending, a clear coat or sheen, or a bump, displacement or parallax map.
- `'reflectionProbe'`: a reflection probe whose box, grown by its blend, meets the mesh's bounds,
at an intensity above 0. It lights as the environment does, on a material whose `probeReflections` is not false. A decal takes none, and every probe reaches an instance batch.
- `'directLights'`: a scene light that gives light in the view of a camera that draws the mesh,
with an intensity above 0 and a color above black. A view draws the first four directional lights that it shares a layer with, in the order of their creation, even dark ones. A point, spot, rectangle or tube light counts where its range meets the mesh's bounds, and on every row of an instance batch. An ambient or hemisphere light counts only on a diffuse part.
- `'transmission'`: the material lets light through from the scene behind it.
- `'unlit'`: an unlit material, which draws its color as it is.
- `'custom'`: a custom material, whose own WGSL decides its light.

## `MeshOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `MeshOptions`, which extends `NodeOptions`.

Options for `scene.createMesh`.

| Member | Description |
| --- | --- |
| `mesh: MeshGeometry` | The shape to draw, from `ctx.geometry`. |
| `material: Material` | How the surface looks, from `ctx.materials`. |
| `castShadows?: boolean` | True makes the mesh cast the shadows of the lights that cast them, like `setCastShadows(true)`. The default is false. |
| `receiveShadows?: boolean` | True makes shadows fall on the mesh, like `setReceiveShadows(true)`. The default is false. Unlit materials show no shadows. |
| `occluder?: boolean` | Whether the mesh blocks the view for occlusion culling, like `setOccluder`. True makes it a blocker on WebGL2 too. False keeps it from hiding anything on WebGPU. Left out, the mesh blocks nothing on WebGL2, and on WebGPU it hides what lies behind it whenever it looks large enough. |

## `NodeOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `NodeOptions`.

Options every node takes when it is created.

| Member | Description |
| --- | --- |
| `name?: string` | A name for error messages and for `scene.find`. Names need not be unique. |
| `position?: Vec3` | The position relative to the parent. The default is (0, 0, 0). |
| `rotation?: Quat` | The rotation relative to the parent, as a quaternion (x, y, z, w). The default is none. Give a unit quaternion. One within about one per cent of unit length is used as written and can stretch the object slightly; one further off is scaled to unit length. |
| `scale?: Vec3` | The scale on each axis. The default is (1, 1, 1). |
| `parent?: Object3D \| null` | The node to attach this one to. The default, null, makes a root node. |
| `dynamic?: boolean` | True recomputes the node every frame without checks. A static node, the default for all but cameras, updates only when it changes. |
| `layers?: number` | The layers the node is on, as a 32-bit mask: bit n puts it on layer n. A camera draws the objects that share a layer with it. The default, 1, is layer 0. |

## `PrefabInstance`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `PrefabInstance`, which extends `Group`.

The group that holds a copy of a model, which `scene.instantiate` returns. Its children are the copies of the file's root nodes.

| Member | Description |
| --- | --- |
| `batches: readonly InstanceBatch[]` | The instance batches of the nodes with instancing of their own, as the file gives them. Their rows are placed in the world when the copy is created, and they do not move with the group. |
| `setVisible(visible: boolean): void` | Hides or shows the whole copy: this group, every object that it holds, and the rows of its instance batches, which draw apart from the group. A batch draws the row count that it had when the copy was hidden once the copy shows again. A copy without instance batches, or one that is already in this state, makes nothing. |
| `find(name: string): Object3D \| undefined` | The copy's first object with `name`, in the file's order, which is not destroyed, or undefined. It searches the copy's objects, so call it at setup. |
| `destroy(): void` | Removes the whole copy at the next frame: this group, every object that the copy created and that is not destroyed yet, and its instance batches. Objects that the sketch put under the copy later become roots, as children of any destroyed object do. |
| `setOutlined(outlined: boolean): void` | Outlines every mesh of the copy, or stops, as `Mesh.setOutlined` does for one mesh: the whole model takes one outline. The copy's instance batches take none. |

## `Scene`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `Scene`.

The scene: every object, the active camera, the lights and the background.

| Member | Description |
| --- | --- |
| `readonly activeCamera: Camera \| undefined` | The camera that the canvas shows, which each frame draws from, or undefined before a camera is active or after the active one is removed. |
| `find(name: string): Object3D \| undefined` | The first object created with `name` that is not destroyed, or undefined when no object has the name. It looks the name up in an index, so its cost does not grow with the scene. Call it at setup and keep the object it returns. |
| `listObjects(): Object3D[]` | Every object of the scene that is not destroyed, in the order of their slots, as a new array. The in-page inspector lists the scene with it. It walks the whole scene and allocates, so call it from tools and setup code, never in every frame. |
| `createGroup(options: NodeOptions = {}): Group` | An empty node, for hierarchy. |
| `createMesh(options: MeshOptions): Mesh` | A drawn object. It is static unless `dynamic: true`. |
| `instantiate(prefab: Prefab, options: InstantiateOptions = {}): PrefabInstance` | Creates the objects of a model that `assets.loadGltf` loaded, under one new group that `options` places, and returns that group. All the objects are created with one batch of commands, and every copy shares the model's meshes, materials and textures. The group's `find` gives the copy's object of a node, by the node's name. A model with clips or skins gives the group an animator, which plays the clips: `copy.animator().play('Walk')`. Throws E1102 when the scene, the animation table or the batch table has no room for the copy. Then no part of the copy stays. `destroy()` on the group removes the whole copy. |
| `animateProperty(target: Light \| Camera \| Material \| Object3D, path: string, keyframes: PropertyKeyframes): PropertyAnimation` | Animates one value of a light, a camera, a material or an object from keyframes, such as a lamp that pulses or a color that changes, and returns an object that controls it. The engine writes the value in each frame, so the sketch has no update call to make. A glTF file animates the same kinds of value with its `KHR_animation_pointer` channels. `path` names the value. A light takes `'light.intensity'`, `'light.color'`, `'light.range'`, `'light.decay'`, `'light.angle'` or `'light.penumbra'`; a camera takes `'camera.fov'` (in degrees), `'camera.near'`, `'camera.far'` or `'camera.height'` (for an orthographic camera); a material takes the values that `setUniform` takes, such as `'material.opacity'` or `'material.color'`; and every object takes `'position'`, `'rotation'`, `'scale'` or `'visible'`. The prefix is optional, so `'intensity'` and `'position'` work too. Every object that uses the material changes with it, and an animation that writes every frame allocates nothing. `setTime` places the animation at a time; a frozen keyframes object is read once. Throws E1218 for a path that the target does not take, or for keyframes that do not fit the value's numbers per key. |
| `clone<T extends Object3D>(object: T): T` | Copies an object and every object below it, with their meshes, materials, lights, cameras and settings, a mesh's draw range and a light's picture among them, and returns the copy of the object. The copy has the same parent, so it starts in the same place. The copies are created with one batch of commands. An animated object's copy gets an animator of its own, with no clip playing, which moves the copies of its meshes. Instance batches are not objects, so they are not copied. The handlers that `on` added and the animations that `animateProperty` started stay with the source. Throws E1102 when the scene or the animation table has no room for the copies. Then no copy stays. A light's copy that finds no free place for its picture lights with its color alone, and the next frame reports E1501. A copy of a spot light whose map comes from a destroyed texture keeps its color, and the next frame reports E1112. |
| `createInstances(mesh: MeshGeometry, count: number, options: InstanceOptions): InstanceBatch` | Many copies of one mesh and material, with typed arrays of rows. Or many copies of a model that `assets.loadGltf` loaded, without a material: one batch for each mesh of the model, which share one set of rows, so one row places a whole copy. The model's lights are left out. Throws E1417 for a model with no meshes, or with instancing of its own. |
| `createInstances(prefab: Prefab, count: number, options?: Omit<InstanceOptions, 'material'>): InstanceBatch` | Many copies of one mesh and material, with typed arrays of rows. Or many copies of a model that `assets.loadGltf` loaded, without a material: one batch for each mesh of the model, which share one set of rows, so one row places a whole copy. The model's lights are left out. Throws E1417 for a model with no meshes, or with instancing of its own. |
| `createSprites(options: SpriteOptions): Promise<SpriteBatch>` | Many sprites in one batch: quads that face the camera. Typed arrays give each sprite its position, size, rotation, color and atlas frame, as an instance batch's arrays give its rows. Sprites blend by default, and blended sprites draw back to front with the other blended objects. The first call downloads the sprite code. Throws E1108 for an atlas side that is not a whole number from 1 to 2048, E1203 for a center that is not two finite numbers, and E1406 when the sprite code does not download. |
| `createPoints(options: PointOptions): Promise<PointBatch>` | Many points in one batch: squares that face the camera, all of one size. Each point is a sprite: typed arrays give each point its position and color, as an instance batch's arrays give its rows. Sizes above one pixel work on every GPU path. Points are opaque by default, and blended points draw back to front with the other blended objects. The first call downloads the sprite code. Throws E1206 for points or colors that make no points, E1108 for a size that is not above 0, E1203 for a size that is not finite, and E1406 when the sprite code does not download. |
| `addFeatureDraw<const Wgsl extends string \| CompiledWgsl>(description: FeatureDescription, options: FeatureDrawOptions<Wgsl>): Promise<FeatureDraw<Wgsl>>` | An add-on's own kind of draw, declared by a feature description with the kind `'draw'`: its WGSL, its vertex data, its uniforms and the description's frame point, band and order. The engine draws the object on every GPU path and in every thread mode, as it draws the scene's other objects, and sorts a blended draw among the transparent pass's objects. The first call downloads the draw adapter. The description names the frame point: `'opaque'` with an opaque or masked material, `'transparent'` with a blended one, or `'resolve'` with a blended one that blends after the transparent pass's objects. With MSAA, a draw at `'resolve'` blends its surfaces back to front in a layer of one sample per pixel, which the engine then blends over the scene, so many overlapping surfaces, such as Gaussian splats, cost one blend per pixel instead of one per sample. Its surfaces show in front of every object of the transparent pass, and other views draw them in their own transparent pass. The band and order place a blended draw among the pass's objects. The adapter records in the main view alone, so a description with another view throws E1223. The draw binds no scene resource from the description, so a description that names a read or a write throws E1223 too: a blended draw reads the opaque scene's depth through its material's `sceneInputs: ['sceneDepth']`. The description's `outputs` and `provides` stay with the feature registry. Throws E1223 for a description that is not a draw the adapter can place, E1215, E1216 and E1217 for WGSL and values that `materials.shader` refuses, E1206 for vertex data that makes no mesh, and E1406 when the adapter does not download. |
| `addFeatureInstances<const Wgsl extends string \| CompiledWgsl>(description: FeatureDescription, options: FeatureInstancesOptions<Wgsl>): Promise<FeatureInstances<Wgsl>>` | An add-on's own kind of draw, repeated once for each row of an instance batch, declared by a feature description with the kind `'draw'`. It takes the options of `addFeatureDraw` and a number of copies; each row of `draw.batch` places one copy and brings its own color and four values. The engine culls and sorts the rows in each view as it does a batch's, so a blended draw of many copies draws back to front on both GPU paths. Throws E1223 for a description that the adapter cannot place, as `addFeatureDraw` says, for a place that belongs to one object, or for a count that is not a whole number from 1 up, E1215, E1216 and E1217 for WGSL and values that `materials.shader` refuses, E1206 for vertex data that makes no mesh, and E1406 when the adapter does not download. |
| `addComputeInstances<const Wgsl extends string \| CompiledWgsl = string \| CompiledWgsl>(description: FeatureDescription, options: ComputeInstancesOptions<Wgsl>): Promise<ComputeInstances<Wgsl>>` | An add-on's own kind of draw whose instance count the GPU writes: the description places it, the options give its one shape, its shader and the most instances that it holds, and the add-on fills its per-instance data. On WebGPU the draw reads the add-on's instance buffer and the count word that its compute pass writes; the engine copies the count into the indirect draw each frame. WebGL2 has no compute, so the page sets the instances and the count on the CPU, which draws the same picture. The description names the frame point `'opaque'` and the main view alone, and reads and writes no scene resource. The draw is unculled: the add-on's own cull or count decides what draws. The first call downloads the adapter. Throws E1223 for a description that the adapter cannot place or a capacity that it cannot take, E1215, E1216 and E1217 for WGSL and values that `materials.shader` refuses, E1206 for vertex data that makes no mesh, and E1406 when the adapter does not download. |
| `createVertexDraw<const Wgsl extends string \| CompiledWgsl = string \| CompiledWgsl>(options: VertexDrawOptions<Wgsl>): VertexDraw<Wgsl>` | A draw that has a custom material and a vertex count but no mesh data: its shader makes every vertex of every copy from `@builtin(vertex_index)` and `@builtin(instance_index)`, so a draw of 50,000 rain streaks uploads nothing in a frame. The draw's object gives its place, its layers and the sphere that culls it. The engine writes no uniforms for its WGSL, so `frame.time` moves its shapes. The draw blends, so it draws in the transparent pass. The options take every option of `materials.shader` but the maps: a draw's WGSL declares no texture. The draw's culling sphere holds every shape, or a shape that leaves it stops drawing. A draw that uses the camera's position, such as rain around the camera, reads it in its WGSL, and `null3d::wrap` wraps a position relative to the camera into a box. Throws E1108 for a count or a sphere that the draw cannot take, or when the scene holds the most draws already, E1215 for WGSL that the plugin did not compile as a draw shader, and E1217 for a texture or an alpha mode that a draw does not take. |
| `createParticleBuffer(options: ParticleBufferOptions): Promise<ParticleBuffer>` | A particle buffer: a scene object that draws a quad for each live particle, which the GPU moves and colors at the particle's age in closed form. The `@null3d/particles` add-on's emitters fill it; use the add-on rather than this call. The first call downloads the particle code. Throws E1108 for a capacity that is not a whole number from 1 to 4,194,304, or when the scene holds 256 particle buffers already, E1217 for a `map` with `joined`, and E1406 when the particle code does not download. |
| `createLines(options: LineOptions): Promise<LineBatch>` | Lines of any width in one batch: strips, loops or separate segments. Each segment between two points draws as a quad with round ends that faces the camera, `width` CSS pixels wide, or world units wide with `worldUnits`. A typed array gives each point its position and color, as an instance batch's arrays give its rows. The first call downloads the line code. Throws E1206 for points or colors that make no line, E1217 for an unknown mode, E1108 for a width that is not positive or a dash or gap below 0, E1203 for a value that is not finite, and E1406 when the line code does not download. |
| `createPerspectiveCamera(options: PerspectiveCameraOptions = {}): PerspectiveCamera` | A perspective camera; `fov` is vertical, in degrees. Cameras are dynamic by default. |
| `createOrthographicCamera(options: OrthographicCameraOptions = {}): OrthographicCamera` | An orthographic camera, whose view is a box: things keep their size at every distance. Give `height`, and the width follows the canvas, or give `left`, `right`, `top` and `bottom`. Cameras are dynamic by default. |
| `setActiveCamera(camera: Camera): void` | Draws the scene from this camera. |
| `createView(options: SceneViewOptions): SceneView` | Draws the scene again from `camera`, into the rectangle of the canvas that `rect` gives, after the camera's view and in the same frame: a split screen or a picture in picture. The view draws the scene once more at the rectangle's pixels, with its own culling, so its cost follows the rectangle's area. It draws the sun and its shadows as the camera's view does, which costs nothing more, the background and the fog. Its objects take no ambient occlusion or screen-space reflections, which shade the camera's view; the camera's volumetric fog and outline reach the whole image, a view's rectangle included. An object whose material shows a render pass's texture does not draw in a view. The camera's view still draws the whole canvas first, so a split screen that covers the canvas draws the scene one more time than it needs for its two halves. The scene and its passes share 32 views, the camera's included. Throws E1501 when the 32 views are in use. Development builds throw E1213 for a camera or a rectangle that a view does not take, and E1203 for a number that is not finite. |
| `viewAt(x: number, y: number): SceneView \| undefined` | The view whose image covers the point (`x`, `y`) in CSS pixels from the canvas's top-left corner, or undefined where only the camera's view shows. Where views overlap, it gives the one on top, which the engine draws last. Pass the view to `view.screenToRay` to pick in it, and use `camera.screenToRay` when it gives undefined. It allocates nothing. |
| `createDirectionalLight(options: DirectionalLightOptions = {}): DirectionalLight` | Light from one direction, like sunlight: `direction` is the way it travels. |
| `createPointLight(options: PointLightOptions): PointLight` | Light from a point in every direction, out to `range` meters, which it needs. |
| `createSpotLight(options: SpotLightOptions): SpotLight` | Light from a point in a cone, out to `range` meters, which it needs. |
| `createRectAreaLight(options: RectAreaLightOptions): RectAreaLight` | Light from a rectangle, `width` by `height` meters, out to `range` meters, which it needs. Its light leaves along `direction`. |
| `createTubeLight(options: TubeLightOptions): TubeLight` | Light from a tube, `length` meters along `direction`, out to `range` meters, which it needs. |
| `createHemisphereLight(options: HemisphereLightOptions = {}): HemisphereLight` | Light from the sky above and the ground below. |
| `createAmbientLight(options: AmbientLightOptions = {}): AmbientLight` | Light on every surface, from no direction. |
| `setBackground(background: ColorInput \| BackgroundSource, options?: BackgroundOptions): void` | What the camera shows behind every object: a color, a texture, an environment from `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment`, a cube map from `assets.loadCubemap`, the analytic sky with `{ sky: { sunPosition } }`, or the physical sky with `{ atmosphere: { sunPosition } }`, whose air also hazes distant objects. A texture fills the view and stretches to its shape. An environment or a cube map surrounds the scene, and `options` give its intensity, rotation and, for an environment, its blur. The color set before shows until a texture's texels are on the GPU, and again if the texture is destroyed. A color takes the place of any other background. Exposure and tone mapping change the background with the rest of the scene. Without a background, the canvas shows black, or the page behind it on a transparent canvas. A color's linear components run from 0 to 65504. Settings are values, not shader builds, and the call allocates nothing, so a sketch can move the sky's sun or turn a cube map every frame. Throws E1204 for a color it cannot read, E1203 for a number that is not finite, E1108 for a number out of its range, E1213 for an option that the background does not take, and E1101 for a texture, an environment or a cube map that was destroyed. |
| `setCloudShadows(options: CloudShadowOptions \| null): void` | Lets the clouds of the physical sky shade the scene, or stops them for `null`. Each shadow has the shape of its cloud, drifts with it, and falls along the rays of the main directional light, so point the light as the sky's sun. The clouds shade everything that light reaches, also a mesh whose `receiveShadows` is off and a scene whose light casts no shadows. They leave unlit materials, the other lights and the light of the sky as they are, and a place above a cloud stays in the sun. The shadows fade out toward `distance`, and while the sun sinks from 12 to 5 degrees above the horizon. The clouds of the five flat keys, such as `cloudCoverage`, stand at `height`. The sky draws them round the camera, and their shadows stay on the ground, so the two match near the scene's origin alone. A scene that already dims its light for the clouds by hand should stop, or set a lower `intensity`, or its ground darkens twice. The volumetric fog takes the same shadows where their map reaches. The shadows need shaders of their own, and the scene draws without them until these are built. A call may come every frame. Options that it leaves out take their defaults. Throws E1203 for a number that is not finite, E1108 for a number out of its range and E1213 for `clouds` of a wrong form. |
| `setHeightMap(options: HeightMapOptions \| null): void` | Sets the height map of the terrain that casts a sun shadow past the last shadow cascade, or clears it with `null`. The ground is centered on the origin, `size` meters along each side, with `resolution` samples along each side. A height map comes on by itself with a terrain (`createTerrain`), which clears it only when it is still that terrain's map. The shadow falls on lit surfaces past the last cascade and on the volumetric fog's air, where the sun stands behind a hill or a mountain, and it fades in over the last cascade's fade band. It leaves surfaces with `receiveShadows` off, the sun's light on the sky and the fog past the volumetric grid's reach as they are. With no shadow cascades it draws nothing. The trace runs at most the steps of the quality setting `landShadowSteps`, and 0 draws no such shadow. The first call loads the shaders of the sun's soft shadow edges where the setting is not 0, and the scene draws without the shadow until they are built. Throws E1203 for a number that is not finite, E1108 for a number out of its range, and E1213 for `heights` that is not a Float32Array of `resolution * resolution` numbers. |
| `clearHeightMapIf(options: HeightMapOptions): void` | Clears the height map only while it is still `options`, the map that a terrain passed to `setHeightMap`. The ground calls it when it destroys itself or fails to build, so a later custom or terrain map stays. A call with any other map, or with no height map, changes nothing. |
| `setSkyLayer(description: FeatureDescription, options: SkyLayerOptions): SkyLayer` | Draws an add-on's sky layer over the background, under every object: the top of a sky, such as an aurora, a second layer of clouds or a space backdrop. The description is a feature description ([Add-on feature descriptions](../features.md)): it names the feature and records at the background point, as a draw, provides the sky, draws in the main view, the scene passes and the reflections, and reads and writes no scene resource. The layer's WGSL, compiled by the null3D Vite plugin, declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`. The engine gives it the fragment's direction in the world, the core sky's cloud coverage, density, elevation and scale, the sketch time and the share of the sun that the layer hides, and it blends what the layer returns over the sky by the layer's coverage and opacity. A layer that hides part of the sun also dims the disc and glow that the core sky draws, through `sun`. The layer draws in the main view, in scene passes and in reflections, and draws nothing where the background draws nothing, as in a debug view. A second call replaces the layer. Throws E1223 for a description that the engine cannot place, E1215 for WGSL that the plugin did not compile as a sky layer, E1203 for a number that is not finite, and E1108 for a number out of its range. |
| `clearSkyLayer(): void` | Removes the sky layer that `setSkyLayer` installed, from the next frame on, and gives the core sky its full sun back. A call with no layer installed does nothing. |
| `setDecalLayers(mask: number): void` | Sets the layers whose objects decals mark, as a 32-bit mask as `setLayers` takes. An object that is also on a layer outside the mask shows no decals, so a character on a layer of its own walks through a puddle clean. Such objects draw a second time after the decals, over their own pixels, in each frame that has decals. The default is every layer. |
| `setCapsuleShadows(capsules: ArrayLike<number> \| null, count?: number): void` | Gives the capsules whose soft shadows darken the ambient light on the ground and on walls near them, such as one for each person who stands in shade. `capsules` holds seven numbers for each one, in meters: the two ends of its segment in world space, `ax, ay, az, bx, by, bz`, then its radius. The ends are the centers of the capsule's two end balls. For a standing person, put the lower end one radius above the ground, and the upper end one radius below the top of the head. `count` gives how many of the array's capsules draw, all of them by default. Each call replaces the capsules and allocates nothing, so a sketch can fill one typed array and pass it in each frame. Null or a count of 0 removes them. The patch fades to nothing about 1.5 m from the capsule's surface. It never darkens the sun's direct light. Where ambient occlusion darkens the same surface, the darker of the two counts, and `ao.intensity` scales both. The shadows draw on every quality preset. They stay off on a device without float render targets, and on a page whose `leaveOut` names `'screen_light'`, where development builds throw E1449. Throws E1213 for a count out of range or an array whose length is not a multiple of seven. Development builds also throw E1213 for a radius that is not positive, and E1203 for a number that is not finite. |
| `setCapsuleShadowStrength(strength: number): void` | Sets how much of the ambient light a capsule hides at most, from 0 to 1. It starts at 0.6 and stays until another call sets it. At 0 the capsule shadows turn off. Throws E1203 for a number that is not finite and E1213 for one outside 0 to 1. |
| `createGroundCover(options: GroundCoverOptions): GroundCover` | Tells the engine about ground that hides what is behind it, such as a terrain drawn from a height field, so a reflection pass rests while the ground hides the surfaces of its `shownBy`. It draws nothing. The ground is a square about the world's origin, and `options` gives the lowest height of each of its cells. It hides nothing until `show` says how the ground draws. A scene holds one cover, so a new one ends the one before. The terrain add-on makes it for its ground. Throws E1208 for a size, a count of cells or a list of heights that it does not take. |
| `overrideMaterial: Material \| null` | Draws every mesh and instance batch of the main pass with this material in place of its own, or with their own materials with null. Each object keeps its mesh, its place and its instances, so a batch draws every row with it, and every camera view draws with it, the scene passes among them. Sprites, points, lines and particle systems keep their own materials, and the shadow maps keep each object's material, so a masked object still cuts its shadow. A change rebuilds the engine's draw tables in the next frame; after that it adds no draw call and builds no pipeline. Throws E1224 for a sprite, point or line material, E1101 for a material that is destroyed, and E1103 for a material of another engine. |
| `setEnvironment(environment: Environment \| null, options?: EnvironmentOptions): void` | Lights the scene with an environment from `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment`, or with none for null. Standard materials reflect it, sharply when smooth and blurred when rough, and take its diffuse light, each times its `envIntensity`. The scene draws without a KTX2 file's environment until its map is on the GPU. Every other map is whole in the first frame that uses it: an HDR file's, one from pixels, the built-in room's and the sky's. It allocates nothing, so a sketch can turn the environment every frame. Throws E1203 for a number that is not finite, E1108 for a negative intensity, E1213 for a value that is not an environment, and E1101 for an environment that was destroyed. |
| `createReflectionProbe(options: ReflectionProbeOptions): ReflectionProbe` | Makes a reflection probe: the scene around a point, which the engine captures on the GPU and filters for each roughness, as an environment's map. It lights the surfaces inside its box in place of the environment, with reflections that meet the box's sides, as a room's walls or a street's houses stand. A probe captures in a frame soon after it is made, and frames before that draw with the environment. A scene has at most 16 probes. Their captures take 6 of the 32 views that the scene and its passes share. Throws E1430 past those limits, E1203 for a number that is not finite, E1108 for a negative blend or intensity or a box whose min does not lie below its max, and E1213 for an option that probes do not take. |
| `setLightProbeGrid(grid: LightProbeGridOptions \| null): void` | Lights the scene with a grid of irradiance probes, or with none for null. The grid's light takes the place of the environment's diffuse light where `environmentWeight` says so, so light that changes with a surface's place, bounced from colored walls or sky, reaches it. The probes' coefficients come from a 3D texture that `LightProbeGridData.toTexture` packs and uploads, from `bakeProbes` or from a grid baked elsewhere. Throws the errors that `scene.setEnvironment` throws for a value out of range, E1213 for something that is not a texture, and E1101 for a texture that was destroyed. |
| `lightingReport(): Promise<LightingReport>` | Lists every mesh that the scene draws with the paths by which light reaches it, and every material that draws them, so a test or a page can find a surface that draws black before a frame shows it. The scene's environment, reflection probes and probe grid lead the report. Each mesh object and each part of an instance batch has its material, whether it is visible, its paths and the scene lights that reach it. A mesh with no path draws black. The warnings list W1446 for each visible mesh with no path, and W1443 for each visible mesh whose light map reads texture coordinates that the mesh lacks. A path counts only where it reaches a part of the material that carries its color, as `LightPath` describes. The report judges places as the last transform update left them, so a light's range and a reflection probe's box limit the meshes that they reach. It does not judge shadows, a spot light's cone or an area light's face, so a path is the least that a lit mesh needs. The first call downloads the report's code, which every build has. It allocates, so call it outside the frame loop. |
| `setFog(fog: FogOptions \| null): void` | Fog over every object, by each object's straight-line distance from the camera along a curve: exponential by default, exponential squared or linear. The fog can thin with height and glow toward the main directional light. With `volumetric`, the sun and the point and spot lights light the fog through their shadows. Null removes the fog. The background takes the share of the fog that `background` gives, none by default, and a material created with `fog: false` keeps its color. Throws E1108 for an unknown curve or a value out of its range, and E1203 for a value that is not finite. The call allocates nothing, so a sketch can change the fog in every frame. |
| `pick(x: number, y: number): Promise<PickHit \| null>` | Finds the object that the camera draws at a point of the canvas, or `null` where it draws nothing there. `x` and `y` are CSS pixels from the canvas's top-left corner, as `camera.screenToRay` takes them, and the point is tested at the pixel that the camera draws, not at a projected triangle: a cut-out material's holes and a surface thinner than a pixel answer as the image shows them. A hit carries `uv`, where on the surface the pixel landed in the mesh's first texture coordinates, blended across its triangle's three corners as a raycast's `uv` is, and `hasUv`, which says whether to read it. A ray from the camera of the frame that recorded the pick finds them from the same point, so the two ways of asking agree. A skinned or morphed character, and a custom material that offsets its vertices, draws a different shape than the mesh that the ray tests, so its coordinates can differ from the pose it drew. The answer arrives one or more frames later, through a promise, and a pick in every frame waits in a queue of its own. The frame that records the pick draws it, so the camera of that frame answers, and a camera that moves between the click and the frame can differ from the frame that the click saw. A scene with a source that the id target cannot hold, such as a custom material without a vertex offset, a blended surface or a sprite, answers with a raycast instead, which tests triangles and so ignores alpha masks. |
| `raycast(origin: Vec3Like, direction: Vec3Like, options: RaycastOptions \| undefined, hit: RaycastHit): boolean` | Casts a ray from `origin` along `direction`, and writes its closest hit into `hit`. Returns true on a hit. On a miss it sets `hit.object` to null and leaves the other fields as they were. The direction needs no unit length. The ray tests the triangles of objects and instance rows on the layers of `options.layers`, as their materials draw them: front faces, or both faces for a double-sided material. Queries see the scene as the last frame's update left it, so a move, a new object or a destroy in this frame counts from the next frame, or from `onLateUpdate`. A query before the first frame, as a bake in a sketch's setup, first applies the changes queued so far and updates them, so it sees what the setup has built. Create `hit` and `options` once and pass them each time. |
| `raycastAny(origin: Vec3Like, direction: Vec3Like, options?: RaycastOptions): boolean` | True when a ray from `origin` along `direction` hits anything on the layers of `options.layers`. It stops at the first hit it finds, so it is faster than `raycast`: use it for line-of-sight checks. |
| `raycastAll(origin: Vec3Like, direction: Vec3Like, options: RaycastOptions \| undefined, hits: RaycastHit[]): number` | Casts a ray as `raycast` does, writes every hit into `hits` nearest first, one hit for each triangle that the ray crosses, and returns how many. It fills the first entries of `hits`, adds hit objects when the array is too short, and leaves the entries after the hits as they were. |
| `raycastBatch(rays: ArrayLike<number>, options: RaycastOptions \| undefined, out: RaycastBatchHits): number` | Casts many rays at once on the job workers, and writes each one's closest hit into `out`. `rays` holds six numbers per ray: its origin, then its direction. Returns how many rays hit something. A miss writes -1 as its distance. |
| `overlapSphere(center: Vec3Like, radius: number, options: QueryOptions \| undefined, out: OverlapHit[]): number` | Finds the objects and instance rows on the layers of `options.layers` that have a triangle within `radius` meters of `center`, writes them into `out`, and returns how many. It fills `out` as `raycastAll` fills its hits, in no set order. |
| `overlapBox(min: Vec3Like, max: Vec3Like, options: QueryOptions \| undefined, out: OverlapHit[]): number` | Finds the objects and instance rows on the layers of `options.layers` that have a triangle inside the box from `min` to `max` or crossing it, as `overlapSphere` does. The box's sides lie along the world's axes. |
| `warmUp(): Promise<void>` | Builds every GPU pipeline that the scene needs as it stands, and resolves once they are all built. Hidden objects count too. After the first frame, an object whose pipeline is still building draws nothing, so create a loading stage's objects hidden, warm up, then show them. The first frame waits for its pipelines anyway. In the setup, a warm-up draws that frame once they are built, before the setup goes on. |
