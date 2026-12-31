---
id: api/cloth
title: "Cloth (@null3d/cloth)"
summary: "createCloth: flags, awnings, laundry, curtains, sails, bunting and ropes that move in the wind, solved on the job workers near the camera and bent in the vertex shader far from it."
---

# Cloth (@null3d/cloth)

`@null3d/cloth` moves cloth in the wind: flags, awnings, laundry, curtains, sails, bunting and ropes. Each piece takes one call. A solver on the engine's job workers moves the pieces near the camera, and the vertex shader bends the rest.

The package's source is [`packages/cloth`](https://github.com/null3d-engine/null3d/tree/main/packages/cloth).

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createCloth } from '@null3d/cloth';

export default defineSketch((ctx) => {
  const camera = ctx.scene.createPerspectiveCamera({ position: [0, 3, 9], target: [0, 3, 0] });
  ctx.scene.setActiveCamera(camera);

  const cloth = createCloth(ctx, { camera, air: { speed: 5 } });
  cloth.flag({ at: [-3, 5, 0], size: [1.8, 1.2], colors: ['#4b2e5e', '#e6b23a', '#2f6f6a'] });
  cloth.awning({ at: [2, 3, 0], width: 3, depth: 1.4, colors: ['#f4efe2', '#a63a32'] });

  return {
    onUpdate() {
      cloth.update();
    },
  };
});
```

Make the cloth in the setup, then the pieces, and call `cloth.update()` once in each frame.

## The makers

| Call | What it makes | Where it stands |
| --- | --- | --- |
| `cloth.flag` | A flag that streams from its pole | `at` is the top of the edge at the pole |
| `cloth.awning` | A canvas on a metal frame, with a valance that hangs free | `at` is the middle of the edge on the wall, and `heading` turns it: 0 faces +z |
| `cloth.sheet` | Laundry, a curtain or a sail | `corners`: top left, top right, bottom right, bottom left |
| `cloth.bunting` | Pennants on a line | `from` and `to`, with `sag` |
| `cloth.rope` | A rope, with lanterns or other meshes that hang from it | `from` and `to`, with `sag` |

`at` also takes a list of places. The pieces of one call share their meshes and their material, so a street of awnings costs one call.

```ts
cloth.sheet({
  corners: [
    [-1, 2.4, 0],
    [1, 2.4, 0],
    [1, 0.9, 0],
    [-1, 0.9, 0],
  ],
  color: '#dfe7ee',
  exposure: 0.5,
});

