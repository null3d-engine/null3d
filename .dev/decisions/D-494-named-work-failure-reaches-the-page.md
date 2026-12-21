# D-494: A failure of work that the sketch named reaches the page

Status: decided by the owner, who approved the API, and built. It changes what [D-449](D-449-loading-card-waits-for-settled-scene.md) does with a promise that rejects, what [D-489](D-489-calibration-at-first-run.md) says of `engine.settled` then, and when a texture stall ([D-423](D-423-texture-upload-stall.md)) rejects it. The coordinator set the rules for work named after the settle and for the time of a failure, after the second and third reviews. After the fourth review, the coordinator set the rules for the check before play and for a scene that settles after a stall.

Summary: When work that a sketch gave `ctx.engine.settleAfter` before the scene settled rejects, `engine.sceneBuilt` and `engine.settled` reject with E1448, and `onSketchError` receives the work's own error once. Every signal but `engine.settled` fails at once, for this failure and for a texture stall. Only a preset check or a calibration that measures holds the rejection of `engine.settled` until it ends. Work that rejects after `destroy()` began, or after a swap replaced its scene, stays silent.

## Question

`settleAfter` released its hold on a rejection as it did on a success. Both signals then resolved for a scene that missed a part. The call also marked the rejection as handled, so the browser printed nothing. What does the page hear when named work fails?

## Rule

A page that waits for the whole scene must never hear that a half-built scene is whole. A failure reaches the developer with no extra code. A stop or a swap that the page asked for reports no failure.

## Data

No measurement decides this: the fault is in what the API says. The unit tests of the sketch runner (`packages/engine/src/sketch/runner.test.ts`) cover each case below. The test `tests/image/memory-limit.spec.ts` covers a texture stall through the page's API, while the check waits for the scene.

The test `tests/image/failures.spec.ts` covers five cases through the page's API, in every thread mode:

- work that fails before the scene is built, while the preset check during play waits for the scene;
- work that fails after the scene was built, while the check measures. The page names the work once the metrics header records that the check began to measure, so the test waits for no fixed time;
- work that fails in the setup of a start with the check before play;
- a `destroy()` while named work runs;
- work that fails in the setup while the page's `onSketchError` handler throws.

| Case | `sceneBuilt` and `settled` | `onSketchError` and the console |
| --- | --- | --- |
| Work fails before the scene is built | Both reject with E1448 | The work's error, once |
| Work fails after the scene was built, before it settled | `settled` rejects | The work's error, once |
| Work fails after the scene settled | Both stay resolved, and a later calibration measures the scene | The work's error, once |
| Two pieces of work fail | Both reject with the first failure | Both errors |
| The work catches its own rejection | Both resolve | Nothing |
| Work fails during the setup, which then ends without an error | Both reject when the setup ends. The check during play that starts then ends at once, with no result | The work's error, once, when the setup ends |
| Work fails during the setup, with the preset check before play | Both reject when the setup ends. The check draws its first frame, then ends with no result, so that frame is on the screen before `createEngine` resolves | The work's error, once, when the setup ends |
| Work fails while the preset check before play measures | Both reject when the setup ends, after the check. The check keeps its result | The work's error, once, when the setup ends |
| Work fails while a calibration that the setup awaits measures | Both reject when the setup ends. A calibration that has not switched the preset ends at its next frame with no result. It stores nothing, so the next start calibrates again. One that has already switched the preset goes on to its end and stores its result, as with no failure | The work's error, once, when the setup ends |
| The setup fails, for example because it awaits the work | The start's or the swap's own failure | Only the setup's failure, through `createEngine` or `swapScene` |
| Work fails while the preset check during play or a calibration measures | `sceneBuilt` rejects at once, and `settled` when the check or the calibration ends | The work's error, once, at the failure |
| Work fails while the check or a calibration waits for the scene to settle | Both reject at once. The check or the calibration stops, with no result | The work's error, once, at the failure |
| A texture stall while the preset check or a calibration measures | `texturesResident`, the group waits and `sceneBuilt` reject with E1109 at once, and `settled` when it ends | The frames' E1109, and the stall's error in the console, at once |
| A texture stall while the check or a calibration waits for the scene to settle | Each signal rejects at once. The check or the calibration stops, with no result | The same |
| The scene settles after a texture stall, once memory frees | The signals stay rejected. The canvas takes the readiness marks that it lacks, and a later calibration measures the scene | The stall's errors alone |
| A value with no text: an object with no prototype, a revoked proxy, or a value whose text or message throws | Both reject, and the message says that the value has no text | The same words |
| An Error whose message is not a string | Both reject with the text of that message | The same text |
| `destroy()` began | Signals that still wait reject with the stop's error | Nothing, for named work and for a texture stall |
| The GPU is lost for good (E1302) | `onFailure` hears E1302 first. Signals that still wait reject with E1302, and so does a `settled` that a measuring check held after E1448. A signal that already failed with E1448 stays so | Work that fails later, until `destroy()`, still reaches `onSketchError` and the console |
| A swap replaced the scene | The new scene's work decides | Nothing |

