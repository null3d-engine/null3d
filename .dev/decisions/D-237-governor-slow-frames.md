# D-237: The governor judges slow frames, and undoes a step down that slowed them

Status: decided, and every rule built. Rules 1, 2 and 3 are in `packages/engine/src/quality/governor.ts`. `page/capabilities.ts` reads the software renderer's name, and `sketch/runner.ts` gives it to the governor. Rule 2 is task M3-R2. Rules 1 and 3 are task M3-R20, with the page test in every thread mode and the governor's stress test. Tasks: M3-R2, M3-R20.

Rule 4 is built in the same file. It came from CI's memory test, whose pages kept a render scale below the whole for life. The owner may revisit it.

Rule 2's reference, the frame time just before a step, came from the stress test's walk on the Mac. The owner may revisit it.

Summary: The governor counts a gap between frames as a pause only while no frame was drawing, and a held frame counts as a frame of its length. A step down whose frames come a tenth slower than the frames just before it is undone, and its level closes for a wait that starts at 10 s. A device that draws on the CPU keeps the whole render scale once a step below it does not pay. A held frame of the start or of a load is a pause, and so is a frame that makes its own GPU resources or builds its pipelines.

## Question

With D-236's faster final pass, the pixel ratio test of `tests/image/resize.spec.ts` fails on CI's software GPU. A resize back at the screen's ratio of 2 waits past its 30 s. One runner timed browser shard 30 at the commit before D-236 and at the commit after, in turn. It logged the page's render scale and frame rate once a second. Why does the faster commit make this test slower, when its shard runs faster as a whole?

Later, the memory test of `tests/image/destroy-memory.spec.ts` loads and destroys models 400 times. On CI's software GPU, about one page in five kept a render scale of 0.95 for its whole life, and took two to four times as long. Why did rule 2 not take that step back?

Later again, the governor's stress test failed its walk on the Mac's GPU on both paths: the first step down was undone and taken again. Why did a step that changes nothing fail its trial?

## Data

Diagnostic run 40032826932 ran on one runner, on branch `diag/resize-ab`, which never lands. It ran the pixel ratio test's five WebGPU thread modes, twice for each commit. The page used the `high` preset, whose lowest render scale is 0.75.

| Commit | Render scale | Seconds logged | Frames a second, median | Longest frame in a second, median and most |
| --- | --- | --- | --- | --- |
| b9fc91903, before D-236 | 1.00 in every test | 319 | 0.5 | 2.1 s, 9.5 s |
| 16628a5dd, after D-236 | 1.00, until the governor's step | 35 | 2.2 | 0.6 s, 1.2 s |
| 16628a5dd, after D-236 | 0.95, from the step to the test's end | 210 | 0.3 | 3.3 s, 10.2 s |

| Commit | Resizes at ratio 2 | Mean | Longest | Tests failed |
| --- | --- | --- | --- | --- |
| b9fc91903 | 30 | 13.3 s | 20.1 s | 0 of 10 |
| 16628a5dd | 28 | 21.4 s | 30.0 s, the test's limit | 2 of 10 |

Each of the ten tests at 16628a5dd stepped to 0.95 once and never stepped again. None of the ten at b9fc91903 stepped at all. Run 40028158368, of the same kind, ran on another runner and showed the same split. There, resizes at ratio 2 took 13 to 17 s on average at 16628a5dd, and 8 to 9 s at b9fc91903.

How the data was produced: a patch to the resize page made the quality sketch post `quality.renderScale`, its frame rate and its longest frame once a second. The test wrote them beside the time of each resize. The page used the build files of each commit's own CI run, 40019735250 and 40022423739.

### The held frames of the start

Trials on branch `ci/governor-trial`, which never lands, ran the memory test alone in each of 20 CI jobs, with the governor on. Each run drew 40 pages, on both GPU paths, each first in a fresh browser. A log in the governor recorded each step down with the frames that gave it, each trial's verdict, and the scene's loading state.

