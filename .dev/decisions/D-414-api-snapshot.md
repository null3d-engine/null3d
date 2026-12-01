# D-414: A snapshot of each published package's API

Status: decided by the coordinator for the API freeze, and built. CI's `docs-and-tools` job and `bun run limits` run the check.

Summary: Each published package keeps a snapshot of its public API, `packages/<name>/api-snapshot.txt`, beside its manifest. It holds every exported name with its type and whether users get its value, and the command-line tool's commands with their options. The check, `bun run api:check`, fails when the API differs from the snapshot, and `bun run api:update` writes it. The 14 snapshots hold 847 exports of 32 entry points and 15 option tables.

## Question

How does the API freeze record the public API of each published package? How does a change to that API fail until its author updates the record?

## Rule

- The API is every name that a package's public entry points export, with its type. It also holds the plugin interface version ([D-223](D-223-plugin-interface-version.md)), which freezes with the API ([D-199](D-199-m4-features-and-study-tasks-in-m3.md)).
- The command-line tool's interface is API too. The docs and the starter projects tell users and agents to run its commands, call its agent tools and write its config file.
- A change to the API shows in the pull request's diff, where a reviewer reads it. CI fails a change to the API that does not update the record in the same change.
- Internal entry points and members marked `@internal` are not API. Neither is anything that no user code can reach.
- The check records the API and changes none of it.
- An author sees the result before CI, in `bun run limits`.

## Data

| Package | Entry points | Exports | Types that the API names and no entry point exports | Lines |
| --- | --- | --- | --- | --- |
| `@null3d/engine` | 12 | 544 | 26 | 3,775 |
| `@null3d/cli` | 3 | 33 | 25 | 500 |
| `@null3d/vite-plugin` | 2 | 43 | 1 | 225 |
| `@null3d/water` | 1 | 35 | 3 | 262 |
| The other 10 add-ons | 14 | 192 | 0 | 1,303 |

The engine's 12 entry points include `./wasm/*`, which holds files and no module. The engine's count holds a name once for each entry point that exports it. A later entry point names the earlier one that shows the declaration.

52 classes are exported as types only: 46 in the engine and 6 in the controls. The constructors of two of them, `Post` and `Geometry`, take the engine's core memory.

The review of this branch measured what those two constructors cost. They added 555 lines to the engine's snapshot and 33 of its types, the core's whole call interface among them. In the review's count of main's recent history, 62 of 488 commits changed a call of that interface. Without the two constructors, the engine's snapshot names 26 such types, down from 59.

The command-line tool's snapshot holds 9 commands, with 6 subcommands of `assets` and 2 of `shaders`, in 15 option tables. It also holds the 10 tools of its agent server and the 7 settings of a test in `null3d.json`.

Eight checks of all 14 packages took 4.4 to 6.4 seconds on the Mac. Two measured runs held a peak of 2.1 GB of memory.

A check builds three programs of source and three of declarations. The engine and its 11 add-ons share their options, so they share one pair. The Vite plugin and the command-line tool have a pair each.

How the data was produced: `bun tools/api-surface.ts`, which prints its own time, and once under `/usr/bin/time -l` for the memory. Each ran at this branch's head, on the shared Mac, with other checkouts at work. The counts come from the snapshots that `bun run api:update` wrote. The review of this branch counted the commits on main and the lines of the two constructors.

## Look

The options look the same: none of them changes what the engine draws.

## Decision

TypeScript's declaration emit, held in memory, and read through each manifest's entry points:

