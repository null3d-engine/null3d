---
id: concepts/lighting
title: Lighting
summary: "Light types, units and exposure; clustered forward shading; ambient and hemisphere lights; lights as objects and in scene passes."
---

# Lighting

Every light is a scene object with a row in the engine's light table. The [`lights.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/lights.rs) module holds the table. The object holds what every object holds: where the light is, which way it faces, its parent, whether it is visible, and its layers. The light table holds the rest: the light's kind, its colors and its intensity.

<details>
<summary>Technical details: Lighting at a glance</summary>

```mermaid
flowchart LR
    sketch["Sketch code<br/>createPointLight, setIntensity"] --> object["Light object<br/>position, rotation, parent"]
    sketch --> table["Light table<br/>kind, color, range, cone"]
    object --> frame{"Each frame:<br/>visible, and on the<br/>camera's layers?"}
    table --> frame
    frame --> main["The directional lights,<br/>the ambient and hemisphere lights"]
    frame --> list["Point, spot and area lights<br/>whose ranges reach the view"]
    list --> grid["Light grid<br/>the lights of each cluster,<br/>on the GPU or the job workers"]
    main --> shading["Standard material shading"]
    grid --> shading
```

</details>

It also holds a point or spot light's range, decay and cone, and an area light's range and size.

Setters change the engine's memory at once. They write their numbers into a block of the engine's memory, and they call the core with whole numbers only. So a setter allocates nothing, a color included.

Call a per-frame setter from a small function of its own, so the browser inlines it. Each frame, after the engine updates transforms, it reads every light:

