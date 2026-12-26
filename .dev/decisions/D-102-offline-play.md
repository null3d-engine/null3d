# D-102: Offline play: the build's file list and the game's own service worker

Status: decided and built. Task: M2-R20.

Summary: Each production build with the Vite plugin writes `null3d-files.json` beside the page. It holds a `start` group, a group per feature that loads on first use, and a version. Its `head` lists serve pages that Vite does not build ([D-495](D-495-head-files-of-an-entry.md)). A game's own service worker caches the start and the features that it uses. On the engine test page's build, the start is 6.7 MB, skinning 5.2 MB and the whole build 17.8 MB, uncompressed. The hosting guide shows a 25-line worker, and the fresh-project test proves that it starts the threaded engine with the server stopped.

## Question

Games must play with no network after their first visit, by the owner's ruling. The owner also ruled that the game's own service worker does the caching and that null3D ships none. What must the engine and the Vite plugin give such a worker, so that it caches what the game needs and no more? And how does the page stay cross-origin isolated when the worker answers it?

## Rule

- A game caches exactly the features that it uses, with the same names as `createEngine`'s `preload`.
- An offline start must not fall back to the single-threaded build without a sign.
- A list that the plugin makes must never leave out a file that a page may need. A file that the plugin cannot place goes to the start.
- The guide shows the setup in one short example, and a test runs that example.

## Data

The engine test page's production build (`bunx vite build`, Vite 8.3.1, at efead8b5d), sizes of the files as they are and after gzip at level 9. Cache Storage keeps the bodies as they arrive, without the transfer's compression.

| Group | Files | Uncompressed | gzip |
| --- | --- | --- | --- |
| `start` | 37 | 6,681 KB | 1,569 KB |
| `skinning` | 12 | 5,152 KB | 511 KB |
| `morph` | 8 | 2,947 KB | 338 KB |
| `ktx2` | 8 | 1,102 KB | 467 KB |
| `instance_index` (engine tests only) | 4 | 890 KB | 141 KB |
| `lines` | 8 | 231 KB | 52 KB |
| `sprites` | 7 | 160 KB | 32 KB |
| `environment` | 13 | 147 KB | 38 KB |
| `bloom` | 4 | 121 KB | 27 KB |
| `gltf` | 8 | 102 KB | 38 KB |
| `texcoords` (engine tests only) | 6 | 94 KB | 20 KB |
| `sky`, `background`, `ao`, `occlusion`, `lut` | 4, 4, 2, 1, 2 | 62, 51, 28, 16, 9 KB | 18, 13, 7, 4, 3 KB |
| Every file of the build | | 17,790 KB | 3,281 KB |

A game that caches every file stores 17.8 MB. One that uses no skinning, morph targets or KTX2 files stores 6.7 MB plus its small features.

How the data was produced: `bunx vite build --outDir <folder>` in the repository, then the sizes of each group's files in the written `null3d-files.json`.

The offline reload in each browser. The fresh project's production build has the guide's worker, which caches the start and the sprite feature. A first visit fills the cache. Then the server stops, and the page reloads from the cache alone.

