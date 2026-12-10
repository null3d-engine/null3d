# D-456: Light-map diagnostics and warning codes

Status: decided and built. The shared figures module, the load's `report`, `metadata`, `warnings`
and `directionCheck`, and the table of warning codes W1440 to W1446 are in the engine. The load
raises all but W1443 and W1446, whose raiser, the scene's lighting check, is pending. Task: none.

Summary: Engine warnings print as `null3D W14xx: <message>`, and a light map's load also returns
each as `{ code, message }`, so tests assert codes. The load keeps its metadata and gives a report
on request, from the shared light-map modules that `@null3d/engine/light-map-stats` exports. Every
build raises the proof-only and memory warnings. The payload checks cost about 0.1 s on a
4096 x 4096 map in a development build, and a production load without `report` neither downloads
nor runs them.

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
- A figure that a message states counts everything that the message names.

## Data

| Measure | Figure | Run |
| --- | --- | --- |
| The reader's padding and resample, 4096 x 4096 `rgb8` with a 2048 x 2048 direction | 266 ms median, 252 ms least | A |
| The development checks of that load, without `report` | 90 ms median, 83 ms least | A |
| The checks with `report: true` | 121 ms median, 117 ms least | A |
| The first-use reader file after Brotli | 3,470 bytes at the base, 5,476 bytes here | B |
| The checks file after Brotli, new | 2,380 bytes | B |
| The assets file after Brotli | 8,847 bytes at the base, 8,552 bytes here | B |
| The threaded engine core after Brotli | 623,989 bytes at the base, 624,346 bytes here | B |

Run A: a Bun script outside the repository made the bench map and timed `readLightMapPayloads`
and `checkLightMapPayloads` seven times each, after the first run warmed them. It ran on one thread
in Bun 1.4.4 on a 14-core Apple M-series Mac, through the machine's job queue. Other jobs held the
load average between 16 and 21.

The same script timed the code before the padding's list and the row-by-row count of holes, from
an export of the commit before, in turns with this code, two rounds each. The old code gave
medians of 268, 86 and 130 ms, then 266, 87 and 128 ms. This code gave the table's figures, then
272, 82 and 114 ms. So the counted arrays cost no time that the run can tell apart.

An earlier run, on a machine whose load average stood between 34 and 41, gave medians of 665, 241
and 352 ms. The padding's time then stayed far above the 180 ms of D-447, which read a map with
less gutter on a quiet machine. So the ratios between the three rows say more than the times: the
development checks take about a third of the padding's time, and the report about half.

Run B: `bun run build:check-size`, which builds this branch and main's commit e98468131 and
compares their size reports. The reader file grew by the level writers that left the assets file,
the memory figure, the dark-texel test, the direction's sRGB table and the metadata warnings'
messages. The checks, the
figures and their messages make up the new checks file. Other files moved by a few bytes as the
hashed names in them changed. The core gained its count of its heap's bytes in use and its memory
floor. The threaded core came out 357 bytes larger and the single-threaded core 576 bytes larger.

The bench map holds square charts of 200 texels with gutters of 56. That leaves 29% of its
radiance texels zero, all joined to the page's edge, and one zero texel inside each chart that the
padding fills.

## Look

No picture changes. The warnings print to the console and the report is data.

## Decision

- `packages/baked-light/` holds the shared modules, each with a hand-written declaration file.
  `packages/engine/baked-light/` holds a one-line re-export shim at each of their paths, and
  `@null3d/engine/light-map-stats` exports `stats.js`. `payload.js` imports nothing and holds what
  every load needs: the sizes of texels and levels, the dark-texel test, the memory of a load and
  the direction's sRGB table. `stats.js` imports `payload.js` alone, gives its public parts too,
  and holds the figures:
  - the zero radiance texels, and those in holes that lit texels enclose;
  - the direction's zero texels, its zero texels under lit radiance, its downward texels, its
    lengths, its texels off unit length by more than 2 steps, and each axis's range and mean;
  - the diff of two maps;
  - the report of a load, with the memory that it takes;
  - bilinear samples of either payload;
  - a JS copy of the shader's guarded direction weight.
- A test checks each declaration file that the package ships against its module both ways: the
  values that each exports, and the types of each value. A second test plants faults in a copy of
  the files, which the check must find.
