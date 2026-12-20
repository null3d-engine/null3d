# D-492: A project shares WGSL between its shaders through modules that the Vite plugin lists

Status: decided and built. The owner approved the option and its rules. Task: none.

Summary: The Vite plugin's `shaders.modules` option lists `.wgsl` files that a project's own shaders import, as they import from the engine's library. Each file starts with `#define_import_path` and a path of the project's choice, and `null3d::` stays reserved for the engine. A compile gets only the modules that its WGSL reaches, so an edit of another module leaves its cached result in place. The engine's own shader output is byte-identical.

## Question

Each WGSL of a project compiled alone, and `#import` reached only the engine's library. Two materials that needed one function each held a copy, and a test had to hold the copies equal. How does a project share WGSL functions between its custom materials, effects, tone curves, sky layers and whole shaders?

## Rule

- A shader imports from a project module as it imports from the engine's library. A project module may import engine modules and other project modules.
- An error names the module's own file, line and column.
- On the dev server, an edit to a module updates every shader that reaches it, directly or through another module. It counts as an edit of each of those shaders.
- The shader cache never serves a result of an older module. An edit of a module that a shader does not reach keeps that shader's cached result.
- The engine's built shaders stay byte-identical, and a project that lists no modules sends the same compile requests as before.

## Data

| Measure | Before | With this change |
| --- | --- | --- |
| Files of the engine's shader set | 7,904 | 7,904 |
| Files whose bytes differ | not applicable | 0 |
| Text of `site::bump` in a project of three materials | three copies | one file |

How the data was produced: `bun tools/shaders.ts` wrote the set at the branch's base and on the branch. The compiler program differs between the two, so the second run compiled all 106 entries again and reused none. A SHA-256 of each file in `packages/engine/src/generated` was compared by name.

## Look

The options draw the same pixels: a function gives the same result from a module as from a copy.

A small project drew three materials that share a module, which imports a second module, on both GPU paths in Chrome on a Mac's GPU. Both paths drew the shared function the same way. An edit of the second module on the dev server changed all three materials in place, and no page reloaded.

## Decision

The project lists its modules in the plugin's options, with paths relative to Vite's root. The compiler checks the whole list once: each file has an import path, no path is reserved or repeated, and no import closes a circle. It then adds the project's modules to the composer that holds the engine's library, so both resolve by one mechanism.

The plugin gives each compile the modules that its WGSL reaches. WGSL reaches a module when it holds each part of the module's import path as a word. The scan follows the modules' own text in the same way. It can name a module that the WGSL does not use, which costs one extra compile after an edit and never a stale result.

A compile that reaches no module carries no list. Its request and its cache key are then those of a project without modules.

A custom effect joins other effects as text at run time, where equal items are written once. A project can ship effects whose modules give one name to items that differ. So in those builds, each module's items take a prefix from a hash of its text and of the modules it imports. The prefix of the effect's own items covers the modules' prefixes too.

When a page cannot take new WGSL without a reload, the plugin reloads the page itself. Vite passes no update through a module whose first load failed, because no page ran it. A page that loaded a broken module would otherwise wait for a reload that never comes.

Half precision (`f16`) stays with the engine's modules. A project module follows the same portable rules as the rest of the project's WGSL.

These users of the compiler needed a decision:

- The add-on check (`check-addon`) builds an add-on without options, and it stays so. An add-on's `.wgsl` files compile in the project that installs it, and that project does not list the add-on's modules. A check that passed with a list would hide that failure. An add-on that ships compiled shaders has no import left.
- The shader list recording runs the project's own dev server with its own configuration, so it has the modules already. The recorder's server, started in a project with an empty compile cache, compiled a material that imports a project module.
- The packed shaders (`pack.ts`) hold only compiled output, so they need nothing. A plugin test packs a script whose WGSL reaches a module, and the packed output holds the module's code for both GPU paths.
- TypeScript declarations are for shaders that a script imports. A script cannot import a module, so a module gets none.

Options rejected:

- Find the modules by a search of the project's files. A file could then join a build by its first line alone, and two packages could claim one path. A list is plain to read and needs no scan of the disk.
- Resolve an import from a relative path in the WGSL. A tagged literal, a file and an engine import would then follow different rules.
- Give every compile every module. Any edit would miss the cache of every shader in the project.
- Join the module's text to the WGSL before the compile. Names would clash, and an error's line would belong to no file.
- Add a bump helper to the engine's library. It answers one case, and the project's other functions would still be copied.

## Consequences

- `crates/null3d-shaders/src/library.rs` reads the project's modules, and `ShaderSource`, `MaterialSource`, `EffectSource` and `SkyLayerSource` take them. `Compiler::check_modules` checks the list, and `crates/null3d-shaders-wasm` exports it.
- `packages/vite-plugin/src/wgsl-modules.ts` reads the files and finds what each WGSL reaches. `shader-list.ts` holds the option, and `index.ts` updates the pages after an edit of a module.
- The [shader cache's key](D-175-vite-plugin-shader-cache.md) covers the modules that the WGSL reaches.
- An add-on's shaders still cannot import another add-on's WGSL ([D-224](D-224-addon-namespaces.md), [D-265](D-265-wind-field-first-stage.md)).
- The guides `guides/custom-shaders`, `guides/custom-passes`, `guides/add-ons`, `getting-started/install`, `porting/threejs-shaders` and `api/wind`, the library page, the plugin's README and both skills describe the modules.
