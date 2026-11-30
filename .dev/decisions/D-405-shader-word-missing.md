# D-405: A missing shader word skips its pipeline or pass

Status: decided and built. A production build whose shader list lacks a word skips the pipeline or pass that asks for it, and publishes the word. A shader file that fails to load warns once and is skipped the same way. `bunx @null3d/cli shaders verify` fails on the word before the build ships. Task: none.

Summary: A narrowed build that met a word its list lacked stopped the render worker, and the page lost its scene. The engine now reports the word once and skips the pipeline or pass that asks for it, so the rest of the scene draws. The new `shaders verify` command drives a production build on both GPU paths and fails on a missing word.

## Question

A narrowed shader set copies only the builds of the words that a recording reached. A word that the recording missed is absent from the build. The engine then built a pipeline whose variant the set lacks. The pipeline build threw during the frame, the render worker stopped, and the page fell back to its static form.

The word reached the scene about forty seconds after load, when an idle camera brought a mesh into a level of detail's fading band. A short recording never reached that state. The error named the word, but only at run time, and the whole scene was already gone.

How does a missed word fail safely, and how does a project find it before the build ships?

## Rule

- A pipeline whose variant the loaded shader set lacks draws nothing. A mesh pipeline's objects are absent, and every other object in the frame draws. This holds for a mesh pipeline and a full-screen pass, on WebGPU and on WebGL2.
- A later pass that reads a skipped pass's target draws from a blank target. The frame can lose that part of the scene. The engine keeps drawing and warns.
- An engine pass whose shader the loaded set lacks does nothing. The frame goes on without it. The passes are the mip level, skinning, culling, occlusion culling, cluster, depth pyramid, feature rows, exposure histogram, light depth and light clustering.
- A shader file that fails to load leaves its pipeline or pass without a shader. The engine warns once and draws without it. A pipeline that waited for the file is dropped, so the first frame and every later frame go on.
- The engine publishes each missing word on `window.__null3dMissingWords`, once per word. It logs one warning too. A production build keeps the report, because a narrowed production build is where it matters.
- A joined effect whose pipeline cannot build falls back to one pass for each effect, as it does after a build failure.
- `bunx @null3d/cli shaders verify` builds the project for production with its list and serves the build. It drives each page on both GPU paths, and fails when a page reports a missing word.
- The check also fails when a page does not load, does not start the engine or draw its first frame, or fails under `--click` or `--steps`. A browser without the forced GPU path skips that page and path. The check asks the page for a WebGPU adapter or a WebGL2 context, and E1301 in the page's errors skips the path too. A run that skips every page and path fails.
- A recording streams the drawing thread's growing word set to the page, and the recorder stops a live page after a quiet window. A fixed time is a sample; a set that stopped growing is evidence.
- The start shader module, a custom material's E1424 build set, a driver or validation refusal, and a download that never settles stay fatal. Each is a different fault from a missing or failed shader file.

## Data

The incident's word was `0x00080124`, in the level of detail and car-paint family. The site's list grew from 93 words to 99 after a longer recording, which reached the states that the first run missed.

A mesh pipeline's missing variant is the common case. A material, a mesh or a level of detail that the recording did not reach asks for it. A full-screen pass's missing variant is rare. An engine pass's missing shader is rarer still: a pass draws only in a state that the scene reaches, and a recording reaches it.

## Look

A complete list draws the same pixels as before. A list with a missing mesh word draws every other object, and the affected objects are absent. A missing full-screen word draws no frame from that pass. A later pass that reads its target draws from a blank target, so that part of the scene can be lost. A missing engine pass draws the frame without its effect.

A shader file that fails to load leaves the same gaps, with one warning that names the pipeline or pass and the failed download.

## Decision

The engine catches a missing variant at the pipeline build, where it knows the template. A template that draws meshes or a full-screen pass becomes a pipeline whose draws skip, as a pipeline that the driver refused twice does. Both backends report the word through a page sink.

