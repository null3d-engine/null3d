---
id: api/debug
title: Debug drawing and views
summary: "debug.line, box, sphere, arrow, axes, grid, frustum, light and skeleton; debug.view, the light-map views and the lit channels, debug.cullingSpheres, the ?view switch and add-on views; the light-map switches and the debug start option; debug.probePixel; debug.shadowCamera; the in-page inspector and engine.inspect."
---

# Debug drawing and views

Debug drawing shows where things are in the scene: lines, boxes, spheres, arrows, axes, grids, camera frustums, lights and skeletons. Debug views draw the whole scene with one debug shading, such as its normals, its wireframe or its shadows. The in-page inspector lists the scene and edits its fields. The stats overlay, `debug.frameStats` and `engine.measure` are on [Stats overlay and frame measurement](stats.md).

## Debug drawing

![A grid, a box, a sphere, two sets of axes, an arrow, a line, a camera frustum and a light, drawn as thin lines over a small scene.](../images/api/debug/debug-shapes.webp)

Debug drawing.

`ctx.debug` draws lines into the scene for one frame. Call it in `onUpdate` in every frame that needs the drawing. Each call adds the lines of its shape. The drawing calls are in [draw.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/draw.ts), and the lines draw in [debug_lines.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/debug_lines.rs).

<details>
<summary>Technical details: how the lines draw</summary>

```mermaid
flowchart LR
    calls["ctx.debug calls<br/>in onUpdate"] --> points["The frame's points:<br/>64-bit positions and colors"]
    points --> relative["The core moves each point<br/>relative to the camera"]
    relative --> pass["One draw of every line,<br/>after the opaque objects"]
```

