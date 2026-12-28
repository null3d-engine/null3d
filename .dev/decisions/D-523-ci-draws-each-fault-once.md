# D-523: CI draws each fault once

Status: decided by the owner, and built. It amends [D-379](D-379-one-pull-request-per-piece-of-work.md): a push to main no longer repeats the tests of an identical tree. It replaces what [D-88](D-88-software-gpu-loads.md), [D-189](D-189-safari-first-use-sample.md), [D-194](D-194-ci-jobs-in-parallel-on-enterprise.md), [D-218](D-218-efficient-ci-jobs.md), [D-222](D-222-load-pages-once.md) and [D-234](D-234-what-webgl2-draws-for-a-cluster-tree.md) say of Firefox in CI, and D-189's sample of Safari's shaders. Task: none.

Summary: On CI's software GPU, WebGL2 draws every picture, and WebGPU and compatibility mode draw enough pictures that each option value of each scene shows in at least one. CI runs no Firefox, no job may run longer than 20 minutes, and main skips tests that a pull request passed on the identical tree. The picture tests' page loads fall from 2,215 to 1,849, and their modelled time from 302.3 to 229.0 minutes.

## Question

Which tests can CI drop while it still checks every part of the engine, and which rule chooses the tests of features that do not exist yet?

## Rule

- A test stays when it catches a fault that no cheaper test catches.
- No person chooses tiers, thread modes or shards for a new picture. A rule reads them from the manifest.
- Every job ends within 20 minutes on a machine twice as slow as usual.

## Data

A full run of a pull request before this change, 52077888428, used 297 jobs and 2,334 machine minutes, and its longest job took 18.2. A full run started by hand on this change, 52271948552, used 218 jobs and 1,434 machine minutes, and its longest job took 12.4. That run also compiled every shader and compared every compiler build, which 52077888428 took from earlier passes.

| Part of run 52077888428 | Jobs | Machine minutes |
| --- | --- | --- |
| Browser tests on the software GPU | 101 | 1,133 |
| Firefox | 68 | 410 |
| Safari | 50 | 375 |

| Picture tests on the software GPU | Every tier draws every picture | The rule |
| --- | --- | --- |
| Page loads on WebGPU | 763 | 596 |
| Page loads in compatibility mode | 704 | 505 |
| Page loads on WebGL2 | 748 | 748 |
| Modelled test minutes | 302.3 | 229.0 |
| Failing scenes in past CI runs that the pictures would miss | 0 of 1,248 | 14 of 1,248 |
| Commits with a picture failure that they would miss | 0 of 83 | 0 of 83 |

How the data was produced: job times come from the GitHub API for that run. The modelled minutes add the times in `tests/shard-times.json`, which past CI runs recorded. They are not a measured run.

Other facts that decided:

- Firefox drew only WebGL2 pictures that Chrome draws too, on a software renderer and without WebGPU. The one shader fault that a Firefox job reported also showed in Chrome's pictures, whose wrong references had been accepted.
- The stored pictures hold that kind of fault in plain sight. In a wrong pair, two tiers differ far more on the software GPU than on the real GPU.
- Of 272 commits, 83 changed a shader source, and 30 of those changed a generated shader.
- The shader compiler is the native build's own code as WebAssembly, and every rule on the shaders reads the native build.
- Main's run repeated the tree of its pull request in 35 of 56 merges, at about 2,280 machine minutes each.
- Of 26 such runs of main, 12 failed though the pull request had passed. Six failed on machines or downloads, and the others on tests that come and go.
- In 35 of 400 failed runs, a checkout stalled, 48 times in all.

## Look

The engine draws the same as before. Real GPUs still draw every picture on every tier.

## Decision

