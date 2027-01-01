---
id: concepts/shadows
title: Shadows
summary: "Cascades that stay still as the camera turns and blend where they meet; contact shadows where small objects touch the ground; the shadow atlas of spot and point lights; update rates and filtering per preset; bias settings and the scene units they assume."
---

# Shadows

A directional light casts shadows when you create it with `castShadows: true` or call `setCastShadows(true)`. An object casts shadows with `castShadows: true`, and shadows fall on it with `receiveShadows: true`. All three are false by default.

<details>
<summary>Technical details: Shadows at a glance</summary>

```mermaid
flowchart LR
    camera["Camera's view"] --> split{"Split by distance<br/>into cascades"}
    split --> near["Near cascade:<br/>small box, sharp"]
    split --> far["Far cascade:<br/>large box, softer"]
    casters["Objects with<br/>castShadows"] --> pass["Each cascade's pass draws<br/>the casters' depth from the light"]
    near --> pass
    far --> pass
    pass --> map["Shadow map:<br/>one layer per cascade"]
    map --> receivers["Objects with receiveShadows<br/>compare their depth with the map"]
```

</details>

An [instance batch](instances.md) takes the same two options in `scene.createInstances`, and the setters `setCastShadows` and `setReceiveShadows`. They hold for every row. Each cascade and each light's tile culls the rows one by one, as the camera's view does. A far cascade follows the rows of a dynamic batch as it follows dynamic objects ([Update rates](#update-rates)).

Sprite, point and line batches cast and receive no shadows.

The engine splits the camera's view by distance into cascades. Each cascade is a box along the light that holds one slice of the view. Near slices are short and far slices long, so each cascade covers about the same share of the screen. Shadows near the camera then stay sharp.

When a cascade draws, it culls the casters in its box and draws their depth from the light into its layer of the shadow map. A surface that receives shadows then finds its cascade by its distance from the camera. It compares its depth from the light with the depth in the map.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 5, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -1.5, -0.5], intensity: 3, castShadows: true,
    shadow: { cascades: 3, mapSize: 2048, distance: 100 } });
  scene.createAmbientLight({ intensity: 0.4 });
  // The ground receives shadows. The box casts them and receives them.
  scene.createMesh({ mesh: geometry.box({ width: 50, height: 0.2, depth: 50 }),
    material: materials.standard({ color: '#9aa0a8' }), position: [0, -0.1, 0], receiveShadows: true });
  scene.createMesh({ mesh: geometry.box(), material: materials.standard({ color: '#e8554e' }),
    position: [0, 0.5, 0], castShadows: true, receiveShadows: true });
});
```

## Settings

The `shadow` option of `createDirectionalLight` and the light's `setShadow` call take these settings. [Lights](../api/lights.md#shadows) lists each setting, its default and its range. `setShadow` changes only the settings you give it. The [`shadows.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/shadows.rs) module holds the cascades and their splits, [`shadows.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/shadows.wgsl) filters and biases them, and [`lights.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/lights.rs) holds the light's options.

![The same sphere shadow with one, two and four cascades: coarse and stepped with one, sharp with two and four.](../images/concepts/shadows/cascade-count.webp)

Cascade count, cropped.

A value outside its range throws [E1108](../errors/E1108.md) in development builds.

