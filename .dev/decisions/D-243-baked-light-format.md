# D-243: One documented file format for baked probe grids and light maps

Status: decided by the helper of M3-E5, for the owner's review. Built: the reader, the writer, the
two loading calls, the tests and the guide, as the consequences list. Task: M3-E5.

Summary: A baked light file is JSON with the marker `null3d.baked-light`, a version and a kind. A
probe grid is version 1 and carries the values of `LightProbeGridData` as base64: its placement, its
coefficients and its two masks. A light map is version 2, and its radiance and direction travel as
binary payloads beside a small metadata file ([D-412](D-412-split-baked-light-format.md)). The
version is the major version, and a reader accepts the current one and the previous one
([D-461](D-461-baked-light-version-and-features.md)). The loader refuses a wrong version, an
unknown required feature, a wrong element count and a cut-short file with E1434, and its message
names the fault.

## Question

D-418's hook H6 asks for one documented format for baked probes and light maps. D-146 records that
the grid's format for a grid baked elsewhere becomes stable and documented. What does a file hold,
in what container, how is it validated, and how does the engine's own bake write it?

## Rule

- A file is JSON. Its members are:
  - `format`: the string `null3d.baked-light`.
  - `version`: the kind's major version. A probe grid takes 1 and a light map takes 2. A reader
    accepts its kind's current version and the previous one, and names the versions that it takes
    in its refusal ([D-461](D-461-baked-light-version-and-features.md)).
  - `kind`: `probe-grid` or `light-map`.
  - `requires`: optional. A list of feature names that a reader must understand. A reader refuses
    an unknown name and names it. A file without the list, or with an empty one, requires no
    feature.
  - `generator` and `extras`: optional and informational. `generator` names the tool that wrote
    the file, and `extras` is an object that the tool owns, such as the hashes of the files that
    the bake read. Reader code ignores both, and a load keeps them in the metadata.
- A `probe-grid` file holds `origin`, `spacing` and `counts`, each three numbers. It also holds
  `coefficients`: base64 of little-endian 32-bit floats. The probes run x fastest, then y, then z.
  Within a probe the order is L0, then L1 along y, z and x. These are the values of
  `LightProbeGridData`. Two optional members, `validity` and `skyVisibility`, hold one float from
  0 to 1 for each probe, in the same probe order. The optional `closed` is true for the grid of a
  room that sees no sky ([D-507](D-507-live-bounce-light.md)).
- A `light-map` file holds `width`, `height` and `encoding`, names its payloads with
  `radianceFile` and an optional `directionFile`, and takes the optional `scale`,
  `directionWidth` and `directionHeight`. The members and the payloads are
  [D-412](D-412-split-baked-light-format.md)'s.
- The reader checks each count against the file's own size and each limit against the engine's
  texture limits. A fault names itself. It may name the marker, the version, the kind, a required
  feature, the spacing, the counts, a size or an encoding. It may also name a count of floats or
  bytes, a payload that is not base64, or text that stops before its JSON is complete.
- The reader ignores members that it does not know, so a later version adds an informational member
  without breaking a reader that predates it. A member that a reader must understand is named in
  `requires` instead.
- `assets.loadLightProbeGrid` gives the options that `scene.setLightProbeGrid` takes, with the
  grid's texture already made. `assets.loadLightMap` gives the radiance as a texture and the
  direction as bytes. Both throw E1434 for a file that the engine cannot read.
- `assets.lightProbeGridFile` writes the file of a grid that `bakeProbes` made, so the engine's
  own bake and a bake elsewhere give one format. The writer and both readers load on first use.

## Why JSON

- A person who bakes light data in any language can write it with a JSON encoder and a base64
  encoder. A binary container needs a tool before the first file exists.
- The guide shows a complete file of each kind. Eight probes are 96 floats, and a 2 x 2 light map
  is 12 bytes, so both examples fit on a page. A reader can check its own baker against them.
- The faults that matter have plain names in a text file. A wrong version, a count that does not
  match and a file that stops early each print a sentence that a person can act on.
- Base64 keeps one value per element. A JSON number array for a 2048 x 2048 light map would hold
  millions of separator characters. Parsing it would hold a second copy of the numbers as
  JavaScript values.
- A light map's large values do not stay in the JSON. Its metadata is small, and its payloads
  download as binary files beside it ([D-412](D-412-split-baked-light-format.md)). A probe grid's
  values are small enough to stay as base64.

## Options rejected

- **A binary container with a JSON header.** Compact for a large light map, and a length word
  catches a cut-short file at once. But a person cannot read the metadata without a tool, and the
  guide cannot show a complete example. The first baker that another team writes also needs the
  container's rules twice, once for the header and once for the payload. The engine reads its
  large files (glTF, KTX2) in binary because other tools already write those formats. This format
  has no such tool.
- **PNG or KTX2 images inside a light map file.** The browser decodes them, and they compress
  well. But a PNG loses light above 1. An 8-bit texture cannot hold a bright window without a
  scale that the file would have to carry. A KTX2 file also needs the asset tool before a bake
  elsewhere can write one. A later version can add such a payload as its own encoding.
- **A separate file for the direction.** A light map and its direction describe one bake, and two
  files can drift apart. One metadata file names both and lets the reader check that both cover
  the same texels.
- **Members for `intensity` and `environmentWeight`.** Those are settings of the scene that reads
  the grid, not of the bake. A file that carried them would set the same grid brighter or dimmer
  for every page that loads it.
- **An exact version check.** Every file made today would stop loading at the next breaking
  change. The window of [D-461](D-461-baked-light-version-and-features.md) keeps them loading.

## M3-F1

A probe-grid file carries two more members: `validity` and `skyVisibility`, each base64 of one
32-bit float for each probe, from 0 to 1. A reader refuses a payload whose floats do not cover every
probe, and a value outside that range. A file that omits either member reads as a file without it:
every probe is valid, and none adds the live sky, because a grid that a bake wrote before the masks
existed counted the sky in its coefficients. Nothing read a baked light file before the first
release, 0.1.0, ships in M4 ([D-108](D-108-first-release.md)), so version 1 holds both members from
its first reader.

## Consequences

- Code: `packages/engine/src/scene/baked-light.ts`, the reader and the writer, `packages/engine/
  baked-light/payload.js`, the light map's metadata reader, and the base64 codec, which loads on
  first use.
- `assets` has `loadLightProbeGrid`, `loadLightMap` and `lightProbeGridFile`, and `LightMapData` is
  one of the engine's public types.
- An error code, E1434, names every fault of the format.
- The fixtures `tests/pages/assets/light/probe-grid.json` and `light-map.json` are the examples
  that the guide shows, and the writer must reproduce the grid fixture byte for byte.
- The engine's own bake writes the format through `LightProbeGridData`, so a change to the grid's
  values changes the file and the guide together.
- `docs/guides/baked-light-data.md` states the version window, `requires`, `generator` and
  `extras`.
