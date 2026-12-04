# D-431: Ship every command-line tool as a subcommand of `null3d`

Status: decided by the owner, and built. Task: none (process).

Summary: Every command-line tool that the engine ships is a command or subcommand of `null3d`, the one `bin` of `@null3d/cli`. No other package declares a `bin`, and the unit test `packages/cli/src/single-bin.test.ts` refuses one.

## Question

Where does a new command-line tool of the engine live: in the package of the feature it serves, or in the `null3d` command?

## Rule

A user learns one command. `bunx @null3d/cli --help` lists the commands, and each command's `--help` lists its subcommands, so the help names every tool that the engine ships (design principle 10: one clear way to do each task).

## Data

| Package | Commands it declares |
| --- | --- |
| `@null3d/cli` | `null3d` (`bin/null3d.js`) |
| Every other package under `packages/` | None |

How the data was produced: the unit test reads the `bin` field of each `packages/*/package.json`.

## Look

The options look the same, because they change only where a tool's command lives.

## Decision

Every tool is a command of `null3d` or a subcommand of one of its commands. A command with subcommands, such as `assets` or `shaders`, names them in one table, and `runSubcommand` in `packages/cli/src/subcommands.js` runs them. Each subcommand's module loads only when it runs, so a new tool adds nothing to the start of the others.

Rejected:

- A `bin` in the package of the feature, such as an add-on's own command. A user would then need to know which package holds which tool, and the tools' help and error messages would drift apart.
- A separate package for a group of tools. It splits the help in the same way, and it adds a version to keep in step with the engine.

## Consequences

- Hard rule 45 in `AGENTS.md` states the rule.
- `packages/cli/src/single-bin.test.ts` refuses a `bin` or a `directories.bin` outside `@null3d/cli`, and any command there other than `null3d`.
- A new tool joins the subcommand table of the command it belongs to, as `assets convert` and `assets env` do.
