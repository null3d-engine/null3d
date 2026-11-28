# D-406: Content-addressed shader paragraph tables

Status: decided. The plugin names each table of shared shader paragraphs, and each copied device module that imports one, by a hash of its final bytes. Built: the table plan, the import rewrite, the build check and the tests. Pending: none.

Summary: Every generated file that the plugin emits under the assets folder carries a content hash in its name. A table's name hashes its final content, and a module that imports the table takes a new name too. A host may then keep those files for a year without serving an old table to a new page.

## Question

A release can change the paragraphs that a shared table holds. How does a build keep that table safe under a one-year immutable cache?

## Rule

A generated file that the plugin emits under the assets folder carries a content hash of its final bytes in its name. The client build and every worker build give one table the same name. A name never stays the same when its bytes change.

## Data

The fault is a production build served with `Cache-Control: public, max-age=31536000, immutable`. The plugin named the tables by their kind, such as `shader-paragraphs-wgsl-area-lights.js`, so every build wrote them at one name. A visitor's cache could hold a table from an earlier deploy, while the page's device module came from the new build. The browser then reported `The requested module './shader-paragraphs-wgsl-area-lights.js' does not provide an export named 'AREA_LIGHTS_SHARED_126'`.

The engine reported E1404 and stopped the render worker, so the page lost its scene. A tool that rewrites a copied module and leaves its content-hashed name in place has the same fault.

A table's final content depends on the build. Without a list of permutation words, the table keeps every paragraph. With a list, it keeps only the paragraphs that the importing device modules name. The plugin therefore plans every table before it names a module:

1. It reads the imports of each copied device module, from the head of its bytes. It collects the names that the modules take from each table.
2. It narrows each table to that union when the build has a list. It hashes the final content and gives the table the name `shader-paragraphs-<kind>-<8 hex>.js`.
3. It rewrites each importing module's import line to the table's new name. It hashes the module's final bytes and copies the module under that hash.
4. It fails the build when a module imports a name that its table does not export. The message names the module, the table and the missing names.

All naming happens in one pass of the client build's `generateBundle`. Only that pass sees every copy from the page's build and from the worker builds. A worker build therefore emits no table of its own, and the two builds cannot disagree about a table's name.

The hash follows a dash, as the names of the copied device modules do. The size report's table readers, `tools/build-wasm.ts` and the `Size-Growth:` trailer check all read `-<8 characters>` before the extension. The preview server's `HASHED_ASSET` reads the same form, so it sends a table with an immutable cache. A dot before the hash would hide a table from those readers, and the size gate would then drop it without a failure.

The plan follows a measured run. `bun test packages/vite-plugin/src` ran 255 tests on this Mac: 215 pass, 40 skip and 0 fail. The test runner took 2.95 s of its own time, and 2.96 s of real time. The 1-minute load average was 6.9 as the run ended.

A fixture build with a two-word list and two device modules wrote its narrowed and rewritten files in 3 temp files, 1,000 bytes together. A whole build reads one importing module's head and copies the rest in 1 MiB chunks. Its memory therefore follows neither the module nor the set.

The temp folder keeps one rewritten copy of every module that imports a table until `closeBundle`, so its disk follows the sum. The final tree's set holds 7,391 such modules, 4,058 MB together, and the largest is 1.83 MB.

The add-on page build copies the whole set, and its real peak is higher than the heavy check reports. The command is `NULL3D_TEST_MEMORY_MIB=1280 bun test --preload ./tests/lib/memory-ceiling.ts --conditions=null3d-source packages/cli/src/add-on-page-build.test.ts`.

Two `/usr/bin/time -l` runs of it gave 1,294 MiB and 1,491 MiB. The reviewer's two runs gave 1,252 MiB and 1,652 MiB. A 20 ms process-tree sampler gave 1,296 MiB and 1,333 MiB.

The peak belongs to the bundler's own bundle of the page, not to the table plan. The plan keeps each name once, and a copy's rewrite streams its head and 1 MiB chunks. The heavy check samples `process.memoryUsage.rss()` from a JavaScript timer. The native Rolldown build blocks that thread, so the sample misses the peak.

The sample sees the JavaScript phases, which include the plan, at 955 MiB. The higher peak comes from the native phase, before the plan exists.

Three of the four real readings exceed the 1,280 MiB ceiling, although the check passes. The ceiling therefore does not see a native build's peak, which is a caveat of the check.

## Look

The options look the same. A file's name is not part of what a page draws.

## Decision

The plugin plans the tables and names every file by the hash of its final bytes. Options rejected:

- Keep the fixed names and shorten the cache lifetime: every engine file then waits for a check. That slows the start on a slow connection, and the gain is one fault removed.
- Add a version query to the import: the module's own bytes still carry no hash. A tool that rewrites a copied module then leaves a name that identifies other bytes.
- Let a service worker purge the old files: an offline app cannot promise that every visitor runs the worker before the fault.
- Name the tables by the build's version: the same table changes address on every build. A cache then never serves a second build, and the host stores redundant copies.

## Consequences

- `packages/vite-plugin/src/paragraphs.ts` holds the table plan, the import rewrite and the missing-export check.
- `packages/vite-plugin/src/index.ts` plans the tables before it names the copies, and names each copy by its final bytes.
- The worker builds emit no table. The main build emits every table, so the client and the workers use one name for one table.
- `null3d-files.json` lists the hashed tables in each module's `loads`.
- A module that imports a name its table lacks stops the build with a message that names the module, the table and the names.
- Docs: [D-102](D-102-offline-play.md) point 5, `getting-started/hosting`, and `guides/assets-pipeline`.
- The error page of E1404 names the table case, which an older build or a mixed deploy causes, and its fix.
