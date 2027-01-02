---
id: api/reference/water
title: "Water (@null3d/water): API reference"
generated: true
summary: "Every export of the Water (@null3d/water) API, from the engine's doc comments."
---

# Water (@null3d/water): API reference

> [Water (@null3d/water)](../water.md) explains these exports. The engine's doc comments make this page.

## `bakeShoreMap`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function bakeShoreMap(options: OceanShore, shape: ShoreShape = shoreShape(options)): ShoreMap
```

Import from `@null3d/water`.

The shore's travel time is zero on land and at the waterline, and least along the fastest water.

## `BedDepth`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type BedDepth = (x: number, z: number) => number;
```

Import from `@null3d/water`.

The depth of a bed at a point, in meters below the water's surface. A shape gives one where its bed does not follow the profile that the shape's width and depth describe.

## `createOcean`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

```ts
function createOcean(ctx: SketchContext, options: OceanOptions): Ocean
```

Import from `@null3d/water`.

Makes a sea of waves in a scene: the transform's passes, the material that reads them, and the reflection that mirrors the sky and the far shore. The sea's mesh follows the camera, and the surface moves its vertices and lights its slopes from the transform's heights.

## `createUnderwater`

Source: [packages/water/src/underwater.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/underwater.ts).

```ts
function createUnderwater({ post, time }: SketchContext, camera: PerspectiveCamera, water: Water, options: UnderwaterOptions = {}): Underwater
```

Import from `@null3d/water`.

Makes the view from under the water whose surface the `water` object draws, for `camera`. The waterline follows the same long waves as the surface, and the effect fades the light at the same current, so a camera that dips under the water sees the world through it.

## `createWater`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

```ts
function createWater(ctx: SketchContext, options: WaterOptions): Water
```

Import from `@null3d/water`.

Makes the water that a scene draws, and the reflection pass that mirrors the scene in it. The bodies come from one description: a river that follows a line, or a lake that fills an outline. The surface reads the copy of the opaque scene's depth, or the bed that the shapes describe, so its shores fade against the bed, and the reflection redraws as often as the quality preset affords.

## `createWaterfall`

Source: [packages/water/src/waterfall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/waterfall.ts).

```ts
function createWaterfall(ctx: SketchContext, options: WaterfallOptions): Promise<Waterfall>
```

Import from `@null3d/water`.

Makes a waterfall that falls from a river's lip: a sheet of water that curves over the lip and drops almost straight, glassy at the lip and white lower down, with spray at the lip, a cloud of mist that it bursts into lower down and a plume of mist at its foot.

Give it the lip, the way the water runs, the river's half width, its surface height and its current there, and the drop. End the river's own surface at the lip: the sheet starts a short way upstream, on the river's surface, and fades in over it.

## `createWaterState`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

```ts
function createWaterState(ctx: SketchContext, options: WaterStateOptions): WaterState
```

Import from `@null3d/water`.

Makes a state grid: a world-anchored field that holds ripples, wakes and foam between frames. The pass runs while a material or another reader shows `texture`.

## `FlowAt`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type FlowAt = (x: number, z: number) => WaterPoint;
```

Import from `@null3d/water`.

The current at a point, as a velocity in meters a second: its x and z components. A river gives one where its current does not follow its middle line.

## `FlowInto`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type FlowInto = (place: ArrayLike<number>, out: [x: number, z: number]) => void;
```

Import from `@null3d/water`.

The current at a point, written into `out`, with the point in a list that holds x at `PLACE_X` and z at `PLACE_Z`. A frame reads a shape's current through this form, so it passes no fraction as an argument and builds no tuple.

## `foamMap`

Source: [packages/water/src/foam.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/foam.ts).

```ts
function foamMap({ textures }: SketchContext, obstacles: readonly FoamObstacle[], options: FoamMapOptions): FoamMap
```

Import from `@null3d/water`.

Makes the map of the foam around `obstacles`, over the `origin` and `size` area that the water covers. The water samples it as its `foam` map, and the surface breaks it into flecks that drift downstream.

## `FoamMap`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

Interface `FoamMap`.

Import from `@null3d/water`.

A map of the foam around things that break the water's surface, such as stones.

| Member | Description |
| --- | --- |
| `texture: Texture` | The map. Its red channel holds how near each point lies to something that breaks the surface, from 1 at the thing's edge to 0 a little way off. |
| `solid?: boolean` | Whether the map says how far the foam turns into white water, from 0 to 1: its green channel for any water, and its blue channel only for water that a current moves. Without it the water reads only the red channel, so a gray picture works as a map. `foamMap` sets it unless every obstacle has a `solid` share of 0. |
| `origin: readonly [x: number, z: number]` | The world point that the map's first texel covers, as [x, z] in meters. |
| `size: readonly [x: number, z: number]` | The world size that the map covers, as [x, z] in meters. |

## `FoamMapOptions`

Source: [packages/water/src/foam.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/foam.ts).

Interface `FoamMapOptions`.

Import from `@null3d/water`.

Options of `foamMap`.

| Member | Description |
| --- | --- |
| `readonly origin: readonly [x: number, z: number]` | The world point that the map's first texel covers, as [x, z] in meters. |
| `readonly size: readonly [x: number, z: number]` | The world area that the map covers, as [x, z] in meters. |
| `readonly width?: number` | The map's texels along x. It is 1024 by default. |
| `readonly height?: number` | The map's texels along z. It is 224 by default. |
| `readonly reach?: number` | How far the foam reaches around an obstacle, in meters. It is 0.35 by default, and every obstacle that gives no reach of its own takes it. |
| `readonly trail?: number` | How far downstream, toward +x, the foam trails behind an obstacle, in meters. It is 1.6 by default, and 0 leaves a ring. |

## `FoamObstacle`

Source: [packages/water/src/foam.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/foam.ts).

Interface `FoamObstacle`.

Import from `@null3d/water`.

Something that breaks the water's surface: its middle and its radius at the surface.

| Member | Description |
| --- | --- |
| `readonly x: number` | The x of the obstacle's middle, in meters. |
| `readonly z: number` | The z of the obstacle's middle, in meters. |
| `readonly r: number` | The obstacle's radius at the water's surface, in meters. |
| `readonly reach?: number` | How far this obstacle's foam reaches from its edge, in meters, in place of the map's `reach`. It suits a scene whose parts of one water carry different foam, such as a creek whose arms break the surface by different amounts. |
| `readonly strength?: number` | How thick this obstacle's foam is, from 0 to 1. It is 1 by default, where flecks nearly cover the water at the obstacle's edge. A lower strength leaves only the strongest flecks, so clear water shows between them. |
| `readonly solid?: number` | How far this obstacle's foam turns into white water, from 0 to 1. At 0 the foam lies in flecks. A higher value draws strands along the current with torn edges, as where a stream breaks over a step in its bed. Without a value the foam follows the current: where the water runs, it is white water that opens downstream, less of it in a slow stream, and where it stands, it lies in flecks. |

