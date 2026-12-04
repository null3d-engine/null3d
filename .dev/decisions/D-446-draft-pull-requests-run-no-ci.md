# D-446: A draft pull request runs no CI

Status: decided by the owner and built in `.github/workflows/ci.yml`, with `tools/lib/ci-workflow.test.ts` guarding the conditions. Amends [D-379](D-379-one-pull-request-per-piece-of-work.md)'s rule that every pull request runs every job.

Summary: A pull request stays a draft while its work is incomplete, and a draft runs no job. `ci-passed` fails on a draft at once, so a draft cannot merge on a run that tested nothing. Marking the pull request ready for review starts the full run, and each later push runs again.

## Question

Which checks does a pull request owe while its work is still incomplete?

## Rule

- A draft pull request runs no build, test, browser, picture, device, benchmark, size, docs or commit job.
- `ci-passed` still runs on a draft, and fails with a message that says to mark the pull request ready. A skipped required check would count as passing, so a draft that turned ready could merge before its first run started.
- Marking a draft ready for review starts the full run, as [D-379](D-379-one-pull-request-per-piece-of-work.md) and [D-413](D-413-docs-only-pull-request-run.md) describe. A push to a ready pull request runs again, and cancels the run before it.
- A push to main and a hand-started run are not pull requests, so they always run.

## Data

A full run starts about 250 jobs. Pull requests that open as drafts while their reviews follow the branches take many pushes, and each push to a draft started a full run, which the next push cancelled. Those runs tested code that was still changing, and no result from them could merge.

## Decision

- The workflow's `pull_request` trigger lists `opened`, `synchronize`, `reopened` and `ready_for_review`, so marking a draft ready starts a run.
- The two jobs that need no other job, `changes` and `commits`, skip on a draft. Every other job needs one of them, directly or through others, so each follows the skip. The check of the browser shards' split runs only after the `changes` job ran.
- `ci-passed` runs on every run. On a draft, its first step fails, before it reads any job's result.