| Run | Governor | Pages kept below the whole scale | Seconds a round from round 10 to 400, WebGPU | Seconds a round from round 10 to 400, WebGL2 |
| --- | --- | --- | --- | --- |
| 46289273975 | main's | 8 of 40 | 0.23 to 0.34, and 0.59 to 1.52 in the 6 kept below | 0.19 to 0.23, and 0.55 to 0.56 in the 2 kept below |
| 46291501310 | the grace and the load's end rules of rule 4 | 0 of 40 | 0.21 to 0.34 | 0.18 to 0.24 |
| 46292638314 | the above, with the load's end on every window too | 2 of 40 | 0.23 to 0.43, and 0.62 and 0.83 in 2 whose trials waited on loads | 0.18 to 0.33, and 0.56 in 1 |
| 46294727813 | rule 4, with the settle time after a step skipped too | 0 of 40 | 0.28 to 0.34 | 0.21 to 0.24 |
| 46305318884 | rule 4 | 0 of 40 | 0.23 to 0.35 | 0.18 to 0.25 |
| 46307553799 | rule 4, with rule 2's reference the median of the four windows | 0 of 40 | 0.23 to 0.34 | 0.19 to 0.24 |
| 46310550837 | rule 4, with rule 2's reference the capped mean of the last three windows | 0 of 40 | 0.22 to 0.34 | 0.18 to 0.24 |
| 46312239838 | rule 4, with rule 2's reference as built | 0 of 40 | 0.23 to 0.34 | 0.18 to 0.24 |

Two other runs held the scale with the governor off. At 0.95, 20 of 20 pages were slow (run 46286548419). At the whole scale, 20 of 20 were normal (run 46286346007).

### The walk's first step

The walk loads the sketch's thread with a spin of two frame budgets in every frame, a load that no setting lightens. Its first step is a step of the sketch's budget, which changes nothing in the frame time. A log in the governor recorded every judged window and every step on this Mac's GPU, in a quiet slot of the job queue, on main's code.

| Path | Windows of the second that gave the step, ms | Its mean | The trial's second | Verdict |
| --- | --- | --- | --- | --- |
| WebGL2 | 27.4, 47.2, 47.2, 42.0 | 41.0 ms | 46.2 ms, 12.8% slower | undone, and taken again 10.7 s later |
| WebGPU | 21.5, 47.2, 47.2, 44.4 | 40.1 ms | 42.5 ms, 5.9% slower | kept |

The first window of each second began before the load did. Under the steady load, the walk's 25 pairs of a second and the second judged after the settle time differed by at most 8.6% (WebGL2).

## Findings

