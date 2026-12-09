# D-412: A split baked light format and engine-side texture assembly

Status: decided and built. `assets.loadLightMap` reads version 2 light maps. Their metadata is a small file, and their radiance and direction payloads are binary files beside it. `textures.fromData` takes an `rgb8` source and `flipY`. `assets.loadJson` warns in development builds above 1 MiB. Task: progressive asset loading.

Summary: A host that shipped an 84 MB baked light JSON saw the loader stall during its parse and again while expanding texels. The format now splits into a small metadata file and binary files that download beside it, and the engine assembles the textures. No host loop expands RGB or flips rows for a documented format.

## Question

A baked light map that covers a large room arrives as one JSON file. It holds a 4096 x 4096 rgb8 radiance and a 2048 x 2048 direction payload in base64. The page waits while the JSON downloads and parses. It waits again while the host expands RGB to RGBA and flips the rows in JavaScript. A loading bar stops during both steps. How does the engine read such a map without a large text parse and without a host loop for each texel?

## Rule

- No start parses a multi-megabyte JSON file for a format that the engine documents. Large values travel as binary files beside a small metadata file.
- Every download that a loading call makes feeds `assets.onProgress`, whatever the asset type. A page can draw the whole load as bytes.
- The engine assembles a documented format's textures. A host does not run a per-texel loop to expand or flip data that the engine takes.
- The engine's textures hold the same texels that the file gives. A direction of another size blends its axes at the texels of the light map texture's second mip level.
- Small assets keep their present behavior and their present cost.

## Data

The report that asked for this change measured the stall in a pool game. Its bake was one 84 MB JSON file: a 4096 x 4096 rgb8 radiance and a 2048 x 2048 signed direction payload, both base64. The loader froze for several seconds while the JSON downloaded and parsed. It froze again while the host expanded RGB to RGBA and flipped the rows. The host's manual expansion visited 16.7 million texels.

No benchmark compares the two formats in the engine. The engine has no baked light map of that size, and the change adds no work to a frame. The tests check assembly. `packages/engine/src/scene/baked-light.test.ts` reads the split fixture and its payloads. `packages/engine/src/scene/assets.test.ts` checks the texture data, the direction hash and one progress event for each part.

## Look

The two formats draw the same light, because the engine builds the same textures from the same texels. A direction payload smaller than the radiance is sampled with bilinear weights, which blends the axes between direction texels. It looks smoother than the nearest texel's direction.

An `rgb8` map at any `scale` keeps its 8-bit sRGB texture. Each material that maps it multiplies its light map intensity by the scale. The sampler decodes sRGB to linear before it filters, and the multiply is linear. So the light matches a texture of scaled linear values.

`tests/image/lightmap-direction.spec.ts` measures it on WebGPU, compatibility mode and WebGL2. A map at scale 0.261 draws the same frame as the map at scale 1 with an intensity of 0.261. The mean and the largest channel difference are both 0. Against the same radiance in scaled half floats, the mean difference is 0.005 to 0.0065 of an 8-bit step, and the largest is 1 step.

Neither option looks better, and the 8-bit texture takes half the memory. An `rgba16float` map stores its values times the scale, so a bright window does not clip.

## Decision

- A light map is version 2 of the baked light format. Its metadata names `radianceFile` and `directionFile`, which are binary files relative to the metadata. Probe grids stay at version 1, with their base64 payloads in the JSON.
- The engine has no public release, so a version 1 light map never shipped and the reader keeps no legacy for it. The reader's window is one wide today: it takes version 2, and its oldest readable version is 2. [D-461](D-461-baked-light-version-and-features.md) makes the check a window, so the next breaking change keeps version 2 loading beside the new version. A version outside the window is refused with E1434, and the message names the file's version and the versions that the kind takes.
- A file may name a feature that a reader must understand in `requires`, and a reader refuses an unknown name with a message that names it. Informational additions travel under `generator` and `extras`, which readers ignore ([D-461](D-461-baked-light-version-and-features.md)).
- `textures.fromData` takes `sourceFormat: 'rgb8'` and `flipY`. An `rgb8` source expands into engine memory as it copies. The host therefore does not allocate a four-channel buffer for a large payload. `flipY` turns rows in the core, so the host does not copy or reverse them. The file's rows are in the engine's order. A bake that numbers rows from the bottom turns them over as it writes; the loader never flips.
- `assets.loadJson` warns in development builds above 1 MiB. Production builds leave the warning out.
- An `rgb8` light map loads as `rgba8unorm` in sRGB at any `scale`, and the texture keeps the scale. A 4096 x 4096 map with its direction takes 80 MiB at any scale. The game that asked for this bakes at scales of 0.261 and 0.203.
- Every write of a material's light map intensity multiplies by the texture's scale: the creation, `set`, `setUniform` and a property animation. A material's `setMaps` writes it again for a light map of another scale, from the intensity that the page set ([D-438](D-438-material-maps-in-place.md)). `LightMapData.scale` gives the file's scale.
- An `rgba16float` map multiplies its half floats by the scale as the texture is made. Its texels already hold light above 1, so the multiply costs no memory, and the material's intensity stays as the sketch gave it.
- On WebGL2 some drivers keep a struct's floats at half precision (hard rule 23). The intensity times the scale must stay from about 6.1e-5 to 65504. Development builds warn once per material when it falls outside, in either direction.

Rejected:

- Keeping version 1 light maps as well. It would keep the base64 decode and a second reader path for a format that never shipped.
- Expanding RGB to RGBA in the host. That loop is the stall, and it belongs to the engine when the engine documents the format.
- Storing the direction at its own size. A material reads the radiance and the direction through one texture array and one binding, so both textures share one size, format and color space. The engine samples the direction to the light map texture's second mip level instead: half the radiance's sides, or 1 where a side is 1.
- A nearest sample of a smaller direction. A direction is a smooth field, and bilinear blending looks better at the same cost in a start.
- Storing an `rgb8` map at a scale other than 1 as `rgba16float`. It doubles the texture's memory: 160 MiB for a 4096 x 4096 map with its direction, against 80 MiB. The 8-bit texture and the material's intensity draw the same light to within one 8-bit step.
- Applying an `rgba16float` map's scale in the material too. The half floats already hold the range, and a scale far below 1 in the material's row would meet the half-precision limit on WebGL2.

## Consequences

- `docs/guides/baked-light-data.md` describes both versions, the split payloads, `scale` and the direction sampling.
- `docs/api/assets.md` and `docs/concepts/assets.md` state how large data travels and why a large JSON file stalls a start.
- `docs/api/textures.md` documents `sourceFormat` and `flipY`, with the source size and the cost of each.
- The E1434 fix in `packages/engine/src/errors/fixes.ts` names version 2 light maps and describes the current format of each kind.
- A light map's radiance and direction count in the setup's texture decode and upload phases, as `loadTexture` does.
- No demo shows a baked light map, so no demo or reference picture moves.
