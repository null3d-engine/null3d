---
id: api/cameras
title: Cameras
summary: "Perspective and orthographic cameras; a perspective camera's focal length; lens shift; screenToRay; worldToScreen; layers."
---

# Cameras

A camera is the object that the engine draws the scene from. There are two kinds: `scene.createPerspectiveCamera` makes a perspective camera, and `scene.createOrthographicCamera` makes an orthographic one. `scene.setActiveCamera` picks the camera that the canvas shows. The camera classes are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  const camera = scene.createPerspectiveCamera({ fov: 60, near: 0.1, far: 100, position: [0, 4, 10], target: [0, 0, 0] });
  scene.setActiveCamera(camera);

  return {
    onUpdate() {
      // Circle the scene, and keep looking at its center.
      const orbit = time.now * 0.4;
      camera.setPosition(Math.cos(orbit) * 9, 4, Math.sin(orbit) * 9);
      camera.lookAt(0, 0, 0);
    },
  };
});
```

## Perspective cameras

A perspective camera shows near things larger than far things, as the eye does.

- `fov` is the vertical field of view in degrees. The default is 50.
- `near` and `far` are the distances to the nearest and farthest things the camera shows. The defaults are 0.1 and 2000.
- `setFov(degrees)` and `setNearFar(near, far)` change the lens later. The `fov`, `near` and `far` properties read it.

The aspect ratio follows the canvas in every frame, so a camera needs no call when the canvas changes size. The lens is in [lens.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lens.ts).

The field of view goes from 0 to 180 degrees, and the near plane must lie in front of the camera, beyond 0. In development builds, values outside these ranges throw E1108.

The camera keeps the field of view that it was created with until `setFov` changes it. A new value reaches the engine at once and shows in the next frame, so `onUpdate` can animate the lens. An orthographic camera has no field of view: set its `height` instead.

### Focal length

A photographer picks a lens by its focal length. `setFocalLength(millimeters)` sets the field of view of that lens on a full-frame camera. That camera's sensor is 36 by 24 mm. A lens of 24 mm is wide, one of 50 mm is normal, and one of 85 mm suits portraits. The `focalLength` property reads the focal length back from the field of view. The default field of view of 50 degrees is a lens of about 25.7 mm.

```ts
const camera = scene.createPerspectiveCamera({ position: [0, 1.6, 4], target: [0, 1, 0] });
camera.setFocalLength(85);
post.set({ dof: { aperture: 1.8, focusDistance: 4 } });
```

[Depth of field](post.md#depth-of-field) takes the active camera's focal length unless its settings give one, so the blur matches the framing. The aperture and the focus distance live in `post.set`'s `dof` settings, because they change only the blur. The [depth of field demo](https://github.com/null3d-engine/null3d/tree/main/examples/camera-lens) runs a dolly zoom. Its lens goes from 35 to 85 mm while the camera backs away, so the board keeps its size.

The sensor's 24 mm side lies along the canvas's height, so a focal length gives the same vertical field of view on every canvas shape. A focal length that is not above 0 throws E1108 in development builds.

## Orthographic cameras

An orthographic camera's view is a box. Things keep their size at every distance, as in maps and isometric games.

```ts
const camera = scene.createOrthographicCamera({ height: 20, near: 1, far: 200, position: [30, 25, 30], target: [0, 0, 0] });
scene.setActiveCamera(camera);
```

- `height` is the height of the view in world units. The width follows the canvas's aspect ratio in every frame. The default height is 2.
- `left`, `right`, `top` and `bottom` give the four edges instead. The view then keeps these edges on any canvas, and stretches to fill it. Give all four edges and no `height`.
- `near` and `far` are the distances along the view to its nearest and farthest planes. The defaults are 0.1 and 2000. The near plane can lie behind the camera, because nothing in the view grows as it gets closer.
- `setOrthoHeight(height)` zooms: a smaller height shows less of the scene, and shows it larger. A view made from four edges scales about its center and keeps its shape.
- The `height` property reads the view's height. The `width` property reads the width of a view made from edges, and is `undefined` while the width follows the canvas.

The lens is in [lens.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/lens.ts).

In development builds, a view with no size throws E1108. So does a far plane that is not beyond the near plane, for both kinds of camera. A height with edges throws E1108, and some edges without the rest throw E1203.

## Lens shift

A shift lens moves the picture off the camera's axis and keeps its perspective. A web page uses one to put a scene beside its text without turning the camera. Turning the camera would change the perspective: upright lines would lean, and the subject would show another side.

`setLensShift(x, y)` moves the view right by `x` times its width and up by `y` times its height. The scene moves the other way in the picture. The `lensShift` property reads the shift back as `[x, y]`, and the default is `[0, 0]`.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 1, 0] });
  // The page's text fills the left half, so the target sits three quarters of the way across.
  camera.setLensShift(-0.25, 0);
  scene.setActiveCamera(camera);
});
```