- The memory's `hostBytes` counts every array that the load makes on the JavaScript heap, each at
  the most it can take. It counts the payloads, the padding's mask, copy and list of unlit texels
  for each payload, the resampled direction and the level buffer. A load that measures adds its
  masks of zero and lit texels and its count of holes. A test wraps the
  constructors of the arrays and finds the bytes that a load makes equal to the figure, for a map
  with one lit texel. W1445's message states the figure.
- The map's sizes alone set the most that each array of a load takes. The padding keeps one list
  with a slot for each unlit texel, at most one fewer than the texels, which holds every ring in
  turn. The count of enclosed holes walks the rows in order
  and keeps the runs of zero texels of two rows, so its memory grows with the page's width alone.
- `errors/warnings.ts` holds the codes with their title, cause and fix, as `codes.ts` holds the
  errors, and no runtime file imports it. `errors/warn.ts` prints a warning and collects it.
- A radiance texel is zero when its three color channels are, a negative zero included, and its
  alpha does not count. The padding and the figures share that one test, so the padding fills
  exactly the texels that the figures count.
- W1440 counts zero radiance texels in holes that lit texels enclose after the padding. Gutter
  joined to the page's edge does not count. A hole that no mesh samples does no harm, so the message
  names the asset tool's report with meshes as the exact check. Zero texels join through the texels
  beside them across and down, not through corners. A chart's rim drawn with diagonal steps seals
  the space inside it, so a corner between two rim texels does not make a hole into gutter.
- W1441 counts zero-length direction texels at the direction level, after the padding and the
  resample, where the file's own radiance is lit. An all-zero direction file raises it too. The
  message says what such a texel draws under the shader's guard: light as if it fell straight onto
  the surface, without the normal map's relief.
- A direction texel lies under lit radiance when any part of a lit radiance texel overlaps it.
  Both payloads span the same page, so a direction of any size maps onto the radiance with no
  rounding rule of its own, coarser or finer. A surface on any part of a lit texel reads the
  direction texel over that part, so a zero one there loses the relief. A test holds a 5 x 1 map
  lit in its middle texel alone, under a 2 x 1 direction whose zero texel lies over half of the
  lit one.
- W1442 counts direction file texels whose length lies more than 2 steps from 127.
- A development build raises those three, and so does any build for a load with `report: true`.
- The checks, the figures and their messages load as a file of their own, on the first load that
  measures its payloads: one with `report: true`, any load in a development build, and a load with
  `directionCheck: 'error'` of a map with a direction. The reader keeps the metadata, the W1444
  and W1445 checks and the memory figure. So a production page that loads a light map without a
  report downloads none of the figures.
- W1444 marks `proofOnly: true`, and any other value raises nothing. W1445 marks levels that would
  not fit. Every build raises both from the metadata, before the payloads download.
- The engine core counts the bytes that its heap's live allocations hold. From that it gives the
  room that a large request can still take. The room is the memory maximum, less the heap's start,
  the pages it keeps for small requests, its held block and the bytes in use. W1445 fires when the
  map's levels and those of other light-map loads in flight pass that room. An engine without a
  maximum has no room figure, and the check is skipped. The levels in flight sit in one ledger for
  each engine's texture store, so every loader on one engine counts the loads of the others.
- W1445 also weighs three figures against the texture budget: this map's GPU bytes, those of the
  light-map loads in flight, and the core's memory floor. The floor is the GPU bytes that the
  engine's textures take once the budget has dropped every level that it can. The budget drops
  levels only of textures from files, which the page can load again. It keeps every level of a
  light map, so no drop can make room under the floor.
- The core's floor stops each texture where the budget's drop rule stops it. The rule allows at
  most three drops. It drops only a 2D texture of two levels or more that holds at least 64 KiB.
  The next size must also split into whole blocks of its format. The budget's drop check runs the
  same rule, so the two cannot part.
- A texture that the page cannot load again, such as a light map or one that a sketch makes from
  data, counts whole in the floor. A hidden texture that a load again fills counts in its owner's
  place, which it takes when it swaps in.
- The light maps that the engine holds are inside the floor, so the loader keeps no list of them.
  Its ledger holds only the loads in flight. It gives their bytes back in the same task that makes
  their textures, so no map counts twice.
- W1445's figures are the engine's own. The docs say that they leave out what the browser and the
  device hold besides, such as a driver's copy of an upload.
- Warning codes take numbers that no error code holds, so a number names one fault. A test checks
  both tables.
- `sampleDirection` takes the map's encoding and gives the value that the shader reads from the
  texture. An `rgb8` map's axis goes through the closest sRGB byte, and a half-float map's through
  the nearest half float. The loader writes its levels from the same table.
