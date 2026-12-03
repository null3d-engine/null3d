# D-428: Refuse two engine builds in one thread

Status: decided, and built. Each thread claims one engine build, every worker reports its build at
the start, and the page refuses a second build with E1438.

Summary: A warm dependency cache can serve an older engine build beside a newer one. The draw-list
replay then names a texture that its binding table lacks. Each thread claims one build, and every
worker reports its own script's version, beside the core's when it runs one. A different version,
or none from an older worker, fails with E1438 before the first frame, and no automatic restart
runs.

## Question

An upgrade leaves an older engine build in a cache. How does the engine stop that build before a
draw list replays beside another build's binding table? What may a page do after the failure?

## Rule

One thread runs one engine build: its JavaScript, its core and its shaders share a version. A page
refuses a start that meets a second build, and names both versions. The fault is deterministic, so
the page asks for a cache purge and a reload rather than retrying.

## Data

**The reproduction.** A project upgrades `@null3d/engine` and keeps a warm cache, so the page loads
an older engine copy. The draw-list words and the binding table then come from two builds. The
render worker's replay throws "draw list names bound texture N, which does not exist", and the page
wraps it as E1404.

**What the caches hold.**

| Cache | Holds | Keyed by |
| --- | --- | --- |
| `node_modules/.vite/deps` | Prebundled dependencies, with any engine copy that an add-on resolved | The lockfile and the optimizer's config, not each installed package's version |
| `node_modules/.cache/null3d-shaders` | Compiled custom materials, effects and tone curves | The shader source and the plugin's build, not the engine package's version |
| A host or service-worker cache | The built files of a deploy | The deploy's own policy |

The Vite plugin keeps every published `@null3d` package out of the optimizer and resolves the scope
to one copy ([D-421](D-421-no-prebundled-null3d-packages.md)). That stops the cache from serving a
stale copy at the next start. It cannot cover a page that already holds two builds, a worker that a
browser keeps from an older build, or another bundler.

| Guard | Catches | Misses |
| --- | --- | --- |
| The plugin excludes and dedupes the scope | A prebundled copy after an upgrade | Two builds that still reach one page |
| A thread claims one build at module load | Two builds in the same thread | Two builds in different threads |
| Every worker reports its build at the start | A worker of another build, or a parked worker with no version | Two builds that never meet at a start |
| The page compares its own core's version | A core file from another build | A worker that draws without the page's core |
| An automatic restart | Nothing: the fault is deterministic | It loops, or hides the mixed build |

## Look

The guards change no pixel that the engine draws. A mixed build already draws wrong or throws.

## Decision

- **E1438, "Engine versions mixed",** joins the error table. Its message names both versions and
  the two caches, `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, and says to install
  every `@null3d` package at one version, delete both caches, and restart. A deployed build needs a
  new build and a purge of the host's cache.
- **A thread claims its build.** `shared/version.ts` writes `VERSION` under
  `Symbol.for('null3d.engineBuild')` on the thread's global object as the module loads. A second
  build of another version throws E1438 there, so the module that imports it does not load, while
  two copies of one version pass. The sketch module loads by a dynamic import, so the engine reports
  the failure as the start's error rather than as an uncaught error.
- **Every worker reports its build.** Every worker sends the version of its own script, so a stale
  script fails even beside the page's new core. The sketch and job workers also send the version of
  the core that they run.
- **The page checks each ready reply.** `EngineWorker` compares a ready reply's script version and,
  when it has one, its core version with `VERSION`. A different version, or no script version from
  an older worker, rejects the request that waits for it, which fails the start.
- **The page checks its own core.** Where the sketch runs on the page, the page compares
  `engineVersion()` from the core that it started with `VERSION`. The check calls the unit-tested
  function. No test makes the core report another version, because a rewrite of the generated glue
  is fragile.
- **The thread claim has a limit.** A build from before this claim writes none, so an old build
  that loads second in one thread passes the claim. The worker checks cover the directions that run
  a worker of an older build.
- **E1438 ends the drawing.** It joins the failures that stop the frames. A job worker's E1438 ends
  the start rather than running without that worker's share. A worker that starts later ends the
  drawing through the failure handler, and the stop handlers run once.
- **No automatic restart.** The fault is deterministic, so a restart would meet it again and hide a
  fault that the developer must fix. A page may retry a failed start once, and only after E1404,
  whose cause can pass. E1438 and E1424 need the purge and a reload, and after `destroy()` the
  canvas takes a new engine.
- **Rejected: throwing on each engine import alone.** A module may load once and be shared, so a
  second copy need not evaluate its imports again. The per-thread claim and the worker replies cover
  the copies that a page can hold.
- **Rejected: a warning in the console.** A warning leaves the page running on two builds, and the
  next frame draws wrong or throws E1404 with no cause that names the versions.
- **Rejected: purging the caches from the page.** A page cannot know which cache served a build, and
  a purge of a working cache costs every start.

## Consequences

- The error table holds E1438, and the public `ErrorCode` union grows. Its API snapshot changes with
  it.
- [Debugging](../../docs/guides/debugging.md), [Loading screens](../../docs/guides/loading-screens.md)
  and [Engine API](../../docs/api/engine.md) name E1438, the two caches and the one-retry rule. The
  develop skill's testing guide and quick reference say the same.
- [D-58](D-58-failure-handling.md) lists E1438 among the failures that end the drawing, and gives
  the retry ruling.
- A page that intentionally loads two engine versions in one thread now fails loudly. That state is
  unsupported, since the two builds share one core and one scene.
- A version bump without a rebuild now fails at the start, and the message says to install one
  version and purge the caches.
