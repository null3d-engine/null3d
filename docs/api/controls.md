---
id: api/controls
title: "Controls (@null3d/controls)"
summary: "Orbit and map controls; fly and first-person controls, with pointer lock; drag, rotate and scale gizmos."
---

# Controls (@null3d/controls)

The `@null3d/controls` package moves a camera with the mouse, the wheel, a trackpad, touch and the keyboard, and it moves, turns and scales scene objects with gizmos. The [glTF model demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) uses orbit controls through the demos' shared helper, as a model viewer does. The package's source is in [controls/src](https://github.com/null3d-engine/null3d/tree/main/packages/controls/src).

<details>
<summary>Technical details: Controls at a glance</summary>

```mermaid
flowchart LR
    events["Pointer, wheel and touch events<br/>on the canvas"] --> input["ctx.input,<br/>once per frame"]
    input --> update["controls.update(dt)<br/>in onUpdate"]
    update --> camera["The camera's position,<br/>turned toward the target"]
    update --> gizmo["A held handle moves,<br/>turns or scales an object"]
```

</details>

| Controls | Call | Moves like |
| --- | --- | --- |
| Orbit | `createOrbitControls` | A model viewer: the camera turns around a target point |
| Map | `createMapControls` | A map or a strategy game: the camera pans over the ground |
| [Fly](#fly-controls) | `createFlyControls` | A flight game: the camera moves in every direction |
| [First-person](#first-person-controls) | `createFirstPersonControls` | A first-person game: the camera walks over the ground and looks around |
| [Gizmos](#gizmos) | `createTransformControls` | An editor: handles move, turn or scale an object |
| [Drag](#drag-controls) | `createDragControls` | Drags objects over a plane that faces the camera |

The controls run in the sketch, where the camera is. They add no DOM listeners: `controls.update(dt)` reads [`ctx.input`](input.md) once per frame and moves the camera, or the object that a gizmo holds.

```sh
bun add @null3d/controls
```

Install the same version as `@null3d/engine` ([Keep versions in step](../getting-started/install.md#keep-versions-in-step)). A page that mixes versions stops with [E1432](../errors/E1432.md).

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createOrbitControls } from '@null3d/controls';

export default defineSketch((ctx) => {
  const camera = ctx.scene.createPerspectiveCamera({ fov: 45, position: [3, 2, 5] });
  ctx.scene.setActiveCamera(camera);
  const controls = createOrbitControls(ctx, camera, {
    target: [0, 1, 0],
    enableDamping: true,
    minDistance: 2,
    maxDistance: 12,
    maxPolarAngle: Math.PI * 0.49,
  });
  return {
    onUpdate(dt) {
      controls.update(dt);
    },
  };
});
```

Pass the whole sketch context, `ctx`, as the first argument. The controls read its input, the canvas size and the user's motion preference. The camera can be a perspective camera or an orthographic one. `createMapControls` takes the same arguments.

## Gestures

| Input | Orbit controls | Map controls |
| --- | --- | --- |
| Left drag, or one finger | Rotate around the target | Pan over the ground |
| Right drag | Pan | Rotate |
| Middle drag, the wheel, or a pinch on a trackpad | Dolly | Dolly |
| Two fingers | Dolly as they spread or close, and pan as they move | Dolly as they spread or close, and rotate as they move |
| Shift, Control or Meta held at the start of a drag | Swap rotate and pan | Swap rotate and pan |

Orbit and map controls are in [orbit-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/orbit-controls.ts).

- Rotate turns the camera around the target, about the +Y axis. A drag as long as the canvas is high turns it once around.
- Dolly moves the camera toward the target or away from it. Each 100 pixels of wheel scroll change the distance by about 5%. A pinch on a trackpad dollies ten times as far as its scroll.
- An orthographic camera zooms instead: it keeps its distance, and the view's height changes by the same factor.
- With `zoomToCursor: true`, the wheel and a pinch zoom toward the point under the pointer, or between the fingers. The camera moves along the ray through that point, and the target moves with it. Over the ground, a camera within 20 degrees of level keeps its target and turns back toward it. A middle drag still dollies toward the target.
- Pan moves the camera and the target together. Orbit controls pan in the plane of the screen. A map drag pans over the ground, and keeps the ground point under the pointer.
- The wheel does nothing during a drag. Scroll after the release dollies, even when the release and the scroll both come between two frames.
- `mouseButtons` and `touches` change what each button and each count of fingers do, such as `mouseButtons: { LEFT: 'pan', RIGHT: 'rotate' }` and `touches: { ONE: 'pan', TWO: 'dolly-rotate' }`. Their fields are `LEFT`, `MIDDLE` and `RIGHT`, and `ONE` and `TWO`. Null gives a button no action.

## The page

The controls read the input that the page forwards. So the page must keep the browser's own gestures off the canvas:

- Give the canvas `touch-action: none` in its CSS. Without it, the browser scrolls or zooms the page, and it cancels the touches.
- Stop the page from scrolling on the wheel, and from zooming on a trackpad's pinch: `canvas.addEventListener('wheel', (e) => e.preventDefault(), { passive: false })`.

## Options

Each option is also a property of the controls, with the same name. A sketch can change a property at any time, such as `controls.enablePan = false`. The table gives each default, and the [API reference](#api-reference) describes each option.

| Options | Use | Default |
| --- | --- | --- |
| `target` | The point the camera orbits and looks at | `[0, 0, 0]` |
| `enabled`, `enableRotate`, `enableZoom`, `enablePan` | Turn off all input, or one gesture | All true |
| `rotateSpeed`, `zoomSpeed`, `panSpeed` | Scale each gesture | All 1 |
| `enableDamping`, `dampingFactor` | Keep the camera moving for a moment after the user lets go | False, 0.05 |
| `minDistance`, `maxDistance` | Limit the dolly | 0, `Infinity` |
| `minZoom`, `maxZoom` | Limit an orthographic camera's zoom. Zoom 1 shows the view's height when the controls start, and zoom 2 shows half of it. | 0, `Infinity` |
| `minPolarAngle`, `maxPolarAngle` | Limit how high and how low the camera goes, as angles from +Y | 0, `Math.PI` |
| `minAzimuthAngle`, `maxAzimuthAngle` | Limit how far the camera goes around the target | `-Infinity`, `Infinity` |
| `screenSpacePanning` | Pan in the plane of the screen, or over the ground | True; false for map controls |
| `zoomToCursor` | Zoom toward the point under the pointer, not toward the target | False |
| `cursor`, `minTargetRadius`, `maxTargetRadius` | Keep the target within a sphere around `cursor`, and out of a smaller one | `[0, 0, 0]`, 0, `Infinity` |
| `keys`, `keyPanSpeed`, `keyRotateSpeed` | Change the keys and their speeds, once `listenToKeyEvents()` turns the keys on | The arrow keys, 7, 1 |
| `autoRotate`, `autoRotateSpeed` | Turn the camera slowly while the user does not drag | False, 2 |
| `mouseButtons`, `touches` | Change what each button and each count of fingers do | The left button and one finger turn, the middle button dollies, and the right button pans. Two fingers dolly and pan. Map controls pan with the left button and one finger, turn with the right button, and dolly and turn with two fingers. |

`controls.target` and `controls.cursor` are arrays `[x, y, z]`. Change it in place, for example with `vec3.set(controls.target, 0, 1, 0)` from the [math helpers](math.md). The next `update` turns the camera toward it.

## Each frame

Call `controls.update(dt)` once per frame in `onUpdate`, with the step that `onUpdate` receives. It returns true when the camera or the target moved.

- `update` allocates nothing, so you can call it in every frame. The engine's allocation benchmark checks this in every frame and through every gesture.
- With damping, each frame applies a share of the motion that remains: `dampingFactor` at 60 frames per second. The share suits the frame's step, so the motion takes the same time at every frame rate.
- The sketch can move the camera itself with `camera.setPosition`. The controls carry on from the new position at the next `update`.
- Auto-rotation stops while the user asks for less motion. [Accessibility](../guides/accessibility.md) explains the preference.
- If the camera has a parent, the parent must not be rotated. The controls turn the camera with `lookAt`, which assumes that.

`rotateLeft(angle)`, `rotateUp(angle)`, `pan(deltaX, deltaY)`, `dollyIn(scale)` and `dollyOut(scale)` move the camera from code, and the next `update` applies them. `stop()` drops the motion that damping still carries, so the camera is still from the next `update` on: call it when something else takes the camera, such as a route, or the fling resumes at the handover. `getDistance()`, `getPolarAngle()` and `getAzimuthalAngle()` read the camera's place. Use them to drive the controls with keys or a gamepad:

```ts
const { input } = ctx;
return {
  onUpdate(dt) {
    const turn = input.value('GamepadRightStickRight') - input.value('GamepadRightStickLeft');
    controls.rotateLeft(2 * turn * dt); // turns as a drag to the right does, up to 2 radians a second
    if (input.isDown('ArrowUp')) controls.pan(0, 400 * dt); // 400 pixels a second
    controls.update(dt);
  },
};
```

### Keys

The keys are off until the sketch calls `controls.listenToKeyEvents()`, as in three.js. three.js's call takes a DOM element. The sketch already reads the keys, so this call takes none. `stopListenToKeyEvents()` turns them off again.

- The arrow keys pan the camera by `keyPanSpeed` pixels of a drag at each step, 7 by default.
- With Shift, Control or Meta down, the arrow keys turn the camera instead. `keyRotateSpeed` scales each turn.
- `keys` changes the keys, such as `keys: { LEFT: 'KeyA', UP: 'KeyW', RIGHT: 'KeyD', BOTTOM: 'KeyS' }`. Each is a [key code name](input.md).
- A press takes one step, as one `keydown` event does in three.js. A held key repeats after half a second, then 30 times a second. The browser's own key repeat sets that rate for three.js, so it can differ from system to system.

### Save and reset

`controls.saveState()` keeps the target, the camera's position and an orthographic camera's zoom. `controls.reset()` puts them back. Without a saved state, it puts back the state from when the controls started. As in three.js, `reset` then updates once and ends the user's drag.

## Fly controls

`createFlyControls(ctx, camera, options)` makes fly controls. They move the camera along its own axes and turn it about them, so the camera can loop and roll. Fly controls are in [fly-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/fly-controls.ts).

```ts
import { createFlyControls } from '@null3d/controls';

const controls = createFlyControls(ctx, camera, { movementSpeed: 10, rollSpeed: Math.PI / 24 });
return {
  onUpdate(dt) {
    controls.update(dt);
  },
};
```

| Input | Fly controls |
| --- | --- |
| W, S | Move forward and back |
| A, D | Move left and right |
| R, F | Move up and down |
| Arrow keys | Turn up, down, left and right |
| Q, E | Roll left and right |
| The pointer's place on the canvas | Turn: not at all at the middle, and at full speed at an edge |
| Left and right buttons | Move forward and back |

| Option | Default |
| --- | --- |
| `movementSpeed` | 1 |
| `rollSpeed` | 0.005 |
| `dragToLook` | False |
| `autoForward` | False |

- `movementSpeed` is in world units per second. `rollSpeed` sets how fast the keys and the pointer turn the camera. At full turn, the camera turns about twice `rollSpeed` radians per second.
- The pointer steers whenever it moves over the canvas, and its turn holds until it moves again. With `dragToLook: true`, the pointer steers only during a drag, and the buttons do not move the camera.
- `autoForward: true` moves the camera forward all the time, unless S or the right button moves it back.
- The keys add to the pointer's turn.
- The camera stores its pose in 32-bit floats, so fly and first-person controls keep their own copy in double precision. At each `update`, they take a pose that the sketch set, and carry on from it.

## First-person controls

`createFirstPersonControls(ctx, camera, options)` makes first-person controls. Without a pointer lock, keys walk and a drag looks around. While the canvas holds the [pointer lock](#pointer-lock), the mouse turns the view. First-person controls are in [first-person-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/first-person-controls.ts).

![A ruined temple with fluted columns and burning braziers, seen from eye height.](../images/api/controls/walk-and-fly.webp)

First-person and fly controls.

```ts
import { createFirstPersonControls } from '@null3d/controls';

const controls = createFirstPersonControls(ctx, camera, { movementSpeed: 4, lookSpeed: 0.1 });
return {
  onUpdate(dt) {
    controls.update(dt);
  },
};
```

| Input | First-person controls |
| --- | --- |
| W or Up, S or Down | Walk forward and back over the ground |
| A or Left, D or Right | Walk left and right |
| R, F | Move up and down |
| Left drag, or one finger | Look around, and walk forward along the view |
| Right drag, or two fingers | Look around, and walk back along the view |
| Middle drag | Look around |
| The mouse, while the pointer is locked | Look around |

| Option | Default |
| --- | --- |
| `movementSpeed` | 1 |
| `lookSpeed` | 0.005 |
| `dampingFactor` | 0.1 |
| `lookVertical` | True |
| `autoForward` | False |
| `constrainVertical`, `verticalMin`, `verticalMax` | False, 0, `Math.PI` |
| `heightSpeed`, `heightCoef`, `heightMin`, `heightMax` | False, 1, 0, 1 |
| `pointerSpeed` | 1 |

- The keys walk over the ground, in the direction the view faces around +Y. Two keys at once walk no faster than one.
- A drag turns the view at a speed that grows with the drag's length, in `lookSpeed` degrees per second for each pixel. While a key walks forward or back, a press only looks.
- When two fingers are down, the first finger's movement turns the view.
- Moves and turns start and stop smoothly: each frame applies a share of the change of speed that remains, `dampingFactor` at 60 frames per second. The share suits the frame's step, so the motion takes the same time at every frame rate.
- The controls turn the camera with no roll. A drag tips the view at most 85 degrees above or below the level. `constrainVertical` with `verticalMin` and `verticalMax` maps the view's angle into that range, and `lookVertical: false` keeps the view level.
- `heightSpeed`, with `heightCoef`, `heightMin` and `heightMax`, walks faster forward the higher the camera is. `autoForward` walks forward along the view all the time.
- `lookAt(x, y, z)` turns the camera toward a point.

### Moving from code

To move the camera from the sketch's own code, set `movementSpeed: 0`, so the keys do not walk, and call the controls' `moveForward(distance)` and `moveRight(distance)`. The call `moveForward` walks over the ground at right angles to the camera's right, and `getDirection(out)` gives the direction of the view:

```ts
const controls = createFirstPersonControls(ctx, camera, { movementSpeed: 0 });
return {
  onUpdate(dt) {
    controls.update(dt);
    const walk = (ctx.input.isDown('KeyW') ? 1 : 0) - (ctx.input.isDown('KeyS') ? 1 : 0);
    const strafe = (ctx.input.isDown('KeyD') ? 1 : 0) - (ctx.input.isDown('KeyA') ? 1 : 0);
    controls.moveForward(walk * 5 * dt); // 5 meters a second
    controls.moveRight(strafe * 5 * dt);
  },
};
```

## Pointer lock

The page asks the browser to lock the pointer to the canvas with `engine.requestPointerLock()` ([Page API](engine.md#the-running-engine)). The browser then hides the pointer and sends the mouse's movement, with no edge to stop it. Browsers lock the pointer only right after the user acts, so call it in a click or key handler on the page:

```ts
// main.ts, on the page
canvas.addEventListener('click', () => {
  engine.requestPointerLock().catch(() => {
    // E1425: the browser refused, such as on a phone, or just after the user pressed Esc
  });
});
```

An engine started with `input: false` reads no movement, and `engine.requestPointerLock()` fails there with [E1426](../errors/E1426.md). The page's own input code then locks the canvas and reads the movement, as [Input off](input.md#input-off) says.

While the pointer is locked, `ctx.input.pointer.locked` is true, and `pointer.dx` and `pointer.dy` give the mouse's movement ([Input](input.md#the-pointer)). First-person controls then turn the view by the movement ([first-person-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/first-person-controls.ts)):

- Each pixel turns the view by 0.002 radians times `pointerSpeed`.
- The view stays between `minPolarAngle` and `maxPolarAngle` from +Y. The limits apply after a frame's moves add up.
- A drag looks around no more, and the buttons do not walk, so the sketch can use them, for example to fire.

These options follow three.js's PointerLockControls, and the drag options follow its FirstPersonControls. The 85-degree cap applies only to a drag, and `minPolarAngle` and `maxPolarAngle` apply only while the pointer is locked. `constrainVertical` maps the view's angle into `verticalMin` to `verticalMax` in both cases.

The user ends the lock with Esc, and the page with `document.exitPointerLock()`. Destroying the engine also ends it.

The [first-person and fly controls demo](https://github.com/null3d-engine/null3d/tree/main/examples/walk-and-fly) walks through a ruined temple. A click asks for the pointer lock, and Space switches between first-person and fly controls.

## Gizmos

`createTransformControls(ctx, camera, options)` draws handles on one object, and a drag of a handle moves, turns or scales that object. The [gizmos demo](https://github.com/null3d-engine/null3d/tree/main/examples/gizmos) selects one of three pieces and drags its handles. The controls are in [transform-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/transform-controls.ts), with the handle drag in [gizmo-drag.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/gizmo-drag.ts).

![Move handles, an arrow per axis and plane tiles, on a selected sphere on a plinth.](../images/api/controls/gizmo-handles.webp)

The gizmo in translate mode.

```ts
import { createTransformControls } from '@null3d/controls';

const gizmo = createTransformControls(ctx, camera, { mode: 'translate' });
gizmo.attach(crate);
return {
  onUpdate(dt) {
    gizmo.update(dt);
    // The camera stays still while a handle holds the pointer.
    if (!gizmo.dragging) cameraControls.update(dt);
  },
};
```

A press on a handle begins a drag, and the pointer then moves, turns or scales the object. `update(dt)` returns true when it changed the object. `gizmo.dragging` is true while a drag holds a handle.

| Mode | Handles | A drag |
| --- | --- | --- |
| `'translate'` | An arrow on each axis, a tile in each plane, and a cube at the center | Moves the object along the axis or over the plane, or over the screen for the center cube |
| `'rotate'` | A ring on each axis, and an outer ring that faces the camera | Turns the object about the axis, by the angle that the pointer sweeps around it |
| `'scale'` | A rod with a cube on each axis, and a cube at the center | Scales the object along the axes that the handle names |

- `gizmo.axis` names the handle under the pointer, or the one that a drag holds: `'X'`, `'Y'`, `'Z'`, `'XY'`, `'YZ'`, `'XZ'`, `'XYZ'` or `'E'`. `gizmo.object` is the object that `attach` picked.
- `mode` picks the handles, and `space` picks between the world's axes and the object's own. A scale drag always follows the object's own axes.
- `showX`, `showY` and `showZ` hide the handles of an axis, and the planes that it lies in.
- `showXY`, `showYZ` and `showXZ` hide one plane handle each. As in three.js, a flag hides each handle whose name holds its pair, so `showXY: false` and `showYZ: false` also hide the center cube.
- `minX`, `maxX`, `minY`, `maxY`, `minZ` and `maxZ` limit a move. The drag clamps the object's position relative to its parent, after any snap, as three.js does. The defaults set no limit.
- `translationSnap`, `rotationSnap` and `scaleSnap` round a move in meters, a turn in radians and a scale to steps. Null, the default, gives a free drag.
- `size` scales the handles on the screen. They keep the same share of the screen as the camera moves.
- A turn follows the pointer around the ring, so the handle stays under it. An object turns by the angle that the pointer sweeps around the axis.
- A finger presses and drags a handle as the mouse does. Give the canvas `touch-action: none` as for the camera controls.
- The handles draw over the scene, so a handle that lies behind a wall still shows and still takes the pointer.
- The handle meshes take `levels: false`. The handles keep one share of the screen, so a level would never switch.

The handles answer a raycast on a layer of their own, so a press tests the gizmo alone. No scene object stands between the pointer and a handle. The scene's objects still take pointer events under a handle. In a click handler, skip the click while `gizmo.dragging` is true, as the [gizmos demo](https://github.com/null3d-engine/null3d/blob/main/examples/gizmos/sketch.ts) does.

By default the handles use layers 30 and 29. When a camera draws every layer, set `layers` and `pickLayers` to two other layers, as masks such as `1 << 28`.

<details>
<summary>Technical details: the gizmo's layers</summary>

`layers` is the layer that the handles draw on, which the controls add to the camera's layers and take away at `destroy`. `pickLayers` is the layer of the handles that answer a raycast, which no camera draws.

</details>

`gizmo.destroy()` removes the handles and gives the camera back its own layers. `gizmo.detach()` hides the handles and leaves the object where it is.

## Drag controls

`createDragControls(ctx, camera, objects, options)` drags any object of a list over a plane that faces the camera. The right button turns the object instead, about the camera's axes. Drag controls are in [drag-controls.ts](https://github.com/null3d-engine/null3d/blob/main/packages/controls/src/drag-controls.ts).

```ts
import { createDragControls } from '@null3d/controls';

const dragger = createDragControls(ctx, camera, [crate, barrel], {});
return {
  onUpdate(dt) {
    dragger.update(dt);
    if (!dragger.dragging) cameraControls.update(dt);
  },
};
```

- A press on an object of the list takes hold of it, and the pointer then drags it over the plane through its place at the press, facing the camera.
- `dragger.dragging` is the object that a drag holds, or null. `dragger.hovered` is the object under the pointer, and `dragger.state` is `'pan'` or `'rotate'`.
- `recursive` drags a child of a listed object as that object, and `transformGroup` drags the outermost listed object that holds the one under the pointer.
- `mouseButtons` and `touches` change what each button and each finger does: `'pan'` drags and `'rotate'` turns. The defaults are `{ LEFT: 'pan', MIDDLE: 'pan', RIGHT: 'rotate' }` and `{ ONE: 'pan' }`.
- `layers` sets the layers that the pointer's ray tests. The default is layer 0 alone.
- `rotateSpeed` scales the turn that a rotate drag makes.

## Related pages

- [Input](input.md): the pointer, the wheel and the touches that the controls read.
- [Cameras](cameras.md): the camera that the camera controls move.
- [Objects and transforms](objects.md): the setters that a gizmo calls.
- [Raycasting](raycast.md): the ray that a gizmo casts to find the handle under the pointer.
- [Page API](engine.md): `engine.requestPointerLock()`.
- [The three.js mapping](../porting/threejs-mapping.md): `OrbitControls`, `MapControls`, `FlyControls`, `FirstPersonControls`, `PointerLockControls`, `TransformControls` and `DragControls` beside their null3D names.

## API reference

[The API reference](reference/controls.md) lists every export of this page with its type and description. The engine's doc comments make it.
