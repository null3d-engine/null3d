# D-449: Light-map diagnostics and warning codes

Status: decided and built. The shared figures module, the load's `report`, `metadata`, `warnings`
and `directionCheck`, and the table of warning codes W1440 to W1445 are in the engine. The load
raises all but W1443, whose raiser, the scene's lighting check, is pending. Task: none.

Summary: Engine warnings print as `null3D W14xx: <message>`, and a light map's load also returns
each as `{ code, message }`, so tests assert codes. The load keeps its metadata and gives a report
on request, from one module without imports, `@null3d/engine/light-map-stats`. Every build raises
the proof-only and memory warnings; the payload checks cost about 0.4 s on a 4096 x 4096 map in a
development build, and a production load without `report` skips them.

## Question

A venue's light map drew black, and the only signal was a development warning in prose. It ran
before the direction's resample, so it missed the zero directions that the resample made. How do a
page, a test of a shipped build and a tool outside the browser learn what a light map holds, with
figures that agree? And what does a production build report?

## Rule

- A test asserts a code, never a phrase of a message.
- The page, the test and the tool take figures from one code. A count that a page warns about is
  then the count that a tool prints.
- A production load without a request does no per-texel work, and changes no picture.
- A proof bake or a page past its memory is a fault that a shipped build must show, so those
  warnings stay in every build.
- A zero-length direction in unlit space stays valid, as D-448 says.

## Data

| Measure | Figure | Run |
| --- | --- | --- |
| The reader's padding and resample, 4096 x 4096 `rgb8` with a 2048 x 2048 direction | 834 ms median, 594 ms least | A |
| The development checks of that load, without `report` | 376 ms median, 294 ms least | A |
| The checks with `report: true` | 556 ms median, 530 ms least | A |
| The first-use reader file after Brotli | 3,470 bytes at the base, 5,938 bytes here | B |
| The assets file after Brotli | 8,847 bytes at the base, 9,131 bytes here | B |

Run A: a Bun script outside the repository made the bench map and timed `readLightMapPayloads`
and `checkLightMapPayloads` seven times each, after the first run warmed them. It ran on one thread
in Bun 1.4.4 on a 14-core Apple M-series Mac, through the machine's job queue, while other jobs held
the load average between 28 and 38. So the times are high against D-447's 180 ms for a smaller
gutter on a quiet machine, and the ratios between the three rows say more than the times.

Run B: `bun run build` at the base commit e98468131 and at this branch, from the size report of
each. The page and the sketch worker files differ by under 20 bytes.

The bench map holds square charts of 200 texels with gutters of 56. That leaves 29% of its
radiance texels zero, all joined to the page's edge, and one zero texel inside each chart that the
padding fills.

## Look

No picture changes. The warnings print to the console and the report is data.

## Decision

- `packages/engine/baked-light/stats.js`, with a hand-written `stats.d.ts`, is the shared module.
  It is exported as `@null3d/engine/light-map-stats` and shipped like the level planner, and it
  imports nothing. It gives these figures and functions:
  - the zero radiance texels, and those in holes that lit texels enclose;
  - the direction's zero texels, its zero texels under lit radiance, its downward texels, its
    lengths, its texels off unit length by more than 2 steps, and each axis's range and mean;
  - the diff of two maps;
  - the memory of a load, with the engine memory's part and the JavaScript copies;
  - bilinear samples of either payload;
  - a JS copy of the shader's guarded direction weight.
- `errors/warnings.ts` holds the codes with their title, cause and fix, as `codes.ts` holds the
  errors, and no runtime file imports it. `errors/warn.ts` prints a warning and collects it.
- W1440 counts zero radiance texels in holes that lit texels enclose after the padding. Gutter
  joined to the page's edge does not count.
- W1441 counts zero-length direction texels at the direction level, after the padding and the
  resample, where the file's own radiance is lit. An all-zero direction file raises it too.
- W1442 counts direction file texels whose length lies more than 2 steps from 127.
- A development build raises those three, and so does any build for a load with `report: true`.
- W1444 marks `proofOnly: true`. W1445 marks levels that would pass the memory maximum or the
  texture budget. Every build raises both from the metadata, before the payloads download.
- The memory projection adds the engine memory's size, which bounds what it holds, and the levels
  of other light-map loads still in flight.
- `directionCheck` mirrors `lightMapUvCheck`: `'error'` refuses a W1441 or W1442 fault with E1434
  in every build, and `'off'` skips the direction checks.
- `LightMapData` gains `metadata`, the file's JSON frozen with every member kept, `report` and
  `warnings`.
- The two levels of a directional map are written straight into the one buffer that the upload
  takes. That drops two temporary arrays of the levels' size from the load's peak.

Rejected:

- Prose warnings. A test that matched a phrase broke when the words changed, and a reader could not
  look up a fault by name.
- The payload checks in every build. They read every texel, which a shipped page pays on each load
  for figures that nobody reads.
- Counting every zero radiance texel. Gutter between charts is zero by design, so a warning for it
  would fire on every healthy bake.
- Judging lit texels by the padded radiance. The padding's ring is not the bake's light, so a zero
  direction there is not a fault.
- A public figures API inside the engine's main entry. The module without imports serves a Node
  tool and a page alike, and a page that never asks for it downloads none of it.

## Consequences

- `docs/api/assets.md`, `docs/guides/baked-light-data.md` (the loading section and "What the
  loader checks") and E1434's cause and fix describe the options, the result and the codes.
- The develop skill's quick reference names `report`, `directionCheck`, `metadata`, `warnings` and
  the codes.
- `baked-light.test.ts`, `assets.test.ts`, `light-map-stats.test.ts` and `errors/release.test.ts`
  cover each function, option and code, the last on a production build of the loader.
- `tests/image/lightmap-inspector.spec.ts` asserts W1441, and the inspector page reads the shared
  module. The baked-light fuzz target runs the warnings and the report, with a seed whose metadata
  holds provenance members.
- [D-448](D-448-light-map-inspector-and-direction-warning.md) no longer rejects a public stats API.