- Without rule 1, `GovernorLoop.frame` starts the windows again when a frame comes `GAP_MS` or more after the one before (`packages/engine/src/quality/governor.ts`). That is half a second, and the rule is right after a pause in play. But a gap alone cannot tell a pause from a frame that took that long. So a page below about two frames a second is never judged. It never steps down, and once it is there, it never steps up.
- With the upscale's loops in every final pass build (b9fc91903), the page draws below that line from its first frame, and the governor never acts. D-236 makes the frames at the whole scale about four times faster. That puts the page above the line, so the governor judges it and steps down.
- The step to 0.95 turns on the two-step pass. On the software GPU, its upscale costs several times what a twentieth of the canvas's width and height saves. Without rule 2, the governor assumes that each step down makes the frames cheaper, and it never checks that a step helped. Its steps up are on trial (`FAILED_RAISE_MS`), and without rule 2 its steps down are not.
- CI's software GPU shows the fault, and it stands for the case that matters to users: a browser that draws on its software renderer, as Chrome does where it blocks a GPU. The same trap also waits on any device where one step costs more than it saves.
- The resize test checks buffer sizes, which no render scale changes. So it keeps the whole scale and turns the governor off, and the rules below deal with the fault itself.
- In each of the 8 pages that main's governor kept below the whole scale, the first step came from one held frame of 0.75 to 2.3 s. That frame filled the second that the step judged, so it was the trial's reference. The next second at 0.95 averaged 0.12 to 1.0 s, shorter than it, so the trial passed. Yet the two-step upscale made the frames of play two to four times slower.
- The step to 0.90 then failed, rule 3 closed the scale, and the undo left it at 0.95. In the other 32 pages the first trial failed, and the scale closed at the whole.
- Five of those 8 held frames began in the grace after the first frame. The grace kept back every window that ended in it, but it judged a held frame that ended after it as a whole. Two began while textures waited to upload, and the check at the gap's end came after the load had ended. One began at the frame that saw the load end, which carries the finished uploads.
- With the grace rule and the check at the gap's end (run 46291501310), 17 WebGPU pages still stepped first from a held frame, of 0.75 to 1.33 s. Each of the 17 began at the frame that saw the load end. The thread that draws was building pipelines at only 1 of them.
- The memory test loads textures in every round. With the load's end applied to every window as well (run 46292638314), most windows fell in a load, and a window of a load started the windows again without checking a step's trial. So 21 of 40 pages kept a step on trial for 6 to 326 s, and 2 never decided it and ended at 0.95. In run 46291501310 no trial took over 6 s.
- A version of rule 4 also skipped a held frame that began in the settle time after a step. The first frame after a step begins at the step, so the trial's verdict then came from the second frame. A page whose frames took over about 2 s reached the 4 s bound with no judged second, and lost every step, even one that made each frame faster. A software device then closed its scale.
- The review's replay of held frames that each step makes a tenth faster showed it. Main walked down to 0.5 with frames of up to 3.5 s; that version only with frames of up to 1.9 s. The trap needs no such skip: each of its steps came from a frame of the grace or of a load.

