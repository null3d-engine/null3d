# D-448: A dev-only light map inspector, and a warning for zero-length directions

Status: decided and built. The inspector is a test page. The load's check for zero-length
directions is warning W1441, which [D-456](D-456-light-map-diagnostics-and-warning-codes.md)
defines. Task: none.

Summary: A light map's direction payload gives counts for its texels, its zero-length vectors and
its downward vectors. A dev-only page shows the payloads, marks the bad texels, and reports the
counts and the load's warnings. The load raises W1441 for zero-length directions under lit radiance.
A direction file whose bytes do not match its metadata fails with E1434 in every build.

## Question

A bake can repack a light map's UVs and re-bake the radiance but not the direction. The stale
direction then points down over the new floor charts. A weight with no guard zeroes the baked light
there, so the floor draws hard black rectangles. D-457's guard keeps that light, and the relief then
takes it from the wrong side.

How does a developer see the direction payload and its faults? How does the loader report a missing
direction without changing what a production page does?

## Rule

- A zero-length direction is valid in a bake's unlit space. One under lit radiance is a fault: the
  load warns for it, and refuses the map only when its `directionCheck` asks, as D-456 sets out.
- A direction file whose bytes do not match its declared dimensions keeps its present contract: it
  fails with E1434 in every build.
- The inspector is a development page. No production engine bundle or game start carries it.
- The direction's weight is D-457's. A stored direction below the surface is mirrored into its
  hemisphere, and a short one leans to the mesh's normal. No stored value then deletes the baked
  light. A stale payload is still the fault, and the inspector and the loader's checks name it.
- Page state reaches the sketch as start data. The setup runs in the sketch worker, where `window`
  and `document` do not exist.

## Data

The defect's direction payload pointed down over 52 of its 64 texels, and a uniform up direction
cleared every black floor pixel. The inspector's fixture keeps that shape: four zero-length texels,
four up, four along +x and 52 down. The page reports 56 marked cells, a zero share of 6.25% and a
down share of 81.25%. The four zero-length texels lie under lit radiance. The direction level holds
4 x 4 texels after the resample, and the load raises W1441 for the one zero texel that it keeps. A
direction file of 96 bytes against an 8 x 8 declaration fails with the byte counts in E1434's
message.

The page reads a light map at padding 0 unless its address gives another, so it shows the payload
that the bake wrote rather than the ring that the loader adds. The radiance is drawn as an image and the direction as one colored
arrow per texel.

## Look

No production picture changes. The inspector marks a zero-length texel in magenta and a downward
texel with a red ring, and colors each arrow by its axes. The legend names the colors and marks.

## Decision

- The shared module `@null3d/engine/light-map-stats` counts a direction payload's texels, its
  zero-length texels and its texels whose y axis is below zero. The inspector reads its
  `lightMapStats`, and the load's checks its `directionStats`, which count each direction in one
  function.
- The load raises W1441 once for each load, so a second bad map in the same page still reports.
  D-456 gives the rule and the builds that raise it.
- The size mismatch needs no new check: the reader already refuses a payload whose bytes do not
  fill its declared dimensions, with E1434, in every build.
- `tests/pages/lightmap-inspector.html` and its module fetch the metadata and payloads, and call
  the engine's reader and its checks. They draw the radiance and the direction arrows, and report
  the byte size, the zero-length count and share, the down count and share, and the warnings. Its fixtures
  under `tests/pages/assets/light/` hold a healthy map, a bad direction and a short direction file.
- The docs state the worker boundary and the start-data route in `concepts/architecture`,
  `api/page`, `api/sketch` and `guides/testing`; the direction's weight in
  `guides/baked-light-data` and `api/assets`; and the inspector in the baked light guide.

Rejected:

- A production debug overlay. Every page that uses the engine would download and carry it for a
  tool that a development build alone needs.
- A throw by default for a zero-length direction. A bake's unlit space is legitimately zero, and
  the loader's padding fills it where a lit direction lies near.
- A public stats API in this record. [D-456](D-456-light-map-diagnostics-and-warning-codes.md)
  adds one: the module `@null3d/engine/light-map-stats` and the load's `report` option, because a
  test of a production build and a Node tool need the figures that the inspector reads.

## Consequences

- `docs/concepts/architecture.md`, `docs/api/page.md`, `docs/api/sketch.md`,
  `docs/guides/testing.md`, `docs/guides/baked-light-data.md` and `docs/api/assets.md` state the
  worker boundary, the start-data route, the direction's weight and the inspector.
- The develop skill's quick reference, end-to-end testing guide and troubleshooting table name the
  same facts.
- `packages/engine/src/scene/baked-light.test.ts` covers the stats and the warning.
  `tests/image/lightmap-inspector.spec.ts` covers the bad direction, the short direction file and a
  healthy map.
