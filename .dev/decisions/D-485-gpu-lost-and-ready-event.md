# D-485: A game hears when its GPU is lost and when it draws again

Status: decided by the owner, and built: `engine.onGpuChange` on the page and `ctx.engine.onGpuChange` in the sketch, the rule for losses that do not end, and the reason at E1302. Pending: the runs on phones that the last section lists. Task: none.

Summary: One call with two states, `lost` and `ready`, has the same name on the page and in the sketch. `lost` comes at every loss, also at the one that ends the engine. `ready` comes when the GPU has finished the first frame after the loss, because a new device can exist for half a minute before it draws. A GPU that is gone for good keeps its one report, `onFailure` with E1302 and then `onStop`. The error says whether the scene is too heavy for the device, with the figures that the engine measured there.

## Question

The engine recovers from a lost GPU by itself ([D-58](D-58-failure-handling.md)), and only a console warning said so. What does a game hear between the loss and the next picture, on which thread, and when the GPU never comes back?

## Rule

- The owner's ruling: a game is told when its GPU is lost and when it is back, in the browser and in the app, in page code and in sketches.
- The event extends the recovery that exists. No failure is reported in two ways.
- What a game does in its handler, an error included, never stops the recovery.

## Data

| Step of one forced loss | Time after the loss |
| --- | --- |
| The new device exists | 0.2 s |
| The first picture on the new device | about 34 s |

How the data was produced: one run of Creek in the native app from the branch `feat/native-android`, on a cloud Galaxy M32 with Android 11, with the device destroyed in the host and times from the app's log. The app still held a fault in its log of worker messages, which slowed its loads, so the second figure is no measure of the repaired app. The order of the two steps is what this decision uses.

## Look

Both moments for `ready` draw the same frames. With `ready` at the new device's start, a game takes its panel away while the canvas still stands still. With `ready` at the first finished frame, the panel goes when the picture moves, which looks better.

## Decision

- One call with a state, as `quality.onChange` is one call. Rejected: two calls, one for each state. A game pairs the two in any case.
- The thread that draws tells the page. The page tells its own handlers and the thread that runs the sketch. The handlers run outside the frames, because no frame runs while the GPU is away.
- `lost` comes before the engine gives the old device back and before it counts the loss. Giving it back can hold the thread up for many seconds in the native app, while the GPU library still builds pipelines. So a game can save even at the loss that ends the engine.
- `ready` comes when the GPU has finished the first frame on the new device. A renderer that is lost again before that says nothing, and the handlers hear no second `lost`.
- A handler that is added while the GPU is away hears `lost` soon after the call, so a script that loads late misses nothing.
- There is no third state for a GPU that is gone for good. Rejected: a state `failed`, since the page would then hear one end twice. The sketch does not hear the end. The guide says so, and shows a page that tells the sketch.
- A handler that throws is reported, to the console on the page and through `onSketchError` in the sketch. The other handlers and the recovery go on.
- Hold mode, the back/forward cache and `destroy()` call no handler. In hold mode a loss is a failure at once.

## When the losses do not end

Before this decision, the engine gave up at the third loss within 60 seconds. The time between two losses counted in full, also while the engine built its GPU objects again and drew nothing. A slow GPU that hung at each new start then stayed outside the limit without end.

Creek in the native app on a cloud Galaxy Tab A9+ (Android 14, Adreno GPU), from the app's start, in seconds:

| Run | First, second and third loss | Time between the later losses | Losses in all |
| --- | --- | --- | --- |
| Low, newer app | 23.5, 38.7, 86.2 | 31 to 35 | 15 in 484 s |
| Auto (Medium), newer app | 24.6, 41.8, 89.1 | 32 to 62 | 9 in 483 s |
| Low, older app | 29.8, 51.3, 112.5 | 43 to 45 | 6 |
| Auto (Medium), older app | 49.3, 85.9 | none | 2 |

- The driver refused the work of a frame with "Resource deadlock would occur" at each of the 32 losses. The screen stayed black.
- In each of the four runs, the engine called its first frame finished after the driver had refused its work. `onSubmittedWorkDone` resolves for a lost device too. The page then took the loading screen away, and the picture was black. So `ready` cannot use that report.
- A cloud Oppo A96 (Android 11, Adreno 610) did the same with Creek at Low and a smaller picture: six losses in 238 s, 47 to 48 s apart. The engine never gave up, and no finished scene came in five minutes.
- A single loss looks different. In seven runs on a cloud Galaxy M32, the GPU was lost once, at a turn or under load. No second loss came in the 208 to 686 seconds that each log goes on. Four of these runs count the frames shown, and the new device showed 870 to 1,098 of them.

