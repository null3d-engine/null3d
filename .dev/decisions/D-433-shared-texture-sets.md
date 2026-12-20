# D-433: One texture set for the models that read one picture

Status: decided and built. The asset tool pads a picture once for all the models of a run that read it. The engine holds one texture for all the models that name one file. The Vite plugin optimizes each imported model by itself, so there models share a file only when their islands match.

Summary: A run of `assets optimize` pads each picture once, around the islands of every model that reads it. The levels of one model then write one texture set, and the engine holds one texture for the loads that name its file. Three test levels went from 5 texture files of 52,657 bytes to 3 of 18,520, and on WebGPU from 2,621,656 GPU bytes to 873,896.

## Question

The levels of detail of one model often come as files of their own that read one picture. How do they get one texture set on disk and one on the GPU?

## Rule

- One file and one GPU texture for each picture that several models read with the same options.
- Each model keeps the texels that its own triangles read, and no model shows a dark seam at any mip level.
- The same input gives the same bytes, and the engine makes a load's textures in the file's order, as before.
- A flag that declares a shared set is acceptable only where the tool cannot detect the sharing.

## Data

The asset tool's shared encode ran once for each key: the image file's hash, the kind, the codec, the largest side and the bake. With padding, the key also holds the hash of the triangles that read the texture. Each part of the key was logged for every model of the test inputs. The first five inputs are three levels of one 1024 x 1024 atlas, and the last is the test model:

| Input | Key part that differed | Texture files, main | Texture files, this change |
| --- | --- | --- | --- |
| Same triangles, one PNG file in all three levels | None | 1, 70,641 bytes | 1, 70,641 bytes |
| Same triangles, each level with its own PNG file of the picture | The image file's hash | 1, 70,641 bytes: the encodes gave equal bytes | 1, 70,641 bytes |
| One PNG, the levels' indices differ over one vertex array | The triangles' hash (144, 72 and 36 triangles) | 3, 210,153 bytes | 1, 70,641 bytes |
| Both | Both | 3, 210,153 bytes | 1, 70,641 bytes |
| `.gltf` levels that name one PNG file, the indices differ | The triangles' hash | 3, 210,153 bytes | 1, 70,641 bytes |
| The test model: three maps, the indices differ | The triangles' hash | 5, 52,657 bytes | 3, 18,520 bytes |

So levels with the same triangles already shared one set on main. The encoder gives equal bytes for equal pixels, and files are named by their bytes. The split came from levels whose triangles differ.

An index-only simplifier keeps each level's vertices and texture coordinates and changes its indices, so the levels' triangles differ. Each level padded the picture around its own islands. The padded gutters differed, and so did the files and their names.

Other parts of the key can split a set too. A picture that one model reads as a color map and another as a normal map rightly encodes twice, once for each kind. A metal-rough map's bake holds its normal map, so levels whose materials differ in normal scale or roughness factor get a file each. A wrap mode is part of a triangle group, so the union holds each model's wrap and the levels still share one file.

| Measure | Each level alone | One run with shared islands |
| --- | --- | --- |
| Texture files of the test model (`tests/lib/shared-levels-scene.ts`: base color, normal and metal-rough maps at 512 x 512) | 5, 52,657 bytes | 3, 18,520 bytes |
| GPU texture bytes with the three levels loaded, WebGPU, Chrome for Testing on a Mac | 2,621,656 | 873,896, as with one level |
| The same, WebGL2 | 3,145,984 | 1,048,672, as with one level |

How the data was produced:

