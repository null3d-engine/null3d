# D-412: A split baked light format and engine-side texture assembly

Status: decided and built. `assets.loadLightMap` reads version 2 light maps. Their metadata is a small file, and their radiance and direction payloads are binary files beside it. `textures.fromData` takes an `rgb8` source and `flipY`. `assets.loadJson` warns in development builds above 1 MiB. Task: progressive asset loading.

Summary: A host that shipped an 84 MB baked light JSON saw the loader stall during its parse and again while expanding texels. The format now splits into a small metadata file and binary files that download beside it, and the engine assembles the textures. No host loop expands RGB or flips rows for a documented format.

## Question

A baked light map that covers a large room arrives as one JSON file. It holds a 4096 x 4096 rgb8 radiance and a 2048 x 2048 direction payload in base64. The page waits while the JSON downloads and parses. It waits again while the host expands RGB to RGBA and flips the rows in JavaScript. A loading bar stops during both steps. How does the engine read such a map without a large text parse and without a host loop for each texel?

## Rule

- No start parses a multi-megabyte JSON file for a format that the engine documents. Large values travel as binary files beside a small metadata file.
- Every download that a loading call makes feeds `assets.onProgress`, whatever the asset type. A page can draw the whole load as bytes.
- The engine assembles a documented format's textures. A host does not run a per-texel loop to expand or flip data that the engine takes.
- The engine's textures hold the same texels that the file gives. A direction of another size blends its axes at the radiance's texels.
- Small assets keep their present behavior and their present cost.

## Data

The report that asked for this change measured the stall in a pool game. Its bake was one 84 MB JSON file: a 4096 x 4096 rgb8 radiance and a 2048 x 2048 signed direction payload, both base64. The loader froze for several seconds while the JSON downloaded and parsed. It froze again while the host expanded RGB to RGBA and flipped the rows. The host's manual expansion visited 16.7 million texels.

No benchmark compares the two formats in the engine. The engine has no baked light map of that size, and the change adds no work to a frame. The tests check assembly. `packages/engine/src/scene/baked-light.test.ts` reads the split fixture and its payloads. `packages/engine/src/scene/assets.test.ts` checks the texture data, the direction hash and one progress event for each part.

## Look

The two formats draw the same light, because the engine builds the same textures from the same texels. A direction payload smaller than the radiance is sampled with bilinear weights, which blends the axes between direction texels. It looks smoother than the nearest texel's direction. A `scale` other than 1 keeps light above 1 in `rgba16float`, so a bright window does not clip.

## Decision

- A light map is version 2 of the baked light format. Its metadata names `radianceFile` and `directionFile`, which are binary files relative to the metadata. Probe grids stay at version 1, with their base64 payloads in the JSON.
- Version 1 light maps are retired. Their base64 payloads are the cost that this change removes, and keeping their reader would keep a second assembly path and its tests. The reader refuses one with E1434, and the message tells the bake tool to write the split format. Probe grids are unchanged, because the engine's own `bakeProbes` writes them and a grid is small.
- `textures.fromData` takes `sourceFormat: 'rgb8'` and `flipY`. An `rgb8` source expands into engine memory as it copies. The host therefore does not allocate a four-channel buffer for a large payload. `flipY` turns rows in the core, so the host does not copy or reverse them.
- `assets.loadJson` warns in development builds above 1 MiB. Production builds leave the warning out.

Rejected:

- Keeping version 1 light maps as well. It would keep the base64 decode and a second reader path for a format that a bake tool can regenerate.
- Expanding RGB to RGBA in the host. That loop is the stall, and it belongs to the engine when the engine documents the format.
- Storing the direction at its own size. A material reads the radiance and the direction through one texture array and one binding, so both textures share one size, format and color space. The engine samples the direction to the radiance's size instead.
- A nearest sample of a smaller direction. A direction is a smooth field, and bilinear blending looks better at the same cost in a start.

## Consequences

- `docs/guides/baked-light-data.md` describes both versions, the split payloads, `scale`, the direction sampling and the migration from version 1.
- `docs/api/assets.md` and `docs/concepts/assets.md` state how large data travels and why a large JSON file stalls a start.
- `docs/api/textures.md` documents `sourceFormat` and `flipY`, with the source size and the cost of each.
- The E1434 fix in `packages/engine/src/errors/fixes.ts` names version 2 light maps and the retired version 1.
- A light map's radiance and direction count in the setup's texture decode and upload phases, as `loadTexture` does.
- No demo shows a baked light map, so no demo or reference picture moves.
