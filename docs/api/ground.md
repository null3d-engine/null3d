---
id: api/ground
title: "Ground blending (@null3d/engine/ground)"
summary: "groundPicture and groundedMaterial: rocks, walls and roots that wear the ground's own maps near their foot, so moss and grass climb them and no hard line shows where they meet the ground."
---

# Ground blending (`@null3d/engine/ground`)

![Three stones, a brick wall and the root of a tree on a meadow. Grass climbs the foot of each one with an uneven edge.](../images/api/ground/grounded.webp)

Stones, a wall and a tree root that wear the meadow's own maps near their feet.

A rock that stands on a meadow often looks as if it was placed there, because a hard line runs around its foot. With ground blending, the object wears the ground's own maps near the ground. Grass or moss climbs it, and the edge follows the relief of both surfaces.

Two calls do this. `groundPicture` samples the ground's height, layers and tint once. `groundedMaterial` makes a material that reads this picture and the ground's tiled maps. Both live in an entry point of their own, `@null3d/engine/ground`. A page that does not import it downloads none of their code or their shader.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { groundedMaterial, groundPicture } from '@null3d/engine/ground';
import { createTerrain, terrainMaps } from '@null3d/terrain';

export default defineSketch(async (ctx) => {
  const { scene, geometry, textures } = ctx;
  // The first-scene guide adds a sun and an environment.
  const camera = scene.createPerspectiveCamera({ position: [0, 1.6, 4], target: [0, 0.3, 0] });
  scene.setActiveCamera(camera);

  const terrain = createTerrain(ctx, {
    size: 64,
    height: (x, z) => 0.3 * Math.sin(x * 0.5) * Math.cos(z * 0.5),
    layers: [{ tile: 1.6 }, { tile: 1.4 }],
    maps: terrainMaps(textures, { layers: ['grass', 'soil'] }),
    camera,
  });
  terrain.update([0, 1.6, 4]);
  await terrain.ready;

  const ground = groundPicture(ctx, terrain.ground());
  const stone = groundedMaterial(ctx, { ground, color: '#8a857a', height: 0.15 });
  scene.createMesh({ mesh: geometry.sphere({ radius: 0.5 }), material: stone });
});
```

## How it works

<details>
<summary>Technical details: What a pixel of the object reads</summary>

```mermaid
flowchart LR
    picture["The ground picture:<br/>height, layers, tint"] --> near{"Near the<br/>ground?"}
    near -- no --> own["The object's own maps"]
    near -- yes --> maps["The ground's tiled maps,<br/>laid up the object's sides"]
    maps --> edge["The higher texel wins<br/>along the edge"]
    own --> edge
    edge --> pixel["The pixel"]