## `LakeDepth`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type LakeDepth = number | ((x: number, z: number, fromShore: number) => number);
```

Import from `@null3d/water`.

The depth of a lake's bed, in meters below the surface: the deepest point, or a function of the point and its distance from the shore.

## `LakeShape`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

Interface `LakeShape`.

Import from `@null3d/water`.

A lake: the water that fills the area inside an outline.

| Member | Description |
| --- | --- |
| `kind: 'lake'` | The kind of water body. |
| `shore: readonly WaterPoint[]` | The shore's outline, as at least three points in order around the lake, in meters. |
| `depth?: LakeDepth` | The depth of the bed, in meters below the surface: the deepest point, or a function of the point and its distance from the shore. It is 2 by default. |
| `shoreWidth?: number` | How far from the shore the bed reaches the depth of a lake that gives one number, in meters, from 0.01. It is 2 by default. |
| `bed?: BedDepth` | The depth of the bed at any point, in meters, where it does not follow the shore and the shore width. The surface reads it as its bed when `createWater` is told `bed: 'shape'`. |
| `mesh?: MeshDetail` | The mesh's detail for this body, in place of the one that `createWater` gives. |

## `LipPoint`

Source: [packages/water/src/lip.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/lip.ts).

```ts
type LipPoint = readonly [across: number, out: number];
```

Import from `@null3d/water`.

One point of a lip's line: how far across the water it lies, to the right of the way the water runs from the lip's middle, and how far the lip stands out there past its straight line. Both are in meters, and a notch in the rock stands out by less than 0.

## `MAX_PUSHES`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

```ts
const MAX_PUSHES: 256
```

Import from `@null3d/water`.

The most pushes one frame can give the grid.

## `MeshDetail`

Source: [packages/water/src/mesh.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/mesh.ts).

Interface `MeshDetail`.

Import from `@null3d/water`.

How fine a mesh is: the meters along a river, the sections across it, and a lake's grid cell.

| Member | Description |
| --- | --- |
| `step?: number` | The most meters between two cross sections along a river. It is 2 by default. |
| `across?: number` | The sections across a river's width. It is 16 by default. |
| `cell?: number` | The meters between two lines of a lake's grid. It is 2 by default. |
| `reach?: number` | How far past a river's half width its mesh reaches, as a factor, from 1. It is 1.36 by default, which covers the band where the shore fades. A bed that the water reads itself ends the surface, so a sheet of exactly the half width takes 1. |

## `Ocean`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

Interface `Ocean`.

Import from `@null3d/water`.

The sea that `createOcean` made.

| Member | Description |
| --- | --- |
| `readonly level: number` | The height of the sea's surface, in meters. |
| `readonly bands: readonly OceanBand[]` | The bands of the sea, in the order that they sum. |
| `readonly state?: WaterState` | The state grid that the sea reads, when it has one. |
| `readonly shore?: OceanShoreState` | The shore that the sea baked, when it has one. |
| `readonly reflectionEvery: number` | The frames between two draws of the reflection now. |
| `update(): void` | Moves the sea's mesh about the camera, and draws the reflection in every frame while that camera moves or turns. While a page reads `heightAt`, it also works out one band's next heights ahead. Call once in each frame, after the camera moves and before the engine draws. For a camera under a parent, such as one on a boat, call it in `onLateUpdate`: in `onUpdate` it follows such a camera one frame behind. |
| `heightAt(x: number, z: number): number` | The height of the sea at a world place, in meters, as the bands sum at the sketch time. This thread transforms each band a few times a second and blends between, so a read in every frame costs little. It lies within one to two millimeters of the bands' exact sum. |
| `setShoreDrawn(on: boolean): void` | Draws the shore's breakers, surf and wash, or leaves them out and draws the plain sea for speed. The shore is on wherever the sea was given one, and the lowest quality tier leaves it out until the tier ends. This call changes the drawing only: `heightAt` still includes the shore wave. |
| `destroy(): void` | Removes the surface with its mesh, the transform's passes, the reflection and the material. |

## `OCEAN_BANDS`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

```ts
const OCEAN_BANDS: readonly OceanBand[]
```

Import from `@null3d/water`.

The bands that the sea holds when a page names none: a long swell, a wind sea and the chop on top.

## `OceanBand`

Source: [packages/water/src/spectrum.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/spectrum.ts).

Interface `OceanBand`.

Import from `@null3d/water`.

One band of the ocean: a tile of sea of its own, whose waves run at its own scale.

| Member | Description |
| --- | --- |
| `readonly tile: number` | The meters that one tile covers each way. |
| `readonly height: number` | The significant wave height of the band, in meters: about four times its own spread. |
| `readonly wind: number` | The wind's speed in meters a second. |
| `readonly direction: number` | The wind's heading in radians, where 0 blows toward +x and pi/2 toward +z. |
| `readonly seed: number` | The seed of the band's random waves, so the same seed draws the same sea. |

## `OceanBody`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

Interface `OceanBody`.

Import from `@null3d/water`.

The light that a sea's own water scatters back, for the `body` option of `createOcean`.

| Member | Description |
| --- | --- |
| `readonly color: readonly [number, number, number]` | The linear color of the deep water, each part from 0 to 1. Keep a little red in a deep blue: the default tone curve cuts a color with almost none, which draws a line along one depth. |
| `readonly distance?: number` | The meters of depth at which about two thirds of the bed is hidden, above 0. The default is 12. |

## `OceanMaterialOptions`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

```ts
type OceanMaterialOptions = { wireframe?: boolean | undefined; transmission?: number | undefined; castsStill?: boolean | undefined; swayDistance?: number | undefined; discards?: boolean | undefined; flatShading?: boolean | undefined; lightMapDirection?: Texture | undefined; contactShadows?: boolean | undefined; metalness?: number | undefined; roughness?: number | undefined; wetness?: StandardWetness | undefined; emissive?: ColorInput | undefined; emissiveIntensity?: number | undefined; normalScale?: readonly [number, number] | undefined; bumpScale?: number | undefined; displacementScale?: number | undefined; displacementBias?: number | undefined; aoMapIntensity?: number | undefined; aoMapDirectIntensity?: number | undefined; lightMapIntensity?: number | undefined; lightMapMinRadiance?: number | undefined; lightMapOffset?: readonly [number, number] | undefined; lightMapRepeat?: readonly [number, number] | undefined; lightMapDecode?: 'srgb' | 'rgbm' | undefined; ior?: number | undefined; specularIntensity?: number | undefined; specularColor?: ColorInput | undefined; envIntensity?: number | undefined; probeReflections?: boolean | undefined; environmentDiffuse?: boolean | undefined; uvTransform?: UvTransform | undefined; mapUvTransforms?: Partial<Record<'lightMap' | 'transmissionMap' | 'thicknessMap' | 'map' | 'metalnessRoughnessMap' | 'normalMap' | 'bumpMap' | 'displacementMap' | 'aoMap' | 'emissiveMap' | 'specularIntensityMap' | 'specularColorMap' | 'diffuseTransmissionMap' | 'diffuseTransmissionColorMap' | 'clearcoatMap' | 'clearcoatRoughnessMap' | 'clearcoatNormalMap' | 'sheenColorMap' | 'sheenRoughnessMap' | 'iridescenceMap' | 'iridescenceThicknessMap' | 'anisotropyMap', UvTransform>> | undefined; thickness?: number | undefined; attenuationColor?: ColorInput | undefined; attenuationDistance?: number | undefined; dispersion?: number | undefined; diffuseTransmission?: number | undefined; diffuseTransmissionColor?: ColorInput | undefined; shadowTransmission?: ColorInput | undefined; subsurfaceRadius?: number | undefined; subsurfaceColor?: ColorInput | undefined; clearcoat?: number | undefined; clearcoatRoughness?: number | undefined; clearcoatNormalScale?: readonly [number, number] | undefined; sheenColor?: ColorInput | undefined; sheenRoughness?: number | undefined; iridescence?: number | undefined; iridescenceIor?: number | undefined; iridescenceThicknessRange?: readonly [number, number] | undefined; anisotropy?: number | undefined; anisotropyRotation?: number | undefined; hexTiling?: boolean | HexTiling | undefined; color?: ColorInput | undefined; opacity?: number | undefined; alphaCutoff?: number | undefined; doubleSided?: boolean | undefined; shadowSide?: ShadowSide | undefined; vertexColors?: boolean | undefined; fog?: boolean | undefined; toneMapped?: boolean | undefined; alphaMode?: AlphaMode | undefined; alphaToCoverage?: boolean | 'centered' | 'three' | undefined; forceSinglePass?: boolean | undefined; blending?: Blending | undefined; depthWrite?: boolean | undefined; depthTest?: boolean | undefined; colorWrite?: boolean | undefined; depthBias?: DepthBias | undefined; name?: string | undefined; };
```

Import from `@null3d/water`.

The standard material values that the ocean's surface takes.

## `OceanOptions`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

Interface `OceanOptions`.

Import from `@null3d/water`.

Options of `createOcean`.

| Member | Description |
| --- | --- |
| `readonly camera: Camera` | The camera that the sea's mesh follows. It stays about the camera in every frame. |
| `readonly level?: number` | The height of the sea's surface, in meters. It is 0 by default. |
| `readonly bands?: readonly OceanBand[]` | The bands of the sea, from two to three, each with the meters of its tile, its significant wave height, and the wind that shapes it. The default bands are a long swell, a wind sea and chop. |
| `readonly reach?: number` | How far past the camera the mesh reaches, in meters. It is 3000 by default. |
| `readonly horizon?: number` | How far past the camera the mesh's last ring of cells runs, in meters, so that the sea meets a far horizon while its other cells stay small within `reach`. It ends at `reach` by default. |
| `readonly segments?: number` | The mesh's segments each way. It is 256 by default. |
| `readonly foam?: number` | The height at which foam breaks on a crest, in meters. It is 1.1 by default. |
| `readonly softness?: number` | The meters of the gap to the bed over which the water fades at a shore. It is 0.12 by default. |
| `readonly body?: OceanBody` | The color that the water itself scatters back, which takes over from the bed as the water deepens, so a bay runs from its sand through clear shallows to the deep without an edge. The scene's lights light it, so it darkens at night. The bed shows through the material's `color`, whose default is dark: give a white one for clear shallows. By default the water has no body and only filters what lies under it. |
| `readonly reflectionEvery?: Partial<Record<QualityPreset, number>>` | The frames between two draws of the reflection at each preset, which replaces the add-on's own cadence for the presets that it names. It counts while the camera stands still: a moving one draws the reflection in every frame. |
| `readonly reflectionFollowsBudget?: boolean` | False keeps the frame-budget governor from raising the frames between two draws of the reflection. Between draws the sea shows the reflection of an older camera, so on a moving camera a raised count reads as a reflection that lags behind what it mirrors. The default, true, lets the governor trade that for time. |
| `readonly layers?: number` | The layers that the reflection pass draws, as a 32-bit mask. It is the camera's by default. |
| `readonly reflectionScale?: 1 \| 0.5 \| 0.25` | The reflection's size as a share of the render size each way: 1, 0.5 or 0.25. By default it follows the quality preset's `reflectionScale`. |
| `readonly material?: OceanMaterialOptions` | The standard material values, such as the water's tint and its thickness. |
| `readonly state?: WaterState \| WaterStateOptions` | A state grid that keeps short ripples, wakes and drifting foam between frames. Give its options to make one for this sea, or a grid that `createWaterState` made to share it. Without a grid the sea has none and pays nothing. |
| `readonly shore?: OceanShore` | A shore that breaks the swell into surf and leaves a wash on the sand. The sea bakes a map of the shore's depth and travel time from the options' ground once at setup, and draws its breakers and the wet line over the ocean's own surface. The sea registers a `shore` feature: its `shoreMesh` setting gives the aim for the meters between surf and wash mesh vertices, from 3.2 on Low to 1.2 on Ultra, and the frame-budget governor doubles it up to 9.6. Call `setShoreDrawn(false)` to leave the shore out for speed; the lowest quality tier does so until it ends. Without a shore the sea draws none of this and runs no shore code. |

## `OceanShore`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

Interface `OceanShore`.

Import from `@null3d/water`.

A shore for `createOcean`: the box of its baked map, the ground's depth, and the shape of its breakers and wash.

| Member | Description |
| --- | --- |
| `readonly origin: readonly [x: number, z: number]` | The world point that the map's first corner covers, as [x, z] in meters. |
| `readonly size: readonly [x: number, z: number]` | The world size that the map covers, as [x, z] in meters. |
| `readonly width?: number` | The map's texels along x. It is 256 by default. |
| `readonly height?: number` | The map's texels along z. It is 256 by default. |
| `readonly depthAt: (x: number, z: number) => number` | The depth of the water at a point, in meters: positive under the surface, zero or negative on dry land. The map is baked from it once at setup, and the meshes of the surf and the wash take their heights from it. |
| `readonly period?: number` | The seconds between two breakers. It is 9 by default. |
| `readonly breakHeight?: number` | The height that a breaker reaches at its break, in meters. It is 0.9 by default. |
| `readonly breakDepth?: number` | The depth at which the swell starts to break, in meters. It is 3 by default. |
| `readonly runUp?: number` | The meters above the waterline that the swash runs up the sand. It is 1.2 by default. |
| `readonly dryTime?: number` | The seconds over which the wet film dries. It is 12 by default. |

## `OceanShoreState`

Source: [packages/water/src/ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts).

Interface `OceanShoreState`.

Import from `@null3d/water`.

The shore that a sea baked, as its options gave it.

| Member | Description |
| --- | --- |
| `readonly map: ShoreMap` | The baked map of depth and travel time. |
| `readonly shape: ShoreShape` | The shape of its breakers and wash. |

## `RiverDepth`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type RiverDepth = number | readonly number[] | ((x: number, z: number, along: number) => number);
```

