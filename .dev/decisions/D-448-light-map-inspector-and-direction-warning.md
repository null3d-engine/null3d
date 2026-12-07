# D-448: A dev-only light map inspector, and a warning for zero-length directions

Status: decided and built. The inspector is a test page, and the reader warns in development
builds. Task: none.

Summary: A light map's direction payload now gives counts for its texels, its zero-length vectors
and its downward vectors. The reader warns in a development build for each load that holds a
zero-length direction, and a dev-only page shows the payloads, marks the bad texels and reports the
counts. A direction file whose bytes do not match its metadata already fails with E1434 in every
build.

## Question

A light map whose UVs are repacked, with the radiance re-baked and the direction not, keeps a
stale direction that points down over the new floor charts. A weight with no guard zeroes the baked
light there, so the floor draws hard black rectangles; D-450's guard keeps that light, and the
relief then takes it from the wrong side. How does a developer see the direction payload and its
faults, and how does the loader report a missing direction without changing what a production page
does?

## Rule

- Production behaviour stays as it is. A zero-length direction is valid in a bake's unlit space, so
  a development build warns and no build throws for it.
- A direction file whose bytes do not match its declared dimensions keeps its present contract: it
  fails with E1434 in every build.
- The inspector is a development page. No production engine bundle or game start carries it.
- The direction's weight is D-450's: a stored direction below the surface is mirrored into its
  hemisphere, and a short one leans to the mesh's normal, so no stored value deletes the baked
  light. A stale payload is still the fault, and the inspector and the loader's checks name it.
- Page state reaches the sketch as start data. The setup runs in the sketch worker, where `window`
  and `document` do not exist.

## Data

The defect's direction payload pointed down over 52 of its 64 texels, and a uniform up direction
cleared every black floor pixel. The inspector's fixture keeps that shape: four zero-length texels,
four up, four along +x and 52 down. The page reports 56 marked cells, a zero share of 6.25% and a
down share of 81.25%, and the reader warns `4 of 64 texels of zero length`. A direction file of 96
bytes against an 8 x 8 declaration fails with the byte counts in E1434's message.

The page reads a light map at padding 0, so it shows the payload that the bake wrote rather than
the ring that the loader adds. The radiance is drawn as an image and the direction as one colored
arrow per texel.

## Look

No production picture changes. The inspector marks a zero-length texel in magenta and a downward
texel with a red ring, and colors each arrow by its axes. The legend names the colors and marks.

## Decision

- `directionStats` in `baked-light.ts` counts a direction payload's texels, its zero-length texels
  and its texels whose y axis is below zero. The development warning and the inspector read it.
- `readLightMapPayloads` warns in a development build when any direction texel has zero length. It
  warns once for each load, so a second bad map in the same page still reports.
- The size mismatch needs no new check: the reader already refuses a payload whose bytes do not
  fill its declared dimensions, with E1434, in every build.
- `tests/pages/lightmap-inspector.html` and its module fetch the metadata and payloads, call the
  engine's reader at padding 0, draw the radiance and the direction arrows, and report the byte
  size, the zero-length count and share, the down count and share, and the warning. Its fixtures
  under `tests/pages/assets/light/` hold a healthy map, a bad direction and a short direction file.
- The docs state the worker boundary and the start-data route in `concepts/architecture`,
  `api/page`, `api/sketch` and `guides/testing`; the direction's weight in
  `guides/baked-light-data` and `api/assets`; and the inspector in the baked light guide.

Rejected:

- A production debug overlay. Every page that uses the engine would download and carry it for a
  tool that a development build alone needs.
- A throw for a zero-length direction. A bake's unlit space is legitimately zero, and the loader's
  padding fills it where a lit direction lies near.
- A public stats API. The inspector is a repository page and reads the internal reader; a host has
  no use for the counts in a production build.

## Consequences

- `docs/concepts/architecture.md`, `docs/api/page.md`, `docs/api/sketch.md`,
  `docs/guides/testing.md`, `docs/guides/baked-light-data.md` and `docs/api/assets.md` state the
  worker boundary, the start-data route, the direction's weight and the inspector.
- The develop skill's quick reference, end-to-end testing guide and troubleshooting table name the
  same facts.
- `packages/engine/src/scene/baked-light.test.ts` covers the stats and the warning.
  `tests/image/lightmap-inspector.spec.ts` covers the bad direction, the short direction file and a
  healthy map.
