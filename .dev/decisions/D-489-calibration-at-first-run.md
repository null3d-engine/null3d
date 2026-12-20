# D-489: A game calibrates its quality preset once, at its first run

Status: decided by the owner, and built for the engine on the web. An app takes it as its default on phones and tablets with the native host, whose store it needs. `presetCheck: 'first-run'` and `?preset-check=first-run` turn it on. The web keeps the check during play ([D-386](D-386-preset-check-during-play.md)) as its default. Not yet measured on phones: the calibration's own times, which [Times to confirm on phones](#times-to-confirm-on-phones) lists.

Summary: At a game's first run on a device, once its scene stands whole, a calibration of 10 seconds at most goes up from the device's preset while each preset holds the target, to High at most. The last preset that held is the result. The browser keeps it for good under the game's name, and the player's own pick replaces it. Every setting of a preset now follows a change of the preset, apart from GPU occlusion, so a trial draws what a start at that preset draws.

## Question

A phone starts at Low and a tablet at Medium, whatever its GPU can do, and no check goes up from there. The preset check lowers a preset, and [D-472](D-472-preset-check-trials-and-shadows.md) tries a heavier one only on a desktop at High. How does a strong phone get the preset that it can draw, without a change of the picture during play?

## Rule

The owner's rules:

1. The calibration runs when a game runs for the first time on a device, takes 10 seconds at most, and is visible to the player. It begins only when the scene is loaded.
2. Its result is the preset to start with. After it the preset is the player's: the player can change it in the game's settings, and the engine never overrules that pick.
3. It leaves no margin for heat. The frame-budget governor lowers the quality during play when the device gets hot.
4. One calibration, at the first run. A later start uses the stored result, and calibrates only when there is none. Play loads no heavier preset for a later start.

The design:

5. It starts at the device's preset and goes up one at a time, to High, or to the ceiling of the GPU path below it. It never tries Ultra. A preset that misses is measured once more while time is left. The second miss ends it, and the last preset that held comes back. A miss at the device's own preset goes down one step, under D-472's rule of a 10% gain.
6. A preset holds at 90% of the target, from the lower of the presented and the completed rates ([D-415](D-415-preset-check-thresholds.md)). A screen that caps the frame rate caps the target too, so reaching the cap holds. Nothing depends on the GPU's own time, which not every device reports.
7. The 10 seconds, the card and the crash note start when the scene has settled: nothing loads, uploads or builds for 0.3 s. Shader builds of a heavier preset and switches count, and time in the background does not. A preset gets a trial only while its shortest measurement still fits.
8. The result has no end date and needs no second start, unlike the check's lowering ([D-471](D-471-confirm-a-lowered-preset-check.md)). The 4 GB rule still caps the calibration, and crashed starts still lower the result. Two crashes at the stored preset within seven days store the preset below it, and rule 14 says what sets that counter back. A player's pick always stays stored. The one start right after a crash runs a level below it, and the next good start runs the pick again. The crash note covers the start and the first 5 s of play, and the play note of rule 14 the rest.
9. Before each switch the page stores the preset that held. When the tab dies during a trial, the next start takes that preset as the result and never tries the heavier one. Only a tab that dies while the page shows counts: the crash note leaves the storage while the page is hidden, for every start, because a phone often ends a hidden page with no `pagehide` event. A browser that crashes as a whole may lose that note. So the store also counts the calibrations that began and never ended while the page showed, and after three the game calibrates no more. A start that finds no crash forgets the rounds of a calibration that the player left, at once. A later crash, such as one while the scene loads, is then not taken for a trial's.
    - Some browsers give no sure sign of a normal close (rule 14). There, a player who closes the tab during a trial can look like a crash, and the player must not lose a preset for good by that. So the first trial that vanishes stores no result: the next start runs the preset that held, and does not calibrate. The clean start after it calibrates once more. A second trial that vanishes makes the preset that held the result, until the player picks another.
    - The limit is one repeat, because the sign can be a real crash. A preset that does crash the tab is then tried twice at most, with a working start in between. A start that finds the same crash again, as after a reload, uses up nothing. Where the store cannot write that a trial vanished, the first one is final.
    - In the app, and in browsers with a sure sign, one crash is enough.