Import from `@null3d/water`.

The depth of a river's bed under its middle line, in meters below the surface: one number for the whole river, one number for each point of the middle line, or a function of the point and the distance along the river from its first point.

## `RiverShape`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

Interface `RiverShape`.

Import from `@null3d/water`.

A river: the water that follows a line, with a width and a depth along it.

| Member | Description |
| --- | --- |
| `kind: 'river'` | The kind of water body. |
| `middle: readonly WaterPoint[]` | Points along the river's middle, from its source to its mouth, in meters: at least two. The water runs in the direction that the points give. |
| `halfWidth: number \| readonly number[]` | The half width at each point of the middle line, in meters, from 0.01: one number for the whole river, or one for each point. The bed rises to the surface a third of the half width beyond the edge that it gives. |
| `depth?: RiverDepth` | The depth of the bed under the middle line, in meters. It is 1 by default. |
| `speed?: number` | How fast the current runs downstream, in meters a second. The ripples and the caustics drift with it. It is 0.35 by default, and 0 stills the water. A `current` function replaces it. |
| `current?: FlowAt` | The current at any point, as a velocity in meters a second, where it does not follow the middle line. The surface carries its waves, its foam and its caustics with it. A frame that reads the current every frame gives `currentInto` instead, which passes no fraction. |
| `currentInto?: FlowInto` | The current at any point, written into `out` from a point in a list. It takes the place of `current` for a frame's path: the call passes no fraction as an argument and builds no tuple. |
| `bed?: BedDepth` | The depth of the bed at any point, in meters, where it does not follow the shape's width and depth. The surface reads it as its bed when `createWater` is told `bed: 'shape'`. |
| `mesh?: MeshDetail` | The mesh's detail for this body, in place of the one that `createWater` gives. |
| `lips?: { start?: WaterLip; end?: WaterLip; }` | The lips where the river falls over an edge, at the first point of its middle line, at the last, or at both. The surface ends on each lip's line. Give `createWaterfall` the same lip, and the fall takes the water over on that line. |

