# D-70: Shader hot reload, and compiles off the dev server's thread

Status: decided and built. Task: M2-J2.

Summary: The Vite plugin compiles WGSL on up to 8 worker threads, so a custom material takes 269 ms against 960 ms on one thread. On the dev server, a WGSL edit reaches the page under its key, and the backends build new pipelines while the old ones draw. The dev server compiles each build of a custom material when a page first draws with it, and not the whole set. An edit that changes a material's uniforms, textures or vertex inputs reloads the page, as does an edit to a custom effect or tone curve. The last of two quick saves of a file reaches the page.

## Question

How does an edit to WGSL reach a running dev page without a reload? And how does the Vite plugin compile WGSL without blocking the dev server, which then answers no request?

## Rule

- An edit to WGSL shows in a running dev page within about a second, on WebGPU, compatibility mode and WebGL2.
- No frame loses an object while the new shader builds. A broken edit shows in Vite's overlay, and the page keeps the old image.
- The dev server answers other requests, such as the engine's worker probe, while a shader compiles.
- Production builds carry none of it.

## Data

On Node's own thread on the M5 Max, one custom material compiles in about 960 ms. The compile builds 80 variants (16 WGSL, 64 GLSL) and writes 4.7 MB of JSON. While it runs on that thread, the dev server answers nothing, and the worker probe times out in CI (#199).

Compile time of one custom material, by the number of compiler threads, on the M5 Max (18 cores) at a load average near 35:

| Threads | Median |
| --- | --- |
| 1 (Node's thread) | 960 ms |
| 2 | 845 ms |
| 4 | 525 ms |
| 8 | 269 ms |
| 12 | 190 ms |

The process grew by 185 MB with 8 threads and 233 MB with 12, so each thread holds about 20 MB.

The time from an edit to the first frame read back with the change, in the hot reload browser test. The runs were in Chrome on the M5 Max, at a load average of 36 to 45 from other work:

| Edit | WebGPU | Compatibility | WebGL2 |
| --- | --- | --- | --- |
| Surface function in a `.wgsl` file | 1,077 to 2,027 ms | 795 to 866 ms | 572 to 731 ms |
| Surface function in a tagged literal | 855 to 1,125 ms | 691 to 726 ms | 466 to 722 ms |
| Full shader in a tagged literal | 90 to 181 ms | 166 to 172 ms | 58 ms |

Timing logs split one update. The watcher took 10 to 120 ms and the compile 400 to 1,200 ms. The transfer to the page took 50 to 300 ms, and the GPU's new pipelines 10 to 50 ms. The first edit after a page load was the slowest, while V8 still optimizes the compiler's WebAssembly. No frame skipped a draw in any run (`skippedDraws` 0).

How the data was produced: `NULL3D_PORT=17473 bun run --cwd tests test hot-reload.spec.ts`, and a script that timed `CompilerPool.material` at each size.

## Decision

1. The plugin compiles on a pool of worker threads: one for each core but one, at most 8. A custom material's builds split into one share per thread (`MaterialSource.share` in the shader compiler), and the shares join in build order. The output is the same as one compile on one thread. 8 threads halve the compile against 4, for about 80 MB more.
2. On the dev server, the plugin gives the WGSL of each `.wgsl` file a key: its path. A tagged literal's key is its script's path with the literal's place. When only that WGSL changes, the plugin compiles it and sends it on Vite's channel under the key. A client module that the plugin injects into each page fires the event `null3d:wgsl` on the page's global object. Each engine on the page passes the update to the thread that runs its sketch.
3. A script whose code changed outside its tagged literals runs again, so Vite reloads the page. The plugin compares the code with every literal's text left out.
4. An update applies only when the new WGSL keeps the material's uniforms, textures, vertex locations, vertex attributes and base color. Those set the material's layout of values and its shading code in the core. Any other change reloads the page. A whole shader always reloads, because code outside the engine draws it.
5. The materials send the new shader under the template that the key's WGSL already has. The thread that draws lists the template as replaced. Its backend builds each live pipeline of the template again in the background: `createRenderPipelineAsync` on WebGPU, and `KHR_parallel_shader_compile` on WebGL2. The old pipeline draws until the new one is built. On WebGL2, Safari's Metal translator sometimes fails a link at random. Such a link runs once more, also in the background. A build that fails otherwise logs why and keeps the old one.
6. WGSL that does not compile goes to Vite's overlay and the terminal, and no update goes out. The script's last applied code stays the base of the comparison, so the next good edit sends every literal changed since.
7. Every engine part is behind `DEV`, so a production build drops it.
8. The hot contract covers custom materials only. An edit to the WGSL of a custom effect or a custom tone curve reloads the page, as a whole shader does. Both come from custom post effects (#351). Their WGSL takes the same keys, but nothing on the page applies an update to them:
   - An effect's shader is a template in the same shared template table as the materials'. A swap needs a contract of its uniforms and its depth read, which set its bind group and its block of values in the core. It also needs the effects to take updates as the materials do.
   - A tone curve is built into every variant of the engine's final pass. A swap replaces the final pass's template, which the engine owns, not a material.
   - A reload shows every such edit correctly, at the cost of the sketch's state. That is the right default until the swaps exist.
9. The last save of a quick burst reaches the page. Vite's file watcher drops a change of a file that comes within 50 ms after the last change of that file it reported. It does not delay it, so no event follows. Vite also runs the updates of one file at the same time, with no queue. A new shader compiles slowly and one compiled before returns from the cache, so an earlier save's update can finish last. So the plugin (`FileUpdates` in `hot.ts`):
   - numbers each update of a file, and an update that a newer one of its file overtook sends nothing, not even its error;
   - reads the file again 200 ms after each update read it, past the watcher's window. When the file holds other text and no newer update has started, the plugin reports the change again. The server then runs it as the watcher's own report.

10. On the dev server, a custom material compiles one build at a time, as a page first draws with each. A material has over a thousand builds since the standard material gained its later features, and a page draws with a few.
   - The load of the WGSL compiles the build without features for both GPU paths. The result holds an id in place of the builds: a hash of the WGSL and of the shared modules that it reached.
   - The engine asks for each exact build by the id, the GPU path and the permutation word, over a `POST` to `@null3d/words` below the server's base. The asks of one frame go in one request, and the server gives them to the compiler threads together.
   - The server keeps the text behind each id until it stops, so an edit never changes the text of a request under way, or of a page that still runs the older text. A server that restarted refuses an id that it did not give, and the page says to reload.
   - The object waits as it does for a set of builds. The pipelines that wait count as pending, so the first frame and the picture tests wait for them.
   - A request that fails ends the frames with E1424, as a file of builds that does not download does in a build of the project. The server answers a fault in the WGSL apart from its own errors, so only the fault lets the frames go on. During a live edit the old shader still draws, so a lost request then keeps it, and the console says so. The next save asks again.
   - An error in a later build goes to the overlay and the terminal with its file and line, once for each file that holds the WGSL now, and the names of the builds that have it, which name the features. The frames go on without the objects that need it. The next WGSL of the file that compiles reloads the page.
   - A server in Vite's production mode compiles every build at the load, as a project's build does. The engine leaves its development code out there, so it asks for none.
   - Measured on a Mac with an Apple M5 Max that ran other work: the water demo's first load took 10.4 s at a load average of 27, against 108.1 s at 41 before. The server used 15.8 s of processor time against 415.5 s. After an edit, the new water drew in 0.6 s. A second start with the cache took 2.5 s. The Island showcase took 14.9 s first and 7.8 s with the cache, whose folder then held 3.8 MB. The edit's time before this change was not measured.
   - A production build is unchanged: it compiles and checks every listed build, and writes the sets of [D-107](D-107-custom-material-files.md). Effects and tone curves keep their sets on the dev server too.
   - Rejected: compiling the listed words on the dev server. A page that draws with another word would then fail there. Also rejected: one Vite module for each build, which stays in the module graph and reloads with it.
11. The shader cache holds up to 4 GB. A build that writes to it deletes the plugin's own entries that no build used for longest, never those of its own run. A checkout of the repository had grown to 19 GB, since each edit of a material left an entry with every build of it.

## Data: quick saves

Two saves of a `.wgsl` file on a dev server with the plugin, 6 bursts for each gap. A burst is lost when the last update that the server sends holds the first save. A script saves and reads the server's updates. It runs on Linux in a container, where the watcher reports file events at once, as in CI:

| Gap | Lost without the check | Lost with the check |
| --- | --- | --- |
| 0 to 30 ms after the watcher reports the first save | 24 of 24 | 0 of 24 |
| 40 ms after that report | 4 of 6 | 0 of 6 |
| 50 to 100 ms after that report | 0 of 24 | 0 of 24 |
| 0 ms after the first save | 0 of 6 | 0 of 6 |
| 10 to 40 ms after the first save | 24 of 24 | 0 of 24 |
| 50 to 100 ms after the first save | 0 of 24 | 0 of 24 |

On a Mac without fsevents, Vite's watcher polls every 100 ms and reads the later save. With the watcher on file events, Node's events on a Mac arrive about 100 ms late. So the watcher drops no save on a Mac: 0 of 216 bursts, over both watchers and both ways of timing the gap.

The overtaking update does show on a Mac. A burst script saves a new shader, then 60 to 250 ms later a shader that the cache holds. Without the numbering, 5 of 5 such bursts end on the first save: 3 in `.wgsl` files and 2 in tagged literals.

The shader-edit browser test saves its fix about 40 ms after the watcher reports the broken save, inside the watcher's window. So on CI's Linux machines it reaches the dropped save, and only the check sends the fix.

The check adds no wait before an update. In the shader-edit test on a Mac, a file edit reaches the page in 1,203 ms at the median of 60 runs. Without the check, the median of 15 runs is 1,240 ms.

Two unit tests in `wgsl.test.ts` play both faults with no timing: `sends the last of two quick saves of a WGSL file to the pages`, and the same for a script's tagged WGSL. One save comes with no event of its own, and a slow update finishes after a fast later one. Each fails on a plugin without the numbering and the check.

## Consequences

- The plugin has `compile-pool.ts`, `compile-worker.js`, `compiler-calls.js`, `hot.ts` and `word-builds.ts`. The engine asks for builds in `scene/word-builds.ts`, in development builds alone. The worker and the calls are plain JavaScript, so Node runs them without type stripping. The compile functions in `wgsl.ts` are async.
- A save whose event the watcher drops reaches the page through the check. That check comes 200 ms after the update before it read the file, and the compile follows.
- Only the newest update of a file sends. An editor that autosaves more often than a compile takes shows nothing until the person pauses.
- The engine has `shared/wgsl-updates.ts`, `Materials.updateShaders`, `ImageTable.setShader` and its list of replaced templates, and the backends' swaps.
- Cached spot and point light shadows of a still scene keep the old shape of a vertex offset until something in their view moves. A uniform change through `set()` behaves the same way.
- Custom effects and tone curves (M2-F5) take the same keys but have no contract. So an edit to their WGSL reloads the page (decision 8). A hot swap needs their own contract in `hot.ts` and a consumer of `updateShaders`.
- Docs: `guides/custom-shaders` (hot reload) and `getting-started/install`. Skill: `null3d-develop` `shaders.md` and `testing-and-debugging.md`.
