# D-489: A game calibrates its quality preset at its first run, and again after headroom or age

Status: decided by the owner, and built for the engine on the web and in an app. Wherever the engine chooses the preset, on phones, tablets and desktops, the calibration is the only measurement: it replaces the preset check of [D-386](D-386-preset-check-during-play.md) and its stored result of [D-17](D-17-stored-preset-check.md). A preset that the page fixes, with the `preset` option or `?preset=`, runs none, and so do hold mode and a replay. The times come from runs of Creek on an Apple M3 Max, at desktop sizes and at phone sizes with phone emulation: [The times](#the-times).

Summary: At a game's first run on a device, once its scene stands whole, a calibration of 6 seconds at most goes up from the device's preset while each preset holds the target, to High at most, and goes down from a device's preset that misses. The shaders of the presets that it can try are built during the load, so a switch costs a few frames. The last preset that held is the result. The browser keeps it under the game's name, and the player's own pick replaces it. A later start calibrates again from the stored preset after play kept lasting headroom below the ceiling, or once the result is 4 weeks old and 5 starts ran it. A run that ends at the preset it began from doubles both waits. Every setting of a preset follows a change of the preset, apart from GPU occlusion, so a trial draws what a start at that preset draws.

## Question

A phone starts at Low, a tablet at Medium and a desktop at High, whatever its GPU can do. How does each device get the preset that it can draw with the game's scene, without a change of the picture during play?

## Rule

The owner's rules:

1. The calibration runs when a game runs for the first time on a device, takes 6 seconds at most, and is visible to the player. It begins only when the scene is loaded. It is on by default on every kind of device, desktops too. A preset that the page fixes is the developer's choice, and runs none. No other measurement runs: the check during play and the check before play are gone.
2. Its result is the preset to start with. After it the preset is the player's: the player can change it in the game's settings, and the engine never overrules that pick.
3. It leaves no margin for heat. The frame-budget governor lowers the quality during play when the device gets hot.
4. A later start uses the stored result. It calibrates when there is none, and again, before play and from the stored preset, after play showed lasting headroom or once the result is old: [Calibrating again](#calibrating-again). Play never switches the preset for headroom, and loads no heavier preset for a later start.

The design:

5. It starts at the device's preset and goes up one at a time, to High, or to the ceiling of the GPU path below it. It never tries Ultra, so a desktop that holds High stays there, and Ultra runs only where the page names it. A preset that misses by a little is measured once more while time is left, on the way up and on the way down, and the second miss ends a climb: the last preset that held comes back. A round that misses clearly gets no second round: point 6 gives the bound. A miss at the device's own preset goes down a step at a time, until a preset holds or to Low, under D-472's rule of a 10% gain. Each step is judged against the last preset that the steps kept. A step that gains less leads on to the next lighter preset, which must gain 10% on the kept one. A lighter preset that holds without that gain, and a Low that misses without it, give the kept preset back. So a device that gains nothing from lighter presets keeps its picture, as D-472 asks, and one whose gain comes from a later step still finds it: on a Mac with an Apple GPU at 2,880 by 1,800 pixels, Creek drew High at 18 frames a second, Medium at 20, under a tenth more, and Low at 60. When the first step ended the calibration, 2 of 5 runs stayed at High. So a desktop that misses High tries Medium, then Low, and stores the first that holds.
6. A preset holds at 90% of the target, from the lower of the presented and the completed rates ([D-415](D-415-preset-check-thresholds.md)). A screen that caps the frame rate caps the target too, so reaching the cap holds. Nothing depends on the GPU's own time, which not every device reports.
    - A round misses clearly below 75% of that line: 40.5 frames a second at a target of 60. In the 44 quiet runs on a Mac with an Apple GPU in which a preset got two rounds, the first read as low as 0.867 of its retry: Medium after a switch read 50.8, then 58.6. So a preset right at the line of 54 can read 46.8 once, and the bound still gives it its retry. The bound leaves more than twice that spread. On a busy machine, first rounds read 0.6 to 0.75 of the retry.
    - Every clear miss in the runs of [The times](#the-times) falls under the bound. At 1,440 by 900 pixels at a pixel ratio of 2, WebGPU drew High at 17 to 18 and Medium at 19 to 20, and WebGL2 drew Medium at 11 to 12. At 1,280 by 720 at 1, WebGPU drew High at 34 to 35, and WebGL2 drew Medium at 20 to 22. Their second rounds bought nothing, and the time they free goes to the near misses.
    - A near miss on the way down whose retry no longer fits goes on to the next lighter preset. That preset stays without a measurement, and the run is unfinished, as point 7 says, so the next start calibrates again. A near miss at Low keeps Low.
7. The 6 seconds, the card and the crash note start when the scene has settled: nothing loads, uploads or builds for 0.3 s. Shader builds of a heavier preset and switches count, and time in the background does not. A preset gets a trial only while its shortest measurement still fits.
    - When the time ends before the next preset was measured, the run is unfinished, and gives no result in the sense of point 4. That can happen, for example, when the first frames of the heavier preset take seconds. Downloads cannot. The game plays at the last preset that held, and the next start calibrates again.
    - The store keeps that first preset until a later run ends. It stays also when the player leaves the second run, or when its page vanishes. After the second unfinished run the heavier preset of the two is the result, unless the second run measured it and left it.
    - A preset that was measured and missed, a lost GPU and a frozen picture are results at once. A page that vanishes during a trial is no result: rule 14 says what follows.
8. The result needs no second start: an unfinished run is repeated once, and [Calibrating again](#calibrating-again) gives the later runs. The 4 GB rule still caps the calibration, and a start right after a crash still runs a preset lower. Rules 14 and 15 say when a start runs a lighter preset than the stored one. A player's pick always stays stored. The one start right after a crash runs a level below it, and the next good start runs the pick again. The crash note covers the start and the first seconds of play.
9. Before each switch the page stores the preset that held, and the calibration names its page load. A start that finds the crash note of that page load runs the preset that held, or the device's preset where none did. It does not calibrate. Later starts calibrate again, after the rest of rule 14.
    - A page that is hidden when it ends counts nothing: the crash note leaves the storage while the page is hidden, for every start, because a phone often ends a hidden page with no `pagehide` event. A start that finds no crash forgets the rounds of a calibration that the player left.
10. A lost GPU during a trial is a miss. A picture that freezes for as long as a whole calibration takes, and a GPU that never comes back, make the preset that held the result.
11. The calibration's target depends on what shows while it measures. The engine cannot see whether the page's loading screen covers the canvas, and the guide asks a game to keep it up until the calibration ends. A still loading screen lets a phone slow its display: on a cloud Galaxy S24 in Creek, the display read 24 Hz and then 30 Hz while the loading screen stood still, and 60 Hz once the scene drew; a screen that covers the scene through the whole calibration could hold it slow throughout. So in a calibration that the engine starts itself, before play or once the scene settles, the target is the full rate, 60 or the page's own target, and only a faster display's rate raises it. A display that truly runs slower holds every preset's frames at its own rate. So a round also holds where its frames hold the display's rate, read by the page's own callbacks where another thread draws and by the meter elsewhere, and the GPU's work for each frame fits in the target's frame time by the share that a rate must reach to hold, 90%. The GPU's work is the round's mean GPU delay less the report delay, which counts at most a tenth of the full rate's frame time. A desktop on a screen limited to 30 Hz then keeps High, and a GPU that holds a phone's frames to 30, as on the S24, still misses: its delay of 39.6 ms passes 60's frame time. The governor follows a slower display in play. Where the game calls for the calibration during play, the guide asks it to show its own view, and the target follows the display's rate that the warm-up's frames find. A GPU that falls behind slows the drawing thread's callbacks too: on the S24 the GPU held the frames to 30 a second at Low, while the page's own callbacks measured 60 Hz. So where another thread draws, the page's measure of the display is the target. The page reads the display from blocks of 32 of its callbacks, half a second at 60 Hz, and counts each reading. The calibration draws on after its warm-up until two more readings came, so the second one's whole block fell in the scene's frames, for 3 s at most; without one in time, the meter's rules below apply. Where the page's thread draws, the meter's reading over the warm-up counts: it raises the target where the GPU had room, and a reading at half the full rate or less, with room, is a slower display's. A slower rate read before the calibration counts only where the warm-up read it as slow again. A slow display's own rate is then the target, and the calibration measures the presets against it and climbs while they hold it: many presets hold 30. The store keeps that result. The governor's target starts at the full rate at least, whatever the setup read, and after a calibration at the calibration's target, so play starts at the rate that the preset was chosen for. A faster display raises it at once, and it falls to a slower display's rate in play only while the GPU keeps up.
12. The calibration measures the whole scene, and never waits without a sign.
    - A scene whose setup named later work with `engine.settleAfter` is whole only after that work, which runs in play. The calibration then begins when `engine.settled` would resolve, and `engine.settled` resolves after it. A game whose loading screen waits for that signal so shows the calibration behind it, with the sketch updating. This wait has no limit of its own, holds nobody up, and shows no card: the game's own loading screen is up. A scene that never settles plays at the device's preset, stores nothing and adds nothing to the count below. A preset that the player picks meanwhile ends the wait, and so do a texture stall and named work that fails, which make `engine.settled` fail. The crash note of the start ends after the first frame, and the calibration begins one of its own. So a tab that dies between the two counts as no crash.
    - Named work that fails gives no calibration, because a scene without a part would give a preset that is too heavy for the whole one. The start plays at the device's preset, measures, stores and counts nothing, and `engine.settled` rejects with E1448 ([D-494](D-494-named-work-failure-reaches-the-page.md)). Only work named before the scene settled counts: work named later holds nothing, and a later `quality.calibrate()` measures the scene that settled.
    - A calibration that runs and has already switched the preset is the one exception. It goes on to its end, and keeps and stores its result. Work that fails while a calibration measures ends it at its next frame, with no result, while it has not switched the preset yet.
    - The rejection of `engine.settled` waits until a calibration that measures ends, so no preset changes in front of the player. A texture stall in that time waits too. A calibration that still waits for the scene to settle stops at the failure, so the rejection then comes at once. The failure rejects `engine.sceneBuilt` at once in each case.
    - The next start may calibrate, however many starts failed before: such a start costs the player nothing, and a count would punish a player with a bad connection. So a scene with a part that never loads on a phone is never calibrated there. The card that showed while the scene loaded goes away without a word of success.
    - The engine sees the failure only when the work's promise rejects, so a sketch that catches the error must throw it again. Other failed loads do not count: one harmless file that is missing would stop the calibration at every start.
    - Any other scene is measured before play. The wait for it ends after 10 s, and play starts at the device's preset. The next start tries again. The store counts these starts, and after two a start waits 2 s.
    - Before play no frame runs the sketch's change handlers. The add-on features still follow each preset that the calibration tries, so it measures their passes.
    - On the sketch's call during play, the page hears at once that the calibration waits (`done` is 0), and the card shows. The wait ends after 10 s.
    - The time that the meter needs to read the display, at most 1.2 s, counts in the 6 seconds of the calibration.
    - `calibrate()` resolves with true when it measured a preset, and with false when it did not.
13. A player can go back to the engine's choice with "Automatic". That forgets the pick and runs the stored result, or the device's preset while there is none. It measures nothing. The calibration runs once, and after it the player changes the level in the game's settings.
14. A page that vanished changes no preset for good. It can have died because the preset was too heavy, or the player can have closed it in a way that the page never heard of. No sign tells the two apart in every browser, and a normal close must never lower a preset for good. So the game rests at a lighter preset, and then tries again.
    - After a vanished trial it rests at the preset that held, and then calibrates. After a page that vanished in its first seconds at the stored preset, it rests one preset lower, and then runs the stored one.
    - It rests for one start after the first such page, for two after the second in a row, and for four from the third on. So a game that crashes each time does so at every fifth start in the long run. A close never keeps a game at a lighter preset.
    - Two things end the row: a calibration that gives its result, and a start that lives through its first 5 s at the stored preset. A start at rest uses up one rest and leaves the row alone. A start that finds the same crash again, as after a reload, changes neither.
    - A start at rest that crashes lowers the next one by one more preset, as every crashed start does. Nothing is stored for it.
15. A game that dies later in play, at the calibration's result, gets one start at the preset below. The start after that runs the stored one again.
    - The crash note covers the first seconds alone. So the page also keeps a play note in `sessionStorage`, which belongs to the tab. A page that dies leaves its tab behind, and the player or the browser loads the page again there. A tab that closes takes the note along, whichever way it closes.
    - The note names the page load and the preset. It stands only while the calibration's result runs, so not at the player's pick. It goes away on `pagehide`, when the page is hidden, and when the page stops the engine. It comes back when the page shows again, but never between `pagehide` and `pageshow`.
    - The next start takes the note out, whatever it makes of it. It counts after a reload. On a phone or a tablet it also counts after a load that the browser names `back_forward`, because Safari names the load after a death so. A load that the browser names `navigate` counts nothing: the player came by a link, by an address or in a new window.
    - It costs one start, always, and takes no part in the row of rule 14. With rests that grow, a Safari player who often visits other sites would play at a lighter preset in most starts. Where a page left both notes, as in its first seconds, only the crash note counts.
    - The note counts only when it names the preset that the stored result runs, and never at Low.
    - The price: in Safari, a visit to another site and back can cost one lighter start, because the note can stay.
    - This part is for the web. An app must take the sign from its host.

## Public names

| Name | What it is |
| --- | --- |
| `preset: 'auto'`, the default | Turns the calibration on, on every kind of device. A named preset, from the option or `?preset=`, turns it off. No option or switch turns it off otherwise: a page or a test that needs a known preset names it |
| `engine.mode.calibrates` | True when the start calibrates, or waits to |
| `?check=fresh` | Calibrates again, as at a first run, and stores the new result |
| `storageKey` | The game's name for the player's pick and the result. The default is the page's address without its query and fragment, which a release does not change, or the sketch's address where the page has none. A gallery that picks its game from the query needs one name for each game, or its games share one result. The demos page gives each demo its own name. A site that shows the game at several addresses, or a host that puts each release in its own folder, needs the option: each address would otherwise calibrate on its own |
| `onProgress('calibration', { done, total, unit: 'ms', preset })` | The share that has passed, and the preset on trial. The last report is full |
| `defineSketch(setup, { calibrateOnCall: true })`, `ctx.quality.calibrate()` | A game with a menu starts the calibration itself, with a demanding view on screen. It does nothing when a result or a pick exists |
| `quality.setPreset('auto')`, `quality.choice` | Forgets the player's pick, and says who chose the preset: `'auto'` or the pick. Every page has them |
| `calibrationScreen: false` | Turns off the engine's own card, for a game with a screen of its own, or a page's background scene behind a still picture |
| `engine.mode.presetCheck`, `engine.presetChecked` | The rounds and `endedAt`; `engine.presetChecked` resolves when the calibration ends, or with `createEngine` where none runs. `unfinished` is true when the time ended before the next preset was measured. `reused` is true on later starts. The first round after a switch gives the switch's time in `switchMs` and the pipelines that it built in `pipelines` |

`createEngine` resolves after a calibration before play. It does not wait for one that the sketch starts, nor for one behind `engine.settled`. `engine.presetChecked` resolves after each of them. It also resolves at a failure of named work that the calibration waits for, and never for a scene that never settles.

## Settings that follow the preset

Nine settings were fixed at the start: anti-aliasing, the sun's cascades and map size, the shadow atlas and its tiles, the hero tile, point light shadows, moment transparency and the morph weights. A change of preset already moved the anti-aliasing to a lighter mode. So a trial of High on a phone that started at Low drew Low's shadows with FXAA, and measured less than High costs at the next start.

The core reads each of them in every frame, so nothing needed them fixed. They change with the preset, from `quality.setPreset` and from the calibration, and `quality.set` still refuses them. Lights that name no cascades, map size or hero tile follow the preset, and a light's own numbers stay. The page works out the canvas's output for each anti-aliasing mode at the start, so a change takes exactly the output of a start in that mode. Only `gpuOcclusion` stays fixed, because the start decides its buffers; phones and tablets keep it off at every preset.

## Shaders built ahead

A switch to another preset builds that preset's pipelines first, and the switch waits for them. A step down builds pipelines too, since a lighter preset makes other targets and shader variants: on a Mac with an Apple GPU, at 1440 by 900 with a pixel ratio of 2 and the GPU busy, the step from High to Medium on WebGPU took 415 to 465 ms and built 12 pipelines, and the step from Medium to Low on WebGL2 took 368 to 383 ms and linked 37 programs. So a start that calibrates builds them during the load.

- Once the first frame has drawn, the sketch records one frame for each other preset that the calibration can try: those below the start's, nearest first, for a step down, then those above it up to the calibration's ceiling. That frame carries the preset's settings that decide which targets and pipelines a frame makes: the anti-aliasing mode, the shadow sizes, the effects' steps and sizes, the fog, the probes and the depth prepass. It draws nothing, and the next frame records with the settings that run. The render scale, the levels' thresholds and the texture settings stay as they run, so the frame loads nothing that the scene does not load already.
- A sketch with add-on features takes two frames for each preset. The first gives the features the preset's values, so they make the passes that those values need as the frame ends. The second records those passes. The features' budgets stay those of the preset that runs, and the features take its values again once the frames end.
- The sketch's quality carries the preset built ahead to the add-ons' feature hosts under a key that every copy of the engine's module shares by name. A built page holds one copy of the engine in the sketch worker and another in the sketch's own bundle, which its add-ons use. With a key of one copy, the add-ons never heard the presets built ahead, so each switch to Medium on a Pixel 9 built the wind's compute pipeline, in 3 of 3 loads. With the shared key the switch built none. The browser test of builds ahead (`tests/image/build-ahead.spec.ts`) runs on the production build too, where a key of one copy fails it.
- The core creates the pipelines that the frame needs, and keeps every pipeline that it created. The render worker builds them as it builds any other: with `createRenderPipelineAsync` on WebGPU, and with background compiles on WebGL2. A WebGL2 context without `KHR_parallel_shader_compile` builds nothing ahead, since a link in the frame would stop the thread that draws.
- A scene that names later work with `engine.settleAfter`, or that waits for the sketch's call, gets a second pass of these frames once that work and the full textures have arrived, before a calibration begins. The work can bring materials whose pipelines the first pass did not see, and the core builds only those.
- While a calibration waits for the scene to settle, frames of the preset that runs that start a pipeline build after the last pass queue one more pass. Such a frame met content that no pass saw, as when a mesh's levels arrive after the passes. Without it, on WebGL2 at the phone size near the line, each switch to Medium made the fade pipeline of such a mesh, in 10 of 10 quiet loads. A pass that meets nothing new builds nothing, so the passes end. The calibration's time does not change, since it starts once the scene has settled.
- The scene settles only after the last of those frames has its pipelines, so the builds never fall inside a measurement. Setup frames hold for no build meanwhile, so the scene's uploads go on.
- They run only on a start that calibrates: not with a stored result, a player's pick, a named preset, hold mode, a replay, the start after a crash, nor a scene whose named work failed.
- The first frame's stored pipeline list ends at the first drawn frame, so it never holds them.
- WebGL2 compiles no build of the level-of-detail fade when fades turn on, as for skinning and morph targets. The fade has 139 builds on Creek, of which a scene draws a few, and these frames make those. When the preload compiled them all, the switch to Medium waited 1.0 to 1.1 s at the near-line size. It now takes 0.19 to 0.27 s.
- The fades of measured levels start only when the governor raises the levels' threshold during play. Where the governor may step, the frames from the first one on also ask for those pipelines and draw nothing with them, on every start, so they build after the first frame and before the scene settles. The core holds a raise that would start the fades at the threshold where they begin, until every one of them is built, so no fading band draws with a pipeline that is still building. Before, WebGPU made them at the raise, and the band drew nothing for a few frames. WebGL2 was covered only because it compiled every fade build.
- A distance band's fade on WebGL2 at Medium draws with nothing missing when content reaches it in play (`tests/image/fade-in-play.spec.ts`). A sphere moves into its band's fade, or a new one appears there, with background compiles and with `?compile=wait`. The frames skip no draw and build no pipeline, and the captured frame shows the sphere's dither.
- The governor's lowest tier is not built ahead. On WebGL2 the tier turns the depth prepass off, so each material that the scene draws needs a pipeline with the depth test and write of a frame without the prepass. The tier's first frame builds them: in the governor's walk on a Mac with an Apple GPU, the scene's three lit materials and its custom one. Built ahead, the tier would compile a second depth version of every lit material during the load, on every start where the governor may step. On a phone that costs load time and memory on each visit, while the tier's builds cost one wait, only on a device that its own load drives to the floor, which should be rare.
- A build is never a sign that the setting is too heavy. The governor takes a frame that started a pipeline build as it takes a frame of the scene's load: a pause, which starts its windows again. Its loop reads the count of pipelines started, so a build that starts and ends between two frames counts too. A build in the background that started earlier does not, since the frames go on meanwhile. Without this, the tier's builds could fail its own trial or read as a step that did not pay.
- The pause is bounded. A run of frames that start builds pauses the governor for 3 s at most (`BUILD_PAUSE_MS`), and only 2 s with no new build ends the run (`BUILD_QUIET_MS`). Heat is the governor's alone, and a scene that keeps building, such as streamed content with new materials or a compile queue on a phone, would leave it blind: in a unit test at half the target rate for a minute, a new pipeline once a second or more often kept the whole scale without the bound. With it, every spacing, and one build that never ends, reach the same floor as no build. The watch for lasting headroom starts its stretch again at every window in which a frame starts a build or runs while one builds, bound or not, since such frames can be light: on WebGL2 a program that compiles in the background skips the draws that wait on it for as long as it compiles. The governor reads only the starts, so a long build delays a mark of headroom but never blinds the governor.
- The price: `engine.sceneBuilt` and `engine.settled` wait for them, and so does a calibration before play, whose wait for the scene ends after 10 s. For one frame each, the GPU holds the targets of another preset. The physical sky's tables (Medium and above, 0.6 MB) and the cloud noise field (High and above, 2 MB) stay until the calibration ends, so its switch to High does not fill the noise field again. Once it ends, the first frame that draws without them frees them, so a calibration that ends at Low holds the memory of a start that built nothing ahead.

## A switch that can stop

An ordinary change of preset publishes one frame that waits for all of its pipelines, and no later frame can pass it. Shader builds that take longer than the 6 seconds would then hold the screen. The calibration instead draws frames that create their resources and draw nothing ([D-425](D-425-software-upload-frames.md) made them for texture uploads). The frame before stays on screen, and the switch can stop after any of them. The way back draws at once, since the preset that held has its pipelines. After a lost GPU the way back waits for them, because the new device has none.

A preset can give the reflection probes another size, and each probe then captures again. A frame that draws nothing must not count as that capture, so `probes.rs` keeps the request until a frame draws.

## Calibrating again

The owner's rules: a start calibrates again, before play, when play recorded lasting headroom at a stored preset below the ceiling, and when the result is old. Neither overrides a player's pick or a fixed preset, neither switches the preset in the middle of play, and both back off after a run that changes nothing.

- Lasting headroom. A start that runs a stored result below the calibration's ceiling watches play (`quality/headroom.ts`). It marks headroom when, for 30 s without a break, the governor has lowered nothing and entered no tier, the frames hold the target on average by the governor's own room rule (102% of the budget), and the GPU's work over the 30 s is within 60% of the budget. Where the GPU times its frames, as on WebGPU with timestamp queries, the mean GPU time per frame must be within that line, from at least 60 timed frames. Elsewhere on WebGPU the mean GPU delay must be, less the report delay. A preset that costs the GPU up to half again as much then still holds 90% of the target, the share at which a preset holds. On WebGL2, where a delay past the line reads as a whole frame, at least half of the frames must finish within the line, so the median delay is within it. A quarter second over the line, such as a hitch, does not end the 30 s while such quarter seconds stay at 1 in 20 of it or fewer. More end it, so frames that switch between heavy and light do not hide in the average. The last 2 s over the line together end it too, so a lasting rise at the end does not hide either. So does one quarter second in which the GPU finished no frame, or needed the whole budget: a delay past it on WebGPU, every frame past the line on WebGL2. The 30 s are the governor's trial of a step up, which covers the heat that slowed an iPad 9 to 15 s after a step. The store keeps the mark, and the next start calibrates from the stored preset. A run that ends at the same preset clears the mark with the new result.
- The device plan's calibration runs check the watch both ways (`tests/lib/headroom-check.ts`). The phone town runs from a stored result at Low and then at Medium with the governor off. The run fails when play at Low set no mark and Medium holds the target, whatever the GPU's figures at Low: a figure that holds more than the GPU's work keeps a device at Low, the complaint of the Galaxy S24+'s owner about Creek. A run from a stored result plays 60 s, twice the stretch, and reports when the mark came. The governor's climb back to the top and a restart late in play leave a mark late: on the Pixel 9 the light town on WebGL2 marked at 41 s, the end of the 40 s of play that the runs had before. The run fails too when play at Low marked headroom and Medium misses the target. The town at a quarter of its pixels, where Low leaves clear headroom, must set the mark. The start after it must find that result stored, at Low with the mark, and calibrate again from Low: a start with nothing stored calibrates from Low too, so the page reports what it found before the engine started.
- The governor's loop reads its windows for the watch while the governor is off, as on desktops by default. A pause, a load, the governor's on or off switch, a step and a window outside the rule start the 30 s again. The watch tells once in a start. A preset that the player or the sketch chose during play tells nothing.
- The report delay. A GPU delay runs from a frame's submit to the news that the GPU finished it, so it holds the time that the news takes, however little the frame asks of the GPU. Each renderer measures that time from its start: it submits work that asks the GPU for nothing (an empty command buffer on WebGPU, a fence after no work on WebGL2, checked at the start of each task) and keeps the least of 5 measures. A longer report delay would show the GPU room that it lacks, so a measure counts only on an idle thread: no frame waits on the GPU, none is submitted during it, and no hop from one task to the next took longer than 1 ms, as another task, such as the start-up's, held the thread then. Attempts come 250 ms apart, 40 at most; a thread busy at every attempt gives no report delay. No real frame's delay can be shorter than its news, so the least delay of any finished frame bounds the report delay, at the measure and in play. The least time that any renderer measured counts, and each reader takes at most a tenth of its frame budget for it. On the Pixel 9 most starts measured 1.2 to 1.7 ms, but two measured 9.3 and 11.4 ms: the GPU still worked through the start's uploads, which no task of the thread shows. The tenth bounds that error to 1.7 ms at 60 Hz. The governor's rules, the watch, the calibration's test of a slow display and the page's reading of the display rate all take the delay less the report delay. What is left still holds the frame's wait behind the frame before it and behind the browser's own GPU work, so it can only show less room than there is. The page's `gpuLatencyMs` keeps the whole delay, and `reportDelayMs` gives the report delay.
- Why GPU time where the GPU times its frames. On the Pixel 9 in Chrome on WebGPU, the light phone town read a GPU time of 3.0 ms in the middle and a GPU delay of 7.4 ms; the busy phone town at Low read 8.5 ms against 12.6 ms, and at Medium 12.5 ms against 17.8 ms. So the delay held 4 to 5 ms that was no work of the GPU, a quarter of the frame at 60 Hz. With the delay, the busy town at Low set no mark, though its GPU time was 51% of the budget and Medium held 60 fps at 1.47 times its GPU time. The engine times one frame in eleven, while any reader wants the figures: the watch asks for them while it watches, and they stop when it tells.
- WebGL2 reports a frame's completion through a fence, which the thread that draws checks at each frame callback, and on six timers that each submit sets, at one to six tenths of the time between submits, each after the report delay. The checks that still wait end once every fence signaled. A frame's finish is the first check that found its fence signaled. That time is never earlier than the real finish, so it never shows false headroom. A GPU that finishes a frame within six tenths of the time between submits shows it, at the 60% mark at most. One check half way, as before, read 8.2 to 9.5 ms on a Mac with an Apple GPU for frames whose fences signaled 4.6 to 6.6 ms after the submit, against a line of 10 ms at 60 Hz. With the steps, the phone town at a quarter of its pixels read a median of 5.5 ms where it read 8.9 ms, and marked headroom. The governor and the calibration read the same finish times.
- On WebGL2 the watch counts the frames that finish within the line, not the mean of their delays. A frame that finishes after the sixth check reads at the next submit, as a whole frame, so a mean of the readings is biased exactly at the line. A frame counts past the line only when its reading passes the line, after the report delay, by more than a step, a tenth of the time between submits: no check found it. The sixth check sits at the line, and its timer can run a little late. On a Pixel 9 (Mali-G715) in Chrome, the phone town at a quarter of its pixels on WebGL2 read a median of 9.0 ms, a 95th percentile of 16.5 ms and a mean of 11.1 ms, and marked nothing. A probe whose checks went on to nine tenths of the frame read the same frames' true finishes at a median of 8.3 ms, a 95th percentile of 12.8 ms and a mean of 9.4 ms, under the line of 10 ms. So the page was not too heavy.
- The checks must each be set by the submit. Checks that each set the next add each timer's delay to the next, and browsers hold a timer that a chain of more than five timers set for 4 ms at least. Set that way, the sixth check ran at 12 ms or later at 60 Hz. On the Pixel 9, 8 to 13 of each quarter second's 15 frames then read as a whole frame, and the longest run of headroom was 3.9 s. A unit test with timers that run late and chains that wait 4 ms reads a frame that finished at 9.6 ms at 13.5 ms with the chain, and inside the next step with checks set by the submit.
- What the WebGL2 rule promises. Half the frames or more finish within 60% of the budget. With a preset that costs up to half again as much, they finish within 90% of it. The readings cannot tell how late the other frames finish.
- So the WebGL2 rule can mark a load that WebGPU refuses. A window of 8 frames at 6 ms and 7 at 16.6 ms holds headroom on WebGL2, but its mean of 11 ms fails on WebGPU. The heavy frames of the next preset would then miss their refresh. On the Pixel 9 the true mean of 9.4 ms sat under the line as well, so there the next preset holds 90% of the target, as on WebGPU.
- A mark that the next preset cannot hold costs one calibration at the next start. That run measures the next preset, keeps the stored one, and doubles the waits before the next run.
- The watch judges the GPU's work over the whole 30 s because hitches come on real phones. On the Pixel 9 on WebGPU, the light phone town had a mean delay of 7.6 ms, and 1 quarter second in 148 went over the line, at 10.8 ms. A watch that ended at any such quarter second kept 30 s about 44% of the time. The cap of 1 in 20 lets such hitches through, and stops quarter seconds that switch between 95% and 20% of the budget, whose mean of 57.5% is inside the line, though every other one of them would miss with a preset half again as heavy. On WebGL2 it stops quarter seconds that switch between 14 of 15 frames late and none, whose share of late frames is 47%.
- On a Galaxy S25 (Adreno 830) in Chrome, at 30 Hz, the governor's walk down and back up passed 3 of 3 with the steps and 3 of 3 with the one check, in turns, each with its 12 steps back to the top at 47 s. After the load, the GPU delay read 6.3 ms with the steps and 16.2 ms with the one check, which landed half way through the 33 ms frame. On a Mac with an Apple GPU the walks failed with both, from GPU work of another program that the queue's gate cannot see, so the phone gave the comparison.
- Age. A start calibrates again once the result is 4 weeks old and 5 starts have run it. Four weeks is the time between two releases of Chrome: drivers, ANGLE and the shader compilers change a device's speed on that scale. The count keeps a visitor who comes once a month from calibrating at every visit. This run can go down. A result stored before the count began takes its age from the first start that reads it.
- Back-off. A calibration again that ends at the preset that it began from, gives no result, or runs out of time doubles both waits for the next one: 60 s of headroom, or 8 weeks and 10 starts, up to 16 times (8 minutes, 64 weeks and 80 starts). A run that moves the preset ends the back-off. A run that gives no result, such as one that the player's pick ends, keeps the stored preset, as a frozen trial does. One whose time ends first keeps the last preset that held, with no repeat. A run whose page vanished rests as rule 14 says, and then keeps the preset that it began from, with the rounds that measured it, and backs off as a run with no result does. Rule 14 forbids a vanished page to change a preset for good, so a heavier preset that held before the page vanished is not kept.
- Never: a preset that the page names, `?preset=`, hold mode, a replay, the player's pick, a start after a crash, and a start that rests after a page that vanished. `engine.mode.calibrates` is true in a start that calibrates again, and the card shows as at a first run.

The store keeps the time of the result, the starts that ran it, the mark, the count of runs that changed nothing, and while a run goes on the preset that it began from (`page/calibration-store.ts`). Its tests cover a climb after headroom, no run without the mark, the back-off, a run that gives no result, a run whose page vanished, a run for age that goes down, and a fixed preset, a replay and a start after a crash that never run again.

## The times

| Part | Time | Why |
| --- | --- | --- |
| Warm-up of the first preset | 0.5 s | Before play the scene has already settled, so no busy first seconds of play need covering |
| Frames after a switch, before its window | 0.25 s | A new pixel ratio and shadow map need a few frames |
| Window of each preset | 0.75 s | 45 frames at the target |
| Limit | 6 s | A climb from Low to High has room for one retry at any step |

From these parts follows how long a settled scene calibrates, with the time of a switch and its first frames on top:

| Device | Trials | Time |
| --- | --- | --- |
| Weak phone: misses at Low | Low once, twice when it misses by a little | 1.5 or 2.5 s |
| Middle phone: holds Low, misses at Medium | Low, then Medium once or twice | 2.5 or 3.5 s and one switch |
| Strong phone: holds High | Low, Medium and High | 3.5 s and two switches |
| Desktop that holds High | High | 1.5 s |
| Desktop that misses High and holds Medium | High once or twice, then Medium | 2.5 or 3.5 s and one switch |
| Desktop that holds only Low | High and Medium once or twice each, then Low | 3.5 to 5.5 s and two switches |

The reading of the display, 1.2 s at most where the setup was too short for it, counts too.

These runs measured Creek on an Apple M3 Max in Chrome 156, at the head of this change. Each run was a first run with fresh shaders, and the job queue held the machine quiet. Two WebGPU loads at the large canvas before and after each group read the GPU's clock state. The large-canvas rows ran in its fast state. The other rows read the same in its fast and middle states:

| Canvas | GPU path | Runs | Preset | Time used of 6 s | Rounds |
| --- | --- | --- | --- | --- | --- |
| Desktop, 1440 by 900 at a pixel ratio of 2 | WebGPU | 5 | Low, 5 of 5 | 4.4 to 4.5 s | High 17 to 18 fps once, Medium 19 to 20, Low 57 to 60 |
| Desktop, 1440 by 900 at a pixel ratio of 2 | WebGL2 | 10 | Low, 10 of 10 | 4.0 to 4.3 s | Medium 11 to 12 once, Low 43 to 52 twice |
| Desktop, 1280 by 720 at a pixel ratio of 1 | WebGPU | 5 | Low, 5 of 5 | 4.1 s | High 34 to 35 once, Medium 28 to 31, Low 60 |
| Desktop, 1280 by 720 at a pixel ratio of 1 | WebGL2 | 5 | Low, 5 of 5 | 2.9 to 3.0 s | Medium 20 to 22 once, Low 60 |
| Phone size on a Mac with an Apple GPU, near the line, 500 by 1110 at 2 | WebGPU | 10 | Low, 10 of 10 | 3.8 to 4.9 s | Low 52 to 57, Medium 47 to 54 twice |
| Phone size on a Mac with an Apple GPU, near the line, 360 by 780 at 1 | WebGL2 | 20 | Low, 20 of 20 | 3.8 to 4.0 s | Low 60, Medium 46 to 51 twice |

No run was unfinished, and no switch built a pipeline, since the load builds the presets on both sides of the start. A switch takes 0.16 to 0.27 s at the phone sizes and 0.25 to 0.40 s at the large canvas, for its targets.

Near the line on WebGPU, Medium reads 47 to 55 against its pass line of 54, so the result splits between Low and Medium. Of 5 earlier quiet loads at this size, 3 ended at Medium.

The GPU's clock state moves these figures by up to 3 times at the large canvas. With the same build, WebGPU drew High at 4 to 9 frames a second and Low at 21 to 31 in its slowest state, and High at 17 to 18 and Low at 60 in its fast one. Figures from a Mac with an Apple GPU name the state they ran in.

| Calibrating again | Value | Why |
| --- | --- | --- |
| Headroom that marks a result | 30 s | The governor's trial of a step up, which covers the heat that slowed an iPad 9 to 15 s after a step |
| GPU work over the 30 s | A mean GPU time within 60% of the budget where the GPU times its frames, from 60 timed frames or more; else a mean delay, less the report delay, within it on WebGPU, and half the frames within it on WebGL2 | One preset up costs up to half again as much, and still holds 90% of the target. On WebGL2 a late frame reads as a whole frame, so the median stands in for the mean |
| Quarter seconds over that line in the 30 s | 1 in 20 at most, and the last 2 s never over it together | A hitch passes; frames that switch between heavy and light, and a lasting rise at the end, do not hide in the average |
| Report delay | The least of 5 times of work that asks the GPU for nothing, on an idle thread, never more than a real frame's delay, and at most a tenth of the budget | The news of a finish is no work of the GPU: on the Pixel 9 the delay held 4 to 5 ms more than the GPU time, of a 16.7 ms frame |
| Age of a result | 4 weeks | The time between two releases of Chrome, whose drivers and compilers change a device's speed |
| Starts that ran a result | 5 | A monthly visitor does not calibrate at every visit |
| Back-off | Twice the waits per run that changed nothing, 16 times at most | A device at its true preset stops paying for runs |

## In an app

The app calibrates by default, as the web does. An app that names a preset gets that preset and no calibration.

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

## What browsers do with the note

A small page held the note and worked for most of each frame, as a game does. Each row names a way to leave it, what the next page in that tab found, and how the browser named that load.

| What happened | Chromium 153, computer | Firefox 155, computer | WebKit 26.6, computer |
| --- | --- | --- | --- |
| The page reloads itself | gone, 10 of 10 | gone, 10 of 10 | gone, 10 of 10 |
| The player reloads the page | gone, 10 of 10 | gone, 10 of 10 | gone, 10 of 10 |
| A link to a page of the same site | gone, 10 of 10 | gone, 10 of 10 | gone, 10 of 10 |
| Another site, and back | gone, 5 of 5 | gone, 5 of 5 | stays, 5 of 5, `back_forward` |
| The tab closes, a new tab opens | gone, 5 of 5 | gone, 5 of 5 | gone, 5 of 5 |
| A portal removes the game's frame and opens it again | gone, 10 of 10 | gone, 10 of 10 | gone, 10 of 10 |
| A window that the game opened loads the game later | stays, 5 of 5, `navigate` | stays, 5 of 5, `navigate` | stays, 5 of 5, `navigate` |
| The browser throws a hidden tab away | gone, 5 of 5, `back_forward` | not tested | not tested |
| The browser quits, or is killed, and restores its tabs | stays, 6 of 6, `back_forward` | not tested | not tested |
| The page dies, and the player reloads | stays, 5 of 5, `reload` | not tested | not tested |

WebKit moves a tab to another process when it goes to another site, and then loses what the page changed as it left. A player who comes back and reloads before the game's script has run even gives the picture of a death. So no rule on the note and the kind of load is sure in every browser.

The same small page ran on two real phones. The table counts the tries in which the next page in that tab gave an answer. Other tries gave none. In one of them full memory seems to have ended Chrome itself, and what the next start finds then is not measured.

| What happened | Chrome 152 on a Pixel 9 | Safari on an iPhone 17 Pro |
| --- | --- | --- |
| The page dies from full memory | stays, 3 of 3, `reload` | stays, 2 of 2, `back_forward` |
| The page dies at Chrome's own crash address | stays, 4 of 4, `reload` | does not exist |
| The phone throws a hidden tab away | gone, 3 of 3, `back_forward` | not tested |
| The page reloads itself | gone, 5 of 5 | not tested |
| Another site, and back | not measured: the back key left Chrome | not tested |
| A swipe in the app switcher, or a close in the tab overview | gone, 6 of 6 | not tested |

On the Pixel 9 the page took its note out as it left for another site, 7 of 7. So a start after the way back would find none, but no try showed that.

The browser test of the engine kills a real tab in Chromium, and a new tab stands in for the dead one. So that test sets the kind of load, `reload`, itself.

## Where the notes can be wrong

Each of these costs one lighter start for nothing, or leaves a heavy preset in place. None changes the stored preset.

- The end had another cause. The browser can end a page that hangs, or one page of many when another app needs the memory. The engine also cannot tell memory that the game's own code fills from memory of the preset.
- A game that always dies late in play at the stored preset never settles. Each reload of the dead page gives one start at the preset below, and the start after it runs the stored one again. This holds on an Android phone, on an iPhone, and on a computer whose player reloads the dead page. A later sure sign in Chromium would change it there, and not on an iPhone.
- A game that dies late in play at both presets does the same. The death at the lighter one counts nothing, and the stored one runs again.
- The player closes the dead tab and opens the game in a new one. Nobody sees a death later in play then, so the heavy preset runs at every start.
- A portal shows the game in a frame, and the game dies there. A page in a frame names its own kind of load, and no test shows which one a portal's reload gives it. Where it is `navigate`, the death counts nothing, and the heavy preset runs again.
- A start that names its preset, with the page's option or `?preset=`, loads no calibration file and leaves an old note in the tab. A later start can then take it for a death.
- Two windows open the same game at once. The second start finds the crash note of the first, which still starts, and takes it for a page that vanished.

## Alternatives rejected

- A wait of 30 s before play for a scene that still loads. The player sees no sign of what the game waits for.
- Ten seconds that include the load. A slow download would eat them, and the player would wait at each start for a result that never comes.
- A margin for heat, such as one preset below the last that held. The owner ruled it out: the governor handles heat during play.
- The check's result for a week, and the check during play beside the calibration. The player's preset would change on its own later, and two measurements would answer one question.
- Loading a heavier preset in the background during play, for the next start. The owner ruled it out.
- A second measurement of a lowered result at the next start, as D-471 asks of the check. A strong phone that was busy at its first run plays at a lighter preset until play shows lasting headroom or the result is old. A run whose time ended first measured no miss, so it calibrates again.
- A switch to a heavier preset during play once headroom shows. The owner ruled it out: the picture would change in the middle of play, and the switch would build shaders then. The mark waits for the next start.
- The GPU's own time from timer queries as the sign of headroom, or as the finish time on WebGL2. It measures how long the GPU worked on a frame, not when the frame finished, and its result comes back frames after the finish is recorded. Most phones do not offer it on WebGL2. The completion's delay that the governor reads exists on every device, and on WebGL2 the fence's early check gives it a sound bound.
- A calibration again at every start, or at a fixed count of starts without a back-off. A device at its true preset would pay for a run each time, which the back-off ends.
- A call that calibrates once more, for a button in the settings. The player's pick corrects a wrong result, and headroom and age correct the stored one.
- The work of a frame as the measure on a slow display. Saving power also lowers the GPU's clock, and many browsers give no GPU time.
- The user agent and the kind of device as the sign that a note tells the truth. A Chrome window inside another app has Chrome's user agent, and it closes with no word to the page.
- A preset that becomes final after the second page that vanished. Two normal closes would do the same.
- A sure sign in Chromium alone, from the play note and a load by `reload`. No normal leave gave that picture there. It needs more proof on phones, and Safari, where memory is shortest, would gain nothing. It can come as a change of its own.
- The length of the tab's history, to tell a death in Safari from a visit to another site. A player who goes back to a search page and forward again leaves the length as it was.
- Trials with the settings fixed at the start left as they were. The result would be too heavy for the next start, whose shadows and anti-aliasing cost more than the trial's.

## Consequences

- `sketch/calibration.ts`, `quality/check.ts` (times, and the waits of a calibration again) and `quality/chooser.ts` (`calibrationCeiling`).
- `quality/headroom.ts`: the watch for lasting headroom. The governor's loop reads its windows for the watch also while the governor is off, on a start that watches.
- `page/calibration-store.ts`, `page/calibration-progress.ts` and `page/calibration-screen.ts`. The calibration's code and its card load only on a start that calibrates. `page/first-run.ts` holds the store, the progress report and the play note together, and the page loads it only in a game that asks for a calibration. Without that file, a start reads no result, calibrates nothing and runs the device's preset, which can be heavier than the stored one. It stores nothing, so the next start finds the result again.
- `page/play-note.ts`: the note of a game in front of the player. `page/first-run.ts` holds it too.
- `quality/presets.ts`: settings that change with the preset. `page/limits.ts`: the outputs of every anti-aliasing mode. `lights.rs`: a new default reaches the lights that follow it.
- `probes.rs`: a frame that draws nothing leaves a probe's capture waiting.
- The calibration sees the view that the setup leaves, or the one on screen at the sketch's call. The guide tells a game to show its busiest view.
- It is the only measurement of a preset that the engine chose, on every kind of device. Nothing lets the player skip it. A player who leaves starts it again at the next run.
- A preset that the sketch asks for ends the calibration with no result, before play too, and is stored as the pick. One that the setup asks for lets none begin.
- `engine.swapScene` throws E1427 while the calibration measures, and the calibration goes on. A swap before it begins changes the scene that it measures.
- The signal is `engine.settleAfter`, which games name their later loads with already. A second call that says that the scene is ready would say the same.
- It never runs with a preset that the page or `?preset=` names, after a pick, in hold mode, in a replay, or on the start after a crash.
- `page/preset-store.ts` keeps the player's pick. The check's store, its timings, the `presetCheck` option and the `?preset-check=` switch are gone.
- Docs: [The calibration](../../docs/concepts/quality-presets.md#the-calibration).

## Open

- A device that needs seconds for one frame gets no measurement of even the first preset in 6 seconds. The store then keeps nothing, and each start calibrates again.
