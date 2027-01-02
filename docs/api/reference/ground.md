---
id: api/reference/ground
title: "Ground blending (@null3d/engine/ground): API reference"
generated: true
summary: "Every export of the Ground blending (@null3d/engine/ground) API, from the engine's doc comments."
---

# Ground blending (@null3d/engine/ground): API reference

> [Ground blending (@null3d/engine/ground)](../ground.md) explains these exports. The engine's doc comments make this page.

## `groundedMaterial`

Source: [packages/engine/src/ground/grounded.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/grounded.ts).

```ts
function groundedMaterial({ materials }: Pick<SketchContext, 'materials'>, options: GroundedMaterialOptions): Material
```

Import from `@null3d/engine/ground`.

Makes a material for objects that stand on the ground. Near the ground they wear the ground's own maps, folded up their sides, so the ground seems to climb them and no hard line shows. It works for a moving object too, since it reads where each pixel is in the world. Any number of objects and instance batches may share one material. It takes the six textures of a custom material, so the object brings two at most.

## `GroundedMaterialOptions`

Source: [packages/engine/src/ground/grounded.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/grounded.ts).

Interface `GroundedMaterialOptions`.

Import from `@null3d/engine/ground`.

What `groundedMaterial` needs: the ground, the object's own maps, and how far the ground climbs.

| Member | Description |
| --- | --- |
| `readonly ground: GroundPicture` | The picture of the ground, from `groundPicture`. |
| `readonly map?: Texture` | The object's color map, in sRGB. The default is white. |
| `readonly normalMap?: Texture` | The object's normal map. Leave it out when `surfaceMap` holds the normals. |
| `readonly surfaceMap?: Texture` | The object's normal, roughness and occlusion in one map, in linear color: the normal's x in red and its y in green, the roughness in blue and the occlusion in alpha. It takes the place of `normalMap`. |
| `readonly normalScale?: number` | How strongly the object's normals tilt the light. The default is 1. |
| `readonly repeat?: number` | How often the object's maps repeat over its texture coordinates. The default is 1. |
| `readonly color?: ColorInput` | The object's color, which multiplies its map. The default is white. |
| `readonly vertexColors?: boolean` | True multiplies the color by the mesh's vertex colors. The default is false. |
| `readonly roughness?: number` | The object's roughness, from 0 to 1, which multiplies its map. The default is 1. |
| `readonly metalness?: number` | How much the object acts like a metal, from 0 to 1. The default is 0. |
| `readonly heightFrom?: 'brightness' \| 'alpha'` | Where the object's height comes from at each texel, which shapes the edge of the ground: its color map's brightness, the default, or that map's alpha channel. |
| `readonly height?: number` | How high the ground climbs the object, in meters. The edge is uneven, so it lies from half of this height to half as much again. The default is 0.18, which suits a stone of a meter. |
| `readonly edge?: number` | How soft the edge is, from 0.05 for a crisp one to 1. The default is 0.3. |
| `readonly shadowSide?: ShadowSide` | Which of the object's faces cast shadows. The default, `'both'`, keeps a bright line away from the foot under a lamp from behind. `'auto'` casts the faces that point away from the light, as other materials do. |

## `GroundLayer`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

Interface `GroundLayer`.

Import from `@null3d/engine/ground`.

How one layer of the ground reads its maps. The layers of `createTerrain` have this shape.

| Member | Description |
| --- | --- |
| `readonly tile?: number` | The meters that one repeat of the maps covers. The default is 8, as on a terrain. |
| `readonly roughness?: number` | The layer's roughness, from 0 to 1, which multiplies its roughness map. The default is 1. |
| `readonly normalStrength?: number` | How strongly the layer's normals tilt the light, from 0 to 2. The default is 1. |

## `GroundMaps`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

Interface `GroundMaps`.

Import from `@null3d/engine/ground`.

The ground's tiled maps, as `terrainMaps` packs them: two texture arrays with one layer for each layer of the ground.

| Member | Description |
| --- | --- |
| `readonly color: Texture` | The layers' colors in sRGB, with their heights in alpha. |
| `readonly surface?: Texture` | The layers' surfaces, in linear color: the normal's x in red and its y in green, the roughness in blue and the occlusion in alpha. Without it, the layers light as flat ground. |

## `groundPicture`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

```ts
function groundPicture({ textures }: Pick<SketchContext, 'textures'>, options: GroundPictureOptions): GroundPicture
```

Import from `@null3d/engine/ground`.

Makes a picture of the ground for objects that blend into it. It samples the ground once, so the ground must hold still. Only the maps carry detail; the picture says where they lie, how high the ground is and how it is tinted.

## `GroundPicture`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

Interface `GroundPicture`.

Import from `@null3d/engine/ground`.

A picture of the ground, for `groundedMaterial` and for materials of your own. `groundPicture` makes one.

| Member | Description |
| --- | --- |
| `readonly maps: GroundMaps` | The ground's maps, which the caller destroys. |
| `readonly layers: readonly GroundLayer[]` | How each layer reads the maps. |
| `readonly textures: { readonly groundHeights: Texture; readonly groundTints: Texture; }` | The picture's two textures, for the `textures` of a custom material. |
| `readonly uniforms: { readonly groundArea: readonly [number, number, number, number]; readonly groundBase: number; }` | Where the picture lies, for the `uniforms` of a custom material. |
| `destroy(): void` | Frees the picture's two textures. Destroy the materials that read them first. |

## `GroundPictureOptions`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

Interface `GroundPictureOptions`, which extends `GroundSource`.

Import from `@null3d/engine/ground`.

The options of `groundPicture`: the ground, and the square of it that the picture covers.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width and depth of the square that the picture covers, in meters. |
| `readonly center?: readonly [x: number, z: number]` | The middle of that square, as x and z. The default is the origin. |
| `readonly resolution?: number` | The samples along each side, from 2 up, with the outermost on the square's edges. The default is 256. |

## `GroundSource`

Source: [packages/engine/src/ground/picture.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/ground/picture.ts).

Interface `GroundSource`.

Import from `@null3d/engine/ground`.

What a picture is made from: the ground's height and layers at each place, and its maps. `terrain.ground()` gives one for a terrain.

| Member | Description |
| --- | --- |
| `readonly height: (x: number, z: number) => number` | The height of the ground at a point, in meters. |
| `readonly maps: GroundMaps` | The ground's tiled maps, which the objects wear at their foot. |
| `readonly layers: readonly GroundLayer[]` | How each layer reads the maps, from one to four, in the maps' order. |
| `readonly weights?: (x: number, z: number, out: number[]) => void` | The weight of each layer at a point, written into `out`. The default covers the ground with the first layer. |
| `readonly tint?: (x: number, z: number, out: number[]) => void` | What the ground multiplies its maps by at a point, written into `out`: a linear red, green and blue from 0 to 2, and a factor of the roughness from 0 to 1. `out` starts as 1, 1, 1, 1, which is the default. |
| `readonly wetness?: (x: number, z: number) => number` | How wet the ground is at a point, from 0 to 1. Water darkens the maps, and it gathers in their low texels first. The default is dry ground. |
