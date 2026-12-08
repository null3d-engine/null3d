# D-400: A project's build copies only the shader builds of its listed words

Status: decided and built. The Vite plugin's `shaders.list` option narrows the copies of a production build, and `bunx @null3d/cli shaders record` writes the list. Task: none.

Summary: A production build that names a list of permutation words copies only the builds of those words from the engine's shader set, and compiles the project's own custom materials, effects and tone curves for those words alone. It ships only the listed builds of the custom materials, effects and tone curves that an add-on package ships compiled. It compiles none of the engine's shaders. The whole set is 7,597 files and 4,115 MB. The examples' 270 words copy 795 files and 257 MB, and a small scene's 6 words copy 218 files and 17 MB.

## Question

The plugin takes the engine's shader set from the release asset, from the folder that `NULL3D_ENGINE_SHADERS` names, or from a local build. A production build copies every file that the set's modules name. A page downloads the few files that its device needs, yet the host stores the whole set. How does a project outside the engine's repository ship only what its pages draw with? It has no checkout of the engine, and it compiles no shader.

## Rule

- A narrowed build draws every state that the project's pages offer, on every GPU path and every quality preset, as D-276's compiled list does.
- It needs no checkout of the engine and compiles none of the engine's shaders. It reads the set that it already has.
- It compiles the project's own custom materials, effects and tone curves for the listed words alone, so it never compiles, holds or ships a build that the list leaves out.
- It ships only the listed builds of the custom materials, effects and tone curves that an add-on package ships compiled.
- A listed word that no shader build of the project holds fails the build, and the message names the word. The engine's set holds most builds. The project's custom materials and add-ons hold the rest.
- A page that asks for a word outside the list fails that pipeline with a message that names the word as the list writes it. It never draws nothing in silence, and it never fails as a lost download.
- The dev server names a word that a page draws with and the list lacks, while the page runs, before a build ships the page. It keeps drawing with the whole set.
- A build without a list copies the whole set, and it warns with the size that it copied.
- The build never holds the whole set in memory (the reason for the hash pool of the streamed copies).

## Data

| Shader files that a production build copies | Files | Bytes |
| --- | --- | --- |
| No list: the whole set | 7,597 | 4,114,971,399 |
| The 270 words of `examples/shader-permutations.txt`, narrowed builds | 795 | 257,337,846 |
| The same words, whole device files that hold one of them | 794 | 363,991,448 |
| The fresh project's 6 recorded words, narrowed builds | 218 | 16,655,749 |
| The same words, whole device files that hold one of them | 237 | 82,502,342 |
| The fresh project's word `0x00000000` alone, narrowed builds | 176 | 11,986,701 |

How the data was produced: on one Mac with 18 cores, at commit a4fcf784d with this branch's changes, against the shader set that `bun run build` wrote. The set's shader sources are those of the 0.1.0 release, and it holds 8,148 files and 4,118,429,045 bytes. Other checkouts' shader builds ran beside the runs, at load averages from 15 to 100, so no time is given. A count takes the files of the build's `assets` folder that hold builds in the shader build's own form. It adds the paragraph tables and the module without builds, and the bytes are their sizes:

- The whole set and the fresh project's rows: `bun run test:packages --keep`. It builds the fresh project with the packed packages, and `NULL3D_ENGINE_SHADERS` names the checkout's set. Its `shaders record` wrote 6 words: `0x00000000`, `0x00000010`, `0x00000100`, `0x00001000`, `0x00004000` and `0x00040000`.
- The examples' row: `vite build` of `examples/vite.build.config.ts`, with `NULL3D_SHADER_PERMUTATIONS=` and the plugin's `shaders: { list: 'examples/shader-permutations.txt' }`. None of its 7,459 copied builds has a word outside the list. The same build without the list copied the whole set's 7,597 files and 4,114,971,399 bytes. Eleven demos of the build with the list drew in hold mode on WebGPU and on WebGL2, on a Mac's GPU. They are instances, security-camera, coat-and-sheen, translucency, weighted-transparency, sprites-lines, particles, morph-flowers, post-effects, decals and area-lights. The server of that check served no sample files, so the character demo stopped at its model's download (E1411) and drew nothing.
- The whole-file rows: a script over the set. It keeps each device file that holds a build of a listed word whole, and each table that those files import.