The rule sorts a loss by what the lost device had done. A picture is finished when the GPU has drawn a whole frame and the device is alive after it. The lowest level is the one of [D-382](D-382-lowest-quality-tier.md): a third of the width and height, no bloom, small reflections. "Long work" means that the GPU had a frame for 1,000 ms or longer without a proof that it finished it.

| What the lost device had done | Next step |
| --- | --- |
| 1. It had finished a frame. Then it was lost while the page or the app was hidden, or after the return but before it finished a frame there | A new start at the same level. The loss does not count |
| 2. Its pictures held for a minute or longer | The count starts at zero, and a new start at the same level follows |
| 3. It finished pictures, for less than a minute | First and second loss: the lowest level. Third loss: the end |
| 4. It got a frame and never finished one | A new start at the lowest level. When the lost device was itself such a new start, or at the third loss: the end |
| 5. It was lost before it got a frame | A new start at the lowest level, at most two in a row. Third loss: the end |
| 6. Any of rows 2 to 5, and it is the third loss within ten minutes | The lowest level, where the row above gives the same level |
| 7. It had started at the lowest level, and was lost behind long work. This is at least the third loss, each within ten minutes of the one before | The end, also after a minute of pictures |
| 8. No new device starts | The end |

- Row 3 takes the lowest level at the first loss. A phone that loses its GPU in its first minute does the same again at the same level, and each try costs about 30 seconds of black.
- Row 7 needs long work, so a fast computer that loses its GPU every few minutes for another reason plays on. Without the row, a scene that is too heavy would go on for ever in parts of a minute.
- The minute counts from `ready` to the loss, so time without a picture does not count. The losses of rows 3 to 5 share one count, so the engine never makes more than two new starts in a row.
- After a loss while the page or the app is hidden, the engine makes the new device when the player is back. So these losses cannot repeat unseen. A stop of the engine, or a move of the page into the back/forward cache, ends that wait at once.
- The news of a loss can arrive after the next frame was sent. So the engine learns once after each return whether a frame was finished, not only once for each device.
- A device that never finished a frame gets no such pardon, also when the player leaves meanwhile. Otherwise a tablet with a black screen, which the player leaves and opens again, would hang at the same level each time.
- A frame that the GPU never finished speaks against the scene at that level. A device that is lost before it got a frame does not: a driver update or another tab can do that.
- Row 6 is for a GPU that hangs after each 70 seconds. It would start at the same level for ever.
- After a loss has caused the lowest level, the governor may raise the level again, once. Its own use of the lowest level, for slow frames, stays as it is. It raises the level only after five seconds of frames with room, so a fast computer is back at its level soon. When the GPU is lost within a minute after that, the lowest level stays until the page or the app starts again. Such a loss ends nothing through row 7, because the device no longer drew at the lowest level.
- The engine may go below a preset that the player or the game fixed, and also where the sketch sets `lowestTier: false`: that option is about speed, and here the other way is the end of the game. The engine says so in the log, and `quality.onChange` tells the sketch. It stores nothing: the player's choice stays. The test switch `?tier=off` still keeps the level away.
- The end is reported as today: `onFailure` with E1302, then `onStop`. The message says how often the GPU was lost and whether the lowest level was tried. There is no third state of the event, as the owner decided.

### The error says why

E1302 has one more field, `error.gpu`, also when the loss ends the start.

| Field | Meaning |
| --- | --- |
| `cause` | `too-heavy` or `lost` |
| `losses` | The lost GPUs of this start, also those that row 1 does not count |
| `milliseconds` | The longest time that the GPU had a frame without a proof that it finished it, at the last loss |
| `preset`, `renderScale` | What the engine drew with at the last loss |

- `too-heavy` needs two things, whatever row ended the engine: the lost device had started at the lowest level because of a loss, and `milliseconds` is 1,000 or more. So it comes from measuring on this device, never from a list of names. Everything else is `lost`: a first loss without a new device, losses before any frame, a player who was away, and hold mode.
- The time runs on the processor's clock, because a lost GPU never gives back its own times. It holds the frame's wait behind the one before it, so the frame itself took at most that long.
- The queue reports a frame as finished also when the device was lost with it. So a report counts only when the GPU took a later frame and lived for a second after that. WebGL2 tells nothing between two checks of its fences, so there an unfinished frame counts up to the last check.
- Frames from before the player's latest return do not count. A phone that slept makes them minutes old.
- No field names a limit. The losses that we timed on phones with an Adreno GPU came 2.0 to 2.5 seconds after the GPU had got the work, and a Mali phone drew such frames without a loss. A limit of one second keeps away from the frames of a device that draws slowly and well.
- The game says at `too-heavy` that this device cannot draw the scene, and offers a smaller scene or a way out. It must not start again by itself.
- Rejected: an event of its own for a scene that is too heavy. At the end of the engine it would say the same thing a second time. A warning before any loss would need its own proof that it stays away from fast devices, and a driver that takes the GPU away after the first long frame leaves no time for it.
- A device can also live at the lowest level and draw one picture a second. The engine does not know what rate a game needs, so it reports nothing. The guide shows how a sketch counts its own frames after a loss.

