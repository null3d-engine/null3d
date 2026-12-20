# D-494: A failure of work that the sketch named reaches the page

Status: decided by the owner, who approved the API, and built. It changes what [D-449](D-449-loading-card-waits-for-settled-scene.md) does with a promise that rejects.

Summary: When work that a sketch gave `ctx.engine.settleAfter` rejects, `engine.sceneBuilt` and `engine.settled` reject with E1448, and `onSketchError` receives the work's own error once. Work that a stop or a scene swap ended stays silent. The engine's own state decides that, not a list of error codes.

## Question

`settleAfter` released its hold on a rejection as it did on a success. Both signals then resolved for a scene that missed a part. The call also marked the rejection as handled, so the browser printed nothing. What does the page hear when named work fails?

## Rule

A page that waits for the whole scene must never hear that a half-built scene is whole. A failure reaches the developer with no extra code. A stop or a swap that the page asked for reports no failure.

## Data

No measurement decides this: the fault is in what the API says. The unit tests of the sketch runner (`packages/engine/src/sketch/runner.test.ts`) cover each case below, and `tests/image/failures.spec.ts` covers them through the page's API in every thread mode.

| Case | `sceneBuilt` and `settled` | `onSketchError` and the console |
| --- | --- | --- |
| Work fails before the scene is built | Both reject with E1448 | The work's error, once |
| Work fails after the scene was built, before it settled | `settled` rejects | The work's error, once |
| Work fails after the scene settled | Both stay resolved | The work's error, once |
| Two pieces of work fail | Both reject with the first failure | Both errors |
| The work catches its own rejection | Both resolve | Nothing |
| The engine stopped | Both reject with E1420, as for every stop | Nothing |
| A swap replaced the scene | The new scene's work decides | Nothing |

## Look

The options look the same.

## Decision

- The sketch thread tells the page that named work failed, with the work's message. The page makes the E1448 error and rejects the signals that still wait.
- The failure ends the settling: neither signal resolves later, and the canvas takes neither `data-null3d-scene-built` nor `data-null3d-settled`. The hold is released, so the preset check during play can measure.
- The thread's running flag tells a stop. `destroy()` clears it before anything else, so a load that the stop cuts off finds it cleared. The scene's number tells a swap. The number moves as the old scene is freed, so work of a swapped scene whose own setup failed is silent too.
- Hold mode stops with E1408 and the work's message, before the next step of the hold, or after its last frame. It does not wait for work that still runs after the last held frame.
- A replay goes on, as it does when a frame's code throws, because a recording can hold a session with that fault. Its signals still reject. A recording is a live session, so it behaves as one.
- The demos' loading card shows the drawn scene after E1448, as after a texture stall, and the stage does not take `data-scene-ready`.

Rejected:

- Only a report to `onSketchError`, with signals that still resolve. A page then reveals a scene that misses a part, and a tool that waits for the marks records it as whole.
- Signals that wait for good after a failure. A loading screen then never ends, and the page cannot say why.
- A list of error codes for a stop, such as E1420. A download that a stop cuts off rejects with the browser's own error, and a sketch's own work with any error.
- An option on `settleAfter` for work that may fail. A `.catch()` on the promise says the same with no new API.

## Consequences

- A page that awaits `engine.settled` or `engine.sceneBuilt` with no catch gets an unhandled rejection when named work fails, and its loading screen stays. The owner accepts this. The docs' loading screen example shows the catch.
- The docs describe the failure in the pages for the engine, the sketch, loading screens, content pages, testing and debugging. The develop skill does so in its recipes, content page rules and quick reference.