| Browser | First visit | Offline reload | Run |
| --- | --- | --- | --- |
| Chrome 155 (Playwright, a Mac's GPU) | Threaded, isolated; the cache holds exactly the page, the start and the sprites | Threaded, isolated; no failed request but the worker's own check of the list | `bun run test:packages` |
| Safari 26.6.2, a Mac | Threaded, isolated; 59 files cached | Threaded, isolated, under the worker's control | offline-check-1791390521124 |
| Firefox 157, a Mac | Threaded, isolated; 59 files cached | Threaded, isolated, under the worker's control; only the browser's own `favicon.ico` request failed | offline-check-1791390669975 |

How the browser runs were made: a script served the build with the isolation headers. It added a reporting script to the page, which posted to a second port. The page reported its first start once the cache held the page. The script then stopped the server, and the page reloaded itself and reported again. Last, the page removed its worker and caches and closed its window. Safari and Firefox ran at 95aa3f907.

## Decision

1. The list. Each production build of pages writes `null3d-files.json` beside the page: `version`, `start`, `features` by name, and `head` by entry. The version follows the names and the bytes of every file in `start` and `features`, which name every file that `head` does. A fixed name such as `entry.js` therefore gives a new version when its bytes change. A copied shader file counts by its name, which holds the hash of its bytes. Two builds of one input give the same files and the same version in each source map mode. The bundler numbers its references to emitted files in the order of emission. Vite reads each file before it emits it, and modules transform in parallel, so that order can change from build to build. The code holds the addresses, but a source map keeps the expression that held each reference among its names. So the plugin gives each such reference in the maps of the page build and of each worker build a stand-in. The stand-in is the hash of the referenced file's name. For an address with a query, Vite writes a random key after the reference, and the stand-in replaces that key too. The stand-in has the length of what it replaces. The plugin gives the stand-ins to the map files and inline maps, which the bundler writes. A worker build also gives them to its entry's map object, because Vite writes the entry's map file from that object. The plugin edits no other map object. So the `map` of each script in the output that Vite's `build()` returns keeps the bundler's references. It also keeps the columns from before two edits of the plugin. Those are the shader addresses ([D-434](D-434-custom-shader-sets-beside-the-bundle.md)) and the emptied preload lists of the scripts that a worker runs. A program that reads the maps of a build reads the map files or the inline maps. Before the stand-ins, the plugin writes Vite's map object of each page script that Vite's preload step edits into its map file ([D-434](D-434-custom-shader-sets-beside-the-bundle.md)). The shader features take the names of `preload` (`skinning`, `bloom`, and so on). The loaders form four more: `gltf`, `ktx2`, `environment` and `lut`. The `gltf` group holds the meshopt decoder, which only glTF files use, and `ktx2` holds the transcoder. The stats overlay, the label loop, the preset check and the WebGL call timing are small, so they stay in the start. Each feature's list holds the shaders of every GPU path and device setting. A device can switch to another variant during play. For example, bloom on the 8-bit path moves to HDR color, which loads the start's builds without the tone mapping bit.
2. How the plugin groups files. The plugin reads the bundler's facts, not file names, so a project's own naming of files cannot move a file. Vite builds each worker in a bundle of its own, and copies its files into the main bundle without their modules. So the plugin adds a small plugin to each worker build that records them. A file's group then follows from the files that name it, starting at the pages and the entry scripts. The walk does not enter a feature's files from the start. It always follows a static import, which loads with its importer. In a script, Vite writes the list of files to fetch beside each import on demand (`__vite__mapDeps`). Those files load only with the import, which the walk follows itself, so the walk skips that list. A file that no walk reaches goes to the start, so a list errs toward caching more. Vite can drop a file that a worker copied while another file still names it. The plugin then writes the file back and adds it to the list. It does so too when an earlier build left the file in a folder that the build keeps. The worker build names the source from the project's root, so the plugin reads it from there, whatever folder the command runs in.
3. The service worker is the game's. The guide gives a worker of about 25 lines, not a tool. Its call to `cache.addAll` caches the page by its own address. That call keeps each response's headers, so the cached page stays isolated. The cache's name holds the list's `version`. On each visit with a network, the worker checks the list and caches a new build in one step. When one download fails, `cache.addAll` stores nothing, so a half-cached build never runs. Tools that write workers, such as vite-plugin-pwa, need more settings for the engine: its `.wasm` files, and files over their size limits. Their versions also move on their own, so the guide does not depend on one.
4. Lost isolation. A development build of the engine warns once when a service worker controls the page and the page is not isolated. That is the one sign of a worker that dropped the headers. Production builds drop the check with the other development checks. The guide says to check `crossOriginIsolated` after an offline reload.
5. Stable addresses. Every generated file that the plugin emits under the assets folder carries a content hash in its name, the tables of shared shader paragraphs included. Vite names the page's own files. The plugin empties the preload lists of the scripts that a worker runs, after Vite names them. So it adds a mark to the hash of each such script. The plugin also writes the address of a shader copy into a script after Vite names it. So each copy takes its final name before then, when a module first names it, and the script holds that name while Vite hashes it ([D-406](D-406-content-addressed-shader-tables.md)). Each name then identifies its bytes. A page that is open while a new build ships still asks for its own build's files, so the host keeps them for a while ([Hosting](../../docs/getting-started/hosting.md#let-browsers-keep-the-build-files)). The engine starts its workers from `blob:` scripts that it makes in the page. The offline test checks that no request fails with the server stopped.
6. The early core script's name. The plugin writes the start's files into the early core script after Vite named it, so the plugin names the script again. The plugin hashes the script's code with the list in it. The hash goes in each place where the naming pattern puts a hash, at that hash's length. The pages, Vite's manifest, the script's source map and the list of files then name the new file. The script's source map comment and inline map take the new name after the hash. So without a source map, the name holds the hash of the file's bytes. With one, the final bytes follow from the hashed code and the name, so a name still identifies its bytes. A pattern without a hash keeps its name.
7. The engine's own cache. The KTX2 loader keeps transcoded textures in Cache Storage, in caches whose names start with `null3d-` ([D-24](D-24-transcode-cache.md)). The guide's worker deletes only its own caches. The transcoder stays in the `ktx2` group, because a texture that the engine's cache does not hold still needs it.

Rejected:

- Caching every file of the build: 17.8 MB on every visitor's device, 2.7 times the start.
- Caching what the first visit downloaded: a feature used later then fails offline, and so does a device that switches variants.
- Grouping by file names: a project could change Vite's file names, or name a module of its own like an engine module. Either would move files between groups.
- Shipping a service worker in the engine: the owner's ruling, and a game's worker also caches its own files and decides its own updates.
- The start's files in a file of their own, which the early script fetches: the script must name that file. The plugin names that file in the bundle's last step, so the script still changes after the bundler named it. The page also makes one more request at its start.
- Renaming each script that names a shader copy in the bundle's last step: it repeats the bundler's whole chain of hashes. That chain runs through imports, worker addresses, pages and Vite's manifest.
- A version and an early script name that leave out the inline source maps: the map files would still change from build to build. So would the scripts with inline maps. A host or a check that compares two builds would then find changes in files whose code is the same.
- The stand-ins and the moved columns in each page script's map object too: the bundler writes no file from that object. Only a program that reads the output of `build()` would see the edit.
- Distinct names for the two engine cores: the bundler numbers its references in the order of emission, not by name. Two files of any names change places when their modules transform in another order.
- The start's files in the early script before the bundler names it: the list names the page's own scripts too. The bundler names those only after it hashes every script.

## Consequences

- `@null3d/vite-plugin` exports `FILES_LIST` and the `OfflineFiles` type. `packages/vite-plugin/src/offline.ts` holds the table of the loaders' modules. A new module that loads on first use joins the start until the table names it. A unit test checks that every module in the table exists.
- `packages/engine/src/page/isolation-check.ts` gives the development warning.
- `bun run test:packages` builds the fresh project with the guide's worker. The worker caches the sprite feature, which the page preloads. It stops the server, reloads, and checks a threaded, isolated start with no failed request. It also checks that the cache holds the page, the start's files and the sprites' files, and nothing else.
- `packages/vite-plugin/src/index.test.ts` builds the early script with two lists of start files, with each source map mode and Vite's manifest. The two names differ, and no file of either build names the name that the bundler gave first. Without a source map, the name holds the hash of the file's bytes.
- `packages/vite-plugin/src/offline.test.ts` checks that a module outside the build stays out of the list. A worker's `cache.addAll` would fail on its address and cache nothing.
- `packages/vite-plugin/src/index.test.ts` builds a page twice with a fixed entry name: once with a changed entry and once with a changed page. Each time, the version changes while the names stay.
- `packages/vite-plugin/src/index.test.ts` builds one project twice in each source map mode, with no timing. Its page, worker and early script name files, with a relative base. In the second build, a plugin of the test first emits one more file in the page build and in each worker build. It then removes that file, so each later file takes another reference.
- The test keeps the references of the page build apart from those of the worker builds. It checks that at least one file of each took other references. It also checks that every file of the two builds holds the same bytes.
- Without the stand-ins, that test fails: the map files differ, and with inline maps the early script takes another name and the list another version. Without the edit of a worker entry's map object, it fails with `true` and `'hidden'`: the worker's map file differs. Without the stand-ins of the worker builds alone, it fails with `true`, `'hidden'` and `'inline'`.
- Without the test's plugin in the worker builds, the test fails in each mode: no worker file took other references. Without only its extra file there, it failed in 1 to 4 of the 4 modes in each of four runs. The bundler's own order of emission decides which.
- Without the stand-ins, two builds of `tests/fixtures/existing-website` with inline maps and the guide's config differed in 3 to 10 scripts in each of four pairs. With them, at f25768109, two builds in each mode gave the same 793 files, or 1,374 with map files, and one version. That was one pair each with `false`, `true` and `'hidden'`, and four pairs with `'inline'`.
- In each of those pairs, 2 to 6 of the 40 or 41 references in the modules' code differed between the two builds. So the order of emission had changed.
- `packages/vite-plugin/src/index.test.ts` builds twice into a folder that the build does not empty, with a worker's file that the bundle loses. Both lists hold the file, with one version.
- `packages/vite-plugin/src/index.test.ts` builds a page and two workers that load shader copies twice, with two texts of a table. It does so with and without a shader list, and with map files and inline maps. Each script that names a copy takes a new name, and every name that both builds write holds the same bytes in both.
- `packages/vite-plugin/src/index.test.ts` builds two pages that share a script, once with a sketch that imports it and once without. Every name that both builds write holds the same bytes in both.
- Docs: `guides/offline-play`, `getting-started/install`, and the develop skill's release checks and troubleshooting table.
