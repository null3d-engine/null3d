# D-414: A snapshot of each published package's API

Status: decided by the coordinator for the API freeze, and built. CI's `docs-and-tools` job and `bun run limits` run the check. The owner decides whether the engine's public constructors that take its core memory become `@internal`.

Summary: The snapshot of each published package's public API, `packages/<name>/api-snapshot.txt`, sits beside its manifest. It holds every name that the package's entry points export, with its type, as TypeScript's declaration emit gives it in memory. `bun run api:check` fails when the API differs from the snapshot, and `bun run api:update` writes it. The 14 snapshots hold 847 exports of 32 entry points, and a check took 3.6 to 6.9 seconds on the Mac.

## Question

How does the API freeze record the public API of each published package? How does a change to that API fail until its author updates the record?

## Rule

- The API is every name that a package's public entry points export, with its type. It also holds the plugin interface version ([D-223](D-223-plugin-interface-version.md)), which freezes with the API ([D-199](D-199-m4-features-and-study-tasks-in-m3.md)).
- A change to the API shows in the pull request's diff, where a reviewer reads it. CI fails a change to the API that does not update the record in the same change.
- Internal entry points and members marked `@internal` are not API.
- The check records the API and changes none of it.
- An author sees the result before CI, in `bun run limits`.

## Data

| Package | Entry points | Exports | Types that the API names and no entry point exports | Lines |
| --- | --- | --- | --- | --- |
| `@null3d/engine` | 12 | 544 | 59 | 4,351 |
| `@null3d/cli` | 3 | 33 | 25 | 362 |
| `@null3d/vite-plugin` | 2 | 43 | 1 | 223 |
| `@null3d/water` | 1 | 35 | 3 | 259 |
| The other 10 add-ons | 14 | 192 | 0 | 1,273 |

The engine's 12 entry points include `./wasm/*`, which holds files and no module. The engine's count holds a name once for each entry point that exports it. A later entry point names the earlier one that shows the declaration.

Six checks of all 14 packages took 3.6 to 6.9 seconds on the Mac. One measured run held a peak of 1.6 GB of memory.

A check builds three programs of source and three of declarations. The engine and its 11 add-ons share their options, so they share one pair. The Vite plugin and the command-line tool have a pair each.

How the data was produced: `bun tools/api-surface.ts`, which prints its own time, and once under `/usr/bin/time -l` for the memory. Each ran at this branch's head, on the shared Mac, with other checkouts at work. The counts come from the snapshots that `bun run api:update` wrote.

## Look

The options look the same: none of them changes what the engine draws.

## Decision

TypeScript's declaration emit, held in memory, and read through each manifest's entry points:

- A program of each package's source writes the declarations with the pack's options. `--stripInternal` drops members marked `@internal`. A class whose constructor is internal gets the pack's protected constructor (`shippedDeclarations` in `tools/lib/packages.ts`). Each package's own program writes its files, with its own tsconfig.json, as its pack does.
- A second program reads those declarations as a project that installs the packages would. Each entry point comes from the manifest's `exports`. An entry point that only the source condition reaches, such as the engine's `./internal`, serves the repository alone and is not API.
- The snapshot shows each export's declaration, without doc comments and private members. It puts members in order of name, and the members of a union in order of text. An inferred union's order follows the compiler's work, and a member's place in the source is no API.
- A type that a declaration imports inline goes by its name, so moving a file changes no snapshot. The release version reads as `<release version>`, so a release changes no snapshot.
- A type that a public declaration names, and that no entry point exports, goes into the snapshot too: users see it through the declaration.
- The engine's snapshot states the plugin interface version in its header, and fails when the declarations do not fix it to one whole number.
- The snapshot is a `.txt` file. Biome and the type checks read every `.ts` file, and a `.d.ts` snapshot would read as code.

Options rejected:

- API Extractor's report. It reads declarations on disk, so each check would first write every package's declarations with `tsc`, and it adds a dependency. The emit in memory does the same work in one process, with the TypeScript that the repository already pins.
- The API reference's reader (`tools/lib/api-docs.ts`). It reads the source, so it cannot see what the pack changes in the declarations. It leaves out constructors and the engine's contract members, and it reads 17 of the 31 module entry points.
- A hash of the declarations. A reviewer cannot read a change from a hash.

## Consequences

- `tools/api-surface.ts` and `tools/lib/api-surface.ts` read the API and compare it. `bun run api:check` and `bun run api:update` run them after `bun tools/shaders.ts`, since the engine's declarations name the shader features.
- CI's `docs-and-tools` job runs `bun run api:check` on each pull request, with the shader modules of the build job. `bun run limits` reports the check while the shader modules match their sources.
- [D-105](D-105-generated-files-out-of-git.md) lists the snapshots among the generated files that git keeps. [Branches and parallel work](../pull-requests.md#a-clash-on-a-generated-file) says how to resolve a clash on one. [Releases](../releases.md#the-api-snapshot) says how to update one.
- The public constructors of `Geometry` and `Post` take the engine's core memory. So the engine's snapshot holds `CoreMemory` and the interface of the core's calls, `CoreGlue`, and it changes when the core gains a call. Marking those constructors `@internal` would take the core's types out of the API. That is a change to the API, which the owner decides.
- `ErrorCode` is the keys of `ERROR_FIXES`, so a new error code changes the engine's snapshot too.
- The command-line tool's commands and options are not in the snapshot. Its entry points' exports are.
