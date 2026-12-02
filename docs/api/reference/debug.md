---
id: api/reference/debug
title: "Debug drawing and views: API reference"
generated: true
summary: "Every export of the Debug drawing and views API, from the engine's doc comments."
---

# Debug drawing and views: API reference

> [Debug drawing and views](../debug.md) explains these exports. The engine's doc comments make this page.

## `countPerSecond`

Source: [packages/engine/src/shared/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/stats.ts).

```ts
function countPerSecond(intervalsMs: ArrayLike<number>, seconds = Math.floor(spanMs(intervalsMs) / 1000)): number[]
```

Import from `@null3d/engine/stats`.

Events in each whole second, from the intervals between them. An event falls in the second that the running sum of the intervals reaches at it. It counts the first `seconds` seconds, by default every second that has ended: the ones before the last event's second.

## `Debug`

Source: [packages/engine/src/debug/debug.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/debug.ts).

Interface `Debug`.

Debug drawing and frame figures. The drawing calls draw lines that show where things are, such as bounds, directions and axes. Each draws for one frame only, so call it in `onUpdate` in every frame that needs the drawing. Lines are one pixel wide, and objects in front of them hide them. Colors take the same forms as material colors, and positions are in world space. The overlay of `stats` shows frame figures on the page, and `frameStats` gives the sketch the same figures.

Only development builds draw. In a release build every drawing call does nothing, and the build holds none of the drawing code, apart from one traversal of the scene's objects whose meshes have levels, which the culling spheres read. The calls `stats` and `frameStats` work in every build.

| Member | Description |
| --- | --- |
| `stats(show?: boolean \| StatsOverlayOptions): void` | Shows an overlay of frame figures over a right-hand corner of the canvas, or hides it with `false`: the GPU path, the quality preset, the render scale, the frame rates, CPU time per frame of each thread and phase, GPU time, draw calls, triangles and objects drawn, memory, and the page thread's long tasks and input delay. Its header is a button with the frame rate, which shows and hides the other figures. Options pick whether the overlay starts collapsed to its header, and its corner: the top right by default, or the bottom right. The page draws the overlay and updates it a few times a second. Its code downloads at the first call. The page's `engine.stats` shows and hides the same overlay, and the last call wins. Each call sends a message to the page, so call it when the choice changes, not in every frame. |
| `frameStats(): FrameStats` | The figures that the stats overlay shows, for the sketch: means per frame over about the last half second. Call it each time you need figures, and read them from the object it returns. It allocates nothing, so a sketch can call it every frame. Its code downloads at the first call, so the figures are 0 until about half a second after that call. The first call also turns on the figures that the engine samples, for the engine's life: GPU time on one frame in eleven, the memory of textures and meshes, and on WebGPU the counts of the objects that the GPU culls. |
| `view(view: DebugViewName): void` | Draws the whole scene with one debug shading in place of every material, from the next frame on, until the next call. `'lit'` draws the materials again. `'normals'` shows each surface's world-space normal as a color, and `'depth'` its distance from the camera as a gray, white at the near plane and black at the far plane. `'overdraw'` adds light for each surface that covers a pixel, so bright pixels cost the most shading. `'wireframe'` draws each triangle's edges in its material's color. `'shadows'` shows how much of the main directional light's shadow falls on each surface, as a gray: black in full shadow, white in full light. Surfaces that face away from the sun are black, and surfaces that receive no shadows are white. `'motion'` shows how far each pixel's surface moved on the screen since the last frame, the camera's move included: its direction as the hue, red to the right, and its length as the brightness, full at 16 pixels. A still pixel is black. `'levels'` gives each level of detail a color of its own and dithers two colors where two levels hand over in a fading band. A source that the size rule or a draw range hid draws at its base level in a striped marker color, so the view shows what the culling dropped. The other views clear to black. Debug views use no tone mapping. A view may also be the name that an add-on registers in its feature description. Only development builds draw them: in a release build the call does nothing. A view's first frame builds its pipelines, so objects can be missing for a few frames after a change. |
| `cullingSpheres(show?: boolean): void` | Draws the bounding sphere that culling tests for each object whose mesh has levels of detail, from the next frame on, until the next call. It draws the first 128 such objects, so a forest of many copies does not fill the frame. Call it beside the `'levels'` view to see where each copy's culling sphere lies, and why the size rule hid one. Only development builds draw it. |
| `cullingSpheresDrawn(): number` | The culling spheres that the last frame drew, of the first 128 objects whose mesh has levels. Zero while `cullingSpheres(false)` holds the switch off, and in a release build, which draws none. A page reads it to tell that the switch drew the spheres rather than nothing. |
| `shadowCamera(camera?: Camera): void` | Places the main directional light's shadow cascades from `camera` instead of from the active camera, from the next frame on, until the next call. The active camera still draws the frame, so it can watch from a fixed place how the cascades move as `camera` moves and turns: shadow edges that shimmer or crawl show at once. Call it with no camera to place the cascades from the active camera again. Only development builds use it: in a release build the call does nothing. |
| `line(from: Vec3Like, to: Vec3Like, color?: ColorInput): void` | Draws a line from one point to another. The default color is yellow. |
| `box(min: Vec3Like, max: Vec3Like, color?: ColorInput): void` | Draws the edges of a box that lines up with the world's axes, from its lowest corner `min` to its highest corner `max`. The default color is yellow. |
| `sphere(center: Vec3Like, radius: number, color?: ColorInput): void` | Draws a sphere as three circles around its center, one in each plane of the world's axes. The default color is yellow. |
| `arrow(origin: Vec3Like, direction: Vec3Like, length?: number, color?: ColorInput): void` | Draws an arrow from `origin` in `direction`, `length` meters long, with a head at its tip. The direction needs no unit length. The default length is 1, and the default color is yellow. |
| `axes(target: Object3D \| Vec3Like, size?: number): void` | Draws x, y and z axes, in red, green and blue, `size` meters long: at a position, or on an object. An object's axes take its position and rotation in the frame they draw in, so they never lag behind it. The default size is 1. |
| `grid(size?: number, divisions?: number, options?: DebugGridOptions): void` | Draws a square grid on the horizontal plane through its center, `size` meters wide, with `divisions` cells along each side. The defaults are 10 and 10. |
| `frustum(camera: Camera, color?: ColorInput): void` | Draws the space that a camera sees: its near and far planes and the edges between them, in the canvas's shape. The camera takes its place in the frame it draws in. The default color is orange. |
| `light(light: DirectionalLight, options?: DebugLightOptions): void` | Draws a directional light as a square that faces its light, with an arrow in the direction its light travels. The light takes its place and direction in the frame it draws in. |
| `skeleton(object: Object3D, color?: ColorInput): void` | Draws the skeleton that animates an object, such as the copy of a model that `scene.instantiate` made: a line from each joint of the model's skins to its parent joint, in the pose of the frame it draws in. Each line is blue at the joint and green at its parent, unless `color` gives one color. An object without an animator draws nothing. |