- **Pictures.** `tests/lib/picture-plan.ts` picks them for the software GPU. For each scene, WebGPU and compatibility mode draw a small set in which each option value appears once and each option is absent once. A test that WebGL2 cannot draw always draws. A test that borrows another's picture counts like any other, since it is often the one test of a path that WebGL2 lacks.
- **Culling.** The software GPU turns occlusion culling off on WebGPU, except in one picture of each scene and in the tests that name it.
- **Stored pictures.** `bun run check` refuses a software picture whose tiers differ by 0.5 percentage points more than the real GPU's do, or by 100 pixels more in one block of 16 by 16. The block finds a small thing that is missing, such as one shadow in a dark room. Each exception gives its reason. The accept step makes the same check.
- **Behavior tests.** They take their cells from `tests/lib/matrix.ts`: WebGL2 in all five thread modes, WebGPU in two and compatibility mode in one. Six specs keep every pair of WebGPU and WebGL2 with a mode, because past faults showed on one pair alone.
- **Generated shaders.** Chrome compiles every one in shards of their own, `shader-browser`. A shard whose generated shaders passed before passes again without a browser.
- **Safari.** It compiles 529 of 128,590 programs, in which every pair of options and every triple of present options appears. It draws one WebGL2 picture for each scene of the test pages and set of switches. That takes 6 shards.
- **Shard counts.** The `shard-plan` job works out the `browser` job's shards from the tests and their recorded times, so new tests bring their own shards. A unit test holds every job's limit at 20 minutes.
- **Other workflows.** The weekly newest-nightly run builds every shader in eight shards, where one job took 65 to 107 minutes. The daily benchmark runs one page on each Mac, where two pages took 20 to 25 minutes. A release compresses its shaders on every core, where one core took 43 minutes. The unit test names the four jobs that may still take longer: a benchmark build without its shader cache, and the three release jobs.
- **Packages and the compiler.** One job packs the packages and three test them. A pull request compares a sample of the compiler's builds with the native build, which holds a piece of every entry. The weekly run and a run started by hand compare them all.
- **Main.** A push skips the tests when a passing pull request run tested the same tree. A weekly run tests main in full.
- **Firefox.** A person runs it before a release, and after a change to workers, ports, module loading or the WebGL2 context.

Rejected:

- **The first picture of each scene on WebGPU.** It kept pictures with the effect off and dropped those with it on.
- **Option values without their absence.** Five compatibility pictures then had no stand-in.
- **A list of pictures kept by hand.** A new feature would need an edit, and a forgotten one would draw nowhere.
- **One browser context for many tests, or several scenes in one page.** A fault of one test would then change the next.
- **The first test of a scene in the manifest's order, not the smallest set.** New tests would move older pictures less often, at 7.6 more minutes in each run.
- **A pass key on the shader sources.** It would repeat the shader tests for 83 changes rather than 30.
- **One small Firefox job.** It would repeat Chrome's pictures.
- **Longer time limits.** They hide a slow test.

## Consequences

- The island scene's whole-route memory budget is a real-GPU test, under the owner's ruling that showcase demos stay out of CI. WebGL2's 16-bit mesh pages need more than 384 MiB for that scene. CI covers the same scene-query tree budget with `crates/null3d-core/tests/query_memory.rs` and the culling lists with `crates/null3d-render/tests/cpu_culled_memory.rs`. The synthetic browser cases are in `tests/image/memory-limit.spec.ts`.
- The cover holds single option values, not pairs of them. A fault that needs two options on WebGPU at once can pass CI, and a real GPU run shows it. WebGL2 still draws every pair that the manifest names.
- Nine stored software pictures were out of date, though their tests passed, since the change was small and dark. The block found them, and CI's own drawings replace them.
- The check of the stored pictures cannot see a fault that all three tiers share on the software GPU.
- Safari 27.2 on CI's machines skips the pages that draw, so there only the shader, isolation and capability pages test anything.
- Adding a picture can change which older pictures of its scene draw. `bun run check` names the reference files to add or delete.
- [Choosing tests](../choosing-tests.md) gives the rules to people and agents, and hard rule 47 in [AGENTS.md](../../AGENTS.md#hard-rules) makes them binding.