1. It skips a light that is hidden by itself or a parent, or whose layer mask shares no bit with the camera's.
2. Standard materials reflect up to four of the remaining directional lights, as [Kinds of light and their units](#kinds-of-light-and-their-units) explains, plus the sum of the ambient and hemisphere lights and the scene's environment ([Sky, fog and environment light](environment.md)).
3. It tests the sphere of each point, spot and area light's range against the camera's view, and lists the lights whose spheres reach into it.
4. Each listed light goes into the clusters of the view that its sphere reaches. On WebGPU the GPU does this work, and on WebGL2 the job workers do it, as [Clustered forward shading](#clustered-forward-shading) explains.

A scene pass ([Custom passes](../guides/custom-passes.md)) runs steps 3 and 4 again for its own camera and layers, with its own light grid ([Lights in scene passes](#lights-in-scene-passes)).

## Kinds of light and their units

Each kind of light takes its intensity in a physical unit:

![Shop windows and a neon sign lit as area lights, their shapes stretched across a wet street.](../images/concepts/lighting/area-lights.webp)

Rectangle and tube lights.

| Light | What it models | Intensity | `intensityUnit` |
| --- | --- | --- | --- |
| Directional | The sun or the moon: parallel light from one direction | Lux: the light that reaches a surface facing it | `'lux'` |
| Point | A bulb: light from a point in every direction | Candela | `'lumen'`: divided by 4π |
| Spot | A torch or a stage light: light from a point in a cone | Candela | `'lumen'`: divided by π at any cone angle |
| Hemisphere | Sky and ground: light that fades from one color to the other with the way a surface faces | Lux, on both colors | `'lux'` |
| Ambient | Light that bounces everywhere, from no direction | Lux | `'lux'` |
| Rectangle | A window, a screen or a soft box: light from a glowing rectangle | Nits: the brightness of its surface | None |
| Tube | A neon or fluorescent tube: light from a glowing tube | Nits: the brightness of its surface | None |

A standard material reflects light with the physically based model of glTF's metallic-roughness materials: a diffuse term and a GGX highlight. The diffuse term is Lambert's for a smooth surface, and [flatter and drier for a rough one](../api/materials.md#rough-surfaces). A rough surface that is not a metal reflects close to its color divided by π, times the light that reaches it. A white directional light with an intensity of π therefore shows a white, rough surface that faces it as nearly white.

Three defaults keep shiny surfaces clean. They are always on, and they have no settings:

- The smoothest surface has a roughness of 0.045, as in Filament. A roughness of 0 still shows a small highlight, and reads the sharpest level of an environment.
- Highlights flicker less on curved shapes. A highlight narrower than a pixel comes and goes as the camera moves. So where a mesh's normal turns fast between pixels, the highlight widens by the spread of the normals within the pixel. This is Filament's specular anti-aliasing. The widening has a limit, so edges stay glossy, and flat surfaces get none.
- Reflections never come from inside an object. A normal map can tilt a surface so far that its reflection points below the mesh's own surface. There the environment's reflection fades out, as in Unity and Godot.

A rectangle or tube light's light follows from its size and brightness. The engine integrates it over the light's area with linearly transformed cosines, the method of Heitz, Dupuy, Hill and Neubelt. A larger light of the same intensity therefore gives more light, and a shiny surface shows its shape. The [`area_lights.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/area_lights.wgsl) shader draws it.

[Area lights](../api/lights.md#area-lights) gives the details.

Point and spot lights fade with distance by their `decay`. A decay of 2, the default, fades light with the square of the distance, as real light fades. Each also ends at its `range`, because the engine finds the lights near each surface by their ranges. So every point and spot light needs a range above 0.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene }) => {
  // A late-afternoon sun, a blue sky over brown ground, and a warm lamp.
  scene.createDirectionalLight({ direction: [-1, -0.6, -0.4], color: '#ffd9a8', intensity: 2.5 });
  scene.createHemisphereLight({ skyColor: '#9ec5ff', groundColor: '#5a4632', intensity: 0.8 });
  scene.createPointLight({ position: [2, 1.5, 0], color: '#ffb46b', intensity: 12, range: 6 });
});
```

Up to four directional lights light a frame. The first one created that is not hidden and shares a layer with the camera casts the shadows, when it has `castShadows`. The next three light surfaces as fill and rim lights, and cast none. A fifth directional light gives no light.

Each fill light adds one direct light term to every lit pixel, and no shadow reads.

## Units and exposure

```mermaid
flowchart LR
    units["Intensity in lumens,<br/>candela or lux"] --> light["Light in candela or lux"]
    camera["exposure, and ev100:<br/>1 / (1.2 × 2^ev100)"] --> factor["The frame's exposure"]
    light --> times["Light times the exposure,<br/>on the CPU"]
    factor --> times
    factor --> shaders["Emissive light and unlit colors<br/>times the exposure, in the shaders"]
    times --> scene["Scene color near 1"]
    shaders --> scene
    scene --> tone["Tone mapping"]
```

The [`scene.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) module scales each light by the exposure and gives the units their scales.

Most scenes give small intensities, such as 3 for a bright sun, with an exposure of 1. A scene can also give its lights real values. A real sun gives about 100,000 lux, an 800-lumen bulb lights a room, and a camera's exposure brings that light to the screen. In null3D, `intensityUnit` gives a light its real unit, and `post.set({ ev100 })` sets the camera's exposure value at ISO 100, as in Filament and Bevy.

The exposure is 1 / (1.2 × 2^ev100): about 1 / 39,000 at 15, a sunny day.

The engine multiplies the exposure into each light at its source, as Filament does, not into the finished picture. On the CPU it scales each light, the background color and the fog color. In the shaders it scales emissive light, light maps, unlit colors and background textures.

Everything before the tone mapping is linear, so the picture is the same as with the exposure at the end. But the scene's colors stay near 1, so a 16-bit float holds them. With the exposure at the end, a sun of 100,000 lux gives a smooth metal a highlight above 65,504. That is the largest 16-bit float, so the highlight loses its color.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, post }) => {
  // A sunny day in real units: the sun in lux, a lamp in lumens, and a camera at EV100 15.
  post.set({ ev100: 15 });
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 100_000, intensityUnit: 'lux' });
  scene.createAmbientLight({ intensity: 20_000, intensityUnit: 'lux' });
  scene.createPointLight({ position: [0, 1, 0], range: 10, intensity: 1_000_000, intensityUnit: 'lumen' });
});
```

Light that you set in the scene's units takes the exposure too. This light includes the background and fog colors, the `color` of unlit materials, sprites, points and unlit lines, and emissive light. At EV100 15 a background color of white draws black. Give these colors in nits instead, such as `[40000, 40000, 40000]` for about white at EV100 15.

For an emissive surface, give the hue in `emissive` and the nits in `emissiveIntensity`. A color of light takes components up to 65504 ([The range of a color](color-management.md#the-range-of-a-color)). [Post-processing API](../api/post.md#lights-in-real-units) gives the settings.

The largest component, 65504, reaches white up to about EV100 15.7, with `exposure` at its default of 1. White needs as many nits as 1 over the exposure: 1.2 × 2^EV100. That equals 65504 at an EV100 of log2(65504 / 1.2), which is 15.74. At EV100 16, white needs about 78,600 nits, so 65504 draws as 0.83 of white.

The `exposure` setting multiplies into the camera's exposure, so an `exposure` of 2 halves the nits that white needs.

Above EV100 15.7 these limits apply:

- An emissive surface reaches white, because `emissiveIntensity` goes up to the largest 32-bit float.
- A background from a texture or a sky reaches white through its own `intensity`.
- The fog, a background color, and the `color` of unlit materials, sprites, points and unlit lines cannot reach white. Show such a light on a lit material with `emissive` and `emissiveIntensity`, or give the camera an EV100 of 15.7 or less.

## Clustered forward shading

A scene can hold hundreds of point, spot and area lights, but a surface only needs the few whose ranges reach it. The engine therefore cuts the camera's view into clusters. The [`light_grid.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/light_grid.rs) module builds the grid, and [`light_clusters.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/light_clusters.wgsl) lists each cluster's lights. The screen splits into 16 tiles across and 9 up, and the depth splits into 24 slices.

Slices grow with distance. Near the camera, where each meter covers more of the screen, slices are thin.

WebGL2 keeps that slicing at every preset.

Each frame the engine lists, for each cluster, the lights whose range spheres reach it. Each pixel of a standard material then finds its cluster and loops over that cluster's lights alone. Within the caps, the test is conservative. A cluster may list a light that ends just before it, but never misses a light that reaches it.

Each light fades smoothly to nothing at its range, so a listed light that does not reach a pixel adds nothing.

```mermaid
flowchart LR
    lights["Visible point, spot<br/>and area lights"] --> path{"GPU path"}
    path -->|WebGPU| upload["Upload:<br/>lights only"]
    upload --> compute["Compute pass:<br/>lights of each cluster"]
    path -->|WebGL2| assign["Job workers:<br/>lights of each cluster"]
    assign --> textures["Upload:<br/>grid, index list, lights"]
    compute --> pixel["Each pixel:<br/>find its cluster,<br/>loop over its lights"]
    textures --> pixel
```

On WebGPU a compute pass lists each cluster's lights, and on WebGL2 the job workers list them. Both paths use the same tests in the same order. At Low the two paths list the same lights. A fitted slice at Medium and above lists fewer lights, because it covers a shorter depth.

A light that a pixel does not reach adds nothing, so the pictures match.

<details>
<summary>Technical details: how the slices fit the view on each path</summary>

On WebGPU at Medium and above, the quality setting `lightFit` fits the slices to the depth that the surfaces in view span ([Quality presets](quality-preset-tables.md#settings-of-each-preset)). A small compute pass after the opaque pass samples the depth sparsely and keeps the nearest and farthest surface. The next frame fits its slices to that range, so a slice covers a shorter part of the view and lists fewer lights.

The first slice still starts at the near plane. The last still ends where the farthest light ends. A surface outside the measured range therefore keeps every light that reaches it. Low keeps the CPU's slicing, from the near plane to the farthest light's end. WebGL2 keeps that slicing at every preset.

Where the lists come from depends on the GPU path:

- On WebGPU at Medium and above, a compute pass on the GPU fits the slices to the measured depth range and lists each cluster's lights, before the scene draws. At Low the pass lists the lights with the CPU's slicing and reads no measured depth. The CPU only picks the frame's lights, records a slicing and uploads the light list. Its work per frame stays small with hundreds of lights.
- On WebGL2, which has no compute shaders, the job workers list them on the CPU, and the frame uploads the lists as data textures.

</details>

The engine shades each surface in the pass that draws it. A deferred renderer would light the whole screen in a later pass instead. Forward shading favors phones and tablets:

- A deferred renderer writes several full-screen buffers in every frame, and on the tile-based GPUs of phones that memory traffic is the main cost.
- Forward shading works with MSAA directly, where deferred shading needs extra passes.
- Transparent surfaces use the same lighting code as opaque ones.

Both GPU paths light a scene the same way. WebGPU reads the lists from storage buffers, and WebGL2 from small data textures. The camera lists up to 1,024 lights in a frame, the ones nearest to it. Each cluster lists up to 128.

The clusters share an index list of 65,536 entries. Past it, or past 128 lights in a cluster, a cluster keeps the lights that come first in the list. Clusters further from the camera lose lights first. Give large-range lights smaller ranges.

Of those lights, the quality preset's `areaLights` caps the rectangle and tube lights, which cost more per pixel. [Performance guide](../guides/performance.md#point-and-spot-lights) gives the cost of lights. The [300 drones, each with its own point light](https://github.com/null3d-engine/null3d/tree/main/examples/math) fly over a landing pad at dusk.

## Lights as objects

Because each light is an object, it moves, turns, hides and has a parent the way a mesh does. A lamp that is the child of a car moves with the car. Directional, spot and rectangle lights send their light along their -Z axis, as a camera looks, so `lookAt` aims them. A tube light runs along its -Z axis.

A hemisphere light's sky lies along its +Y axis.

Point and spot lights that move in most frames should be dynamic, with `dynamic: true`, as any object that moves in most frames should be. [Static and dynamic objects](static-dynamic.md) explains the choice.

A glTF file's lights (`KHR_lights_punctual`) become directional, point and spot lights in each copy of the model, in the same units. A light on a node that a clip moves is left out ([Animation](../api/animation.md#models-from-gltf-files)).

The engine keeps each light's position relative to a grid cell, a cube about 1 km wide, so lights far from the origin stay precise ([Large worlds and precision](large-worlds.md)).

<details>
<summary>Technical details: how lights keep precision far away</summary>

Each frame the engine finds every point and spot light's position relative to the camera, with the offset between their cells in 64-bit floats. A lamp 1,000 km from the origin is then as precise, next to the camera, as a lamp at the origin.

</details>

## Ambient and hemisphere lights

An ambient light gives every surface the same light. A hemisphere light blends from its ground color to its sky color as a surface's normal turns toward its +Y axis. That blend is half the sum of the two colors, plus a term that grows with the cosine between the normal and the sky's direction.

Each frame, the engine sums every ambient and hemisphere light on the CPU. The sum is one color from every direction and one color along each world axis. Each pixel of a standard material adds them up with three multiply-adds, whatever the number of lights.

Both lights are diffuse only: they light a surface's color and give no highlights. An environment's light adds to theirs ([Sky, fog and environment light](environment.md)).

The environment's `intensity` scales only the environment's own light. A material's `envIntensity` scales the environment's light and the reflection probes' light. Neither scales these two lights.

The occlusion map and ambient occlusion darken the light of all of them. In the corners of pale surfaces they leave [warm shade](../api/materials.md#warm-corners). With `aoMapDirectIntensity`, the occlusion map also keeps [direct light out of cracks](../api/materials.md#cracks-in-direct-light).

### A scene that shows a time of day

A light that stands for the sky must follow the hour. An ambient or hemisphere light with a fixed color and intensity is a day light. Under a night sky it lights sand, wall and road as brightly as at noon. The scene then reads as a dark sky over a lit town.

Scale the light with the hour, shifting its colors cool at night. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) holds its hemisphere light at 0.8 with warm sky and ground colors by day. By night it takes it to a cool 0.06, driven by the share of a town's lamps that are lit. The moon's directional light and the lamps then carry the night, and a faint ambient keeps the dark from going black.

Exposure is one value for the whole scene. An exposure high enough for a bright day lifts a moonlit scene by the same factor, so choose it at the hour the scene shows longest. Drive the light from a value of your own that follows the sun's height, from 0 by day to 1 at night. The showcase uses the share of the town's lamps that are lit as that value.

## Lights in scene passes

A [scene pass](../api/render.md) draws the scene from another camera into a texture. It lights its objects with the sun, the ambient and hemisphere lights, the environment and the fog ([Sky, fog and environment light](environment.md)). It draws the sun's shadows where the camera's cascades reach, and the point, spot and area lights that its camera sees. Its point and spot lights cast shadows where the camera's view gives them shadows.

It draws the scene's background behind them, the sky included, unless the pass has a `clearColor`, which its texture then clears to.

## Related pages

- [Lights](../api/lights.md): the calls and options of each kind of light.
- [Shadows](shadows.md): shadow cascades, the shadow atlas of spot and point lights, and cut-out shadows.
- [Sky, fog and environment light](environment.md): the environment, the sky, the fog and the time of day.
- [Objects and transforms](../api/objects.md): the calls that lights share with every object.
- [Render layers](render-layers.md): which cameras a light lights.
- [Materials](../api/materials.md): the standard material, which lights shade.
- [The area lights demo](https://github.com/null3d-engine/null3d/tree/main/examples/area-lights): rectangle windows and tube-light neon, whose whole shapes show in the wet street.
- [The night town comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/night-town): a city block in both engines, where each click adds 12 lights and a slider raises the count.