10. A lost GPU during a trial is a miss. A picture that freezes for as long as a whole calibration takes, and a GPU that never comes back, make the preset that held the result, as a crash does.
11. A display at half the target or less, such as a phone that saves power at 30 Hz, gives no result. The start keeps the device's preset and stores nothing. A GPU that falls behind also slows the reading of the refresh rate. So the reading from the setup counts, and a setup too short for one is followed by frames that draw nothing, for 1.2 s at most, until the meter has read the display. During the calibration a low reading counts when the GPU had room. One case stays open: a display that starts to save power after that reading, with a GPU that needs longer than a frame, is measured against 60.
12. The calibration measures the whole scene, and never waits without a sign.
    - A scene whose setup named later work with `engine.settleAfter` is whole only after that work, which runs in play. The calibration then begins when `engine.settled` would resolve, and `engine.settled` resolves after it. A game whose loading screen waits for that signal so shows the calibration behind it, with the sketch updating. This wait has no limit of its own, holds nobody up, and shows no card: the game's own loading screen is up. A scene that never settles plays at the device's preset, stores nothing and adds nothing to the count below. A preset that the player picks meanwhile ends the wait, and so does a texture stall, which makes `engine.settled` fail. The crash note of the start ends 5 s after the first frame, as for every start, and the calibration begins one of its own. So a tab that dies between the two counts as no crash.
    - Named work that fails gives no calibration, because a scene without a part would give a preset that is too heavy for the whole one. The start plays at the device's preset, measures, stores and counts nothing, and `engine.settled` still resolves. The next start may calibrate, however many starts failed before: such a start costs the player nothing, and a count would punish a player with a bad connection. So a scene with a part that never loads on a phone is never calibrated there. The card that showed while the scene loaded goes away without a word of success. The engine sees the failure only when the work's promise rejects, so a sketch that catches the error must throw it again. Other failed loads do not count: one harmless file that is missing would stop the calibration at every start.
    - Any other scene is measured before play. The wait for it ends after 10 s, and play starts at the device's preset. The next start tries again. The store counts these starts, and after two a start waits 2 s.
    - On the sketch's call during play, the page hears at once that the calibration waits (`done` is 0), and the card shows. The wait ends after 10 s.
    - The time that the meter needs to read the display, at most 1.2 s, counts in the 10 seconds of the calibration.
    - `calibrate()` resolves with true when it measured a preset, and with false when it did not.