The shifted picture is the matching crop of a wider picture from the same place. A shift of 0.5 puts the camera's axis on the edge of the picture. Both kinds of camera take a shift. An orthographic view moves across by the same fractions of its size.

Everything that uses the camera's view follows the shift. That covers culling, the shadow cascades, picking, `screenToRay`, `worldToScreen` and HTML labels. It also covers views from `scene.createView`, and the post effects that rebuild positions from depth. A sketch can change the shift in any frame, and the call allocates nothing. [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds `setLensShift`. In the [camera-lens demo](https://github.com/null3d-engine/null3d/tree/main/examples/camera-lens), the L key moves the board to one side with a lens shift.

To draw one tile of a larger picture, narrow the lens to the tile and shift the view onto it. The canvas must have the tile's shape. Take a tile that is `w` of the full picture's width and `h` of its height. Its middle lies `cx` right of and `cy` above the full picture's middle. All four are fractions of the full picture:

```ts
const half = Math.tan((fullFov * Math.PI) / 360) * h;
camera.setFov((360 / Math.PI) * Math.atan(half)); // or camera.setOrthoHeight(fullHeight * h)
camera.setLensShift(cx / w, cy / h);
```

The [three.js mapping](../porting/threejs-mapping.md) gives the same numbers for three.js's `setViewOffset`.

## Which kind of camera

`camera.isOrthographic` is true for an orthographic camera and false for a perspective one. Code that works with either kind, such as camera controls, reads `fov` or `height` after that check.