```

</details>

- The picture says how high the ground lies at each place. The object knows from it how far each of its pixels is from the ground.
- Near the ground, the object reads the maps that the ground draws with. A steep side reads them from the side, so they do not stretch.
- Along the edge, the higher texel wins. Grass blades stand out over the stone, and moss fills its cracks first.
- At the contact, the band takes the light of the ground beside it. A steep face would otherwise catch a low sun that the ground does not, and the band would show as a bright edge. The band also takes the shade of that ground, from the sun and from lamps. So the foot lies in the object's shadow on the side that looks away from a light. The object must receive shadows for this (`receiveShadows: true`). Toward the top of the band, the light turns back to the object's own.
- The material casts the shadow of both faces of the object. So a lamp behind the object leaves no bright line at its foot, and the sun behind it leaves the foot dark. `shadowSide: 'auto'` turns this off ([A bright line under an object](../concepts/shadows.md#a-bright-line-under-an-object)).
- Above the band, the light fades out a little before the edge of the object's lit side. Without this fade, a normal map would show the outlines of single triangles there. The material sets [`faceShade`](../shaders/surface-functions.md#shadows) for it.
- Only a narrow rim of the ground shows under a deep overhang.

The picture holds no detail of its own. A blend from a baked color picture alone looks like a flat band of paint, so `groundPicture` needs the ground's tiled `maps` and throws without them.

## How high the ground climbs

`height` sets how high the ground climbs, in meters. The edge is uneven, so it lies from half of this height to half as much again. The default is 0.18, which suits a stone of about a meter. Give a pebble less and a cliff more. `edge` sets how soft the edge is.

An object should also stand in the ground, and not on it. Sink a rock by a fifth of its height or more, as a scene does without the blend.

The band also ends below the ground, at about three times `height`. So a crate deep in a cellar wears its own maps, and one just under the floor shows some ground. Give what stands in a cellar a material without the blend.

## The object's maps

A custom material reads six textures at most. The picture takes two and the ground's maps take two, so the object brings two.

| Option | Holds |
| --- | --- |
| `map` | The color, in sRGB. `heightFrom: 'alpha'` takes the object's height from its alpha channel. |
| `normalMap` | The normals |
| `surfaceMap` | The normal's x and y, the roughness and the occlusion, in place of `normalMap` |

A model from a file often brings three maps: a color, a normal, and one for occlusion, roughness and metalness. Pack the last two into one `surfaceMap` to keep them. Only the metalness map then falls away. The occlusion also keeps the sun and the lamps [out of cracks](materials.md#cracks-in-direct-light), always at full strength, so keep open faces near white in it. `metalness` gives one value for the whole object, and `groundedMaterial` throws an error for a `metalnessMap`. With a `normalMap` instead, `roughness` gives one value as well.

On WebGL2 the material takes 13 of the 16 texture units that every device has: these six, and up to seven for the lighting.

## Ground with several layers

At each place the object reads the two strongest layers of the ground, by the same rule that blends them there. A third layer at the same place does not show on the object. The layers sit in two texture arrays, so more layers take no more textures.

## Ground without the terrain add-on

`groundPicture` takes any ground that has a height function and tiled maps. The maps are two texture arrays in the layout of [`terrainMaps`](terrain.md#full-material-maps), which can also pack maps of your own.

```ts
const ground = groundPicture(ctx, {
  size: 40,
  height: (x, z) => hillHeight(x, z),
  maps: { color: groundColors, surface: groundSurfaces },
  layers: [{ tile: 0.75 }, { tile: 1.7 }],
  weights: (x, z, out) => {
    out[1] = soilAt(x, z);
    out[0] = 1 - out[1];
  },
  tint: (x, z, out) => {
    out[0] = 0.9;
  },
  wetness: (x, z) => rainAt(x, z),
});
```

## Wide ground

The picture covers a square, and past its edge an object shows its own maps alone. The band fades out over the last 3% of the square, so keep the objects that need it clear of the edge. By default it holds 256 samples along each side. Only the height, the layers and the tint depend on their spacing, and the detail comes from the tiled maps. So a sample every 25 centimeters still looks right from two meters away on ground whose shape changes slowly.

What matters is that the picture's height agrees with the ground that you see. `terrain.ground()` gives the terrain's own samples, so a picture of the whole terrain has the terrain's heights to a millimeter, on a plain as on a mountain. For a wide terrain, make a picture for each place where the camera comes close:

```ts
const harbor = groundPicture(ctx, {
  ...terrain.ground(),
  center: [120, -40],
  size: 60,
  resolution: 256,
});
```

A picture takes 20 bytes for each sample, and a third of the tint's share again for its smaller copies: about 1.3 MiB at 256 samples, and 21 MiB at 1024.

## Moving objects

The material looks at where each pixel is in the world, so a rolling stone picks up grass where it touches the ground. The maps then slide over the stone, since they belong to the ground. Objects of one material can stand anywhere on the picture, as meshes or as the copies of an instance batch.

The ground must hold still. If it changes, destroy the picture and its materials, and make them again.

## A material of your own

The calls behind `groundedMaterial` are in the [`null3d::ground`](../shaders/library.md) module of the shader library. They take values and texels, never textures. A mossy rock may already read the ground's arrays for its own surface. Such a material adds only the picture's two textures. It then keeps two free textures and every option of its own, which gives the best result. When its light turns to the ground, give it `shadowSide: 'both'` and set `s.faceShade` to 1 above the band, as `groundedMaterial` does.

```ts
const rock = materials.shader({
  wgsl: mossyRock,
  textures: { ...ground.textures, scanColor, scanDetail },
  uniforms: { ...ground.uniforms, height: 0.2 },
});
```

```wgsl
#import null3d::ground::{ground_away, ground_distance, ground_height, ground_normal, ground_reach, ground_share}

