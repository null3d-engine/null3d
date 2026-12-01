# D-413: A documentation-only pull request runs the docs checks alone

Status: decided by the owner and built in `.github/workflows/ci.yml`, with `tools/lib/ci-workflow.test.ts` guarding the conditions. Amends [D-379](D-379-one-pull-request-per-piece-of-work.md)'s rule that every pull request runs every job.

Summary: A pull request whose changed files are all documentation runs the docs checks, the skill checks, the unit tests that read documentation and the commit check. The build, Rust, shader, unit, browser, picture, device, benchmark and size jobs skip, and `ci-passed` accepts each skip. The skills and the cookbook keep the full run, because their pages hold the sketches that the picture tests draw. A mixed pull request, a push to main and a hand-started run keep the full run.

## Question

Which checks does a pull request owe when it changes only documentation, prose, captions or a maintainer guide?

## Rule

- Documentation is a path under `docs/`, `skills/`, `.dev/` or `.claude/skills/`, a Markdown file at the repository root, or a docs tool: `tools/gen-docs.ts`, `tools/lib/docs.ts`, `tools/lib/api-docs.ts`, `tools/lib/docs-style.ts`, `tools/lib/first-use-docs.ts`, `tools/lib/decisions.ts`, `tools/lib/skills.ts`, `tools/decisions.ts`, `tools/skills.ts`, and `tools/hooks/check-docs-style.ts`.
- `packages/engine/src/quality/preset-docs.ts` keeps the full run: the engine's `presets.test.ts` and the bench page import it, so a change there is engine and bench work, not documentation.
- A pull request whose every changed file is documentation runs `docs:check`, `docs:style`, `skills:check`, the skill validator, the unit tests that read documentation, the docs tools' own unit tests, and the commit check.
- It runs no build, Rust, shader, unit, browser, picture, device, benchmark, allocation or size job. The docs tools read the sources directly, so these checks need none of the build job's files.
- Documentation under `skills/` or `docs/cookbook/` keeps the full run, because those pages hold the sketches that the picture tests draw. The docs checks alone do not draw them.
- Any other change runs the full run, as [D-379](D-379-one-pull-request-per-piece-of-work.md) says. A push to main and a hand-started run always take the full run.
- `ci-passed` accepts a skipped heavy job only when the changes job finds that every changed file is documentation. It also accepts the commit check's skip on a push to main, a pass-keyed job's skip, and the docs checks' skip on a run that is not documentation-only. The changes job itself must pass.
- When the workflow cannot tell, when it is not a pull request or the checkout has no first parent, it takes the full run.

## Data

The full run of a documentation-only pull request, #676, started 228 checks, the browser, picture and device shards among them. The docs checks in that run took about four minutes, and the whole run waited on the slowest device shard. The docs checks read the pages, the links, the style, the skill copies and the generated records from the sources; none of them reads the built engine.

## Decision

- A `changes` job diffs the merge commit against its first parent, which is main at the event. It sets `docs_only` only when the list is not empty and every path matches the documentation rule.
- The jobs that start the heavy work carry the docs-only condition: `rust-lint`, `passes`, `shader-entries`, `browser-caches`, `size-base`, `fuzz` and the shard check. Every job that needs the build follows a skipped build, so no other job needs a condition of its own.
- A `docs-checks` job runs the docs checks without the build job's archive. It keeps the full history, because the docs check reads the moves file on `origin/main`. It also runs the unit tests that read documentation pages: the physics guide, the Bun version in the install page, the release workflow guide, the network use page and the release guide. It runs the docs tools' own unit tests: the docs generator, the style check, the decision records, the skills copy, the links, the API reference generator, the first-use tables, the screenshots and the dated comments.
- `ci-passed` reads `docs_only` and accepts the skipped jobs on such a run alone.

## Options rejected

- **Path filters on the pull request trigger.** A documentation-only pull request would start no run, so `ci-passed` would not report, and main's rules require it. D-379 rejected the same filter for the same reason.
- **Skipping only the browser jobs.** The build, Rust and shader jobs would still spend the run's machines and minutes for a change that cannot reach them.
- **Treating `tools/` as documentation.** The docs tooling is code with unit tests and a build step; it keeps the full run.
- **Trusting the pull request's title or labels.** They can be wrong or absent. The changed files decide.

## Consequences

- A documentation-only pull request's run takes minutes, and the docs checks still read every page, link, style rule, skill copy and generated record.
- `tools/lib/ci-workflow.test.ts` holds the detection job, the skip conditions and the acceptance in `ci-passed`.
- The workflow's own change and a mixed change keep the full run, so this exception cannot hide a build fault.