An engine pass throws a typed error when the loaded set lacks its shader. The backend catches that error where it builds the pass, warns once, and leaves the pass's draws or dispatches with nothing. The frame, and the wait for its first pipelines, continue.

A module that fails to download throws its own error type, with the reason. The same backend sites catch it, warn once, and skip the pipeline or pass that needed it. A pipeline parked on the failed module leaves the parked list, so no frame waits for it again.

The page publishes the words on a global array, so a tool reads the same report in a release build without a console. A development build also logs the word once, with the command that records it.

`shaders verify` reuses the command-line tool's production build server, its browser and its page-driving options. It reads the published words after the page's states are driven. It also reads a page error that names a word.

The check waits for the engine that the `?bench` switch publishes once its start is done. It then waits for the first frame, and only then drives the states. A page whose engine starts on a click is pressed first, because it starts nothing until the press.

The word list cannot stand in for the start: the engine publishes it as its start begins, before it picks the GPU path. A start that fails leaves an empty list, which reads as a page with no missing word. A wait on the list also skips the first frame of a slow start, so the words are read before the scene builds its pipelines.

A page that the check cannot load, start or drive fails the check. A check that passes without reading the words passes a broken build, a wrong `--live` path or a broken `--steps` module in CI. Only a missing path skips: no build can fix a device that lacks it, and the other path still checks the page. A run that skipped every page and path judged nothing, so it fails too.

The check asks the browser for the path itself, because the engine's E1301 may never reach it. A loading screen catches a failed start and shows it on the page, and the engine logs nothing for a failed start. Such a page would fail when its time ran out, where it should be skipped.

Only an uncaught error with one of the engine's codes ends the wait for the start early. A script that is not the engine can throw while the engine still starts. A wait that ended on any error would then fail that page or pass it, by the timing of the poll. Other errors wait for the engine, and the timeout's line quotes them.

A build that ships one GPU path fails on the other with E1308. That is the build's choice, and `--gpu` names the path that it ships. A `--base` build must read the address switches through the Vite plugin's `urlSwitches` option, and `urlSwitches: false` turns them off in the check's own build too. Without them, a build publishes no engine for the check, and it ignores `?gpu=`.

A recorder's live page now streams its words as the drawing thread finds them. It stops after `--settle-ms` with no new word, within `--max-ms`. `--steps` gives a project's own Playwright steps a first-class path. An action-gated state then needs no `--extra` word by hand. `--scroll-dwell` rests each scroll step for a state that arrives with time.

Options rejected:

- **Keep the fatal error, and recover the page.** A page-level recovery would need a way to replace the missing objects, which the engine cannot do without the shader. It would also hide the fault from a check.
- **Fail the whole build when a word is absent.** The build cannot know which states a page reaches. The check drives the states instead.
- **Report every page that fails as skipped.** A run whose pages all fail to load or start then passes, which is the fault that the check exists to catch.
- **Pick the words by hand with `--extra`.** That path stays for a state that no page reaches, but a project's own steps reach an action-gated state without it.

## Consequences

- `packages/engine/src/gpu/variants.ts` carries the missing-variant error, the missing-pass error, the page sinks and the live recording sink.
- `packages/engine/src/gpu/device-shaders.ts` carries the failed-load error and its reason.
- The WebGPU backend skips a pipeline of any template, and an engine pass whose shader is missing or failed to load. The WebGL2 backend uses a refused program for the same rule, and skips a mip or copy pass whose shader is missing.
- `packages/engine/src/page/engine.ts` publishes `window.__null3dMissingWords`, warns once per word, and warns once for each failed shader download.
- `packages/cli/src/shader-verify.js` holds the check, and `packages/cli/src/shader-record.js` holds the stable-set wait and the steps module.
- `guides/assets-pipeline`, `cli/null3d` and `guides/deterministic-simulation` describe the check and the recording options.
