# D-432: Pad a model's textures and keep every other byte

Status: decided and built. `bunx @null3d/cli assets pad` copies a model's buffer views. It writes only the images that the fill changes, each in its own format.

Summary: The pad command copies a model's bytes and changes only its padded images, so its geometry, names and unknown extensions stay. Version 4.5.1 of glTF-Transform refuses `KHR_meshopt_compression` files and drops extensions that it does not know. A padded JPEG stays a JPEG: the lantern's color map takes 1.0 MB, against 4.9 MB as a PNG.

## Question

A game's models come from its own tools, with their geometry compressed and checked. Their textures still have black space between their UV islands, which shows as dark seams at a distance. How does the asset tool fill that space without touching the geometry? And in what format does it write an image that changes?

## Rule

- A model's positions, normals, texture coordinates and indices decode bit for bit the same after the pass.
- Its node names, accessors and vertex order stay as they are.
- An image that the fill does not change keeps its bytes. A model whose images all keep their bytes keeps its file byte for byte.
- An image that changes keeps its size and its format. Where the format allows it, its island texels keep their values.

## Data

| Measure | Copy the buffer views | Write through glTF-Transform 4.5.1 |
| --- | --- | --- |
| A file that requires `KHR_meshopt_compression` (BoomBox compressed by meshopt, under that name) | Pads 2 of 4 images. 5 of 5 accessors decode the same. The compressed views move 3,463,340 bytes toward the start, a whole number of 4-byte steps | Refuses the file: "Missing required extension" |
| A node extension that the library does not know (`VELVET_seat` on the test's chair) | Kept | Dropped, with a warning, and gone from `extensionsUsed` |
| The test's chair, plain and compressed by meshopt (`EXT_meshopt_compression`) | 10 of 10 accessors decode the same. Base color pure black 6.553% to 0% | The compressed views come back byte for byte, from the same encoder and settings |

| Image | As a JPEG of quality 95 | As a lossless PNG |
| --- | --- | --- |
| The lantern's color map, 2048 x 2048, a JPEG of 984.4 KB | 1.0 MB; island texels move 0.52 on average and 16 at most, of 255 | 4.9 MB |
| The lantern's ORM map, 2048 x 2048, a JPEG of 566.0 KB | 732.7 KB; island texels move 0.68 on average and 28 at most | 3.7 MB |

How the data was produced: each run is `bunx @null3d/cli assets pad` on this branch, on a Mac, with other builds running beside it. The inputs are these:

- the test's chair fixture, which `packages/cli/src/assets/pad.test.ts` builds;
- the Khronos BoomBox sample, and a copy of it that glTF-Transform compressed by meshopt, renamed to `KHR_meshopt_compression`;
- the creek's raw lantern scan from the sample content.

The accessor hashes come from each file decoded with glTF-Transform, before and after. The round trips read each file with the tool's glTF reader, then write it with `writeBinary`. The PNG sizes come from the tool's PNG encoder on the padded JPEG's pixels. Sizes count 1,024 bytes to the KB.

## Look

The fill is the one that `assets optimize` uses ([D-18](D-18-asset-tool.md)), so both commands give the same look. A JPEG loses a little detail on its islands in the second encode, which the report measures. A lossless PNG would keep that detail, at about five times the download.

## Decision

The command reads the model with glTF-Transform only to find each image's UV islands. It then copies the file's bytes itself:

- A binary glTF file keeps each buffer view's bytes in their order, and only the views of new images change.
- The data after a new image moves by a multiple of four bytes. So every accessor and compressed view keeps its alignment.
- The JSON changes only in the moved offsets and lengths, under both names of meshopt's extension. The rest of its text stays as it is, so a value such as `-0` keeps its sign.
- A `.gltf` file whose images are files of their own keeps its JSON and its `.bin` byte for byte. The new images replace their files beside the copy.
- An image in a data address takes a new address, and nothing else in the JSON changes.

An island is the texels whose centers the triangles cover, and both commands keep their colors.

The fill copies outward every texel that a triangle touches, with two exceptions. It skips a black texel whose center no triangle covers, and a black edge texel beside a bright inside texel. An edge texel has a corner that no triangle covers, and an inside texel has all four covered. Such a black texel is the black space at an island's edge.

Quantized texture coordinates put an edge a little inside it, and so does an edge that falls inside a texel. Copied outward, that black kept the gutter of a quantized model 16% black. The report counts pure black, and near black at 16 of 255 or below, over the texels whose centers no triangle covers.

A lossy encode renders black a little above 0. So in a JPEG or KTX2 source, a texel counts as black when every channel lies within encode noise of 0. That is the step of 32 that the write rule uses.

A test for exact black left 1% of the 60 x 60 KTX2 fixture's gutter near black. Its encode then turned one such texel pure black.

The bright inside neighbor keeps a dark island's own edge as a source. A dark stripe 1.4 texels wide has no inside texel. Without that test, the fill took the stripe out, and the gutter beside it took the white of the islands nearby. Bilinear sampling and mip levels then mix that white into the stripe.

The neighbor test applies only to black texels whose centers a triangle covers. A white stripe 1.3 texels wide also has no inside texel. With the test alone, the black texels that it touched beside it stayed sources, and they left 12.75% of the space between islands near black. Those texels are not island, so the fill now never copies them, and that share falls to 0.

The rule lives in `islandMasks` in `padding.js`, and `padIslands` puts back each island texel that the fill does not copy. The optimize command uses both, so both commands find the same islands and keep their colors. Its output changes on such edges, whose gutter no longer turns black. When a texture changes size, the optimize command puts back only the texels whose centers the triangles cover at the new size.

A wider put-back brought back a black column in the 60 x 60 fixture, which grows to 64 x 64. One pass over the triangles marks, for each texel, whether a triangle touches it, covers its center, and covers its top left corner. A second pass decides each black texel. The rule keeps one byte for each texel, besides the island mask that it returns.

A PNG stays a lossless PNG with its color type, bit depth, transparency key and ancillary chunks. Its island texels keep their values, at 16 bits too. A texel between islands that the fill gives the key's color moves one step off it. A palette PNG, or one of fewer than 8 bits a sample, becomes 8-bit, since the fill makes colors that its palette or depth lacks.

That 8-bit PNG keeps the ancillary chunks that do not depend on its layout.

A JPEG stays a JPEG at quality 95, and the report gives the change on its islands. A KTX2 file of Basis Universal data encodes again in its own format, color space and level count. It takes the padding mark, so a later run keeps it.

A PNG is written again when the fill changes any texel between its islands, since its islands lose nothing. A JPEG or KTX2 file loses a little detail in each encode. So it is written again when the fill changes its gutter by more than encode noise, or leaves fewer pure black texels there. The noise rule alone misses a dark island over a black gutter, whose channels all lie below it.

The command writes only inside the output. A file that a model names outside the input folder is not copied, and the report names it. An image in that file keeps its bytes, whether the file is the image or a buffer that holds it. Every file that a `.gltf` or `.glb` file names inside the input folder is copied beside the output.

Options rejected:

- Write the model through glTF-Transform, as `assets optimize` does. It refuses `KHR_meshopt_compression` files and drops extensions that it does not know. A file from another tool then loses data that the game wrote.
- Turn a padded JPEG into a PNG. The download grows about five times. The image's file name and type change too, and other files may name them.
- Skip a JPEG. Its black space would stay, and its seams with it.

## Consequences

- `packages/cli/src/assets/pad.js` is the command, in the `assets` table of `packages/cli/src/assets.js`.
- `pad-image.js` fills one image in its own format on a worker thread. `glb-patch.js` reads and writes the files.
- `pureBlackShare` in `packages/cli/src/assets/padding.js` measures the share of pure black texels, over an image or over its gutter.
- `docs/cli/null3d.md` gives the command. `docs/guides/assets-pipeline.md` says when to use it rather than `assets optimize`.