- A load that starts within the second that gives a step fills only part of that second. Its mean then understates the load, and the first second after the step, as heavy as the load, reads as the step's cost. The walk's undone step changed nothing, yet its trial read 12.8%. The undo closes the level for 10 s, so a device whose scene grows heavier at once waits that long for the step it needs.
- The mean of that second's last two windows holds the load. In each of the walk's 22 logged first steps that chose the rule, the load filled at least the second's last half. In 20 only the first window came before the load. In 2, the first two windows did: their frames were just over the budget, so the second missed with the load in its last half alone. The slower of the second's mean and the mean of its last two windows, the slower of the two counted at no more than five fourths of the faster, gave 44.6 ms in the WebGL2 walk, so the trial's 46.2 ms read 3.6% and held. Over the 22 first steps the worst trial read 6.3%, and the cap changed none of them.
- Under the steady load, 74 of the walk's 75 logged pairs of a second and the second judged after the settle time read under 10% against this reference. The other read 110.0%, and 110.2% against the second's mean alone, so the pair fails on main too. A replay of a 45 ms load starting at 13 phases of a window undid the step in 9 with the whole second's mean, and in none with this reference.
- The cap keeps one slow window, as a hitch makes, from raising the reference by more than an eighth of the faster window, so the second's mean decides a hitch, as on main. In the review's probe, base windows of 20 ms with a hitch in the last, a step that doubles the frames on a software device was kept only from a hitch of 100 ms, as on main, and a step that triples them never.
- The rule was picked from those 22 first steps, the 75 steady pairs and the probe, after three other picks on the same data. Runs that played no part in the pick then tested it: a batch on the Mac's GPU, where the walk passed 4 of 4 runs and the hold 4 of 4, and the memory test's CI trial. That batch's log held 4 first steps, each with at most one window before the load: the worst trial read 6.7% against this reference, and 3 of the 4 read over 10% against the second's mean alone. None of its 24 trials failed. No first step there filled only the last half, so that case rests on the 2 steps that chose the rule and on a unit test.
- Four versions of this rule came before it. The mean of the second's last half, uncapped, rises by half of any one slow window. In the review's probe, a step that doubled the frames on a software device was kept from a hitch of 60 ms, and rule 3 then kept it for the page's life, the memory test's trap by another door.
- The median of the four windows takes, in a load's first second, the load's faster windows. 3 of the 22 first steps read over 10% against it, and on the Mac's GPU it passed 4 of 6 walks. The faster of the last two windows is biased low the same way: 2 of the 22 read over 10%, up to 15.5%.
- The mean of the last three windows, each counted at no more than five fourths of their median, takes in a window from before the load when the load fills only the last half. 2 of the 22 read over 10%, up to 25.3%, and it passed 3 of 5 walks on the Mac's GPU. Those 2 first steps came from that batch.
- On a software device, the review then found two seconds that still keep a step that doubles the frames, and rule 3 keeps such a step for life. In one, the last two windows are slow (20, 20, 40 and 40 ms): the cap limits one slow window, not two, so the last half reads as a load. Main takes that step back. In the other, the oldest window carries the frame that waited through a load. In the memory test's trial with this rule (run 46312239838), 7 of 36 first steps had a reference 1.3 to 17 times the frames of play. One page's windows were 1766, 194, 417 and 35 ms, against frames of about 35 ms. Main keeps that step too.
- Those trials came back only because the memory test loads in every round, so they ran out at the 4 s bound. Taking the faster of the second's mean and its capped last half undoes the doubling step in both seconds. In the review's probe it changed no verdict for a step that costs nothing, and no first verdict of run 46312239838 depends on it: 2 failed on a slower second and 34 ran out at the bound.
- The frame that first draws a load's content can come one sketch frame after the frame that saw the load end. In run 46317791968, copy 3 on WebGPU, textures waited to upload until the frame at 5292 ms and the load ended at 5301 ms. The held frame of 841 ms began at 5365 ms, after the sketch stepped once more in between, so the load's last frame was three calls back and the load tests of rule 4 read nothing. That frame's GPU busy time is its whole length (840,690 µs), so its own draw held the thread of the sketch, and no pipeline was building when the gap was judged. The memory test loads three models in every round and draws their meshes for the first time that round, and a software GPU compiles a mesh's first draw in 0.53 to 0.83 s (the implementation notes). The frame was the only judged held frame of a load's aftermath among the 144 first steps of the four trials (runs 46305318884, 46310550837, 46312239838 and 46317791968); every other held frame began in the grace or in a load.
- The load test read only the texture-wait flag and the two frames before a held frame. A first use can fall later: the engine makes the GPU resources of new content in the frame that draws it first, and builds a new pipeline in the frame that first needs it. The thread that draws reports either case in one control slot (`Slot.GpuFirstUse`), and the governor treats the frame, and the held frame that continues its work, as part of the content or setting that arrived. A frame that makes no such resource is judged as before, so a page whose frames are slow for its setting still steps down, and a page that streams content now and then still walks down between its loads.

## Decision

1. A gap counts as a pause only when no frame was drawing during it. A frame that the GPU or the thread that draws held for half a second or more counts as a frame of that length. It fills the windows it spans, so one 3 s frame makes a whole second of windows that missed. The completed frames' busy time, which the metrics rings hold, tells the two cases apart. After a pause, the frame that ends the gap was quick; after a slow frame, it was not. This holds in every thread mode, though the wait can fall before the submit as well as after it.

   A frame that the GPU still holds has no busy time. No completion is recorded until the GPU finishes the frame. A frame held far longer than the recent ones is given up without one. So a frame presented since the last call, with no completion after it, was drawing through the whole gap. The engine's own first frames leave no completion record, so the absence says nothing until one has come. CI's software renderer needs the absence signal. It gives up the completion of its first slow frame, so the busy time alone reads the gap as a pause. A resume of the page also explains a gap, and is no frame of the page's. The page's visibility listener counts resumes, and the governor treats the first gap after one as a pause.

   The records of a frame that spanned a gap, an interval of half a second or more, stay out of the windows. The thread that presents and the GPU's completion can write them after the frame that judged the gap. Then they fell in the next window, which counted a held frame twice and a frame that waited through a load as a frame of play. In the memory test's trial (run 46312239838), the first window after one load read 1766 ms, the load's gap, with a GPU delay of 2.1 s. The loop leaves such a record out wherever it lands, and still reads its busy time and its count for the absence signal. Four trials before the fix had 12 to 15 windows of play that read half a second or more, 54 of the 56 the first window after a gap. The trial with it (run 46317791968, which also carried the stress test walk's change to rule 2's reference) had none, and 0 of 40 pages kept a scale below the whole.
