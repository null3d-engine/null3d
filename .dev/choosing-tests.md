# Choosing tests

Read this guide before you add, change or remove a test or a CI job. It says which test to write, where it draws and how CI stays short. [D-523](decisions/D-523-ci-draws-each-fault-once.md) holds the reasons and the data, and [hard rule 47](../AGENTS.md#hard-rules) makes this guide binding.

## The rule

A test earns its place when it catches a fault that no cheaper test catches. Before you write one, name that fault. Then take the first row of this table that catches it.

| The fault | The cheapest test that catches it |
| --- | --- |
| Wrong logic, numbers, messages or settings | A unit test, with no browser |
| A shader that does not compile | Nothing to write. CI compiles every generated shader when the shaders change |
| A wrong picture | An entry in the image test manifest, `tests/image/manifest.ts` |
| A picture accepted by mistake | Nothing to write. `bun run check` compares the stored pictures of the software GPU with the real GPU's. It cannot see a fault that every tier shares |
| Wrong behavior in a running page: threads, input, loading, a lost GPU | A spec in `tests/image/`, on the shared list of cells |
| A picture that changes from frame to frame, such as a flicker | A spec that measures the frames, on as few frames as show the fault |
| A fault of one browser or one GPU | A run on that device, recorded in [tested devices](tested-devices.md) |

## A new rendering feature

1. Add an entry to `tests/image/manifest.ts`. Use an existing scene with a new option where that shows the feature, and a new scene where it does not.
2. Do not choose tiers, thread modes or shards. The picture plan (`tests/lib/picture-plan.ts`) chooses them for CI:
   - WebGL2 draws every picture.
   - WebGPU and compatibility mode draw a share of the pictures. In each scene, each option value appears in at least one of them, and each option is absent from at least one.
   - Runs on a real GPU draw everything.
3. List `tiers` only when a path cannot draw the feature, and say why in a comment.
4. Make the references as [Image tests](image-tests.md#adding-a-test) says. Look at each picture before you accept it, beside the real GPU's picture. The accept step refuses a software picture whose tiers differ from each other more than the real GPU's tiers do.
5. Run `bun run check`. It names each reference file to add or delete, because a new test can change which older pictures of its scene draw.
6. Write a spec as well only for a fault that no still picture shows.

Safari's shader set, its pictures and the shard counts follow from the same lists. A new shader option or a new scene joins them with no other edit.

## A new behavior test

- Take its tiers and thread modes from `tests/lib/matrix.ts`. Do not loop over tiers and modes in the spec: a unit test refuses it.
- Test a behavior that does not reach the GPU on WebGL2 alone, which starts fastest on the software GPU.
- Do not draw a manifest page again to measure one more figure when a unit test or the manifest's own `expect` can hold it.
- A test file splits between shards by default, so its tests share no state. A file that must stay whole says why in the list that the unit test reads.
- A test runs after any other in its shard, so it cannot count on a page that an earlier test loaded. Wait for the event that the test checks, such as `engine.settled`, and never for a fixed time.
- A heavy page can keep the software GPU busy after it closes, which slows the next test. Open it with `testInOwnBrowser` (`tests/lib/own-browser.ts`), which kills the browser when the test ends.
- A test has one minute by default. A test that opens several pages sets its limit with `test.setTimeout`, as the count of its pages times the wait for one. A test that takes over half its limit on CI fails on a slow machine.
- Keep one test under 5 minutes on CI's software GPU. Draw a smaller picture, fewer frames or fewer objects first.

## CI's limits

- No job or shard runs longer than 20 minutes, on a slow machine too. This holds for every workflow, the weekly and daily ones included. A unit test (`tools/lib/ci-workflow.test.ts`) refuses a longer limit. The shards are planned for a machine twice as slow as usual.
- That test names the few jobs that may take longer: a build whose cache is lost, and the jobs of a release. Do not add a name without the owner's word. A job that tests something splits instead.
- When a job comes near the limit, cut or split its work. Never raise the limit.
- A new test has no recorded time, so the split counts it as a minute. Refresh the times with `bun run test:browser-times --write` after its first run, when CI says that a time is missing or wrong.
- CI runs no Firefox. Chrome draws every picture that Firefox drew. Run `bun run test:real-browsers Firefox` on a computer after a change to workers, ports, module loading or the WebGL2 context, and before a release.
- CI's Safari compiles a cover of the shaders, and draws one WebGL2 picture for each scene of the test pages and set of switches. Some of its Safari versions cannot draw, so a run on a Mac or a device is the proof of Safari's pictures ([Device sessions](devices.md)).
- A push to main runs no test again when a pull request's full run passed the identical tree. A weekly run repeats everything, so a fault that shows only sometimes gets a second chance to show.

## A fast CI job

CI must finish as soon as it can and use few machine minutes, while it still tests everything that needs a test. Go through this list, in order, when you add or change a job or a step in any workflow:

1. **Skip it.** A part whose inputs passed before passes again without running. Give it a pass key that names exactly the files that it reads.
2. **Do it once.** When another job makes the same files, download them from that job. Do not build, pack or draw them again.
3. **Cache it.** Keep the result under a key of its inputs, so that only a real change pays for it.
4. **Use every core.** GitHub's Linux machines have four. Look in the log for a step that takes over a minute on one core, such as a compression, and run its pieces at the same time. A release compresses its shaders so, about 3.2 times as fast on four cores (`tools/lib/shader-artifact.ts`). Check that the pieces fit in memory, and that the result does not depend on the number of cores.
5. **Split it.** Put parts that do not depend on each other in jobs that run at the same time, and share the work by measured times. Each shard repeats the setup, so cut the setup first. Stop splitting when the setup takes longer than the work.
6. **Start it early.** A job names in `needs` only the jobs whose results it reads.

Measure the job before and after the change, and give both times in the commit message. Never drop a check to save time, unless a cheaper test catches the same fault. [Efficient jobs](pull-requests.md#efficient-jobs) shows how each job does this, with its figures.

## Before you add a test, ask

1. Which fault does it catch, and has a cheaper test already caught it?
2. Would it fail if the fault came back? Break the code once and see.
3. Does it draw on the fewest paths that can show the fault?
4. Can an older test go, now that this one exists? Remove it in the same change.