- The tool's figures come from `bunx @null3d/cli assets optimize` on each input folder, with main's asset tool (commit 5f6147a1b) and with this change.
- The GPU figures are `residentBytes` of `engine.measure()`, in `tests/image/shared-textures.spec.ts`. The figures without the share come from the same test, with the share's key made unique for each load.
- The pixel key decodes each PNG once. A 2048 x 2048 PNG of random texels, which compresses worst, took 0.34 to 0.58 s to decode. That was three runs of `decodeImage` on a Mac at a load of about 40, with other builds running beside it.
- The first pass ran on 12 models that each hold their own 2048 x 2048 PNG of random texels (166 MB). The pass (`readRunImages`) ran three times each way, in turn, at a load of 20 to 21. With the decodes on this thread, one after another, it took 9.34, 8.66 and 6.01 s. With the decodes on the encoder's 18 threads, it took 2.78, 0.71 and 0.79 s.
- A whole run of `bunx @null3d/cli assets optimize` with the decodes on one thread took 64.0 s, at a load of 22 to 24.
- Two whole runs with the decodes on the threads took 90.4 s and 113.8 s, at loads of 20 to 32 and 30 to 71.
- Other builds ran beside every whole run, so the load decides a whole run's time here. The first pass is the figure to compare. Both ways wrote the same bytes.
- Since [D-452](D-452-optimizer-keeps-light-uvs.md), the padding reads the texture coordinates that the output stores, after the 16-bit rounding. The test model's base color map then takes 17,007 bytes, and the set 18,454. The GPU figures do not change.

## Look

The shared file looks the same as each level's own file, or better. Each level's own islands keep their texels, as before. Where a coarser level's own file held a copy of its island's edge, the shared file keeps the picture's texel that a finer level reads.

The finest level reads every texel that the coarser levels read, so the shared set is the finest level's own set, byte for byte. No texel of the shared file is gutter black, so no level shows a seam at any mip level. The unit test checks this for each level.

## Decision

**The asset tool.** A run of several models with padding reads each model once before any texture encodes (`readRunImages`), while the encoder's threads decode its PNG files. For each picture, the pass keeps the triangle groups of every model that reads it, each group once. Each model then pads the picture around all of them, so the encode keys match and the run writes one file.

A PNG's key is the hash of its decoded pixels, so models that each hold their own PNG file of one picture share it too. A JPEG's or a KTX2 image's key is its file's hash, since two encodes of one lossy picture rarely give equal pixels. A bake keys its normal map the same way, so the levels' metal-rough maps encode once.

After the models, the report prints `texture <file> shared by N models: ...` for each file that several models read. The JSON report lists them in `sharedTextures`.

**The engine.** `Textures.share` keys a texture by the address that its image file downloads from, after the load's `rewriteUrl`. The key also holds the options: color space, texture coordinate set, wrap modes, filter, mip levels, anisotropy and the progressive first map.

glTF's samplers have no anisotropy field, so a load's `anisotropy` option gives it to every texture of the model. The key holds the value that the load asked for. A load without the option keys as 1, the texture's default, so it shares with a load that gives 1.

A use with a nearest filter keys as 1 too, because the core samples it with none. The load's upload priority stays out of the key: it orders the upload and does not change the texture.

The key holds the request, not the sampler's value under the preset's `maxAnisotropy`. The cap changes during play, and a texture made under a low cap samples at its own request once the cap rises.

Each load claims the keys of all its uses before it waits for any. A load waits only on loads that claimed before it, so no two loads wait on each other.

The first claim makes the texture. While no other load waits for it, the texture comes in the load's file order, with the rest. Once another load waits, the first load makes it as soon as its image is ready and gives it at once. So a waiting load waits for that one file alone.

In hold mode the sketch's loads run one at a time, so no load waits, and a held frame's textures keep the file's order.

Each load holds a texture once. `prefab.destroy()` gives the hold back, and the texture frees with its last holder. The texture keeps one handle, so the memory budget and its reloads see one texture. An image that a file holds, as a data address or in a buffer, is not shared.

If the load that was to make a texture fails, a waiting load makes its own and shares it. The failed load gives back each claim and forgets it, so an early texture that it had queued is never made. Without this, an early KTX2 texture would go to a share entry that no longer exists and stay on the GPU until the scene's teardown.

`texture.update()` throws E1208 for a texture that several models hold, since it would change them all. A texture that one model holds alone takes the update and leaves the share. The next load of the file then makes the file's texture again.

A texture that a sketch destroys leaves the share at once, and so does every texture of a scene's teardown. The models that held it then free nothing more.

