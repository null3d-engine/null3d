# D-598: Thinner trees and shorter leaf shadows at High on the Island

Status: decided by the owner on 2027-01-02 and built in the Island scene. <!-- outside date -->

Summary: At High, the Island stands 72 per cent of its planned trees instead of 80 per cent. Its
trees also cast leaf shadows from their own leaves to 36 m instead of 60 m. The other presets keep
their tree shares and the 60 m reach. The cut removes 5.53 million triangles at 175 s and 1.77
million at 225 s of the route, and about a fifth of the GPU time at a fixed 225 s view.

## Question

What cuts the Island's late-route triangles and GPU time at High, without repeating the far-shadow
and mirror leaf-card work of issue #931, and with a look the owner accepts?

## What changes

- `examples/showcase/island/trees.ts`: `TREE_SHARE.high` goes from 0.8 to 0.72. Low, Medium and
  Ultra keep 0.3, 0.55 and 1.
- `LEAF_CASTER_REACH` becomes a per-preset value: 60 m on Low, Medium and Ultra, and 36 m on High.
  Past the reach the tree's card casts the shadow, since a far shadow map's texels are wider than a
  spray of leaves.
- Shorter forest-floor and turf reach is not part of this change. Cutting floor reach from 48 to
  36 m, floor share from 0.75 to 0.6 and turf reach from 40 to 30 m saved only 0.04 million
  triangles at 175 s (26.64 against 26.68 million).

## Data

The Island at High on an M3 Max. Triangles come from fixed-camera runs that pin the route pose at
the named second, so every run draws the same view. GPU times come from alternating runs at the
fixed 225 s view. The clock was low during those runs, so the absolute times are high; the relative
fall is the figure to read.

| View | Triangles before | Triangles after | Change |
| --- | --- | --- | --- |
| 175 s | 29.38 million | 23.85 million | -5.53 million (-18.8%) |
| 225 s | 18.59 million | 16.82 million | -1.77 million (-9.5%) |

| Fixed 225 s run | GPU before (ms) | GPU after (ms) |
| --- | --- | --- |
| 1 | 262.8 | 201.4 |
| 2 | 211.9 | 180.2 |

The GPU time fell about 20 per cent across the two runs. At a typical 70 to 100 ms frame on the
route this is about 10 to 15 ms. A `?without=trees` probe showed why the trees were the target. It
ran on the main scene through the live dev server, with the camera made Manual after the scene
settled, so its camera drifted a few seconds along the route. Its all-on totals therefore differ
from the fixed-camera totals above: 23.63 million triangles at 175 s and 16.20 million at 225 s.
Trees took 12.8 million of the 23.63 million at 175 s and 3.85 million of the 16.20 million at
225 s. The probe gives the trees' share, not an absolute total. The cut does not meet the 60 fps
floor alone.

## Look

On 2027-01-02 the owner looked at the High pairs at 175 s and 225 s, each with a full frame before
and after and an enlarged detail pair. The pictures are kept outside the repository in the
coordinator's pairs folder: `942-island-plants-175-before.png`, `942-island-plants-175-after.png`,
`942-island-plants-175-detail-pair.png`, `942-island-plants-225-before.png`,
`942-island-plants-225-after.png` and `942-island-plants-225-detail-pair.png`. The owner said,
"island plant pics look great". <!-- outside date -->

At 175 s, 5.32 per cent of pixels differ by more than 2 levels and 4.015 per cent by more than 8;
the full frames read the same, with slight foliage and shadow differences in the crop. At 225 s,
9.598 per cent of pixels differ by more than 2 levels and 6.365 per cent by more than 8; the crop
shows slightly thinner tree shadows and foliage.

## What is not measured

- The whole High route after this cut is not re-flown yet, for Creek or the Island.
- The low sun and night High routes are not flown yet.
- The M5 MacBook confirmation run is not done yet.

## Consequences

- The Island's High look changes: the docs picture `docs/images/index/showcase-island.webp` is
  redrawn, and the Island limits record is renewed for the changed scene file.
- `examples/showcase/island/trees.test.ts` checks the High tree share and the per-preset leaf
  shadow reach.
- A tree past 36 m at High casts from its card instead of its own leaf mesh.
