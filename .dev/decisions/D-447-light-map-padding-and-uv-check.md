# D-447: Mip-safe light map padding, and a cheap check of the light map coordinates

Status: decided. `assets.loadLightMap` pads each lit island at load, and `assets.loadGltf` counts
triangles whose second texture coordinates have no area. Task: none.

Summary: A light map's build extends each lit island's edge into the unlit space by a ring of 8
texels at the radiance's resolution, and half as many for the direction, in memory alone. A
development build also counts collapsed second-coordinate triangles on the glTF worker and logs one
warning per load. A 4096 x 4096 rgb8 map with a 2048 x 2048 direction pays about 180 ms and 80 MiB
of memory for the padding, of which the padded direction array stays with the loaded map, and the
check costs about 5 ms for each million triangles.

## Question

A venue's light map drew black spots on its floor at every change of scene light, probe grid and
direction. The spots disappeared when the radiance payload was replaced with a uniform white map,
so the engine samples dark texels: the model's `TEXCOORD_1` has triangles whose corners collapse
onto a line, and a headless island pack left many corners on top of each other. How does the engine
keep a near miss around a chart edge from drawing black, and how does it report a chart that a bake
placed wrongly, without paying for the report on every load?

## Rule

- The downloaded payloads, their format and their bytes do not change. Padding is in memory.
- The same payload and setting give the same texture bytes on every machine.
- The padding is a setting with a conservative default. A ring of 8 texels at the radiance's
  resolution, and half as many for the direction, serves the mip levels that a texture samples.
- The engine owns the padding, so every venue and every later game gains it. The venue pipeline
  does not pad at compose time.
- The coordinate check uses the file alone, never a light map's contents. It costs one pass over
  the triangles' second coordinates, and no more, because an asset test can turn it into an error.
- One warning per load names the nodes and counts. A black patch is traced early with a uniform
  white map, which is the negative control for this class of fault.

## Data

| Measure | No padding | Padding, ring 8 | Device |
| --- | --- | --- | --- |
| Time to read a 4096 x 4096 rgb8 map and its 2048 x 2048 direction, with charts over about 88% of the page | under 1 ms | about 180 ms | Mac, Bun 1.4.4 |
| Memory during that pad | none | about 80 MiB: 48 for the radiance copy and 16 for its mask, which are freed after the build, and 12 for the padded direction and 4 for its mask, of which the direction stays with the loaded map | Mac, Bun 1.4.4 |
| Time to count collapsed triangles, for each million triangles | none | about 4.6 ms | Mac, Bun 1.4.4 |

How the data was produced: a Bun script drove `readLightMapPayloads` on a made 4096 x 4096 rgb8
radiance of 64 x 64 texel charts with a four-texel gap, and a 2048 x 2048 direction of 32 x 32
texel charts, five runs after a warm-up. A second script timed the count over a million triangles.
The figures are the same order as the texture build's own per-texel work, and they happen once per
load, off the frame loop. The download of the payloads remains the larger cost.

## Look

The padded texture draws the chart's edge at a sample that would otherwise read the black unlit
space. A lit texel keeps its value, so a frame changes only where it sampled pure black before.
The radiance ring takes the rounded average of the filled neighbors in the payload's own storage,
so two charts that share a gutter blend rather than pick one chart's color. A direction copies the
nearest filled unit vector, because an average of directions is not a unit vector. An 8-bit
radiance averages its sRGB bytes rather than linear light: the ring only keeps black out of the
samples beside an island, and a linear average would cost a table lookup for each channel of each
ring texel. The sampler decodes each padded texel to linear light anyway when it filters.

## Decision

- `assets.loadLightMap` takes `padding`, the ring in texels at the radiance's stored resolution.
  The default is 8. The direction's ring is half as many texels, rounded up, at the direction
  level; a payload of another size takes a ring scaled to its own resolution. A ring of 0 keeps the
  file's bytes. The loader refuses a value that is not a whole number of 0 or more with E1208,
  before it downloads.
- A texel is unlit when its three color channels are zero, or, for a direction, when its three
  axes are zero, which no unit vector gives. The pass reads only the payload and writes only the
  unlit texels, so it is deterministic. A map with no unlit texel, or none lit, keeps the file's
  bytes and copies nothing.
- The ring is applied to the direction at the payload's own size, scaled to the direction level,
  before the engine resamples it. A resample therefore keeps the ring beside each island instead
  of blending the black gutter into it.
- The coordinate check counts the triangles of a primitive's `TEXCOORD_1` whose cross product is
  no more than 1e-5 of its longest edge, squared. That ratio is the sliver's height against its
  base, so the check needs no scale of the coordinates. The parser counts on the glTF worker, and
  the loader reads the counts: the sketch thread makes no pass over the file.
- `assets.loadGltf` takes `lightMapUvCheck`: `'warn'` logs one warning per load with the node names
  and counts, `'error'` refuses the file with E1416, and `'off'` skips the check. A development
  build checks for `'warn'`, and a release build checks nothing for `'warn'` or `'off'`. `'error'`
  checks in either build, for an asset test.
- The check does not find overlapping charts. Finding them needs a map of every triangle's place
  in the atlas, which costs more than a load may pay, and the collapsed-triangle check finds the
  fault that the venue reported.

Rejected:

- Padding in the venue's compose step. It repairs one venue, while every venue and every later
  game has the same fault.
- A new payload or metadata member that holds the padding. It changes the bytes that a page
  downloads, and an old bake would gain nothing.
- Padding that writes into the downloaded buffer. A page or an add-on that reads the payload
  after a load would see different bytes from the file's.
- A ring of 16 or more by default. A mip level averages four texels of the level below, so eight
  texels cover three halvings at the radiance's resolution, which is the range a stray sample
  reaches in practice. A larger ring costs memory and load time for no visible gain.
- A check that every mesh with a light map pays at first draw. The map's binding is the sketch's,
  so the engine cannot know it there without a pass over the scene on the thread that draws.
- Overlapping-chart detection in the same pass. Its cost grows with the triangles' places in the
  atlas, not only with their count.
- A light map debug view that draws the coordinates as colors, as part of this check. Its shader
  and material branch were not cheap, and the uniform white map already tells a black patch from
  the scene's light. The development views of [D-451](D-451-light-map-debug-views-and-switches.md)
  later took that cost, and show the sampled light, its direction and its zero texels. A view of
  the raw coordinates is still not built, since the collapsed-triangle count finds the fault that
  it would show.

## Consequences

- `docs/guides/baked-light-data.md` states the padding, the `lightMapUvCheck` option and the
  uniform white map as the first test of a black patch.
- `docs/api/assets.md`, `assets.loadLightMap`'s doc comment and the develop skill's quick reference
  name `padding` and `lightMapUvCheck`. `bun run api:update` writes the API snapshot again.
- E1416's page and fix name the coordinates that `lightMapUvCheck: 'error'` refuses.
- The unit tests cover the radiance and direction pads, determinism, a ring of 0, an all-lit and an
  all-black map, the direction's half ring, and the parse's counts. The loader test covers the
  warning, the error and the off setting. The browser test `lightmap-padding.spec.ts` draws the
  fixture on each GPU path: the padded frame is lit and the unpadded one is black, and the model
  with `lightMapUvCheck: 'error'` is refused with E1416.
- The baked light module grows by about 820 bytes after Brotli, and the glTF loader's modules by
  about 1.8%. A commit that lands the growth carries the size trailers that the size check asks
  for.
- No demo draws a baked light map, so no reference picture moves.
