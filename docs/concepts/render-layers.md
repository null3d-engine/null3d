---
id: concepts/render-layers
title: Render layers
summary: "32-bit layer masks that choose which cameras draw which objects and instance batches."
---

# Render layers

A layer mask is a 32-bit number. Bit n puts an object on layer n, so the mask `1 << 2` is layer 2, and `0b101` is layers 0 and 2. Every object, every instance batch, every camera and every other drawn thing has a mask. A camera draws an object only when their masks share at least one bit.

<details>
<summary>Technical details: Render layers at a glance</summary>

```mermaid
flowchart LR
    box["Box<br/>mask 0b001: layer 0"] --> test{"Do the masks<br/>share a bit?"}
    marker["Marker<br/>mask 0b100: layer 2"] --> test
    camera["Camera<br/>mask 0b011: layers 0 and 1"] --> test
    test -->|yes| drawn["The camera draws the box"]
    test -->|no| skipped["The camera skips the marker"]
```

</details>

The engine's [`layers.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/layers.rs) module holds the mask and its test.

New objects, batches and cameras are on layer 0 alone, with the mask 1. Every camera draws every object until you change a mask.

![Brick cottages drawn without their roof layer, so the rooms inside show, with a red map pin above each house.](../images/concepts/render-layers/layers-cottages.webp)

The camera's mask leaves out the roof layer and draws the pin layer.

## Setting layers

```ts
import { defineSketch } from '@null3d/engine';

/** The scene itself, and markers that only the editor view shows. */
const WORLD = 1 << 0;
const MARKERS = 1 << 1;

export default defineSketch(({ scene, geometry, materials }) => {
  // A marker on its own layer, which the camera leaves out.
  scene.createMesh({ mesh: geometry.sphere({ radius: 0.1 }), material: materials.unlit({ color: '#f2c14e' }), layers: MARKERS });
  const camera = scene.createPerspectiveCamera({ position: [0, 4, 10], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  camera.setLayers(WORLD);
  return {};
});
```

The [camera layer masks demo](https://github.com/null3d-engine/null3d/tree/main/examples/layers) adds a batch of markers and changes the camera's mask on a key.

- The `layers` option sets the mask when you create a drawn thing. Every create call of a drawn thing takes it. These are objects, cameras, lights, instance, sprite, point and line batches, particle buffers, vertex draws and add-on draws. The [`sprites.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/sprites.ts), [`lines.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lines.ts) and [`particles.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/particles.ts) modules set the mask on those batches.
- `obj.setLayers(mask)` changes an object's layers, and `batch.setLayers(mask)` changes the layers of every row of a batch.
- `camera.setLayers(mask)` changes the layers that the camera draws.
- `scene.instantiate(prefab, { layers })` puts every object of the copy and every row of its instance batches on the mask. `setLayers` on the copy's group changes only the group.
- A mask of 0 puts an object on no layer, so no camera draws it. A mask of `0xffffffff` puts it on all 32 layers.
- In development builds, a mask must be a whole number from `-(2 ** 31)` to `0xffffffff`, or the call throws [E1207](../errors/E1207.md). Negative masks are allowed so that `1 << 31`, which JavaScript makes negative, names layer 31.

## Layers and visibility

`setVisible(false)` hides an object and everything under it from every camera. Layers choose which cameras draw one object, and they belong to that object alone: its children keep their own layers. A parent on a layer that the camera leaves out does not hide its children.

Neither change rebuilds the engine's tables of what it draws, so a sketch can change layers or visibility in every frame. [Scene](../api/scene.md#when-changes-take-effect) says when a change takes effect.

## Layers and shadows

A light's mask does two jobs. The [`lights.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/lights.rs) module holds the light's mask and its test of the casters:

- It picks the views that the light lights. A light lights a camera's view when their masks share a bit. It then lights every object in that view, whatever the object's own mask.
- It picks the objects that cast the light's shadows. An object with `castShadows` casts only when its mask shares a bit with the light's.

So an object on a layer that the light lacks takes the light but casts no shadow, and the engine gives no warning. A cave's rock on a layer of its own then lets the sun through onto the cave's floor. Give the light every layer whose objects must cast:

```ts
const INTERIOR = 1 << 30;

const camera = scene.createPerspectiveCamera({ position: [0, 4, 10], target: [0, 0, 0], layers: 1 | INTERIOR });
// The sun lights the camera's view, and both layers cast its shadows.
const sun = scene.createDirectionalLight({
  direction: [-1, -2, -1], intensity: 3, castShadows: true, layers: 1 | INTERIOR,
});
scene.createMesh({ mesh: caveRock, material: rock, layers: INTERIOR, castShadows: true });
```

The rule holds for spot and point lights too. To keep an object's shadow out of one light, leave that object's layer out of the light's mask.

## Layers of an overlay

An [overlay](../api/overlays.md) takes its objects by their layers, and draws them over the finished picture. An object on one of an overlay's layers leaves the scene. No camera draws it, whatever layers the camera has, and it casts no shadow. The mask of an overlay cannot include layer 0, where every object starts.

An object on the layers of two overlays draws in both. Hiding an overlay does not give its objects back to the scene, and `overlay.destroy()` does.

Creating or removing an overlay rebuilds the engine's tables of what it draws. So does an object that moves between a layer of the scene and a layer of an overlay. Show and hide a menu with `overlay.setEnabled` or `setVisible`, which rebuild nothing.

## How the engine tests layers

The engine tests each mask while it culls the scene, beside the test against the camera's view. The [`layers.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/layers.rs) module holds the test that shares a bit. [Culling](culling.md) describes the rest of the cull.

- On WebGPU, each object and each instance row has its mask in a table on the GPU. The GPU thread that culls a row reads its mask, and skips the row when its mask shares no bit with the camera's.
- On an Apple GPU in WebKit, where the engine draws directly, the job workers test the masks as on WebGL2 ([Culling](culling.md#how-each-path-culls)).
- On WebGL2, the job workers test the masks. They skip a whole batch whose mask shares no bit with the camera's, and test each object's mask. While every object in the scene has the default mask, they skip the test per object.

A new mask rebuilds none of the engine's tables of what it draws. On WebGPU it rewrites one number for an object, or one number per row for a batch.

## Related pages

- [Objects and transforms](../api/objects.md): `setLayers` and the other object calls.
- [Cameras](../api/cameras.md): the camera's layers.
- [Overlays](../api/overlays.md): objects that draw over the finished picture.
- [Scene](../api/scene.md): the `layers` option, and when changes take effect.
- [Culling](culling.md): the test that masks join.
- [Raycasting and spatial queries](../api/raycast.md) and [Custom passes and render targets](../guides/custom-passes.md): raycasts, overlap queries and declared render passes take layer masks too.
- [Camera layer masks](https://github.com/null3d-engine/null3d/tree/main/examples/layers): a camera that changes its layers every 2 seconds, to show or hide roofs and map pins.