## `shoreBreakAt`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreBreakAt(map: ShoreMap, x: number, z: number, time: number, shape: ShoreShape): number
```

Import from `@null3d/water`.

The share of white water that a shore breaker leaves at a point, the shader's own formula.

## `shoreEdge`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreEdge(x: number, z: number, map: ShoreMap): number
```

Import from `@null3d/water`.

The fade of the shore's own work over the map's border, so a box's edge never shows.

## `ShoreMap`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

Interface `ShoreMap`.

Import from `@null3d/water`.

The shore map, baked once.

| Member | Description |
| --- | --- |
| `readonly origin: readonly [x: number, z: number]` | The world point that the map's first corner covers, as [x, z] in meters. |
| `readonly size: readonly [x: number, z: number]` | The world size that the map covers, as [x, z] in meters. |
| `readonly width: number` | The map's texels along x. |
| `readonly height: number` | The map's texels along z. |
| `readonly cell: readonly [x: number, z: number]` | The meters that one texel covers, as [x, z]. |
| `readonly data: Float32Array` | The map's texture data: four numbers a texel, with the depth in the first, the travel time from the waterline in the second, and zeros in the other two, which the texture format requires. |

## `shoreShape`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreShape(options: OceanShore): ShoreShape
```

Import from `@null3d/water`.

The shape of a shore's waves from its options, refused when a number cannot make a wave.

## `ShoreShape`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

Interface `ShoreShape`.

Import from `@null3d/water`.

The shape of a shore's waves, as the options give it, filled with the defaults.

| Member | Description |
| --- | --- |
| `readonly period: number` | The seconds between two breakers. |
| `readonly breakHeight: number` | The height that a breaker reaches at its break, in meters. |
| `readonly breakDepth: number` | The depth at which the swell starts to break, in meters. |
| `readonly runUp: number` | The meters above the waterline that the swash runs up the sand. |
| `readonly dryTime: number` | The seconds over which the wet film dries. |

## `shoreTurn`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreTurn(x: number, z: number, tau: number, time: number, period: number): number
```

Import from `@null3d/water`.

The turn of a shore breaker at a world point, in radians, the shader's own clock.

## `shoreWaveAt`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreWaveAt(map: ShoreMap, x: number, z: number, time: number, shape: ShoreShape): number
```

Import from `@null3d/water`.

The height in meters that the shore swell adds at a point, the shader's own formula.

## `shoreWobble`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function shoreWobble(x: number, z: number): number
```

Import from `@null3d/water`.

The wobble that makes breakers arrive at different times along the shore, in radians.

## `surfMesh`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function surfMesh(map: ShoreMap, shape: ShoreShape, cell = SURF_CELL): MeshArrays
```

Import from `@null3d/water`.

The mesh of the surf band, in the world's own x and z at y 0: the shore map's cells that reach from just below the waterline out to the far side of the break. The ocean's shader moves its vertices by the shore wave. `cell` is the aim for the meters between vertices, 1.6 by default, rounded to the nearest whole number of map texels and never below one.

## `Underwater`

Source: [packages/water/src/underwater.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/underwater.ts).

Interface `Underwater`.

Import from `@null3d/water`.

The view from under the water, which the scene drives in each frame.

| Member | Description |
| --- | --- |
| `update(air: readonly [red: number, green: number, blue: number], caustics: readonly [red: number, green: number, blue: number]): void` | Turns the effect on while the camera is under the water's surface at the sketch's time, and fits it to the frame's light. A camera that no body of water covers stands in air at any height. For a camera under a parent, such as one on a boat, call it in `onLateUpdate`, after the boat moves in `onUpdate`. In `onUpdate` it follows such a camera one frame behind, and the waterline then stands beside the surface that the frame draws. The parent takes a scale of 1. |
| `destroy(): void` | Removes the effect, if it draws. |

## `UnderwaterOptions`

Source: [packages/water/src/underwater.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/underwater.ts).

Interface `UnderwaterOptions`.

Import from `@null3d/water`.

Options of `createUnderwater`.

| Member | Description |
| --- | --- |
| `readonly density?: number` | How much of the light the water swallows for each meter along the view. It is 0.07. |
| `readonly color?: readonly [red: number, green: number, blue: number]` | The water's own color, as a share of the air's color at the horizon in each channel. It is `[0.22, 0.42, 0.4]`, the green of clear water. |
| `readonly absorption?: readonly [red: number, green: number, blue: number]` | How fast the water swallows red, green and blue, as factors of `density`. It is `[1, 1, 1]`. Real water swallows red first, so far things turn blue green: `[2, 0.8, 0.7]`. |
| `readonly mirror?: number` | How strongly the surface's underside mirrors the bed, from 0 to 1. Light leaves the water only through a round window overhead, and a flatter view meets a mirror. It is 0, which shows the world above at every angle. The mirror shows only what the picture itself shows, and it fades into the water's color about 20 m from the surface and 40 m from the camera. |
| `readonly bedCaustics?: number` | The share of the caustics that the effect lays over the bed. It is 1. Give 0 for a bed whose own material draws them. |
| `readonly ready?: number` | How near above the surface the camera comes before the effect is added. It is 0.6 m. |
| `readonly release?: number` | How far above the surface the camera goes before the effect is removed. It is 1 m. |

## `washEnvelope`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function washEnvelope(x: number, z: number, time: number, shape: ShoreShape): number
```

Import from `@null3d/water`.

The farthest height above the waterline that is still wet, in meters: the decaying reach of each recent swash at its peak, the newest of them at its full height and the older ones less by the drying since. The wash shader works out the same sum over the eight most recent peaks. An older peak can matter only when the dry time is beyond about 28 periods, where the wet line stops widening with a longer dry time.

