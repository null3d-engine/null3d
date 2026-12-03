# D-421: Keep every null3D package out of Vite's dependency optimizer

Status: decided, and built. The Vite plugin keeps every published `@null3d` package out of Vite's optimizer. It resolves them to one copy, and stops a start whose plugin and engine versions differ.

Summary: Vite keys its prebundle cache by the lockfile and the config, not by each installed package's version. A prebundled add-on can therefore outlive an upgrade and carry its own engine copy. The plugin sets every published `@null3d` package in `optimizeDeps.exclude` and `resolve.dedupe`, which stops a stale copy from entering the page. It also refuses a start when its own version and the root engine's differ, so a stale compiler never builds shaders against another build's bindings.

## Question

An upgrade can leave a prebundled copy of an add-on behind. How does a project keep one engine build in the page, and how does it warn its developer before that copy fails?

## Rule

No prebundled copy of a `@null3d` package may enter the page, and every package of the scope resolves to one copy. The plugin refuses a project whose own version and the installed engine's differ, unless the project sets the named opt-out. A fault that a developer must clear by hand is not enough: the plugin also prevents the fault on a later upgrade.

## Data

**The reproduction.** A project installs an add-on that the optimizer does not exclude, such as `@null3d/water`, beside `@null3d/engine`. Vite prebundles the add-on into `node_modules/.vite/deps` with the engine copy that it resolved. A later upgrade changes the engine on disk, but the cache keeps its key.

The page then loads the add-on's old engine copy beside the new engine. The render worker throws E1404, "draw list names bound texture N, which does not exist". The draw-list words and the binding table come from two engine builds.

**Vite's cache key.** Vite writes its prebundled dependencies to `node_modules/.vite/deps` and their record to `_metadata.json`. The record's hash covers the lockfile and the optimizer's config, not each installed package's version. A changed copy under the same key is therefore a cache hit.

| Option | Stale copy after an upgrade | Keeps a project's own config | Verdict |
| --- | --- | --- | --- |
| Exclude the engine and sound alone | Possible for every other add-on | Yes | Rejected |
| Exclude every published `@null3d` package | No | Yes, Vite merges the arrays | Chosen |
| Dedupe every published `@null3d` package | No, and nested copies resolve to one | Yes, Vite merges the arrays | Chosen |
| Key the cache by installed versions | Prevents it, but Vite has no such key | Yes | Rejected |
| Clear the cache by hand after each upgrade | Prevents it only when the developer remembers | Yes | Rejected alone |
| Compare the plugin and engine versions | Catches the fault before a shader compile | Yes, with an opt-out | Chosen |

The choice changes which modules Vite prebundles, not what a page draws, so the images need no comparison. The dev server's cold start is measured below.

**Cold dev start** measures a fixture page that imports `@null3d/controls`, a published add-on with no shader sources, so no built shader compiler is needed. Each run starts a fresh Bun process with no `node_modules/.vite`, and creates a Vite dev server with the plugin under test and the source export condition. It transforms the page's entry, waits until Vite writes its dependency metadata, and stops the server.

| Run | Main plugin | This branch |
| --- | --- | --- |
| Median of 7 alternating cold runs | 266 ms (184 to 290) | 237 ms (179 to 992) |
| Prebundled dependencies | `@null3d/controls` | none |

The machine's load average was 34.00, 37.30 and 32.43 at the start. It was 34.84, 37.37 and 32.51 at the end, so other work shared the computer. The ranges overlap, and the difference lies inside this noise.

The run shows no measurable slowdown of the dev server's start. The branch skips the add-on's prebundle, so the first page load then asks for the add-on's source modules. This measurement covers the server's start and dependency optimization, not the page's later requests. A production build prebundles no dependency into the page, so it is unchanged.

## Look

The options look the same. None of them changes what the engine draws.

## Decision

- **One list of the scope.** `packages/vite-plugin/src/null3d-packages.ts` exports `NULL3D_PACKAGE_IDS`, which names every published package. A drift test reads `packages/*/package.json` and fails when the list and the published `@null3d` names differ. A new package then joins the list in the branch that adds it.
- **Exclusion and dedupe.** The plugin's `config()` sets `optimizeDeps.exclude` and `resolve.dedupe` to every id in the list. Vite merges array values from a plugin's config with the project's own, so a project's other entries survive. The new config also changes Vite's config hash, and the next start discards the old prebundle.
- **Where the check runs.** The plugin's `configResolved` hook runs it, where the root is resolved.
- **What it compares.** The plugin reads its own version from its `package.json`, and the version of the engine that resolves from the project root. It skips a project without the engine, and a version that reads `unknown` or is empty. When the versions differ, it stops the start and names both versions.
- **The message.** It says to install every `@null3d` package at one version, and to delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`. It also gives the opt-out `NULL3D_NO_VERSION_CHECK=1`.
- **Rejected: the engine and sound packages alone.** Every other add-on can carry a stale engine copy.
- **Rejected: a cache key of the installed versions.** Vite offers no such key.
- **Rejected: a manual cache clear as the only guard.** It depends on the developer remembering it.
- **Rejected: an automatic purge.** The plugin cannot know that an upgrade changed a copy under an unchanged key. A purge of a working cache also costs every start.

## Consequences

- `packages/vite-plugin/src/null3d-packages.ts` holds the package list and the version check. `packages/vite-plugin/src/index.ts` calls them from `configResolved()`.
- `packages/vite-plugin/src/shader-cache.ts` shares the engine-version reader with the check, so the cache key and the check read one version the same way.
- [Install null3D](../../docs/getting-started/install.md) describes the version check and the two cache folders. [Examples](../examples.md) says how to clear them in a checkout.
- The dev server prebundles none of these packages. Its start showed no measurable change; the first page load then asks for the add-on's source modules. A production build prebundles no dependency into its own files, so its output is unchanged.
- The check compares the plugin's version with the engine that resolves from the project root. A second engine copy nested deeper, at another version, passes this check. The per-thread guard of E1438 is the separate change that catches two copies in one page.