struct Uniforms { groundArea: vec4f, groundBase: f32, height: f32 }

var groundHeights: texture_2d_array<f32>;
var groundTints: texture_2d<f32>;
var scanColor: texture_2d_array<f32>;
var scanDetail: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let place = input.worldPosition;
    let at = place.xz * material.groundArea.zw + material.groundArea.xy;
    let shape = textureSampleLevel(groundHeights, groundHeightsSampler, at, 0, 0.0);
    let above = place.y - ground_height(shape, material.groundBase);
    let rock = textureSample(scanColor, scanColorSampler, input.uv, 1);
    let moss = textureSample(scanColor, scanColorSampler, place.xz, 0);
    let reach = ground_reach(material.height, input.normal, place);
    let away = ground_away(ground_distance(above, ground_normal(shape)), reach);
    let share = ground_share(away, reach, moss.a, rock.a, 0.3);
    s.baseColor = mix(rock.rgb, moss.rgb, share);
    return s;
}
```

This short version lays the moss from above. `ground_sides`, `ground_fold` and `ground_place` lay it up the steep sides as well, as the finished material does.

## Speed

Sampling the ground at 256 samples along each side took 8 to 22 ms on an M-series Mac, as part of the setup. Twice the samples along each side take four times as long, so a picture of 1,024 takes a few tenths of a second. It runs in the sketch's worker, so it does not block the page.

The cost depends on where a pixel lies:

- Far above the ground, a pixel reads the picture's four nearest texels.
- In the band, it also reads two texels of the picture and two of the maps for each layer and each side that shows. That is two on a flat face with one layer, and twelve at most.

## Limits

- The ground has one height at each place. A cave's roof or a bridge does not take part.
- The object does not copy the terrain's hidden repeats or its `farTile`. The pattern of the grass on the stone is then not the exact continuation of the pattern on the ground. In grass, moss, soil and gravel the eye does not see this. In paving stones it would.
- The picture holds the terrain's `variation` and `wetness` at its samples. The object's foot is as dark as the wet ground around it, but it does not shine in quite the same places.
- Under a high sun, a thin dark line can stay where the object meets the ground.
- With a lamp behind an object and to one side, a bright spot can stay on a round foot's outer edge. On a ball it covers up to a fifth of the width.
- A sculpted stone of few triangles, with hollows in its shape, can show large dark triangles on its lit side. The fade before the edge of the light does not remove them. Give the material `shadowSide: 'auto'`, which lights the foot again on wide ground and under a lamp from behind. A finer mesh should also help: on test balls, fewer triangles stayed dark as the mesh got finer.
- That fade also darkens a flat top in a very low sun, and `shadowSide: 'auto'` does not turn it off. With the sun at 5 degrees, a slab's top is 23% darker than without the fade. At 15 degrees the loss is 3% at most.
- In compatibility mode, the sun can light small slivers of the shaded foot. A thin lit line can also run under a single open sheet, such as a sign without a back. On WebGPU and WebGL2, a few lit specks show there instead.
- With `shadowSide: 'auto'` on wide ground, the foot glows in the object's own shadow when the sun stands behind it. Keep the default there, or give the sun a shorter shadow `distance`.
- The ground's maps on the object break into blocks 1,000 km from the origin, also in large-world mode. At 100 km they are clean.

## Related pages

- [Terrain](terrain.md) makes the ground and packs its maps.
- [Materials](materials.md) lists the options of custom materials.
- [The shader library](../shaders/library.md) lists every call of `null3d::ground`.

## API reference

The reference page lists every export with its signature: [Ground reference](reference/ground.md).
