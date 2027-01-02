---
id: api/reference/cloth
title: "Cloth (@null3d/cloth): API reference"
generated: true
summary: "Every export of the Cloth (@null3d/cloth) API, from the engine's doc comments."
---

# Cloth (@null3d/cloth): API reference

> [Cloth (@null3d/cloth)](../cloth.md) explains these exports. The engine's doc comments make this page.

## `AwningOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `AwningOptions`, which extends `ClothLook`.

Import from `@null3d/cloth`.

The options of `cloth.awning`.

| Member | Description |
| --- | --- |
| `at: Point \| readonly Point[]` | The middle of the edge on the wall, or a list of them for many awnings of one look. |
| `heading?: number \| readonly number[]` | Where the awning faces, as a turn about up in radians. 0 faces +z. A list gives each its own. |
| `width: number` | The awning's width along the wall, in meters. |
| `depth: number` | How far it reaches from the wall, in meters. |
| `drop?: number` | How far its front bar lies below the wall's edge, in meters. The default is 0.4 of the depth. |
| `valance?: number` | The height of the cloth that hangs from the front bar, in meters. The default is 0.24. |
| `edge?: 'scalloped' \| 'straight'` | The shape of the valance's lower edge: a scallop for each stripe, or straight. |
| `stripes?: number` | How many stripes the `colors` make. The default is 9. |
| `frame?: ColorInput \| false` | The color of the metal bars that carry the cloth, or false for a page that draws its own. |

## `BuntingOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `BuntingOptions`, which extends `ClothLook`.

Import from `@null3d/cloth`.

The options of `cloth.bunting`.

| Member | Description |
| --- | --- |
| `from: Point` | Where the line starts, in the world. |
| `to: Point` | Where the line ends. |
| `sag?: number` | How far the middle of the line hangs below its ends, in meters. The least is half a percent of the length, and more for a line that is long or has many pieces. |
| `pennants?: number` | How many pennants hang from the line. The default fills it with pennants 0.3 meters wide. |
| `drop?: number` | How far each pennant hangs, in meters. The default is 0.3. |

## `Cloth`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `Cloth`.

Import from `@null3d/cloth`.

The cloth of a sketch.

| Member | Description |
| --- | --- |
| `flag(options: FlagOptions): ClothPiece<{ at: Point; heading?: number; }>` | A flag that streams from its pole. |
| `bunting(options: BuntingOptions): ClothPiece<{ from: Point; to: Point; }>` | Pennants on a line between two places. |
| `awning(options: AwningOptions): ClothPiece<{ at: Point; heading?: number; }>` | A canvas on a metal frame, with a valance that hangs free. |
| `sheet(options: SheetOptions): ClothPiece<{ corners: SheetOptions['corners']; }>` | Laundry, a curtain or a sail between four corners. |
| `rope(options: RopeOptions): ClothPiece<{ from: Point; to: Point; }>` | A rope between two places, with what hangs from it. |
| `collider(shape: ColliderShape): ColliderHandle` | A shape that the solved cloth stays out of. |
| `update(): void` | Moves the cloth. Call it once in each frame's `onUpdate`, after `wind.update()`. |
| `destroy(): void` | Removes every piece, and stops the solver. |

## `ClothAir`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `ClothAir`.

Import from `@null3d/cloth`.

The air of a page without the wind add-on: one wind with light turbulence.

| Member | Description |
| --- | --- |
| `speed?: number` | The wind's speed in meters a second. The default is 4. |
| `heading?: number` | Where the wind blows to across the ground, in radians from +x toward +z. The default is 0. |
| `gust?: number` | How much the wind swells and turns, in meters a second. The default is 1.5. |

## `ClothLook`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `ClothLook`.

Import from `@null3d/cloth`.

How a piece of cloth looks and moves, which every maker of cloth takes.

| Member | Description |
| --- | --- |
| `color?: ColorInput` | The cloth's color, or the tint of its `map`. The default is white. |
| `map?: Texture` | A picture on the cloth, whose v runs from the top edge down. |
| `colors?: readonly ColorInput[]` | The colors of stripes or pennants, in turn. |
| `through?: number` | The share of the light that passes through to the other side, from 0 to 1. The default is 0.35. |
| `roughness?: number` | How rough the cloth is, from 0 to 1. The default is 0.9. |
| `mass?: number` | The mass of a square meter, in kilograms. The default is the maker's own. |
| `stiffness?: number` | How stiff the cloth is, from 0 for silk to 1 for canvas. |
| `ripple?: number` | The height of the ripples, as a share of the maker's own. The default is 1. |
| `exposure?: number` | The share of the wind that reaches the piece, from 0 to 1, such as 0.4 for laundry between two houses. The default is 1. |
| `swayDistance?: number` | The distance from the camera past which the piece's shadow keeps still, in meters. The default is the preset's at the time that the piece is made, and a later preset leaves it as it is. |
| `castShadows?: boolean` | False for a piece that casts no shadow. |