- A program of each package's source writes the declarations with the pack's options. `--stripInternal` drops members marked `@internal`. A class whose constructor is internal gets the pack's protected constructor (`shippedDeclarations` in `tools/lib/packages.ts`). Each package's own program writes its files, with its own tsconfig.json, as its pack does.
- A second program reads those declarations as a project that installs the packages would. Each entry point comes from the manifest's `exports`. An entry point that only the source condition reaches, such as the engine's `./internal`, serves the repository alone and is not API.
- A probe file in that program imports and uses each exported value, as a user's code would. The compiler refuses each value that an entry point gives as a type only, through `export type`, `import type` or `export type *`. The snapshot marks each such value with `export type { Name }`, so a change in either direction fails the check.
- A class that users get as a type only shows no constructor, and neither does a class that no entry point exports. No user code can call either constructor.
- A class keeps its constructor when a public declaration of any package names its value with `typeof`, since users can then call it through that value. The packages render again with those constructors until no new one turns up. No public declaration names a class so today.
- The snapshot shows each export's declaration, without doc comments and private members. A private constructor stays, because it stops users from constructing or extending the class. Members go in order of name, and the members of a union in order of text. An inferred union's order follows the compiler's work, and a member's place in the source is no API.
- A type that a declaration imports inline goes by its name, so moving a file changes no snapshot. The release version reads as `<release version>`, so a release changes no snapshot.
- A type that a public declaration names, and that no entry point exports, goes into the snapshot too: users see it through the declaration. Its file shows only when another such type has its name.
- The engine's snapshot states the plugin interface version in its header, and fails when the declarations do not fix it to one whole number.
- The command-line tool's interface comes from its tables in the source (`tools/lib/cli-surface.ts`). Its command tables give each command and subcommand. A command's option table gives each option's name, type, short form, whether it repeats and a fixed default.
- A command whose options the check cannot find stops the check. So does a command that reads more than one option table, since no table would record the words of its subcommands. The commands with subcommands, `assets` and `shaders`, name them in a table through one helper (`packages/cli/src/subcommands.js`).
- The tool's agent server gives each tool's name and the type of each input. The settings list of the config file's module gives the settings of a test in `null3d.json`.
- The command-line tool's library entry points `./agent-rules` and `./assets` are plain JavaScript and ship no declarations. Their snapshot shows the types that the compiler reads from their JSDoc, and its header says so.
- The snapshot is a `.txt` file. Biome and the type checks read every `.ts` file, and a `.d.ts` snapshot would read as code.

Options rejected:

- API Extractor's report. It reads declarations on disk, so each check would first write every package's declarations with `tsc`, and it adds a dependency. The emit in memory does the same work in one process, with the TypeScript that the repository already pins.
- The API reference's reader (`tools/lib/api-docs.ts`). It reads the source, so it cannot see what the pack changes in the declarations. It leaves out constructors and the engine's contract members, and it reads 17 of the 31 module entry points.
- A hash of the declarations. A reviewer cannot read a change from a hash.
- The checker's type-only lookup of an export. The compiler's public API does not offer it, and it does not see an export that comes through `export type *`, which the Vite plugin uses.
- `@internal` on the constructors of `Post` and `Geometry`. It would take the core's types out of the snapshot too, but it changes the shipped declarations. The snapshot leaves out every constructor that users cannot reach, and those two are among them.
- The help text of each command. It is prose, so a change of wording would fail the check, and it can drift from the option tables that the commands read.

## Consequences

- `tools/api-surface.ts`, `tools/lib/api-surface.ts` and `tools/lib/cli-surface.ts` read the API and compare it. `bun run api:check` and `bun run api:update` run them after `bun tools/shaders.ts`, since the engine's declarations name the shader features.
- CI's `docs-and-tools` job runs `bun run api:check` on each pull request, with the shader modules of the build job. `bun run limits` reports the check while the shader modules match their sources.
- [D-105](D-105-generated-files-out-of-git.md) lists the snapshots among the generated files that git keeps. [Branches and parallel work](../pull-requests.md#a-clash-on-a-generated-file) says how to resolve a clash on one. [Releases](../releases.md#the-api-snapshot) says how to update one.
- `ErrorCode` is the keys of `ERROR_FIXES`, so a new error code changes the engine's snapshot.
- A new command, option, agent tool or test setting changes the command-line tool's snapshot. So does a change to a fixed default.
- `bunx @null3d/cli shaders` with no subcommand lists `record` and `verify`. A mistake in a subcommand's options points at that subcommand's help.