Chrome has a limit of its own. By its source, it allows one loss for each site in two minutes. After the second, it refuses a new device to the site until that time is over. So the second new start often cannot happen there. The engine then ends with the same report, and with `too-heavy` when the second loss met its two conditions. The guide says that a new try within two minutes fails. This is read from Chromium's source and not tried yet.

How the engine knows that a picture is finished: directly behind the frame, the engine gives the GPU a copy of one known value, which is not zero, and reads it back. The GPU takes its commands in their order, so the value comes back only when the frame is done. On WebGPU, the read fails on a lost device. On WebGL2, a read on a lost context gives no error and leaves zeros, so the value tells. The loss itself also ends the wait, because the native app gives no answer for a read that failed. `ready` and the end of the first frame both wait for this. It runs once for each device and once after each return of the player, never for each frame. The first finished frame can be nearly empty, because draws wait for their pipelines. A hang in the next frame then counts as "pictures for less than a minute", which costs one start more and does no harm.

What this means for the tablet: its driver refused a frame that it had got at each loss. So the second start, 24 to 49 seconds after the app's start, would begin at the lowest level. If that one finishes no frame, the game ends at the second loss, 39 to 86 seconds after its start. A smaller picture does help there. At Low with half the width and height, the app drew without a loss in two runs of about two minutes, and with a quarter in one run of 96 seconds. But it showed only 0.6 pictures a second at half size and 1.4 at a quarter. So the rule can save the start, and the scene is still too heavy to play on this tablet. The one run at the lowest level lost the GPU six times in 240 seconds, although that level draws less than half size does. The reason is open. On the web, the same tablet model lost its GPU at Low, and drew 1.6 frames a second with cuts like those of the lowest level (D-382).

Options rejected:

- One new start instead of two in every case. A browser can lose a GPU twice in a row for a passing reason, and the engine recovers from that today.
- A start one preset lower at each loss. Each try costs about 30 seconds of black on the tablet, and five levels would take minutes.
- The lowest level until the next start of the page, in every case. A fast computer that loses its GPU once in its first second would stay at a third of its size.
- A longer window of the same kind. The losses came up to 62 seconds apart, so three losses in a row took up to 124 seconds. A slower phone would pass any fixed window.

What is proved, and what is not:

- Unit tests in `loss-rule.test.ts` go through each row, with the tablet's times, a computer that loses its GPU every three minutes, and a level that the governor had raised. `recovery.test.ts` checks the reason: each of the two conditions left out in turn, a device that the browser refuses after the second loss, and a phone that slept during its first frame. `completion.test.ts` checks the time.
- `tests/image/gpu-loss.spec.ts` checks the end and its reason in a browser where no new device starts.
- Still to measure: the memory at each of 15 forced losses, in Chrome and on a phone. By reading, each recovery stops the old loop and destroys the old device before it makes the next one.
- Still to measure: the cost of the read at a normal start, in milliseconds, on a Mac with an Apple GPU and on one phone.
- Still to measure: a scene that is too heavy on three phones with an Adreno 610 or 619. Each of five starts has to end with `too-heavy` after at most three losses, or draw for ten minutes at the lowest level. And `too-heavy` must never come on a fast phone, for a light scene, or after losses in the background.

## Consequences

- `GpuWatch` in `packages/engine/src/shared/gpu-state.ts` keeps the state on each thread. `Drawing` in `packages/engine/src/render/recovery.ts` reports the changes.
- `LossRule` in `packages/engine/src/render/loss-rule.ts` holds the table. `GpuLoss` in `gpu-state.ts` is the type of `error.gpu`.
- `recovery.test.ts` and `gpu-state.test.ts` check the order, the late handler, and handlers that throw or remove themselves. `tests/image/gpu-loss.spec.ts` checks what the page and the sketch hear in every thread mode, on WebGPU and WebGL2.
- [Loading screens](../../docs/guides/loading-screens.md#when-the-gpu-goes-away) tells a game what to do at each state.