The quality preset gives the default cascade count and map size: the lighter presets draw fewer cascades and smaller maps ([Quality presets](quality-presets.md#the-settings-of-each-preset)). A light that names its own keeps them on every preset. So leave both out, unless your scene needs other values on every device.

A shorter `distance` gives the cascades smaller boxes, so shadows get sharper. Set it to the distance at which shadows still matter in your scene. The default, `'auto'`, does this for you.

The engine finds the farthest surface that receives shadows in the camera's view each frame. It rounds that distance up on a ladder of 1.25 times per step. Shadows in a small scene then get much finer texels than a fixed 200 m. The distance holds for one step before it falls, so a raw distance that moves across a step does not flicker.

A light that names a number keeps it, as a port of a scene with a fixed shadow distance does.

`'auto'` grows with the farthest receiver in view: an object, or a copy in an instance batch that it draws there. It measures to the far side of each receiver's bounding sphere. So one large ground mesh sets a long distance, even when the camera sees only a small part of it. Where the ground stretches far, such as a valley seen end to end, the shadows near the camera then turn coarse.

Give far scenery that needs no shadows, such as distant hills or a batch of far trees, `receiveShadows: false`. Split a large ground into tiles, so that only the tiles in view count.

### A fixed distance and a camera that zooms

A fixed `distance` suits a camera that stays near its subject. An orbit camera that zooms out carries the whole subject past the distance at once. Its shadows then vanish, and they come back when the camera zooms in again.

Use `'auto'` for such a camera, or set the distance in every frame from the camera's distance to the subject. Round it up on a ladder of steps. Let it rise at once, and let it fall only a whole step later and only while the camera stands at rest. A fall changes the cascade split and the size of their texels in one frame, so a fall while the camera moves reads as the shadows changing. Then a camera that hovers at a step does not flicker between two distances, and a moving camera keeps its shadows still:

```ts
const BASE = 30; // The distance close up, in meters.
const STEP = 1.25;
let held = BASE;

/**
 * The shortest step up from the base that reaches `need`. It falls only a whole step below the held
 * step, and only while the camera stands at rest.
 */
function shadowStep(need: number, moving: boolean): number {
  const steps = Math.max(0, Math.ceil(Math.log(need / BASE) / Math.log(STEP) - 1e-9));
  const up = BASE * STEP ** steps;
  return up > held || (!moving && need < held / STEP ** 2) ? up : held;
}

// In onUpdate: `need` is the distance along the view to the subject's far side. `moving` is true
// while the camera moves or turns faster than a few centimeters a second or a fraction of a degree
// a second.
const next = shadowStep(need, moving);
if (next !== held) {
  held = next;
  sun.setShadow({ distance: held });
}
```

A new cascade count or map size makes the shadow map again, so set them at setup. The other settings cost nothing to change, so a sketch can change them in any frame.

The `shadow` option and `setShadow` of spot and point lights take `bias`, `normalBias` and `intensity` alone, with the same defaults. The biases are lengths in world units, as [Scene units](#scene-units) says, and a spot or point light applies them in full. The preset sets the tile size.

## Where the cascades split

The split distances blend an even spread, which gives each cascade the same length, with a logarithmic spread, which makes each cascade a fixed number of times longer than the one before. The engine leans 65% toward the logarithmic spread, so near ground gets the finest texels. With `distance: 200`, three cascades and a 2,048 map (the Medium and High presets), the cascades cover 0.1 to 24 m at 2.8 cm a texel, 24 to 57 m at 6.6 cm, and 57 to 200 m at 23 cm.

The last cascade always ends at `distance`, so its texels depend only on `distance` and `mapSize`. For a view that sees mostly far ground, shorten `distance` or add a cascade.

<details>
<summary>Technical details: why the split leans 65%</summary>

The lean is a balance between two kinds of view:

- A camera at eye height sees the ground a few meters ahead. Shadows there need the finest texels.
- A camera high above a town, as in the [S4 benchmark](../guides/performance.md#phones-and-tablets), a town whose camera flies 42 m up, sees no ground nearer than about 40 m.

With `distance: 200`, three cascades, a 2,048 map, a 60 degree view and a 16:9 canvas, one texel of each cascade covers this much of the ground:

| Lean toward logarithmic | First cascade | Second cascade | Third cascade |
| --- | --- | --- | --- |
| 80% | 0.1 to 14 m: 1.7 cm | 14 to 39 m: 4.5 cm | 39 to 200 m: 23 cm |
| 65%, the engine's split | 0.1 to 24 m: 2.8 cm | 24 to 57 m: 6.6 cm | 57 to 200 m: 23 cm |
| 50% | 0.1 to 34 m: 3.9 cm | 34 to 75 m: 8.6 cm | 75 to 200 m: 23 cm |

At 80%, the town's ground from 40 to 57 m gets 23 cm texels, and its shadow edges show steps. At 50%, the shadows at the feet of a camera at eye height are more than twice as coarse, and they look soft and streaked. The engine's 65% keeps them less than twice as coarse as at 80%, and gives the town most of the texels that 50% gives it.

</details>

## Stable cascades

Shadow edges stay still while the camera turns and moves. To see it, draw the `'shadows'` debug view from a still camera while `debug.shadowCamera` places the cascades from a moving one ([Debug drawing and views](../api/debug.md#watch-the-shadow-cascades-from-elsewhere)).

<details>
<summary>Technical details: how cascades stay stable</summary>

Each cascade's box holds a sphere around its slice of the view, so the box keeps its size as the camera turns. The box also moves only in steps of whole texels of the shadow map, on a grid fixed to the world. So a caster always covers the same texels, and its shadow's edge does not crawl or shimmer.

Along the light, the box moves only in whole steps of the map's 16-bit depth. So each caster's stored depth rounds the same way in every frame. A surface near a caster then does not flicker between light and shadow as the camera moves.

</details>

The sphere wastes some of each layer's texels, so these shadows are a little softer than a box fitted tightly to each frame. Shorten `distance` or raise `mapSize` for sharper shadows.

A surface picks its cascade by its distance from the camera, which a turn on the spot does not change. So a surface keeps its cascade while the camera turns, and its shadow keeps the same texels. A surface near the side of a wide view can then read a coarser cascade, so its shadow is a little softer. Behind an orthographic camera, whose cascades all have texels of one size, a surface uses its distance along the camera's view instead.

A surface near the side of the view is further from the camera than along its view. So each cascade's box holds every surface whose distance from the camera falls in the cascade, at the sides of the view too. Each box starts along the view where the view's corners reach that distance. Narrow views need this most: their boxes are long and thin.

## Blending between cascades

```mermaid
flowchart LR
    near["Near cascade:<br/>fine texels"] --> band["Band at the near cascade's<br/>far end: both cascades,<br/>blended by distance"]
    band --> far["Next cascade:<br/>coarser texels"]
```

Each cascade's texels are larger than those of the cascade before it, so its shadows are softer. Where one cascade hands over to the next, a shadow's edge would change its softness at once, and a line could show across the ground.

So over a band at the far end of each cascade but the last, a surface blends the shadows of both cascades. At the band's start the surface takes its own cascade's shadow, and at the cascade's end the next cascade's. Between them the blend changes linearly with the distance from the camera.

The `shadowCascadeBlend` quality setting gives the band as a share of each cascade's length: 0.1 on every preset. With `distance: 200` and three cascades, the first cascade blends into the second from about 21.6 m to 24 m. 0 hands over at once. Only the band's pixels read a second cascade, so a wider band costs a little more.

It changes during play: `quality.set({ shadowCascadeBlend: 0.2 })` widens the band, for a view that sees much ground across a hand-over.

Each cascade's box starts at the band of the cascade before it, so it holds the band's surfaces as well as its own slice. The last cascade has no band: its shadows fade out over the last tenth of `distance` instead.

## Update rates

The nearest cascade draws in every frame. The far cascades draw once every few frames, in turn, and keep their layers of the shadow map in between. Each frame then draws fewer casters. In S4 on a MacBook Pro, with far cascades every 2nd frame, that saves 0.19 ms of GPU time per frame.

A kept layer shows each caster where it stood when the layer drew. So on every preset, a far cascade draws before its turn once a caster in its box may have moved by more than one texel since the cascade last drew. One texel is the least move that the map can show, so no shadow trails its caster by more. The rule is the same for all that moves:

- A dynamic object, an object under a dynamic one, or a row of a dynamic batch counts by the way that it moved and turned. A car needs a draw in every frame or two. A person who walks far away can often wait for the cascade's turn.
- A plant that sways counts by the most that its material says it moves in a second. A calm wind costs nothing extra, and a strong gust or a low frame rate makes the cascade draw more often. The [grass](../api/grass.md) and [cloth](../api/cloth.md) add-ons give their speed by themselves. A material of your own with a vertex offset calls [`setSwaySpeed`](../shaders/surface-functions.md#vertex-offsets). If it gives no speed, the cascades that it touches draw in every frame.
- A dynamic character with a skeleton or morph targets counts by the way that it moved, and as if a limb moved by 3 m/s against its body. The engine does not measure the limbs. A limb that moves faster may leave its shadow behind by more than a texel until the cascade's turn.
- A caster that appears or disappears makes the cascade draw at once. So does a caster of these kinds that jumps out of the cascade or into it, however far it goes.
- A caster no more than about four texels wide in a cascade does not count. Its shadow there is a faint spot, which moves on at the cascade's next turn.

Far cascades that hold only still or slow casters keep their turns. A town whose cars drive through every cascade, as in S4, draws its far cascades in most frames. A character near the camera keeps the far cascades' saving.

A camera high above a scene can see nothing near enough for the nearest cascade. S4's camera flies 42 m up, and Low's nearest cascade ends 38 m from the camera. So every shadow on screen comes from the far cascade. That is why far cascades follow moving casters on Low too.

The `followMovingCasters` quality setting turns this off. Each far cascade then keeps its turns, even while moving casters touch it, and the frames draw fewer shadow passes. A moving shadow in a far cascade then trails its caster until the cascade's next turn: up to 3 frames at Low's interval of 4. A caster that appears, disappears or takes another material, such as one with another [tint](#tinted-shadows), shows the change there at that turn too. The quality governor then leaves `farCascadeInterval` as you set it, so the trail never grows.

The setting changes during play: `quality.set({ followMovingCasters: false })` saves the far cascades' passes for a scene whose moving objects stay far away and small.

A [render pass](../api/render.md) that writes a caster's displacement map or the map of its alpha mask changes the caster's shape without a move. Each cascade that holds such a caster then draws in the frame after each frame in which the pass runs, whatever `followMovingCasters` says. A custom material that cuts its shadow counts the same way with any texture that it reads, except one that declares `castsStill: true`: its shadow then keeps the shape it was drawn with. One with a vertex offset keeps the rule of its sway above. A pass that no caster takes its shape from, such as the water of a pool that casts no shadow, leaves the far cascades to their turns. So does one whose casters are hidden, share no layer with the light or stand outside the cascade. A paused pass with a target the size of the canvas starts from an empty target after a resize, and the shadows follow that too. So let a simulation rest with `render.setPassSteps(pass, 0)` or a cadence when its surface casts and need not move.

An image that arrives after its caster first drew counts too, because the shadow had no holes or no relief until then. Each cascade and each tile that holds the caster draws once in the frame after the upload, and a caster that declares `castsStill` counts here as well. Images that go up in one frame count once together, and an image that only colors a surface does not count. A caster whose texture waits for its next image draws without one, so a replaced image counts when the old one goes and when the new one is up. A rectangle that `texture.refresh` sends leaves the old texels in place until its last rows are up, and counts once then. The first frame waits for the images of the [first view](../api/engine.md#residency-groups), so this cost falls on later groups and on textures that change during play.

A new value of a material counts in the same way: each cascade and each tile that holds a caster which takes its shape from the value draws in the next frame. That is the opacity of a masked surface, for example, but not its roughness. [When a tile draws](#when-a-tile-draws) lists the values.

A static object that a setter moves does not make its cascade draw. Its far shadow follows it within a few frames.

The `farCascadeInterval` quality setting sets the frames between two draws of a far cascade, from 1 to 8. Low uses 4, Medium 3, and High and Ultra 2. A value of 1 draws every cascade in every frame. It changes during play: `quality.set({ farCascadeInterval: 1 })` draws every cascade in every frame, for static objects that move often far away.

A cascade that waits keeps the box it drew with. When the camera moves or turns, its view can leave that box. Then the cascade draws at once, out of its turn, so no surface is left without a cascade. This happens after a camera cut, such as a respawn or a switch to another camera, and after a quick turn.

A light that turns moves every shadow. A far cascade keeps its turns while the light turns slowly, and draws at once when the turn would move a shadow by a texel.

A camera that moves smoothly, as S4's does, keeps the far cascades to their turns: the boxes hold its view until their next turns.

### Kept maps of still casters

Most casters of a scene never move, yet each draw of a cascade would draw them all. On WebGPU, High and Ultra keep the still casters of each cascade in a second map. A cascade that draws copies that map, then draws only the casters that move over it. The shadows stay the same, because both maps hold the same texels of the same box.

A caster counts as still when nothing moves it by itself:

- Its object and the objects above it are not [dynamic](static-dynamic.md), and its batch is not dynamic.
- It has no skeleton and no morph targets.
- Its mesh takes no new vertices during play, and no level of detail of the mesh does.
- Its material does not sway it or cut it in WGSL of your own, unless the material sets `castsStill`. The same holds for a material that a level of detail names.

A cascade draws its still casters again when what they cast may have changed:

- Its box no longer holds the view, or is wider than the view now needs, as after a zoom.
- The light turns by a quarter of a texel.
- A still caster in its box moves, appears or disappears, or an object is created or destroyed.
- A row of a still batch takes another color, other values of its own or another draw range.
- A material that cuts or moves its casters takes another value, or the map that shapes them takes new texels, from an image or from a render pass. Only the cascades whose boxes hold such a caster draw it again. Other textures, such as a video on a screen, change nothing.
- The canvas changes its size, its render scale or its pixels to each CSS pixel, as after a browser zoom, because levels of detail and leaf cards follow them.
- The camera travels, at intervals, and once more when it stops, because draw ranges and levels of detail follow its distance. The intervals are shorter where casters have a short draw range, so each one gets its shadow while it fades in.

Each box is a thirty-second part wider than without the kept map. So a camera that flies leaves it less often, and the shadow texels grow by the same small share.

A light that turns in every frame leaves nothing to keep. The cascades then draw all their casters, as without the kept map. So a sun that moves in steps, with rests between them, costs less than one that never rests.

A cascade's kept map takes as much GPU memory as the cascade's own map. It only saves time, so it takes no more than the other shadow maps leave of the [shadow memory limit](quality-presets.md#fixed-limits), `shadowMemoryMiB`. The preset's limit is 72 MiB on Medium and 256 on High. It counts the cascades, their kept maps and the [shadow atlas](#spot-and-point-light-shadows).

The second cascade gets a kept map first and the nearest one last, since most of what moves is near the camera. When a light needs more of the atlas, the kept maps go first, in that frame. A cascade without one draws every caster, and its shadows look the same.

So larger shadow maps can cost their own kept maps. On Medium, three cascades of 2,048 texels take 24 MiB and leave room to keep them all, if you turn the kept maps on there. Three of 4,096 would take 96 MiB, more than the limit, so they draw at 2,048. On High, four of 4,096 take 128 MiB, and their kept maps take the other 128. Spot and point lights with shadows take room from them too.

The `keepStillShadows` quality setting turns the kept maps on and off, also during play: `quality.set({ keepStillShadows: false })` gives their memory back. WebGL2 cannot copy depth, so it keeps no such map and draws every caster.

When frames run long on a phone or a tablet, the [frame-budget governor](quality-presets.md#the-frame-budget-governor) also lowers shadow settings during play.

## Filtering

The filter softens each shadow's edge over a square of shadow map texels. The `shadowFilter` quality setting gives the texels on each side: 3 on Low, and 5 on Medium, High and Ultra. [`shadows.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/shadows.wgsl) filters the receiver's reads. Each read takes four texels.

A value of 1 reads the four texels around the point once, for the [lowest quality tier](quality-presets.md#the-lowest-quality-tier). It blends no cascade into the next and draws no hero shadow, so use it only where nothing else reaches the frame rate.

So a 3 x 3 square takes 4 reads, and a 5 x 5 square takes 9. A larger square gives softer edges and costs more on every pixel that receives shadows.

`quality.set({ shadowFilter: 3 })` changes it during play. The tiles of spot and point lights use the same filter, over texels of the tile.

Each read weights the texels by where the point falls between them, so an edge moves smoothly as the point moves. But each texel holds only "lit" or "shadowed". Where one texel covers several pixels, an edge at a shallow angle to the texel grid still shows soft steps, one texel apart. The 5 x 5 filter makes the steps fainter, and no filter of a few texels removes them.

More texels per meter remove them. For the directional light, use a shorter `distance`, a larger `mapSize` or another cascade. For spot and point lights, use a larger `shadowTileSize`.

## Soft edges that follow the distance

Outdoors, a post's shadow is sharp at its foot and blurred at its top. The sun is a disc in the sky, so an edge blurs more as the gap between the caster and the surface grows. Give the light an `angularSize` to draw its shadows this way:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene }) => {
  scene.createDirectionalLight({ direction: [-1, -0.8, -0.4], intensity: 3, castShadows: true,
    shadow: { angularSize: 0.0093 } });
});
```

`angularSize` is the angle across the light's disc in radians, from 0 to 0.2. The real sun is 0.0093. A larger value gives the wider edges of a hazy sky. Set it for a low sun too: with hard edges, a long shadow's edge on a slope can break into comb teeth, and 0.0093 smooths them. 0.02 is the largest size that looks clean. Above it, the widest edges can show ripples. The default, 0, keeps the fixed [filter](#filtering).

Point and spot lights take the same `angularSize` on their `shadow` option and `setShadow`. Their glowing part is a disc, so its edges soften with the gap to the casters in the same way. A 0.2 m lamp globe 3 m from a surface is about 0.067 rad across from there. A soft lamp's edge stops growing at a gap of 20 m or a width of 0.5 m, whichever comes first, and its disc takes at most half the `softShadowSamples` taps in the tile's texels, so a wider edge uses the tile's full reach. While `softShadowSamples` is above 0, the tile keeps room for the disc beside its casters, which makes its texels about 3% larger than a hard lamp's on a 1,024-texel tile; on Low the tile and its texels match a hard lamp's. The search and the disc compare against the receiver's own plane, so a sloped or two-sided caster such as a wall or a ground sheet does not shadow itself, and the search covers the texel under the receiver so a narrow post keeps its shadow. Volumetric fog light shafts and the debug view's local-shadow view take the same soft edges.

The width of an edge is a length in the world: the gap to the caster times the angle. It stays the same in every cascade. It stops growing at a gap of 100 m or a width of 1 m, whichever comes first. An edge never gets narrower than the blur that hides the map's texels, about 2 texels of the cascade on each side.

A shadow map holds one depth for each texel. So a low thing inside the wide edge of a high thing's shadow, such as a curb below a roof's edge, can show faint light in its own shade. Sizes above 0.02 show it most.

The `softShadowSamples` quality setting gives the number of samples that blend each edge: 0 on Low, 16 on Medium, 24 on High and 32 on Ultra. At 0, the light uses the fixed filter. More samples keep more detail in wide edges and cost more GPU time.

A lit pixel first searches the shadow map for the casters around it, which takes most of the reads. Many pixels need no search, because their edge can only be the narrowest one. Such a pixel takes four reads:

- **Coarse cascades.** Where the widest edge covers at most 2 texels of a cascade, the pixels of that cascade never search.
- **Low casters.** On WebGPU, a small map holds the height of the highest casters. A caster widens an edge only past a height that grows with the texels. With `angularSize: 0.0093`, that is 3.7 m of gap for each centimeter of a texel. Under lower casters, a pixel does not search.

On WebGPU, the same map also shortens the searches that remain. With a `mapSize` of 4,096, it covers only what the camera itself shows, because reading the whole shadow map would cost more than it saves. What only a flat mirror shows then searches more. So soft edges cost the most near the camera, under tall trees and with a low sun. On Ultra, whose 32 samples keep the most detail, every pixel searches. So does every pixel while the light names a [hero shadow](#a-hero-shadow), because the hero's finer map needs the width of each edge. Soft edges and a hero shadow together therefore cost the most.

The shader code of soft edges downloads the first time a light asks for them. The first frame waits for it when you set `angularSize` as you create the light. When you set it later, the shadows keep hard edges for a moment while the engine builds the materials' shaders in the background. Reflection probes can capture again at that point, so set it with the light in a scene that has them. On WebGL2 without `KHR_parallel_shader_compile`, as in Chrome on some Android phones, the shaders build one before each frame, and the materials in view change first. A scene without an `angularSize` downloads none of it.

The light's [hero shadow](#a-hero-shadow) softens in the same way. A soft lamp uses the same joined code, so a scene with no `angularSize` on its sun or lamps downloads none of it. On Low, `softShadowSamples` is 0 and every light keeps the fixed filter, on tiles of the hard view and size.

## Shadows of the clouds

The clouds of the sky can shade the scene as they pass, with `scene.setCloudShadows()`. They do not go through the cascades. They reach kilometers, and they fall on everything the sun lights, also where `receiveShadows` is off. [Sky, fog and environment light](../api/environment.md#shadows-of-the-clouds) lists the options.

Past the last cascade, a terrain's height map casts the sun's shadow: see [Shadows from a height map](#shadows-from-a-height-map).

## Shadows from a height map

A terrain casts the sun's shadow past the last cascade from its height map. `createTerrain` gives the scene its height field by itself, with `farShadows: false` to leave the scene's own map alone, and clears it on destroy only while the scene still holds that map. A scene without the terrain add-on calls `scene.setHeightMap` with a square ground centered on the origin, its size, its samples a side and its heights, and clears it with `null`.

The shadow starts past the last cascade, where the cascades fade out, and covers the whole ground, crossfading with the cascades over their last fade band. Each lit surface beyond the cascades traces the height map toward the sun, and the volumetric fog's light step makes the same trace for each of its cells, so a hill's shadow shows in the air as well as on the ground. The light's own `shadow.intensity` weakens this shadow as it does the cascades'. The trace covers the part of the sun's ray that the ground can shade, until the ray leaves the map or rises above its highest point, and it stops where the ray meets the ground. Its steps are short near the ground and longer above it, at most 20 on Medium, 24 on High and 32 on Ultra (`landShadowSteps`). A thin ridge can fall between two steps, so more steps lose less of the shade. Low draws no far shadow, as `landShadowSteps` is 0 there. The shadow's edge eases over half a meter.

The shadow needs the sun's shadow cascades. A scene whose directional light casts no shadows, or a surface with `receiveShadows` off, keeps its light. It reaches terrain and water like the clouds' shadows, and it leaves the sky, the reflections, the bounce light and the fog past the volumetric grid's reach as they are. A map of more than 256 samples a side blends down to 256, which keeps half a meter of edge at a ground 1,200 m wide.

## Bias

A surface that casts and receives shadows can shadow itself in stripes, which is called shadow acne. It comes from the finite size of the map's texels. Both biases move the surface before its test, in world units:

- `bias` moves the surface toward the light. The move is the setting times the tangent of the angle between the surface and the light, up to twice the setting.
- `normalBias` moves the surface along its mesh normal, before a normal map bends it, by the setting times the sine of that angle.

A surface that faces the light takes little of either. A surface at a steep angle takes more, because its depth changes faster across each texel. The casters draw only the faces that point away from the light. A closed mesh's lit faces then compare with its far side, which keeps acne off most surfaces.

A caster that draws both faces, such as a plane with a double-sided material, is the likeliest to show acne. [`shadowSide: 'both'`](#ground-that-casts-shadows) removes it.

Two sheets back to back in one plane, one facing each way, shade each other. The side in the sun then turns dark or striped. Use one sheet with `doubleSided: true` and `shadowSide: 'both'`, or give the wall a real thickness.

A bias in world units keeps its size in every cascade. So where a shadow meets its caster does not change where one cascade gives way to the next. One texel of the surface's cascade caps each bias, as a fine map needs less. With the defaults, the cap acts only where a texel covers less than 0.02 world units, 2 cm in a scene in meters.

The biases of spot and point lights work the same way, in world units. Their tiles' texels do not cap them.

A finer tile does not need a smaller bias. The tile compares depths without the sun's receiver plane, so each bias applies in full, scaled by the angle.

A receiver of a spot or point light also moves half a texel toward the light whatever its angle. Those lights compare depths without a receiver plane. A surface that faces one straight on would otherwise compare its rounding against its own depth.

A light close to a large surface is the riskiest for acne. Its tile's texels are fine, and the surface's depth changes quickly across them.

The lighting check names such a light with W1447. It applies when the light stands within 1 world unit of a mesh that receives shadows, which is 1 m in a scene in meters. The gap is measured to the mesh's world bounding sphere, so its bounds must reach at least as far as the light stands from them. A light that lies inside those bounds is not named.

`?view=shadows-local` shows the shadow coverage of every spot and point light on each surface. Rings and speckles then show where a surface that nothing else shadows darkens itself. Raise the light's `bias` and `normalBias`, or move the light further from the surface.

Every shadow map holds the faces of a closed mesh that point away from the light. The light shines through those faces on a material with `diffuseTransmission`. They also make the edge of a smooth-shaded mesh's light, where its flat faces turn away first. On such faces, the surface would compare with its own copy in the map.

So where a mesh's triangle faces away from the light, the biases do not apply. The surface moves along the triangle's own normal by one to about five texels of the map, until the whole filter clears its copy. A coarse mesh then keeps an even light, with no light or dark cell per face. With tiles of 1,024 texels, a texel covers about 2 mm at 1 m from a point light.

A material with `doubleSided` casts both faces, so its map holds the face of the mesh that meets the light first. Its surfaces keep the biases on both sides.

In far cascades, the engine raises `bias` to a floor set by the map's depth precision, so a smaller setting has no effect there.

### A bright line under an object

With a lamp behind an object, a thin bright line can run where the object meets the ground. The map holds the faces that point away from the lamp, and they end exactly at that line. The bias then lets the lamp's light in under them.

Give the object's material `shadowSide: 'both'`. The faces toward the lamp then cast too, and their shadow covers the line. Sinking the object deeper into the ground does not help. [`groundedMaterial`](../api/ground.md) casts both faces by default.

Casting both faces adds no draws and no vertices. Each shadow map fills the pixels of the near faces as well as the far ones. So keep `'auto'` for objects that no lamp lights from behind.

Both faces can also give a saw-tooth edge between light and shade. A normal map, or smooth normals on a coarse mesh, can light a triangle that faces away from the light. That triangle then lies in its own shadow. With a normal map, a finer mesh alone does not help. Keep `'auto'` for such an object, or let its light fade out before that edge with [`s.faceShade`](../shaders/surface-functions.md#shadows). `groundedMaterial` sets that fade.

The fade suits smooth, even shapes. A sculpted stone of few triangles, with hollows in its shape, can still show large dark triangles on its lit side. Give it `'auto'`. The fade also darkens a flat top in a very low sun.

With `'auto'`, light can still leak in under a stone whose foot leans out over the ground. A second, hidden caster closes that gap. Add a copy of the mesh at about 94% of its size, inside the stone, with `castShadows: true` and a material with `shadowSide: 'both'`. Put the copy on a layer that the light has and the camera does not ([render layers](render-layers.md)). It darkens the ground up to the foot, and it lies under the skin, so it puts no dark triangles on the lit side. It adds its triangles to each shadow map that draws it.

### Ground that casts shadows

By default, a material casts the faces that point away from the light, or both faces when it has `doubleSided`. That suits closed objects. A ground is an open sheet, and neither choice suits it:

- A `doubleSided` ground casts its own lit top. It shows dark stripes across its lit surface, at any height of the sun.
- A single-sided ground does not cast its sunny slopes. When the sun is low, lit triangles show inside the shadow of a hill. A cellar or a cave under the ground is lit at any height of the sun.

Give the material of such a ground `shadowSide: 'both'`. Both of its faces then cast, a little farther from the light than they are:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  scene.createMesh({
    mesh: geometry.plane({ width: 200, height: 200, widthSegments: 100, heightSegments: 100 }),
    material: materials.standard({ color: '#7d8a5a', shadowSide: 'both' }),
    rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
    castShadows: true,
    receiveShadows: true,
  });
});
```

Terrain from [`createTerrain`](../api/terrain.md) does this already. It also closes its border for the shadow maps, so a low sun does not shine in under a hill at the edge. If your own ground ends in a hill, add a wall that casts under that edge.

A ground from a glTF file needs a copy of its material with the option:

```ts
import { defineSketch, type Mesh } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials }) => {
  const level = await assets.loadGltf('/models/level.glb');
  const copy = scene.instantiate(level, { castShadows: true, receiveShadows: true });
  const ground = copy.find('ground') as Mesh;
  const file = level.materialValues.find((entry) => entry.name === 'ground');
  if (file && !file.unlit)
    ground.setMaterial(materials.standard({ ...file.values, ...file.maps, shadowSide: 'both' }));
});
```

The copied values leave out what depends on the part. If the ground's mesh has no normals, add `flatShading: true`, and if it has vertex colors, add `vertexColors: true`. [The materials of a model](../api/assets.md#the-materials-of-a-model) lists the rest.

Two limits remain. A thin gray line can show along a sharp fold between two large triangles. Add `doubleSided: true` beside the option to remove almost all of it. And where a triangle leans away from the sun but its smooth normals still face it, the triangle shades itself and looks dark. Use a finer mesh or height field there.

<details>
<summary>Technical details: depth precision and the bias floor</summary>

The shadow map stores each depth in 16 bits. So it holds 65,535 steps of depth from each cascade's face toward the light to its far face. A cascade's box reaches far toward the light, to hold every caster that can shadow its slice. A step is then a few millimeters in a near cascade. In the last cascade of the S4 benchmark, which ends 200 m out, it is about 14 mm.

A stored depth can sit up to one step from the caster's true depth. So in each cascade, `bias` and the plane margin that [Flat casters](#flat-casters) describes cover at least one and a half steps. It changes nothing in the near cascades, where a step is shorter than the defaults.

</details>

Values that are too large make shadows start a little away from their casters. A thin lit line then shows at each object's base. Raise the biases in small steps if a surface shows acne. The sun's cascade caps each bias at one texel, and a spot or point light does not cap them.

### Where shadows meet their casters

The engine moves each caster's faces that point away from the light toward the light, so a shadow meets its caster with no lit line. The [`mesh.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/mesh.wgsl) shader moves the faces, and [`shadow_depth.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/shadow_depth.wgsl) draws the casters' depth. Give a ground that needs to cast no shadows `receiveShadows` alone, as S4's streets have.

### Flat casters

A low flat caster's top compares against its bottom, so the directional light's filter compares each texel with the receiving surface's own plane at that texel's center.

<details>
<summary>Technical details: how casters meet their shadows</summary>

A box's bottom face lies on the ground, and it points away from the light, so it draws into the map at the ground's depth. Near the box's base, some of the filter's reads land under the box. There the ground and the bottom face have equal depths, and those reads come out lit. A thin lit line would then show at the base, even with no bias.

So the engine moves each caster's faces that point away from the light toward the light before it draws them. The move is up to one texel of the map at the face, and at most 5 cm.

A face that points straight away from the light, such as a box's bottom under a high sun, moves the most. A face that the light only grazes moves little, so the caster's lit faces keep their light up to their edges. A double-sided material's faces stay in place, because they hold the caster's lit side. Spot and point lights move faces by texels of their tiles in the same way.

The engine's contact check measures the light between a box's base and the start of its shadow, in pixels of full light. For car-sized boxes under S4's sun, in Chrome on a Mac with WebGPU, the move took it from 0.16 to 0.02 pixels near the camera. In the last cascade, it took it from 0.20 to 0.08 pixels. In S4's own frame, it halved the figure.

The 5 cm cap protects floors that cast shadows. Such a floor compares its lit top with its own bottom. Where a texel is larger than the floor is thick, as in a far cascade, its top could shadow itself. With the cap, a floor 20 cm thick stays clear.

A low flat caster, such as a pavement slab, holds its bottom face in the map under its lit top. The top and the bottom are parallel. So across the filter's square, the bottom rises toward the light as fast as the top does. Suppose every read compared with the depth at the surface's own point.

The reads on the side toward the light would then find parts of the bottom nearer the light than that point. The top would shadow itself in stripes and rings.

So the directional light's filter compares each texel with the receiving surface's own plane at that texel's center. The plane comes from the mesh's triangle, so a normal map's tilt leaves it alone. The filter uses the plane where it is nearer the light than the surface's point. The plane lies 1 cm below the surface, or one and a half steps of the map's stored depth where those are longer.

So a caster just under the surface stays under the plane. A caster below the plane, such as the slab's own bottom, then leaves the top lit, however large the texels are. A caster on the plane or above it, such as a box that stands on the slab, still shadows it. So the shadow still meets the box's base.

The filter reads four texels at once and compares each with its own depth. So it takes as many reads as a filter that compares them all with one depth.

The tiles of spot and point lights compare each read with the depth at the surface's own point. Their views are not orthographic, so a surface's plane is not a plane in the tile. The [`shadows.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/shadows.wgsl) shader holds the receiver's reads.

</details>

## Scene units

The biases, `contactDistance` and the distance at which the lighting check names W1447 are lengths in world units. The engine takes one world unit as one meter, as glTF does, and their defaults assume it. So `bias` 0.01 is 1 cm, `normalBias` 0.02 is 2 cm, `contactDistance` 0.3 is 30 cm, and W1447 names a light within 1 m. No engine setting rescales them: the physical sky's `metersPerUnit` scales only the sky's own air.

In a scene built in another unit, the defaults are the wrong size. In a scene in inches, the default `bias` moves a surface 0.01 inches, about a quarter of a millimeter. W1447 then names only a light within 1 inch. Do one of these:

- Scale the models to meters. Give each model's copy, or the group that holds the models, the scale that turns its unit into meters, such as 0.0254 for inches. Every shadow default then holds. Give lights, cameras and other settings in meters too, because a parent's scale moves a light but changes neither its range nor its size.
- Keep the scene's unit, and give each length in it. Multiply each value in meters by the units in a meter, 39.37 for inches: `bias: 0.39`, `normalBias: 0.79` and `contactDistance: 11.8`. The lighting check's distance stays one world unit, so look for acne near close lights with `?view=shadows-local`. A point or spot light fades with the square of the distance in world units, so in inches it needs about 1,550 times the candela.

```ts
// A model built in inches, scaled to meters, keeps every shadow default.
scene.instantiate(room, { scale: [0.0254, 0.0254, 0.0254] });
```

## Spot and point light shadows

```mermaid
flowchart LR
    lights["Spot and point lights with castShadows,<br/>largest on screen first"] --> tiles["Spot light: one tile<br/>Point light: six tiles"]
    tiles --> check{"Did the light, or a caster<br/>in the tile's view, move?"}
    check -- "yes" --> draw["The tile draws the casters'<br/>depth from the light"]
    check -- "no" --> keep["The tile keeps its depth"]
    draw --> receivers["Receivers in the light's cone<br/>compare their depth with the tile"]
    keep --> receivers
```

A spot or point light casts shadows when you create it with `castShadows: true` or call `setCastShadows(true)`. Casters and receivers need `castShadows` and `receiveShadows`, as for the directional light.

![Shadows from two spot lights, and from one point light on the ground and a wall.](../images/concepts/shadows/spot-point-shadows.webp)

Spot and point light shadows.

Spot and point lights share one shadow atlas: a depth texture of equal tiles. The [`shadow_tiles.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/shadow_tiles.rs) module allocates the tiles and redraws them. A spot light takes one tile, a view from the light that holds its cone. A cone wider than 85 degrees from its direction casts shadows over its middle part alone.

A point light takes six tiles, one for each face of a cube around it.

A surface reads the tile of the face that its direction from the light points through. Each tile's view keeps 3 texels inside each edge, as far as the 5 x 5 filter reads. So the filter never reads past what the tile drew, and no seam shows where two faces meet.

Point light shadows cost six times as much as a spot light's, so the quality preset's `pointLightShadows` setting turns them on for High and Ultra alone. The `pointLightShadows` option of `createEngine` turns them on or off on any preset. Where they are off, point lights still light surfaces. WebGL2 and compatibility mode stop at Medium, so point lights cast no shadows there.

Set `pointLightShadows: true` in `createEngine` to turn them on.

```ts
scene.createSpotLight({
  position: [-3, 6, 2],
  target: [0, 0, 0],
  range: 15,
  angle: 0.6,
  penumbra: 0.2,
  intensity: 100,
  castShadows: true,
});
```

Casters and receivers take the same flags as in the first example.

A caster very close to a spot or point light casts no shadow from it. The light's view starts at a thousandth of its `range`: 1.5 cm for a range of 15 m, and 50 cm for one of 500 m. Whatever stands nearer is cut away, so the light shines through it. This shows on a lamp housing or a shade around a light with a long range. Give such a light a shorter `range`, or place it further from the housing. A spot light's `angle` and `direction` can also keep the housing out of its cone.

### Which lights get tiles

The quality preset's `shadowTiles` setting caps the tiles, and `shadowTileSize` sets the texels on each side of each tile. [Quality presets](quality-presets.md) lists their values. The atlas grows to as many tiles as the lights that cast shadows can fill, and one more while the sun names a [hero shadow](#a-hero-shadow).

A hero's tile size above `shadowTileSize` sets the size of every layer. It keeps them when a light stops casting, so a light whose shadows turn off and on again does not make the atlas again. It goes when no light casts shadows and no light names a hero.

Each frame, the spot and point lights in the camera's view compete for the tiles. A light's size on screen is its range over its distance from the camera, and the largest lights get tiles first.

A point light takes a block of six tiles that starts at a multiple of six. So Medium's 8 tiles hold one point light, High's 16 hold two, and Ultra's 24 hold four. Compatibility mode runs Medium at most. So with `pointLightShadows` on at Medium, and in compatibility mode, the scene shadows one point light, unless `shadowTiles` asks for more.

Ultra holds three while the sun names a hero. A light keeps its tile from frame to frame while it still gets one. The other lights cast no shadows in that frame, and they still light surfaces.

### When a tile draws

A tile keeps its depth from frame to frame. It draws again only when:

- it goes to another light;
- its light moves or turns, or its range, cone or layers change (a point light's tiles do not change when it turns);
- a caster in the tile's view moves, turns, scales, shows, hides or changes its layers, or leaves the view;
- a skinned or morphed caster in the tile's view changes its pose or its weights, even where it stands still;
- the vertices of a caster in the tile's view, or of one of its [levels of detail](lod.md), change, as after `mesh.updateVertices`;
- a caster in the tile's view comes into its [draw range](lod.md#distance-bands) or leaves it, as the camera moves or as a batch's row takes a new range;
- objects are created or destroyed, or their meshes, materials or shadow flags change;
- a pass or a new image writes the texture that moves the vertices of a caster in the tile's view or cuts its holes. A pass does not count for a custom material with `castsStill: true`;
- a material value that shapes a caster in the tile's view changes, as listed below.

The rows of an instance batch are casters too, so a row that moves, turns or scales counts as an object does, and rows out of the light's reach do not count. A row's color or its own values count where the batch's custom material runs its own WGSL in the shadow pass.

These material values shape a caster:

| Caster | Values that count |
| --- | --- |
| Standard material with an alpha mask | `opacity`, `alphaCutoff` (not with `alphaMode: 'hash'`), and `uvTransform` when it has a map |
| Displaced standard material | `displacementScale`, `displacementBias` and the UV transform of the displacement map |
| Custom material that cuts its shadow | every uniform and every value of the material |
| Custom material that only moves its vertices, with `castsStill: true` | every uniform |

A caster with a draw range casts only while the camera is within that range. The camera's own moves draw nothing again until a caster in the tile's view crosses an edge of its range. The engine works out when each caster may cross next, so a frame looks at few of them and a camera at rest at none.

Any other value, such as the roughness of a masked surface, draws nothing again. Neither does a value that the material already has, so a sketch may set the same uniform in every frame. A custom material with a vertex offset and without `castsStill` draws its tiles in every frame anyway. A mesh with a far level whose own material has such an offset does too, whichever level the tile shows. `castsStill: true` speaks of an offset that follows the view, so a uniform that you change counts there: set such a uniform only when the shape changes.

The engine cannot tell which part of a custom material's WGSL reads a uniform. So a clock uniform that only colors a surface draws the shadow maps of its casters again in every frame, where the material also cuts its shadow. Read `frame.time` for the color instead, which costs no draw.

The engine does not see that a material's coverage or alpha reads `frame.time` or the camera. A material without a vertex offset then keeps an older cut in its tiles, and in the far cascades until their turn. Give the coverage its time through a uniform that the sketch sets, and the shadow follows.

A caster marks only the tiles whose views it touches. A caster near a point light touches one to three of its six faces, so only those draw again.

A tile whose view does not reach into the camera's view waits. No surface on screen reads it, so it draws when the camera turns toward it.

A tile that holds no depth for its light yet draws at once. Other tiles of spot and point lights that must draw again share a cap of 12 per frame, whatever the reason. The sun's hero tile comes on top. More must draw when many casters move near several point lights, or when a pass writes the shape of a large caster that several lights reach. Then the lights whose tiles waited longest draw first, then the largest on screen.

The others keep their last depth for a frame or two, and their shadows lag for that time. So a burst of movement does not make one long frame.

A scene whose casters and lights stand still draws no tile, where three.js draws each shadowed spot and point light's map in every frame. Make static casters static, and keep moving objects out of the ranges of shadowed spot and point lights when you can.

## Contact shadows

The cascades cannot hold the smallest shadows. Their texels are a few centimeters wide, the filter blurs over 3 or 5 of them, and the biases move each surface toward the light. So a stone in a stream bed, a foot, a wheel or a crate's edge can lose the dark line where it meets the ground. Contact shadows add those short shadows from the camera's depth.

![Pebbles on the ground, with and without contact shadows.](../images/concepts/shadows/contact-shadows.webp)

Contact shadows on and off, cropped and enlarged.

From each surface, a short ray goes toward the light, `contactDistance` world units long. It steps across the depth that the camera's view holds. Where a step lies behind a nearer surface, the ray is blocked, and the surface takes a contact shadow. A step that lies far behind a surface does not count, so a thin pole does not cast a long shadow.

The shadow fades over the second half of the ray, so it ends softly. The [`ao.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/ao.rs) module draws them in the ambient occlusion step, and [`ao.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/ao.wgsl) traces the rays.

```ts
const sun = scene.createDirectionalLight({
  direction: [-1, -2, -1],
  intensity: 3,
  castShadows: true,
  // Longer contact shadows, for a scene of large rocks.
  shadow: { contactDistance: 0.6 },
});
// No contact shadows from this light.
sun.setShadow({ contactDistance: 0 });
```

They follow these rules:

- Only the first directional light draws them, and only while it casts shadows. Spot and point lights draw none.
- The quality setting `contactShadowSteps` sets the steps of each ray: 8 on High and 16 on Ultra. Low draws none. Medium draws 4 on WebGL2 and none on WebGPU. `quality.set({ contactShadowSteps: 4 })` turns them on for any preset.
- They darken the light's direct light only, on surfaces that receive shadows. Ambient and environment light stay as they are.
- They darken only a face that the camera sees from the light's side. The ray starts from the face that the camera sees. On a face that looks away from the light, it would run through the surface itself.
- A material with `contactShadows: false` takes none of them, and keeps the shadow map's shadows. Its surfaces still block rays, so the surfaces under them keep their contact shadows.
- Every opaque object in the depth can block a ray, whether it casts shadows or not. Blended objects, sprites and particles block none.
- A masked surface of the standard or basic material draws its depth in the prepass on every GPU path. It takes contact shadows and blocks rays as an opaque surface does.
- A masked custom material whose shader does not name its mask draws no depth in the prepass. It then takes contact shadows only where a texel lies at its own depth. So such a petal in front of grass does not take the grass's contact shadows.
- They come from what the camera sees. An object off the screen, or hidden behind another, casts no contact shadow. They fade out at the screen's edges.
- A longer `contactDistance` finds larger contacts, with the same steps further apart. Keep it short, under one world unit, and use the cascades for long shadows.

The rays run at ambient occlusion's scale while it draws, and at half the render size otherwise. They draw in the same full-screen step as [ambient occlusion](post-processing.md#ambient-occlusion), and read its copy of the depth prepass.

<details>
<summary>Technical details: how the rays read the depth</summary>

Each pixel takes the result of the four nearest texels whose depth is close to its own, so the shadows keep to their surfaces at edges. The steps start at a different point at each texel, which turns banding into a fine grain that this blend softens.

</details>

### Grass and other thin surfaces

A ray cannot tell a thin blade from a solid wall. A step that lies behind a blade counts as blocked, up to half of `contactDistance` behind it. So in dense grass, most blades take a contact shadow from the blades in front of them, and the grass turns dark and grainy. As the blades sway, the steps that land on a blade change from frame to frame, and the grass shimmers.

Leaf cards, petals and other thin surfaces that crowd together do the same.

Give such materials `contactShadows: false`. They keep the shadow map's shadows, and the ground under them keeps the short shadows at their roots.

```ts
const grass = materials.standard({
  color: '#5f9a2a',
  doubleSided: true,
  // Thin blades that sway: no contact shadows on them.
  contactShadows: false,
});
```

## A hero shadow

The cascades spread their texels over the whole view, so a car, a character or a product in close-up gets shadows that are a few centimeters coarse. A hero shadow gives one object a shadow map of its own, fitted tightly to it, and surfaces near it read that map instead. Its tile comes from [`shadow_tiles.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/shadow_tiles.rs).

![An orange car on sand at sunset, with a sharp hero shadow beside the boulders' cascade shadows.](../images/concepts/shadows/hero-shadow.webp)

A hero shadow beside cascade shadows.

```mermaid
flowchart LR
    object["The hero object,<br/>named by the light"] --> fit["A tile fitted<br/>along the light"]
    fit --> tile["The atlas tile:<br/>texels a few millimeters wide"]
    tile --> near["Surfaces in the object's<br/>box read the tile"]
    cascades["The cascades"] --> far["Surfaces beyond<br/>the box read them"]
```

```ts
const car = scene.createMesh({ mesh: carMesh, castShadows: true, receiveShadows: true });
const sun = scene.createDirectionalLight({
  direction: [-1, -2, -0.5],
  intensity: 3,
  castShadows: true,
  shadow: { hero: car },
});
// Later, or for another object. The second number is the tile size, which this one raises.
sun.setHeroShadow(car, 4096);
// Back to the cascades alone.
sun.setHeroShadow(null);
```

It follows these rules:

- Only the first directional light draws one, and only while it casts shadows, and only in the frame's main camera view.
- The object casts shadows (`castShadows: true`) and the light shares its layers. A hero that does not cast draws an empty tile.
- The box fits the object's bounding sphere. A mesh takes its mesh's bounds; a group has none of its own, so give it a `setBounds` sphere. An object with no bounds draws no hero shadow.
- The tile is square across the light around the object's bounding sphere. It reaches along the light from the sphere's side toward the light to fifteen radii past its far side, where its shadow lands. A surface of the object, or one within that distance below it, reads the tile. Further out, the cascades shadow it.
- The tile spreads its texels over the object's bounds. A larger tile gives a larger object finer shadows. `heroTileSize` sets the size. The preset chooses the default: 1,024 on Low, 2,048 on Medium and High, and 4,096 on Ultra. At those defaults the hero shadow demo's 4.4 m car gets at least four times the texel density of the cascade that holds 10 m, on every preset. A bigger object needs a bigger tile for the same ratio, and a page can name one.
- The tile comes from `shadowTiles`, the atlas that point and spot lights share. Naming a hero adds a layer to the atlas for it, so the lights keep their tiles; only an atlas already at its limit of 24 layers gives one up, to the light that looks smallest. A hero makes the atlas while no spot or point light casts.
- Every layer of a texture array takes the same size, so the tile sets the atlas's size. A tile larger than the preset's `shadowTileSize` makes every tile of the atlas that size, which takes more memory and draws each light's tile with more texels. On Low, Medium and High, the preset's [shadow memory limit](quality-presets.md#shadow-memory) then halves the side of every tile, the hero's included, until the maps fit. On Ultra, an atlas above 1 GiB fails the frame with [E1501](../errors/E1501.md), which names the megabytes it would take; name a smaller `heroTileSize` or fewer `shadowTiles`.
- The tile draws when the light, the object or a caster that touches its box moves, and rests otherwise. A tile holds 4 bytes per texel: 4 MiB at 1,024 texels on each side, 16 MiB at 2,048 and 64 MiB at 4,096.
- The object's own shadow uses the light's `bias` and `normalBias`, capped by the tile's small texels, so it sits close to its caster.
- The shadow distance does not cut it, and it does not fade: the light names the object, so its shadow shows wherever the box goes.
- `setHeroShadow` with something that is not an object throws [E1213](../errors/E1213.md).

A hero shadow suits a scene with one subject in close-up. When several objects need sharp shadows, or the camera moves far from them, prefer a shadowed spot light aimed at the subject. It takes one tile of the same atlas.

### Where the box ends

The box holds the object's bounding sphere and fifteen radii of space below it, along the light, where its shadow lands. A hero that stands far above the ground, such as a bird, then shadows nothing past the box's far face. The box ends at the sphere on the light's side. So an object that another object shadows keeps that shadow only where the caster reaches into the box.

Keep a hero in scenes where it stands alone: a showroom floor, a starting grid, a plinth.

## Which objects cast and receive

- Only one directional light casts shadows: the first one you created among those that are visible and share a layer with the camera. It casts them when it has `castShadows`. Up to three more directional lights light surfaces as fill and rim lights, and cast none. A fifth directional light lights nothing.
- Rectangle and tube lights cast no shadows. Put a shadowed spot light beside one.
- The lowest quality tier keeps the sun's cast shadows on, and takes its savings from the render scale, bloom, reflections and the shadows' own cost. There a surface reads the shadow map once in place of 4 or 9 times, and the far cascades draw in every eighth frame, whether or not something moves in them. A sketch or page that sets the quality setting `castShadows` to false still draws none ([Quality presets](quality-presets.md#the-lowest-quality-tier)).
- Each spot light with `castShadows` casts shadows while it holds a tile of the atlas. Each point light with `castShadows` casts them while it holds six, where the preset's `pointLightShadows` is on.
- A caster draws into every cascade whose box it reaches, however far toward the light it stands.
- The light's layers choose the casters: an object casts only when its layer mask shares a bit with the light's. The light still lights every object in a view that it shares a layer with. So an object with `castShadows` on a layer that the light lacks casts nothing, with no warning, and the light shines through it. Give the light that layer too ([Layers and shadows](render-layers.md#layers-and-shadows)).
- The standard material and [custom materials](../shaders/surface-functions.md) show shadows. The unlit material shows none, but unlit objects still cast them.
- The shadow catcher material shows only the sun's shadow on an otherwise invisible surface ([Materials](../api/materials.md)).
- A spot or point light with `castShadows` inside a closed mesh that casts lights nothing outside that mesh. Each view of its tiles meets the mesh's inner faces. A material that lets light through, with `diffuseTransmission`, still casts its whole shape. For a lamp inside a shell, such as a paper lantern, give the shell or the lamp no `castShadows`.
- A shadowed light that moves through a closed caster darkens the scene in one frame as it enters. It lights the scene again in one frame as it leaves. So keep a shadowed light out of every closed caster. Close outside a caster that draws one side is safe: only its far side goes into the tiles.
- The tiles clip surfaces nearer the light than a thousandth of its range, and those parts cast nothing. A closed caster still casts from its far side, whether it draws one side or both. An open sheet, such as a `doubleSided` leaf, shows a hole in its shadow where the light comes that close. So does a shell thinner than that distance.
- A flat sheet that draws one side, such as a wall made with `geometry.plane`, casts nothing while it faces the light. The shadow maps hold only the faces that point away from the light. The light passes through the sheet, and the sheet vanishes when the camera goes behind it. Build a wall as a thin box, such as `geometry.box` with a depth of 0.2. `doubleSided: true` on the sheet's material works too, but the sheet can then show faint lines of its own shadow.
- A masked surface cuts the holes of its mask into its shadow, so leaves and fences cast leaf and fence shapes. The shadow tests the surface's opacity, vertex alpha and base color map's alpha against its `alphaCutoff`. A hashed surface casts a hashed shadow, which the filter turns into a partial shadow as dense as its alpha. A blended surface casts its whole shape.
- A custom material whose WGSL sets or reads the surface's alpha casts that shape: its shadow caster runs the surface function, with the scene camera's values and the face that the caster draws, and tests its alpha at the cutoff. A material that declares `fn coverage` casts that function's shape instead, in the light's view. WGSL that never names the alpha or the coverage casts the mesh's whole shape.
- `setCastShadows` and `setReceiveShadows` rebuild the engine's tables of what it draws, as `setMaterial` does. Set them at setup rather than in every frame.

## Tinted shadows

A shadow usually takes away all the light of its color. A surface of stained glass, a colored filter or a sheet of thin cloth lets part of the light through, so the shadow behind it takes the color that passes. Give the material that casts the shadow a `shadowTransmission` color:

```ts
// sketch.ts: red glass standing in the sun, with its shadow red on the floor.
const glass = materials.standard({
  color: '#3a0a0a', roughness: 0.2,
  shadowTransmission: [0.9, 0.12, 0.08],
});
```

The value is linear RGB, so a tuple sets an exact color and a hex string takes its sRGB color. A black value lets no light through and leaves the ordinary gray shadow; a material without the option casts one. Standard materials and custom materials take the option; a decal material refuses it, since a decal casts no shadow. The sun's cascades and the tiles of point and spot lights carry the tint. The clouds and the far hills shade the tinted light as they shade the light beside it. The shadow's edges stay the softness of the shadow map's filter. Where a soft angular-size sun edge widens the shadow, that softness stays in the scalar shadow while the tint edge stays sharp, at up to 1,024 texels a side.

### Volume and cloth

The material's `attenuationColor`, `attenuationDistance` and `thickness` act on the light that passes through, as in [Transmission](../api/material-layers.md#transmission). Over `thickness` units of the mesh, the color is raised to the power `thickness / attenuationDistance`:

```ts
// sketch.ts: pale green glass that thickens toward its edge.
const thick = materials.standard({
  color: '#203020', roughness: 0.3, thickness: 0.6,
  shadowTransmission: '#e8ffe0',
  attenuationColor: '#40ff40', attenuationDistance: 1,
});
```

A cloth with `diffuseTransmission` can carry `shadowTransmission` too, so its shadow takes the tint of the cloth while its front glows in the back light.

### What does not take the tint

The tint map is drawn beside the shadow depth map in a second pass, one layer for each cascade and tile, at no more than 1,024 texels a side. The tint pass and tint map run while any live material has a `shadowTransmission` color above zero and the scene has a sun or lamp shadow, even when the object with that material has `castShadows: false` or no object uses it. When they run, a frame's opaque pass draws standard materials with the tint map, so:

- Surfaces with `transmission` or `parallax` relief sample the copy of the opaque scene at the same texture unit. They keep gray shadows: for `transmission`, its refraction reads that copy; for parallax, the shader's texture count has no room for a tint map.
- Blended surfaces (`alphaMode: 'blend'`) and the weighted layer keep gray shadows, since they draw in another pass that holds the opaque copy at that unit.
- Decals, lines, the moment layer, the light that the subsurface blur spreads, the shadow catcher material and custom materials whose surface writes `s.sunlight` keep gray shadows. Decals cast no shadow and take no `shadowTransmission`. Other custom materials receive the tint in the opaque pass, with the blended and weighted rules above. Every other material that casts a shadow casts a tinted one when its material sets `shadowTransmission`.
- Fog and the volumetric light shafts keep gray shadows: the fog pass reads the sun's shadow from the depth map itself and lamps from the scalar shadow factor, without the tint map.
- Screen-space reflections stay off in any frame where the tint pass runs, since the reflections read the opaque copy and the tint map at the same texture unit.
- An opaque object behind tinted glass has no shadow of its own on the surface behind both. The tint map holds the color of the caster nearest to the light, which is the glass. So the floor behind a stained window and a statue takes the window's color, also where the statue stands in the light. Leave `shadowTransmission` off a pane whose light must show the shadows of the objects behind it.
- Tint layers hold the material's color alone, one value for each cast shadow texel. Overlapping thin casters do not compound their colors, and a caster's thickness is its material's `thickness` value in the mesh's own units, not its scale in the scene.

The material row takes one more `vec4f`. `set` and `setUniform` can change the color later, as they change any color; the next frame draws the shadow maps again, so a held tile takes the new color at once. Where more than 12 tiles must draw, the rest take it in the frames after.

## What shadows cost

Each cascade that draws in a frame has a render pass that draws its casters' depth. It culls its casters too:

- On WebGPU, a culling pass on the GPU runs before each cascade's render pass. The CPU does the same small amount of work per cascade whatever the number of casters. A start-up measurement can pick direct draws on an Apple GPU in Safari, or in any browser on iPhone and iPad ([Culling](culling.md#how-each-path-culls)). There the job workers test the casters on the CPU, as on WebGL2.
- On WebGL2, the job workers test each caster against each cascade's box, as they test each object against the camera's view. They first skip the still casters of the grid cells out of the box. That CPU work grows with the number of casters.

Each cascade and tile draws its casters at the level of detail that its own texels pick, and a large mesh with a cluster tree draws the patches that they pick ([Levels of detail](lod.md#shadows)). A cascade whose texels are large draws far fewer triangles than the camera's view. The `lodShadowThreshold` quality setting moves that choice: a larger value draws coarser casters, at the cost of the shadow's accuracy.

A masked caster runs a fragment shader that tests its alpha, where other casters run none. So cut-out foliage costs more GPU time in each shadow pass than solid shapes. Its shader builds load the first time a masked caster draws, and it casts no shadow until they are ready. To load them before the first frame instead, pass `preload: ['cutout']` to `createEngine`.

Tinted shadows add a second draw of the casters for each cascade that draws and each tile that redraws, plus one tint map sample at each lit pixel. A scene with no live tint color draws none of that: its shaders hold no code of the tint. A page loads that code with its first tinted material.

Each layer of the shadow map takes 2 bytes per texel: 8 MiB at 2,048 texels on each side. That is half of what 32-bit depth takes, and each cascade's pass writes half the bytes. On a phone's GPU, which keeps a pass's depth in its own fast memory and then writes it out, those writes cost bandwidth. Each read of the map fetches half the bytes too. The [kept map of a cascade's still casters](#kept-maps-of-still-casters) takes the same memory again where the cascade has one.
[Quality presets](quality-presets.md#shadow-memory) gives the memory of each preset. A scene that asks for more than the preset's [shadow memory limit](quality-presets.md#fixed-limits) draws its shadow map or its atlas at half the side or less. Surfaces that receive shadows read the map 4 or 9 times per pixel, as the filter's size says. On WebGL2 they read each texel on its own: 16 or 36 reads. Surfaces in a band between two cascades read both cascades, so twice as many.

With `distance: 'auto'`, the engine tests each object, and each copy in an instance batch, that receives shadows against the view on the CPU in every frame. A fixed `distance` skips that test.

A tile costs a render pass and its culling, but only in the frames in which it draws. A point light draws the tiles of the faces that a moving caster touches, and at most 12 tiles draw again in a frame. Its culling runs on the GPU on WebGPU, and on the job workers on WebGL2.

Each tile takes 4 bytes per texel: 4 MiB at 1,024 texels on each side. A receiving surface reads one tile for each shadowed light that reaches it, 4 or 9 times per pixel, as for the cascades.

A hero shadow adds one more tile pass, which draws only the casters in its box. It draws in the frames where the hero moves, like a moving caster's light tile. Surfaces in the hero's box read one more layer of the atlas, 4 or 9 times per pixel. The surfaces outside it pay one matrix multiply and a comparison, and read nothing.

Contact shadows need the depth prepass. WebGL2 draws it on every preset. On WebGPU they turn it on while they draw, which costs a second pass over the opaque objects' vertices. They then cost one copy of the depth at half the render size, and one ray of `contactShadowSteps` reads per texel at that size.

A blur then smooths the rays' noise without crossing objects' edges. With ambient occlusion on, they share its copy, its horizon step and its denoise.

To make shadows cheaper, use fewer cascades, a smaller map, a shorter distance, a higher `farCascadeInterval` or a `shadowFilter` of 3. Give large meshes levels or a cluster tree, so each shadow map draws only the detail its texels show. Mark only the objects whose shadows matter as casters. For spot and point lights, give shadows only to the lights that need them, and keep their ranges short.

Prefer a spot light to a point light where a cone covers the area.

## On each GPU path

WebGPU and WebGL2 draw the same shadows. On WebGL2, the directional light's filter reads each shadow map texel on its own, so it takes four times as many reads per pixel. [Depth on each tier](backends.md#depth-on-each-tier) explains how WebGL2 keeps WebGPU's depth values.

<details>
<summary>Technical details: shadow formats and reads on each path</summary>

Both keep the shadow map as a depth texture array of 16-bit depths, `depth16unorm` on WebGPU and `DEPTH_COMPONENT16` on WebGL2. Both keep the shadow atlas as a depth texture array of 32-bit floats.

A tile's view is a perspective view, which spends most of its depth's steps near its light. In 16 bits, one step near a tile's far end would be about 1.5% of the distance from the light: 15 cm at 10 m.

On WebGPU the shaders gather the depths of four texels at once with `textureGather`, compare them and blend the tests. The filter blends several such reads. WebGL2's shading language has no such read. There the atlas's filter blends four texels with one read through a comparison sampler, and the directional light's filter reads each texel on its own. The code of soft edges needs the depths themselves, so on WebGL2 a scene that uses it fetches each texel of both maps. Each comparison on WebGL2 reads the map at its own level, which Apple's GPUs run faster than a read at a set level.

</details>

## Related pages

- [Lights](../api/lights.md): the directional light's options and calls.
- [Objects and transforms](../api/objects.md): `setCastShadows` and `setReceiveShadows`.
- [Lighting](lighting.md): how lights reach surfaces.
- [Render graph](render-graph.md): the passes that draw each frame.
- [Quality presets](quality-presets.md): `shadowCascades`, `shadowMapSize`, `shadowFilter`, `farCascadeInterval`, `followMovingCasters`, `shadowCascadeBlend` and their values on each preset.
- [The hero shadow demo](https://github.com/null3d-engine/null3d/tree/main/examples/hero-shadow): a car on the sand whose own shadow map turns off and on every 3 seconds, beside shadows from the cascades.
- [Contact shadows](https://github.com/null3d-engine/null3d/tree/main/examples/contact-shadows): the dark line where each pebble, blade and stone meets the sand.
- [A spot light's picture, shadowed by the objects in its beam](https://github.com/null3d-engine/null3d/tree/main/examples/spot-cookies): a rose window and a lit window frame fall across a dark hall.
- [Trees that cast and receive the sun's shadows](https://github.com/null3d-engine/null3d/tree/main/examples/forest): a pine wood over rolling hills, whose shadows draw coarser levels than the camera.