2. A step down is on trial, as a step up is. When the governor judges again after the settle time, it compares the mean frame time of the new setting's first second with the frame time just before the step: the slower of the mean of the second that caused the step and the mean of that second's last two windows, the slower of the two counted at no more than five fourths of the faster (`REFERENCE_CAP_PERCENT`). A load that starts within that second fills its last half, so the reference holds the load, while one slow window, as a hitch makes, raises it by an eighth at most. If the new frames came a tenth slower or more (`LOWER_LOSS_PERCENT`), it takes the step back at once. A step that changes nothing stays: a step that saves little shows no gain within one second's noise, and the walk down passes through such steps. The level below then closes: no step down into it until a wait has passed. The wait starts at 10 s (`FLOOR_AFTER_MS`) and doubles with each failed step into it, up to the longest wait of a step up. A step that held is kept, and its level's wait starts again from the shortest.

   During a trial the page draws at the new setting for the settle time and one second of frames, about two seconds at the target rate, before the governor judges it. On a page whose frames take seconds, the trial lasts as long as those first frames. If the step made the frames slower, the user sees that slower setting for the trial's length, and the governor then takes the step back.

   A trial in which no second of frames is judged within 4 s (`LOWER_TRIAL_MS`: the settle time and three seconds) also fails: the frames before the step were judged, so they came faster than the frames after it. The frame loop checks the bound at each gap, through `Governor.gap`. A pause in play during a trial fails it too, and the short first wait lets the governor try the step again soon. This needs no change to the gap rule, and it frees the page in the data above.
3. A device that draws on the CPU keeps the whole render scale once a step below it failed. A software renderer's upscale is a full pass over the canvas. One step of scale saves a twentieth of the width and height. On CI's software GPU the upscale costs several times what the step saves (the data above). Rule 2 alone would still try that step after each wait. Each try costs the slow frames that the trial must watch. The device's reported names say that it draws on the CPU, which rule 14 of AGENTS.md allows for a software renderer. Since a kept step stays there for the page's life, a step of the render scale goes on trial against the faster of the cause second's mean and its capped last half, not the slower. An error that keeps a costly step would last the page's life. An error that takes back a step that pays only keeps the whole scale, the usual right answer for a software renderer.

   The first step below the whole scale is tried, since only a measurement says whether it pays. When the trial takes it back, the render scale closes for the page's life. A software renderer whose step pays keeps walking down, and the levels below it stay open.

4. The frames of the start and of a load are pauses. A held frame that began in the grace after the first frame starts the windows again, as a window there does. So does a held frame during which a load began, one that began while the scene loaded, and one that began at the frame that saw the load end. A frame that made GPU objects or pipelines, or during which the thread that draws built pipelines, is a first use: the thread that draws raises `Slot.GpuFirstUse`, and the governor starts the windows again as it does for a load and treats the held frame that continues that work as part of it. A load's first draw thus belongs to the load even when it falls a frame or more after the last texture finished, and a first use with no load beside it, as a game's new kind of object, belongs with the content that arrived. A window while the scene loads, or while a frame is a first use, is a pause too, so a step on trial still ends at the trial's bound. The trial of a step then compares frames of play with frames of play.

   The first held frame after a step is judged, as before rule 4. So a frame that ends within the trial's bound, 4 s after the step (`LOWER_TRIAL_MS`), still gives the verdict, and a page of such frames keeps a step that pays. Rules 2 and 3 stand as they were. The owner may revisit this rule.