## `ClothOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `ClothOptions`.

Import from `@null3d/cloth`.

The options of `createCloth`.

| Member | Description |
| --- | --- |
| `camera: Camera` | The camera that the pieces are near to. |
| `wind?: Wind` | The wind add-on's field, which then moves the cloth and everything else alike. |
| `air?: ClothAir` | The air of a page with no wind field. |

## `ClothPiece`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `ClothPiece`.

Import from `@null3d/cloth`.

A piece of cloth, or a list of them made in one call.

| Member | Description |
| --- | --- |
| `move(anchors: Anchors, index?: number): void` | Moves what holds the piece, as a boat's mast moves its flag. The cloth follows with its own weight, and a piece that jumps takes its cloth along whole. A sheet takes its middle and its turn from the new corners, and keeps its shape. `index` picks the piece of a list. Call it in `onUpdate`, before `cloth.update()`. |
| `destroy(): void` | Removes the piece and what the add-on made for it. |

## `ColliderHandle`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `ColliderHandle`.

Import from `@null3d/cloth`.

A collider that a page moves.

| Member | Description |
| --- | --- |
| `move(shape: ColliderShape): void` | Moves the collider, which keeps its kind of shape. Call it in `onUpdate`, before `cloth.update()`. |
| `destroy(): void` | Removes the collider. |

## `ColliderShape`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

```ts
type ColliderShape =
	| { sphere: { at: Point; radius: number; }; }
	| { capsule: { from: Point; to: Point; radius: number; }; }
	| { plane: { at: Point; normal: Point; }; };
```

Import from `@null3d/cloth`.

A shape that the solved cloth stays out of.

## `createCloth`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

```ts
function createCloth(ctx: SketchContext, options: ClothOptions): Cloth
```

Import from `@null3d/cloth`.

Makes the cloth of a sketch. Make it once in the setup, then the pieces, and call its `update` in every frame.

## `FlagOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `FlagOptions`, which extends `ClothLook`.

Import from `@null3d/cloth`.

The options of `cloth.flag`.

| Member | Description |
| --- | --- |
| `at: Point \| readonly Point[]` | The top of the flag's hoist on its pole, or a list of them for many flags of one look. |
| `size?: readonly [number, number]` | The flag's length and height in meters. The default is 1.5 by 1. |

## `Hanging`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `Hanging`.

Import from `@null3d/cloth`.

What hangs from a rope or a line of pennants.

| Member | Description |
| --- | --- |
| `mesh: MeshGeometry` | The mesh that hangs, whose own origin is where it ties to the rope. |
| `material: Material` | The mesh's material. |
| `count: number` | How many hang, at even gaps. |

## `NAMESPACE`

Source: [packages/cloth/src/namespace.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/namespace.ts).

```ts
const NAMESPACE: AddonNamespace
```

Import from `@null3d/cloth`.

The add-on's names, claimed once as the page loads: its features and its error codes.

## `Point`

Source: [packages/cloth/src/shapes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/shapes.ts).

```ts
type Point = readonly [number, number, number];
```

Import from `@null3d/cloth`.

Three numbers: a place or a direction in the world, in meters.

## `RopeOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `RopeOptions`, which extends `Pick<ClothLook, 'color' | 'roughness' | 'exposure' | 'swayDistance' | 'castShadows'>`.

Import from `@null3d/cloth`.

The options of `cloth.rope`.

| Member | Description |
| --- | --- |
| `from: Point` | Where the line starts, in the world. |
| `to: Point` | Where the line ends. |
| `sag?: number` | How far the middle of the rope hangs below its ends, in meters. The least is half a percent of the length, and more for a line that is long or has many pieces. |
| `radius?: number` | The rope's radius in meters. The default is 0.012. |
| `hang?: Hanging` | What hangs from the rope, such as lanterns. |

## `SheetOptions`

Source: [packages/cloth/src/cloth.ts](https://github.com/null3d-engine/null3d/blob/main/packages/cloth/src/cloth.ts).

Interface `SheetOptions`, which extends `ClothLook`.

Import from `@null3d/cloth`.

The options of `cloth.sheet`.

| Member | Description |
| --- | --- |
| `corners: readonly [Point, Point, Point, Point]` | The sheet's corners: the top left, the top right, the bottom right and the bottom left. |
| `pins?: 'top' \| 'topEdge' \| 'corners' \| 'topBottom'` | Where the sheet is held: by pegs along its top (`'top'`, the default), along its whole top edge (`'topEdge'`), at its four corners (`'corners'`), or along its top and bottom (`'topBottom'`). |
| `stripes?: number` | How many stripes the `colors` make. The default is the count of colors. |
| `pegs?: ColorInput \| false` | The color of the pegs and the line that hold a `'top'` sheet, or false for a page that draws its own. |
