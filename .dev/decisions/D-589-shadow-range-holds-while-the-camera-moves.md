# D-589: The showcase shadow range holds while the camera moves

Status: decided and built.

Summary: A showcase scene whose shadow reach asks it to hold keeps the sun's shadow range while the
camera moves: the range rises at once when the need passes it and falls only while the camera
stands at rest. Creek asks for this and keeps 97.65625 m for its whole loop. The Island keeps the
former ladder, near 600 m for 81% of its loop, because holding would keep its longest range of
937.5 m for the whole route and make every cascade 1.5625 times coarser.

## Question

The showcase scenes fit the sun's shadow range to the camera on a ladder of 1.25 times per step.
Should the ladder step down while the camera moves, and for which scenes?

## Rule

- The range rises at once, also while the camera moves, so the scene's core never leaves it.
- A scene whose reach sets `holdWhileMoving` keeps the range while the camera moves. It falls only
  once the need is a whole step below the held range and the camera stands at rest, so the
  cascade split and the size of their texels do not change in one frame mid-move.
- A camera stands at rest when it moved no more than 0.05 m/s and turned no more than 0.002 rad/s
  since the previous fit. The slowest steady stretch of the showcase routes moves at about 1.07
  m/s and turns at about 0.009 rad/s, so both sit well above these. A manual camera's damping, 0.05
  a frame at 60 frames a second, slows its remaining motion below both in about two seconds. Two
  fits with no time between them hold the range, since their time cannot tell the camera's speed.
- A scene sets `holdWhileMoving` where its route already held its longest range for much of the
  loop and its far texels stay fine. Creek held 97.65625 m for 55% of its loop on the former
  ladder, and its far cascade stays at 8.84 cm a texel or finer. The Island needs 937.5 m for 12%
  of its loop, and holding it would set the far texel at 80.91 cm, so the Island keeps the former
  ladder, which may fall while the camera moves.

## Data

Creek's route walked at 60 frames a second from the base of 50 m, with the scene's
`SHADOW_REACH` of distance 50 m, center [0, 1, 0], radius 28 m and `holdWhileMoving`:

| Route time, s | Need, m | Range before, m | Range after, m |
| --- | --- | --- | --- |
| 0.000 | 79.199 | 50 to 97.65625 | 50 to 97.65625 |
| 51.700 | 62.490 | 97.65625 to 62.5 | 97.65625 |
| 61.350 | 39.988 | 62.5 to 50 | 97.65625 |
| 82.300 | 50.032 | 50 to 62.5 | 97.65625 |
| 85.383 | 62.502 | 62.5 to 78.125 | 97.65625 |
| 94.950 | 78.141 | 78.125 to 97.65625 | 97.65625 |

Cascade sizes at High. Creek's camera has a near plane of 0.05 m and a field of view of 45
degrees, the sketch sets two cascades at every preset, the map is 2,048 texels, and soft sun
shadows and kept maps are on. The sizes follow from `split_distances`, `slice_sphere` and
`round_radius` in `crates/null3d-render/src/shadows.rs`:

| Range, m | Cascade 0 ends, m | Texels 1444x756, near / far, cm | Texels 16:9, near / far, cm |
| --- | --- | --- | --- |
| 97.65625 | 18.53 | 1.68 / 8.84 | 1.60 / 8.43 |
| 62.5 | 12.10 | 1.09 / 5.66 | 1.04 / 5.40 |
| 50 | 9.79 | 0.89 / 4.53 | 0.84 / 4.32 |

The capture frames are 1444x756, an aspect of 1.910. A 16:9 canvas gives the last column; the
cascade ends do not depend on the aspect.

The Island's reach is distance 600 m, center [TOWN.x, TOWN.height + 20, TOWN.z], radius 132 m, over
a route of 245.92 s. Its route walked at 30 frames a second through `createShadowRange`:

| Rule | Range over the loop | Steps |
| --- | --- | --- |
| Former ladder, Island's reach | 600 m for 81% of the 7,379 frames | rises at 0.00 s to 937.5 m, falls at 14.23 s to 600 m, rises at 95.97 and 100.50 s, falls at 106.67 s, rises at 162.90 s, falls at 173.27 s, rises at 234.20 and 237.63 s |
| `holdWhileMoving` | 937.5 m for all 7,379 frames | rises at 0.00 s and holds |