Rule 1 rests on the busy time telling a slow frame from a pause in every thread mode. The modes are pipelined, low latency, single-threaded, drawing on the main thread, and the sketch on the main thread. A worker that draws into the canvas reports its time differently from one that hands the frame back. The trap page below checks every mode. Without that proof, rule 2 would hold alone, with its rule for a trial in which no second is judged.

## Options rejected

A bound on the step in time alone. A scale below the whole that lasts longer than the window that justified it, with no gain in frame time, steps back, and the scene never steps down again. But the comparison needs the frame times that rule 1 makes visible, so a time bound alone cannot see the gain. A scene can also grow heavier later, when a step down would help. A floor whose wait grows fits a real GPU better than a ban for the scene's life. The software renderer closes the scale, because there the upscale's cost is a property of the device and not of the scene.

A software device that never steps below the whole scale. It would end the trap on CI, but it would replace rule 3's measured policy with a new one, and the fault lay in what the measurement compared, not in the policy.

A trial against the shortest or the median of the recent seconds. Before the first step the page has judged no second of play, so the start's frames are all there is to compare with.

A longer grace. On CI's runners the start lasted about 2.4 s after the first frame on WebGL2 and up to 8 s on WebGPU. A fixed time long enough for the slowest would leave a fast device without the governor for seconds, and a load later in play would still give a step.

Pipeline builds as a load. The thread that draws was building pipelines at 1 of the 17 held frames that gave a first step in run 46291501310, and the load's end explains all 17.

The load's end on every window, not only on held frames. In a scene that loads in every round, it left most windows unjudged and kept steps on trial for minutes (run 46292638314). Only a held frame can give a step on its own, so only a held frame needs the rule.

Held frames of the settle time after a step as pauses too. It halved the frame time up to which a slow device keeps a step that pays, from about 4 s to about 2 s, and the trap needs only the grace and the loads.

The slowest window of the second as the reference. It holds the load too, but under the walk's steady load it sat a median 6.3% over the mean, so a step that costs up to about 17% would pass. The walk's steady pairs read at most 2.3% against it.

The mean of the second's last half, uncapped. It holds a load, but one slow window raises it by half its length, so after a hitch of 60 ms on 20 ms windows a step that doubled the frames on a software device passed its trial. Alone, without the second's mean, it was noisier as well: one of the walk's first 25 steady pairs read 13.2% against it.

The median of the four windows. One slow window does not move it, but in a load's first second it takes the load's faster windows. 3 of the walk's 22 first steps read over 10% against it, and the walk passed 4 of 6 runs on the Mac's GPU.

The faster of the last two windows. One slow window cannot raise it, but it takes the faster of two windows of the load: 2 of the 22 first steps read over 10% against it.

The mean of the last three windows, each capped at five fourths of their median. It holds a load that fills three windows, but when the load fills only the last half, it takes in a window from before the load: 2 of the 22 first steps read over 10%, and the walk passed 3 of 5 runs on the Mac's GPU.

A looser threshold. A trial at 125% would keep the walk's step, but it would also keep every step that costs a tenth to a quarter, under a steady load as well.

## Tests