## Look

The options draw the same pixels. A build keeps a listed word's builds byte for byte, and a word outside the list fails its pipeline instead of drawing another build.

## Decision

The plugin takes `shaders: { list }`, a file of hexadecimal words, one on each line, in D-276's form. The path is relative to Vite's root. The streamed copies of a production build read each device file of the set on the hash pool's workers. A worker hashes the file and gives the permutation word of each build that it holds, from the same read. Then:

- A file whose builds the list all holds is copied whole.
- A file of which the list holds some builds is copied with those builds alone. The plugin parses it with Vite's parser and removes the other builds. It also removes the shared paragraphs and the imported names that no kept build reads. The parse refuses a file in another form, so a build never ships a file that it misread.
- A file of which the list holds no build gives way to one module with no builds. Its loader in the set's tables then names that module. A page that asks for one of its words loads it and finds no build, and the engine's message names the word.
- A table of shared paragraphs keeps the paragraphs that the copies import.

A build matches a listed word as the shader build does: a build's word, or that word with the bits that a device fixes cleared. The set's module of listed words, which the engine reads for its message, names the project's list. The build fails when a listed word is in no build: none of the copies, and none of the builds that the bundle holds. Those are the set's main module and the project's custom materials and add-on shaders. The plugin reads their words from the bundle's files. The examples' list holds 13 words that only such builds hold.

The dev server serves the whole set, so a recording sees every word. It also compares each word that a page draws with against the list. In a development build, the thread that draws reports each permutation word that a pipeline finds, once. It reads the words through the same lookup as a recording. The page fires an event with it. The plugin's client module on each page sends the word to the dev server, which reads the list again whenever its file changes. A word that the list lacks prints a warning in the terminal, once until the list changes. It also prints one in the browser's console of each page that draws it. The warning names the page, the word, the list and `bunx @null3d/cli shaders record` with `--extra`. A recording run sends no words, because it adds them to the list. A production build drops the reports with the other development checks, and its pages get no client module.

The recorder lives in the command-line tool, `packages/cli/src/shader-record.js`, which `bunx @null3d/cli shaders record` runs for a project. The repository's script runs the same code over the demos. The command starts the project's own dev server unless `--base` names one, and draws with the tool's browser launcher. Its `--scroll` scrolls each live page to its end, a window's height at a time. After each step it waits until the page has asked for nothing for 500 ms, at least 1 s and at most 15 s. A scene stage that a scroll reveals downloads its models and shader files, and its pipelines then ask for their words. The engine publishes its words only when the recording stops, so the page's requests are the signal that the recorder can read.

A run adds its words to the list that it names, so each level or mode can be recorded in a run of its own. The `--replace` option writes the run's words alone. The repository's script writes the demos' list afresh, so a word that no demo draws leaves it.

A project's browser tests already drive its states, so `@null3d/cli/shaders` lets them add the words they reach. Its `withRecordingSwitch` adds the switch to an address. Its `saveRecordedWords` ends a page's recording and adds the page's words to the list. The tool ships plain JavaScript, so the subpath carries a declaration file written by hand. A unit test holds the declarations to the module's exports.

A game's states that no run of pages reaches, such as a level behind a menu, need a person or a test to reach them. The `--manual` option opens one page in a visible window with the recording switch. The `--gpu` and `--preset` options choose its GPU path and preset. Enter in the terminal saves its words, and Ctrl-C asks before it discards them. A reload starts a new recording in the engine, so the command says so, and each page records in a run of its own.

A game that creates every object variant at setup, hidden, records nearly every word in one load. The engine builds a hidden object's pipelines, and each build reaches the recording through the same lookup as a shown one's. In the fresh project, a hidden object with a clear coat added its 16 words to the list, held and live, with or without `scene.warmUp()`. Shown, it added the same 16.