Both kinds draw reversed depth on every GPU tier, which keeps surfaces apart far from the camera. [GPU tiers and backends](../concepts/backends.md#depth-on-each-tier) covers depth on each tier.

## Moving a camera

A camera is an object, so it has every call of [Objects and transforms](objects.md), such as `setPosition` and `setParent`. A camera looks down its -Z axis. `lookAt` turns that axis toward a point, and the `target` option calls `lookAt` once when the camera is created. The target is in the parent's space, as for `lookAt` ([Objects and transforms](objects.md#position-rotation-and-scale)).

Cameras are dynamic by default, because most cameras move. Pass `dynamic: false` for a camera that stays still. A camera under a parent moves with it: a camera on a car follows the car.

## Layers

`setLayers(mask)` sets the layers that the camera draws, as a 32-bit mask, as [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it. The camera draws the objects and instance batches whose masks share a bit with its own. The `layers` option sets the mask when you create the camera. The default, 1, draws layer 0, where every new object starts.

A new mask needs no rebuild, so a sketch can switch a camera's layers in any frame. [Render layers](../concepts/render-layers.md) has an example that shows and hides a group of markers.

## Points on the screen

Two calls connect the canvas with the world. Both count CSS pixels from the canvas's top-left corner, as `input.pointer` does. They are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) and [frame-cameras.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/frame-cameras.ts).

- `screenToRay(x, y, ray)` writes the ray from the camera through a point on the canvas into `ray`. A perspective ray starts at the camera, and an orthographic ray starts on the near plane. The direction has length 1. Create the arrays once: the call writes into them, and allocates nothing.

```ts
const ray = { origin: [0, 0, 0], direction: [0, 0, -1] };
const ground = [0, 0, 0];
// On a click, in onUpdate: where the ray meets the plane y = 0.
camera.screenToRay(input.pointer.x, input.pointer.y, ray);
const along = -ray.origin[1] / ray.direction[1];
if (along > 0) for (let k = 0; k < 3; k++) ground[k] = ray.origin[k] + ray.direction[k] * along;
```

- `worldToScreen(point, out)` writes where a point in the world lies on the canvas into `out`: `x`, `y` and the depth. The depth is the distance in front of the camera along its view. A depth below 0 puts the point behind the camera, where `x` and `y` have no meaning. The point is in view when `x` and `y` lie on the canvas and the depth lies between `near` and `far`.

```ts
const onScreen = [0, 0, 0];
// In onLateUpdate: where the world's origin shows this frame, for an HTML element.
camera.worldToScreen([0, 0, 0], onScreen);
```

`scene.raycast` takes the ray's `origin` and `direction`, and finds the objects along it ([Raycasting](raycast.md)).

### Which frame a ray sees

The engine draws a frame on one thread while the sketch computes the next one on another. A click therefore lands on a frame that is older than the sketch's current camera. During a fast pan, a ray from the current camera would miss what the user clicked.

So the engine keeps the cameras of the last four views that it drew. Frames in a row with the same view count as one view. The frames that the engine draws while the setup runs count too, so a click during the setup picks what that frame showed. When `x` and `y` come from `input.pointer` or a finger in `input.touches`, the ray uses the camera of the frame on screen at that event.

Any other point uses the camera of the frame that last ran, with its lens as it is now. This holds in every thread mode.

Objects keep their current positions. A ray finds a moving object where it is now. That can be up to a frame of its motion away from where the user saw it.

`worldToScreen` always uses the camera of the frame that last ran. In `onLateUpdate`, that is the frame being drawn, so a point placed there lines up with the image.

A view from `scene.createView` draws its camera into a rectangle of the canvas, with the rectangle's shape. `view.screenToRay(x, y, ray)` and `view.worldToScreen(point, out)` map a point of that image. They take CSS pixels from the canvas's top-left corner too. `scene.viewAt(x, y)` gives the view under a point. [Multiple views](../guides/multiple-views.md#picking-in-a-view) shows them.

## Several cameras

A scene can have several cameras, and `setActiveCamera` switches between them. The active camera fills the canvas. `scene.activeCamera` gives it, or `undefined` before one is picked or after it is removed. `scene.createView` draws more cameras into rectangles of it ([Multiple views](../guides/multiple-views.md)). Until you pick an active camera, and after the engine removes it, the canvas shows only the background.

## Limits

There is no stereo or array camera: give each eye or tile a view with `scene.createView`. A camera has no projection matrix that the sketch reads or sets; `fov`, `near`, `far` and `lensShift` give the lens. Keep your own reference to the camera that you pass to `setActiveCamera`.

## Related pages

- [Scene](scene.md): creating cameras and picking the active one, and `scene.createView` for a second camera in a rectangle of the canvas.
- [Multiple views](../guides/multiple-views.md): split screens and picture in picture.
- [Objects and transforms](objects.md): the calls that cameras share with other objects.
- [Render layers](../concepts/render-layers.md): which objects a camera draws.
- [Input](input.md): the pointer and touches whose positions `screenToRay` takes.
- [Raycasting](raycast.md): finding the objects along a ray.
- [Math helpers](math.md): `quat.lookAt`, and why cameras swap its eye and target.
- [Camera layer masks](https://github.com/null3d-engine/null3d/tree/main/examples/layers): a camera that draws another set of layers every 2 seconds.
- [A picture in picture](https://github.com/null3d-engine/null3d/tree/main/examples/multiple-views): one scene from two cameras, split across the canvas or in an inset.

## API reference

[The API reference](reference/cameras.md) lists every export of this page with its type and description. The engine's doc comments make it.