## Look

The options look the same.

## Decision

- The sketch thread tells the page that named work failed, with the work's message. An engine error is quoted by its code and detail, without its fix and docs link, so E1448's message holds one link. The page makes the E1448 error and rejects the signals that still wait.
- The failure ends the settling: neither signal resolves later, and the canvas takes neither `data-null3d-scene-built` nor `data-null3d-settled`. The hold is released, so no wait for the scene hangs on the work.
- Work named after the scene settled holds nothing, as before. Its failure reaches `onSketchError` alone, and the scene that settled stays whole for the calibration: a later `quality.calibrate()` measures it to its end.
- A failure during a setup waits until the setup ends. A setup that ends without an error reports it then. A setup that awaits the work fails with it, and `createEngine` or `swapScene` reports that failure alone, so the developer sees the error once. The failure is dropped with the scene.
- The calibration of a first run ([D-489](D-489-calibration-at-first-run.md)) measures no scene that misses a part. A record of the first failure of work named before the settling ended serves the calibration, hold mode and the signals. A list of the failures that the page has not heard of serves `onSketchError`. The scene's freeing clears both.
- A calibration that waits for the scene ends without a result at the failure, so `engine.presetChecked` resolves.
- Each signal but `engine.settled` fails at once: `engine.sceneBuilt` for named work, and `engine.texturesResident`, the page's group waits and `engine.sceneBuilt` for a texture stall. None of them waits for the preset check on a success, so a delay would protect no loading screen. The page's `onSketchError` hears of named work's failure at once, and the frames' own failure for memory reaches it at once too.
- `engine.settled` fails once no preset check or calibration measures, for named work and for a texture stall alike. Each holds `engine.settled` on a success. Thus, a loading screen that leaves at the failure does not show a preset change.
- A scene whose settling failed never settles for the page: `engine.settled` fails, and stays failed. So a preset check or a calibration that still waits for the scene stops at the failure, with no result, and `engine.settled` fails at once.
- After a texture stall, the engine can still find the scene settled, once memory frees and the uploads finish. Its record of the failed settling ends then, so a calibration that the game starts later measures the whole scene. The page's signals stay rejected. Named work that fails leaves the scene without a part, so the engine never finds it settled, and its record lasts until a swap.
- The canvas then takes the readiness marks that it lacks, though the page's signals stay rejected. So the testing guide tells a timing tool to read the signals too, not only the marks.
- The calibration that waits for the scene before it starts ends at once too. The check during play that starts on a scene whose named work failed in the setup ends before it draws a frame.
- The check before play on such a scene draws its warm-up frame and the frame after it, then ends with no result. Thus, the first frame is on the screen before `createEngine` resolves, as the engine page says. Before play, the check waits only for the first maps, so work that fails while it measures leaves its result.
- The sketch thread tells the page of each failure at once, and with one more report, `settledFailed`, that `engine.settled` fails. The page rejects that signal with the first failure that it heard.
- A calibration that measures and has not switched the preset ends at its next frame, before play and during play. One that has switched goes on to its end.
- The text of a rejection value never throws, and the hold is released before the text is made. So the failure always reports, and no wait hangs on it.
- A value with no text gives the words "a value that has no text". Such a value is an object with no prototype, a revoked proxy, or a value whose text or message throws. An Error whose message is not a string gives the text of that message.
- An engine error keeps the detail that it was made with, so the quote needs no table of fixes. The detail is a field under a registered symbol that is not enumerable: a printed error and a copy of an error leave it out. One shared descriptor defines each such field, and the error makes no other object for it. An error that carries its own fix is quoted without it too.
- The detail's field stays writable and configurable, so a second write, as from a subclass, replaces it and never throws.
- An error that the page rebuilds from another thread's whole message keeps that thread's fix in its detail. No named work receives such an error. The page rebuilds only its own replies, and the sketch thread makes its loads' errors from a code and a detail.
- A page's `onSketchError` handler that throws reaches the console, as a stop handler does. The other handlers, the start and the swap go on.
- The thread's running flag tells a stop. The stop clears it at its start, so a load that the stop cuts off finds it cleared. A texture stall that a frame finds after that reports nothing. The page also hears nothing of a failure of `engine.settled` that waited for a check that the stop ended.
- A failure that ends the frames, such as E1404, does not clear the running flag before `destroy()`. Named work that fails in that time still reaches `onSketchError`.
- The scene's number tells a swap. The number moves as the old scene is freed, so work of a swapped scene whose setup failed for another reason is silent too.
- Hold mode stops with E1408 and the work's message at the first wait after the failure. The steps run with no wait, so a rejection reaches the engine only at a wait. That is before the first step, at the first frame that the thread that draws draws, or after the last frame.
- That first drawn frame is the held frame, or the step before it with the motion debug view. Hold mode does not wait for work that still runs after the last held frame.
- E1408 names the time and frame where hold mode stopped. That is 0 seconds for a failure in the setup, and the time of that first drawn frame for a failure in a step. For a hold of 2 seconds, that is 2 seconds and frame 120, or 1.983 seconds and frame 119 with the motion debug view. The engine cannot know the step in which the work failed.
- A replay goes on, as it does when a frame's code throws, because a recording can hold a session with that fault. Its signals still reject. A recording is a live session, so it behaves as one.
- The demos' loading card shows the drawn scene after E1448, as after a texture stall, and the stage does not take `data-scene-ready`.