The list names words alone. So a listed word keeps its builds in every shader that has one, those of features that the pages never use too. The word without any bit set keeps the most: the engine's own passes and many features' passes draw with it. With the fresh project's list cut to that word alone, a build copied 176 files and 11,986,701 bytes. A list of shaders as well as words would keep less. The engine records words, though, and a list of words also serves the repository's compiled build (D-276). Every page's start draws its culling with that word. So the plugin refuses a list without it, and no build ships that cannot start.

The engine's message for a missing word gives the word without the device bits, padded as the list writes it. It names the command that records the list. It names the word of the build that the pipeline looked for, which a prepass pipeline takes without its prepass bit. A WebGPU pass that the start builds, such as culling or skinning, names its shader and the word in the same form.

Options rejected:

- Copy whole device files only, those that hold a listed build. It needs no parse, but a file holds every word of its features. It copied 1.4 times the bytes of the narrowed copies with the examples' list, and 5.0 times with the fresh project's words.
- Compile the listed words in a checkout of the engine, and name the result with `NULL3D_ENGINE_SHADERS`. It needs the engine's checkout, its Rust toolchain and a compile of every listed build. A project outside the repository has neither.
- Ship a narrowed release asset. A release serves every project, so no one list fits it (D-276).
- Leave the dropped files' loaders as they are. A page that asks for such a word then fails as a download that the server lacks. That message names neither the word nor the list.
- Narrow the dev server's set to the list, so a missing word fails on the dev server as in a build. A recording on the dev server would then see only the listed words. A new feature would stop the page that shows it, rather than name its word.
- Give the engine the list through a constant that the plugin defines, so the page compares on its own. The constant is fixed when the server starts, and a recording made while it runs changes the file. The dev server reads the file again instead.
- Pick the files to keep from their names. The feature that a file's name gives belongs to its shaders, not to the word, so every listed word would keep each feature's own files.

## Custom shaders and the list

A custom material builds into every variant of the standard material that a custom material can draw with, on both GPU paths, and the plugin splits the builds into 4 WebGPU sets and 8 WebGL2 sets (`material-builds.ts`). An effect or a tone curve builds into every variant of its template. Without the list's narrowing, a project with many custom materials compiled every variant, held each set's builds in memory until the bundle was written, and shipped them all, while its pages draw with the listed words alone.

