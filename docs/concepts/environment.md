---
id: concepts/environment
title: Sky, fog and environment light
summary: "Environment maps, reflection probes and the light probe grid; sky and physical-sky backgrounds; fog and volumetric fog; time of day."
---

# Sky, fog and environment light

An environment map holds the light that reaches a point from every direction. The sky can make that light, and a reflection probe or a light probe grid varies it by place. Fog fades objects toward one color, and volumetric fog lights the air itself. This page covers the environment, the probes, the background, the fog and the time of day.

<details>
<summary>Technical details: Sky, fog and environment light at a glance</summary>

```mermaid
flowchart LR
    file["An HDR, EXR or KTX2 file,<br/>or the built-in room"] --> env["Environment map"]
    sky["The sky: analytic or physical"] --> env
    env --> light["Reflections and diffuse<br/>light on every surface"]
    probe["A reflection probe<br/>light near a point"] --> light
    grid["The light probe grid<br/>light that varies by place"] --> light
    background["The background"] --> view["What the camera shows"]
    fog["Fog: distance haze,<br/>volumetric in the lights"] --> scene["The scene's color"]
    light --> scene
```

</details>

## Environment maps

An environment map holds the light that reaches a point from every direction, such as a sky, a street or a room. Metal and glossy surfaces reflect it, and every surface takes some of it as diffuse light. Metals need it most, since they have almost no diffuse color and show only what they reflect. The [`environment.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts) module holds the settings, [`panorama.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/panorama.ts) builds the map from an HDR file, and [`ibl.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/ibl.wgsl) lights a surface from it.

![Plastic and metal spheres, from rough to smooth, over a polished floor, lit by the Venice sunset environment map.](../images/concepts/lighting/environment.webp)

Light from an environment alone. The demo filters the HDR file at load, which gives the same map as the assets env command.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials, geometry }) => {
  // The built-in room: soft, neutral light, with no file of your own.
  scene.setEnvironment(await assets.builtinEnvironment('room'));
  const chrome = materials.standard({ color: '#d8d8d8', metalness: 1, roughness: 0.1 });
  scene.createMesh({ mesh: geometry.sphere(), material: chrome });
  return {};
});
```

The table below lists the call that gives each other source.

The fast path is one KTX2 file, which `bunx @null3d/cli assets env` makes from an HDR image before you publish:

- A cube map with one level for each step of roughness. Level 0 holds the light itself, for mirrors. Each smaller level holds the light blurred as a rougher surface reflects it, with the GGX distribution of the standard material.
- Nine spherical harmonics coefficients, the diffuse light from each direction in a few numbers.

The tool filters the map before you publish, so a page does no prefiltering before it draws. [The asset pipeline](../guides/assets-pipeline.md#environment-maps) gives the command's options and the file's sizes.

The engine also reads the HDR image itself, a Radiance (`.hdr`) or OpenEXR (`.exr`) file. A worker reads the file, and the GPU filters it at load with the asset tool's steps. On every GPU path, the map lies on average within a tenth of a step of 255 of the tool's map of the same file. As in the tool's map, light past the 16-bit float limit, such as an unclipped sun, keeps its share of the rough levels.

The built-in room needs no file. The GPU draws the room into a cube map and filters it for each roughness when a sketch first asks for it. It follows the asset tool's steps, so it gives the same map as `bunx @null3d/cli assets env --builtin room`.

The sky's environment needs no file either. The GPU draws the sky that `scene.setBackground({ sky })` shows into a cube map, and filters it for each roughness. The map follows the sky by itself: when the sun moves, the map refreshes over the next frames. [Sky and backgrounds](#sky-and-backgrounds) says how.

### How an environment lights a surface

The standard material takes the environment's light in these ways:

- Specular light comes from the cube map, along the view's reflection about the surface's normal. A rough surface reads a smaller, blurrier level.
- Diffuse light comes from the nine coefficients, along the surface's normal.
- A table of split-sum terms weighs the two by the view's angle, the roughness and the metalness. Fdez-Agüera's multiple-scattering model adds back the light that a rough surface reflects more than once.
- The occlusion map darkens the diffuse light, and [leaves the corners of pale surfaces warm](../api/materials.md#warm-corners). It darkens the specular light too, by the specular occlusion of Lagarde and de Rousiers, which depends on the view's angle and the roughness.
- The specular light fades where a normal map tilts the reflection below the mesh's own surface.

A small table picks the level that each roughness reads. [`ibl.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/ibl.wgsl) holds these reads.

`scene.setEnvironment(environment, { intensity, rotation })` sets the scene's environment, and `scene.setEnvironment(null)` removes it. `intensity` scales the light. `rotation` turns the environment by Euler angles in radians, in the order X, Y, Z. The call allocates nothing, so a sketch can turn the environment in every frame.

A material's `envIntensity` scales the environment's light on that material alone, and multiplies the scene's `intensity`. A scene has one environment. For the light of one place in the scene, use a [reflection probe](#reflection-probes).

| Call | Gives |
| --- | --- |
| `assets.loadEnvironment(url)` | An environment from a file of `bunx @null3d/cli assets env`, or from a Radiance or OpenEXR file that the GPU filters at load |
| `assets.environmentFromData({ width, height, data })` | An environment from the pixels of an image that your code computes, filtered as an HDR file is ([Environments from pixels](../api/assets.md#environments-from-pixels)) |
| `assets.builtinEnvironment('room')` | A white room with six boxes and glowing panels, blurred by 0.04 radians. The GPU makes it, so no file downloads |
| `assets.skyEnvironment()` | The light of the scene's sky, which follows the sky background. The GPU makes it, so no file downloads |
| `scene.setEnvironment(environment, options)` | Nothing: it lights the scene with the environment from the next frame |
| `environment.destroy()` | Nothing: it frees the cube map's GPU memory |

### Cost

- Load an HDR file, make an environment from pixels, or ask for the built-in room or the sky's environment, while the scene loads. Each one makes its whole map in one frame, so a call during play makes one long frame. A KTX2 file from the asset tool uploads over several frames and makes no long frame.
- A map of the default size takes 2 MB of GPU memory. The scene draws without an environment until its map is on the GPU.
- The environment is a value of each frame, not a build of the shaders. So setting one builds no pipeline.
- On WebGL2 a custom material can use only the texture units that the lighting leaves; the engine refuses one with too many with [E1209](../errors/E1209.md). WebGPU has no such limit.
- On WebGL2 a standard material samples at most six maps; [Textures](../api/textures.md) says which it drops past that.

<details>
<summary>Technical details: download sizes, memory and timings</summary>

- A page downloads the file reader, under 1 KB after Brotli, with its first environment file.
- An HDR file loads the panorama reader and its worker, about 7 KB after Brotli, and the code and shaders that make the room. They load while the file downloads. The worker reads a 2K file in about 100 ms on a MacBook Pro, outside the sketch's frames. The GPU then filters the map in the next frame, before that frame draws, in about the room's time.
- Pixels that your code computes take the same reader, worker and time as an HDR file of their size, with no download.
- An HDR map, or one from pixels, keeps its panorama on the thread that draws, up to 8 MB for an image of 2,048 x 1,024 texels or more. A new GPU device makes the map again from it. `environment.destroy()` frees both.
- The built-in room downloads no file. Its first use loads the code and the shaders that make it, 18 to 19 KB after Brotli. When the engine starts with volumetric clouds, as at High and Ultra or with the `cloudSteps` option, the shaders of the sky's clouds come too. That is about 28 KB on WebGPU and 29 KB on WebGL2.
- The room's shaders compile in the background while the scene loads, and `builtinEnvironment` resolves once they are ready. The GPU then makes the whole map in the next frame, before that frame draws. That frame takes longer by the map's GPU time, which the table below gives.
- The sky's environment loads the same code and shaders as the room. The GPU makes its whole map in the next frame, in about 14 ms on a MacBook Pro. After a change of the sky that shows, it makes the map again in 20 stages, one a frame. The first six draw the sky, one face of the cube each, and the next thirteen filter the levels.

  The last stage hands the new levels over, and that frame still draws with the old map. Then the map blends into the new one over 20 frames. Each frame moves every level, and the diffuse light with it, a twentieth of the way. So a sun that moves in every frame changes its reflections and its light a little each frame, with no step when a refresh ends.

  A sun that turns less than half a degree leaves the map as it is. A color value that drifts by less than 2% does the same. Slowly drifting clouds wait too, and their changes add up. One last refresh captures the sky exactly once it stops changing.

  On Low, the analytic sky stands in for the physical sky, with a factor that matches its mean brightness to the physical sky's. That factor moves as the clouds drift. So the map compares the physical sky's light, which the factor matches, and refreshes on the same steps as the physical sky's map. Frames apply the factor of the sky as it is when they read the map, so the map's light never lags the drift.

  A half-degree turn starts to show 20 frames later, about 330 ms at 60 frames per second. It shows in full 39 frames later, about 650 ms. A change during a refresh waits until it ends, so it can take up to 39 frames to start to show. The next refresh can run during a blend, and it ends no sooner than the blend.

  Each stage takes about 1 ms of GPU time on a MacBook Pro, and each blend step about 0.05 ms. No frame waits for a whole map. A sun that turns in every frame pays a stage and a blend step a frame only while it crosses those steps.

  The blend keeps the new levels beside the map, in 2.1 MB of GPU memory. WebGL2 keeps one more buffer of 2.1 MB for each step on its way into the map.
- The sky's environment keeps about 11 MB more for its steps, 13 MB on WebGL2. A file's map uploads in the frames after the load, within the frame's upload budget.
- With an environment, each pixel of a standard material reads the cube map once and adds up the nine coefficients.
- On WebGL2 the standard material uses at most 13 of the texture units that the device reports. The cube map, the area lights' tables and the reflection probes' maps share one array, and the copy of the opaque colors that screen-space reflections read is included, so three stay free on a device with 16.

These times come from Chrome. The phones loaded a page with no shader cache. On WebGPU the map's time is the GPU's own. On WebGL2 it runs from the call until the GPU has finished.

| Device | Shaders, in the background | The whole map, in one frame |
| --- | --- | --- |
| MacBook Pro (Apple M5 Max), WebGPU | 8 to 14 ms, once 300 ms | 20 to 21 ms, then about 9 ms for each later map |
| MacBook Pro (Apple M5 Max), WebGL2 | 9 to 15 ms | 20 to 27 ms, of which 16 to 17 ms on the GPU |
| Galaxy S25, Pixel 9, Pixel 10 and Pixel 11, WebGPU | 93 to 129 ms | 48 to 100 ms |
| The same phones, WebGL2 | 100 to 226 ms | 58 to 107 ms |

</details>

## Reflection probes

An environment map holds light from infinitely far away. In a room, a polished floor then reflects the sky, not the walls. A reflection probe holds the light around one point of the scene, and lights the surfaces inside its box in place of the environment.

The [`probes.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/probes.ts) module holds the probe's settings, and [`probes.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/probes.rs) captures and filters it. The [reflection probes demo](https://github.com/null3d-engine/null3d/tree/main/examples/reflection-probes) puts a probe in each of two rooms, and B toggles box projection:

![A warm room and a cool room over one polished floor, each reflected in place.](../images/concepts/lighting/reflection-probes.webp)

Two rooms, one probe each. The demo's B key turns box projection on and off.

```mermaid
flowchart LR
  capture["Six views from the probe's point"] --> filter["Filter for each roughness"]
  filter --> map["The probe's map"]
  map --> surface["Surfaces inside the box"]
  env["The environment"] -->|"the rest"| surface
```

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setEnvironment(await assets.skyEnvironment());
  // A room 8 m wide, 3 m tall and 10 m deep. Its floor reflects its walls where they stand.
  scene.createReflectionProbe({ box: { min: [-4, 0, -5], max: [4, 3, 5] }, position: [0, 1.5, 0] });
  return {};
});
```

The engine captures the scene from the probe's point on the GPU, through six square views, and filters it for each roughness as it filters an environment's map. A probe captures in a frame soon after you make it. Frames before that draw with the environment.

- **Box projection.** A reflection ray meets the box's sides, and the probe reads its light in the direction from its point to that place. So a wall reflects in the floor at its own distance, and a reflection moves right as the camera moves. `boxProjection: false` reads the probe as light from far away, for open ground.
- **Blending.** A probe lights its whole box, a floor on its bottom side included, and fades out over `blend` meters beyond its sides. So make each box the shape of its room or street. Where boxes overlap, the probe with the higher `priority` lights the surface, or the smaller box at the same priority, and the next probe takes the rest. A surface takes light from at most two probes. The environment lights what the probes leave.
- **Diffuse light.** A probe also gives the diffuse light of its surfaces, from its roughest level. A light-mapped surface already holds that light, so `environmentDiffuse: false` drops it and keeps the probe's reflection ([Indoor metals](../guides/baked-light-data.md#indoor-metals)).
- **Opting out.** `materials.standard({ probeReflections: false })` leaves a surface the environment's light alone where it lies in a probe's box, and `set` changes it later. A matte painted panel that should not show a room's reflection takes it.
- **Refresh.** `refresh: 'once'` captures when the probe is made or moved, and when `probe.capture()` asks. `refresh: 'always'` captures again and again, so moving objects show. One probe captures per frame, in turns. A capture whose pipelines are still building keeps its request, so that probe takes the next frame's turn too.
- **What a capture sees.** Objects on the probe's `layers`, the sun and its shadows, the ambient, hemisphere and environment light, fog and the background. A probe sees the environment, not other probes.

Mirror reflections win over probes: a [reflection pass](../api/render.md#reflection-passes) lights the surfaces that read it, and probes and the environment light the rest.

### Cost of probes

- A captured probe costs only its surfaces' shading: each pixel inside a box reads two levels of the probe's map, and one more for the diffuse light. A scene without probes pays one test per pixel.
- Each view reads at most 8 probes whose boxes it sees: the highest priority first, then the smallest box. Raise `priority` on the probes that must show.
- The quality setting `probeSize` sets each probe's map: 128 x 128 on Low and 256 x 256 from Medium up.
- Probes need half-float render targets. WebGPU always has them. WebGL2 devices without them keep the environment's light, and development builds warn once.
- On the 8-bit path, which compatibility mode with antialiasing takes, the captures hold display color, so reflections in probes look a little grayer.

<details>
<summary>Technical details: what a probe's capture costs</summary>

A capture draws the scene six times, at half the map's size. Its filter draws about 50 small passes in the same frame, before the camera's view draws. A probe that refreshes always pays this in turns with the other such probes.

Each probe's map takes 0.7 MB of GPU memory at 256 x 256, the size from Medium up. At 128 x 128 on Low it takes 0.2 MB. The six views and the filter's chain take about 1.5 MB more while the scene has a probe.

</details>

## Light probe grid

An environment map lights every surface the same way. A light probe grid varies the light by place. Its probes hold the light that arrives at each point, so light bounced from a red wall or blocked by a corner reaches the surfaces near it. `scene.setLightProbeGrid` sets one.

The [`light-probes.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts) module makes the grid and bakes it, [`probe_grid.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/probe_grid.rs) holds its texture, and the lit shader samples it. [Sky, environment and fog](../api/environment.md#the-light-probe-grid) gives its options, and the calls that make a grid.

Each probe holds L1 spherical harmonics of the light that arrives there, and two masks. Standard materials read the grid per pixel. The grid's light takes the place of the environment's diffuse light. The environment keeps its reflections, which [a grid with a live bounce dims](#reflections-in-shade) where the sky is closed off. `environmentWeight` sets the share of the environment's light that the grid takes over.

The grid lights the space between its probes and one probe spacing around it, which covers the box of a bake. Over the next spacing, its light and its dimming of reflections fade out, and the environment lights the world beyond. Where no probe inside the bake's box sees the sky, as in a closed room, the grid does not fade out. The probes at its edge then light everything outside it, so no sky enters the room. A probe that sees the sky through a window or a door is enough to make the grid fade out.

<details>
<summary>Technical details: what a probe holds</summary>

The coefficients are four RGB values. The first mask is the probe's validity: 1 where the probe stands in open space, and 0 where geometry encloses it, so the light of a probe inside a wall never leaks through the wall. The second is its sky visibility: the share of the sky that its rays reached. A grid with a live bounce holds the sky by direction in four numbers in place of the two masks. Its enclosed probes hold the average of the open probes around them.

</details>

A scene with a plain grid draws no [screen-space bounce light](post-processing.md#screen-space-bounce-light). The grid already holds that bounce, with the occlusion the screen cannot supply, and the two would count the same light twice. A grid with a live bounce keeps the screen's light, which takes the place of the grid's own bounce first, and of its sky light only past that.

`bakeProbes` bakes a grid in the browser. Each probe casts directions with `scene.raycastBatch`, which tests both faces of every triangle here. A direction that reaches the sky counts toward the probe's sky visibility. A ray that meets a surface's back adds nothing to the probe.

A probe that more than half of its rays leave through back faces stands inside geometry. The bake gives it no validity, and fills it from the probes around it. A direction that hits a surface's front takes that surface's color, as a matte bounce. The bake then casts the same rays again for each later bounce, and lights what they hit with the light of the bounce before, as [Light that bounces on](../api/environment.md#light-that-bounces-on) describes.

The bake also counts the constant emissive radiance of standard materials, each hit part's material in a multi-part batch, and the direct light of the scene's visible point, spot, rectangle and tube lights on the bake's layers, with a visibility ray for every local light, one center ray for an area light, and occlusion of glowing surfaces by the probe's own rays, as [Lamps and lit windows](../api/environment.md#lamps-and-lit-windows) describes. The grid holds that light, the colored bounces from `albedo`, the occlusion of the sky and which probes lie inside geometry. `step` bakes a few probes a frame, so a loading screen can show progress. `finish` bakes the rest at once.

The sky itself never bakes. Each probe stores how much of the sky it sees, but not where, so the shader guesses that the hidden part lies below. Beside a wall that guess is wrong, and [a bake with `liveBounce`](#bounce-light-from-the-sun-and-the-moon) does not need it. The shader weights each probe's sky visibility by how much the surface faces the sky above the horizon, multiplies that by the environment's live light, and adds it to the baked bounce. A time of day that moves the sky, or an environment that turns or changes its intensity, then lights the grid again with no new bake. Only the bounce keeps the environment that the bake read.

### Bounce light from the sun and the moon

A bake with `liveBounce` lets the bounce follow the hour too. It lights the surroundings with a plain white sky. Each probe then holds how much light its surroundings can send back, and in which color.

In each frame the engine works out how much light the live sky and the directional lights put on level ground. The shader multiplies the baked bounce by it. A surface that faces the sun's side takes less of the sun's part, and one that faces away takes more, because the surfaces it faces are the lit ones.

The model has a price: it takes how much sky a surface sees as a stand-in for whether the sun reaches it. That holds on average over a place. It misses in a street under a low sun, where one wall is lit and the other is not.

The probes also hold the sky by direction, so a wall in shade takes the light of the side that is open. [The options page](../api/environment.md#a-bounce-that-follows-the-sun) says when to turn the live bounce on, when to bake again, and which cases it misses.

### Reflections in shade

Without a grid, wet stone in a dark alley shines as if it stood under the open sky, because the environment knows no walls. A grid with a live bounce corrects that. The shader looks along the reflection and reads how much of the sky the probes see that way. It takes away the closed share of the environment's reflection, and puts the light that the surroundings send back in its place. A surface in the open keeps its whole reflection.

The light in a [reflection probe](#reflection-probes)'s box and mirrors stay as they are. So do a clear coat and wet or glossy decals, which keep the environment's whole reflection and still shine in shade. A grid without a live bounce changes no reflection.

A probe holds soft light in four numbers per color, so it cannot tell a dark wall from a bright road close by. Closer probes do not change that. In a test street, a window that faces a dark wall stayed too bright, and a car door that faces a sunlit road became too dark. A puddle seen from above keeps a part of the strip of sky that it mirrors. Seen along a narrow lane, it loses the strip and comes out too dark.

Where a mirror image matters, put a reflection probe there. It holds the lane as pictures, so the strip of sky comes back at its full brightness. [Screen-space reflections](post-processing.md#screen-space-reflections) do not bring it back: they show objects that are on the screen, and the dimmed sky where they find none.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setEnvironment(await assets.skyEnvironment());
  // A lane 3 m wide between walls 6 m tall, with puddles on the ground.
  scene.createReflectionProbe({ box: { min: [-1.5, 0, -8], max: [1.5, 6, 8] }, position: [0, 1.5, 0] });
  return {};
});
```

### What takes the grid's light

Every lit mesh of a standard material takes the grid's light, whatever else its surface draws: a rectangle or tube light in the scene, transmission, weighted blending, a clear coat, a sheen, iridescence, anisotropy, a bump or displacement map, parallax, or a level-of-detail fade. The grid changes nothing about how those features draw.

### Limits and cost

- Each lit pixel of a standard material reads the grid four times.
- The grid's sampling is part of every lit build, so a page downloads it with its lit meshes whether or not it sets a grid. A grid set later costs no download.
- A grid holds at most 256 probes along x, 256 along y and 62 along z.
- `counts` takes whole numbers of 2 or more, and `spacing` must be above 0. Development builds throw [E1108](../errors/E1108.md) for a grid too large for the texture, and the error names the limit. Use a larger spacing, or a smaller box.

<details>
<summary>Technical details: the grid's memory and texture</summary>

- The grid's texture is a 3D texture of half floats, at most 256 texels along each side on every device. `LightProbeGridData.toTexture()` makes it. The z side is smaller because the texture is cut into four sub-volumes, three of coefficients and one of the masks, and each sub-volume has a padding slice at either end.
- The grid takes 32 bytes of GPU memory for each probe, the 12 half floats of its coefficients and the 2 half floats of its masks, plus the padding slices along z. A grid of 24 x 8 x 24 probes (4,608 probes, one per meter over a 24 m hall) takes about 157 KiB.

</details>

## Fog

Fog fades objects toward one color with their distance from the camera, as air does over a landscape. A sketch sets it with `scene.setFog`, and [Sky, environment and fog](../api/environment.md#fog) lists the options. The [`fog.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts) module holds the settings, and [`fog.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/fog.wgsl) mixes the fog into each pixel. The distance is the straight line from the camera to each point.

A point therefore keeps its fog as the camera turns, and fog at the screen's edges does not shift.

A curve sets how the fog thickens. The default, exponential fog, follows light through an even haze: each unit of distance hides the same share of what is left. Exponential squared fog thickens with the square of the distance. Linear fog is clear up to `near` and hides objects from `far`, with a smooth change between them.

Real mist lies low and thins with height. With a `heightFalloff`, the fog's density falls by a factor of e every 1 / `heightFalloff` units up. The engine sums that density along each line of sight with an exact formula, as Filament does. A view down into the mist then sees thick fog, and a view across its top sees thin fog.

With a `sunGlow`, the fog toward the main directional light takes some of that light's color, as haze around a low sun does. The glow follows the light and its intensity. Shadows do not block it.

A fog that a scene gives no color takes the sky's. While the physical sky draws, that is the clear sky's color in each direction of the view, from the same air that hazes far land. So the haze keeps the sky's gradient, and its glow around a low sun. Over near things the haze holds to about the sky's mean light, so the bright horizon of a sunset veils nothing in the foreground. The core works out how the sky scatters the sun's and the moon's light at eight heights over the horizon. The shader then turns the glow toward the lights for each pixel. [Fog in the sky's color](../api/environment.md#fog-in-the-skys-color) lists what other backgrounds give.

The engine mixes the fog into each pixel's color as it shades the pixel, after lighting and before the tone mapping. Fog therefore needs no pass and no texture. It costs about 15 arithmetic operations and one or two exponentials per pixel, and nothing in a scene without fog. Fog in the sky's color adds a few dozen operations and no read. The mix happens in linear color.

The sky and the background can take the same fog as a surface at the camera's far plane. They do so at the share that the fog's `background` option sets, above 0; the default is 0. The haze over the land can then continue over the sky it meets. A material created with `fog: false` keeps its color at every distance.

### Volumetric fog

With the fog's `volumetric` option, the lights light the fog itself, through their shadows. A low sun shines through the gaps between trees in rays, and the trees' shadows cut dark lanes through the haze. A street lamp or a car's headlight casts a glowing cone, with the shadows of what stands in it. The [`fog_volume.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/fog_volume.rs) module holds the grid, and [`fog_volume.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/fog_volume.wgsl) marches it.

[Sky, environment and fog](../api/environment.md#volumetric-fog) lists the options.

![Sun rays through a beech wood in mist, with the trunks' shadows in the fog.](../images/concepts/lighting/light-shafts.webp)

Volumetric fog takes the sun's light.

```mermaid
flowchart LR
    light["Light step<br/>each cell of the grid:<br/>fog density, sun through its cascades,<br/>lamps of its cluster through their tiles"] --> sum["Sum steps<br/>each cell adds up<br/>the cells in front of it,<br/>block by block"]
    last["Last frame's grid"] --> light
    sum --> apply["Apply step<br/>each pixel adds the<br/>light at its depth"]
    scene["Scene color and depth"] --> apply
    apply --> effects["Custom effects, depth of field,<br/>bloom, final pass"]
```

The engine lights a grid of cells that follow the camera's view, a technique called froxels, which Frostbite and Unreal Engine use too.

<details>
<summary>Technical details: how the grid lights the fog</summary>

The grid's columns and rows cover the view, and its slices run away from the camera, thin near it and thicker far away. Each frame runs three stages:

1. The light step lights each cell once. It finds how dense the fog is there, from the fog's `density` and `heightFalloff`. It adds the sun's light where the sun's shadow cascades see the cell, dimmed by the cloud shadow map at the cell's own place when `setCloudShadows` is on, and the light of each point and spot light of the cell's cluster, through its shadow. A phase function sets how much of each light the fog sends toward the camera. It sends most when the camera looks into the light, as `anisotropy` sets.
2. The sum adds up, for each cell, the light of the cells in front of it, dimmed by the fog between them. It runs in two steps: the first sums each block of 8 slices, and the second joins the blocks. So its cost grows with the slices, not with their square.
3. The apply step adds the summed light at each pixel's depth to the scene's color, after the transparent objects and before the custom effects. It reads the grid through a smooth cubic filter over the 16 nearest cells, so the cells' edges never show, even on Medium's coarse grid.

Each frame moves the cells' sample points a little, and blends each cell's light with the last frame's light at the same place in the world. Over about ten frames that settles the light in each cell, so rays show steady, smooth edges. The grid's cost follows its cells, not the screen's pixels, and each cell loops over the lights of its own cluster alone.

</details>

The fog of the section above stays as it is: it dims each surface and mixes in the fog's color. The grid only adds the light that the sun and the lamps scatter toward the camera, and while it draws it replaces the sun glow. Past the grid's `distance`, the fog scatters the sun's light without land shadows, in a closed formula, under the cloud shade carried from the grid's edge, so no edge shows where the grid ends. The land shades the fog only inside the sun's shadow cascades; hills beyond the last cascade do not shade the haze yet.

The sky and the background take that far light too, at the share of the fog that `background` gives them. At 1 they take it at the horizon as a surface at the camera's far plane does, so the far edge of a sea and the sky behind it meet on one light. The light fades within some degrees over the horizon, so the sky above keeps its color. At 0, the default, they take only the light inside the grid, and a bright line can show at the horizon of a wide, hazy sea.

Local fog volumes are boxes that add density and their own color to the grid inside them. Their light comes from the same sun, shadow cascades, cloud shade and lamps as the fog around them. Their faces fade smoothly to zero, so coarse slices show no hard edge, and noise can make the mist uneven and drift. The apply step dims the color behind a box by the light that the box lets through. The scene's own fog has dimmed that color already, so its share is divided out first. Volumes draw only while the grid draws, within its `distance`. [Local fog volumes](../api/environment.md#local-fog-volumes) lists their options and cost.

The grid lights the camera's view. Scene passes and reflection passes draw the fog with its sun glow and no rays.

The quality setting `fogSlices` sets the grid: 32 slices with 64 cells on the canvas's short side on Medium, 64 slices with 96 on High, and 96 slices with 128 on Ultra. On Low it is 0, and the fog keeps its sun glow, at no cost. The frame-budget governor's last step halves the slices that each frame draws. While the fog is not volumetric, nothing of it runs or downloads.

Surfaces that blend or let light through, such as water and glass, draw before the apply step. They take the lit fog of the whole line of sight to the opaque surface behind them. The [light shafts demo](https://github.com/null3d-engine/null3d/tree/main/examples/light-shafts) shows volumetric fog at golden hour, with sun rays between the trunks.

<details>
<summary>Technical details: what the volumetric fog keeps</summary>

The grid keeps two `rgba16float` textures of its size, one for each of the last two frames. The sum step makes two more of the same size each frame. Each texel takes 8 bytes. The apply step adds an `rgba16float` target at the render size, 8 bytes a pixel.

At 1080p the four grid textures take about 7 MB on Medium, 34 MB on High and 90 MB on Ultra. The apply target adds about 17 MB. A lower render scale leaves the grid whole.

</details>

## Sky and backgrounds

The background is what the camera shows behind every object. `scene.setBackground` takes a color, a texture, an environment, a cube map, the analytic sky, or the physical sky. The [`background.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/background.rs) module draws it, and [`sky.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky.wgsl) draws the analytic sky. [Sky, environment and fog](../api/environment.md#environments-cube-maps-and-the-sky) gives the options.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  // A low sun over a hazy sky.
  scene.setBackground({ sky: { sunPosition: [0, 0.07, -1], turbidity: 10, rayleigh: 3 } });
  // Light from an environment, which the sky does not give.
  scene.setEnvironment(await assets.builtinEnvironment('room'));
  return {};
});
```

The engine draws a background after the opaque objects, at the far plane, with the depth test. So it shades only the pixels that no object covers, and transparent objects draw over it. While an opaque material has `depthWrite: false` or `depthTest: false`, the background draws before the objects instead, without the depth test. That material then still shows over the background.

A texture fills the view as one triangle. An environment, a cube map and the sky draw as a box around the camera. So each pixel takes its color from its own direction. Their light goes into the scene's color like an object's, so exposure and tone mapping change them too.

- An environment's background reads the environment's cube map at the level of the blur's roughness. The levels hold the blur already, so a blurred background costs no more than a sharp one. Only environments blur: for a background that blurs, load an environment with `assets.loadEnvironment`.
- A cube map shows its six images as seen from inside the cube, mirrored across x.
- The analytic sky is the Preetham daylight model, with a sun disc and clouds. It is the scene's background, so it draws behind every object, whatever the camera's far plane. It moves its clouds by its `time` setting, so a still frame always shows the same clouds.

The sky lights nothing by itself. For light that matches it, add a directional light along the sun, and light the scene with the sky's environment:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, time }) => {
  const sunPosition: [number, number, number] = [0, 0.3, -1];
  const settings = { sunPosition, turbidity: 3 };
  const background = { sky: settings };
  scene.setBackground(background);
  scene.setEnvironment(await assets.skyEnvironment(), { intensity: 0.2 });
  const sun = scene.createDirectionalLight({ direction: [0, -0.3, 1], intensity: 3 });
  return {
    onUpdate() {
      // The sun sinks and rises. The environment's light follows with no call.
      sunPosition[1] = 0.2 + 0.15 * Math.sin(time.now * 0.1);
      sun.setDirection(-sunPosition[0], -sunPosition[1], -sunPosition[2]);
      scene.setBackground(background);
    },
  };
});
```

`assets.skyEnvironment()` resolves once the code and the shaders that make the map are ready. The call is in [`assets.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts), and [`builtin-environments.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/builtin-environments.ts) holds the sky map's size, levels and stage count. [`sky_maps.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/sky_maps.rs) makes the map's stages. The next frame makes the whole map before it draws.

From then on the map shows the sky of the last `setBackground({ sky })` call, or the sky's defaults before the first.

- The map shows the same sun, air and clouds as the background. It leaves out the sun's disc: the directional light gives the sun's own light, and a disc in the map would light every surface twice.
- The map follows the sky within about 20 frames. The strength and color of a physical sky's light follow in every frame, so the land darkens together with the sky, also in a day that passes in a minute. The light of the analytic sky, and of a sky with a layer such as an aurora, follows with the map. On Low, the analytic sky stands in for the physical one, so there the light follows with the map too.
- The steps are short so that a phone keeps its frame rate. On a software GPU, the longest step takes under 6 ms.
- The engine works out the diffuse light on the CPU, from the same sky model, in about 0.1 ms on a MacBook Pro.
- The analytic sky is about 5 at the horizon by day, while a sun light of about 3 is bright. Lit by the sky at full intensity, a scene looks too bright. Lower the environment's `intensity`, or the exposure. [Time of day](#time-of-day) gives values that match each other.

### Where the land ends

With the fog's `background` share at its default of 0, the background takes no fog. Where an outdoor scene's land ends, the camera then sees the plain background below the horizon, with no haze to blend it in. Fog cannot hide that edge. Set `background: 1` to give the sky and the background the fog of a surface at the camera's far plane.

The fog then blends the edge. Where that is not wanted, hide the edge with geometry, and keep the camera where the geometry hides it:

- Put a ring of hills or mountains around the land. Make its lowest crest stand above the highest point that the camera can reach. Then every line of sight below the horizon meets ground.
- Limit the camera. With [orbit controls](../api/controls.md), set `maxDistance` and `maxPolarAngle`, and keep `controls.target` inside the land.
- Keep the camera above the ground. Lift it along its orbit, at the same distance from the target, so a push against the ground does not pull it closer.
- Where a valley must run out of the scene, fade its far end into haze. Stand a row of thin sheets across the valley, each unlit and blended in the air's color, such as the fog's. Each sheet hides a little more than the one before, and the last hides everything.

This keeps the camera above the ground after the controls move it:

```ts
const eye = vec3.create();

// In onUpdate, after controls.update(dt):
camera.getPosition(eye);
const tx = controls.target[0];
const ty = controls.target[1];
const tz = controls.target[2];
const floor = groundHeight(eye[0], eye[2]) + 1.5;
if (eye[1] < floor) {
  // Rise along the orbit: keep the distance to the target and the bearing around it.
  const distance = vec3.distance(eye, controls.target);
  const rise = Math.min(distance, floor - ty);
  const out = Math.sqrt(distance * distance - rise * rise);
  const across = Math.hypot(eye[0] - tx, eye[2] - tz) || 1;
  camera.setPosition(tx + ((eye[0] - tx) / across) * out, ty + rise, tz + ((eye[2] - tz) / across) * out);
  camera.lookAt(tx, ty, tz);
}
```

A haze sheet thins over its upper half, so the sky shows above the haze with no hard line. Its WGSL gives the air's color as emitted light and hides what lies behind by its share:

```ts
const haze = /* wgsl */ `
struct Uniforms { air: vec3f, share: f32, top: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    s.roughness = 1.0;
    s.emissive = material.air;
    s.alpha = material.share * (1.0 - smoothstep(0.5 * material.top, material.top, input.worldPosition.y));
    return s;
}
`;

// Sheets across a valley that runs out along -z, from 300 m to 500 m away.
const sheet = geometry.plane({ width: 200, height: 40 });
const SHEETS = 6;
for (let k = 0; k < SHEETS; k++) {
  const t = k / (SHEETS - 1);
  const material = materials.shader({
    wgsl: haze, fog: false, doubleSided: true, alphaMode: 'blend', depthWrite: false,
    uniforms: { air: '#b8c4d0', share: k === SHEETS - 1 ? 1 : 0.06 + 0.22 * t * t, top: 40 },
  });
  scene.createMesh({ mesh: sheet, material, position: [0, 20, -(300 + 200 * t)] });
}
```

Give the sheets the fog's color, and change it with `material.set({ air })` when the sky's color changes, such as at each hour of a day cycle.

### The physical sky

The physical sky models the earth's air: a layer 100 km deep over a planet of the earth's size. Its molecules scatter blue light more than red (Rayleigh scattering). Its haze scatters every color and mostly forward (Mie scattering), and its ozone absorbs some orange.

The engine follows Hillaire's method of 2020, which Unreal Engine and Bevy use. The [`physical_sky.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/physical_sky.rs) module holds the tables, [`atmosphere.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/atmosphere.wgsl) scatters the air's light, and [`sky_physical.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky_physical.wgsl) draws the sky. Three small tables hold what each pixel would otherwise work out along its ray:

![A valley at sunset under the physical sky, with rose clouds and ridges fading into the evening air.](../images/concepts/lighting/atmosphere.webp)

The physical sky.

```mermaid
flowchart LR
  air["The air's settings"] --> T["Transmittance table<br/>256 x 64"]
  air --> M["Multiple scattering table<br/>32 x 32"]
  T --> M
  T --> V["Sky view table<br/>256 x 128"]
  M --> V
  lights["Sun, moon, camera height"] --> V
  V --> B["Background"]
  V --> P["Panorama for the sky's environment"]
  T --> B
```

- The transmittance table holds the share of light that passes from each height to the top of the air, along each angle. The sun's light reaches each point through it, and it reddens the sun as it sets.
- The multiple scattering table holds the light that scatters more than once. Without it the sky would be too dark and too saturated, most of all at twilight.
- The sky view table holds the whole sky's light, seen from the camera's height. Its rows crowd near the horizon, where the sky changes fastest.

The engine draws the first two tables when the air's settings change, and the sky view when the air, the sun, the moon or the camera's height changes. A still sky draws none of them. The background then reads one texel of the sky view per pixel, and adds the sun's disc, the moon, the stars and the clouds.

The aerial perspective needs no table. Over a scene's distances, the air's density falls with height as height fog's does, and the sun's light along the way barely changes. So each surface's shader integrates Rayleigh's and Mie's scattering along its ray exactly, from a few values that the engine works out each frame. It costs about what fog costs.

Past a few tens of kilometers, the earth's curve, which this leaves out, would show.

At night the moon is a second light of the air: it lights the sky as the sun does, a little bluer at the scene's exposure. The moon's disc shows its phase, lit from the sun's side. The stars add their light to the sky's, so they show only where the sky is dark enough, and the air dims them toward the horizon.

The sky's environment shows the physical sky too. When a refresh starts, the engine draws the sky with its clouds into a panorama, and the map's steps read it. So every face of the map shows the same sky while the sun moves. The diffuse light comes from a CPU copy of the same model.

The [atmosphere demo](https://github.com/null3d-engine/null3d/tree/main/examples/atmosphere) shows a day over a valley of ridges, with the moon and stars at night. Its Time of day panel runs the day in Auto or holds the hour that its dial sets in Manual.

### Background cost

- Each background is one draw of at most 12 triangles. The analytic sky reads no texture below High. The physical sky reads its sky view table once a pixel, and its transmittance table for the sun's disc and the clouds.
- On High and Ultra the sky's clouds add a second draw, which marches a noise volume through `cloudSteps` steps. Lower `cloudSteps`, or set `cloudCoverage: 0`, to cut it. [Sky, environment and fog](../api/environment.md#environments-cube-maps-and-the-sky) states the tiers.
- A background costs only the pixels that no object covers. An opaque material with `depthWrite: false` or `depthTest: false` makes the background draw first, and then every pixel of the view pays for it.
- An environment or a cube map reads one texel of its cube map per pixel. The sky computes its light in each pixel, and does more work above the horizon while it draws clouds. `cloudCoverage: 0` skips the clouds.
- The shaders download with the first background of their kind: `'background'` for a texture, an environment or a cube map, `'sky'` for the analytic sky, and `'physical_sky'` for the physical sky. A page with none of them downloads none of them.
- The physical sky's tables and panorama take 1.4 MB of GPU memory. A frame draws a table only when what it holds changes: the sky view, about 33,000 texels, when the sun moves. Without a physical sky, nothing runs, and the shaders' haze step stops at one value of the frame.
- The settings are a small block of values that the GPU reads, and the engine writes them again only when they change. Setting or moving a background builds no pipeline. The first background of each kind builds one.
- A cube map's six images upload in the frames after the load, within the frame's upload budget. Its faces have one level, so large faces seen small can shimmer.

<details>
<summary>Technical details: the clouds' noise volume</summary>

The volume is 64 texels on each side, with four bytes a texel, so it takes 1 MB of GPU memory. The renderer makes it on the first frame that draws the tier, from no file. The flat layer that Low and Medium draw reads a two-dimensional noise instead.

</details>

## Time of day

`timeOfDay` works out the settings that change together through a day, from one value: an hour from 0 to 24, or a preset. The [`time-of-day.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts) module holds the tables behind it. They are the sky's sun and air, the main light, the fog's color and glow, an ambient light, the sky's intensity and the exposure. Each comes from the same sky model as the sky background.

With the analytic sky, the fog takes the color of the sky's horizon by day and fades to the sky's average color at dusk. With the physical sky, the fog takes the sky's mean light by day and through dusk. That is the light that the exposure follows, so the fog stays as dim as the sky around it. A fog of the horizon's color would carry the sky's brightest band over the whole scene. These are for a fog of one color. A fog without a color takes the physical sky's color by itself.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post }) => {
  const day = timeOfDay('goldenHour');
  scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
  scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
  scene.createDirectionalLight({ ...day.light, castShadows: true });
  scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
  post.set({ exposure: day.exposure });
  return {};
});
```

| Preset | Hour | The sun | The light |
| --- | --- | --- | --- |
| `'afternoon'` | 15:00 | 38 degrees up | A white sun and a blue sky |
| `'goldenHour'` | 17:36 | 5 degrees up | A low orange sun |
| `'blueHour'` | 18:24 | 5 degrees under the horizon | A deep blue sky with the sunset's glow, and a rising moon that gives no light yet |
| `'night'` | 23:00 | Far under the horizon | A navy sky lit from the moon, and the moon |

The sun rises toward +X at 6, stands toward -Z at noon, 60 degrees up, and sets toward -X at 18. The option `heading` turns that path about +Y, in radians, `noonElevation` sets the noon sun's height, and `noonSide` puts the noon sun on the south side, toward +Z, as a scene north of the equator sees it. The default is `'north'`.

The result holds plain values. Apply them to your own objects, as above:

| Value | Apply it to |
| --- | --- |
| `sky` | `scene.setBackground({ sky })`. Add the clouds and their `time` of your own: `{ ...day.sky, cloudCoverage: 0.3 }` |
| `skyIntensity` | The sky background's and the sky environment's `intensity` |
| `light` | The main directional light: `direction`, a linear `color` and `intensity`. By day it is the sun. It gives no light from sunset until the moon stands clear of the horizon, and turns to the moon in that time. At night it is the moon, a cool light |
| `fog` | `scene.setFog`: the sky's horizon color by day and its average at dusk, and the `sunGlow`. Choose the curve and the density for your scene |
| `ambient` | An ambient light's `color` and `intensity`, for a scene without the sky's environment. A scene lit by the sky's environment needs none |
| `exposure` | `post.set({ exposure })`: 1 by day, up to 3.5 at night |

With `{ model: 'physical' }`, the values match the physical sky instead, from a table of its light by the sun's height:

| Value | With the physical model |
| --- | --- |
| `atmosphere` | `scene.setBackground({ atmosphere })`: the real sun, its light above the air, and at night the moon and the stars. Add your scene's clouds and haze: `{ ...day.atmosphere, aerialPerspective: 2 }` |
| `skyIntensity` | 1: the physical sky dims by itself after sunset |
| `light` | The sun through the air, which reddens as it sets. Its light goes out as its disc sets, and the glowing sky lights the scene through the ambient light and the sky's environment. The light turns to the moon's place while it gives none, then the moon's light rises as night falls: no light sweeps across the scene. The moon stands opposite the sun, so it is highest at midnight. Its light and its sky are brightest then, and fade as it sinks toward dawn |
| `fog` | The sky's mean light, with no glow: the aerial perspective already glows toward the sun. At night it takes the moon sky's horizon light |
| `exposure` | Follows the sky's mean light, as an eye adapts: about 0.55 by day, up to 4 through dusk, and 1.1 once night has fallen. It holds at 1.1 until dawn, so the night is brightest under the midnight moon |

The helper gives values and leaves them to the sketch. A scene keeps its own light, fog curve and density, and post settings, which a call that applied them would overwrite.

- The analytic sky is far brighter than the lights' usual range. By day `skyIntensity` is 0.15, so the sun outshines the sky's diffuse light about two to one, and the fog's color can match the horizon.
- The analytic sky gives no light once its sun is about 2.3 degrees under the horizon. The tone curve maps what is left to black. So after sunset the helper keeps the sky's own sun just under the horizon, and `skyIntensity` dims the sky to a deep blue.
- At night the sky's own sun stands at the moon's place, and `skyIntensity` dims it: the "day for night" sky of film. The sky is a navy blue with a lighter horizon and a faint glow around the moon. As the moon sinks, the sky's air clears, so a low moon brings no sunset's glow. Its sun's disc draws a small moon, and the sky's environment lights the scene a dim blue. `showSunDisc: false` hides the moon's disc.
- As the sun sinks from 6 to 12 degrees under the horizon, the sunset's sky fades straight into the moon's sky. No frame goes dark between them. The sky draws both at once: `sky.secondSunPosition` is the moon's place, and `sky.secondSkyWeight` is the moon sky's share. From sunset the weight already holds a trace of the moon's sky, which shows the rising disc. By day and in the deep night it is 0, so pass the whole `sky` each time.
- The sky draws the sun's and the moon's disc only above the horizon, so the horizon line cuts a disc that sets, and a camera that sees under the horizon finds none there. The physical sky hides them behind the planet, so from high up they set a little later.
- After sunset the scene's light falls once, and then only grows until midnight. Keep it so when you add lights of your own: a light that grows after the sun has gone reads as a flash.
- Each call returns a new object, unless you pass one for it to fill. `timeOfDay(hour, {}, day)` writes into `day`, so a day cycle that moves the time in every frame makes no settings object of its own. `setColor` converts a color.
- Move the time in every frame, with the exact hour. Do not round the hour, or set the sun only once it has moved on a few minutes. The sun's shadows and the light shafts in the fog then stand still and jump. Two minutes of the clock turn the sun half a degree, and a low sun's shadows move far for that.

## Related pages

- [Sky, environment and fog](../api/environment.md): the calls and options of the environment, the background, the fog and the time of day.
- [Lighting](lighting.md): light types, units, the light grid and the lights of a scene pass.
- [The asset pipeline](../guides/assets-pipeline.md#environment-maps): the command that makes environment maps.
- [Assets](../api/assets.md#environments): the calls that load environments and cube maps.
- [The environment light demo](https://github.com/null3d-engine/null3d/tree/main/examples/environment): rough and smooth spheres in the light of an HDR file, an EXR file, the generated sky and a computed dusk sky.
- [The time of day demo](https://github.com/null3d-engine/null3d/tree/main/examples/time-of-day): a day passes over a lighthouse in 40 seconds. In Auto the sketch moves the hour in every frame, so the shadows sweep smoothly and the sky's light follows the sun; Manual holds the hour that the dial sets.
