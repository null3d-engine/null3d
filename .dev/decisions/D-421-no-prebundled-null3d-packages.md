# D-421: Keep every null3D package out of Vite's dependency optimizer

Status: decided, and built. The Vite plugin keeps every published `@null3d` package out of Vite's optimizer. It resolves them to one copy, and stops a start whose plugin and engine versions differ.

Summary: Vite keys its prebundle cache by the lockfile and the config, not by each installed package's version. A prebundled add-on can therefore outlive an upgrade and carry its own engine copy. The plugin sets every published `@null3d` package in `optimizeDeps.exclude` and `resolve.dedupe`, which stops a stale copy from entering the page. It also refuses a start when its own version and the installed engine's differ, so a stale compiler never builds shaders against another build's bindings.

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

No figures are recorded here. The choice changes which modules Vite prebundles, not what a page draws. It has no image or timing figure to compare.

## Look

The options look the same. None of them changes what the engine draws.

## Decision

- **One list of the scope.** `packages/vite-plugin/src/null3d-packages.ts` exports `NULL3D_PACKAGE_IDS`, which names every published package. A drift test reads `packages/*/package.json` and fails when the list and the published `@null3d` names differ. A new package then joins the list in the branch that adds it.
- **Exclusion and dedupe.** The plugin's `config()` sets `optimizeDeps.exclude` and `resolve.dedupe` to every id in the list. Vite merges array values from a plugin's config with the project's own, so a project's other entries survive. The new config also changes Vite's config hash, and the next start discards the old prebundle.
- **The version check.** The plugin reads its own version from its `package.json` and the installed engine's version through `createRequire` at the project root. It skips a project without the engine, and a version that reads `unknown`. When the versions differ, it stops the start and names both versions.
- **The message.** It says to install every `@null3d` package at one version, and to delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`. It also gives the opt-out `NULL3D_NO_VERSION_CHECK=1`.
- **Rejected: the engine and sound packages alone.** Every other add-on can carry a stale engine copy.
- **Rejected: a cache key of the installed versions.** Vite offers no such key.
- **Rejected: a manual cache clear as the only guard.** It depends on the developer remembering it.
- **Rejected: an automatic purge.** The plugin cannot know that an upgrade changed a copy under an unchanged key. A purge of a working cache also costs every start.

## Consequences

- `packages/vite-plugin/src/null3d-packages.ts` holds the package list and the version check. `packages/vite-plugin/src/index.ts` calls them from `config()`.
- `packages/vite-plugin/src/shader-cache.ts` shares the engine-version reader with the check, so the cache key and the check read one version the same way.
- [Install null3D](../../docs/getting-started/install.md) describes the version check and the two cache folders. [Examples](../examples.md) says how to clear them in a checkout.
- The dev server prebundles none of these packages, so it may issue more requests on a cold start. A production build does not prebundle dependencies into its own files, so its output is unchanged.
- A project that deliberately installs two engine versions now stops at startup. The engine does not support two builds in one page, so the stop states the unsupported state rather than hiding it.