- Unit tests in `packages/engine/src/quality/governor.test.ts`:
  - Frames 3.3 s apart with a busy GPU are judged, and step down. The frame that began in the grace is not; the one after it is.
  - A gap of 3.3 s with an idle GPU still starts the windows again, so a pause stays a pause.
  - A single held frame under a second takes no step, since the fast windows of that second save it.
  - A step down is taken back at the first held frame after it, before the trial's time runs out.
  - The same, with a 900 ms first frame: the return comes within that second, before the trial's bound.
  - A frame that the thread that draws presented, with no completion after it, is judged as a held frame.
  - A gap after the page shows again starts the windows, whatever the rings hold.
  - No held-frame step comes before the engine's first completion record.
  - A software device keeps the whole scale after a step below it failed, however long the slow frames last.
  - A software device steps below the whole scale while the steps pay.
  - A step down whose next second is slower is undone, and its level closes. The wait doubles on a second failure.
  - A step down whose next second is no slower is kept.
  - A step taken as a load starts, whose next second is as heavy as the load, is kept, and the next step follows.
  - On a software device, a step that doubles the frames is taken back, though the second that gave it ended on a slow window.
  - A step taken as a load starts is kept, though the load's three windows lie a fifth apart. The median of the four windows and the faster of the last two fail this test.
  - A step taken as a load starts half-way through the second is kept. The median of the four windows and the capped mean of the last three fail this test.
  - On a software device, a step that doubles the frames is taken back, though the last two windows of the second that gave it were slow.
  - On a software device, a step that doubles the frames is taken back, though the oldest window of the second that gave it carried a load's frame of 908 ms.
  - A step into a level that held sets its wait to the shortest again.
  - A step down after which no second of frames is judged before the trial ends is undone.
  - A held frame of the start takes no step, so the step goes on trial against frames of play. On a software device whose step doubles the frame time, the trial takes it back and the scale stays whole.
  - No held frame while the scene loads, nor one that began while it loaded or at the frame that saw it end, takes a step; the next held frame does.
  - A held frame that began while the scene loaded, and ended after it, takes no step.
  - A step on trial when the scene starts to load comes back at the trial's bound, with no second judged.
  - On a page of 3 s frames whose every step makes the frames a tenth faster, the governor walks down on a real GPU and on a software device.
- The memory test's trials on CI (the data above). With rule 4 as first built (run 46294727813), every page's first step came from frames of play, against a second of 18 to 96 ms, and no trial lasted over 4.5 s. Each of the 40 trials failed, 3 on a slower second and 37 at the bound while textures loaded, and the scale closed at the whole.
  With rule 4 as it stands (run 46305318884), 0 of 40 pages kept a scale below the whole. All 37 first steps came from windows of play, against a second of 18 to 91 ms, and no trial lasted over 4.7 s.
  With rule 2's reference as built as well (run 46312239838), 0 of 40 pages kept a scale below the whole. All 36 first steps came from windows of play, and no trial lasted over 4.7 s. Two earlier picks of that reference gave 0 of 40 too: the median of the four windows (run 46307553799) and the capped mean of the last three (run 46310550837).
- The governor's stress test on the Mac's GPU with rule 4, in a quiet slot of the job queue. The hold stage passed on both GPU paths: the render scale fell until the frames held their rate. The walk stage failed on both paths, with an extra undo and retake of its first budget step. Main's governor failed the walk the same way, with the same steps, in the next quiet slot, so that failure is not rule 4's.
- The trap page (`tests/pages/governor-trap.ts`, `tests/image/governor-trap.spec.ts`): a light scene whose canvas the page tunes until its whole scale draws over the target rate. It runs in every thread mode, on both GPU paths of a software renderer. The governor must step below the whole scale once, judge the slow frames after it, and return to the whole scale without another step down.

  All ten runs passed on the Mac's software renderer, in 5.7 minutes. The canvas tuned to 2560 by 1440 pixels. There the whole scale drew 4.5 to 9.9 frames a second, or 101 to 223 ms a frame. The governor stepped about 3 s after it came on. The first frame after the step took 1.25 to 2.42 s, so each trial read a held frame rather than a judged second. The frame counts agree: the return came two or three sketch frames after the step. No run stepped below 0.95, and none changed the scale again in the 16 s that followed.

  CI's software renderer draws the whole scale at about 300 ms a frame and the new setting at about 1.44 s. Its trap runs at `40098254435` show the case that the absence signal covers. With the busy time alone, the return came 5.75 to 5.77 s after the step, four frames later. That is the trial's 4 s bound, not the held frame, because CI gives up the completion of the first slow frame. With the absence signal, the first slow frame is judged, and the return comes one frame after the step.