So a production build with a list passes the list's words with each custom material, effect and tone curve that it compiles. The shader compiler makes only the builds whose word, or whose word without the bits that a device fixes, is listed. That is the rule of the engine's own narrowed set (`planned_builds` in `crates/null3d-shaders/src/lib.rs`, which the engine's recordings already use). It always makes the build without any bit, whose WebGPU build gives the material's vertex inputs, and the plugin refuses a list without that word anyway. A set that is left with no build is not written, and the engine's loader then gives no build for its words.

A material's value names the bits of every build that it has, and the engine reads them to decide what the material can draw: light through it, a thin translucent surface, a coat or a sheen, row values, a shadow caster and moving vertices. The compiler gives those bits from every variant of the material, whatever the list keeps. A page that draws a skipped word then gets the engine's message that names the word, as for the engine's own shaders, and never a material that lost a feature in silence. An effect's pieces, which join the engine's hosts, keep every build. The dev server compiles every build, and it warns about a custom shader's unlisted word as about the engine's, since the engine reports each word that a pipeline finds, whatever its template.

A production build writes each set as a file beside the bundle, which the bundler never reads, and holds the set's words for the list's check (D-434).

The list joins each compile request before the shader cache keys it. So an entry of every build never stands for a narrowed one, and a new list compiles the custom shaders again. Each set keeps its packed module, which holds the text that its builds share once. It keeps no full text of each build.

The compiler pool splits a material into one share of its builds for each worker. The first share also makes the WebGPU builds without any bit, which give the material's vertex inputs, and the pool takes the material's fields from it. The other shares make none of those builds again, so a short list's few builds are not swamped by copies.

The website's production build has about 40 modules of custom materials and a list of 285 words. It was measured with the plugin of release 0.1.7 and with the plugin of pull request #735, under Node, on an 18-core Mac. The two cold builds ran back to back with no shader cache (`NULL3D_NO_CACHE=1`), at a load of about 11:

| The website's build | Without the narrowing | With it |
| --- | --- | --- |
| Cold build, wall time | 282 s | 117 s |
| Cold build, CPU time | 2,149 s | 864 s |
| Cold build, peak memory | 9.18 GB | 5.96 GB |
| Build with the cache, wall time and peak memory | 34 s, 9.55 GB | 18 s, 6.57 GB |
| The shader cache | 2.9 GB | 1.8 GB |
| The project's own material sets, WebGL2 | 452.5 MB | 318.0 MB |
| The project's own material sets, WebGPU | 56.1 MB | 43.1 MB |
| The whole output | 1,159.8 MB | 1,012.4 MB |

The output keeps its 4,147 files: the list holds skinned words, so no set goes empty. These figures leave the sets that add-on packages ship compiled whole, in both builds.

A null3D add-on package ships each of its custom materials, effects and tone curves compiled, with a module for each set beside the shader's module, as its own build writes them for every word. An add-on that ships `.wgsl` files instead is compiled with the project's own shaders, for the listed words alone. A production build with a list reads each such set as Vite loads it, keeps the builds of the listed words by the same rule, and packs them again, so the text that only the dropped builds used goes too. A set's module that is not in the packed form fails the build, as for a build that ships WebGPU alone. The shader's module itself keeps the bits of every build. With the website's list, its add-ons' 98 sets, as the packages install them, go from 117.7 MB to 64.4 MB: WebGL2 materials from 102.9 MB to 55.6 MB, and WebGPU materials from 14.6 MB to 8.6 MB.

A packed module holds string literals of megabytes. The plugin finds where each one ends with a scan from quote to quote. A regular expression that matched the literal made Bun's engine give up on a set of about 1 MB and report no match, which failed the build.

Options rejected for custom shaders:

- Drop the unlisted builds when the plugin writes the sets. The compile, the cache and the memory of every build stay. On a host with no cache between builds, the compile is most of the build's time.
- Compile each listed word in a call of its own, so the cache keeps one entry for each word. A material then compiles its template once for each word. Each share of the compiler pool would hold a few builds.
- Give the material's bits from the kept builds alone. A material whose list drops its caster builds would then cast no shadow and report nothing.

## Consequences

- `packages/vite-plugin/src/shader-list.ts` reads the list and narrows a device file and a table. Its `listedCompiler` adds the list's words to each custom material, effect and tone curve that a production build compiles. Sky layers and whole shaders keep every build. `listedSetModule` in `material-builds.ts` narrows an add-on package's set, and `unpackShaderModule` in `pack.ts` reads a packed module back.
- `MaterialSource` and `EffectSource` in `crates/null3d-shaders` take the words. A material's output names the bits of every build it has.
- The hash worker, `hash-worker.js`, scans a file's words in the same read as its hash. The plugin's `index.ts` takes the option and replaces the module of listed words. It fails on a missing word, and it reports what it copied.
- `packages/engine/src/gpu/variants.ts` names the missing word as the list writes it. The two GPU paths pass the word of the build they looked for. The WebGPU passes that the start builds, such as culling, name it through `missingShader`. In a development build, `reportPermutations` hands the drawing thread's words to the page, which fires the event of `shared/permutation-words.ts`.
- The plugin's `hot.ts` writes the client module that sends the words, and `UnlistedWords` in `shader-list.ts` compares them with the list on the dev server.
- `packages/cli/src/shader-record.js` holds the recorder, `shaders.js` the command, and `tools/shader-permutations.ts` records the pages that `tools/example-record-targets.ts` lists: every demo and the null3D half of every comparison.
- `bun run test:packages` records the fresh project's words, builds with them, checks the copies and starts the page on both GPU paths. It also builds with a list that holds only the word without any bit, and checks that the page names a word of the recording.
- The guides `guides/shader-builds`, `guides/deterministic-simulation`, `getting-started/network-use`, `getting-started/install` and `cli/null3d`, both READMEs and the develop skill describe the option and the command.
