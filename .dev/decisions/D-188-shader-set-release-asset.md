# D-188: The shader set ships as a release asset, not in the package

Status: decided and built. Task: none.

Summary: The engine package does not ship the built shader modules, about 4,200 MiB in 7,902 files: each release publishes them as one Brotli-compressed tar. A deterministic tar writer gives the same bytes for the same tree, and the package carries the asset's name, address and SHA-256. The plugin downloads the asset, or builds the set locally when the download cannot be had.

## Question

How does a release deliver the built shader set without the npm package's size limit and its 116 MiB install? How does the package name the exact bytes that it trusts?

## Rule

- The asset must be one file per release, with a fixed name and a SHA-256 that the package records.
- The same tree must give the same bytes on every machine.
- The package must still type check a project without the asset.
- The release must not build the asset twice, because two builds can differ.

## Data

| Measure | Value |
| --- | --- |
| The built modules | 4,196 MiB in 7,902 files: 7,662 JavaScript and 240 TypeScript (release 0.3.5) |
| The archive at Brotli quality 11 | 42.8 MiB (release 0.3.5). One core writes such a set in 43 minutes (run 50936226327) |
| The longest module name | 146 bytes |
| A ustar name field | 100 bytes |

The longest module name is `shaders-area-lights-and-bump-and-coat-sheen-and-coverage-and-displacement-and-morph-and-skinning-and-transmission-glsl-draw-index-tone-map-half.js`, at 146 bytes. The names have no slash. A ustar header can hold a long name only in two fields. It splits the name at a slash into the name and prefix fields. A flat name cannot be split, so `tar --format=ustar` refuses the set. The tool writes a GNU long-name entry, which GNU tar, bsdtar and the common tar libraries read.

## Decision

`tools/shader-artifact.ts` writes the asset and the record. The asset is `<tag>-shaders.tar.br`. The tar holds the shader modules at the root, sorted by name. The owner and group are zero, the modification time is the epoch, and the mode is the file's own. The stream is Brotli-compressed at quality 11 with a 22-bit window. The tar is cut into pieces of 64 MiB, and each core compresses one at a time. Brotli's stream offset setting makes the joined pieces one stream, which every decoder reads. The last piece is never empty, because an empty one adds a byte after the stream's end, and a streaming decoder then stops at random. The tool unpacks the finished archive and compares it with the tar. The set of release 0.3.5 is about 4,200 MiB, and one core took 43 minutes to compress as much. On four cores, pieces of that set compressed 3.2 times as fast as on one. Each piece starts with an empty window, which adds about 3 MB to an archive of 45 MB. A small tar writer in the tool keeps these values fixed. The bytes then do not depend on the machine's tar or on the file times.

The Vite plugin unpacks the asset with a tar reader of its own, in `packages/vite-plugin/src/engine-shaders.ts`. It reads the GNU long-name entry and a pax header's `path`. A reader that skips the long-name entry writes a file named `@LongLink` and cuts each long name to 100 bytes. Unpacked that way, the 0.1.0 asset gives 7,850 files for the set's 8,146. The 675 files whose names pass 100 bytes are missing, and 379 cut names stand in their place. A device that needed one fetched an address that the build did not hold. The writer's unit test reads its archive with the plugin's reader, so the two keep one form. The unpacked folder's marker, `.complete-2`, names the reader's version: a folder that another version unpacked is downloaded and unpacked again.

The record is `packages/engine/lib/shader-artifact.json`, with the tag, the file name, the release address and the SHA-256, each on one line in that order. The release job writes the archive, measures its hash and passes the hash to the npm job as a job output. The npm job writes the record from that hash and never rebuilds the archive, so the bytes and the hash cannot disagree.

All public packages share one version, and one Release per version carries the asset for all of them. There is no per-package Release. The asset sits on the same Release as the skill zip files, in the `null3d-engine/null3d` repository.

The engine package's `files` list removes the built shader JavaScript: `shaders*.js`, `shader-features.js` and `shader-paragraphs-*.js`. The declarations stay, so a project's type check passes. The engine's generated constants modules, `core.js` and `gpu.js`, stay in the package. They are code of the engine, not shader modules, and the local build of the shader set cannot make them.

## Consequences

- `tools/lib/packages.ts` requires a declaration for each generated TypeScript module instead of a JavaScript file, and refuses a tarball that holds a built shader module.
- The pack keeps `lib/shader-artifact.json` across the compile step, which rebuilds `lib/`.
- The release job's time limit is 90 minutes. The compression takes about a quarter of an hour, and a build of every shader takes longer when the shader cache is lost.
- The project needs the null3D Vite plugin to resolve the engine's generated imports, because the package does not carry the shader modules. A project without the plugin cannot draw.
