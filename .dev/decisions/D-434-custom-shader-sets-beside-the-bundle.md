# D-434: A production build writes custom shader sets beside the bundle, and streams the engine's shader archive

Status: decided and built. Lists of words for each custom material wait for the owner. Task: none.

Summary: A production build writes the build sets of a project's custom shaders as files beside the bundle, which the bundler never reads. It streams the engine's shader archive to disk and unpacks it one file at a time. The website's peak build memory falls from 10.6 GB to 4.3 GB with no cache, and from 7.7 GB to 4.4 GB with a cache. It ships the same builds.

## Question

The website's production build reaches its host's memory limit, and one build was stopped for lack of memory. Its list of permutation words already narrows its custom shaders (D-400). What holds the memory, and what cuts it without a change to what the build ships?

## Rule

- A build with a list ships the same builds as before, and a build without a list ships every build as before.
- The website's peak memory falls well below 8 GB.
- A page loads each set from the same place in its output as before, and the offline list names it.
- A build never decompresses bytes whose hash it has not checked.

## Data

| The website's production build | Wall time | CPU time | Peak memory | Load average |
| --- | --- | --- | --- | --- |
| Before, no cache (`before-cold`) | 143 s | 1,005 s | 10.64 GB | 13 to 23 |
| After, no cache (`after-cold`) | 146 s | 1,003 s | 4.30 GB | 23 to 35 |
| Before, engine's shaders cached (`before-warm`) | 139 s | 1,017 s | 7.71 GB | 15 to 26 |
| After, engine's shaders cached (`after-warm`) | 113 s | 740 s | 4.44 GB | 10 to 22 |

| What the build wrote | Before | After |
| --- | --- | --- |
| Custom material files | 478, 353,680 KB | 478, 353,916 KB |
| Custom effect and tone curve files | 6, 112 KB | 6, 112 KB |
| Add-on packages' set files | 98, 62,300 KB | 98, 62,300 KB |
| The whole output | 949,564 KB | 949,808 KB |

| The engine's shader archive, 44 MB, 8,146 files | Time | Peak memory |
| --- | --- | --- |
| Before: download, decompress in memory, unpack | about 4 s | 8.6 GB |
| After: stream to a file, check, stream through the decompressor to the files | 3.7 to 5.0 s | 0.1 to 0.2 GB |

How the data was produced: an Apple M5 Max with 18 cores and 128 GB. The website at release 0.1.8 with its list of 285 words, built with `bunx --bun vite build`.

"Before" is the published plugin of release 0.1.8, and "after" is this branch's plugin, built and copied into the website's `node_modules`. Each run cleared the project's shader cache, so each compiled every custom shader. A run with no cache also started with an empty engine shader cache, so it downloaded the archive.

Peak memory is the maximum resident set size that `/usr/bin/time -l` gives. A sample of the build's processes every two seconds gives the memory over time. Other checkouts' jobs ran beside the runs, at the load averages given, so CPU time varies by about a quarter between runs.

The archive's figures come from a script that runs the plugin's fetch alone, in Bun and in Node. The unpacked files are the same as those of the cache.

## Look

The options look the same. A page loads the same builds, and the build only writes them in another way. Fourteen of the website's demos drew from the build on WebGPU and on WebGL2, in Chrome on a Mac's GPU. Thirteen of them have custom materials or effects.

The only message was that of a word that the website's list lacks: the island's custom material 137 asks for the shadow caster build of `0x03000010`. The list holds `0x01000010` without the caster bit, and this change does not change which words a build compiles.

## Decision

The list already narrows the website's custom shaders. A car paint material builds 480 variants and 74 MB of text without the list, and 228 variants and 34 MB with it. The file count stays at 478, because each set keeps the builds of the word without any bit. It keeps them for each value of the bits that a device fixes.

The compiler itself takes about 50 MB on each worker. Two other costs held the memory:

- The fetch decompressed the archive into one buffer of 4.26 GB, then read the files from it. The build peaked at 8.6 GB in the first seconds, and the process kept about 6.4 GB resident for the rest of the build.
- The bundler took in each custom set as a module. It parsed and minified 361 MB of text and held it until it wrote the bundle. The build's memory climbed from 2.8 GB to 5.5 GB as the sets came in, and peaked at 7.7 GB.

So a production build writes each set as a file of its own. The plugin packs a set's builds as before and writes the module to a temporary folder. Then it copies the module to the output with the engine's shader copies. Its name holds a hash of its bytes. The importing module names it by its place in the output, and the offline list names it.

The build writes that address into each finished file that imports a set, as it does for the engine's copies. The new address has another length than the mark it replaces, and a finished file is mostly one line.

So the build moves the columns of the file's source map by the same edits. It moves each copy of the map that the build writes. That is each map file of the file, or the map inside the file's last comment when the build inlines its maps.

A map file has the name that the bundler gives it, which a project can set with a pattern of its own. When a worker build's pattern gives its entry's map another name, the entry has two map files. One is the worker build's own, and Vite writes the other beside the entry.

