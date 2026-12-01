# D-173: Where each feature lives: the core or one add-on

Status: decided by the owner. Built: the import and layout checks, and the packages of the foundations: controls, geometry, grass, impostors, particles, splats, terrain, `three-compat`, water, wind and sound. Physics and MSDF text are foundations too, and their packages are pending. Each feature stays in one place, and the engine's own add-ons count as add-ons for the public-API rule. Task: M3-plan.

Summary: Each feature lives in one place, the core or one add-on, never both. Flat clouds stay in the core and volumetric clouds are the core sky's High tier; `@null3d/water` owns all water. Add-ons reach the engine only through its public entry points, which `bun run check` enforces. The engine's team builds the foundations as npm packages, and M3's six content add-ons are example add-ons.

## Question

Does the engine already do clouds or water, and where does each feature live?

## Rule

- The best technique is the default, and one clear way does each task ([D-52](D-52-intent-parity.md), design principle 10).
- Core or add-on ([D-54](D-54-addon-modules.md)): a feature that a glTF file or a standard scene needs stays in the core and loads on first use. An optional feature with heavy machinery of its own is an add-on. A page pays nothing for a feature it does not use.
- Add-ons reach the engine only through `@null3d/engine`'s public entry points. The engine's own add-ons count as add-ons here.
- Both GPU paths are first-class (design principle 9). A feature works on WebGPU and WebGL2, or it states its fallback.
- The public API freezes at 1.0, in M4. Each public hook is a promise that limits how the engine's internals can change after that.

## Data

### Clouds and water

- **Clouds.** The core draws a flat cloud layer in the sky: four octaves of drifting noise on a plane, with three.js's formulas (`crates/null3d-shaders/wgsl/lib/atmosphere.wgsl`). The analytic sky ([D-118](D-118-sky-environment.md)) and the physical sky ([D-143](D-143-physical-sky.md)) both draw it, and the sky's environment map holds it. The engine has no volumetric clouds.
- **Water.** The engine has no water object. Water is a recipe on core features:
  - a reflection pass ([D-120](D-120-planar-reflections.md));
  - transmission ([D-122](D-122-transmission.md));
  - a custom material's surface function, with vertex offsets for waves.

  The guide [Custom passes](../../docs/guides/custom-passes.md) has a water recipe. The water add-on builds on it: waves, ripples, caustics and foam, from one description of a river or a lake. The Creek showcase draws its water through that add-on. The three.js mapping sends `Water` and `Water2` to the reflection-pass recipe.

So a clouds add-on would put clouds in two places, each with its own settings: flat clouds in the core, volumetric clouds in the add-on. A water add-on next to the recipe would give two ways to make water.

### How the two add-ons reach the engine

| Add-on | What the engine holds for it | Could another developer build it? |
| --- | --- | --- |
| `@null3d/terrain` ([D-152](D-152-terrain.md)) | Nothing. It uses only `ctx.materials.shader`, `ctx.textures.fromData` and public types | Yes. But D-152 rejected its preferred design, one instanced grid with heights read in the vertex shader, mainly because the public API gave a custom vertex stage no per-instance data. The design that shipped bakes the heights on the CPU |
| `@null3d/particles` ([D-131](D-131-particles.md)) | Most of it. The engine holds the particle buffer (`scene.createParticleBuffer`), the shaders (`particle.wgsl`, `particle_depth.wgsl`) and the renderer's particle path (`crates/null3d-render/src/particles.rs`), loaded on first use. The add-on holds the emitters, sub-emitters and the API | No. The public API has no way to add a shader template or a new kind of draw |