## `washMesh`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function washMesh(map: ShoreMap, shape: ShoreShape, cell = SURF_CELL): MeshArrays
```

Import from `@null3d/water`.

The mesh of the wash on the sand, on the ground from under the waterline up past the run-up. `cell` is the aim for the meters between vertices, as `surfMesh` takes it.

## `washNow`

Source: [packages/water/src/shore.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shore.ts).

```ts
function washNow(x: number, z: number, time: number, shape: ShoreShape): number
```

Import from `@null3d/water`.

The meters that the swash runs up the sand now: the current reach.

## `Water`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

Interface `Water`.

Import from `@null3d/water`.

Water that `createWater` made.

| Member | Description |
| --- | --- |
| `readonly level: number` | The height of the water's surface, in meters. |
| `readonly waveAmplitude: number` | The height of the long waves and of the wind's lift, as a factor of their base height. |
| `readonly ripple: number` | The height of the ripples, as a factor of their base height. It scales the long waves too, so something that floats works out the surface from it, `waveAmplitude` and the current. |
| `readonly windLift: number` | How far the wind lifts the surface, in meters for each meter a second of the air. It is 0 for water that takes no wind. |
| `readonly bodies: readonly WaterBody[]` | The bodies of water that the surface draws, in the order that the shapes give. |
| `readonly state?: WaterState` | The state grid that the surface reads, when it has one. |
| `readonly reflectionEvery: number` | The frames between two draws of the reflection now. |
| `update(): void` | Keeps the sketch's frame loop, as every sketch calls it. The reflection pass carries its own cadence, so this call changes nothing. |
| `surfaceHeight(x: number, z: number, t: number): number` | The height of the water's surface at a point and a sketch time, in meters, as its long waves and the wind move it. It uses the current of the body that the point lies over. Where two bodies meet, it follows the surface there, which lies flat and mixes the river's waves into the lake's. |
| `sampleAt(place: ArrayLike<number>, out: Float64Array): void` | The surface's height and the current at a point and a sketch time, in one call for a frame's view. `place` holds x, z and the time; `out` takes the height, then the current's x and z. An `out` of six also takes what a view needs to work out the surface near the point: the height factor of the long waves there, then the height and the phase of the wave that the wind lifts. An `out` of seven ends with 1 where a body of water covers the point, and 0 where none does. The lists carry the fractions, so a call that the browser does not inline boxes none. |
| `currentAt(x: number, z: number, out: [x: number, z: number]): void` | The current of the body that a point lies over, as a velocity in meters a second, written into `out`. It is zero for still water and outside every body. Where a river runs into a lake, the lake owns the water inside its shore. |
| `setCaustics(light: readonly [x: number, y: number, z: number]): void` | Sets the light that the ripples focus on the bed, as a linear color. |
| `setRain(amount: number): void` | Sets how hard rain falls on the surface, from 0 for none to 1 for a downpour. |
| `destroy(): void` | Removes the surface with its mesh, its reflection pass and its material. |

## `waterBody`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
function waterBody(shape: WaterShape): WaterBody
```

Import from `@null3d/water`.

Resolves a shape into the water body that the add-on draws: its bounds, the depth of its bed at a point, and the current there.

## `WaterBody`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

Interface `WaterBody`.

Import from `@null3d/water`.

A water body that a shape resolved to: its bounds, the depth of its bed at a point and the current there. The add-on builds its surface from this, and a scene reads it to place what floats.

| Member | Description |
| --- | --- |
| `readonly kind: 'river' \| 'lake'` | The kind of water body that the shape describes. |
| `readonly minX: number` | The least x that the water reaches, in meters. |
| `readonly maxX: number` | The greatest x that the water reaches, in meters. |
| `readonly minZ: number` | The least z that the water reaches, in meters. |
| `readonly maxZ: number` | The greatest z that the water reaches, in meters. |
| `depthAt(x: number, z: number): number` | The depth of the bed below the water's surface at a point, in meters, and 0 outside the water. |
| `contains(x: number, z: number): boolean` | True when the point lies over the water, where its depth is above 0. |
| `currentAt(x: number, z: number, out: [x: number, z: number]): void` | The current at a point, as a velocity in meters a second, written into `out`. It is zero for still water. A river carries its current along its middle line, or along the `current` function that it gives. |

## `Waterfall`

Source: [packages/water/src/waterfall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/waterfall.ts).

Interface `Waterfall`.

Import from `@null3d/water`.

A waterfall that `createWaterfall` made.

| Member | Description |
| --- | --- |
| `readonly fallTime: number` | The seconds that the water takes to fall from the lip to the foot. |
| `update(): void` | Steps the spray and the mist by the frame's time. Call it once in each frame, in `onLateUpdate`, after the wind's field steps, as a particle system's `update` is called. |
| `setLight(color: readonly [red: number, green: number, blue: number]): void` | Sets the air's light on the spray and the mist, as a linear color. Particles are not lit, so a scene gives them its light in each mood. The sheet takes the scene's own light, and its white water gives back a share of this one too, as the mist round it does. |
| `setSpray(amount: number): void` | Sets the spray and the mist, as a factor of the fall's own, from 0 to 3. A storm raises it. |
| `destroy(): void` | Removes the sheet with its mesh, its material and its particles. |

## `WaterfallMaterialOptions`

Source: [packages/water/src/waterfall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/waterfall.ts).

```ts
type WaterfallMaterialOptions = { wireframe?: boolean | undefined; transmission?: number | undefined; castsStill?: boolean | undefined; swayDistance?: number | undefined; discards?: boolean | undefined; flatShading?: boolean | undefined; lightMapDirection?: Texture | undefined; contactShadows?: boolean | undefined; metalness?: number | undefined; roughness?: number | undefined; wetness?: StandardWetness | undefined; emissive?: ColorInput | undefined; emissiveIntensity?: number | undefined; normalScale?: readonly [number, number] | undefined; bumpScale?: number | undefined; displacementScale?: number | undefined; displacementBias?: number | undefined; aoMapIntensity?: number | undefined; aoMapDirectIntensity?: number | undefined; lightMapIntensity?: number | undefined; lightMapMinRadiance?: number | undefined; lightMapOffset?: readonly [number, number] | undefined; lightMapRepeat?: readonly [number, number] | undefined; lightMapDecode?: 'srgb' | 'rgbm' | undefined; ior?: number | undefined; specularIntensity?: number | undefined; specularColor?: ColorInput | undefined; envIntensity?: number | undefined; probeReflections?: boolean | undefined; environmentDiffuse?: boolean | undefined; uvTransform?: UvTransform | undefined; mapUvTransforms?: Partial<Record<'lightMap' | 'transmissionMap' | 'thicknessMap' | 'map' | 'metalnessRoughnessMap' | 'normalMap' | 'bumpMap' | 'displacementMap' | 'aoMap' | 'emissiveMap' | 'specularIntensityMap' | 'specularColorMap' | 'diffuseTransmissionMap' | 'diffuseTransmissionColorMap' | 'clearcoatMap' | 'clearcoatRoughnessMap' | 'clearcoatNormalMap' | 'sheenColorMap' | 'sheenRoughnessMap' | 'iridescenceMap' | 'iridescenceThicknessMap' | 'anisotropyMap', UvTransform>> | undefined; thickness?: number | undefined; attenuationColor?: ColorInput | undefined; attenuationDistance?: number | undefined; dispersion?: number | undefined; diffuseTransmission?: number | undefined; diffuseTransmissionColor?: ColorInput | undefined; shadowTransmission?: ColorInput | undefined; subsurfaceRadius?: number | undefined; subsurfaceColor?: ColorInput | undefined; clearcoat?: number | undefined; clearcoatRoughness?: number | undefined; clearcoatNormalScale?: readonly [number, number] | undefined; sheenColor?: ColorInput | undefined; sheenRoughness?: number | undefined; iridescence?: number | undefined; iridescenceIor?: number | undefined; iridescenceThicknessRange?: readonly [number, number] | undefined; anisotropy?: number | undefined; anisotropyRotation?: number | undefined; hexTiling?: boolean | HexTiling | undefined; color?: ColorInput | undefined; opacity?: number | undefined; alphaCutoff?: number | undefined; doubleSided?: boolean | undefined; shadowSide?: ShadowSide | undefined; vertexColors?: boolean | undefined; fog?: boolean | undefined; toneMapped?: boolean | undefined; alphaMode?: AlphaMode | undefined; alphaToCoverage?: boolean | 'centered' | 'three' | undefined; forceSinglePass?: boolean | undefined; blending?: Blending | undefined; depthWrite?: boolean | undefined; depthTest?: boolean | undefined; colorWrite?: boolean | undefined; depthBias?: DepthBias | undefined; name?: string | undefined; };
```