A pattern in the page build also meets a fault of Vite 8.3.8. Its preload step replaces the preload mark of each on-demand import in a page script, which changes the length of the line. When an import has files to preload, the step also puts a line before the code. It moves the script's map object, but it updates only a map file with the script's name and `.map` after it.

So the build first writes that map object into the map file of each script that the step edits, and then moves it ([implementation notes](../implementation-notes.md#a-sketch-module-that-does-not-load)). The map file of each other script stays as the bundler and the other plugins wrote it.

A script that the step edits takes Vite's map object in its map file, as Vite's own map file does. A plugin may edit such a map file after Vite's step and before the null3D plugin's last step. With a pattern, that edit is lost. Such a plugin edits the map object too, or runs after the null3D plugin.

Without this, a profile of the build charges a function's work to its neighbour on the line. The allocation check then fails a function whose budget it does not know.

The module's text is a template literal, the form that the minifier gave it before, so the files keep their size. The build adds each set's words to the words that the list checks, so a listed word that only a custom shader holds still counts. The build prints what it wrote.

The fetch writes the archive to a file beside the cache and hashes it as it arrives. Once the hash matches, it streams the file through the decompressor into a tar reader, which writes each file in turn. It holds one piece of the archive at a time. It prints how long the download and the unpack each took.

The website reported that the fetch took 747 s on a Mac. Nobody reproduced it, and its cause is not known. Here the fetch took 3.7 to 5.0 s on an idle machine. At a load average of about 90 it took 9.6 s to download and 10.8 s to unpack.

The build log now prints the download time and the unpack time apart. A slow fetch then shows which stage was slow.

Options rejected:

- Drop the sets from the bundle when the plugin writes it. The bundler has already parsed and held them by then.
- Decompress the archive as it downloads, and check the hash at the end. It took the same time, and it runs the decompressor and the tar reader on bytes that the build has not checked.
- Write the add-on packages' compiled sets beside the bundle too. They are 62 MB, a sixth of the custom sets. The list narrows them as Vite loads them, so writing them as files would need the narrowing in a second place.
- Write a script's map object into its map file wherever their mappings differ. A plugin can move a map file and leave the map object as it is. The copy would then undo that edit for a script that Vite's step leaves alone.
- A list of words for each custom material. It would cut the 478 files further, because a set would keep only the words that its own material draws with. It needs a change to the list's form and to the recorder. The owner decides.

## Consequences

- `packages/vite-plugin/src/index.ts` writes the sets in production builds through the copied shader files, holds their words for the list's check, and reports them. The dev server keeps serving the sets from memory.
- `material-builds.ts` gives each set its words, and `pack.ts` writes a pack's text as a template literal for files that the bundle never minifies.
- `engine-shaders.ts` streams the archive to a file, checks it, and unpacks it through `TarReader`.
- A fetch first removes the download files and unpacking folders that a killed build left in the shared cache. Each name holds a random part, so two builds never share one, even with the same host name and process id.
- A fetch removes any such file that has not changed for an hour. No build can see the builds in other containers, but a fetch takes seconds. A long unpack also marks its files as changed every minute, so a live build's files never look an hour old. A download that gets no byte for five minutes fails and falls back, so a stalled one never looks an hour old either.
- `source-map-edits.ts` gives the edits of each rewritten address. The build moves by them the columns of each map file of a file and of the map in its last comment. A script's map object keeps the bundler's columns, because the bundler writes no file from it ([D-102](D-102-offline-play.md)). A unit test checks that `rewriteWithMaps`, which the step calls, moves each copy and leaves that object unread.
- `syncMapFiles` in `source-map-edits.ts` writes Vite's map object of each page script that Vite's preload step edits into a map file that the project's pattern names. The plugin records those scripts as it renders them, by Vite's mark beside each on-demand import. It reads no other map object, and none of a script whose map file Vite writes. A unit test checks both.
- A page script's map file has the name in the bundler's record of the script. The page build holds a worker build's scripts as plain files, so each worker build records the map files of its scripts (`workerFilesPlugin` in `offline.ts`). A unit test checks that record.
- `packages/vite-plugin/src/index.test.ts` builds a page, a worker and a script that the worker imports on demand, each with an address. It checks the source line of a text after each address, in every map of the script. It does so with `true`, `'hidden'` and `'inline'`, and with a pattern for the names of the map files in the page and worker builds. Without the map names from the bundler, the pattern cases fail: the page's map gives the line of the shader module.
- The page of that test also has an on-demand import. Without the write of Vite's map object, the pattern cases fail: the page's texts map to no source.
- Another build test with such a pattern has a page whose on-demand import has no file to preload. So Vite puts no line before the code. A copy that handles only that line fails it: the text after the import's empty list maps to another column.
- In a third, a plugin puts a line before each script and its map file, and the page has no on-demand import. Without the record of the scripts that Vite edits, the copy undoes that plugin's edit, and the text maps to no source.
- The guides `guides/shader-builds` and `getting-started/network-use` describe the files and the fetch, and D-400 points here.