When the frame draws, the engine moves each point relative to the camera in 64-bit floats. Then it draws every line in one call, after the opaque objects. So lines stay precise far from the origin, as objects do, and objects in front of a line hide it. The extra frame that [hold mode](../guides/testing.md#hold-mode) draws for a pass that reads the frame before runs no `onUpdate`, so it draws the lines of the last `onUpdate` again.

</details>

```ts
export default defineSketch(({ scene, materials, geometry, debug }) => {
  const sun = scene.createDirectionalLight({ direction: [-1, -2, -1] });
  const crate = scene.createMesh({
    mesh: geometry.box(),
    material: materials.standard({ color: '#e8554e' }),
    dynamic: true,
  });
  const lookout = scene.createPerspectiveCamera({ position: [6, 2, 0], target: [0, 0, 0], far: 20 });
  return {
    onUpdate() {
      debug.grid(10, 10);
      debug.axes(crate);                                   // follows the crate as it moves and turns
      debug.box([-0.6, -0.6, -0.6], [0.6, 0.6, 0.6], '#ff0000');
      debug.arrow([0, 2, 0], [1, 0, 0], 1.5);
      debug.frustum(lookout);
      debug.light(sun, { position: [0, 3, 0] });
    },
  };
});
```

| Call | What it draws | Default color |
| --- | --- | --- |
| `line(from, to, color)` | A line between two points | Yellow |
| `box(min, max, color)` | The 12 edges of a box that lines up with the world's axes | Yellow |
| `sphere(center, radius, color)` | Three circles around the center, one in each plane of the world's axes | Yellow |
| `arrow(origin, direction, length, color)` | A line from `origin` with a head at its tip, 1 meter long unless `length` says otherwise | Yellow |
| `axes(target, size)` | The x, y and z axes, at a position or on an object, 1 meter long unless `size` says otherwise | Red, green and blue |
| `grid(size, divisions, options)` | A square grid on the horizontal plane, `size` meters wide, with `divisions` cells along each side: 10 meters and 10 divisions by default | Gray, darker through the center when `divisions` is even |
| `frustum(camera, color)` | The near and far planes of a camera's view, and the edges between them | Orange |
| `light(light, options)` | A directional light: a square that faces the light, and an arrow in the direction its light travels | The light's color |
| `skeleton(object, color)` | The joints of an animated object: a line from each joint of a skin to its parent joint | Blue at the joint, green at its parent |

`grid` takes `center`, `color` and `centerColor`, gray (`'#888888'`) and darker gray (`'#444444'`) by default. `light` takes `position`, `size` in meters (1 by default) and `color`.

Colors take the same forms as material colors: a hex string such as `'#ff0000'`, a number such as `0xff0000`, or three linear components from 0 to 1. Positions are in world space, in arrays such as `[x, y, z]` or typed arrays.

### Objects and cameras

`debug.axes(object)`, `debug.frustum(camera)`, `debug.light(light)` and `debug.skeleton(object)` draw at the object's place in the frame that draws them. A skeleton takes the pose that the frame's [animation](animation.md) step gave its joints. A light draws where it stands unless its `position` option gives another place, which suits a directional light, whose position does not change its light. They wait until the engine has updated the frame's transforms and poses, so they never trail a moving object by one frame.

A camera's frustum takes the shape of the canvas, as its view does.

### Release builds

Debug drawing works in development builds only. In a production build, every drawing call and `debug.view` do nothing. The build holds neither the drawing code nor the shaders of the lines and the views. The calls themselves still run.

So work that only feeds debug drawing still costs time: wrap it in `if (import.meta.env.DEV)`, which Vite sets to false in production builds. The stats overlay and `debug.frameStats` work in every build ([stats](stats.md)).

### Limits

- Lines are one pixel wide on every GPU, because WebGPU draws lines no wider. For wide lines, use [lines](lines.md).
- Lines test depth: an object in front of a line hides it.
- A frame draws at most 131,072 lines. The engine leaves out the lines after that, and warns once in the console.
- A frame without debug drawing runs no debug pass, uploads nothing and allocates nothing.

## Debug views

```mermaid
flowchart LR
    view["debug.view('normals')"] --> core["Every mesh's pipeline<br/>takes the debug shading"]
    core --> frame["The next frame draws the view,<br/>clears to black, no tone mapping"]
```

`debug.view(name)` draws every mesh with one debug shading in place of its material, from the next frame on. `debug.view('lit')` draws the materials again. The views are in [debug_view.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/debug_view.rs), and their shaders in [debug_view.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/debug_view.wgsl).

```ts
export default defineSketch(({ debug, input }) => {
  const views = [
    'lit',
    'normals',
    'depth',
    'overdraw',
    'wireframe',
    'shadows',
    'motion',
    'levels',
  ] as const;
  let shown = 0;
  return {
    onUpdate() {
      if (input.wasPressed('KeyV')) {
        shown = (shown + 1) % views.length;
        debug.view(views[shown]);
      }
    },
  };
});
```

| View | What it shows |
| --- | --- |
| `'lit'` | The materials' own shading, as without a debug view |
| `'normals'` | Each surface's normal in world space as a color: x as red, y as green and z as blue, each from -1 to 1 as 0 to 1 |
| `'depth'` | The distance from the camera as a gray: white at the near plane, black at the far plane. A perspective camera's distance takes a logarithmic scale, so near and far objects both show. An orthographic camera's scale is linear |
| `'overdraw'` | Light that each surface adds to the pixels it covers, with no depth test. Bright pixels are covered many times, so they cost the most shading. The [8-bit path](../concepts/color-management.md#the-8-bit-path) adds the light after the sRGB encoding, so layers brighten faster there |
| `'wireframe'` | The edges of each triangle as lines one pixel wide, in the material's color |
| `'shadows'` | How much of the main directional light's shadow falls on each surface, as a gray: black in full shadow, white in full light. The gray is the factor that lit shading multiplies the sun's light by. A surface that faces away from the sun is black, as no sunlight reaches it. A surface that receives no shadows, or whose material takes no light, is white |
| `'shadows-local'` | How much of the spot and point lights' shadows fall on each surface, as a gray: black in full shadow, white in full light. Each pixel shows the least factor of the lights that reach the surface and light the side it shows, which is the share of their light that the shadows leave. A surface that no local light lights, or whose material takes no light, is white. Rings and speckles of self-shadow on a surface that nothing else shadows show where a light sits too close to the surface for its bias |
| `'motion'` | How far each pixel's surface moved on the screen since the last frame, the camera's move included, as a color. The hue gives the direction: red to the right, yellow-green downward, cyan to the left and violet upward. The brightness gives the length, full at 16 pixels. A still pixel is black. Moving objects, instance batch rows, skinned and morphed meshes and the vertex offsets of custom materials all show their motion. See-through surfaces show the motion of what lies behind them |
| `'levels'` | One color for each [level of detail](../concepts/lod.md) that a draw picks: blue for the base mesh, then green, yellow, orange, red, purple and cyan for the first six lower levels, and gray for every level past them. Where two levels hand over in a fading band, a dither mixes the two colors. A source that the size rule or a draw range hid draws at its base level in a striped magenta marker, so the view shows what the culling dropped instead of a hole |
| `'lightmap'` | The light that each material's [light map](materials.md#texture-maps) gives, times its `lightMapIntensity` and the bake's scale, before the light's direction weights it |
| `'lightmap-direction'` | The direction that a directional light map stores, as 0.5 + 0.5 × the direction: x as red, y as green and z as blue. A zero direction is mid-gray, 128 in each channel. A light map without a direction shows dark blue |
| `'lightmap-zero'` | The light map's light as a gray, each texel whose stored light is exactly 0 in magenta, and each texel whose largest decoded channel lies below the black threshold in red, one texel at a time with no blending. The black threshold is the fixed linear decode of sRGB byte 8, about 0.0024 at scale 1. The view compares the stored texel times the file's scale with it, so the mark follows the file's scale, as the pixel probe's verdict does. An RGBM texel counts by its decoded light, so a texel whose alpha is 0 is a zero texel whatever its color. A material without a light map shows dark blue. A mesh that lacks the second set of texture coordinates, on a material whose light map reads that set, shows orange |
| `'lightmap-weight'` | The weight that a directional light map gives the surface at each pixel, after the normal map and the guard, drawn as the weight over two: mid-gray is a weight of 1, black removes the baked light and white doubles it. A material without a directional light map shows dark blue, as do its surfaces without one |
| `'environment-share'` | The share of the light at each pixel that the scene's environment and reflection probes give: their diffuse light and their reflection, with the reflection's multiple scattering, from 0 to 1, before the exposure and the tone mapping. The total is the light that the channel's own shading drew: the sun, the clustered lights, the light map's baked light, the ambient and hemisphere light, the environment and the probes, the screen-space bounce and the screen-space and planar reflections, without the surface's own emissive light. The numerator leaves out the bounce light, the grid's light and any screen-space or planar reflection. The channel carries the standard material's skin, morph, index-read instance, tangent frame, displacement, parallax, bump and received shadows; a pair with a feature the channel does not carry (an area light, a coat and sheen, a vertex colour, light through it, weighted blending, row values, an alpha test, or a light probe grid) draws without that feature's light, so its share is that of the shading the channel drew. A surface that takes no light around it is black. A pair that the standard material does not draw, such as an unlit, sprite or custom pair, shows dark blue. The skin pass's subsurface scatter is not part of it |

- A debug view clears to black and hides the background texture. It uses no tone mapping and no exposure, so its colors reach the canvas as the table gives them. The motion view colors every pixel, the background too, and a background that the camera's turn moves shows that motion.
- The motion view shows the engine's motion vectors, which [the render graph](../concepts/render-graph.md#motion-vectors) explains. While it shows, the engine keeps the last frame's transforms and skinning results on the GPU. In other frames it keeps nothing and draws no motion pass. In [hold mode](../guides/testing.md#hold-mode) the engine draws the frame before the held one too, so the held frame shows one step of motion.
- The shading views ignore what a material changes: maps, vertex colors, alpha, blending, depth options and custom shaders, vertex offsets included. The light-map views read the light map, and the displacement map of a material with parallax. A mesh keeps its place and the faces it culls.
- The first frame of a view downloads its shader file and builds its GPU pipelines. The scene keeps running in the view before it until they are ready, and `await scene.warmUp()` waits for the new view. When the file does not load, or does not arrive within 30 seconds, the engine stays in the view from before and reports [E1451](../errors/E1451.md). A held picture then fails with [E1408](../errors/E1408.md), so it never shows another view. The next call for the view starts the download again when it failed, and waits for the same download when it took too long. If the server never answers, reload the page.
- The wireframe view keeps an edge list for each mesh once it has shown, which takes twice the GPU memory of the mesh's triangle indices.
- The levels view reads the level of each draw from the culling that picks it. Each level is a bucket of its own, so the view needs no shader for each material.
- The light-map views show the texels that the material reads. A light map from `assets.loadLightMap` holds its padding: each lit island extends into the unlit space by 8 texels, unless the load sets another `padding`. Load the map with `padding: 0` to see the bake's own zero texels in the zero view. Every GPU path adds up to a step of dither to each channel, so magenta can read 254 or 1 in a channel.
- The light-map views draw a displaced mesh without its displacement. On a material with parallax, they move the texture coordinates as the material does, so they read the texels that the lit surface shows.
- The weight view draws the lit shader's own weight, after the normal map and the guard. The standard material's shading draws it, with the weight over two in place of the color. A pair that another material draws, such as an unlit, sprite, particle, decal or custom pair, shows dark blue.
- The environment share draws the same shading, with the share of the light that the environment and the probes give in place of the color. Both channels carry the standard material's skin, morph, index-read instance, tangent frame, displacement, parallax, bump and received shadows, and the maps build binds the material's maps and its parallax layout. A pair with a feature that the channel does not carry, such as an area light, a coat and sheen, a vertex colour, light through the surface, weighted blending, row values, an alpha test or a light probe grid, draws the shading without that feature's light; the share is then of the light that the channel drew, not of the frame's. The pixel probe reports each such feature that it checks in the answer's `limits` list; iridescence, anisotropy and an instance batch's row colours it does not check. Both channels add up to a step of dither, as the other views do.
- A material without a light map, or a mesh without texture coordinates, shows dark blue in every light-map view. The other two views draw a mesh that fell back from the second set with its first set, as the lit shading does.
- Debug views work in development builds only. In a release build, `debug.view` does nothing, and the build holds none of the views' shaders or drawing code. A few small parts stay, because the engine shares them: the scene's traversal of objects whose meshes have levels, and the culling's level code. Together they add about 2.4 KB after Brotli to a single-threaded build, and less to a pipelined one. In a development build, a name that the engine does not know, and that no add-on feature registers, fails with [E1213](../errors/E1213.md).
- The engine core, which every build shares, keeps the light-map views' choice of template and the switches' copy of the material rows. They add about 1.3 KB after Brotli to a single-threaded build, and less to a pipelined one.

![Copies of one mesh at growing distances, each in its level's color: blue, green, yellow and orange.](../images/api/debug/levels-view.webp)

The levels view.

### Culling spheres

`debug.cullingSpheres(true)` draws the bounding sphere that culling tests for each of the first 128 objects whose mesh has levels, until `debug.cullingSpheres(false)`. Use it beside the levels view to see why the size rule hid a copy. It reads the mesh's own sphere around the object's origin, so it does not draw the sphere that `setBounds` gave an object. Instance batch rows draw no sphere. `debug.cullingSpheresDrawn()` gives the spheres that the last frame drew, which is zero while the switch is off, so a page can tell that the switch drew them rather than nothing.

### The view from the address

`?view=<name>` picks any debug view on any page, as `?stats` does: in development builds, and in a production build only when the Vite plugin's `urlSwitches` option is on. The views themselves draw in development builds only, as the section above says. A person, or `bunx @null3d/cli shot --page '/your-page?view=levels'`, can then see any demo's levels with no code change. A name that no view has draws the materials.

The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) shows its levels with `?view=levels`.

### Light-map switches

Three switches change the values that every material gives the GPU. A lit frame then shows what a light map, its direction or the environment adds. They act in every view:

| Call | Address switch | What it draws |
| --- | --- | --- |
| `debug.lightMaps(false)` | `?lightmaps=off` | Every material without its light map |
| `debug.lightMapDirections(false)` | `?lightmap-direction=off` | Every light map without its direction, so the light map lights each surface evenly |
| `debug.metalEnvironment('off')` | `?metal-env=off` | Every metal without the environment's light |
| `debug.metalEnvironment('on')` | `?metal-env=on` | Every metal with at least the environment's full light: its `envIntensity` raised to 1 |

`debug.lightMaps(true)`, `debug.lightMapDirections(true)` and `debug.metalEnvironment('material')` draw the materials' own values again. A metal is a material whose `metalness` is above 0. A light map lights the diffuse color, which a metal does not have. So a black metal under a light map that `'on'` lights lacks the environment's light.

The switches never change a material's own values. A value that the sketch sets later, a light map that finishes loading and a new material all draw with the switch too. The switches work in development builds only, as the views do. A value that is not `true` or `false`, or a mode other than `'material'`, `'off'` or `'on'`, fails with [E1213](../errors/E1213.md).

```ts
export default defineSketch(({ debug, page }) => {
  page.onMessage((message) => {
    // Compare the lit frame with and without the baked light.
    if (message === 'no-bake') debug.lightMaps(false);
    if (message === 'bake') debug.lightMaps(true);
  });
});
```

### The debug start option

`createEngine`'s `debug` option starts a development build with a view and the light-map switches before the sketch's setup runs: `{ view, lightMaps, lightMapDirections, metalEnvironment }`. Use it to map a page's own address names to them, such as `?no-bake`. An address switch wins over the option's value that it sets: `?view=`, `?lightmaps=off` or `on`, `?lightmap-direction=off` or `on`, and `?metal-env=off`, `on` or `material`. Each field stands alone, so `?view=normals` beside `{ lightMaps: false }` draws the normals view without the light maps.

An address value outside a switch's words, such as `?lightmaps=yes`, sets nothing, so the option's value holds.

A view name that neither the engine nor an add-on has does not fail. An add-on that registers the view during the setup starts it, and otherwise the scene draws lit, as with `?view=`. A release build ignores the option, even with `urlSwitches` on. A field of the wrong kind, such as `lightMaps: 'off'`, fails with [E1213](../errors/E1213.md), which names the field and the values it takes.

```ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  debug: new URLSearchParams(location.search).has('no-bake') ? { lightMaps: false } : undefined,
});
```

### The pixel probe

`debug.probePixel(x, y)` reads what the frame gives at a point of the canvas, in a development build. `x` and `y` are CSS pixels. They start at the canvas's top-left corner. `scene.pick` takes the same kind of point. The call is async. It picks the surface. It reads the final pixel from the frame.

It draws the lit channels for a few frames to read the weight and the environment's share back from the GPU. Because it changes the view while it runs, the view flickers for those frames.

A reflection probe that captures during those frames records the channel that shows then, so call `probe.capture()` again after the probe. A call reads up to eight frames in a row. It reads the lit frame twice, so a channel frame that an earlier probe left in the pipeline is not mistaken for it. It then reads the pick, and each of the three channels twice. The readback does not cover a moving scene: the values come from different frames, so probe a still frame. It does not cover hold and paused modes either: every read returns the frame that the page holds, so the call refuses with [E1213](../errors/E1213.md).

The answer gives the object's description and its batch row. It gives the hit triangle and point, and the light map's texture coordinates. It reports the radiance, the material's least radiance, the radiance after that floor, and the stored direction at the point.

It gives the mesh's and the shading normals, the guarded direction and its weight. It gives the share of the light from the environment and the probes. It also gives the material's maps by slot, the light around the point, the frame's pixel, and a `verdict`.

| Field | What it holds |
| --- | --- |
| `radiance` | The light map's light at the point, in linear light, after the engine's padding, the material's map transform, the map's own `lightMapRepeat` and `lightMapOffset`, and the file's scale, before the material's `lightMapIntensity`, and before any least-radiance floor that the frame applies |
| `leastRadiance` | The material's least radiance for its light map, in the map's decoded light, as the lit shader applies it. It is 0 when the material draws the map as the file holds it, or when the light map's bake scale is 0, an `rgb8` file at scale 0, which draws no light. It is null where the probe cannot sample the map |
| `flooredRadiance` | The light map's radiance after the least-radiance floor, which the lit shader multiplies by `lightMapIntensity`. It equals `radiance` when the material sets no floor, and it is null where the probe cannot sample the map |
| `direction` | The stored direction as the GPU reads it, after the filter's blend |
| `meshNormal`, `shadingNormal` | The mesh's interpolated normal, and the normal after the normal map and the guard's other inputs, which the lit channel draws |
| `guardedDirection`, `weight` | The direction after the mirror and the lean, and the weight that the frame drew, read from the `lightmap-weight` channel |
| `environmentShare` | The share of the light from the environment and the reflection probes, read from the `environment-share` channel. While `limits` is not empty, it is the share of the light that the channel drew, not of the frame's pixel |
| `limits` | The features that the pair uses, the channels' builds leave out and the probe checks: `'an area light'`, `'a coat'`, `'a sheen'`, `'vertex colours'`, `'light through the surface'`, `'weighted blending'`, `'row values'`, `'an alpha test'` and `'a light probe grid'`. The channel also leaves out iridescence, anisotropy and an instance batch's row colours, which the probe does not check, so an empty list does not by itself prove the share is of the frame's pixel. The area-light and grid checks are scene-level: an area light must be visible, share a layer with the camera and reach the point, and the grid is named only for a lit pair that takes diffuse light, not for a metal or a layered pair. Empty when the pair uses none of the checked features |
| `environment` | The scene's environment intensity, the material's `envIntensity`, `environmentDiffuse` and `probeReflections`, the reflection probe whose box holds the point, and the environment's irradiance at the mesh normal |
| `pixel` | The red, green, blue and alpha of the frame's pixel, from 0 to 255 |

The `verdict` names the first cause that the probe found for a dark surface, in this order:

| Verdict | When |
| --- | --- |
| `'near-black radiance'` | The radiance that the frame reads at the point, after the material's least-radiance floor, is below the black threshold: the fixed linear decode of sRGB byte 8, about 0.0024. A texel that a floor lifts above the threshold is not this cause, so `radiance` can be below it while `flooredRadiance` clears it |
| `'direction opposes the normal'` | The stored direction points below the surface: its dot product with the mesh's normal is below 0 |
| `'metal with no environment'` | A metal whose `envIntensity` is 0, or whose scene has no environment or reflection probe that reaches the point |
| `'mesh lacks the light map UV set'` | The light map reads the second texture coordinates, and the mesh has no second set |
| `'no light regime'` | A lit surface with no light map, no light around it, no direct light that the camera draws and no emissive color |

A surface whose verdict is null has a light path that the probe does not fault. The probe runs in development builds only. A release build refuses the call with [E1213](../errors/E1213.md).

A development build keeps each loaded light map's radiance payload beside the direction payload that it keeps anyway, so the probe can sample the map. That is 3 bytes a texel for an `rgb8` map and 8 for an `rgba16float` one, on top of the map's GPU texture. A scene that loads many light maps pays this memory in its development build only.

The probe applies the material's light map transform, the map's own `lightMapRepeat` and `lightMapOffset`, the file's scale and the material's least-radiance floor, as the lit shader reads the texel. It reports the floor's radiance before the material's `lightMapIntensity`.

### Views from add-ons

An add-on adds a view of its own through the `debugViews` field of its [feature description](features.md#the-fields). Each view gives its name and a `set` callback, which hears when the view starts and stops. The add-on draws the view itself, with its own materials or its own debug drawing. Picking an add-on's view clears the engine's own view, so the two never draw together.

A name that no feature has registered yet clears it too. A view's name must not name one of the engine's views, and each name belongs to one add-on. The [water demo](https://github.com/null3d-engine/null3d/tree/main/examples/water) registers a view of its own, which `?view=water-bounds` shows.

```ts
host.add(
  defineFeature({
    name: 'terrain',
    debugViews: [
      {
        name: 'terrain-blocks',
        set: (active) => {
          blocks.watchLevels(active);
        },
      },
    ],
  }),
);
```

### Watch the shadow cascades from elsewhere

`debug.shadowCamera(camera)` places the main directional light's [shadow cascades](../concepts/shadows.md) from another camera. The active camera still draws the frame. Keep the active camera still, and move and turn the other one as a player would. In the `'shadows'` view, a shadow edge that crawls or shimmers then shows at once.

Nothing else in the frame moves. `debug.shadowCamera()` with no camera places the cascades from the active camera again.

```ts
export default defineSketch(({ scene, debug, time }) => {
  const player = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] });
  const watcher = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] });
  scene.setActiveCamera(watcher);
  debug.shadowCamera(player);
  debug.view('shadows');
  return {
    onUpdate() {
      player.setPosition(Math.sin(time.now * 0.2) * 0.05, 2, 8);  // a slow sway
    },
  };
});
```

The cascades keep their boxes and their split distances from the other camera's view, so they fall where they fall in that camera's own frames. In a release build the call does nothing.

## The in-page inspector

`?inspect` opens a panel at the left edge of the page, over the canvas, that lists the scene's objects, outlines the one you select and edits its fields. On the page, `engine.inspect(call, args)` runs the same calls from your own code, and `window.__null3dInspector` holds them for [the MCP server](../guides/debugging.md#the-mcp-server), which lets a coding agent read and change the scene. These exist in a development build only. A held page or a replay publishes no bridge and opens no panel.

[The in-page inspector](../guides/debugging.md#the-in-page-inspector) lists the calls. The panel is in [inspector.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/inspector.ts).

## Related pages

- [Stats overlay and frame measurement](stats.md): the overlay, `debug.frameStats` and `engine.measure`.
- [Debugging](../guides/debugging.md): the inspector, the MCP server and common failures.
- [Performance guide](../guides/performance.md): what a debug view costs in a frame.
- [Render graph](../concepts/render-graph.md): the passes that the graph dump lists.

## API reference

[The API reference](reference/debug.md) lists every export of this page with its type and description. The engine's doc comments make it.