13. A player can go back to the engine's choice with "Automatic". That forgets the pick and runs the stored result, or the device's preset while there is none. It measures nothing. The calibration runs once, and after it the player changes the level in the game's settings.
14. A game that ends in front of the player during play counts against the stored preset, as a crashed start does.
    - Only a browser whose notes tell the truth counts an end: on a phone or a tablet, and neither Firefox nor the web view of an app. A note that stays must mean that the game died, never that the player closed a tab. A phone hides a page before it closes the browser, and the page then takes its note away. [What browsers do with the note at a normal close](#what-browsers-do-with-the-note-at-a-normal-close) has the tests. Elsewhere no play note is written. Crashed starts still count there, because a game that crashes at each start must not come back at the same preset for ever. Any start that lives for its first 5 s at the stored preset sets the counter back there.
    - Three notes cover a session, one after another and never two at once. The crash note covers the start until 5 s after the first frame. The calibration has its own while it runs. The play note covers the rest, from the moment when neither of the others stands.
    - One end counts once. Every note names its page load, and the store remembers the last eight page loads whose ends it counted. Several starts can find the same end: a player reloads before the new start has written its own note, a start runs in a hidden tab, or a browser opens two windows of the game together.
    - The play note names the preset, the page load, and the time in front so far. It stands in the page's localStorage while the page shows. It goes away on `pagehide`, when the page is hidden, when the page stops the engine, and while a preset runs that the player picked. It comes back when the page shows again, but never between `pagehide` and `pageshow`. Frames write nothing. The Web Lock that marks a living page goes with the note, on `pagehide` too, so it cannot keep the page out of the browser's back cache.
    - A start that finds a play note of another page load counts one end, if the note names the preset that the stored result runs on this GPU path. The start runs the stored preset, since one end can have another cause.
    - One counter holds both kinds of end: the crashed starts of rule 8 and the ends during play. Two ends within seven days store the preset below, and the counter starts anew. At Low nothing changes. An end that is older than seven days does not count. The note holds the time at which it was last written, and that is the date of the end, not the day on which a start finds it. The page writes the note when it shows and then once a minute, so the date is right to a minute.
    - One thing sets the counter back: a page load that clearly outlives the one that died. It must show the game at the stored preset for twice as long, and for ten minutes at least. So a game that dies after twelve minutes each time is lowered after the second end. A game that fills the memory slowly at every preset also goes down to Low.
    - The stored pick of the player is never lowered, and the ends at it count nothing. Such a pick is also the way back from a preset that was lowered for nothing.
    - This part is for the web. An app has no `localStorage` for the page's notes, so nothing counts there. An app that counts later must take the sure sign from its host, and not from the user agent and the pointer: a television has no touch screen.

## Public names

| Name | What it is |
| --- | --- |
| `presetCheck: 'first-run'`, `?preset-check=first-run` | Turns the calibration on |
| `storageKey` | The game's name for the player's pick and the result. With the calibration the default is the page's address, which a release does not change. The sketch's address, the default of other pages, can hold a bundler's hash. A site that shows the game at several addresses, or a host that puts each release in its own folder, needs the option: each address would otherwise calibrate on its own |
| `onProgress('calibration', { done, total, unit: 'ms', preset })` | The share that has passed, and the preset on trial. The last report is full |
| `defineSketch(setup, { calibrateOnCall: true })`, `ctx.quality.calibrate()` | A game with a menu starts the calibration itself, with a demanding view on screen. It does nothing when a result or a pick exists |
| `quality.setPreset('auto')`, `quality.choice` | Forgets the player's pick, and says who chose the preset: `'auto'` or the pick. Every page has them |
| `calibrationScreen: false` | Turns off the engine's own card, for a game with a screen of its own |
| `engine.mode.presetCheck` | The rounds and `endedAt`, as for the check. `reused` is true on later starts |

`createEngine` resolves after a calibration before play. It does not wait for one that the sketch starts, nor for one behind `engine.settled`. `engine.presetChecked` resolves after each of them, and never for a scene that never settles.

## Settings that follow the preset

Nine settings were fixed at the start: anti-aliasing, the sun's cascades and map size, the shadow atlas and its tiles, the hero tile, point light shadows, moment transparency and the morph weights. The check already moved the anti-aliasing to a lighter mode. So a trial of High on a phone that started at Low drew Low's shadows with FXAA, and measured less than High costs at the next start.

The core reads each of them in every frame, so nothing needed them fixed. They now change with the preset, from `quality.setPreset` and from the check, and `quality.set` still refuses them. Lights that name no cascades, map size or hero tile follow the preset, and a light's own numbers stay. The page works out the canvas's output for each anti-aliasing mode at the start, so a change takes exactly the output of a start in that mode. Only `gpuOcclusion` stays fixed, because the start decides its buffers; phones and tablets keep it off at every preset.

## A switch that can stop

A change of preset used to publish one frame that waits for all of its pipelines, and no later frame can pass it. Shader builds that take longer than the 10 seconds would then hold the screen. The calibration instead draws frames that create their resources and draw nothing ([D-425](D-425-software-upload-frames.md) made them for texture uploads). The frame before stays on screen, and the switch can stop after any of them. The way back draws at once, since the preset that held has its pipelines. After a lost GPU the way back waits for them, because the new device has none.

A preset can give the reflection probes another size, and each probe then captures again. A frame that draws nothing must not count as that capture, so `probes.rs` keeps the request until a frame draws.

## Times to confirm on phones

| Part | Time | Why |
| --- | --- | --- |
| Warm-up of the first preset | 1 s | The check's 3 s and the windows of three presets do not fit into 10 s |
| Frames after a switch, before its window | 0.3 s | A new pixel ratio and shadow map need a few frames |
| Window of each preset | 1 s | 60 frames at the target, against the check's 1.5 s |

From these parts follows how long a settled scene calibrates, with the time of a switch and its shader builds on top:

| Phone | Trials | Time |
| --- | --- | --- |
| Weak: misses at Low | Low twice | 3.9 s |
| Middle: holds Low, misses at Medium | Low, then Medium twice | 5.2 s and one switch |
| Strong: holds High | Low, Medium and High | 5.2 s and two switches |

These times come from the 10 seconds, not from a measurement. The test on phones with the final app confirms or replaces them.

For a settled scene, the measurements take the largest part, 2.6 to 3.9 s, and the warm-up 1 s. The shader builds of a heavier preset are the part that no record measures yet, and they can be the longest on a slow phone. The warm-up is shorter than the check's 3 s, which covers the busy first seconds of play. Before play the scene has already settled.

## In an app

The app turns the calibration on by default, and the web leaves it off. An app that names a preset gets that preset and no calibration.

The host keeps the engine's notes: the result, the player's pick and the note of a crashed start. They go into the folder that Android leaves out of its backups (`Context.getNoBackupFilesDir()`).

| Event | What the next start does |
| --- | --- |
| The app updates, or the phone restarts | Uses the stored result |
| The player clears the app's data | Calibrates again, and the player's pick is gone too |
| A backup comes back on another phone | Calibrates again, because the result belongs to the old phone |
| The file is missing or cannot be read | Calibrates again |

## The load of a large scene on a weak phone

Creek on a vivo Y22, in the app and with its files on the phone, shows why the calibration cannot wait behind a fixed time. Its setup returned after 16 to 19 s, and its first frame came 32 to 35 s after that. Its garden and the full textures, which the setup names with `settleAfter`, ended 85 to 99 s after the first frame. A wait of 10 or 30 s before play would give one of two wrong answers: no calibration on the phones that need it, or a result for a scene without its garden. So the calibration waits for the same signal as the loading screen, and that screen stays up for 10 s longer at the first run.

A game that hides its loading screen earlier, though it names later work, calibrates during play. The guide tells such a game to start the calibration itself.

## What browsers do with the note at a normal close

A small page held the note, and the test looked at the storage after each close. A removal "at once" is the first act of the `pagehide` event. A "late" one comes after some milliseconds of other work in that event, as in a busy game. An idle page whose code did a little before the removal also lost it in Firefox.

| Browser | Tab closed, removal at once | Tab closed, removal late | Whole browser quit |
| --- | --- | --- | --- |
| Chromium, no window | note gone | note gone, 12 of 12 | note stays, 3 of 3 |
| Chromium, normal window | not tested | not tested | note gone, 3 of 3 |
| WebKit, no window | note gone | note gone, 12 of 12 | not tested |
| Firefox, no window | note gone | note stays, 12 of 12 | not tested |
| Firefox, normal window | note gone | note stays, 5 of 5 | not tested |

Firefox sends the events in the same order as the others. It does not wait for a change of the storage that comes a few milliseconds after `pagehide`, so the removal is lost. A removal as the first act of the event holds, but a game cannot promise that: other code can hear `pagehide` first. So Firefox gives no sure sign. Firefox on an iPhone runs WebKit and counts.

A computer's browser can quit with the game on screen. The note then goes in one kind of quit and stays in another, and no test covers Safari's. So a computer counts nothing either, nor does a tablet with Windows or ChromeOS. Tabs die of memory on phones, so little is lost.

An app can throw its own web view away with no word, while the game is on screen. So a web view counts no end during play either. Its user agent tells it apart: on Android it holds `; wv)`, and on iOS it lacks `Safari/`, which every browser there names.

## Where the count of ends can go wrong

- The end had another cause: the battery ran out, the phone was switched off hard, or the whole browser crashed. Two of these within seven days, with no page load between them that clearly outlives the first, lower the preset for nothing. The player can pick the level in the settings.
- In a browser without a sure sign of a normal close, a player closes the tab while the game still starts, or in its first 5 s. That can look like a crashed start, and on a slow phone a start takes many seconds. Two of these, with no start in between that lived at the stored preset, lower it for nothing. The count stays, because a game that does crash at each start would otherwise never come to rest.
- Two windows show the same game side by side. The second start finds the note of the first, which still runs. The page holds a Web Lock with the note's name, and a note whose lock is held counts nothing. A browser without Web Locks, or a page on plain `http`, writes no note at all.
- A browser can lose the note when the whole browser ends. That end is then not counted, which is the safe side.
- A player who plays once in eight days never reaches two ends that count.
- The engine cannot tell memory that the game's own code fills from memory of the preset. Both lower the preset.
- An app on an iPhone can add `Safari/` to the user agent of its web view. That web view then counts as a browser, so two closes during play lower the preset for nothing.
- A web app on the iPhone's home screen probably has no `Safari/` in its user agent. Its ends during play then do not count. No test covers this yet.

## Alternatives rejected

- A wait of 30 s before play for a scene that still loads. The player sees no sign of what the game waits for.
- Ten seconds that include the load. A slow download would eat them, and the player would wait at each start for a result that never comes.
- A margin for heat, such as one preset below the last that held. The owner ruled it out: the governor handles heat during play.
- The check's result for a week. The player's preset would change on its own later.
- Loading a heavier preset in the background during play, for the next start. The owner ruled it out.
- A second measurement of a lowered result at the next start, as D-471 asks of the check. The owner wants a stored result used as it is. The cost: a strong phone that was busy at its first run stays at a lighter preset until its player picks another. The guide says so.
- A call that calibrates once more, for a button in the settings. The owner wants one calibration. The player's pick corrects a wrong result.
- The work of a frame as the measure on a slow display. Saving power also lowers the GPU's clock, and many browsers give no GPU time.
- Trials with the settings fixed at the start left as they were. The result would be too heavy for the next start, whose shadows and anti-aliasing cost more than the trial's.

## Consequences

- `sketch/calibration.ts`, `quality/check.ts` (times) and `quality/chooser.ts` (`calibrationCeiling`).
- `page/calibration-store.ts`, `page/calibration-progress.ts` and `page/calibration-screen.ts`. The calibration's code and its card load only on a start that calibrates. `page/first-run.ts` holds the store and the progress report together, and the page loads it only in a game that asks for a calibration. Without that file, a start reads no result, calibrates nothing and runs the device's preset, which can be heavier than the stored one. It stores nothing, so the next start finds the result again.
- `page/play-note.ts`: the note of play in front of the player. Its code loads once the first seconds of play are over, or at a start that finds a note.
- `quality/presets.ts`: settings that change with the preset. `page/limits.ts`: the outputs of every anti-aliasing mode. `lights.rs`: a new default reaches the lights that follow it.
- `probes.rs`: a frame that draws nothing leaves a probe's capture waiting.
- The calibration sees the view that the setup leaves, or the one on screen at the sketch's call. The guide tells a game to show its busiest view.
- The stored result of the ordinary check is read while a pick is stored too, because the player can go back to it.
- It takes the place of the preset check on every device whose page asks for it, tablets and desktops too. Nothing lets the player skip it. A player who leaves starts it again at the next run.
- A preset that the sketch asks for ends the calibration with no result, before play too, and is stored as the pick. One that the setup asks for lets none begin.
- `engine.swapScene` throws E1427 while the calibration measures, as during a check, and the calibration goes on. A swap before it begins changes the scene that it measures.
- The signal is `engine.settleAfter`, which games name their later loads with already. A second call that says that the scene is ready would say the same.
- It never runs with a preset that the page or `?preset=` names, after a pick, in hold mode, in a replay, or on the start after a crash.
- Docs: [The calibration of a first run](../../docs/concepts/quality-presets.md#the-calibration-of-a-first-run).