- `directionSrgbBytes` gives each caller a copy of that table. The engine and the samplers read
  the module's own table, which the package's export does not give, so a page's write to its copy
  changes no level that the engine writes.
- The writers of the light map's levels and textures live in the first-use reader, so the assets
  file that every page loads holds none of them.
- `directionCheck` mirrors `lightMapUvCheck`: `'error'` refuses a W1441 or W1442 fault with E1434
  in every build, and nothing else, and `'off'` skips the direction checks.
- `LightMapData` gains `metadata`, the file's JSON frozen with every member kept, `report` and
  `warnings`.
- The two levels of a directional map are written straight into the one buffer that the upload
  takes. That drops two temporary arrays of the levels' size from the load's peak.

Rejected:

- The engine memory's size as the memory in use. The memory never shrinks, so after a large load
  its size stays near the maximum and W1445 would fire on every later map.
- The texture memory in use against the budget. Textures from files drop levels to make room, so
  their bytes are no fault of the map.
- The map's own levels alone against the budget. Two maps that each fit can pass it together, and
  no warning would come.
- The light maps that the loader made, from a list of its own, against the budget. A page's data
  textures and its file textures at their floor fill the budget too. So a page with large data
  textures and one light map passed the budget with no warning.
- A count of the textures that the page cannot load again. That count fell short, since the budget
  also keeps the levels that three drops leave, and every level of some file textures. These are
  textures under 64 KiB, of one level, cubes, 3D textures, and those whose next size splits into no
  whole blocks.
- Prose warnings. A test that matched a phrase broke when the words changed, and a reader could not
  look up a fault by name.
- The payload checks in every build. They read every texel, which a shipped page pays on each load
  for figures that nobody reads.
- Counting every zero radiance texel. Gutter between charts is zero by design, so a warning for it
  would fire on every healthy bake.
- Judging lit texels by the padded radiance. The padding's ring is not the bake's light, so a zero
  direction there is not a fault.
- Matching the grids by texel centers: a coarser direction texel under light when it holds a lit
  radiance texel's center, a finer one when its own center falls on a lit texel. Each texel then
  meets one texel of the other grid on each side, so a zero direction texel over part of a lit
  texel can go uncounted, though a surface there reads it.
- A public figures API inside the engine's main entry. The module without imports serves a Node
  tool and a page alike, and a page that loads no baked light file downloads none of it.
- The checks in the reader's own file. A production page that loads a light map would download
  the figures and the messages without running them. The bundler keeps a whole module in one
  file, so the figures that only the checks read moved to `stats.js`, and the reader imports
  `payload.js` alone. A development page makes one more request.
- A figure of the copies alone, with the working arrays left out. W1445 would state a part of the
  heap's use as the whole.
- Lists of numbers that grow as the padding's walk and the hole count need them. Their size
  depends on the texels' values and on the browser, so no figure could count them.

## Consequences

- `docs/api/assets.md`, `docs/guides/baked-light-data.md` (the loading section and "What the
  loader checks") and E1434's cause and fix describe the options, the result and the codes.
- The develop skill's quick reference names `report`, `directionCheck`, `metadata`, `warnings` and
  the codes.
- `baked-light.test.ts`, `assets.test.ts`, `light-map-stats.test.ts` and `errors/release.test.ts`
  cover each function, option and code, the last on a production build of the loader, whose strict
  load fetches the checks file. `assets.test.ts` loads two maps that each fit the texture budget
  and pass it together. It also loads a map without a direction beside one with a direction, and
  a data texture beside a map. Then it destroys them and loads again. `errors.test.ts` checks that
  no warning takes an error's number. The core's heap tests check its count of the bytes in use
  and the room.
- The core's budget tests drain a mix of textures under a budget of one byte. The memory left
  then equals the floor that the core gave before the drops. They also check the textures that
  the floor holds whole: a cube, a 3D texture, a texture of one level, and one whose next size
  splits into no whole blocks. The drop check refuses each of these too.
- `tests/image/lightmap-inspector.spec.ts` asserts W1441, and the inspector page reads the shared
  module. The baked-light fuzz target runs the warnings, the report, a strict load and the shared
  figures on payloads that it makes from each case, with a seed whose metadata holds provenance
  members.
- [D-448](D-448-light-map-inspector-and-direction-warning.md) no longer rejects a public stats API.