The budget's reload belongs to the texture, not to the load that made it. So it works while any model holds the texture. A GPU loss makes the GPU objects again under the same handles, so the share needs nothing there.

Options rejected:

- **A `--shared-textures <glob>` flag that declares the shared models.** The tool can detect the sharing, so it needs no flag. A flag would also leave the default wrong.
- **A coverage key of the triangle set's content.** The levels' triangles differ, so the key still differs.
- **Waiting inside the model loop until every model has its islands.** The loop optimizes as many models at once as the encoder has threads. A run of more models than threads would wait for ever. The first pass reads each model a second time, which costs far less than the encodes.
- **Decoding every image for its key.** Two files of one JPEG picture rarely match in pixels, and a KTX2 image needs the transcoder. Only PNGs pay the decode, once per distinct file.
- **Making every shared texture as soon as its image decodes.** Its handle, and so the order of the draws that use it, would then follow the order in which images finish decoding, in every load. Only a texture that another load waits for comes early.
- **Making a waiting load wait for every file of the first load.** A slow or stalled file of the first load then held up the waiting load, which needed none of it. A load of one 1 ms file took 308 ms beside a 300 ms file.
- **Copying a shared texture on `texture.update()`.** The copy would double the memory that the share saves, at a call that most likely meant one model. A coded error names the texture's holders and the way to a texture of one's own.
- **Sharing textures by the hash of their texels.** The engine would have to download and decode each file before it could tell. The tool already names each file by its contents, so the address names the content.

## Demo

The shared textures demo (`examples/shared-textures/`) shows the share. One painted pot stands at three levels of detail, of 9,216, 1,024 and 144 triangles, each a GLB file that names one PNG file. The asset tool's levels name KTX2 files instead, which share the same way. The sketch makes the four files in code and loads them from addresses in memory, so the pinned sample set does not change.

The labels give the textures that the three models hold, and the engine's texture memory. That is the figure that `engine.measure()` reports as `residentBytes`. With the share, the three pots hold one texture of 5.3 MiB, and the engine reports 5.3 MiB. The Textures button gives each level its own address for the same picture, so each model makes its own texture: 3 textures, 16.0 MiB.

The engine keeps the room of the textures that a switch frees, for the next textures of their size. So after a switch its figure stays higher, and the label says how much of it is free.

How the data was produced: each start had a cold browser profile, in the pinned Chrome for Testing on a Mac. The page came from this copy's dev server, at a load average of 14 to 16. The first frame came 2.7, 2.0 and 1.4 s after the page opened on WebGPU, and 3.1, 1.4 and 1.4 s on WebGL2. The label figures are the same on both GPU paths.

The showcase scenes do not show the share. Every showcase model holds its images inside its file. The one picture that two sample files hold is the Creek's leaf texture, in `creek/plants.glb` and `creek/trees.glb`, and the Creek loads only the first.

## Consequences

- The asset tool: `packages/cli/src/assets/textures.js` (`runImages`), `pipeline.js` (`readRunImages`) and `encoder-pool.js` (the image key).
- The report: `packages/cli/src/assets/optimize.js` and `report.js` (the shared lines).
- The engine: `packages/engine/src/scene/textures.ts` (`TextureShare`), `gltf.ts` (`makeTextures`) and `prefab.ts` (`destroy` gives back its holds).
- Docs: `docs/guides/assets-pipeline.md` "Models that share a picture", `docs/api/assets.md` "Textures that models share", and `docs/cli/null3d.md`.
- Skill: `skills/null3d-develop/references/performance.md`.
- Unit tests: the padding test (`padding-model.test.ts`) checks one file and no dark texel for three levels of one picture. The command test (`optimize.test.ts`) holds the test model's bytes and its shared lines. The load test (`gltf-load.test.ts`) checks the share's holders, options, failures and destroys.
- Browser test: `tests/image/shared-textures.spec.ts` checks one set's bytes with three levels loaded, on both GPU paths.
- Demo: `examples/shared-textures/`, with its pictures in both reference sets.