## `DebugGridOptions`

Source: [packages/engine/src/debug/debug.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/debug.ts).

Interface `DebugGridOptions`.

Options for `debug.grid`.

| Member | Description |
| --- | --- |
| `center?: Vec3Like` | The center of the grid. The default is the origin. |
| `color?: ColorInput` | The color of the grid's lines. The default is gray, `'#888888'`. |
| `centerColor?: ColorInput` | The color of the two lines through the center, which an even number of divisions draws. The default is `'#444444'`. |

## `DebugLightOptions`

Source: [packages/engine/src/debug/debug.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/debug.ts).

Interface `DebugLightOptions`.

Options for `debug.light`.

| Member | Description |
| --- | --- |
| `position?: Vec3Like` | Where to draw the light, such as a place in view for a directional light, whose own position does not change its light. The default is the light's position. |
| `size?: number` | The size of the drawing in meters. The default is 1. |
| `color?: ColorInput` | The color of the drawing. The default is the light's own color. |

## `DebugView`

Source: [packages/engine/src/debug/debug.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/debug.ts).

```ts
type DebugView = EngineDebugView;
```

A debug view of `debug.view`: the materials' own shading with `'lit'`, one debug shading in place of every material, each pixel's motion with `'motion'`, or each draw's level of detail with `'levels'`. An add-on registers further views in its feature description.

## `DebugViewName`

Source: [packages/engine/src/debug/debug.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/debug.ts).

```ts
type DebugViewName = DebugView | (string & {});
```

The name that `debug.view` takes: one of the engine's own views, or a view that an add-on feature registers.

## `EngineDebugView`

Source: [packages/engine/src/debug/view-names.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/view-names.ts).

```ts
type EngineDebugView =
	| 'lit'
	| 'normals'
	| 'depth'
	| 'wireframe'
	| 'overdraw'
	| 'shadows'
	| 'motion'
	| 'levels';
```

One of the engine's own debug views.

## `percentiles`

Source: [packages/engine/src/shared/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/stats.ts).

```ts
function percentiles(samples: ArrayLike<number>): Percentiles
```

Import from `@null3d/engine/stats`.

The median, 95th and 99th percentiles and mean of per-frame samples. It sorts a copy, so call it outside frame code.

## `Percentiles`

Source: [packages/engine/src/shared/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/stats.ts).

Interface `Percentiles`.

A summary of per-frame samples.

| Member | Description |
| --- | --- |
| `count: number` | The number of samples. |
| `median: number` | The middle value. |
| `p95: number` | The 95th percentile: 95% of samples are at or below it. |
| `p99: number` | The 99th percentile: 99% of samples are at or below it. |
| `max: number` | The largest sample, which a frame budget with a ceiling holds. |
| `min: number` | The smallest sample. |
| `mean: number` | The average. |

## `PhaseName`

Source: [packages/engine/src/shared/metrics.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/metrics.ts).

```ts
type PhaseName =
	| 'update'
	| 'commands'
	| 'transforms'
	| 'batches'
	| 'cull'
	| 'record'
	| 'upload'
	| 'replay';
```

A step of a frame that `engine.measure` times. The `update` step is the sketch's own code, in all of its callbacks, and the other steps are the engine's.

## `ratePerSecond`

Source: [packages/engine/src/shared/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/stats.ts).

```ts
function ratePerSecond(intervalsMs: ArrayLike<number>): number | null
```

Import from `@null3d/engine/stats`.

Events per second from the intervals between them: the count over the time they took, so a few long intervals lower the rate as much as they cost. Null without intervals.
