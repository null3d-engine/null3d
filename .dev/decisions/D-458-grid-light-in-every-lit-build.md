# D-458: The light probe grid samples in every lit build

Status: decided. The bug fix has its own pull request. The review of the baked-light work found
it, and the bug's reproduction and figures are in that pull request.

Summary: The probe grid's sampling is part of every lit build, not a separate pair of first-use
templates. One rectangle or tube light anywhere in a scene used to remove the grid's light from
every lit mesh, and coat, sheen, transmission, weighted, bump, displacement and parallax materials
never took it. The reproduction read no grid light at all for those materials, and for the plain
surface once a far area light stood in the scene. The fix makes them all read the grid as the plain
surface does, and the grid's build count falls by the templates it replaces.

## Question

Why do one rectangle or tube light, and a material's coat, sheen, transmission, weighted, bump,
displacement or parallax feature, remove the probe grid's light from a surface? The grid is an
ambient term of the lit shader, so all of these should draw with it.

## Cause

The grid samples through a separate pair of templates, `probe_grid` and `probe_grid_maps`, built
from `lit.wgsl` with the `PROBE_GRID` def. `probe_template` in `probe_shading.rs` returned the
plain template whenever a draw's permutation carried a bit the grid templates did not build:

```
NO_PROBE_BUILD = AREA_LIGHTS | TRANSMISSION | LOD_FADE | WEIGHTED | COAT_SHEEN | BUMP
    | DISPLACEMENT | PARALLAX
```

When the scene holds any rectangle or tube light, `DrawKey::lit_by_areas` adds `AREA_LIGHTS` to every lit
and standard-maps draw, whatever the light's range. `frame.rs` applied the area key before the grid
key, so every lit mesh carried the bit and kept its plain template: the grid lit nothing. A material
with one of the other features carried its own bit for the same reason. The omission was a size
cut: the grid templates build only the combinations their manifest lists, and the manifest's build
budget was fully spent.

## Data

`tests/pages/grid-light-bug.ts` and its sketch draw one sphere and a floor of one material, lit by a
constant probe grid alone, with no environment and no lamps. Each row gives the mean luminance of
the frame with the grid and without it, and the mean difference of the frames' 8 x 6 blocks, on
WebGPU. The paths differ by a little. Before, the plain surface read 73.16 steps on WebGPU and
compatibility mode and 73.27 on WebGL2, and the four feature materials read 0.00 on every path;
the far area light left the plain surface at 73.16 steps from the grid's own light on WebGPU and
compatibility mode and 73.27 on WebGL2, and 0.00 from no grid on every path. After, the same
differences read 73.16, 74.77, 17.66, 72.70 and 73.92 on WebGPU, 73.16, 74.77, 17.66, 72.72 and
73.92 on compatibility mode, and 73.28, 74.94, 17.76, 72.82 and 74.03 on WebGL2, in the table's
order; the far area light left 0.02, 0.00 and 0.02 steps against the grid's own light and 73.15,
73.16 and 73.27 against no grid.

| Case | Before: separate grid templates | After: the grid in every lit build |
| --- | --- | --- |
| plain | 73.3 / 0.1, 73.16 steps | 73.3 / 0.1, 73.16 steps |
| coat and sheen | 0.1 / 0.1, 0.00 steps | 74.9 / 0.1, 74.77 steps |
| glass (transmission) | 0.1 / 0.1, 0.00 steps | 17.8 / 0.1, 17.66 steps |
| bump | 0.1 / 0.1, 0.00 steps | 72.8 / 0.1, 72.70 steps |
| parallax | 0.1 / 0.1, 0.00 steps | 74.0 / 0.1, 73.92 steps |
| plain, with a rectangle light 100 m away | 0.00 steps from no grid | 0.02 steps from the grid's own light, 73.15 from no grid |

## Decision

The grid's sampling joins the lit builds. `PROBE_GRID` becomes a def of the lit, standard-maps and
subsurface variants instead of a template of its own, so every lit surface build samples the grid;
the moment pass and the decals keep it out, because their own frame layouts have no grid binding
and they do not shade the visible surface. The `probe_grid` and `probe_grid_maps` templates, their
manifest entries, the `'probe_grid'` first-use feature, the `ProbeShading` switch and its keys go.
The area switch and the material features then change nothing about the grid: any lit draw samples
it.

The build count does not grow; it falls. The grid templates made 1,680 WGSL and 3,840 GLSL builds,
and the lit variants keep their combinations and gain the grid's code inside each, so the manifest
now makes 24,116 WGSL and 62,692 GLSL builds against the budget's 25,796 and 66,532. The layout
already carries the grid's binding in the frame group of every mesh template, and the frame binds a
blank 3D texture while no grid is set, so no binding changes.

Rejected:

- Adding the eight bits to the grid templates. The grid variants would make 31,520 WGSL and 81,920
  GLSL builds, past the manifest's budget of 25,796 and 66,532. The budget was exactly full.
- Keeping the cut and documenting it. A far, irrelevant area light would still remove the grid from
  every lit mesh, which is the bug.
- A post pass that adds the grid. It would read the scene's depth and normals again, and a forward
  ambient term already has them.

## Consequences

- A page without a grid downloads the grid's sampling code in its lit builds, which it did not
  before. That is the trade: bytes for correctness. The size check and the start budget measure it.
- `createEngine`'s `preload` no longer takes `'probe_grid'`, and the first-use page lists no such
  feature.
- A custom shader material draws the grid through the lit template when its own `surface` function
  uses the engine's lit shading.
- The docs say that every lit standard material takes the grid's light, whatever its features
  ([Sky, environment and fog](../../docs/concepts/environment.md#what-takes-the-grids-light)).
  D-146's clause that left the features out is superseded by this record.
- The picture references that draw a grid are redrawn only if the frames move; the sampling code is
  the same WGSL that the grid templates compiled.

## Verification

The reproduction passes on all three GPU paths: the table's after column, with every feature
material taking the grid's light and the far area light leaving it alone. The picture references
and the commit checks are in the pull request.