Import from `@null3d/water`.

The standard material values that a waterfall's sheet takes, such as the color of its white water.

## `WaterfallMesh`

Source: [packages/water/src/fall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/fall.ts).

Interface `WaterfallMesh`.

Import from `@null3d/water`.

How fine a waterfall's mesh is.

| Member | Description |
| --- | --- |
| `across?: number` | The sections round the column. It is 24 by default. |
| `down?: number` | The rows from the lip to the foot of the fall. It is 40 by default. |

## `WaterfallOptions`

Source: [packages/water/src/waterfall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/waterfall.ts).

Interface `WaterfallOptions`, which extends `WaterLip`.

Import from `@null3d/water`.

Options of `createWaterfall`.

| Member | Description |
| --- | --- |
| `readonly halfWidth: number` | Half the river's width at the lip, in meters. |
| `readonly level?: number` | The height of the water's surface at the lip, in meters. It is 0 by default. |
| `readonly speed?: number` | The current's speed at the lip, in meters a second. It sets how far the water leaps out from the lip's line: at 1.2 m/s the back of the column is 0.6 m out 2 m down and 1.3 m out 13 m down. A wall below the lip that leans out further than that meets the water, and the column fades where it nears the rock. A river runs faster as it nears a brink, so give the speed at the lip itself. It is 1.2 by default. |
| `readonly drop: number` | How far the fall drops below the lip, in meters. A gathered stream thins into mist from about the middle of the drop, and a wide sheet over its last third, so neither lands. |
| `readonly spread?: number` | How far each side of the sheet widens for each meter that the water falls, once it has fallen a few meters: it spreads little at first, and opens into a veil lower down. It is 0.3 by default. |
| `readonly narrow?: number` | The share of the lip's width that the water draws in over its first meters, from 0 to below 1. It is 0.75 by default, so the water gathers into a stream. Near 0 it falls as a sheet as wide as the lip. |
| `readonly apron?: number` | How far upstream of the lip the fall's sheet lies on the river's surface, in meters. Its clear water thickens from nothing at about 0.7 of that way to its own color at the edge. A long one hides the river's bed before the edge. It is 0.4 by default. |
| `readonly fadeBelow?: number` | The world height of a cloud sea, a fog bank or a mist that the fall drops into, in meters. A cloud that draws before the fall does not hide it, so below this height the fall vanishes itself over `fadeDepth`, each clump at its own depth. The water then breaks up and bursts into mist over the part of the drop above the cloud. By default it never vanishes. |
| `readonly fadeDepth?: number` | The meters below `fadeBelow` over which the fall vanishes. It is 2.5 by default. A larger depth lets a tall fall melt slowly into the mist that climbs round its foot. |
| `readonly clearColor?: readonly [number, number, number]` | The color of the clear water that bends over the edge, before it turns white, as linear red, green and blue. It is a dark gray green by default. Give it the color of the river above, so the river runs over the edge with no line between the two. |
| `readonly clearDepth?: number` | How far down the water stays clear, in meters: over this depth it turns white. It is 0.7 by default. A sheet parts into strands that turn white at heights of their own, from just under the edge to about twice this depth. |
| `readonly stones?: readonly (readonly [across: number, halfWidth: number])[]` | The stones that stand on the edge and part the water, up to 4: each one's place across the water from the lip's middle, to the water's right, and its half width, both in meters. Below each one the fall has a notch between white threads, which each end at a depth of their own. It has none by default. |
| `readonly spray?: number` | The spray and the mist, as a factor of the fall's own, from 0 to 3. It is 1 by default. At 0 the fall makes no particles, neither the particles add-on nor the engine's particle code loads, and `setSpray` has nothing to raise. |
| `readonly mist?: number` | The mist round the fall's foot and the plume that rises from it, as a factor of the fall's own, from 0 to 3, which `spray` scales too. It is 1 by default. At 0 the fall makes neither, for a scene whose own cloud draws the mist at the fall's foot: puffs lit apart from that cloud would draw a gray patch over it. |
| `readonly layers?: number` | The layers that the sheet and its spray draw on, as a 32-bit mask. It is layer 0 by default. Leave out the layers that a water's reflection draws when the fall lies past the water's edge. |
| `readonly wind?: ParticleWindField` | A field of air that carries the mist, such as the wind add-on's field. |
| `readonly material?: WaterfallMaterialOptions` | The sheet's standard material values, such as the color of its white water. |
| `readonly mesh?: WaterfallMesh` | How fine the sheet's mesh is. |

## `WaterLip`

Source: [packages/water/src/lip.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/lip.ts).

Interface `WaterLip`.

Import from `@null3d/water`.

A lip where a river ends and a fall starts. Give the same object to the river's `lips` and to `createWaterfall`, so the river ends where the fall begins.

| Member | Description |
| --- | --- |
| `readonly lip: WaterPoint` | The middle of the lip, where the river's surface ends and the water falls, as [x, z] in meters. |
| `readonly direction: WaterPoint` | The way the water runs over the lip, as [x, z]. Its length does not matter. |
| `readonly lipForm?: readonly LipPoint[]` | The lip's line, as points in order across the water, joined by straight lines. The first and the last value hold on past the ends. The lip is one straight line by default. |

## `WaterMaterialOptions`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

