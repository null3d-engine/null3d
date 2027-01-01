# D-589: The showcase shadow range holds while the camera moves

Status: decided and built.

Summary: The sun's shadow range of the showcase scenes rises at once when the need passes the held
range and falls only while the camera stands at rest. On Creek's route the range is one setting,
97.65625 m, for the whole loop. A fall changes the cascade split and the texel size in one frame,
which reads as the shadows under the trees changing as the camera moves.

## Question

The showcase scenes fit the sun's shadow range to the camera on a ladder of 1.25 times per step.
Should the ladder step down while the camera moves?

## Rule

The range rises at once, also while the camera moves, so the scene's core never leaves it. It falls
only while the camera stands at rest and the need is a whole step below the held range. A camera
that moves keeps the range it has, so the cascade split and the size of their texels do not change
in one frame mid-move. A camera counts as at rest when its place moved no more than 1 mm and its
view turned no more than 0.0001 rad since the previous fit.

## Data

Creek's route walked at 60 frames a second from the base range of 50 m, with the scene's
`SHADOW_REACH` of distance 50 m, center [0, 1, 0] and radius 28 m:

| Route time, s | Need, m | Range before, m | Range after, m |
| --- | --- | --- | --- |
| 0.000 | 79.199 | 50 to 97.65625 | 50 to 97.65625 |
| 51.700 | 62.490 | 97.65625 to 62.5 | 97.65625 |
| 61.350 | 39.988 | 62.5 to 50 | 97.65625 |
| 82.300 | 50.032 | 50 to 62.5 | 97.65625 |
| 85.383 | 62.502 | 62.5 to 78.125 | 97.65625 |
| 94.950 | 78.141 | 78.125 to 97.65625 | 97.65625 |

Cascade sizes at High with two cascades, a 2,048 map, a 16:9 canvas, soft sun shadows and kept maps
on. The sizes follow from `slice_sphere` in `crates/null3d-render/src/shadows.rs`.

| Range, m | Split, m | Near texel, cm | Far texel, cm |
| --- | --- | --- | --- |
| 97.65625 | 19.14 | 1.73 | 8.84 |
| 62.5 | 12.58 | 1.14 | 5.66 |
| 50 | 10.22 | 0.92 | 4.53 |

How the figures were produced: the route walked in `examples/lib/shadow-range.test.ts` through
`createShadowRange` at 60 frames a second, and a walk of the route at the same rate with the
former ladder. The cascade sizes were worked out from the engine's own formulas, not measured on a
GPU.

## Look

A pair of frames of the automatic route at 51.87 s on the same pose, the former ladder against the
new rule, drawn on a Mac's GPU at High, WebGPU, 1444 x 756. The two pictures differ mostly in the
crowns swaying in the wind and the flowing water, because the captures lie seconds apart. The
shadow edges on the ground under the trees differ a little: the held range draws the far cascade
with 8.84 cm texels against 5.66 cm. No shadow appears or disappears in that view, because its far
side lies inside the 62.5 m range.

The difference in motion is plain: on the former ladder the split and the texel size changed in
one frame mid-move at 51.7 s and at 61.35 s, and rose at 82.3 s, 85.38 s and 94.95 s. On the new
rule the range holds for the whole loop. The low shots of the route keep the far range's texels,
8.84 cm against 5.66 cm, and their near cascade reaches 19.14 m against 12.58 m.

## Decision

The ladder keeps its step down for a camera at rest and its step up whenever the need passes the
held range. This meets the rule: the core never leaves the range, and a moving camera never
changes the cascade split or the texel size.

Rejected:

- A fall while the camera moves, which changes the split, the near texel and the far texel in one
  frame mid-move.
- A fixed range, which carries the core across the far fade in a quick fly ([D-170](D-170-showcase-camera.md))
  or blurs near shadows.
- A continuous distance without steps, which changes the shadows in every frame of a flight.
- A fall at every shot join. Joins other than an opening hold carry the camera through without
  stopping, so a drop there is still mid-move.

## Consequences

- `examples/lib/shadow-range.ts` measures how far the camera moved and turned since the last fit,
  and `shadowStep` takes a `moving` flag. A camera at rest keeps the former rule and its hysteresis.
- `examples/lib/shadow-range.test.ts` walks Creek's route from 12 to 22 s and the whole loop,
  checks a rise while moving, and checks a drop once the camera rests. `examples/lib/showcase-effects.test.ts`
  checks the range through a camera that draws back and comes in again.
- `.dev/examples.md` and [D-170](D-170-showcase-camera.md) state the rule.
- Still cameras, held frames and the still image references keep the sharp close range, because a
  still camera stands at rest. The automatic route keeps 97.65625 m for the whole loop.
- The far cascade's repaint of swaying casters every second frame at High stays as it is.