The engine package exports an `./internal` entry point. Neither add-on imports it, but at that commit no check stops an add-on from doing so; section 2's check does. The on-demand loader that compiles an add-on's WebAssembly and runs its tasks on the job workers ([D-54](D-54-addon-modules.md#built)) is not in the public entry point.

## The check of the proposal

The facts below hold at `origin/main` 114a1246d, the commit that the proposal was checked against. The rulings rest on them.

| # | Finding | Effect |
| --- | --- | --- |
| F1 | Flat clouds run through the core's lighting. The CPU sky light copies the cloud noise for the diffuse light (`crates/null3d-render/src/sky_light.rs`), and both skies draw the clouds with the same settings | Moving them out needs a hook into the background, the environment map and the CPU light. It saves no download, since the sky's shaders load on first use |
| F2 | A rule 11 that forbids any extension of a core feature forbids what the engine does. `three-compat` adds tone curves through the core's tone-curve setting ([D-52](D-52-intent-parity.md)), and lit fog is a tier of core fog ([D-133](D-133-volumetric-fog.md)) | Rule 11 reads: an add-on extends or replaces a core feature only through that feature's own settings |
| F3 | Particles are not an exception. `scene.createParticleBuffer` is a public method, and the add-on imports only `@null3d/engine` | No exception. The method needs a written docs page |
| F4 | Physics needs no hook. The physics guide runs Rapier or cannon-es in the sketch worker | H5's first user is the splats add-on, not physics |
| F5 | A custom material sees only its own pixel's depth, not the depth behind it. The Creek fakes shallow edges from its known stream bed | Water needs H7, the scene's depth behind a custom material. The frame already copies the opaque depth for soft particles ([D-131](D-131-particles.md)) |
| F6 | Car paint's flakes may need no new lobe. A hashed normal per cell works if the surface sets a base normal apart from the clear coat's | H4 waits for the clear coat check ([D-147](D-147-clearcoat-and-sheen.md)) |
| F7 | The glTF loader refuses a required extension outside its list with E1417. A `KHR_gaussian_splatting` file fails with no hint to import the splats add-on | Hook H9: an add-on registers a glTF extension handler, as three.js's `GLTFLoader.register` does. Without a handler, E1417 names the add-on for known extensions |
| F8 | Published add-ons with WGSL have gaps that no test covers. Terrain ships raw WGSL for the user's Vite plugin to compile, and the plugin skips WGSL under `node_modules`. A browser cannot import a `.wgsl` file from a CDN, which D-54 promises. The fresh-project test installs only controls and geometry | Each add-on compiles its WGSL when its package is packed. The fresh-project test installs terrain and particles, and the CDN test loads one add-on |
| F9 | Add-ons pin the engine exactly: `workspace:*` packs to the exact version | A partial upgrade then fails with a peer conflict. So `bunx @null3d/cli upgrade` moves every `@null3d` package together |
| F11 | M3's plan holds one-place duplicates. The lens kit repeats the core's sharpening (M3-A10), grading (M3-A8) and vignette. Weather's rain sits beside the particles add-on | The lens kit uses the core's features. Weather says which feature makes rain |
| F12 | No example imports private engine code | The import check covers all of `examples/`, and it passes on main |
| F13 | The plan's package table lacks particles, terrain, impostors, physics, splats, text and water | The plan's table gains them |

## Design

The parts below hold as the rulings set them.

### 1. One place per feature

A feature lives in the core or in one add-on, never in both. An add-on extends or replaces a core feature only through that feature's own settings, never through a second API (ruling 7). When the core has a basic version and the better one is heavy, one of two things happens:

- the better one joins the core as a quality tier that loads on first use; or
- the basic one moves out into the add-on.

Applied to the research's list:

- **Clouds:** both kinds are tiers of the core sky (rulings 1 and 2). The same cloud settings draw the flat layer on Low and Medium, and volumetric clouds from High up. The volumetric tier needs only shaders and noise made in the browser, which load on first use, so a scene without clouds pays nothing. No cloud add-on is planned.
- **Water:** `@null3d/water` owns all water. It holds the river and lake water lifted from the Creek showcase, and the FFT ocean. Reflection passes and transmission stay in the core as general features. The docs recipe becomes a page on how the add-on is built.
- **Particles:** users see one way, and the add-on uses a public engine method, so the rule holds with no exception (ruling 3).

### 2. Public API only

Add-ons reach the engine only through `@null3d/engine`'s public entry points. The engine's own add-ons count as add-ons here. `tools/check-addon-imports.ts`, run by `bun run check`, fails when a package other than the engine imports `@null3d/engine/internal` or the engine's source paths. When one of the engine's add-ons needs something the API lacks, the hook becomes public, so another developer could build the same add-on.

## Decision

### The rulings

1. **Flat clouds stay in the core.** They are three.js `Sky`'s clouds, so ports keep their look ([D-52](D-52-intent-parity.md)). Moving them saves no bytes (F1).
2. **Volumetric clouds are the core sky's High tier and above.** M3-F11 builds them behind the same cloud settings that draw the flat layer on Low and Medium. Through the H8 sky-layers hook (M3-E10), another developer adds their own clouds behind these settings. It is not a second way for the engine to draw them. No cloud add-on is planned.
3. **Particles are not an exception.** The add-on uses a public engine method (F3). The method gets a written docs page.
4. **The foundation add-ons** are physics, Gaussian splats, MSDF text, particles, terrain, water, controls, geometry, grass, impostors, `three-compat`, wind and sound. The engine's team builds them. A later add-on is a foundation when other add-ons or many kinds of project build on it. So is one that implements a standard or wraps a large third-party library. [Grass and wind](#grass-and-wind) gives those two's reasons.
5. **M3's six content add-ons are example add-ons,** not npm packages: the lens kit, facades, screens, weather, car paint and traffic lanes. Each lives in `examples/addons/<name>/`, shaped like a package, under the engine's licenses. It uses only the public API and has image tests through the examples. The lens kit uses the core's sharpening, grading and vignette, and weather says which feature makes rain (F11). [D-172](D-172-neon-harbour-follow-ups.md) lists them.
6. **Publishing.** Each foundation add-on is its own npm package. It pins the exact engine version and checks the engine's version at run time. Its WGSL is compiled when the package is packed (F8). The engine package holds no bundle of add-ons in the style of `three/addons`.
7. **Rule 11 reads:** "an add-on extends or replaces a core feature only through that feature's own settings" (F2).
8. **This record holds the rulings.** [Options rejected](#options-rejected) gives the reasons against clouds as an add-on, rule 11's first wording and the particles exception.

### Grass and wind

The GPU grass is a foundation of its own, `@null3d/grass` ([D-419](D-419-gpu-grass.md), [D-378](D-378-vegetation-add-on-removed.md)). It passes ruling 4's test, because many kinds of project draw grass over a ground. The demos draw it, so a reader can install what a demo shows.

The owner made the fluid wind an add-on of its own, working name `@null3d/wind` ([D-420](D-420-wind-on-custom-materials.md#fluid-wind-is-an-add-on-of-its-own)). It passes ruling 4's test: the grass, particles and water read the field, and so would later add-ons for hair or weather. Rule 13 in AGENTS.md lists both.

The grass depends on the wind add-on, and water on the particles add-on. The rule for a foundation that depends on another add-on:

- An add-on imports another add-on only by its package name, or by a sub-path that the package exports. It never imports a relative path into the other add-on's folder.
- It lists the other add-on as a dependency at the exact version. Every foundation pins the exact engine version and releases with the engine, so the two always release in step.
- It never copies the other add-on's code. Each feature lives in one place, as rule 11 says.

`tools/check-addon-imports.ts` covers the wind add-on (M3-V15). It refuses a relative import from one package into another package's folder. It also refuses an import of a sub-path that the other package does not export. `tools/lib/addon-imports.test.ts` covers both refusals, and a fixture that holds one import of each.

## sound is a foundation

The owner made positional sound a foundation add-on, `@null3d/sound` ([D-384](D-384-sound-add-on.md)). It passes ruling 4's test: games, product pages and scenes of every kind play sound, and each would build the same bridge between the sketch and the page's audio. The core stays free of audio, so rule 11 holds. Rule 13 in AGENTS.md lists it.

## Options rejected

- **Clouds as an add-on beside the core's flat clouds.** Two places for one feature, with two sets of settings.
- **Flat clouds moved into a clouds add-on.** Every `Sky` port would need an install, H8 would have to reach three places in M3, and no download would shrink (F1).
- **Volumetric clouds left to other developers alone.** The owner wants them in the engine. H8 still lets another developer add their own clouds behind the core's settings.
- **A rule 11 that forbids any extension of a core feature.** It forbids `three-compat`'s tone curves and lit fog, which extend core features through their own settings (F2).
- **Particles as a recorded exception to section 2.** The add-on uses only a public method (F3).
- **Keeping the water recipe as the only way to make water.** Every project rebuilds the Creek's work, and an ocean has nowhere to live.
- **Add-ons as sub-paths of `@null3d/engine`,** three.js's `three/addons` model. The install grows, code inside the package can reach the internals, and the engine's own add-ons ship ahead of other developers'.
- **M3's content add-ons as npm packages.** Six first publishes, and a version promise for content that other developers should be free to sell.

## Consequences

Built:

- **AGENTS.md:** rules 11 to 13 of the add-on module rules hold one place per feature, public API only with its check, and the foundations with their publishing.
- **The check:** `tools/check-addon-imports.ts`, run by `bun run check`. It reads the shipped code of every package beside the engine, less the build tools `cli` and `vite-plugin`, and every file of `examples/`. It refuses an import of any engine entry point other than `@null3d/engine` and `@null3d/engine/stats`, and an import of the engine's source. It also refuses an import from any package into `examples/`, because an example add-on is never published (ruling 5). Tests are not checked. `tools/lib/addon-imports.test.ts` tests it, over fixtures and over the repository's own files.
- **The layout check:** `tools/check-addon-layout.ts`, also run by `bun run check`. It holds each folder under `examples/addons/` to the shape in the shared README. The shape is an `index.ts` entry, a `.wgsl` file that the entry imports, and the `.wgsl.d.ts` beside it. The README gives a `## Licence` section that names the engine's licenses. `tools/lib/addon-layout.test.ts` tests it, over fixtures and over the real folders. M3's content add-ons follow it and the demos import them.
- **Records:** [D-54](D-54-addon-modules.md) and [D-172](D-172-neon-harbour-follow-ups.md) point here. [D-179](D-179-technique-rulings.md) holds the rulings on techniques and on every item that was set for after 1.0.


- The water add-on and the `three-compat` add-on, and the six example content add-ons, are the products this platform supports.