Rejected:

- Only a report to `onSketchError`, with signals that still resolve. A page then reveals a scene that misses a part, and a tool that waits for the marks records it as whole.
- A development warning that a first run does not calibrate, beside the error. The console and `onSketchError` already show the error, and E1448's page says that no calibration runs.
- A calibration that the failure ends at once, back at the preset it started from. A trial preset can be on screen then, and the way back needs its own switch. The calibration that has not switched yet ends, as before.
- An `engine.settled` that fails at once while a preset check or a calibration measures, as a texture stall did. A loading screen that waits for that signal then leaves, and the player sees the presets change.
- Every signal held until no check or calibration runs, as the second round of the change built it. The signals `engine.texturesResident`, `engine.resident` and `engine.sceneBuilt` never wait for the check on a success, so the hold protected no loading screen. A texture stall during the default check then reached them about 27 seconds late. The review found the stall at about 10 seconds, and the page heard of it 37 seconds after the check's start.
- A check that waits out its limit of 30 seconds for a scene whose settling failed, and then measures it. The result would describe a scene without a part, or frames that fail for memory, and `engine.settled` would reject that much later.
- A record of work named after the scene settled. Such work holds nothing, so its failure says nothing of the scene that settled, and it would stop every later calibration of the start.
- A record of a stall that only a swap ends. A scene that settles after the stall then refuses every later calibration of the start, which the engine measured before this change.
- A check before play that ends before its first frame. `createEngine` then resolves before the first frame is on the screen, against the engine page.
- An error detail as a plain field. It costs no object, but each printed engine error and each copy of one then repeats the detail beside the code. A descriptor object for each error costs one more object during a stall, when each failing frame makes an error.
- A wait after each step of a hold, so that the engine hears of a failure in its step. It changes when the sketch's own promise code runs during a hold, so held pictures change. A load that fails still reports only when the hold waits.
- Signals that wait for good after a failure. A loading screen then never ends, and the page cannot say why.
- A list of error codes for a stop, such as E1420. A download that a stop cuts off rejects with the browser's own error, and a sketch's own work with any error.
- An option on `settleAfter` for work that may fail. A `.catch()` on the promise says the same with no new API.

## Consequences

- A page that awaits `engine.settled` or `engine.sceneBuilt` with no catch gets an unhandled rejection when named work fails, and its loading screen stays. The owner accepts this. The docs' loading screen example shows the catch.
- The docs describe the failure in the pages for the engine, the sketch, loading screens, content pages, testing and debugging. The develop skill does so in its recipes, content page rules and quick reference.
- The earlier unit tests of the texture stall now run with the engine running, as after a page started it. Thus, the stop check applies to them. They run no preset check, so each signal fails at once there.
- Unit tests cover a stall and named work during the check during play and during a calibration. Each case runs while the check or the calibration waits for the scene, and while it measures. A unit test also stops the engine while the check measures. The browser tests read when the page's signals and the check end after the failure.
- Unit tests also cover a calibration after a scene settled from a stall. They cover the check before play too, with work that fails in the setup and while it measures. A calibration that the setup awaits is covered with work that fails while it measures.
- The error tests read that a printed error and a copy of an error leave the detail out. They also read that a second write of the detail replaces it without an error.