cloth.rope({
  from: [-4, 3, 0],
  to: [4, 3.4, 0],
  sag: 0.5,
  hang: { mesh: lantern, material: glow, count: 9 },
});
```

A sheet hangs from pegs along its top, and falls in folds from peg to peg. The add-on draws the pegs and the line between them. `pegs` sets their color, or `false` leaves them to the page.

`pins` holds a sheet another way. Use `'topEdge'` for a curtain, `'corners'` for a sail and `'topBottom'` for a blind.

## The look

Every maker of cloth takes these options.

| Option | Meaning | Default |
| --- | --- | --- |
| `color` | The cloth's color, or the tint of its `map` | White |
| `map` | A texture, whose v runs from the top edge down | None |
| `colors` | The colors of stripes or pennants, in turn | None |
| `through` | The share of light that passes to the other side, from 0 to 1 | 0.35, and 0.45 for an awning |
| `roughness` | From 0 to 1 | 0.9 |
| `mass` | Kilograms for each square meter | 0.12 for flags and pennants, 0.3 for awnings, 0.36 for sheets |
| `stiffness` | From 0 for silk to 1 for canvas | The maker's own |
| `ripple` | The height of the ripples, as a share of the maker's own | 1 |
| `exposure` | The share of the wind that reaches the piece, from 0 to 1 | 1 |
| `swayDistance` | The distance past which the piece's shadow keeps still, in meters | The preset's, when the piece is made |
| `castShadows` | False for a piece that casts no shadow | True |

The cloth shows its weave up close, and a hem that passes less light than one layer. The light that passes through uses the material's [diffuse transmission](material-layers.md#light-through-thin-surfaces).

Laundry in a lane gets less wind than a flag on a roof. The add-on knows nothing of the walls, so give such a piece an `exposure` below 1.

## The wind

`air` sets a plain wind: `speed`, `heading` in radians from +x toward +z, and `gust`, how much it swells and turns. A page that has the [wind add-on](wind.md)'s field passes it instead. The same gust then crosses the grass, the trees and the cloth. Call `wind.update()` first.

```ts
const wind = createWind(ctx, { camera, box: 128 });
const cloth = createCloth(ctx, { camera, wind });
```

A stronger wind pushes the cloth harder up to a limit. Above 13 m/s a flag flies no harder: its ripples go faster, and it streams no straighter. The limit keeps a storm from stretching the threads like rubber, because the solver's small steps can hold only so much push.

| Piece near the camera, at its default `mass` | The push grows up to |
| --- | --- |
| Flag | 13 m/s |
| Awning, rope, pennants, and a sheet that hangs from its top | 10 m/s |
| Blind of 3 m or more: a sheet with `pins: 'topBottom'` | 7 m/s |
| Sail of 5 m or more: a sheet with `pins: 'corners'` | 4 m/s |

The limit follows the weight, as the root of `mass` over the default `mass`. Cloth of a quarter of the weight stops at half the speed. Heavy cloth goes higher, but a line of pennants does not. Small sails and blinds stop earlier: a sail of 2 m at 2.5 m/s, and one of 1 m at 1.8 m/s.

The limit counts the air's speed past the cloth, so a flag on a fast boat meets it in a weaker wind.

The cloth reads the steady field with its gusts, its long gusts and a gust that the page sent, which fades over 8 seconds. It does not read the pushes that a page gives to the air.

## Moving a piece

Each maker returns a handle. `move` takes the anchors that the maker took. The cloth stays on them in every frame and follows with its own weight. Call it in `onUpdate`, before `cloth.update()`.

```ts
const ensign = cloth.flag({ at: mast });
// in onUpdate
ensign.move({ at: mast, heading: boat.heading });
cloth.update();
```

`move` takes an index for a piece of a list. `destroy` removes the piece and frees what the add-on made for it. Your own `map`, and the mesh and material that hang from a rope, stay.

- A line grows with the gap between its ends, so it hangs as loose as before.
- A sheet takes its middle and its turn from the new corners, and keeps its shape. For a sail whose corners move apart, destroy the sheet and make a new one.
- A piece that moves faster than 40 m/s, or jumps to a new place, takes its cloth along whole.

## Shapes that the cloth stays out of

`cloth.collider` takes a sphere, a capsule or a plane. The solved cloth stays outside it. The handle's `move` moves it.

```ts
const wall = cloth.collider({ plane: { at: [0, 0, -0.1], normal: [0, 0, 1] } });
const walker = cloth.collider({ capsule: { from: [0, 0.3, 1], to: [0, 1.5, 1], radius: 0.3 } });
```

The layers of a fold push each other apart. The check works on the solver's points, so a fast fold can pass through itself for a moment.

## Near and far

Each preset sets how many pieces the solver moves at once.

| Setting | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Solved pieces | 6 | 12 | 24 | 32 |
| Small steps in each step | 4 | 5 | 5 | 6 |
| Reach, in radii of the piece | 10 | 14 | 20 | 28 |
| `swayDistance`, in meters | 12 | 20 | 30 | 45 |

The solver takes the pieces nearest the camera for their size, inside the view. Every other piece bends in the vertex shader. A piece passes from one to the other over half a second, from the shape that it has.

Where the frame-budget governor runs, it lowers the count of solved pieces when frames take too long.

Low solves few pieces, so more of the cloth on screen is the shader's bend. The bend has the same size and speed as the solved cloth, with simpler folds. A page without shared memory still solves its near pieces on a worker.

<details>
<summary>Technical details: how a frame moves the cloth</summary>

- The solver runs 30 steps a second whatever the frame rate. The shader draws a smooth curve through the last three of them, so the motion is the same on every machine.
- The mesh is finer than the grid that the solver moves, and lies on the smooth curves through its points.
- A frame sends at most one request to the job workers, for the step that the answer's frame needs. The sketch's thread never waits.
- The solver holds points with mass, links that keep their lengths, and pins. Each step takes several small ones, which solve every thread whole.
- The solver is Rust, compiled to the add-on's own WebAssembly module. The same module runs on WebGPU and WebGL2.
- On a page with no shared memory, the engine copies the cloth's numbers to the worker and back.
- A held frame waits for the solver, so an image test draws the same cloth on every run.
- After a long stall, such as a hidden tab, the cloth goes on from where it was. It does not catch up.

</details>

## Costs and limits

- A frame of cloth costs time in one job worker, and an upload of the solved meshes.
- Each solved piece draws alone. The far pieces of one call draw together.
- A far piece costs its vertices and no solver time. A sheet keeps as many columns far away as it has near, so that its folds do not change at the switch.

| Piece | Vertices near | Vertices far |
| --- | --- | --- |
| Flag, 1.8 by 1.1 m | 1,215 | 187 |
| Awning, 3 by 1.4 m | 1,241 | 511 |
| Sheet, 1.3 by 1.2 m | 1,221 | 518 |
| Bunting, 8 m with 22 pennants | 476 | 476 |

- A sketch has one cloth. Make every piece with it.
- The solver takes the pieces near the one camera that `createCloth` got. In a split screen, the other views show the shader's bend up close.
- Five awnings, six flags and three sheets together have 17,158 vertices when the solver moves them all, and 5,231 when none of them is near.
- The solver keeps a thread's length closely, not exactly. The longest threads sit at the corners that carry the cloth, and most others stay within a few percent.
  - A default flag can stretch by a third near its top corner, for a moment, in a wind of 1.5 m/s or above 15 m/s.
  - A flag of 0.3 kg or more sags like rubber in a wind of 1 to 3 m/s, by up to 40% at that corner. Give a heavy flag more wind, or a lower `mass`.
  - A sail can stretch by a fifth at its corners, and one of 1 to 3 m by a third.
- A line of pennants or a rope comes to rest in still air at every length. A long or tight one takes more small steps, so it costs more. A line of 30 m takes about six times the solver's time of one of 8 m.
  - A rope with the default sag and few lanterns takes the preset's own small steps. One of 8 m with `sag: 0` takes 8 with 40 lanterns, and 16, the most, with 100.
  - A tight rope of 40 m or more bounces for up to ten seconds before it hangs still.
- A line hangs by at least 0.5% of its length, also with `sag: 0`. Past 120 m, a line with the default pennants and sag hangs deeper than you ask.
- A tight line with many pennants hangs deeper too. With `sag: 0`, a line of 30 m hangs by 1.5%, and by 13% with a pennant every 0.1 m.
- String pennants no steeper than 45 degrees. On a steeper line they lie along the cord, and their threads stretch in the wind.
- One piece takes at most 16 colliders.
- A piece inside its `swayDistance` tells the shadow maps how fast its fastest point moves. A far cascade draws it again once its shadow may have moved by a texel, as [Update rates](../concepts/shadows.md#update-rates) explains, and the nearest cascade draws it in each frame. A piece that you move is followed in every frame.
- Cloth does not touch other pieces of cloth.
- Cloth does not tear, and a page cannot drop a piece from its pins.

## Errors

| Error | Cause |
| --- | --- |
| `cloth E2600` | An option that the call does not know, a value that it cannot use, an option that it needs, a sheet with no area, a line with both ends in one place, or a piece with too many vertices for one mesh |
| `cloth E2601` | A call on a piece, a collider or a cloth that the page destroyed, or an index past the list |
| `cloth E2602` | A second `createCloth` in a sketch that has a cloth |

## Related pages

- [Wind](wind.md): the field that the cloth can share.
- [Material layers](material-layers.md): light through thin surfaces.
- [Testing](../guides/testing.md): held frames.
- [Washing on a rooftop](https://github.com/null3d-engine/null3d/tree/main/examples/rooftop): a demo with every kind of piece, in low sun.

## API reference

[The API reference](reference/cloth.md) lists every export of this page with its type and description. The engine's doc comments make it.
