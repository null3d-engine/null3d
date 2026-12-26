# Sample content

Tests, benchmarks and demos load large models, characters, textures, environments and colour grading tables. These files live in a separate repository, [null3d-engine/sample-assets](https://github.com/null3d-engine/sample-assets), and not in this one. This guide says where the files are, how code uses them, how to add an asset, and why the files live apart.

## Where the files live

| Place | Contents |
| --- | --- |
| The sample-assets repository | `sources/` holds each asset as its authors publish it. `manifest.json` gives each asset's title, authors, source link, licence, fetch date and changes, and each file's path, size and SHA-256. The README prints the same attribution as tables, and `LICENSES/` holds the licence texts |
| `tools/samples/lock.json` | The pinned commit of the sample-assets repository, and a place for the processed release archive (`processed`, null until the asset tool publishes one) |
| `tools/samples/manifest.json` | A byte-exact copy of the pinned commit's `manifest.json`. Biome skips it, so formatting never changes its bytes |
| The cache, `~/.cache/null3d/samples/<commit>/` | The pinned commit's files. `XDG_CACHE_HOME` moves the cache folder, and `NULL3D_SAMPLES_DIR` replaces the whole path. Every copy of the repository on the machine shares it |

`bun run samples:fetch` downloads the pinned commit's archive into a staging folder in the cache. It checks that the archive's manifest is the pinned copy, and checks each file's size and SHA-256 against it. Then it moves the folder into place and writes a marker with the manifest's hash. A later run sees the marker and returns at once. `--verify` hashes the cached files again and downloads a copy that fails. A fetch that fails never leaves a partial copy, and two fetches at once end with one good copy.

The pinned commit holds 796 files, 378 MB in all. A fetch with the cache in place returns at once, in about 0.02 seconds on a Mac.

## Programs the sample tools need

`bun run samples:fetch` extracts the archive with `tar`, which macOS and most Linux systems hold. The splat script also runs `unzip` and libwebp's `dwebp`, an optional content pipeline that no required test needs. Install them with `brew install webp` on macOS, or `apt install unzip webp` or `dnf install unzip libwebp-tools` on Linux. Set `DWEBP` to another decoder executable.

## What the content covers

| Content | For |
| --- | --- |
| 39 Khronos glTF sample models (`sources/khronos/`): skins, clips, morph targets, materials, and a model for each glTF extension that the loader reads | The loader's image tests and parity (M2-A2, M2-L4), skinning and clips from files (M2-C7), morph targets (M2-C5), quantized vertices (M2-A1), meshopt (M2-A3), Draco (M2-A6), clear coats and sheens (M2-EX30: ClearCoatTest, ClearCoatCarPaint, ClearcoatWicker, SheenChair, SheenCloth, SheenTestGrid and ToyCar), the animation-pointer samples' property tracks (M3-G1: AnimationPointerUVs), and iridescence (IridescenceDielectricSpheres, IridescenceMetallicSpheres and IridescenceSuzanne) |
| The KayKit Knight (`sources/characters/kaykit-knight/`): 7,024 vertices, 41 joints, 76 clips | The crowd scene, S5 (M2-L2). The asset tool's simplifier can bring it near S5's 2,500 vertices |
| Four Kenney city kits (`sources/city/kenney-*/`), with one building in FBX and OBJ form | The city scene, S6 (M2-L3), and the convert command (M2-B3) |
| 40 ambientCG texture sets at 1024 x 1024 (`sources/materials/ambientcg/`) | S6's materials and a real KTX2 load (M2-B1) |
| The city layout (`sources/city/layout/layout.json`), from the repository's seeded generator | S6: 19,173 objects in 1,296 buildings, 200 materials (each texture set in five tints), 32 point lights, a camera path through the streets and 8 labels |
| Four Poly Haven environments at 2048 x 1024, with one OpenEXR copy | Environment light and backgrounds (M2-B2, M2-E2, M2-E3) and the HDR readers (M2-E4) |
| Colour grading tables in `.cube` and `.3dl` form | Colour grading (M2-F3) |
| The Creek's pines, maples and garden plants (`sources/showcase/creek-pines/`, `creek-maples/`, `creek-garden-plants/`) and its ferns and hostas (`creek/plants.glb`), built by script in Blender. The garden's statue, lantern, gate, roof dragon and boulders (`creek-garden/`), finished in Blender from the Tripo3D downloads in `creek-raw/`. `creek/` also keeps `trees.glb`, which a test sketch loads, and `cave.glb`, which no code loads | The Creek showcase scene |
| Four scanned surfaces from ambientCG, under CC0 (`sources/materials/creek-ground/`): moss, leaf-strewn soil, mossy rock and gravel, packed by `tools/samples/surfaces/creek-ground.ts` into two texture arrays of 7.0 MB | The ground, stones, cliff and moss of the Creek showcase scene |
| The bark of the Creek's maples (`sources/materials/creek-bark/`), packed by `tools/samples/surfaces/maple-bark.ts` from a CC0 scan of Poly Haven into one small texture, with the bark's color above its height | The maples of the Creek showcase scene |
| The island's stone pines, olives, holm oaks and oleanders (`sources/showcase/island/`), built by script in Blender | The island showcase scene |
| The island's surface arrays (`sources/materials/island-town/`), packed by script from nine CC0 texture sets of Poly Haven | The island showcase scene |
| The island's scanned furniture, pots, lamps, church door and covered car (`sources/showcase/island-objects/`) and its old olive trees (`sources/showcase/island-shade-tree/`), from CC0 models of Poly Haven | The island showcase scene |
| The island's bougainvillea and yard shrubs (`sources/showcase/island-vines/`), grown by script with CC0 leaf scans of ambientCG | The island showcase scene |
| Dok11's drone scan of Bolton Priory (`sources/splats/bolton-priory/`): 1,710,551 Gaussian splats, as the SOG file that SuperSplat publishes | The source of the splat stream below |
| The same scan as a splat stream (`sources/splats/bolton-priory-stream/`): an index and 84 SPZ chunk files, 27.6 MB, made by script | The Gaussian splats demo, and a real scan for the splats add-on's devices |
| 11 sounds made with ElevenLabs Sound Effects (`sources/sound/<name>/`), 2 recordings from Freesound (`sources/sound/raw/`), and the 2 loops cut from them by script (`sources/sound/loops/`) | The sound add-on and the positional sound of the island, the Creek garden and Skyway |

Two small files of the demos' night sky live in `examples/lib`, not in the sample-assets repository, since a script beside each writes it. `stars.bin` holds the places of 4,921 stars from Wikidata (`write-stars.ts`). `milky-way.jpg` holds the glow between the stars (`write-milky-way.ts`), made from [Deep Star Maps](https://svs.gsfc.nasa.gov/3895), which plots the Bright Star, Tycho-2 and UCAC3 catalogs. Its credit line is "NASA/Goddard Space Flight Center Scientific Visualization Studio".

No Khronos model under an accepted licence uses `EXT_meshopt_compression`. So `tests/lib/meshopt-fixtures.ts` compresses SimpleInstancing (CC0) with gltfpack 1.3, `-cc -ce ext`, into `tests/pages/assets/models/simple-instancing-meshopt.glb`. `bun tests/lib/meshopt-fixtures.ts` writes it again. A unit test checks that the committed file matches what gltfpack builds. [D-34](decisions/D-34-meshopt-decoding.md) records why. The sample content's one Draco model, RiggedSimple, has no texture coordinates. So `tests/lib/draco-fixtures.ts` compresses TextureCoordinateTest (CC0) with Draco's own encoder through glTF-Transform, into `tests/pages/assets/models/texture-coordinates-draco.glb`. A unit test checks that file the same way ([D-112](decisions/D-112-draco-decoding.md)). Small fixtures, such as one glTF file per extension and malformed files, stay in this repository beside their tests. So do the image test references. Khronos's AnisotropyStrengthTest is one: its `glTF-Binary` file is 94,444 bytes and under CC0 by Ed Mackey, so the image tests keep it at `tests/pages/assets/models/sources/khronos/AnisotropyStrengthTest/`, beside the two animation-pointer samples that are kept the same way.  The same holds for Khronos's TextureLinearInterpolationTest: 13,468 bytes under CC0, at `tests/pages/assets/models/sources/khronos/TextureLinearInterpolationTest/`. Its scene checks that a texture samples linearly after its texels decode, a fault that no synthetic scene caught. Khronos's DispersionTest is another: its `glTF-Binary` file is 2,310,944 bytes, SHA-256 `bbac38386632b5a7a27289737963314c2f92095074dfdf0e8c0c1c25270b3e37`, and under CC BY 4.0 by AGI, so the image tests keep it at `tests/pages/assets/models/sources/khronos/DispersionTest/`. Each is the Khronos original, byte for byte.

## Use a sample file

- In code that runs in Bun or Node, `samplePath('sources/khronos/Fox/glTF-Binary/Fox.glb')` from `tools/lib/samples.ts` returns the file's full path in the cache. It throws, with the command to run, when the file is missing.
- In a page, `sampleUrl(...)` returns `/samples/<path>`. The dev server and `vite preview` serve each pinned file there from the cache, so phones and tablets on the runner reach the files too. They answer 404 for a file that the manifest does not list. They also answer 404, with the command to run, for a pinned file that the cache lacks. The file's SHA-256 is its entity tag, so a browser never keeps a file from an earlier pin.
- The demos' `sampleUrl` (`examples/lib/samples.ts`) adds the file's content hash as `?h=<the first 16 hex digits of its SHA-256>`. The sample plugin (`samplesServer` in `tools/lib/samples.ts`) gives the build a table of these hashes, for the files that the demos name, through the constant `__NULL3D_SAMPLE_HASHES__`. The dev server and `vite preview` answer an address whose hash matches the file with `Cache-Control: public, max-age=31536000, immutable`. So a reload takes each model from the browser's cache, with no request. An address with no hash or a wrong one gets `no-cache`, as before. A new pin changes the address of each file that it changes, and keeps the others' addresses and cached copies. A build without the sample plugin gives addresses with no hash, which still work.
- Some files load others beside them by a relative address, which carries no hash. The island's card lists name their card images, and a splat stream index names its chunks. The servers answer those addresses with `no-cache`.
- A website that ships the demos copies the files beside its pages and sets `VITE_NULL3D_SAMPLES_BASE`. To get the same reloads, its build adds the sample plugin, so the addresses carry their hashes. Its host then sends `Cache-Control: public, max-age=31536000, immutable` for each samples address whose query holds `h=`, and its default for the others. A host whose rules cannot read the query keeps its default for the whole folder. A year-long rule for the whole folder would keep a stale card image or stream chunk after a new pin.
- A page module can also import a pinned model optimized: `import url from '/samples/<path>?optimized'`. The import resolves to the cached file. The null3D Vite plugin then runs the asset tool on it, as on a model of the project, and keeps the result in its cache. A build writes the optimized file with the pages. S5 loads its Knight this way (`bench/pages/lib/s5-model.ts`), so both engines load the file that a developer would ship.
- Name each file with a string literal. The sample check reads the names from the code, the `?optimized` imports included.
- A CI job that loads sample files runs `bun run samples:fetch` first. Cache `~/.cache/null3d/samples` with `actions/cache`, keyed on the hash of `tools/samples/lock.json`. The `.github/actions/samples` action does both. The browser, bench and real-browsers jobs use it, because the glTF image tests and their parity scenes load Khronos models. The job of the unit tests uses it too, because the meshopt unit tests read sample files. The action fetches only the checked-out commit's pin. Each copy of the repository reads its own pin. So a job that builds other commits in copies of their own runs the fetch in each copy, as the benchmark job does ([Benchmarks](benchmarks.md#the-benchmark-job-in-ci)).

## The city of S6

The city layout holds rows of objects, not models. S6 needs model files, so `bench/lib/city-files.ts` builds two from the layout. The kit file holds each part of the Kenney models that the layout uses. The tower file holds one mesh per material with every box in that material, and the layout's 200 materials. The files go into the shared cache, in `city/<key>` beside the commits' folders. The key is the layout's SHA-256, the pinned commit and the module's own source, so a change to any of them builds them again. Their images stay in the commit's folder, and the files name them by relative paths. Only the packed images of occlusion, roughness and metalness are new files.

The key must hold the pinned commit, because the files name images in that commit's folder. Take a change that moves the pin and keeps the layout. Without the pin in the key, the benchmark job builds its baseline's city files under the old pin, and its new build takes the same folder. The Actions cache then keeps those files for the new pin, without the old pin's folder. The next benchmark run that restores them fails before its first page, because the files name images that the machine does not have. A computer that keeps every pin's folder, as a developer's does, never shows the fault. A unit test in `bench/lib/city-files.test.ts` checks that two pins with one layout get two folders.

A page imports them as `/s6-city/kit.gltf?optimized` and `/s6-city/towers.gltf?optimized`. The `cityServer` plugin of the module resolves each import to the built file, and the null3D plugin optimizes it as any model. The benchmark pages' build and the dev server both use it. The first build takes about 27 seconds, and the optimization about 100 more on a Mac. `bun bench/lib/city-files.ts` does both ahead of time. In CI, the `load-pages` job runs it once per run through `.github/actions/city`, after the samples action, and keeps both results in the Actions cache. Its key covers the pinned sample content, the module and the asset tool. The job hands both results as artifacts to the jobs that load S6: `browser-city`, `bench`, `allocation` and `real-browsers-prebuilt`. A build without the cache took 6.2 minutes on GitHub's Linux machines ([D-106](decisions/D-106-s6-city.md#ci)). [Benchmarks](benchmarks.md#the-city) describes S6.

## Splat scans converted by script

The splats add-on reads SPZ files and splat streams, and the scans that sites publish come in other forms. A script in this repository converts a published scan into a stream, and the sample-assets repository keeps both the published file and the stream. The published file keeps the author's own bytes, and the manifest records the stream with the origin kind `converted`, which names the script and the asset it reads.

| Script | Builds |
| --- | --- |
| `tools/samples/splats/bolton-priory.ts` | The Bolton Priory stream from the SOG file that SuperSplat publishes |

Build the stream with `bun tools/samples/splats/bolton-priory.ts <folder>`. It needs libwebp's `dwebp` (`brew install webp` on macOS, `apt install webp` or `dnf install libwebp-tools` on Linux), or the executable that `DWEBP` names, and takes about a second. A SOG file is a zip of lossless WebP images, and `dwebp` gives every byte exactly. A browser's decoder may multiply a pixel's color by its alpha, and every splat's color pixel in a SOG file is partly transparent, so a browser would change the colors. The script turns the cloud upright, since the training wrote it with its vertical axis pointing down, moves the ground to height 0 and the site over the origin, keeps the first spherical-harmonic band, and cuts and writes the chunks with the add-on's own `chunkSplats` and `encodeSpz`. To publish it:

1. Copy the folder into `sources/splats/bolton-priory-stream/` of the sample-assets repository, and run `bun scripts/manifest.ts --write` there.
2. Commit, push, and pin the commit here, as "Add or change an asset" says.

SuperSplat lets only a signed-in account download a scan, so the published file's origin kind is `manual`, which names the page to download it from. A page names only the stream's index, and the add-on reads the chunks from it. So `copyNamedSamples` copies the chunk files that a named stream index lists beside it.

## Models built in Blender

The showcase scenes' trees and plants, and Creek's cave, are organic shapes that code in a sketch would make poorly. A Python script builds them in Blender, with no hand work and no downloads, and the sample-assets repository keeps its output. Creek's three sculpted pines start from two trunks that Tripo3D generated. The sample-assets repository keeps each raw download with its task record and command, and `creek.py` finishes it. The scripts live in this repository, in `tools/samples/blender/`, so a change to a model is a reviewed change to code.

| Script | Builds |
| --- | --- |
| `common.py` | The parts that the scripts share: textures painted with numpy, the materials that the glTF exporter reads, the mesh builder, the crown of leaf cards on pads at the branches' ends, the export with levels of detail, the measure of each level's error, and the Cycles preview. The measure takes the largest distance between a level and the full model for a solid model, or a percentile for a crown whose levels drop leaf cards, and can leave out what lies below a height, such as the part of a statue that its slab hides |
| `creek.py` | The Creek's models: oak, beech and birch trees, a fern, a hosta, a shrub, a clump of wildflowers, a cave mouth with boulders, a wide tall, a narrow tall and a low cloud-pruned pine, the garden's azalea, clipped shrub, moss cushion, mixed autumn shrub clump and rim conifer, and its maple. numpy paints every texture but the pines' bark: leaf clusters, needles, fern fronds, a hosta leaf, flowers, three barks, a rock, and the garden's leaf tufts, leaf mats and moss. The vertex colors hold ambient occlusion and moss. Each pine's trunk is a raw Tripo3D model: the script sizes it, drops its loose pieces, keeps its own bark maps, finds its limbs, trains each tier of them to droop toward its ends and lays a layer of needle clumps on it, under a low dome. Each clump is a body of dense needles with needle cards on it. Each limb is cut back to its last pad, and wood that the cuts part from the foot goes. Each garden shrub is a mound of pads, each an opaque body that wears a leaf mat, with cut-out tufts of tiny leaves on it. An autumn clump is several small mounds whose two tones run into each other, and the rim conifer is layers of drooping needle sprays. A moss cushion is one low dome. The maple's trunk is a raw Tripo3D model too: its broken and low bare limbs are cut back, and a crown of small pale leaf sprays grows on pads set nearer the trunk and along every limb, so it fills between its layers, finer and yellower toward each spray's outer end, which the scene tints per copy | The wide tall pine's thin limbs are rebuilt as round tubes, because Tripo3D fused the raw twigs into flat webs; each tube ends at its last pad, and the decimation keeps an island of at least eight faces, so a rebuilt limb is not mistaken for debris.
| `island.py` | The island's models: a stone pine, an olive, a holm oak and an oleander, each with a card of the whole plant for the far copies. numpy paints every leaf, needle, flower and bark texture, and Blender bakes the cards from the plants themselves |
| `island-town.py` | The island's landmarks: the church with its blue ribbed dome and bell tower, the hilltop keep, the harbour lighthouse and three waterfront houses, with two lower levels of detail on each part |
| `island-houses.py` | The island's thirteen house forms, one for each kind that the plan's lots name: whitewashed or rubble walls, terracotta hip roofs, shuttered windows, framed doors, chimneys, balconies, an arcade, pergolas and roof terraces |
| `island-props.py` | The island's harbour and beach props: a sailing yacht whose steel stays are a part of their own, an open fishing boat, three boulders, a beach parasol, a sun lounger and a harbour bench |
| `island-life.py` | The island's people and traffic, finished from models generated by Tripo3D from the scene-references pictures: a villager skinned with its in-place walk clip, a standing proxy for distant people, a white hatchback and a blue-and-white minibus, each part-split. The only script here whose model does not start in Blender, so its raw inputs sit in `sources/showcase/island-life-raw/` with their provenance |
| `island-objects.py` | The island's scanned objects: cafe tables and chairs, benches, potted plants, planters, street lamps, the church door, barrels, crates and a car under a cloth, each cut to three levels of detail |
| `island-shade-tree.py` | The old olive trees of the island's square: a scanned trunk and limbs, with sprays of leaves baked from the scan |
| `island-vines.py` | The island's climbing and spilling plants, two yard shrubs and fallen petals, grown in code with scanned leaves |
| `creek_tripo.py` | The Creek garden's models that start as Tripo3D meshes: the bronze statue, a stone lantern, a timber gate, a glazed dragon for each end of the gate's roof ridge, and three boulders. It reads each raw download, turns, scales and stands it, and decimates it. The statue loses its base, its head grows and its body widens, and it gets a stone slab that the script builds. The gate loses the rear frame that Tripo3D added. Cycles bakes the raw surface onto each decimated mesh, and numpy repaints the bronze's weathering, the stone and the moss. Each part gets two lower levels with their measured errors, and the build stops if one strays too far |
| `build.ts` | Runs a script in Blender, optimizes each model with the asset tool, packs each model's KTX2 textures into its own file, and checks that every part that sways kept its sway. Blender runs with four threads in every build, since some meshes come out in an order that depends on the thread count. The options after the output folder go to the script, and `--models` picks the models to build. The option `evenTypes` stores a scene's parts in one set of number types ([Vertex number types](#vertex-number-types)) |
| `creek.ts`, `island.ts`, `island-town.ts`, `island-houses.ts`, `island-props.ts`, `island-life.ts`, `island-objects.ts`, `island-shade-tree.ts`, `island-vines.ts`, `creek_tripo.ts` | Each scene's models for `build.ts` |

Build a scene's models with `bun tools/samples/blender/creek.ts <folder>` or one of the island's eight runners: `island.ts`, `island-town.ts`, `island-houses.ts`, `island-props.ts`, `island-life.ts`, `island-objects.ts`, `island-shade-tree.ts` and `island-vines.ts`. The life runner also takes `--raw <folder>` with its Tripo3D inputs. `--models <a,b>` builds only those models. The island's build bakes one card for each plant, at the share of the leaf cards and the texture level that the mesh shows where the plant stands 40 pixels tall. One card serves every screen and quality preset, so the card files carry no preset's name. The Creek's pines and maple read their raw trunks from the pinned sample content, and `creek.py` checks each file's hash. `--raw <folder>` names another copy of the same files, such as the `sources/showcase/creek-raw` folder of a sample-assets checkout whose commit is not pinned yet. They need Blender 5.3, on the path or where `BLENDER` names it, and the engine's build for the asset tool. Each takes under a minute, and prints each part's triangles and each file's size. It stops when a part's lower level stores a vertex attribute in another form than its full level, as the engine would not draw that level. `--preview <folder>` also renders each model with Cycles there. To publish them:

1. Copy the files into `sources/showcase/<scene>/` of the sample-assets repository, and run `bun scripts/manifest.ts --write` there.
2. Commit, push, and pin the commit here, as "Add or change an asset" says.

The sample-assets repository records these models with the origin kind `blender`, which links to the script. Its import script has nothing to download for them, and its check does not build them again, because the check would need Blender.

The Creek garden's statue, lantern, gate, roof dragon and boulders start as Tripo3D meshes instead. Tripo3D cannot repeat a request exactly, and its download links expire within minutes. So each raw download goes into the sample-assets repository unchanged, in `sources/showcase/creek-raw/<model>/`. The run's record (`task.json`), its preview and the exact `tripo make` command go beside it. `bun tools/samples/blender/creek_tripo.ts <folder>` finishes the models from the pinned copies, or from the folder that `--raw <folder>` names, and never calls the service. The finished models go into `sources/showcase/creek-garden/<model>/`, one entry each. The raw downloads, and every model finished from them, are under CC BY-NC 4.0.

The models are optimized before they go into the sample-assets repository, unlike the other sources there. A sketch loads them with `sampleUrl`, so a website's build copies one file for each model. The asset tool writes its KTX2 textures as separate files, and the build would not copy those. So `build.ts` moves each texture into the model's binary chunk, as an image with a buffer view.

Every vertex of a tree or a plant carries its sway in the second texture coordinates (`TEXCOORD_1`). The first value is the bend weight, from 0 at the root to 1 at the freest tips. The second is a phase from 0 to 1, which sets each branch apart, so the plant flutters part by part. Both stay between 0 and 1, since the asset tool's quantizer keeps no negative texture coordinate. The scenes' wind material (`examples/lib/sway.ts`) reads them. Vertex color alpha cannot carry the weight. glTF multiplies it into the base color's alpha, so a masked card would lose its leaves near the root.

A scene reads each part's textures from its node's `maps`, which `prefab.find` gives, and the wind material draws them in the file's material's place.

Each model draws with few triangles, so a scene can place many copies. The trees' leaves are cards. Each card holds a cluster of small leaves from an atlas, and its alpha cuts their outline. The alpha fades over two texels at each leaf's edge, which softens the outline where alpha to coverage runs. The cards' normals bend away from the crown's middle, so the crown shades as one soft mass. The materials of the cards are masked and double sided.

The scripts write the leaves, needles and tufts full. The build's asset tool runs its leaf-card step on them: it ranks each crown's cards into levels that keep from 70% of the cards down to the crown's floor, and the engine thins the cards with distance ([Leaf cards](../docs/concepts/lod.md#leaf-cards)). A pine's needles are fans of a few long needles that stand well apart on their card. Needles set closer fill more than half of each texel in the smaller map levels, and the fan then draws as one broad leaf. The scene's wind material thickens them with distance (`thicken` in `examples/lib/sway.ts`), so far crowns keep their cover. A pine's solid needle mats are a node of their own, apart from its needle cards. Every other part, such as the wood or a garden shrub's body, has two lower levels of detail from the script, in the MSFT_lod extension, with each level's error in `NULL3D_lod_error`. The error is the distance that 95% of points spread over both surfaces stay within, measured in the build, or the largest distance for a solid model. The asset tool keeps each level in its base mesh's frame.

In the table, a part of cards gives its full triangles and those of its coarsest card level.

| Part | Triangles at each level |
| --- | --- |
| Creek oak: wood, leaves | 5,072, 1,704, 568; 31,036 to 3,880 |
| Creek beech: wood, leaves | 5,284, 1,762, 588; 34,340 to 4,296 |
| Creek birch: wood, leaves | 3,872, 1,374, 504; 13,968 to 1,748 |
| Creek fern | 416, 208, 104 |
| Creek hosta | 560, 200, 120 |
| Creek shrub, wildflowers | 504, 564 |
| Creek cave mouth | 9,863 |
| Island stone pine: wood, leaves | 766, 150, 84; 2,804 to 352 |
| Island olive: wood, leaves | 960, 228, 126; 2,080 to 260 |
| Island holm oak: wood, leaves | 612, 148, 72; 5,272 to 660 |
| Island cypress: wood, leaves | 868, 322, 282; 6,972 to 3,488 |
| Island oleander: stems, leaves and flowers | 192, 96, 96; 1,280 to 448 |
| Each island plant's far card | 20 |
| Creek tall pine: wood, needle mats, needles | 13,998, 6,499, 4,499; 7,180, 2,592, 1,440; 8,408 to 1,052 |
| Creek narrow pine: wood, needle mats, needles | 11,990, 4,496, 1,496; 9,280, 3,348, 1,860; 6,388 to 800 |
| Creek low pine: wood, needle mats, needles | 7,981, 2,991, 992; 7,198, 2,592, 1,440; 7,968 to 1,436 |
| Creek garden statue: figure, slab | 29,999, 10,199, 2,999; 1,456, 728, 312 |
| Creek garden lantern | 1,500, 900, 450 |
| Creek garden gate | 5,969, 2,371, 871 |
| Creek garden roof dragon | 2,999, 1,649, 749 |
| Creek garden boulders 1 and 2, each | 1,500, 900, 450 |
| Creek garden boulder 3 | 1,499, 899, 599 |
| Creek garden azalea: body, tufts | 982, 546, 428; 2,440 to 308 |
| Creek garden clipped shrub: body, tufts | 626, 364, 286; 1,864 to 236 |
| Creek garden moss cushion | 384, 128, 60 |
| Creek garden autumn clump: body, tufts | 1,744, 1,154, 724; 2,352 to 296 |
| Creek garden rim conifer: body, sprays | 1,088, 722, 618; 2,368 to 428 |
| Creek garden maple: wood, leaves | 13,995, 4,997, 1,598; 22,396 to 2,800 |

The Creek's trees file takes 4,272 KB, its plants file 486 KB, its cave file 784 KB and its pines file 3,322 KB. The island's trees file takes 1,509 KB and its shrubs file 207 KB. The Creek garden's statue file takes 3,153 KB, its lantern 572 KB, its gate 2,250 KB, its roof dragon 672 KB, and its boulders 2,029 KB, 2,075 KB and 514 KB. Its ground plants file takes 1,005 KB and its maple 1,704 KB. A Creek tree's wood switches about 50 m and 100 m away on a screen 1,080 pixels high, and the island's tree wood about 40 m and 90 m away. The fern's levels switch about 24 m and 72 m away, and the hosta's about 21 m and 91 m away. The maple's wood switches about 9 m and 29 m away. Each switch follows the error that the build measures. A pine's lower levels have coarser needle mats. They cut the wood to about a third and an eighth of its triangles, and the tall pine's restored limbs leave its wood at about a half and a third. The cards of every crown start to thin where a median card spans the `cardThinning` setting's pixels, whatever the plant.

An island plant's card is two upright quads crossed through its trunk and a level quad at two thirds of its crown's height. Cycles renders the plant from the side and from above onto a transparent film, with each surface's own color and no light, so the engine lights the card once. The views fill the card's atlas, the side on the left and the top on the right. Each quad carries its own back face, so the card's material draws one side. A two-sided material would turn the back's normals inward, and half of every card would light dark. The scene hands each plant over where its card stands 40 pixels tall in the drawn view, so the distance follows the plant's own height, the screen and the render scale.

### Vertex number types

On WebGPU the engine builds a material's shaders again for each set of vertex number types. The asset tool picks the types part by part. A color a little over 1, or a texture coordinate a little outside the picture, gives a part its own types, and so its own shaders. With `evenTypes`, `build.ts` first evens the parts out in four ways:

- A color over 1 is held at 1, so the tool stores it in bytes.
- A piece of a mesh that lies on another copy of its picture moves back by whole pictures.
- A coordinate that runs over the picture's edge by less than a hundredth of the picture moves to the edge.
- The coordinates round to steps that the tool's 16 bits keep, so no thin triangle holds a whole part back.

A part that repeats its picture keeps floats. List the start of its node's name in `evenTypes` when its material's other parts repeat theirs, so that they all share one set.

The tool also moves a part's origin to a corner of its box. A scene that turns a part, such as a wheel, turns it about a point that the scene names.

## The sounds

The sound add-on's demos play beds of wind, water and rain, engines for sources that move, and two thunder one-shots. Eleven of them are made with ElevenLabs Sound Effects and are played exactly as generated. Each is 48 kHz stereo MP3 at 192 kbps, a loop that joins without a gap or a one-shot, and none is cut, faded or normalised here. They carry CC BY-NC 4.0, like the generated models, and each names its generator in the sample manifest. The two hover engines are the exception: a script cuts and normalises them from CC0 field recordings on Freesound.

| Sound | What it plays | Length | Size | Loudness |
| --- | --- | --- | --- | --- |
| `wind` | Wind through foliage | 20 s loop | 470 KB | -40.8 LUFS |
| `leaves` | Leaves rustling in the wind | 8 s loop | 189 KB | -44.0 LUFS |
| `sea` | The open sea | 25 s loop | 587 KB | -21.8 LUFS |
| `surf` | Waves on a shore | 25 s loop | 587 KB | -23.8 LUFS |
| `stream` | A stream over stones | 25 s loop | 587 KB | -38.0 LUFS |
| `waterfall` | A waterfall's roar | 25 s loop | 587 KB | -15.5 LUFS |
| `rain` | Rain | 20 s loop | 470 KB | -20.0 LUFS |
| `car` | A car's engine | 5 s loop | 119 KB | -37.1 LUFS |
| `bus` | A bus's engine | 5 s loop | 119 KB | -12.9 LUFS |
| `thunder-near` | A close clap of thunder | 5 s one-shot | 119 KB | -29.0 LUFS |
| `thunder-far` | Distant thunder rolling | 15 s one-shot | 353 KB | -29.9 LUFS |
| `hover` | A designed hover engine's steady hum | 6 s loop | 48 KB | -20 LUFS |
| `hover-pass` | A lighter take of the same hum for hover cars that pass at speed | 3 s loop | 27 KB | -20 LUFS |

The generated files were left at whatever level the generator gave them, which spans more than thirty decibels: the bus is loud and the leaves are quiet by more than twenty. So each scene multiplies the level it writes for a sound by that sound's gain in `examples/lib/sound-gain.ts`, which brings it to the -20 LUFS that the mixes are tuned at. A scene changes a mix by changing these gains, not by rewriting its curves.

Two faults in the generated files are known and are not fixed here: the wind's loop point clicks, since the jump from its last sample to its first is about 2.6 times the largest jump inside it, and the waterfall's peak passes full scale, so it clips. The sample check reports neither, and both are the generator's.

## Cutting the hover engines

The two hover engines are cut by script, `tools/samples/sound/loops.ts`, from CC0 recordings on Freesound. Freesound serves an original upload only to a signed-in account and a high-quality preview to anyone; each raw recording in `sources/sound/raw/<sound>/` is that preview, with origin kind `files`, so the import script can download it again. Each output in `sources/sound/loops/<sound>/<sound>.mp3` has origin kind `converted`, which names the script and the recording it reads.

Build them with `bun tools/samples/sound/loops.ts <folder>`. It needs ffmpeg with libmp3lame, on the path or where `FFMPEG` names it. It reads the raw recordings from the pinned sample content, or from the folder that `--raw <folder>` names, which may be a sample-assets checkout whose commit is not pinned yet. `--only <a,b>` builds only those sounds, and `--spectra <folder>` also writes a spectrum picture of each output. For each sound, the script:

1. Cuts its stretch of the recording, filters it, resamples it to 48 kHz, and mixes a point source to mono.
2. Joins a loop's end to its start: the cut runs one fade longer than the loop, and that tail fades out over the head with equal power, so the loop's last sample runs on into its first.
3. Sets a gain that brings the loop to -20 LUFS integrated, with a lookahead limiter under -1 dBTP where the peaks need it. The loop goes through the limiter as three copies and keeps the middle one, so the limiter runs on across the seam.
4. Encodes VBR MP3 with libmp3lame. The encoder writes a file, not a pipe, so it can fill in the LAME header, which records its delay and padding.
5. Decodes the MP3 again and checks it: the length, the loudness, the true peak, and the step at the seam against the largest step inside the loop. The build stops on a failure and prints each sound's figures.

To publish one:

1. In the sample-assets repository, add the raw recording's entry and run `bun scripts/import.ts sound/raw/<sound>`.
2. Build the output into that checkout's `sources/sound/loops` folder, with `--raw` naming its `sources/sound/raw` folder. Run `bun scripts/manifest.ts --write` there.
3. Commit, push, and pin the commit here, as "Add or change an asset" says.

## The sample check

`bun run test` runs `tools/lib/samples.test.ts`. It finds every `samplePath` and `sampleUrl` call in `tests/`, `bench/`, `examples/`, `tools/` and `packages/`. For each named file, it checks that the pinned manifest lists the file with a SHA-256. It also checks that the file's asset is under CC0 or CC BY, with its authors, title, source link, fetch date and changes. The one exception is CC BY-NC, which the check accepts only on an asset that names its `generator` ([D-380](decisions/D-380-generated-models-carry-their-generators-licence.md)). The sample-assets repository's own check makes its README tables match its manifest, so each pinned asset also has its row in that README.

## Add or change an asset

1. In the sample-assets repository, follow its README: add the asset's entry to `manifest.json`, run `bun scripts/import.ts <asset id>`, then `bun scripts/manifest.ts --write`, then `bun scripts/manifest.ts`.
2. Accept CC0 and CC BY. Leave out an asset whose licence is non-commercial, no-derivatives or unclear, and add it to the list of assets left out below, with the reason. The sample-assets README lists only the assets it holds.
   The one exception is a model that a generative service made, such as Tripo3D, or a model finished from one. The service's terms bar some commercial uses of its outputs, so the model is under CC BY-NC 4.0. Its manifest entry names the service in `generator`. The check refuses CC BY-NC on an entry without one, here and in the sample-assets repository. So the licence never spreads to an asset that it was not meant for.
3. Keep each file under 40 MB and each image within 2048 x 2048, which the asset tool's encoder takes. Keep the sources near 400 MB in all. They are 378 MB at the pinned commit.
4. Commit and push in the sample-assets repository, and wait for its check to pass.
5. Here, run `bun run samples:fetch --pin main`, or give a commit. It copies that commit's manifest, records the commit in the lock, and fetches it. Commit `tools/samples/lock.json` and `tools/samples/manifest.json` together.

## Assets left out

Well-known sample models that may not go into the sample-assets repository, and why. Nothing in the engine repository uses them.

| Asset | Reason |
| --- | --- |
| BrainStem, Sponza, VirtualCity, DamagedHelmet, Duck (Khronos) | Their licences do not allow redistribution and commercial use, or they have a non-commercial part |
| Mixamo characters | Adobe's terms do not allow redistribution of the files |
| CesiumMan, CompareBaseColor (Khronos) | They carry logos under trademark terms beyond CC BY. RiggedFigure and Fox cover the same skinning cases |
| DragonAttenuation (Khronos) | The dragon is under the Stanford Graphics licence, which is not CC0 or CC BY |
| Larger Khronos showcase models | No test needs them, and they would add size |
| Freesound sounds whose rights are unclear: transfers of studio effects libraries by someone other than their owner, sounds built from sources under custom licences, and sounds whose page adds terms to CC0 | Their licence may not be the uploader's to give |

## Why a separate repository and a download script

- Size. The sources are 378 MB, and the processed files will add 110 to 170 MB for each version of the encoders. In this repository, they would slow every clone for people, CI and agents.
- Not Git LFS. GitHub's free plan gives 10 GiB of LFS downloads a month, and CI's downloads count. One CI fetch of about 150 MB uses 1.5% of that, so about 65 fetches would use it all. No file is near GitHub's block at 100 MiB, so plain git holds the files well.
- Not a submodule. Each worktree would need its own checkout of the sources, and this team runs many worktrees at once. CI would need its own submodule step and cache. The download script keeps one checked copy per machine, keyed by commit, and works the same way in CI.
- Not an npm package. Every version would stay in the registry for good, and the files would land in each worktree's `node_modules`.
- Checks per file. GitHub does not promise that a commit's archive keeps the same bytes. The script therefore checks each file against the manifest, and never the archive itself.

## Processed files

The asset tool, `bunx @null3d/cli assets optimize`, builds the files that pages load from the pinned sources. It writes quantized meshes, with meshopt once the engine reads it, and textures in KTX2. On a Mac it encodes the 40 texture sets in about 20 seconds, and the four city kits in under 3 ([D-18](decisions/D-18-asset-tool.md)). Each new encoder version would add the whole set to git's history again, so they stay out of git. A workflow in the sample-assets repository will publish them as a release archive, tagged `processed-v<n>`, with its own manifest of SHA-256 hashes. GitHub sets no size or bandwidth limit on release archives. The lock's `processed` field will then record the tag, the URL and the archive's SHA-256. `bun run samples:fetch` will unpack the archive into the commit's folder in the cache.