- The governor's stress test (`tests/pages/governor.ts`): the render scale may change direction no more than twice in the last seconds of its hold. A setting that holds must not swing back and forth.

  On the Mac's GPU, in quiet slots of the job queue, with the reference as built, the walk passed 4 of 4 runs and the hold 4 of 4, two of each on both GPU paths, in a batch that played no part in choosing it. With the uncapped mean of the last half, the walk passed 20 of 21 runs: 8 of 8 on WebGPU and 12 of 13 on WebGL2. With the capped mean of the last three windows it passed 3 of 5, with the median of the four windows 4 of 6, and with the whole second's mean 1 of 6. The governor's log of 15 of the last-half runs held 90 trials, none over 8.3%. Their one failure undid the far cascades' interval step once, in a run without the log. That step's 15 logged trials read a median of 0.7% and at most 7.5%, so the failure was the tail of one second's noise, not the step's cost.

  The check counts changes of direction, not every change of the render scale. The hold walks the scale down one step after another, and a monotone walk is not a flap. A check that called a settled walk a fault would push the next reader to weaken a governor that works.

  Both GPU paths passed on the Mac in a quiet slot, in 2.2 minutes. The hold settled the render scale at 0.55 and changed it no further in the last 15 seconds. The frames held 90% of 60 frames a second in 14 of those seconds on WebGPU and in all 15 on WebGL2.

### What "within a second" means

The line is the one second that the trial judges, not a second of the clock on a page whose frames take longer. The governor judges a second of the new setting's frames (`DROP_AFTER_MS`) after the settle time. The return comes at the first frame it can judge. Its wall time is that frame's length: 1.25 to 2.42 s on the Mac's software renderer, where the frame took that long, and about 1.4 s on CI's.

No sooner return would change what the user sees: the next frame cannot begin before the slow one ends. A verdict before the frame ends would be a guess, and it would undo steps that pay. Where the first frame after the step fits in a second, the return comes within that second: a unit test with a 900 ms first frame checks it.

## Consequences

- Rule 1 changes `GovernorLoop.frame`, which measures the longest busy time of the frames that finished in a gap, and reads a frame presented with no completion after it as a held frame. It also changes `Governor.gap`, which judges a held frame as the windows it spans, and takes a resume of the page for a pause. `SketchRunner` passes the page's resume count to the loop. A held frame after a step down fails the trial at once, before any further step. Ten unit tests in `governor.test.ts` check rules 1 and 3, beside the six of the trial.
- Rule 3 adds `Governor.setSoftware` and the whole scale's closure in `Governor.lower` and `Governor.undoLower`, the name test in `shared/software.ts`, and the device flag that `page/limits.ts` and `sketch/runner.ts` carry to the governor. The draw-path probe reads the same name test, so one place decides what a software renderer is.
- Rule 4 changes `Governor.gap`, which compares a held frame's start with the end of the grace that `Governor.startGrace` keeps, and `GovernorLoop.frame`, which reads the scene's loading at every frame and keeps it for the two frames after. Five unit tests check it, and one test of rule 1 now judges the frame after the grace. A window while the scene loads now goes through `Governor.gap` as a pause, so the trial's bound applies there.
- Rule 2's reference adds a state field that `Governor.missed` fills as it completes a second, and `Governor.reference` gives `Governor.lower` and `Governor.enterLowest` the trial's reference: the slower of the second's mean and that field, or on a software device, for a step of the render scale, the faster. Six unit tests check it.
- `.dev/implementation-notes.md` describes the gap rule in its governor paragraph.
