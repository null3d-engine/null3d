# Releases

This guide covers how a release is made. Every commit that reaches main, other than a merge, becomes a line of the next release's notes, whichever branch brought it ([D-108](decisions/D-108-first-release.md#every-change-goes-into-the-release-notes)).

## Making a release

To release, run the Release workflow from the Actions tab and pick a release type ([Versions](#versions)). The `commit` input is for a commit other than main's newest. One workflow makes the whole release, with no pull request. It:

1. Starts from main's newest commit, or from the main commit that its `commit` input names.
2. Checks that the newest full CI run of that commit passed. That is main's own run after the merge, or a run started by hand. A cancelled run proves nothing either way, so it does not count. A newer merge into main cancels main's own run ([D-379](decisions/D-379-one-pull-request-per-piece-of-work.md)), so main's newest commit may have no finished run. A pull request's run does not count: it tested GitHub's merge of the pull request into an older main. To release, start a run by hand with `gh workflow run ci.yml --ref main`, which no push cancels. When it passes, run the Release workflow with the commit it ran on.
3. Runs `bun run release --apply`. This sets the version in every package manifest and its entry in `bun.lock`, the engine's `VERSION` export and each add-on's version constant, the Rust workspace and `Cargo.lock`. It adds the release's notes to `CHANGELOG.md`. The notes list every commit since the last release, up to that commit.
4. Commits that as `chore(release): <version>` and pushes it to main with a token of the release GitHub App, which main's rule lets skip its checks. So main shows the version it last released, and its `CHANGELOG.md` holds every release. Pull requests may merge while a release runs. The version numbers and the changelog section then land on the commit main holds at the end, which keeps main a straight line. There `bun run release --set-version <version>` writes the numbers into main's own files and changes nothing else in them. A copy of the released commit's whole files would undo a dependency that a pull request changed meanwhile, in a manifest, `bun.lock` or `Cargo.lock`. The changelog is the one file that the release takes whole from its commit. The release itself still holds the commit it started from.
5. Builds the shader modules and writes every generated file, which git on main does not keep ([D-105](decisions/D-105-generated-files-out-of-git.md)). It commits them in full on top of the release commit, and tags that commit with the plain version, such as `0.1.0`. Only the tag points to that commit. A commit that reached main after the release started is not in the release, so the next release's notes list it. The Claude Code plugin, `bunx skills add` and the docs on GitHub read a release from its tag, so they get the skills copy and the generated pages.
6. Publishes a GitHub Release from the tag. Its text is the changelog section for that version, and it stops at GitHub's limit of 125,000 characters with a link to the release's `CHANGELOG.md`. Each skill's zip file is attached to it, and so is the shader set as one archive, `<version>-shaders.tar.br`, which `bun tools/shader-artifact.ts create` writes after step 3. The archive holds no version, so a release whose shader set an earlier release packed reuses that archive from the Actions cache.
7. Unpacks the release's shader archive into the engine's generated folder. Then it builds the WebAssembly files, packs every public package, and publishes each tarball to npm. The engine's package carries the shader archive's address, file name and hash (`lib/shader-artifact.json`, which `bun tools/shader-artifact.ts write` makes), so that the Vite plugin can download and verify the set. It skips a version that npm already serves. [The npm packages](#the-npm-packages) says how a package is built and packed.
8. Tells the website's repository that the release is out. The `notify-website` job sends a `repository_dispatch` event of type `null3d-release-published`, which carries the tag. It uses a token of the release GitHub App, limited to the website's repository. The website's sync workflow then copies the release's docs, demos and demo pictures, and writes its `llms.txt`. It checks and builds the site, and pushes to the website's main, which Cloudflare Pages deploys. A release publishes its GitHub Release with the default token, and GitHub sends no event for that. So the website cannot listen for the release itself.

   The job sends the event only once npm serves every package of the release, because the website tells readers to install them. npm scans each new version before it serves it, so a package can be missing for minutes after its publish. In release 0.1.4, npm served the 12 MB water package 18 minutes after the publish job sent it. So the job asks npm every 30 seconds for up to an hour, and makes its App token after that wait.

The workflow's `release`, `publish-npm` and `notify-website` jobs have longer limits than a CI job's usual 20 minutes ([Pull requests](pull-requests.md#cis-jobs)). The `release` job may run for 90 minutes. It builds the shader modules and writes every generated file. Then it compresses the 684 MiB set with Brotli at quality 11. With no cache, the first release run took 34 minutes for the build and 32 for the compression (run 45741994009). So the build reads CI's shader caches, which main's runs save, and compiles only the shaders that main's CI has not built. The Actions cache keeps the compressed set under the set's name and the code that packs it. So only a release whose shaders changed compresses again. The release saves no shader modules to the cache, only the compressed set. The `publish-npm` job may run for 40 minutes. It compiles no shader, so the WebAssembly build and the pack take most of its time, about ten minutes in all. The `notify-website` job may run for 65 minutes, for its wait in step 8. A release is not a check of a commit, and a publish cut off halfway is worse than a slow one. A tag without its GitHub Release, or some packages on npm and not the others, leaves the release in pieces.

A release can be made at any time (decided by the owner). Every change that reaches main goes into the next release's notes, and no step waits on a set of features. The version type is the only choice: `minor` and `major` mark a set of features, and a hand-started release with nothing to list still releases a patch.

One check on a phone is a recommendation and no condition. When the plants' shader that cuts out and fades leaves has changed since a phone last accepted it, build it on an Adreno 619 and a 642L phone before the release, with the `fading-leaves` plan ([Driver bug reports](driver-bugs.md#adreno-619-and-642l-a-cut-out-that-also-fades-is-refused-when-two-discards-follow-each-other-after-the-light)).

### When a release fails partway

The workflow lands the version on main, then tags, then publishes. Each step is safe to repeat:

- A failing `publish-npm` job leaves main and the tag correct. Run the workflow again with `publish-tag` set to the version. That run skips the release job and publishes the tag, then tells the website. It publishes only the packages that npm does not serve yet. It hashes the shader archive that the tag's GitHub Release serves. Re-running the failed job from the run's page also works, but it runs the workflow as it stood then. npm serves a new version only after its scan, so start either run once npm serves every version that the failed run published. Before then, a run tries to publish those versions a second time.
- The `publish-npm` job does not build the shader modules. The package ships their declarations but not their JavaScript, and its build reads the modules. So the job downloads the release's shader archive and checks its hash against the release job's. Then `bun tools/shaders.ts --from-archive` unpacks it and records the set as built from the tag's sources. The WebAssembly build that follows compiles no shader. The shader build's inputs read a stand-in for the release version. So the tag has the same inputs as the released commit.

  The job once built the set through CI's shader caches instead. In release 0.1.7 that took 57 minutes, for every shader entry (run 47122977634). The job compiled the shader compiler again at the tag. The new version gave the program other bytes, and those read none of the cached modules or entries.
- A failure before the tag exists leaves main holding the version numbers. Run the workflow again with the same commit. It finds main already holding the same files, lands nothing, and carries on to the tag on its own released commit.
- A tag that exists stops the workflow, because a released version is never released again.
- A failing `notify-website` job leaves the release whole, and only the website lags. Re-run that job from the run's page, or run "Sync with an engine release" by hand in the website's repository with the tag.

## Versions

Releases of 0.1, 0.2 and 0.3 are out, on GitHub and on npm. No 1.0 release is out. The top entry of `CHANGELOG.md` on main is the newest release. While the major version is 0, a release may change the API ([D-108](decisions/D-108-first-release.md)).

The release type sets the next version, counted from the newest tag:

| Release type | What it does | Example, from 0.3.5 |
| --- | --- | --- |
| `auto` | Releases a patch, whatever the commits hold. It is the default | 0.3.6 |
| `patch` | Releases a patch | 0.3.6 |
| `minor` | Raises the second number. Pick it when a set of features is done | 0.4.0 |
| `major` | Raises the first number. Version 1.0.0 says that the API is stable | 1.0.0 |

The release script (`tools/release.ts`) stops with a message, and writes nothing, when:

- the release type is none of these four;
- the README has a Roadmap section or a table of planned features by version, because the roadmap is internal;
- the release's notes break the writing rules of `CHANGELOG.md`. The message lists each problem, and you reword the commit in `REWORDED_SUBJECTS` (`tools/lib/release.ts`).

The README's "For AI agents" section gives the Claude Code plugin commands, and links [Working with AI agents](../docs/guides/agents.md) for the other agent tools. Each release writes its version and tag into `.claude-plugin/marketplace.json`, and attaches the skill zips to its GitHub Release.

### Docs labels

Docs pages carry no status or version labels, because the website shows them as tags ([D-397](decisions/D-397-docs-without-labels.md)). A release changes no page's front matter. Only the owner adds a `status` or a `since` label to a page.

## One-time setup

- The release GitHub App. Main's rule, "main: CI must pass", refuses a commit that has not passed the `ci-passed` and `squash-title` checks. Only the accounts on its bypass list may skip it. The default token is not on that list, so the first release run failed at the push to main (run 45741994009). GitHub does not let a rule list GitHub Actions itself. So the App lands the version commit instead:
  - The App, `null3d-release`, belongs to the `null3d-engine` organization. Its permissions are Contents and Workflows, both read and write, and it has no webhook. It is installed on every repository of the organization, so a release can also start a workflow in the website's repository.
  - Main's rule lists the App on its bypass list, as "always".
  - The `release` environment holds the App's client ID as the variable `RELEASE_APP_CLIENT_ID` and its private key as the secret `RELEASE_APP_PRIVATE_KEY`. Only main may deploy to that environment, so a workflow on another branch cannot read the key.
  - An App token lasts an hour, so the job makes it just before the pushes. It pushes the tag as well. The tag's commit keeps the released commit's workflow files, which differ from main's whenever a workflow changed since. GitHub then refuses a token without the workflows permission, and the default token cannot have it (run 45756616548). The default token's own `permissions: contents: write` still publishes the GitHub Release.
- npm trusted publishing for each public package. npm cannot publish a package's first version that way, so the owner publishes it by hand, as [The first version of a new package](#the-first-version-of-a-new-package) shows. A public package also needs `"publishConfig": { "access": "public", "provenance": true }`, and the pack check fails without it.
- No npm token in the repository. npm skips trusted publishing when `NPM_TOKEN` or `NODE_AUTH_TOKEN` is set, even to an empty string, so the publish job sets neither. It gets an OIDC token through `id-token: write`, and `actions/setup-node` with `registry-url: https://registry.npmjs.org`. Trusted publishing needs npm 11.5.1 or newer and Node 22.14 or newer, so the job uses Node 24 and installs the latest npm.
- Git keeps neither the WebAssembly files nor the shader modules (`packages/engine/src/generated/shaders*.ts`). The publish job therefore sets up Bun and the pinned Rust toolchain, unpacks the release's shader archive, and runs `bun tools/build-wasm.ts --pages-only` before it packs. That finds the shader modules up to date and builds both WebAssembly files of the engine, with no size report. It also builds the Vite plugin's shader compiler, the command-line tool's asset formats and the WebAssembly modules of the terrain, splats, sound, wind, water and particles add-ons.
- The repository's own script, `tools/release.ts`, makes each release, and semantic-release is not installed. So the rule that semantic-release needs `@semantic-release/npm` 13.1.0 or newer for trusted publishing does not apply. The publish job sets `HUSKY: "0"`, as the Release workflow does, so no git hook runs in CI.

## The npm packages

Sixteen packages are public, and no package is private. Each one's `prepack` script runs `bun tools/build-package.ts <folder>`, which makes what its tarball holds besides the files that git keeps (`tools/lib/pack.ts`). Every tarball also holds both license files. The WebAssembly files come from `bun run build`, which runs first.

| Package | What its tarball holds | What its pack step makes |
| --- | --- | --- |
| `@null3d/engine` | `lib/`, the built JavaScript and declarations, without the shader modules' JavaScript. Both WebAssembly builds in `dist/wasm/`, the KTX2 transcoder and the meshopt decoder in `vendor/`, the level planners in `levels/`, `THIRD-PARTY-NOTICES.txt`, and a copy of `docs/` | The shader modules, then `lib/` and the copy of the docs |
| `@null3d/baked-light` | `payload.js`, `stats.js`, `half-float.js` and `placement.js`, plain JavaScript with a declaration file beside each | Nothing |
| `@null3d/vite-plugin` | `lib/`, and the shader compiler in `dist/shader-compiler.wasm` | `lib/` |
| `@null3d/controls` | `lib/` | The engine's `lib/`, whose declarations it reads, then its own |
| `@null3d/geometry` | `lib/`, and `THIRD-PARTY-NOTICES.txt` with the three.js and earcut licences, which the Vite plugin adds to a build's notices. The plugin finds the file through the package's `./package.json` export, so the package keeps that export | The engine's `lib/`, whose declarations it reads, then its own |
| `@null3d/impostors` | `lib/`, with its card shader compiled into a module and the sets of its builds beside it, and no raw `.wgsl` file | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/particles` | `lib/` | The engine's `lib/`, whose declarations it reads, then its own |
| `@null3d/grass` | `lib/`, with its blade material and its blade-list pass compiled into modules and the sets of their builds beside them, and no raw `.wgsl` file. `lib/hash.js` is the entry of `@null3d/grass/hash` | The engine's, the Vite plugin's and the wind add-on's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/terrain` | `lib/`, with its surface shader compiled into `terrain.wgsl.js` and the sets of its builds beside it, and no raw `.wgsl` file | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/splats` | `lib/`, with its two shaders compiled into modules and their build sets beside them, the task module that the job workers import, and no raw `.wgsl` file | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/water` | `lib/`, with its surface and underwater shaders compiled into modules and the sets of their builds beside them, and no raw `.wgsl` file | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/wind` | `lib/`, with its field, grid and projection shaders compiled into modules and the sets of their builds beside them, and no raw `.wgsl` file | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/cloth` | `lib/`, with its cloth shader compiled into a module and the sets of its builds beside it, the task module that the job workers import, the solver's WebAssembly in `dist/cloth.wasm`, and no raw `.wgsl` file | The engine's, the Vite plugin's and the wind add-on's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/sound` | `lib/`, with its page entry and the worklet module that the page loads into the audio thread beside it, and the mixer's WebAssembly in `dist/sound.wasm` | The engine's `lib/`, whose declarations it reads, then its own |
| `@null3d/three-compat` | `lib/`, with its two tone curves and three outline passes compiled into modules and the sets of their builds beside them, no raw `.wgsl` file, and `THIRD-PARTY-NOTICES.txt` with the three.js licence, which the Vite plugin adds to a build's notices. The plugin finds the file through the package's `./package.json` export, so the package keeps that export | The engine's and the Vite plugin's `lib/`, whose declarations it reads, then its own, with its WGSL compiled |
| `@null3d/cli` | `bin/` and `src/`, plain JavaScript with JSDoc types. The Basis Universal encoder in `vendor/`, and the asset tool's formats in `dist/assets.wasm` | Nothing |

### Source in the repository, built files on npm

Each package's `exports` give its TypeScript source under the `null3d-source` condition, and its built files under `types` and `default`. Inside the repository, the tsconfig files set the condition in `customConditions`. The Vite configs set it with `sourceResolve` from `tools/lib/source-condition.ts`. `bun run test` passes `--conditions=null3d-source` to Bun's test runner. The test pages, the benchmark pages, the unit tests and the type checks therefore read the source, with no build step and no stale copy. A project that installs a package from npm sets no such condition, so it gets `lib/`.

Playwright runs in Node, and the browser tests start it with `--conditions=null3d-source` in `NODE_OPTIONS` (`playwrightNodeOptions` in `tools/lib/source-condition.ts`). A test that imports one package's source, which imports another package by name, then reads that package's source too. Vite loads its configs with Node and no condition, so the Vite configs import the Vite plugin's source by its path. The root `package.json` sets `"type": "module"`, so Vite loads the root config, and the plugin source that it bundles, as an ES module. As CommonJS, the plugin's import of `magic-string` fails.

The pack tool deletes each `lib/` after it packs. So no local check can pass on built files that CI does not have.

The pack tool, the CDN build and `bun run test:packages` build each library once. An add-on builds as soon as the libraries that it needs have. Those are the engine's, and the Vite plugin's for an add-on whose WGSL declares the plugin's types. The add-ons build beside each other, and their WGSL shares one pool of compiler threads. A custom material's compile splits across that pool's threads. Built one after another, the add-ons take about 76 of the 130 seconds of CI's pack step. The shader build writes most of the engine's shader modules as JavaScript, 5,741 files and about 3 GB on a Mac. The npm package leaves them out, so its build neither copies nor reads them. The CDN build copies them as they are: every address in them already names a file, so the import rewrite has nothing to change there.

The engine's `./internal` entry point exists under the source condition only. The repository's tests and benchmark pages use it, and a project that installs the engine cannot import it.

These options were rejected:

- `publishConfig` fields that replace `exports` when a package is packed. pnpm and Yarn read them, but `bun pm pack` and `npm pack` do not. Bun 1.3.14 packed a test package's `exports` unchanged.
- `exports` that point at `lib/` inside the repository too. Every check and every dev server would need a build first. An edit to the source would not reach the pages until the next build.
- A staging folder with a generated manifest for each package. The manifest on npm would then differ from the one in git.

### How lib/ is built

TypeScript writes `lib/` file for file, with the declarations. The build does not bundle the engine, because the engine loads its workers and its WebAssembly core by address, as in `new URL('../workers/sketch-worker.ts', import.meta.url)`. A project's bundler follows each address and writes each worker as a file of its own, as it does for the source in the repository. So each file keeps its place beside the others. A project's build then splits the engine as the repository's build does, and the size report's figures hold for a project too.

The source imports its own modules without an extension or with `.ts`. After TypeScript writes `lib/`, the build rewrites each relative import, each import type and each worker address to the `.js` file that TypeScript wrote. TypeScript's parser finds each one, so the same text in a string, such as an error message, stays as it is. The build fails when an import answers no file. Vite accepts imports without an extension, but Node's module rules and some other bundlers do not.

The controls build without the source condition. TypeScript then reads the engine's built declarations, as in a project that installs both, and the engine's source stays out of the controls' `lib/`.

### The API snapshot

The snapshot of each published package's public API, `packages/<name>/api-snapshot.txt`, sits beside its manifest. It holds every name that the package's entry points export, with its type, as a project that installs the package sees it. The mark `export type { Name }` shows a value that users get as a type only. The engine's snapshot also states the plugin interface version.

The command-line tool's snapshot also holds its commands, with the options that each one reads from its option table. It holds the tools of its agent server with their input, and the settings of a test in `null3d.json`.

A command whose option table the check cannot find stops the check: keep each command's options in a table that it passes to `readOptions` or `readArguments`. A command that reads more than one table stops the check too. Name its subcommands in a `COMMANDS` table instead, as `assets` and `shaders` do.

`bun run api:check` fails when the API differs from a snapshot, and prints the difference. CI's `docs-and-tools` job runs it on each pull request, and `bun run limits` reports it ([D-414](decisions/D-414-api-snapshot.md)).

When a change to the API is meant:

1. Run `bun run api:update`. It writes each snapshot whose API changed.
2. Read the diff of the snapshots. Each changed line is a change that users see. A name that goes or changes its type can break their code.
3. Commit the snapshots with the change. Update the API's docs page and the skills too, as [hard rule 18](../AGENTS.md#hard-rules) says.

When the check fails and no change to the API was meant, undo the change. A type under "Types that the API names and no entry point exports" counts too, because a public declaration shows it to users.

The snapshot leaves out what a project cannot reach. Internal entry points, such as the engine's `./internal`, are out of scope, and so are members marked `@internal` and private members.

A private constructor stays, because it stops users from constructing the class. A class that users get as a type only shows no constructor, since no user code can call it. It keeps its constructor when a public declaration names its value with `typeof`.

Doc comments, the order of members and the file that declares a type are not API either. The release version reads as `<release version>`, so a release changes no snapshot.

### Pack with Bun, publish with npm

The publish job packs each package with `bun pm pack`, then publishes each tarball with `npm publish`:

- Bun writes a real version in place of each `workspace:` version, such as the engine version that the controls need. npm would publish `workspace:*` as it is, which no package manager can install.
- npm publishes, because trusted publishing and provenance need npm's own command-line tool.
- `npm publish` reads `publishConfig` from the manifest inside the tarball, so each package still asks for public access and provenance. A flag on the command line overrides it.

Bun takes each such version from the sibling's entry in `bun.lock`, not from the sibling's `package.json`. A frozen install, `bun install --frozen-lockfile`, accepts a lockfile whose workspace entries hold an older version, and leaves it as it is. So the packages pin their siblings at whatever version `bun.lock` holds. The 0.1.0 packages on npm pin every sibling at 0.0.0, because the release wrote 0.1.0 into each manifest and left `bun.lock` behind. npm then refuses to install an add-on beside the 0.1.0 engine. The command-line tool installs the 0.0.0 engine. Two guards stop a repeat:

- `bun run release --apply` writes the version into each package's entry in `bun.lock` too (`versionCopies` in `tools/lib/release.ts`), and the release commit holds the lockfile. A unit test in `tools/lib/release.test.ts` fails when any copy of the version, the lockfile's included, differs from the engine's.
- The pack check fails when a tarball pins a sibling `@null3d/` package at another version than its own.

The pack tool does not write the versions itself. So the manifest on npm stays the one that Bun makes from the files that git keeps. The lockfile in git also stays right for every other `bun install`.

`bun tools/pack-packages.ts` packs every public package into `target/packages/`, or into the folder that `--out` names, and checks each tarball. It fails unless the manifest asks for public access and provenance, and names no `workspace:` version. It also fails unless each sibling `@null3d/` package has the package's own version. With `--version <version>`, every package must carry that version. The publish job passes the tag. That job skips a version that npm already has, so a tarball with the wrong version would otherwise pass with no error. The tarball must hold every file that `exports` and `bin` name, and the files that the code loads by address. Those are the engine's workers, both WebAssembly builds, the shader modules' declarations, the transcoder and the docs, and the plugin's shader compiler. The engine's tarball must leave out the shader modules' JavaScript, and in a release it must hold the shader set's record. For the command-line tool, they are its encoder, the encoder's worker and the asset formats.

### The fresh-project test

`bun run test:packages` packs the packages, then makes a new Vite project from `tests/fixtures/fresh-project/` in a temporary folder. The folder is outside the repository, so no package in the repository's `node_modules` can stand in for a file that a tarball lacks. The test installs the tarballs with Bun, then runs the command-line tool's `test` command twice. The first run keeps its images as the references, and the second must match them. The command type checks the project with `skipLibCheck` off, so every declaration file in the packages must compile. It draws the sketch, which uses the orbit controls and a torus knot from the geometry package, on WebGPU, WebGPU's compatibility mode and WebGL2. Then the asset tool optimizes a model, and `vite build` must write both engine cores. The tool's `shaders record` records the words that the project's page draws with, against its dev server. A build with that list must copy only the shader builds of those words, under a tenth of the bytes of the build without a list. Its page must start on both GPU paths under the strict policy. Another build's list holds only the word without any bit, which the engine's own passes draw with. Its page must stop with the engine's message that names a word of the recording. Once that build ends, the project starts to build a page of its own layout around a copy of `examples/`, as the website does. The production build's start checks run while it builds. Then two demos must start from the website build ([Examples](examples.md#on-the-website)). The `packages` job in CI runs the test on SwiftShader. The offline check caches the page, the start's files, and the features that the page's start draws. Those are the sprite shaders that the page preloads. They also include the occlusion shaders that GPU occlusion culling downloads at its first frame on a desktop. The preset's screen-space bounce light reads the ambient occlusion and color copy shaders as well. A feature that the start does not draw stays out of the cache. The dev servers print their address in color, with the port in bold. The test strips the control characters before it reads the address, so a colored banner cannot hide it.

The step's limit is 21 minutes, under the job's 24. A cold run took 18m37s when the shader cache's stamp changed, and a limit of 12 stops the step on a loaded runner. In run 39900270572 the step took 352 s. The packing took 85 s, the start checks under the strict policy and offline 69 s, and the website build 95 s after them. The pack builds each package once, the packages that one needs first, and packs them with `--ignore-scripts`. Each package's own scripts would build the packages that it needs, so one pack of every package would compile the engine six times. On a Mac the packing takes 25 s this way, against 110 s through the scripts. The website build of the demos reports no compressed sizes, which the test never reads. It keeps its compiled shaders in `~/.cache/null3d/fresh-project-shaders`, which CI keeps in the Actions cache. The website build reads only the installed packages, so it could start right after the install. But when both builds run at once, a signal can stop the production build, with no error in the log (runs 40315681396 and 40315717480). The two builds most likely use up the runner's 16 GB. So the website build starts once the production build ends. In run 40305116311 it took 229 s, and the step passed. In runs 40323291646 and 40323275593 it took 191 and 252 s, after production builds of 41 and 54 s. There the fresh project took 270 and 352 s from its install. The website build's output goes to a file. The test prints that file after the start checks, when it waits for the website build. When a step fails while the website build runs, the test only names the file. Each page of the website's build prints its time, and a page that neither starts nor fails in 90 seconds fails with the page's errors. A browser that does not close in 15 seconds is left behind with a note, so a stuck browser cannot hold the step.

Without those limits, the step can hang after "Start demos from the website build". It then prints nothing until the job's limit cancels it, as in runs 38232767149, 38230593908 and 38266409823. Playwright's own limits of 30 seconds for each load and 60 for each start do not stop it.

The cause is Bun 1.3.14. Playwright talks to Chrome over a pipe, and Bun 1.3.14 closes its end of that pipe at random. Chrome logs "Connection terminated while reading from pipe" and ends normally. Playwright never notices. Even its own time limits wait for an answer from the browser, so every later call waits forever. A debug job on CI's machines opened the four website pages in a fresh browser again and again, and timed each call:

| Bun | Rounds | Hung | Load timed out | Pipe closed |
| --- | --- | --- | --- | --- |
| 1.3.14 | 135 | 11 | 9 | 20 |
| 1.4.3 | 180 | 0 | 0 | 0 |

Every failure matched a closed pipe in Chrome's log. A failed round stopped at a different page each time, as in CI. Bun 1.4.3 also ran 180 rounds with no failure where a browser server in Node owned the pipe. Bun 1.3.14 could not test that way: its HTTP client mishandles the WebSocket handshake that Playwright's `connect` uses, and the call waits until its time limit. The same pipe serves every Bun script that drives a browser: this test, the benchmark tools and the device runner's Chrome windows. Playwright's own test runner, which runs the browser and image tests, runs in Node, so the fault does not reach those tests.

So every Bun script starts its browser with `launchChromium` in `packages/cli/src/browser.js`. In Bun, it finds the browser process that each launch starts, and checks twice a second that it still runs. When the process ends and Playwright has not noticed within 2 seconds, every call that waits fails at once. The message starts with `BROWSER_GONE` and names the Bun pipe fault. So a closed pipe fails a step within seconds, rather than hanging until the job's limit. Bun can also leave the ended browser unreaped, as a process in state Z, so the guard reads each process's state. The guard closes Playwright's client connection, which all the script's browsers share, so the script's later launches fail too: run the script again. On Bun 1.3.14 in the same loop, the first failing call of each CI machine failed in 2.4 to 2.5 seconds. `tests/lib/browser-launch.test.ts` fails when a Bun script starts a browser straight through Playwright, and `packages/cli/src/browser.test.ts` checks the guard.

The guard turns a hang into a fast failure, but the step still fails. So the repository runs Bun 1.4.3 ([D-155](decisions/D-155-bun-1-4-3.md)). `tests/lib/bun-version.test.ts` fails when a workflow pins another version than `packageManager` in `package.json`, or when an older Bun runs the tests.

The project's `overrides` take each `@null3d` package from its tarball. Without them, Bun looks on npm for the engine version that the controls name, which npm does not have before the release.

In the dev server, Vite keeps the engine out of its prebundled copy of the controls, so a page loads one copy of the engine. The engine's tarball leaves the shader modules' JavaScript out, and the plugin's tarball is mostly the shader compiler.

### The first version of a new package

npm cannot publish a package's first version through trusted publishing. So the owner publishes the first version of each new package by hand, with the steps below. Every public package is on npm except `@null3d/cloth`. A test in `tools/lib/release.test.ts` fails when a public package has no row in the table above or no command below.

1. On a clean checkout of main, run `bun install` and `bun run build`.
2. Run `bun tools/pack-packages.ts`, which writes the tarballs to `target/packages/`.
3. Log in to npm with `npm login`, as an account that may publish in the `@null3d` scope.
4. Publish each new tarball. The commands below name version 0.0.0. Put in the version that the tarball's file name carries, which is the version in the package's manifest. Provenance needs a CI provider, so a flag turns it off for these first publishes:

   ```sh
   npm publish target/packages/null3d-engine-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-baked-light-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-vite-plugin-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-cloth-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-controls-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-geometry-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-grass-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-impostors-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-particles-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-sound-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-terrain-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-splats-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-three-compat-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-water-0.0.0.tgz --access public --provenance=false
   npm publish target/packages/null3d-wind-0.0.0.tgz --access public --provenance=false
   ```

   npm publishes a new package in two parts. It adds a stand-in version, `0.0.0-stage`, at once, and it publishes the real version only after the owner approves it in the browser.

5. Let the Release workflow publish the new package through trusted publishing. npm asks for a one-time approval:

   ```sh
   npm trust github "@null3d/<name>" --repo null3d-engine/null3d --file release.yml --allow-publish --yes
   ```

   `npm trust list @null3d/engine` shows what a package trusts. The same setting is on npmjs.com, under Trusted Publisher in each package's settings: GitHub Actions, the owner `null3d-engine`, the repository `null3d` and the workflow `release.yml`.
6. Run the Release workflow straight after. Main's manifests carry the last release's number, so the tarball from step 4 has that number too. But its code is newer than that release, and it pins the engine at that release. The next release puts the package and the engine at one version, from one commit. Its `publish-npm` job publishes the release's version of every package through trusted publishing, with provenance.

Without step 5, the publish job fails at the first package that has no trusted publisher. It skips the versions that npm has, so run it again after the setup.

## M1 exit gate

The M1 exit gate is closed ([The gate's final pass](#the-gates-final-pass)), and it made no release. Its rule was that every item below holds on one commit of main, the gate commit. The command `bun run gate` runs a Mac's part of the gate one step after another, so the timing steps never overlap. It writes the record to `target/gate/<run>/gate.md` and `gate.json`, with each step's output beside them. Its `--list` option prints each step, its gate item and its command. The device runner covers the rest: Safari and Firefox on a Mac, the iPad and the Galaxy S24+, as [Device sessions](devices.md) describes.

If item 1 or item 3 fails, feature work stops. Fix the cause, then run the gate again.

### The items and how they are measured

| Item | Rule | Measured by |
| --- | --- | --- |
| 1. Image tests | Every test in the image test manifest matches its references. This holds in CI on SwiftShader, which the gate reads for the gate commit, and in Chrome on a Mac's GPU, on all three tiers. It holds through the device runner in Safari and Firefox on a Mac, Safari on the iPad, and Chrome on the S24+. | Steps `images-gpu`, `images-swiftshader` and `workflows`. The device runner, through `bun run test:real-browsers Safari Firefox` and `bun run devices` |
| 2. Parity | The parity scenes match their three.js twins on core WebGPU and on WebGL2, within three.js's threshold. The shadow scenes match within 0.5%. | Step `parity` |
| 3. Speed | The CI benchmark job passes on the gate commit. S1's own work on the busiest thread is at most 50% of three.js's, in Chrome on a Mac on WebGPU. S1 at phone scale is at most 100% of three.js on the S24+ and the iPad. S4 holds its preset's target frame rate in at least 95% of the seconds of a 10-minute run on both devices. S3 and S1-cells are measured against three.js on the three devices. | Steps `workflows`, `desktop-target` and `scenes`. Benchmark runs and the governor plan on the devices |
| 4. Budgets | Each WebAssembly core stays within 510 KB after Brotli on WebGPU ([D-499](decisions/D-499-every-preset-on-every-path.md#the-webgpu-cores-budget)) and 503 KB on WebGL2 ([D-510](decisions/D-510-core-budget-503-kb.md)), and the engine's JavaScript within its start budget in each thread mode ([D-14](decisions/D-14-js-budget.md)). `bun run bench:allocation` passes on S4 on both GPU paths. `bun run bench:soak` passes on S4 in Chrome on a Mac and in Safari on the iPad. | Steps `budgets`, `allocation-s4-webgpu`, `allocation-s4-webgl2` and `soak-s4`. The soak plan on the iPad |
| 5. Decisions | Records D-08 to D-13 are written. Tests T-11, T-12, T-21, T-22, T-24, T-25, T-26 and T-29 are closed with their dates and results. T-28, the time to first frame, is measured again with the pipeline warm-up. | Step `startup` on a Mac. `bun run bench:startup -- --android` on the S24+, and the startup plan on the iPad |
| 6. Docs | The docs and skills checks pass, and the release script prints 0.1.0. | Steps `docs`, `docs-style`, `skills` and `release` |

Item 6's release step makes no release. It prints the version that a `minor` release would take, which was 0.1.0 at the gate.

Step `images-swiftshader` reads the gate commit's CI browser jobs, the shard jobs, the heavy-test jobs and the city job, which draw the manifest on Linux SwiftShader. It does not draw the SwiftShader pictures again on a Mac, whose text rasterisation and speed differ from CI's machines ([D-238](decisions/D-238-gate-pictures-from-ci.md)). It fails when the commit has no CI run from a push or a run started by hand. It fails too when any of those jobs did not pass. Start a full CI run by hand on a branch before the gate. The step's log holds the run's jobs.

The iPad's S4 run is judged at its Low preset, by the owner's decision (#215).

Item 2's parity step compares with three.js's threshold only where both engines draw the same building block. By the owner's decision ([D-52](decisions/D-52-intent-parity.md)), a feature that moves to a better technique leaves that strict check. It then gets null3D's own references and a looser sanity limit against its twin. Item 3 compares equal work: the same scene content and comparable quality settings.

### Rehearsal on a Mac

A rehearsal ran every Mac step before the gate commit, on a MacBook Pro M5 Max in Chrome 154, with the display at 144 Hz. The untimed steps ran on main at bfbb206d (#221). The timing steps ran on main at 850e2d55 (#230), with the gate runner of #232 on top. They used the full protocol of 5 runs of 30 seconds. The gate itself ran on the gate commit.

| Item | Check | Figure | Result |
| --- | --- | --- | --- |
| 1 | Manifest, Chrome on a Mac's GPU, three tiers | 334 of 334 pass | Pass |
| 1 | Manifest, SwiftShader, three tiers | 334 of 334 pass | Pass |
| 1 | CI on main | Green on every commit since #221 | Pass |
| 2 | Parity scenes, core WebGPU and WebGL2 | 46 of 46 pass. Shadows differ by 0.229% on WebGPU and 0.235% on WebGL2, of 0.5% | Pass |
| 3 | CI benchmark job | Red on every main commit since c006a992. An A/A comparison on a Mac passed, so the baseline was stuck and the code was not slower. #233 fixed the baseline | Run again on the gate commit |
| 3 | S1, own work on the busiest thread, WebGPU | null3D 0.350 ms. three.js's faster renderer (WebGL) 3.248 ms, after its 2.395 ms of scene code. 10.8% of three.js, against at most 50% | Pass |
| 3 | S3 against three.js, own work | null3D 0.11 ms on WebGPU and 0.18 ms on WebGL2. three.js on WebGPU 0.28 ms, so 40% and 65%. three.js on WebGL cannot draw S3 | Recorded |
| 3 | S1-cells against three.js, own work | null3D 0.06 ms on both paths. three.js 0.03 ms on WebGL and 0.14 ms on WebGPU. Every figure is under 0.15 ms, near the timer's resolution | Recorded |
| 3 | S4 against three.js, own work | null3D 0.09 ms on WebGPU and 0.23 ms on WebGL2. three.js 1.67 ms on WebGL and 3.65 ms on WebGPU, so 5% and 13% of its faster renderer | Recorded |
| 4 | WebAssembly builds | Threaded 144.4 KB, single-threaded 143.6 KB, of 600 KB | Pass |
| 4 | Engine JavaScript per thread mode | 77.7 to 83.9 KB, of 100 KB | Pass |
| 4 | Allocation, S4 on WebGPU | The replay 418 of 320 bytes per frame, the wake-up timer 29.9 of 4 and the GPU completion callback 14.2 of 4. After the fix below: the replay 263 of 320, both callbacks 0.0 | Failed, then pass |
| 4 | Allocation, S4 on WebGL2 | The benchmark sketch's camera step 49.0 of 48 bytes per frame. After the fix below: 24.0 of 48 | Failed, then pass |
| 4 | Soak, S4 in Chrome, 10 minutes | After the 2-minute warm-up: sketch worker heap +16 KB, render worker heap +37 KB, of 256 KB each. WebAssembly memory +0.00 MB | Pass |
| 5 | T-28 on a Mac: first frame done, median of 3, pipelined, WebGPU | Slow 4G: cold 3918 ms, warm 650 ms. Full speed: cold 87 ms, warm 79 ms. 12 requests and 237.1 KB on a cold load | Recorded |
| 6 | `bun run docs:check` | Docs OK, 78 inventory pages | Pass |
| 6 | `bun run docs:style` | 0 errors, and 106 warnings, which do not block | Pass |
| 6 | `bun run skills:check` | 2 skills, 73 pages referenced | Pass |
| 6 | `bun run release -- --release-type minor` | Prints 0.1.0 and does not refuse | Pass |

Notes on the figures:

- The desktop target's run overlapped other work on a Mac: SwiftShader image checks, an allocation run, and the iPad's reruns served from a Mac. 10.8% passes by a wide margin, so the overlap cannot change the verdict. null3D's own work, 0.35 ms, is 2.5 times M0's 0.14 ms ([D-06](decisions/D-06-success-targets.md)). three.js's own work is 3.25 ms with the standard material, against about 0.8 ms without it. The gate's clean run confirms the null3D figure.
- T-28's target is on the S24+ in Chrome on Slow 4G ([D-06](decisions/D-06-success-targets.md), [D-83](decisions/D-83-m1-gate-rulings.md)). A cold start comes within 5.5 s, and a warm one within 1 s. A Mac is inside both, but the gate's figures come from the S24+ and the iPad. On the iPad, the preset check took about 1 s for each preset it measured. Pull request #234 skips the check on repeat visits ([D-17](decisions/D-17-stored-preset-check.md)), so the gate commit's warm figures differ from these.
- T-28 on the S24+ at 1533939f, after the early shader download (#296): cold 4.64 to 4.70 s in the five thread modes, over 4.5 s; warm 0.95 to 0.98 s. [T-28: the core's download](#t-28-the-cores-download) has the fix and its figures.

### T-28: the core's download

At 1533939f the S24+'s page script ran at 1.51 s and the core was ready at 4.48 to 4.56 s, so the core's download came last. Its request went out only once the page's own scripts had arrived and run. The Vite plugin adds an early script that starts that request as soon as the early script arrives ([Start order](implementation-notes.md#start-order)). A cold load makes one request more, for the early script's 0.2 KB, and downloads the core once.

These are the medians of 5 loads, Chrome on Slow 4G, WebGL2, with the first frame done at the time given. A Mac ran `bun run bench:startup -- --runs 5 --gpu webgl2 --modes all --loads cold,warm` on main at fd681ea5 and on the change. The S24+ ran `bun run bench:startup -- --android` on the change:

| Thread mode | Mac cold, before | Mac cold, after | Mac warm, before | Mac warm, after | S24+ cold | S24+ warm |
| --- | --- | --- | --- | --- | --- | --- |
| Pipelined | 4,429 ms | 4,240 ms | 677 ms | 658 ms | 4,529 ms | 937 ms |
| Low latency | 4,417 ms | 4,220 ms | 657 ms | 642 ms | 4,474 ms | 964 ms |
| Single-threaded | 4,358 ms | 4,167 ms | 658 ms | 637 ms | 4,501 ms | 956 ms |
| Drawing on the main thread | 4,408 ms | 4,207 ms | 666 ms | 664 ms | 4,527 ms | 957 ms |
| Sketch on the main thread | 4,389 ms | 4,191 ms | 671 ms | 669 ms | 4,478 ms | 995 ms |

The S24+ gains about 0.3 s. But main's core is about 267 KB after Brotli, against about 249 KB at 1533939f, which costs about 0.11 s. Three modes miss 4.5 s, by 1 to 29 ms. On the phone the core's request goes out at 1.31 s. From its first byte at about 1.88 s the link stays full until the core ends, so each KB taken off the start saves about 6.5 ms.

With #306 (M2-R14 and M2-R11) merged in as well, the start downloads about 6 KB less, and every mode passes on the S24+ (same command). The margin is 11 to 61 ms:

| Thread mode | S24+ cold | S24+ warm |
| --- | --- | --- |
| Pipelined | 4,489 ms | 939 ms |
| Low latency | 4,464 ms | 976 ms |
| Single-threaded | 4,439 ms | 951 ms |
| Drawing on the main thread | 4,476 ms | 944 ms |
| Sketch on the main thread | 4,454 ms | 954 ms |

About 2 KB more at the start would push the pipelined mode over its target again.

### The allocation fix for S4

The allocation budgets were set on S1, and S4 is the first scene with shadow passes in the check. A heap profile of each place, and the browser's log of the code it compiles and throws away, found three causes. Two were in the engine and one in the benchmark sketch. [Implementation notes](implementation-notes.md#hot-paths-without-allocation) holds the habit that each one taught.

- The WebGPU replay passed each render pass's clear color to the pass setup as four numbers. The browser inlined that call in S1 but not in S4, so each of S4's four render passes boxed the fog color's three fractions. The setup reads the color from the draw list's floats. S4's replay allocates about 260 bytes per frame this way, against about 420 with the four numbers, and S1's about 210 either way.
- The replay bound some vertex buffers whole, with the size `undefined`, and others in part, through one call. So the browser threw its optimized replay code away every 1.5 seconds and compiled it again. Each compile left about 10 KB of objects in the wake-up timer or the GPU completion callback, whichever ran first. Each case has one call without the size and one with it. The browser's log showed 26 of these events in one run with the shared call, and none with the two calls.
- The benchmark sketch's camera step stayed on the browser's middle tier for the whole 45-second run. That tier never inlined the camera's `lookAt`, so its three fractions were boxed in every frame. The step computes the rotation with `quat.lookAt` and passes it to `setRotation`. About two boxed numbers per frame remain, within the step's budget of 48 bytes.

Per frame, S4 draws 4 render passes and S1 draws 2. S4's 2 extra passes are depth-only shadow passes, and it makes 13 buffer uploads to S1's 4. After the fix, S4's replay allocates 46 to 48 bytes per frame more than S1's. About 35 of them are objects of 16 bytes or more, which fits one pass encoder from the browser for each extra pass. The rest are one or two number objects. That fits in the replay's budget of 320 bytes, so no budget changed. The fix's runs on the same Mac, after a merge of main at d69b2cd4 (#235):

| Scene and path | Sketch worker, bytes per frame | Render worker, bytes per frame | Result |
| --- | --- | --- | --- |
| S1, WebGPU | 264 | 561, with the replay at 215 of 320 | Pass |
| S1, WebGL2 | 344 | 167 | Pass |
| S4, WebGPU | 237 | 604, with the replay at 263 of 320 | Pass |
| S4, WebGL2 | 237 | 164 | Pass |

### Results on the first gate commit, 5309dba5

The gate commit was 5309dba5 (#271), and main's CI passed on it. Each device run below served the pages from a checkout at that commit. The run names are in UTC.

| Item | Device and browser | Check | Figure | Result |
| --- | --- | --- | --- | --- |
| 1 | iPad Pro 11-inch, Safari 26.6.2 | The full checks plan on WebGPU, compatibility mode and WebGL2 (run 20261004-035655-checks) | 656 passed, 0 skipped, 0 failed | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S1 at phone scale, 256,000 boxes, against three.js, 5 runs of each page at 60 Hz (run 20261004-125547-bench) | CPU time per frame: null3D on WebGPU 16.44 ms, 52% of three.js's faster renderer (WebGPU, 31.32 ms). null3D with WebGL2 forced 17.18 ms, 55% of three.js on WebGPU and of three.js on WebGL (31.40 ms). Own work on the busiest thread 14% and 23 to 24%. Frames per second: null3D 28.0 on WebGPU, where 28 ms of GPU time per frame limits it, and 27.3 with WebGL2. three.js 28.3 on WebGPU and 14.1 on WebGL. Target: at most 100% of the CPU time | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S4 at Low with dynamic resolution, WebGL2 forced, 5 minutes of warm-up and 5 measured (run 20261004-132154-bench) | 298 of 300 seconds at 60 fps, 99%. Lowest 56 fps, lowest render scale 0.55, 7 quality steps. 0.88 ms per frame on the render worker. Target: 95% of the seconds | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S4 at Low with dynamic resolution, WebGPU, 5 minutes of warm-up and 5 measured (run 20261004-133405-bench) | 295 of 299 seconds at 60 fps, 99%. Lowest 56 fps, lowest render scale 0.75, 8 quality steps. 0.18 ms per frame on the render worker, 13.04 ms of GPU time. Target: 95% of the seconds | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | The governor's stress test on WebGPU and WebGL2 (run 20261004-134426-governor) | 4 of 4 passed. 9 live quality steps down and back up on each path. Under the heavy scene, the last 15 seconds held 52 to 61 fps on WebGPU, at a lowest render scale of 0.8, and 58 to 61 fps on WebGL2, at 0.75 | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S3 and S1-cells against three.js, 5 runs of each page (run 20261004-134958-bench) | S3: null3D 0.18 ms per frame on WebGPU and 0.70 ms with WebGL2, 6% and 23% of three.js on WebGPU (3.08 ms). three.js on WebGL cannot draw S3, so its 5 pages failed. null3D held 59.9 fps on WebGPU and 49.8 with WebGL2, where it waits for the GPU. S1-cells: null3D 0.20 ms on WebGPU and 0.78 ms with WebGL2, 29% and 111% of three.js on WebGL (0.70 ms). Every S1-cells page held 60 fps | Recorded |
| 4 | iPad Pro 11-inch, Safari 26.6.2 | The soak plan on S4, stopped early by the owner (run 20261004-142218-soak) | The 10 GPU-loss pages passed: each of the 5 thread modes on WebGPU and on WebGL2 counted 1 GPU loss, drew again and matched its references. The owner needed the iPad back during the 30-minute WebGPU soak, so neither 30-minute soak has a result | Partial: the 2 soaks passed in a row below |
| 4 | iPad (10th generation, A14) on BrowserStack Automate, Safari 27.0, standing in for the owner's iPad Pro 11-inch | The soak plan's two 30-minute S4 soaks, on WebGPU and with WebGL2 forced, at the default preset (run 20261004-163141-soak) | 2 of 2 passed. Each path ran 30 of 30 minutes with no GPU loss, no growth of WebAssembly memory and no engine failure. Median 21.0 fps on WebGPU (lowest 20.5) and 35.1 fps with WebGL2 (lowest 32.8). The runner page measured the screen at 60 Hz before each soak | Pass. The GPU-loss pages of the soak plan passed on the owner's iPad, in the row above |
| 4 | iPad Pro 11-inch, Safari 26.6.2 | The soak plan's two 30-minute S4 soaks on the owner's iPad, on WebGPU and with WebGL2 forced, at the default preset, with the iPad charging (run 20261005-014822-soak) | 2 of 2 passed. Each path ran 30 of 30 minutes with no GPU loss, no growth of WebAssembly memory and no engine failure. The engine's preset check chose Low on each path. WebGPU: median 59.1 fps, lowest 58.0, 10.7 to 13.1 ms of GPU time per frame. WebGL2: median 53.3 fps, lowest 47.5 in the first minute. With the GPU-loss pages of run 20261004-142218-soak, the soak plan has passed in full on this iPad | Pass |
| 5 | iPad (10th generation, A14) on BrowserStack Automate, Safari 27.0, standing in for the owner's iPad Pro 11-inch | The runner's startup plan on WebGPU, 5 cold and 5 warm loads of each thread mode (run 20261004-173401-startup) | 55 of 55 passed. First frame done, median, pipelined: 1083 ms cold and 307 ms warm. The other thread modes: 880 to 1074 ms cold and 272 to 313 ms warm. A cold load fetched 11 or 12 files, 317 to 324 KB after compression. A warm load fetched 1 file, because Safari kept the rest in its cache. The loads came through BrowserStack Local's tunnel, with no network throttling | Recorded |
| 5 | iPad Pro 11-inch, Safari 26.6.2 | T-28 on the owner's iPad: the runner's startup plan on WebGPU, 5 cold and 5 warm loads of each thread mode, over the local network with no throttling (run 20261005-005444-startup) | 55 of 55 passed. First frame done, median, pipelined: 182 ms cold and 131 ms warm. The other thread modes: 169 to 208 ms cold and 111 to 153 ms warm. On a cold load the engine draws its first frame, then checks which preset the iPad holds, so createEngine resolves later, at 939 to 967 ms. A warm load uses the stored check and resolves at 79 to 121 ms. A cold load fetched 11 or 12 files, 317 to 324 KB after compression. A warm load fetched 1 file | Recorded |
| 3 | iPad (10th generation, A14) on BrowserStack Automate, Safari 27.0, standing in for the owner's iPad Pro 11-inch | GPU time of S4 at Low with the governor off, on WebGPU: the older commit f46c0686 (A) against the gate commit (B), in turns A, B, A, B, 30 seconds measured each, all in one session. Runs: A 20261004-174107-bench and 20261004-174656-bench, served from f46c0686; B 20261004-174322-bench and 20261004-174853-bench | GPU time per frame: A 10.89 and 10.88 ms, B 11.93 and 12.03 ms. The gate commit takes about 1.1 ms more, 10%. It makes 63 draw calls against 56. CPU time per frame 0.32 to 0.34 ms on both sides. Both sides drew 23 fps, with frames about 45 ms apart, while the screen ran at 60 Hz | Recorded: the gate commit costs 10% more GPU time on S4 at Low |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | GPU time of S4 at Low with the governor off, on WebGPU, on the owner's iPad: the older commit f46c0686 (A) against the gate commit (B), in turns A, B, A, B, 30 seconds measured each, each side's runner tab in front. Runs: A 20261005-013811-bench and 20261005-014304-bench, served from f46c0686; B 20261005-014016-bench and 20261005-014517-bench | GPU time per frame: A 9.16 and 9.17 ms, B 10.10 and 10.09 ms. The gate commit takes 0.93 ms more, 10%, as on the cloud iPad. It makes 63 draw calls against 56. CPU time per frame 0.12 to 0.14 ms on both sides. Each run held 60 fps in every measured second. An earlier round is not used: the iPad was warm and charging after the first-frame runs, and each run was slower than the one before, whichever commit it served. Its figures in run order were A 9.11, B 10.17, A 13.60 and B 15.32 ms (runs 20261005-011454-bench, 20261005-011846-bench, 20261005-012050-bench, 20261005-012301-bench). The round above ran after 10 minutes of rest and a reload of both tabs | Recorded: the gate commit costs 10% more GPU time on S4 at Low, and S4 still holds 60 fps |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | The fix for that cost, after the owner's ruling for Low ([D-16](decisions/D-16-moving-casters-and-bias.md)): GPU time of S4 at Low with the governor off, on WebGPU, main at 1533939f (A) against the fix at 84e2bd47 (B), in turns A, B, A, B, 30 seconds measured each, after 10 minutes of rest. Runs: A 20261005-032036-bench and 20261005-032818-bench, B 20261005-032549-bench and 20261005-033044-bench | GPU time per frame: A 11.33 and 11.35 ms, B 10.35 and 10.47 ms. The fix saves 0.93 ms, 8%. Draw calls: A 63 in every frame, B a median of 56 and 63 at the 95th percentile. CPU time per frame 0.16 to 0.20 ms on both sides. Each run held 60 fps in every measured second | Recorded: the fix wins back 0.93 ms of main's GPU time at Low |
| 1 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160, standing in for the S24+ | The full checks plan on WebGL2, in two halves (runs 20261004-125729-checks and 20261004-132522-checks) | 232 passed, 413 skipped (the WebGPU and compatibility mode pages, which the phone lacks), 11 failed. 8 failures are engine pages whose frames came every 41.7 ms against a limit of 34 ms: the page measured the cloud phone's screen at 24 Hz, and the engine drew one frame per refresh. 3 failures are the debug view's image, which differs from a Mac's reference by 1.564%. The S24+ keeps its own reference for it, and the cloud phone's images match that reference with no pixel different. The test names only the S24+'s model, so the cloud phone compared with a Mac's | Open: no drawing fault. The frame checks need a screen of at least 30 Hz, and the debug test needs the cloud phone's model |
| 3 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160 | S1 at phone scale, 300,000 boxes, against three.js, 5 runs of each page (run 20261004-141519-bench) | CPU time per frame: null3D on WebGL2 28.41 ms, 61% of three.js on WebGL (46.60 ms). With low latency 31.80 ms, 68%. Own work on the busiest thread 25% and 35% of three.js's. Frames per second: null3D 25.5, three.js 20.8. The screen ran at 24 to 30 Hz, so the runner marks the timing figures unreliable. Target: at most 100% of the CPU time | Pass on these figures; the S24+ or a cloud phone at 60 Hz confirms them |
| 3 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160 | S3 and S1-cells against three.js, 5 runs of each page (run 20261004-143245-bench) | S3: null3D with WebGL2 6.64 ms per frame, 99% of three.js on WebGL (6.73 ms), and 6.11 ms with low latency, 91%. S1-cells: null3D 1.33 ms and 1.82 ms with low latency, 193% and 264% of three.js on WebGL (0.69 ms). Every null3D page held the screen's 30 fps, and three.js held 24.5 fps on S3. The screen ran at 24 to 30 Hz, so the runner marks the timing figures unreliable | Recorded |
| 3 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160 | S4 with dynamic resolution on WebGL2, 5 minutes of warm-up and 5 measured (run 20261004-150445-bench) | 299 of 299 seconds at the target, 100%. The screen ran at 30 Hz, so the target was 30 fps, not 60. Lowest 29 fps, render scale 1 throughout, no quality steps. 7.11 ms per frame on the busiest thread. Target: 95% of the seconds | Pass at 30 Hz only; the 60 Hz case needs the S24+ |
| 3 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160 | The governor's stress test on WebGL2 (run 20261004-151717-governor) | 2 of 2 passed, and the 2 WebGPU pages skipped. 9 live quality steps down and back up. Under the heavy scene, the last 15 seconds held 30 of 30 fps at a lowest render scale of 0.8, with the screen at 30 Hz | Pass at 30 Hz only |
| 5 | Galaxy S24 (SM-S921B) on BrowserStack Automate, Chrome 149.0.7827.160 | The runner's startup plan on WebGL2, 5 loads of each mode (run 20261004-152052-startup). T-28's Slow 4G figures need `bun run bench:startup -- --android`, which drives Chrome over USB, so a cloud phone cannot run it | 55 of 55 passed. First frame, pipelined: 1407 ms cold and 1362 ms warm. Single-threaded: 1119 ms cold and 1078 ms warm. The cloud phone fetched each file again through BrowserStack Local on each load, so warm loads gain nothing | Recorded. T-28 ran on the S24+ over USB, in its own row |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126, over USB | S4 at Low with dynamic resolution on WebGL2, 5 minutes of warm-up and 5 measured, with the display at 60 Hz (run 20261004-145501-bench) | 299 of 299 seconds at 60 fps, 100%. Lowest 58 fps, render scale 1 all through, no quality steps. 4.03 ms of CPU time per frame, on the sketch worker. The phone stayed cool: Samsung throttle level 0, skin at most 34.5 °C | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126, over USB | The governor's stress test on WebGL2 (run 20261004-150518-governor) | 2 of 2 passed, and the 2 WebGPU pages skipped. 9 live quality steps down and back up. Under the heavy scene, the last 15 seconds held 59 to 60 fps, at a lowest render scale of 0.8 | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126, over USB | S1 at phone scale, 300,000 boxes, against three.js, 5 runs of each page taking turns, at 60 Hz (run 20261004-150730-bench) | CPU time per frame: null3D on WebGL2 16.80 ms, 58% of three.js on WebGL (29.09 ms). Own work on the busiest thread 22% (3.88 ms against 17.93 ms). Frames per second: null3D 39.0, three.js 33.6. three.js on WebGPU skipped, because Chrome has no WebGPU adapter on this phone. The run started cool and grew hot: Samsung throttle level up to 4, Android thermal status up to 3, fastest cores down to 51% of top speed at the lowest. Target: at most 100% of the CPU time | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126, over USB | S3 and S1-cells against three.js, 5 runs of each page (run 20261004-151814-bench), on a phone still warm from S1 (Samsung throttle level up to 3) | S3: null3D with WebGL2 3.71 ms per frame at 59.9 fps. three.js on WebGL cannot draw S3 on this GPU (its shader needs more than 1,024 fragment uniform vectors), so its 5 pages failed. three.js on WebGPU skipped. S1-cells: null3D 1.03 ms, 222% of three.js on WebGL (0.46 ms). Own work 0.93 ms against 0.45 ms. Every S1-cells page held 60 fps | Recorded |
| 5 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126, over USB | T-28: `bun run bench:startup -- --android`, 5 cold and 5 warm loads of each thread mode on Slow 4G and at full speed, WebGL2 (run 20261004-143115-startup-android, the tool's log) | First frame done, median, pipelined, Slow 4G: cold 4895 ms, warm 957 ms. The other thread modes: cold 4820 to 4863 ms, warm 976 to 989 ms. Full speed: cold 364 ms, warm 344 ms. A cold load downloads 11 files, 323 KB after compression. The engine core is about 219 KB after Brotli, and its download and compile end at 3.9 s. Targets: cold within 4.5 s, warm within 1 s | Cold failed, warm pass |

### S4's GPU time at Low against the older commit

The gate compares S4's GPU time on one iPad, in turns: the gate commit 5309dba5 against the older commit f46c0686. S4 runs on WebGPU at Low, with the governor off. On the cloud iPad (10th generation, Safari 27), the gate commit read 11.93 and 12.03 ms. The older commit read 10.89 and 10.88 ms. So the gate commit is 1.1 ms (10%) slower, with 63 draw calls against 56. [D-67](decisions/D-67-gate-and-task-rulings.md) and [D-83](decisions/D-83-m1-gate-rulings.md) give the owner's rulings on it.

The same runs on a Mac in Chrome find where it comes from. Each commit ran S4 at Low twice for 10 s, with the governor off:

| Commit | Draw calls per frame | GPU ms per frame | What changed |
| --- | --- | --- | --- |
| f46c0686, the older commit | 56, and 63 in 1 frame of 4 | 1.19 | |
| 5bdea5dc, before #227 | 56, and 63 in 1 frame of 4 | 1.19 | |
| deb77723 (#227) | 63 | 1.36 | The far cascade draws in every frame while a moving caster touches it ([D-16](decisions/D-16-moving-casters-and-bias.md)) |
| f980a754, before #257 | 63 | 1.36 | |
| 2ab66e2e (#257) | 63 | 1.47 | The shadow filter compares each read with the receiver's plane, against acne on flat casters |
| 5309dba5, the gate commit | 63 | 1.47 | |
| 1533939f, a later main commit | 63 | 1.55 | |
| fix/gate-ab-regression, without the ruling | 63 | 1.48 | Surfaces that face away from the sun skip the shadow lookup, and the GPU timer times every phase of the far cascade's turns |
| fix/gate-ab-regression | 56, and 63 in 1 frame of 4 | 1.32 | Low keeps its far cascade's turns while cars move in it, by the owner's ruling |

By the owner's ruling, Low follows moving casters as the other presets do ([D-16](decisions/D-16-moving-casters-and-bias.md)). A far cascade that keeps its turns while moving casters touch it lets a far moving shadow trail its caster by up to 3 frames. S4's camera sees nothing near enough for Low's nearest cascade, so in S4 every car's shadow jerks behind its car. So S4 at Low draws its far cascade in every frame, at the cost of the "without the ruling" row above. On the cloud iPad 10th, the far cascade in every frame cost about 0.1 ms. It took 6.47 ms against 6.36 ms, in sessions with similar waits ([D-16](decisions/D-16-moving-casters-and-bias.md#the-still-caster-cache)). On the owner's iPad it cost about 0.3 ms: 11.81 ms against 11.53 ms, both at 60 fps, and the owner accepted it ([D-16](decisions/D-16-moving-casters-and-bias.md#the-cost-on-the-ipads)). The receiver plane stays on every preset, so no surface shows acne. The older commit's figure is also too low. Its GPU timer times one frame in 8, and its far cascade draws once in 4 frames, so no timed frame holds it. [Implementation notes](implementation-notes.md#shadows) gives the rule and the test that holds S4's draw calls and passes.

### S4's GPU time at Low: the second comparison

The gate compared S4's GPU time on the owner's iPad (Safari 26.6.2) again, in the order A, B, A, B, with 30 s per run. A was f46c0686 and B the new gate commit fdf14a28. S4 ran on WebGPU at Low, with the governor off. A read 9.91 and 9.92 ms, and B 10.75 and 10.73 ms: 0.83 ms (8%) more, with the same draw calls. [D-83](decisions/D-83-m1-gate-rulings.md) gives the owner's rulings on it.

Part of that gap is the measurement. A has the older GPU timer, which times one frame in 8, so all of its timed frames fall on one frame of the far cascade's 4-frame cycle. On the iPad, every timed frame of A held the far cascade ([Benchmarks](benchmarks.md#gpu-time-per-pass)). So the comparison needs A built with the newer timer, A11 below, which changes nothing else.

A Mac reproduces the gap: in Chrome, 1.22 ms for A against 1.33 ms for B. The timer alone takes A to 1.28 ms. Each build below ran with the newer timer. The builds from #227 to before #307 also kept Low's far cascade to its turns, as #307 made it, so every build drew the same work. Each table comes from one run of its builds in rotating turns, 4 rounds of 10 s (S4 at Low, WebGPU, governor off, Chrome 154):

| Build | GPU ms per frame, mean | What changed |
| --- | --- | --- |
| A11: f46c0686 with the newer timer | 1.331 | |
| 5bdea5dc, before #227 | 1.329 | |
| f980a754, before #257 | 1.323 | |
| 2ab66e2e (#257) | 1.422 | The receiver plane against acne on flat casters, which the owner keeps |
| f06d9f5f | 1.425 | |
| 1533939f | 1.518 | |
| 9ae0b5fe, before #307 | 1.528 | |
| 53ab2803 (#307) | 1.438 | Surfaces that face away from the sun skip the shadow lookup |
| fdf14a28, B | 1.392 | |

| Build, between f06d9f5f and 1533939f | GPU ms per frame, mean |
| --- | --- |
| f06d9f5f | 1.441 |
| 68263ef0 (#288, ambient occlusion) | 1.460 |
| 8262726f (#291, morph targets) | 1.436 |
| 62add54f (#280, outlines) | 1.450 |
| 84bd67ef, before #295 | 1.442 |
| 5ab17ec1 (#295) | 1.522 |
| 1533939f | 1.515 |

#295 added about 0.08 ms. Among its changes, the sun's cascade lookup ran a fixed four passes at every pixel, against a possible Adreno fault. Passes bounded by the light's cascade count, which is the same at every pixel of a draw, keep that rule and cost less ([Implementation notes](implementation-notes.md#shadows)). In 6 rounds in turns, main without #353 read 1.426 ms, and with the bounded passes 1.380 ms. A11 read 1.300 ms in the same run.

The blend of cascades where they meet (#343) adds about 0.02 ms. #353 copies each indirect draw's arguments before each render pass with two or more such draws, against Safari 26's GPU hang ([D-85](decisions/D-85-safari-indirect-arguments.md)). It doubled S4's GPU time at Low on a Mac: 2.71 ms against 1.42 ms for the commit before it, in 3 rounds in turns. The passes took the same time, and 0.64 to 0.78 ms per frame fell between passes. D-85's comparison measured CPU time only.

The owner's iPad ran the same builds, all with the newer timer and without #353's copies, for 30 s per run in turns. The older commit f46c0686 read 9.71 and 9.71 ms. Main with #364's loops read 10.81 and 10.76 ms, and main without them 11.35 and 11.21 ms. So #364 wins back about 0.5 ms, and main stays 1.08 ms (11%) above the older commit. A second iPad run split that gap: the receiver plane costs 1.19 ms, more than the whole gap, and #343's band 0.50 ms of it. Neither #350's timestamp reads nor Safari's copies of #353 changed anything beyond the runs' spread. [D-16](decisions/D-16-moving-casters-and-bias.md#the-receiver-planes-cost-on-the-ipad-and-a-cheaper-form) gives the table, the owner's rulings and the plane's cheaper form.

### Results on the gate commit 89a1d6295

This gate commit is 89a1d6295 (#321), the cold-load fix. CI passed on it. The iPad's runs before T-28 ran on main at 03a1ad198. That commit differs from 89a1d6295 only in how the start's download begins, so their results stand for the gate commit ([D-83](decisions/D-83-m1-gate-rulings.md)). A Mac ran on a MacBook Pro M5 Max in Chrome 154.0.8037.93, with its timing steps inside a quiet window. Its 1-minute load was 7.2 when they started. The iPad Pro 11-inch ran in Safari 26.6.2, charging, with Limit Frame Rate on, so its screen ran at 60 Hz. The Galaxy S24+ ran in Chrome 154.0.8037.126 over USB, at 60 Hz, and each timed run started at Android thermal status 0. The run names are in UTC.

| Item | Device and browser | Check | Figure | Result |
| --- | --- | --- | --- | --- |
| 1 | Mac, Chrome on a Mac's GPU | The image test manifest on all three tiers (gate step `images-gpu`) | 591 passed | Pass |
| 1 | Mac, Chrome with SwiftShader | The image test manifest on all three tiers, `CI=1 bun run test:images --workers 6`. It ran on its own, outside the gate's record, to keep a Mac's load down | 591 passed | Pass |
| 1, 3 | GitHub Actions | CI and the benchmark job on the gate commit (gate step `workflows`). The benchmark job runs once an hour on main's newest commit, so it ran by hand on a branch at the gate commit (run 37311229382) | CI passed. The benchmark job's first attempt failed: S1 on WebGPU read 10% more on the busiest thread and 15.6% more own work than the commit before, with run ranges that overlap widely. Its rerun passed | Pass |
| 1 | Mac, Firefox 157.0 | The full checks plan through the device runner (run 20261005-191616-checks) | 825 passed, 6 failed. The room environment on WebGL2 failed in all 5 thread modes: 5.2% to 6.3% of pixels differ from the Chrome reference, against 0.5%, and the modes differ from each other. The WebGPU engine page with the sketch on the main thread had no GPU times, although the device has timestamp queries | Fail. [Reruns on the gate commit fdf14a28](#reruns-on-the-gate-commit-fdf14a28) holds its rerun |
| 1 | Mac, Safari 26.6.2 | The full checks plan through the device runner (run 20261005-223110-checks), and its 4 restart pages again with the display kept awake (run 20261005-234423-checks) | 825 passed, 6 failed. Four were the screen lock, not the engine: the screen saver locked the screen, and Safari then gave the pages no animation frames. They were the restart page with the sketch on the main thread, and the in-frame starts, pipelined, low latency and drawing on the main thread. Run again with the display awake, 4 of 4 passed. The other 2 are the 100,000-sprite scene, on WebGPU and in compatibility mode. They hit a Safari 26 fault, WebKit bug 321876: two indirect draws from one buffer in one render pass can hang the GPU. macOS reset the GPU twice, and main without the fix fails the same way. A run with the screen locked is not a result: every page failed | Fail on the 2 sprite pages. [Reruns on the gate commit fdf14a28](#reruns-on-the-gate-commit-fdf14a28) holds their rerun |
| 1 | iPad Pro 11-inch, Safari 26.6.2 | The full checks plan on WebGPU, compatibility mode and WebGL2, on 03a1ad198 (run 20261005-135655-checks) | 831 passed, 0 failed | Pass |
| 1 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | The full checks plan on WebGL2 (run 20261005-163754-checks) | 307 passed, 524 skipped (the WebGPU and compatibility mode pages), 0 failed | Pass |
| 2 | Mac, Chrome on a Mac's GPU | The parity scenes on core WebGPU and WebGL2 (`bun run parity -- --tier webgpu,webgl2`, on its own) | 112 of 112 comparisons pass | Pass |
| 3 | Mac, Chrome | S1's own work on the busiest thread, WebGPU (gate step `desktop-target`) | null3D 0.160 ms, three.js 1.400 ms after its 1.370 ms of scene code: 11.4%, against at most 50% | Pass |
| 3 | Mac, Chrome | S3, S1-cells and S4 against three.js (gate step `scenes`) | CPU time per frame. S3: null3D 30% of three.js on WebGPU (0.09 against 0.30 ms) and 72% with WebGL2. S1-cells: null3D on WebGPU 183% of three.js on WebGL (0.06 against 0.03 ms) and 48% of three.js on WebGPU, and with WebGL2 167%. S4: null3D 5% of three.js on WebGL (0.09 against 1.74 ms) on WebGPU, and 14% with WebGL2 | Recorded. S1-cells is a finding: null3D takes more time than three.js on WebGL, though both figures are under 0.1 ms |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S1 at phone scale, 256,000 boxes, against three.js, 5 runs of each page, on 03a1ad198 (run 20261005-123824-bench) | 27 of 27 passed. CPU time per frame: null3D on WebGPU 16.46 ms, 53% of three.js on WebGPU (30.80 ms). With WebGL2 forced 17.30 ms, 56%. Own work on the busiest thread 14% and 24%. Target: at most 100% | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S4 at Low with dynamic resolution, WebGPU, 5 minutes of warm-up and 5 measured, on 03a1ad198 (run 20261005-111656-bench) | 295 of 300 seconds at 60 fps, 98%. Lowest 56 fps, lowest render scale 0.75, 34 quality steps against 8 on 5309dba5. 0.20 ms of CPU and 12.82 ms of GPU time per frame. Target: 95% | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S4 at Low with dynamic resolution, WebGL2 forced, 5 minutes of warm-up and 5 measured, on 03a1ad198 | First run (20261005-121546-bench): 297 of 300 seconds, 99%, lowest 54 fps, 18 quality steps. Its lowest fell below 5309dba5's 56, so the iPad rested 10 minutes and the item ran again (20261005-130618-bench): 299 of 299 seconds, 100%, lowest 57 fps, lowest render scale 0.5, 4 quality steps, 0.84 ms per frame. Target: 95% | Pass, on the second run |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | The governor's stress test on WebGPU and WebGL2, on 03a1ad198 (run 20261005-122606-governor) | 4 of 4 passed. 9 live quality steps down and back up on each path. Under the heavy scene, the last 15 seconds held 54 to 60 fps on WebGPU, at a lowest render scale of 0.85, and 59 to 61 fps on WebGL2, at 0.75 | Pass |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | S3 and S1-cells against three.js, 5 runs of each page, on 03a1ad198 (run 20261005-132155-bench) | 49 passed, 5 failed. three.js on WebGL cannot draw S3 on this iPad: its shader needs more than 1,024 fragment uniform vectors, so its 5 pages failed. Every null3D page passed. S3: null3D 0.22 ms per frame on WebGPU and 0.90 ms with WebGL2, 7% and 29% of three.js on WebGPU (3.14 ms). S1-cells: 0.20 ms and 0.80 ms, 28% and 111% of three.js on WebGL (0.72 ms) | Recorded |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | S1 at phone scale, 300,000 boxes, against three.js, 5 runs of each page (run 20261005-160642-bench) | 16 passed, 5 skipped. CPU time per frame: null3D on WebGL2 16.80 ms, 57% of three.js on WebGL (29.56 ms). Own work on the busiest thread 19% (3.57 against 18.42 ms). Target: at most 100% | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | S4 at Low with dynamic resolution on WebGL2, 5 minutes of warm-up and 5 measured (run 20261005-155424-bench) | 300 of 300 seconds at 60 fps, 100%. Lowest 58 fps, render scale 1 all through, no quality steps. Target: 95% | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | The governor's stress test on WebGL2 (run 20261005-160442-governor) | 2 passed, and the 2 WebGPU pages skipped. 9 live quality steps down and back up. Under the heavy scene, the last 15 seconds held 59 to 60 fps, at a lowest render scale of 0.7 | Pass |
| 3 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | S3 and S1-cells against three.js, 5 runs of each page (run 20261005-162110-bench) | 27 passed, 10 skipped, 5 failed. three.js on WebGL cannot draw S3 on this GPU, for the same reason as on the iPad, so its 5 pages failed. S3: null3D with WebGL2 3.86 ms per frame. S1-cells: null3D 1.15 ms, 264% of three.js on WebGL (0.44 ms) | Recorded |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | GPU time of S4 at Low with the governor off, on WebGPU: the older commit f46c0686 (A) against the gate commit (B), in turns A, B, A, B, 30 seconds measured each, with one tab whose dev server changed sides before each run. First round: A 20261005-155921-bench and 20261005-160221-bench, B 20261005-160051-bench and 20261005-160350-bench. Second round, after 10 minutes of rest: A 20261005-172151-bench and 20261005-172459-bench, B 20261005-172327-bench and 20261005-172629-bench | First round: A 9.46 ms at 60 fps, B 10.08 ms at 59.9 fps, then A 11.75 ms and B 11.37 ms, both at 30 fps. Second round: A 11.79, B 11.45, A 16.76 and B 18.02 ms, all at 18.6 to 29.4 fps. Both sides drew 56 calls per frame. A run that drops to 30 fps does not count, so only the first pair stands: B takes 0.62 ms more, 6.6% | Invalid: one clean pair only. The reruns repeat it on a cool iPad |
| 4 | Mac | The WebAssembly builds and the engine's JavaScript (gate step `budgets`) | WebAssembly: threaded 275.9 KB and single-threaded 275.2 KB after Brotli, 46% of 600 KB. Engine JavaScript: 109.1 to 116.8 KB after Brotli in the five thread modes, 78.0% to 83.5% of the current budget | Pass |
| 4 | Mac, Chrome | Allocation, S4 on WebGPU (gate step `allocation-s4-webgpu`) | Sketch worker 254.0 bytes per frame, render worker 640.5 | Pass |
| 4 | Mac, Chrome | Allocation, S4 on WebGL2 (gate step `allocation-s4-webgl2`) | The governor's judge step allocates 4.1 bytes per frame against its budget of 4, and 4.6 at most. Sketch worker 243.5 bytes per frame, render worker 150.8. The cause is the float arrays that #318 put in the governor. #335 keeps its times in 32-bit integers | Fail. The reruns repeat it on the new gate commit |
| 4 | Mac, Chrome | Soak, S4, 10 minutes (gate step `soak-s4`) | After the 2-minute warm-up, the sketch worker's heap grew 11 KB and the render worker's 32 KB, of 256 KB each. WebAssembly memory +0.00 MB | Pass |
| 4 | iPad Pro 11-inch, Safari 26.6.2 | The soak plan on S4: the GPU-loss pages and two 30-minute soaks, at the preset the engine chose (run 20261005-161025-soak) | 12 of 12 passed. The 10 GPU-loss pages each counted 1 GPU loss, drew again and matched their references. Each soak ran 30 of 30 minutes, with no GPU loss, no growth of WebAssembly memory and no engine failure. The preset check chose Low. But the median frame rate was 14.8 fps on WebGPU and 32.2 fps with WebGL2, against 59.1 and 53.3 on 5309dba5. GPU time per frame stayed at 13 to 14 ms | Invalid: the iPad slowed, see the notes. The reruns repeat it on a cool iPad |
| 5 | Mac, Chrome | T-28, first frame done, median of 3, pipelined, WebGPU (gate step `startup`) | Slow 4G: cold 4,288 ms, warm 669 ms. Full speed: cold 93 ms, warm 90 ms. 13 requests and 404.9 KB on a cold load | Recorded |
| 5 | iPad Pro 11-inch, Safari 26.6.2 | T-28: the runner's startup plan on WebGPU, 5 cold and 5 warm loads of each thread mode, over the local network with no throttling (run 20261005-154744-startup) | 55 of 55 passed. First frame done, median, pipelined: 175 ms cold and 136 ms warm. The other thread modes: 141 to 194 ms cold and 132 to 142 ms warm | Recorded |
| 5 | Galaxy S24+ (SM-S926B), Chrome 154.0.8037.126 | T-28: `bun run bench:startup -- --android`, 5 cold and 5 warm loads of each thread mode on Slow 4G and at full speed, WebGL2. It ran twice, the second time after 10 idle minutes at thermal status 0 | First frame done, median, pipelined, Slow 4G: cold 4,532 ms and warm 945 ms, then cold 4,557 ms and warm 945 ms. The other thread modes: cold 4,507 to 4,550 ms and 4,474 to 4,536 ms, warm 942 to 966 ms and 961 to 984 ms. Full speed, pipelined: cold 338 ms, warm 340 ms. A cold load fetched 12 files, 402 KB after compression. Targets: cold within 5.5 s, warm within 1 s | Pass, by the owner's target of 5.5 s ([D-83](decisions/D-83-m1-gate-rulings.md)). Against 4.5 s it misses by 32 and 57 ms |
| 6 | Mac | `bun run docs:check`, `docs:style`, `skills:check` and `release -- --release-type minor` (gate steps `docs`, `docs-style`, `skills`, `release`) | No problems in each check. The release script prints 0.1.0 | Pass |

Notes on the figures:

- The iPad slowed over these runs, whichever commit it served. In the first GPU time round, its frame rate fell from 60 to 30 fps. From the soak on, it held 15 fps on WebGPU. The rate fell in exact halves of the 60 Hz screen, and GPU time per frame barely moved. The older commit ran as slowly as the gate commit. So the iPad capped its own frame rate, most likely from heat after hours of charging and load. It does not point to the engine. The reruns repeat its soak and GPU time comparison on a cool iPad.
- In the soak's S4 page on 03a1ad198 (run 20261005-143144-soak), the shadows trail the cars jerkily, and very obviously. That run stopped after its GPU-loss pages, for a Mac's quiet window. At Low, a far cascade draws once in 4 frames and keeps its turns while cars move in it ([D-16](decisions/D-16-moving-casters-and-bias.md)). So a far shadow can trail by up to 3 frames. Each shadow step of the governor makes the far cascade's turns longer, up to every 8th frame. S4's 10-minute WebGPU run took 34 quality steps, against 8 on 5309dba5. S4 does not report the far cascade's interval, so how far the governor took it is not known. By the owner's ruling, the fix is part of the gate ([D-83](decisions/D-83-m1-gate-rulings.md)). The fix (#359) has far shadow layers follow moving objects in every frame on every preset.
- On a Mac, the GPU image step ran while the jitter branch built, and a Mac's 1-minute load reached about 40. The SwiftShader images, the parity scenes, Safari and Firefox then ran one at a time, each at a load below 18.

### Reruns on the gate commit fdf14a28

These items ran again on the new gate commit fdf14a28 (#347), by the owner's ruling ([D-83](decisions/D-83-m1-gate-rulings.md)). Each replaces its row on 89a1d6295.

| Item | Device and browser | Check | Figure | Result |
| --- | --- | --- | --- | --- |
| 4 | Mac, Chrome | Allocation, S4 on WebGPU and on WebGL2 (gate steps `allocation-s4-webgpu` and `allocation-s4-webgl2`, record 20261006-021354-gate), at a 1-minute load of about 4 | WebGL2: sketch worker 241.6 bytes per frame, render worker 149.6. The governor's judge step allocates nothing, against 4.1 of 4 on 89a1d6295. WebGPU: sketch worker 244.1, render worker 633.9, with the replay at 298.7 of 320 against 296.9 on 89a1d6295 | Pass |
| Note | iPad Pro 11-inch, Safari 26.6.2 | A heat check before the soak: S4 at Low on WebGPU with the governor off, 60 seconds (run 20261006-021836-bench). Safari first refused memory (E1109) and was restarted | 60.0 fps in 60 of 60 seconds, 10.65 ms of GPU time per frame, 56 draw calls. The iPad was cool again | Recorded |
| 4 | iPad Pro 11-inch, Safari 26.6.2 | The soak plan on S4: the GPU-loss pages and two 30-minute soaks, at the preset the engine chose, charging, with Limit Frame Rate on (run 20261006-022207-soak) | 12 of 12 passed. The 10 GPU-loss pages each counted 1 GPU loss, drew again and matched their references. WebGPU: 30 of 30 minutes, no GPU loss, median 59.3 fps, lowest 58.5 in minute 3, 10.2 to 13.1 ms of GPU time per frame, WebAssembly memory flat at 19.2 MiB. WebGL2: 30 of 30 minutes, no GPU loss, median 50.0 fps, lowest 44.1 in minute 1, memory flat at 21.1 MiB. No engine failure. The screen ran at 59 Hz. A soak records no governor steps, so it cannot show whether the 34 steps of 03a1ad198 return | Pass. It replaces the invalid soak on 89a1d6295 |
| 1 | Mac, Firefox 157.0 | The 6 pages that failed on 89a1d6295, through the device runner, on main at 55ab8d73, which holds #350 (run 20261006-033432-checks) | 6 of 6 passed. The room environment on WebGL2 passes in all 5 thread modes. Firefox on a Mac filled a pixel pack buffer late, so each step of the room's map copied old bytes or zeros into the cube. The WebGL2 generator waits for the GPU after each step's read. The WebGPU engine page with the sketch on the main thread has GPU times for 22 of 240 frames, as the timer samples 1 frame in 11. Firefox writes a frame's timestamps only when its work completes, and the timer reads them after that. The check needs GPU times for at least half the sampled frames | Pass |
| All | GitHub | The test switches' names (#354, merge commit 493b175a0, merged by the owner) | The device runner, the bench tools and the image tests accept switch names with hyphens, such as `display-check=off`. No device run is needed | Done |
| All | GitHub | The fix for the frame count's wrap (#357, merge commit 2aa1447f1) | Seven places compared frame numbers or image ids wrongly once the 32-bit frame count wraps, after about 207 days at 240 Hz. Unit tests cover the change, and it does not change what the GPU draws, so no device run is needed | Done |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | GPU time of S4 at Low with the governor off, on WebGPU: f46c0686 (A) against fdf14a28 (B), A, B, A, B, 30 seconds measured each, 5 minutes of rest between runs, charging, Limit Frame Rate on, 60 Hz. Runs: A 20261006-033711-bench and 20261006-035004-bench, B 20261006-034332-bench and 20261006-035655-bench | GPU time per frame: A 9.91 and 9.92 ms, B 10.75 and 10.73 ms. B takes 0.83 ms more, 8%. Every run drew 56 calls per frame and held 59.9 or 60.0 fps, so no run is left out | Fail: the gate commit costs 8% more GPU time on S4 at Low. The last row closes the item |
| Note | iPad Pro 11-inch, Safari 26.6.2 | S4 at Low with dynamic resolution on WebGPU, 5 minutes of warm-up and 5 measured, on fdf14a28 (run 20261006-040336-bench), to count the governor's steps | 300 of 300 seconds at 60 fps, lowest 57 fps, lowest render scale 0.75, 6 quality steps, 12.39 ms of GPU time per frame, 56 draw calls. On 03a1ad198 the same run took 34 steps, and on 5309dba5 it took 8. So the 34 steps do not recur on fdf14a28 | Recorded |
| All | GitHub | A new engine on the canvas of a destroyed one, on WebGL2 (#336, merge commit 8699fab4e) | A new engine starts on the canvas of a destroyed one on WebGL2. The restart checks wait up to 91 s for Safari to give memory back | Done |
| 1 | Mac, Safari 26.6.2 | The 2 pages of the 100,000-sprite scene that failed on 89a1d6295, on main at 8699fab4e, which holds the fix #353 (ef275814a), at a 1-minute load of 6.8 (run 20261006-044752-checks) | 2 of 2 passed, on WebGPU and in compatibility mode, with no GPU reset. With the 4 restart pages that passed with the display awake, all 6 of the gate's Safari failures pass | Pass |
| All | GitHub | Timing tests kept apart from other work in CI (#358, merge commit 9b5376cd9) | The 65 timing and allocation tests run alone in their own CI job, and the engine pauses while the pointer and ray query allocation checks sample. In its merge queue run (37419837143), all 7 shards and the tagged tests' job passed | Done |
| All | iPad Pro 11-inch, Safari 26.6.2 | The capture fix (#356, merge commit 70ddb46f0): S4's screenshot checks on WebGPU and WebGL2, at Medium with the governor off and drawing on the page's thread, on fix/capture-yield at b72cb9640 (run 20261006-053456-bench) | 2 of 2 passed, with no E1414. The same WebGPU check fails with E1414 on main at 01e0b0b1a (run 20261006-012128-bench). In hold mode a screenshot reuses the held pixels, so the GPU draws no more | Done |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | A fair GPU time comparison of S4 at Low with the governor off, on WebGPU: gr-a11, the older commit f46c0686 with the gate commit's GPU timer (A), against fdf14a28 (B), A, B, A, B, 30 seconds measured each. Runs: A 20261006-051357-bench and 20261006-052706-bench, B 20261006-052033-bench and 20261006-053336-bench | GPU time per frame: A 9.65 and 9.73 ms, B 10.57 and 10.70 ms. B takes 0.95 ms more, about 10%. Every run held 60 fps with 56 draw calls. With the same timer on both sides, the gap stays, so the older timer does not cause it | Recorded |
| All | iPad Pro 11-inch and Mac | WebGL2's speed at Medium on Apple GPUs (#360, merge commit e9734b72e) | WebGL2 reads shadow maps at their own level, and drops multisampled data that it does not need before the resolve. On the owner's iPad, S4 at Medium with WebGL2 gains about 5%, 62 to 63 ms per frame down to 59 ms. On a Mac, WebGL2 at Medium goes from about 100 to 120 fps. WebGL2 on the iPad still takes about three times WebGPU's GPU time per pixel at every preset, from a separate cause ([D-16](decisions/D-16-moving-casters-and-bias.md)) | Done |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | GPU time of S4 at Low with the governor off, on WebGPU, three builds in turns A, B, C, A, B, C, 30 seconds measured each. A: gr-a11, f46c0686 with the gate commit's GPU timer. B: gr-q3, main at 8699fab4e without #353 and with the fix for #295. C: gr-q2, main at 8699fab4e without #353 and without the fix for #295, so B less the fix. Runs: A 20261006-080126-bench and 20261006-083605-bench, B 20261006-080749-bench and 20261006-084223-bench, C 20261006-082927-bench and 20261006-084851-bench | GPU time per frame: A 9.71 and 9.71 ms, B 10.81 and 10.76 ms, C 11.35 and 11.21 ms. B takes 1.08 ms more than A, and C 1.57 ms more. So the fix for #295 saves about 0.5 ms, and about 1.08 ms of the rise remains. Every run held 60 fps with 56 draw calls. None of these builds holds #359 | Recorded |
| 3 | Mac, Chrome and Safari 26.6.2 | #353's GPU cost, fixed by #365 (merge commit 33f4a5c9f). The copies of each draw's indirect arguments happen only in Apple's WebKit, an owner exception to a hard rule (D-87). Chrome, Edge and Firefox use the shared buffer | Chrome on a Mac, S4 at Low: GPU time per frame is 3.4 to 3.7 ms with #365, against 4.7 to 5.1 ms on main without it. S2 is 0.7 to 0.8 ms, against 3.2 to 3.3 ms. A Mac drew on its own 120 Hz screen, so only the gaps count. Safari passed 14 of 14 sprite and culled pages, both 100,000-sprite pages included, with no GPU reset (run 20261006-083923-checks). Safari on the iPad still makes the copies | Done |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | The fix for the shadows that trail the cars in S4 at Low (#359, merge commit 8311f9ee2). Far shadow layers follow moving objects in every frame on every preset, so S4 at Low draws 63 calls in 5 passes in every frame, where main drew 56, and 63 in 1 frame of 4. On the cloud iPad 10th it cost about 0.1 ms of GPU time per frame (6.47 against 6.36 ms), and on the owner's iPad about 0.3 ms, a cost the owner accepted. The fix keeps no cache of still objects, by the owner's choice ([D-16](decisions/D-16-moving-casters-and-bias.md)). | Part 1 passed: the owner watched S4's soak on the fix at 21fbae72c (run 20261006-090211-soak) and said the shadows look much better. Part 3, S4 at Low on WebGPU with the governor off, against main at 8699fab4e, at 60 fps (runs 20261006-094333-bench and 20261006-095039-bench for the fix, 20261006-094706-bench for main, and 20261006-093959-bench, the invalid leg): main 11.42 ms, the fix 11.70 to 11.73 ms, with 63 draw calls against 56. The owner accepted this 0.3 ms cost. Its first A leg was invalid. The replacement pair: main 11.64 ms (run 20261006-102533-bench), the fix 11.99 ms (run 20261006-102909-bench), both at 60 fps. Part 2 passed: the fix at 21fbae72c ran 8 loads of the moving-shadow page, in plain tabs that posted to the moving-shadow report, on WebGPU and WebGL2, at Low and Medium, with the far cascade every 8th frame and every frame. Each load took 60 readings, with none missing. The largest gaps were 3.24, 4.11, 3.02 and 3.27 px, all under the 5 px limit. With the governor on, 5 minutes measured: main held 60 fps in 294 of 300 seconds with 22 quality steps (run 20261006-095716-bench), and the fix in 294 of 299 seconds with 21 steps (run 20261006-101254-bench) | Done |
| Note | GitHub | Two test time-outs on the software GPU in CI (#368, merge commit 460f5f713) | The S5 image test draws 100 knights there instead of 500, and the moving shadow tests read 24 frames there instead of 60 and run in parallel. The browser shards have new weights (D-88). No engine code changed | Done |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | Where the GPU time of S4 at Low on WebGPU goes: gpu-regress's builds in turns, 2 rounds, 30 seconds measured each, governor off, the median GPU time of each run, all at 60 fps with 56 draw calls, after a heat check at 60 fps in every second (run 20261006-144129-bench). A gr-a11: 20261006-145054-bench, 20261006-151208-bench. B gr-q3: 20261006-145347-bench, 20261006-151502-bench. D gr-d, on fdf14a28: 20261006-145650-bench, 20261006-151806-bench. E gr-e: 20261006-145956-bench, 20261006-152111-bench. F gr-f: 20261006-150301-bench, 20261006-152414-bench. G gr-g: 20261006-150605-bench, 20261006-152717-bench. H gr-h, with #353's copies: 20261006-150909-bench, 20261006-153019-bench | A, the older commit with the new timer: 9.82 ms. B, main without #353 and with the fix for #295: 10.89 ms, so +1.08 ms. B with the receiver plane of #257 off: 9.70 ms, so the plane costs 1.19 ms, more than the whole rise. That build fails the shadow image check, 0.870% against 0.2%, as a build without the plane should. Of that, the second lookup in #343's blend zone costs 0.50 ms. #350 adds 0.11 ms, within the noise. #353's copies add -0.04 ms, so they cost nothing on the iPad | Recorded |
| 1, 4 | Cloud iPhone 16, Safari 18.5, and iPad Pro 11-inch, Safari 26.6.2 | The fix for the memory that piles up in Safari on the iPhone and the iPad (#352, merge commit 55ab8d73): the engine pages that ended in E1109 before it | The cloud iPhone 16 passed 14 of 14 on 55ab8d73 (run 20261006-025258-checks). The owner's iPad passed 17 of 17 on e9734b72e, those 14 pages and 3 frame checks, with no E1109 and no Safari restart (run 20261006-153139-checks) | Done |
| 1 | GitHub's Mac, Safari 26.6.1 | Safari's memory refusal on a reused canvas in CI, fixed by #366 (merge commit 90729ce39). The test pages' own memory counts filled the room with about 37 memories, which Safari frees late. The counts stop at 10, and the restart pages start engines past the room, so they still catch leaks | The merge queue run 37488587615 passed both Safari jobs: 170 passed and 0 failed in shard 2, 160 and 0 in shard 1, with the WebGPU and compatibility mode pages skipped. No page was refused memory, and no restart page reported a fall in room. Only the kept-canvas pages note a fall, by design: from 10 to 2 over 43 starts, and from 5 to 3 over 9 | Done. The full CI run on 74d5f4956 failed Safari, then passed on its rerun. Safari's failures in CI are a known problem that comes and goes ([The gate's final pass](#the-gates-final-pass)) |
| 3 | iPad Pro 11-inch, Safari 26.6.2 | The rise in the iPad's GPU time, after the cheaper receiver plane (#371). S4 at Low on WebGPU, governor off, 30 seconds measured each, 2 rounds, all at 60 fps, and every leg passed the shadow image check. A gr-a11, the older build: 20261006-160634-bench, 20261006-162035-bench. B gr-q3: 20261006-160802-bench, 20261006-162328-bench. P gr-q3p, B with #371: 20261006-161117-bench, 20261006-162631-bench. M0 gr-m0, main at 90729ce39: 20261006-161432-bench, 20261006-162933-bench. M gr-m, M0 with #371: 20261006-161736-bench, 20261006-163236-bench | GPU time per frame, the mean of 2 rounds: A 9.68 ms, B 10.79 ms, P 10.71 ms, M0 11.20 ms, M 11.10 ms. The rewrite wins back only about 0.1 ms. Main with #371 takes 1.42 ms (15%) more than A: about 1.1 ms for #257's receiver plane, which the owner keeps, and about 0.3 ms for #359, which the owner accepted. S4 at Low still holds 60 fps, with about a third of the frame spare | Accepted by the owner's ruling ([D-83](decisions/D-83-m1-gate-rulings.md), ruling 13). Done |

### The gate's final pass

The final gate commit is 74d5f4956, main with #371. The gate's `workflows` step counts a full CI run of it, started by hand.

| Run | Commit | Result |
| --- | --- | --- |
| 37498466285, a full CI run started by hand | 74d5f4956 | Failed in Safari's first shard, twice. First attempt: `image-custom-full-shader-webgl2-low-latency`, E1302, the WebGL2 context lost. Second attempt: `same-canvas-webgl2-pipelined-abort` and `same-canvas-webgl2-low-latency-abort`, E1109 |
| 37542830381, the same run again, by the owner's ruling | 74d5f4956 | Passed: 23 jobs succeeded and 1 skipped, both Safari shards included |

By the owner's ruling ([D-83](decisions/D-83-m1-gate-rulings.md), ruling 14), the passing run closes the gate, and M1 is done. Safari's failures in CI are a known problem that comes and goes.

### The gate commit

The gate commit is fdf14a28, by the owner's ruling ([D-83](decisions/D-83-m1-gate-rulings.md)). It is the first main commit that holds #347, the refresh meter's allocation fix, and so also #335, the governor's. Firefox and Safari ran again on the later main commit that holds their fixes, and their rows name it. Only these items ran again there. Every other item keeps its result from 89a1d6295, or from 03a1ad198 for the iPad runs before T-28.

All 17 items are closed. Every item that ran again, and each browser fix that joined the gate, is in [Reruns on the gate commit fdf14a28](#reruns-on-the-gate-commit-fdf14a28). The last fix, the cheaper receiver plane (#371), is in 74d5f4956, the final gate commit.

After each run, a run file goes in [the record of tested devices](tested-devices.md).

The gate's `workflows` step counts only a full CI run of the gate commit: main's own run after the merge, or one started by hand ([D-379](decisions/D-379-one-pull-request-per-piece-of-work.md)). A newer merge cancels main's own run. So the final pass starts with a full CI run of the final main commit, started by hand with `gh workflow run ci.yml --ref main`, which no merge cancels.

### The owner's rulings on the gate

[D-67](decisions/D-67-gate-and-task-rulings.md) and [D-83](decisions/D-83-m1-gate-rulings.md) record each ruling and its reasons.

- The gate tests no Brave, because Brave draws as Chrome does.
- The phone items run on BrowserStack Automate's phones where they can, and on the S24+ where they cannot.
- The owner's iPad Pro 11-inch runs the gate's iPad items, the two 30-minute soaks and the first frame among them. Results from the cloud iPad are kept as evidence, and they do not replace a run on the owner's iPad.
- The gate commit is the first main commit that holds #347 and #335, the allocation fixes. Only the items that failed, or that gave no valid result, run again there. [The gate commit](#the-gate-commit) names them.
- T-28's cold-start target on the S24+ in Chrome on Slow 4G is 5.5 s, and the warm target is 1 s. So the gate commit's 4,532 and 4,557 ms pass.
- The fix for the shadows that trail the cars in S4 at Low is part of the gate.
- The fix for the memory that piles up in Safari on the iPhone and the iPad (#352) is part of the gate. It needs evidence on the merged main from the cloud iPhone 16 and the owner's iPad.
- The gate accepts the iPad's GPU time of S4 at Low. With #371, main takes 1.42 ms (15%) more than the older build. About 1.1 ms is the receiver plane, which the owner keeps, and about 0.3 ms is #359. S4 at Low still holds 60 fps.
- The browser fixes for memory, speed and faults that these rulings name join the gate. Its final pass runs on the main commit of the last of these fixes to merge.
- A passing rerun of the full CI run on the final main commit closes the gate. Safari's failures in CI stay a known problem that comes and goes.