If the Island asked to hold, every cascade would be 1.5625 times coarser for the whole route. At
High the four cascades would end at 83.57, 175.02, 327.62 and 937.5 m against 53.88, 113.77,
215.84 and 600 m, with texels of 7.21 cm against 4.65 cm in the nearest cascade, 15.10 against
9.81 cm in the second, 28.27 against 18.63 cm in the third and 80.91 against 51.81 cm in the
last. At Medium the texels would be 9.39 cm against 6.07 cm and 78.47 cm against 50.24 cm.
Ultra halves High's texels. The shadow frusta grow with the range, so more casters draw. D-326's
figures at 600 m describe the Island's Medium and High route as it stands, because the Island
does not set the option.

How the figures were produced: the route walks through `createShadowRange` in
`examples/lib/shadow-range.test.ts`; the cascade sizes come from the engine's own formulas, not
from a measurement on a GPU.

## Look

- Creek, route 51.87 s, former range 62.5 m against held 97.65625 m, 1444x756 capture on a Mac's
  GPU at High, WebGPU: the two stills differ mostly in the crowns swaying in the wind and the
  flowing water between the captures. The shadow edges on the ground under the trees differ
  slightly, with far texels of 8.84 cm against 5.66 cm. No shadow appears or disappears in that
  view, because its far side lies inside 62.5 m.
- Creek, low shot at route 70.86 s, where the former range was 50 m and the held range is
  97.65625 m: far texels of 4.53 cm against 8.84 cm and a near cascade that ends at 9.79 m against
  18.53 m. The two stills look the same to the eye. The difference map is the foliage and the
  flowing water, and the stones and banks show almost no difference. No shadow appears or
  disappears.
- The difference in motion is plain. On the former ladder the split and the texel size changed in
  one frame mid-move at 51.70 s and 61.35 s, and rose at 82.30 s, 85.38 s and 94.95 s. With the
  hold Creek's range stays 97.65625 m for the whole loop. The low shots keep the far texels,
  8.84 cm against 5.66 or 4.53 cm, and their near cascade reaches further, 18.53 m against 12.10
  or 9.79 m.
- The Island's pictures do not change, because the Island keeps the former ladder.

## Decision

The hold is an option of `ShadowReach`. Creek sets `holdWhileMoving`. The Island and the Showroom
leave it out.

Rejected:

- Holding in every scene. The Island would sit at 937.5 m for its whole loop, every cascade
  1.5625 times coarser and more casters in the shadow frusta, although it needs 937.5 m only at
  its widest views. Such a change to the Island's look needs the owner's acceptance first.
- A fall while the camera moves, which changes the split and the texels in one frame mid-move.
- A fall at shot joins. The routes carry the camera through a join without stopping, so a drop
  there is still mid-move.
- A fixed range, which carries the core across the far fade in a quick fly
  ([D-170](D-170-showcase-camera.md)) or blurs near shadows.
- A continuous distance without steps, which changes the shadows in every frame of a flight.

## Consequences

- `examples/lib/shadow-range.ts` gains `ShadowReach.holdWhileMoving`, measures the camera's speed
  since the previous fit in `ShadowRange.fit(seconds)`, and gives `shadowStep` a `moving` flag.
  `createShowcaseEffects` and the Showroom's controls pass the frame time to `fit`.
- `examples/lib/shadow-range.test.ts` walks Creek from 12 to 22 s and the whole loop, checks the
  rest and speed rules and a reach without the option, and checks that the Island keeps its former
  ladder and what holding would cost it. `examples/lib/showcase-effects.test.ts` checks the
  controls' hold while moving and drop at rest. `examples/lib/showcase-routes.test.ts` walks every
  scene's whole route through `createShadowRange` and requires the core inside the range at every
  pose, and no fall while moving for a scene that holds.
- `.dev/examples.md`, [D-170](D-170-showcase-camera.md) and the ladder in
  `docs/concepts/shadows.md` state the rule. D-326 stands as written, because the Island's range
  stays the same.
- Still cameras, held frames and the still image references keep the range they had, because a
  still camera stands at rest.
- This change does not cover the shade under the trees of Creek's descent from 12 to 18 s of its
  route: the range does not step there. That shade changes with the wind sway and the far
  cascade's repaint of swaying casters every second frame at High.
