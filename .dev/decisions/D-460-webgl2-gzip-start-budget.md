# D-460: The WebGL2 start's gzip figure rises to 454 KB

Status: decided. Task: the baked-light diagnostics branch.

Summary: The probe grid's sampling in every lit build and the scene color's dither push the two
WebGL2 starts past the 448 KB gzip figure. They measure 462,905 and 461,909 bytes. The owner
approved raising the figure to 454 KB, leaving about 2 KB for another machine's build.

## Question

Does the start's gzip budget rise to hold the probe grid's sampling, which production now needs in
every lit build, and the scene color's dither?

## Rule

Only the owner raises a start budget ([D-14](D-14-js-budget.md)). The figure must hold the
measured start plus a little room for another machine's build, and the trims that pay it back
land first.

## Data

| Measure | Before | After |
| --- | --- | --- |
| Pipelined WebGL2 start, gzip | 462,905 bytes | 462,905 bytes |
| Drawing on the main thread, WebGL2, gzip | 461,909 bytes | 461,909 bytes |
| The figure | 448 KB (458,752) | 454 KB (464,896) |

How the data was produced: `bun run build` on the joined branch at main 50217f6af with the two
reductions below, reading the size report's start table.

The two reductions shrank the starts first. Compacting the grid sampling's generated code saved
545 and 587 bytes. Loading the development-only pixel probe on its first call took the
sketch-worker part from 108,046 to 107,456 bytes gzip. The remaining growth is the grid's sampling
in every lit build, about 600 bytes gzip per grid-carrying program, and the scene color's dither.

## Options

- Raise the figure by 6 KB: holds both starts with about 2 KB of room. Chosen.
- Split the lit shader family by grid presence for a first-use load: repeats the family per state
  and passes the shader manifest's build budget.
- Trim another feature out of the start: the lighting report is already loaded on first use. The
  post pipeline cannot move without an API change.

## The own-face shadow move: 457 KB

The move off a receiver's own face, for spot, point and sun lights ([D-16](D-16-moving-casters-and-bias.md#a-triangle-that-faces-away-from-the-sun)), adds code to every lit build. After it joined main at 1adf082a8, the pipelined WebGL2 start measured 465,646 bytes after gzip, 750 bytes over 454 KB, and the start that draws on the main thread 464,633. The figure rises to 457 KB (467,968), which leaves about 2 KB for another machine's build, under the owner's standing ruling that a start budget rises without waiting for the owner. No trim pays it back yet; the trims of [D-14](D-14-js-budget.md#trims-still-owed) are the place for one.

## The texture load's progress: 460 KB

The texture stages count each residency group against the textures that its loads started. They follow every load and full chain, and give a share of done work with the reason for each wait ([D-426](D-426-texture-load-progress.md)). The page also counts the start's pipeline builds. The sketch worker's start file grew by 959 bytes after Brotli and the page's by 393. Against main at e439efe7f, the pipelined WebGL2 start grew from 466,534 to 468,136 bytes after gzip, 168 bytes over 457 KB.

The pipeline count cannot load on first use. Every page that passes `onProgress` reads it from the core's start, the engine test page among them. A browser test refuses a first-call part on that page. Under the owner's standing ruling, the figure rises to 460 KB (471,040), which leaves about 2.8 KB for another machine's build. No trim pays it back yet; the trims of [D-14](D-14-js-budget.md#trims-still-owed) are the place for one.

How the data was produced: `bun tools/build-wasm.ts --check-size --base origin/main` on this branch, reading the start table and the growth table of both builds.

## The stage 2 host input services: 460 KB

The stage 2 native page input migration moves browser event normalization, pointer lock and gamepad
reading into the web host input service and makes the page input capture consume normalized host
input events. The first build measured 469,333 bytes gzip for the pipelined WebGL2 start, 1,365
bytes over 457 KB. Slimming the new modules brought the start to 468,907 bytes: compacting the
web input service, the page input, the gamepad watch and the visibility helper, and exporting a
small visibility observer so the lifecycle service body tree-shakes out of the page start. The
baseline start measured 467,875 bytes gzip. The figure rises to 460 KB (471,040), leaving about
2.1 KB for another machine's build under the owner's standing ruling that a start budget rises
without waiting for the owner. Trims beyond the new modules remain owed at
[D-14](D-14-js-budget.md#trims-still-owed).

## The stage 4 host services: 463 KB

The stage 4 migration moves network fetch and streaming, blob and object-URL use, shared URL
helpers, worker script resolution, sketch module-address scoping, WebAssembly, images, 2D canvas,
WebGPU objects, worker messages and page DOM helpers behind host services. With the later native
host services, the pipelined WebGL2 start measures 474,957 bytes after gzip, 3,917 bytes over the
460 KB figure, and 255,677 bytes after Brotli, 6,467 under the 256 KB figure. The start that draws
on the main thread measures 470,122 bytes after gzip, 7,062 under the 466 KB figure. The gzip
figure rises to 466 KB (477,184), which leaves 2,227 bytes for another machine's build under the
owner's standing ruling that a start budget rises without waiting for the owner. No trim pays it
back yet; the trims of [D-14](D-14-js-budget.md#trims-still-owed) remain owed.

## Native code out of the web start: 466 KB stays

The texture load's progress and the host services came together in one branch. The pipelined WebGL2
start stayed under the 466 KB figure through the branch's changes. The start gave back code that
no web page needs:

- The native branches of the frame completion tracker, the core's loading and start, and the page's
  control of the job workers. Each is now the native side of a host service, which only a native
  build carries.
- The addresses of the decoders, the mesh level builders and the area light tables. One module held
  them with the core's addresses, so each of four start files repeated all of them. Each address now
  loads with the code that uses it.

At the tip with main merged, the pipelined WebGL2 start measures 350,116 bytes after gzip, which
leaves 127,068 bytes, and 257,817 bytes after Brotli, which leaves 4,327. The start that draws on
the main thread measures 342,925 bytes after gzip. The trims of
[D-14](D-14-js-budget.md#trims-still-owed) remain owed.

How the data was produced: `bun tools/build-wasm.ts --check-size` at that tip, with main f96250ab as
its base.

## The merge with main: 260 KB

Merging main at ccc142517 brings the per-path core, the first-visit shader work and the shared WGSL
modules together with the native host services. The pipelined WebGL2 start measures 264,177 bytes
after Brotli, 2,033 bytes over 256 KB, the low latency WebGL2 start 258,728 bytes, and the start
that draws on the main thread 257,895 bytes. The gzip start measures 349.3 KB against its 466 KB
figure. Under the owner's standing ruling, the Brotli figure rises to 260 KB (266,240), which
leaves 2,063 bytes for another machine's build. No trim pays it back yet; the trims of
[D-14](D-14-js-budget.md#trims-still-owed) remain owed.

How the data was produced: `bun run build` on the merged branch, reading the size report's start
table.