```ts
type WaterMaterialOptions = { wireframe?: boolean | undefined; transmission?: number | undefined; castsStill?: boolean | undefined; swayDistance?: number | undefined; discards?: boolean | undefined; flatShading?: boolean | undefined; lightMapDirection?: Texture | undefined; contactShadows?: boolean | undefined; metalness?: number | undefined; roughness?: number | undefined; wetness?: StandardWetness | undefined; emissive?: ColorInput | undefined; emissiveIntensity?: number | undefined; normalScale?: readonly [number, number] | undefined; bumpScale?: number | undefined; displacementScale?: number | undefined; displacementBias?: number | undefined; aoMapIntensity?: number | undefined; aoMapDirectIntensity?: number | undefined; lightMapIntensity?: number | undefined; lightMapMinRadiance?: number | undefined; lightMapOffset?: readonly [number, number] | undefined; lightMapRepeat?: readonly [number, number] | undefined; lightMapDecode?: 'srgb' | 'rgbm' | undefined; ior?: number | undefined; specularIntensity?: number | undefined; specularColor?: ColorInput | undefined; envIntensity?: number | undefined; probeReflections?: boolean | undefined; environmentDiffuse?: boolean | undefined; uvTransform?: UvTransform | undefined; mapUvTransforms?: Partial<Record<'lightMap' | 'transmissionMap' | 'thicknessMap' | 'map' | 'metalnessRoughnessMap' | 'normalMap' | 'bumpMap' | 'displacementMap' | 'aoMap' | 'emissiveMap' | 'specularIntensityMap' | 'specularColorMap' | 'diffuseTransmissionMap' | 'diffuseTransmissionColorMap' | 'clearcoatMap' | 'clearcoatRoughnessMap' | 'clearcoatNormalMap' | 'sheenColorMap' | 'sheenRoughnessMap' | 'iridescenceMap' | 'iridescenceThicknessMap' | 'anisotropyMap', UvTransform>> | undefined; thickness?: number | undefined; attenuationColor?: ColorInput | undefined; attenuationDistance?: number | undefined; dispersion?: number | undefined; diffuseTransmission?: number | undefined; diffuseTransmissionColor?: ColorInput | undefined; shadowTransmission?: ColorInput | undefined; subsurfaceRadius?: number | undefined; subsurfaceColor?: ColorInput | undefined; clearcoat?: number | undefined; clearcoatRoughness?: number | undefined; clearcoatNormalScale?: readonly [number, number] | undefined; sheenColor?: ColorInput | undefined; sheenRoughness?: number | undefined; iridescence?: number | undefined; iridescenceIor?: number | undefined; iridescenceThicknessRange?: readonly [number, number] | undefined; anisotropy?: number | undefined; anisotropyRotation?: number | undefined; hexTiling?: boolean | HexTiling | undefined; color?: ColorInput | undefined; opacity?: number | undefined; alphaCutoff?: number | undefined; doubleSided?: boolean | undefined; shadowSide?: ShadowSide | undefined; vertexColors?: boolean | undefined; fog?: boolean | undefined; toneMapped?: boolean | undefined; alphaMode?: AlphaMode | undefined; alphaToCoverage?: boolean | 'centered' | 'three' | undefined; forceSinglePass?: boolean | undefined; blending?: Blending | undefined; depthWrite?: boolean | undefined; depthTest?: boolean | undefined; colorWrite?: boolean | undefined; depthBias?: DepthBias | undefined; name?: string | undefined; };
```

Import from `@null3d/water`.

The standard material values that the water's surface takes. The surface works two of them out for each pixel, so a value that a call gives for them does not apply: the volume's thickness, which is the depth of the bed under the surface there, and the transmission, which falls away where the foam covers the water.

Give `attenuationColor` and `attenuationDistance` to tint the water: the bed's light keeps the share that the attenuation leaves over the bed's depth, so a shallow, clear creek needs a pale color over a distance far above its own depth, and a short distance with a dark color turns it into an opaque slab that hides the bed.

## `WaterOptions`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

Interface `WaterOptions`.

Import from `@null3d/water`.

Options of `createWater`.

| Member | Description |
| --- | --- |
| `readonly shapes: WaterShape \| readonly WaterShape[]` | The water's body or bodies: a river, a lake, or several of them that share one surface material and one reflection. |
| `readonly level?: number` | The height of the water's surface, in meters. It is 0 by default. |
| `readonly foam?: FoamMap` | A map of foam around the things that break the surface. Without one the water foams only where it thins at a shore. |
| `readonly foamOpacity?: number` | How much of the water a full fleck of foam or white water covers, from 0 to 1. It is 1 by default, which draws both thick. A lower value draws the thin foam of a calm stream: the bed shows through it, and close up it breaks into lace. |
| `readonly ripple?: number` | The water's ripples, as a factor of their base height, from 0. It is 1 by default. |
| `readonly waveAmplitude?: number` | The height of the long waves and of the wind's lift, as a factor of their base height, from 0. It is 1 by default. The fine ripples keep the strength that `ripple` gives them, so a small value gives a nearly flat surface that still ripples. |
| `readonly softness?: number` | The meters of the gap to the bed over which the water fades at a shore. It is 0.12 by default. |
| `readonly windRipple?: number` | The slope that the wind raises in short crests of its own, from 0 to 3.99, at a feature of a few tenths of a meter. It is 0 by default: the water's waves then run with their clocks alone. A surface that asks for it moves with the field's air as the scene's trees do, which suits a body small enough that a long swell would read as one flat tilt. |
| `readonly colorAlongView?: number` | The share of the water's color at a low view, from 0 to 1, that reads the whole way the view runs through the water, as a wide sea's does: a low view then shows no sharp outline of the bed in the distance. A view from above keeps the depth. At 0, the default, it reads the depth at every view. |
| `readonly reflectionEvery?: Partial<Record<QualityPreset, number>>` | The frames between two draws of the reflection at each preset, which replaces the add-on's own cadence for the presets that it names. The frame-budget governor may still double it while frames take too long. It is 2 on Low and Medium and 1 on High and Ultra. It counts while the `camera` stands still: a moving one draws the reflection in every frame. |
| `readonly reflectionFollowsBudget?: boolean` | False keeps the frame-budget governor from raising the frames between two draws of the reflection. Between draws the water shows the reflection of an older camera, so on a moving camera a raised count reads as a reflection that lags behind what it mirrors. The default, true, lets the governor trade that for time. |
| `readonly layers?: number` | The layers that the reflection pass draws, as a 32-bit mask. It is the camera's layers by default. Give the layer of the objects that the water mirrors to leave out the things that lie on or under its surface. |
| `readonly reflectionScale?: 1 \| 0.5 \| 0.25` | The reflection's size as a share of the render size each way: 1, 0.5 or 0.25. By default it follows the quality preset's `reflectionScale`. A smaller share softens the reflection and costs less. |
| `readonly mesh?: MeshDetail` | How fine the surface's mesh is, for the bodies that give no detail of their own. |
| `readonly bed?: 'scene' \| 'shape'` | Where the surface reads the depth of the bed: `'scene'`, the copy of the opaque scene's depth behind each pixel, or `'shape'`, the depth that each shape describes, carried in the mesh's vertex colors. It is `'scene'` by default. `'shape'` suits a bed that the scene states rather than draws, or one whose drawn shape differs from the depth that the water should read. |
| `readonly material?: WaterMaterialOptions` | The standard material values, such as the volume's tint and its thickness. |
| `readonly camera?: Camera` | The camera that the reflection follows. While it moves or turns, the reflection draws in every frame, so a moving view never shows a mirror of an older one; a still camera keeps the cadence that the preset and the frame-budget governor give. Without a camera the reflection keeps that cadence whether the view moves or not. |
| `readonly wind?: WaterWind` | The wind field that lifts the surface's short waves and carries their crests. A page gives the wind add-on's field here, and the surface reads it once for each vertex. |
| `readonly rain?: number` | How hard rain falls on the surface, from 0 for none to 1 for a downpour. Each drop rings the surface where it lands, and the rings drift with the current. It is 0 by default, and dry water pays nothing for the rings. |
| `readonly state?: WaterState \| WaterStateOptions` | A state grid that keeps short ripples, wakes and drifting foam between frames. Give its options to make one for this water, or a grid that `createWaterState` made to share it. Its current defaults to the water bodies' own. Without a grid the surface has none and pays nothing. |

## `WaterPoint`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type WaterPoint = readonly [x: number, z: number];
```

Import from `@null3d/water`.

A point on the ground plane, in meters: its x and its z.

## `WaterPush`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

Interface `WaterPush`.

Import from `@null3d/water`.

One push that an object gives the water.

| Member | Description |
| --- | --- |
| `readonly x: number` | The x of the push's middle, in meters. |
| `readonly z: number` | The z of the push's middle, in meters. |
| `readonly radius: number` | The radius that the push reaches, in meters. |
| `readonly strength: number` | The acceleration that a steady push gives the surface upward at its middle, in meters a second squared. An impulse takes the velocity jump in meters a second instead. |
| `readonly foam?: number` | How much foam the push feeds, from 0 to 1. It is 0 by default. |
| `readonly impulse?: boolean` | True for a one-frame impulse, such as a fish rising or a drop landing. Its `strength` is a velocity jump in meters a second, and the frame divides it across its runs. |

## `WaterShape`

Source: [packages/water/src/shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts).

```ts
type WaterShape = RiverShape | LakeShape;
```

Import from `@null3d/water`.

The shape of one water body: a river or a lake.

## `WaterState`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

Interface `WaterState`.

Import from `@null3d/water`.

The state grid that `createWaterState` made.

| Member | Description |
| --- | --- |
| `readonly width: number` | The grid's texels along x now, or 0 on a device that keeps no grid. |
| `readonly height: number` | The grid's texels along z now, or 0 on a device that keeps no grid. |
| `readonly origin: readonly [x: number, z: number]` | The world point that the grid's first corner covers, as [x, z] in meters. |
| `readonly size: readonly [x: number, z: number]` | The world size that the grid covers, as [x, z] in meters, or zero on a device that keeps no grid. |
| `readonly cell: readonly [x: number, z: number]` | The meters that one texel covers, as [x, z]. |
| `readonly texture: Texture` | The state texture, which a surface material samples. |
| `readonly pass: RenderPass \| undefined` | The pass that steps the grid, or undefined on a device that keeps no grid. |
| `readonly runs: number` | The solver runs that the grid has recorded since it was made. |
| `push(push: WaterPush): void` | Adds one push for the next `update`. More than 256 in a frame throws. |
| `clearPushes(): void` | Drops the pushes that have not yet reached the grid. |
| `setSteps(steps: number): void` | Sets the most runs that one drawn live frame records, where 0 pauses the solver. Held frames still run the time they owe. |
| `setEnabled(on: boolean): void` | Switches the solver pass on or off. A stopped grid keeps the state and the texture it last wrote. |
| `update(): void` | Sends this frame's pushes and settings to the pass. Call once in every frame before drawing. |
| `destroy(): void` | Removes the pass and the textures that the grid made. |

## `WaterStateFlow`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

Interface `WaterStateFlow`.

Import from `@null3d/water`.

A current that the state grid advects foam along, in meters a second.

| Member | Description |
| --- | --- |
| `currentAt(x: number, z: number, out: [x: number, z: number]): void` | Writes the current at a point into `out`, as velocities along x and z. |

## `WaterStateOptions`

Source: [packages/water/src/state.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/state.ts).

Interface `WaterStateOptions`.

Import from `@null3d/water`.

Options of `createWaterState`.

| Member | Description |
| --- | --- |
| `readonly origin: readonly [x: number, z: number]` | The world point that the grid's first corner covers, as [x, z] in meters. |
| `readonly size: readonly [x: number, z: number]` | The world size that the grid covers, as [x, z] in meters. |
| `readonly width?: number` | The grid's texels along x, fixed for the life of the grid. Without it, the quality preset chooses the grid's long side and the box's aspect sets the other side. |
| `readonly height?: number` | The grid's texels along z, fixed for the life of the grid. Without it, the quality preset chooses the grid's long side and the box's aspect sets the other side. |
| `readonly speed?: number` | The speed of a ripple, in meters a second. It is 1.2 by default. |
| `readonly damping?: number` | The damping of the wave's velocity, in each second. It is 0.8 by default. |
| `readonly foamLife?: number` | The seconds over which foam halves when nothing feeds it. It is 6 by default. |
| `readonly flow?: WaterStateFlow` | A current that carries foam downstream. Without one, foam stays where it was made. |
| `readonly dt?: number` | The seconds that one solver run advances. It is 1/60 by default. |
| `readonly steps?: number` | The most runs that one drawn frame records while it is live. Without it, the quality preset gives the cap and the governor may lower it. |

## `WaterWind`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

Interface `WaterWind`.

Import from `@null3d/water`.

The wind that a water surface reads: a plain field texture and its box, so that a page connects the wind add-on to the water without either add-on importing the other.

| Member | Description |
| --- | --- |
| `readonly texture: Texture` | The field's texture, whose newest state its layer names. The water reads it again in every `update`, so a field may give a new texture, with another `size`, after a preset change. The field must keep the old texture until the water has had an `update`. |
| `readonly origin: readonly [number, number]` | The world point of the box's near corner, x and z, which moves with the field's camera. |
| `readonly size: number` | The field's box across the ground, in meters, or 0 for the steady field everywhere. |
| `readonly air: { readonly base: readonly number[]; readonly gust: readonly number[]; readonly swirl: readonly number[]; readonly sent: readonly number[]; readonly surge: readonly number[]; }` | The air's steady settings, as the sampling function reads them: base, gust, swirl, the gust that a page sent, whose born time changes when a page sends another, and the long gusts. |
| `steadyAt(place: ArrayLike<number>, out: { [index: number]: number; }): void` | Writes the steady air at a ground place into `out`, as x and z in meters a second. `place` holds x, z and the sketch time. The surface's shader works out the same air from `air`, which it reads at half precision, so a field that rounds its settings in the same way keeps the height that the page reads on the drawn surface. |

## `waveHeight`

Source: [packages/water/src/water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts).

```ts
function waveHeight(x: number, z: number, t: number, level: number, current: readonly [x: number, z: number], ripple: number, waveAmplitude = 1): number
```

Import from `@null3d/water`.

The height of a water surface at a point and a sketch time, in meters, as its long waves move it. A `current` carries the whole set downstream, with each wave's direction turned into the current's frame, in two copies that take turns as the surface's shader draws them; still water keeps the authored directions and each wave's own speed. `ripple` scales them, and `waveAmplitude` scales the surface's height above the level.
