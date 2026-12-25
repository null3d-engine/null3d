# D-490: A native game closes by one clock, and the engine's own work stops first

Status: decided. Built for Android: the clock, the stop of the engine's own work, the wait of a new
opening, the end of each GPU device on one background host thread, and the return of freed memory to
Android. Not built: the end of a script that computes without a call into the host, and a shorter
pipeline build on the phone's shader compiler.

Summary: A close of an Android game has 5.0 seconds from the moment that the player leaves. The script
has until 4.0 seconds to hear of it, and then one second to save, up to 4.25 seconds. The engine's level
plans stop at once, because they held a close for up to 33 seconds. The GPU library gets two pipelines at
a time, because it ends a device only after it has compiled each one that it was given. The close gives
each device to one background host thread, which waits for the builds that the device has begun. No
script, UI or close thread waits for a build. Two things can still
take longer around a close: a script that computes for longer without a call into the host holds the
close, and a single pipeline build on the phone's shader compiler keeps the device and the reaper
thread busy after it.

## Question

A player leaves a game while its script works. How long may the close wait for a save, and what happens
to the work that runs at that moment?

## Rule

- A save that the game starts when it hears of the close, and that ends within its time, is complete.
- Every counted close of Creek on a Pixel 9 ends in 5.0 seconds, at each point of its load and its play.
  A close with a script that is free to hear ends in 2 seconds.
- A player who returns gets the game as soon as the old one has closed. That needs an old script that
  ends. A long close only delays the new game.

## Data

The limits changed three times. Each time the measurement showed why.

| Limits | What the measurement showed |
| --- | --- |
| One second from the close, to hear and to save together | On a Mac, a script in a step of 1.3 s lost its save in 10 of 10 closes. With two seconds it kept 10 of 10 |
| Two seconds to hear, then one to save | When the time to hear ended with the last listener, a save of 0.7 s inside a listener was lost in 20 of 20 closes. Now it ends with the start of the first listener, and 60 of 60 arrived. But in 4 of 21 closes of Creek on a Pixel 9 the script did not hear in time. Its steps took 2.2, 2.2, 3.2 and 3.6 s |
| Four seconds to hear, then one to save, then the clean-up | No limit held the whole close, so nothing said when it must be over |
| One clock: hear until 4.0 s, save until 4.25 s at the latest, all over at 5.0 s | With the engine's tasks stopped, 21 of 21 closes ended within 5.0 s. But in 2 of 21 the script did not hear within 4.0 s, and lost its save. Both players left 3 s after the start |
| The same clock. The close comes before waiting timers, messages and frames, the engine puts off new shaders, and Creek builds its land in parts | Three runs of reopen21.apk on a Pixel 9 (8 closes each): all 24 closes ended within 1.7 s (0.15 to 1.61 s), none passed 2.0 s, and the scene code started in 2.7 to 3.2 s, usual in every run |

A Pixel 9 with Android 17 opened Creek by a command and pressed the back key at seven moments, in three
sessions. The times run from the key to the end of the close, before the engine's tasks could stop:

| Moment of the key | Session 1 | Session 2 | Session 3, a slow phone |
| --- | --- | --- | --- |
| At the first picture | 0.85 s | 0.88 s | 0.85 s |
| The same, opened again | 0.96 s | 1.07 s | 0.81 s |
| 3 s after the start | 2.88 s | 2.55 s | 3.69 s |
| 7 s | 14.19 s | 7.92 s | 3.08 s |
| 12 s | 0.46 s | 0.48 s | 21.39 s |
| 18 s | 0.92 s | 1.05 s | 3.70 s |
| 26 s | 0.79 s | 0.94 s | 0.57 s |

Two closes in the middle of a load, the first load after the install, took 2.79 and 6.99 s. Another build
took 33 s at 7 s. A sampler that read the stack of the worker found the cause: the plan of the levels of
detail, in 27 of 27 samples. Its work for one mesh took 1.35 s for 51,200 triangles and 4.44 s for
122,880. Android moves a hidden app to the slow processor cores, which makes it longer still.

A Mac shows what the questions change. The host test closes a game while the worker plans the levels of
six meshes of 51,200 triangles each. Other builds ran on that computer at the same time, with a load
average of 23 to 36 over one minute. So the times are long, and they are no phone times:

| Planner | Time until the save was complete |
| --- | --- |
| Asks whether the app ends | 0.25 s and 0.11 s |
| Does not ask | 13.1 s |

Long steps of the main script caused both failed closes. A measuring app, on a Pixel 9 in the slow cores, gave
the longest steps of the main script in a load:

| Step | Time | What it did |
| --- | --- | --- |
| The first drawn frame | 3.27, 3.61 and 3.65 s | The GPU library translated 12 or 13 shader texts, about 90 per cent of the time. The longest single one took 0.71 s |
| The plants of Creek | 5.53 s, and 1.8 and 2.4 s after a first repair | Creek's own code, in one step |
| The land and the cliff of Creek | 1.1 s to more than 1.4 s | Creek's own code, in one step |
| From the cliff of Creek to its stones | 1.35, 1.58 and 2.27 s, after the land, the cliff and the plants had their parts | Creek's own code and the uploads of its textures, with no pause between the parts. These are times to the next check. The next real turn of the longest one came after 2.5 s |

The frame was due before the close could reach the script, so a player who left during the land waited for
the frame too. Creek now builds its land, cliff and plants in parts of 50 ms, and it pauses between the
other parts of its setup.

On the slow cores of a Pixel 9, six loads left by HOME with the measuring app after these changes gave a
longest main-script step of 1469 ms (1298 ms of work, at the end of a timer callback during the setup),
and a second of 1138 ms while the shaders were translated for a save. The longest step of one setup part
was 1138 ms, for the falls part. A worker of the levels went 887 ms between two questions.

The GPU library can hold a script and a close too. When a device ends, the library waits until its threads
have compiled each pipeline that they were given. After an Oppo A96 (Adreno 610) took the GPU away, the
engine destroyed the lost device on the script's thread, and that held the script for 23.75 s. A player who
leaves in that time is not heard. In 31 closes on the Pixel 9 the steps that end the GPU objects and the
device took 0.58 s at most.

A question to the library without an answer keeps its device. The close stopped asking for answers, so each
close kept a device, two threads of the library and their memory until the process ended. Five leaves on the
Pixel 9, each 12 s after the start, in one process:

| Host | Memory 20 s after each close | Threads of the library |
| --- | --- | --- |
| Before | 345, 417, 555, 704, 732 MB | 2, 4, 6, 8, 10 |
| Two pipelines at a time, the close ends the device on the reaper | 207, 217, 218, 223, 220 MB | 0, 0, 0, 0, 0 |

With the final measuring app from the landing tree of this repair (branch 56cf0579e plus these
three commits; the later branch commits 76745c63e and 14367e02d are a header comment and test routes
only; `gap-reopen21.apk`, `ded4df3d9f68`), the closes took 0.71, 0.71, 0.54,
0.55 and 0.64 s, and the rule held: closes 1 and 2 held 211.8 MB, closes 4 and 5 held 221.5 MB,
limit 232.9. The reaper waited 2.8 to 5.9 s inside each device destroy for the two builds in
work, and gave freed memory back to Android in 15 to 32 ms. The smaps totals after that return were
277, 285, 286, 292 and 291 MB. On the S21 the same five leaves at 22 s closed in 0.95, 0.92, 1.02, 0.98
and 0.99 s. Their 20 s readings were 260.0 MB after the first two closes and 268.9 MB after the last
two (limit 286.0), and the S21 rule after the heap's free-memory return gave 265.2 and 270.5 MB
against 278.4; the smaps totals were 262, 264, 267, 268 and 273 MB.

On a Pixel 9 the start comparison ran 24 rounds with cleared app data and a 20 s rest before each
start (limit19.apk `9d5649622be9`, start option builds 0, 2, 4; all six orders, every start its own
process; the fixes since then leave the start path unchanged). All 24 rounds judge together:
first-picture medians were no limit 16.68 s, 2 16.65 s and 4 16.60 s, with median pair ratios of 2
and 4 against no limit of 1.012 (0.654 to 1.377) and 1.005 (0.544 to 1.343); scene-ready medians
were no limit 30.65 s, 2 31.02 s and 4 30.46 s, with ratios 1.009 (0.716 to 1.195) and 1.009 (0.597
to 1.265). Both ratios for 2 keep the 1.02 limit. The first 12 rounds gave 1.030 and 1.034, so the
24-round rule applied: rounds 1 to 12 were one session (heat 0 in rounds 1 and 2, 1 from round 4),
rounds 13 to 17 another (heat 0 through round 14 and the first two starts of round 15). A service break
after round 17 was repeated once: the broken log was kept with round 17 counted whole, and the run
resumed at round 18; heat was 1 from the third start of round 15 on. PR #891 changes the app's shader
set and build tooling, not the hand-over limit or the start path, so this comparison stands on
limit19.apk `9d5649622be9`. The spread is wide (round 12 with 2 took 23.11 s against 16.79 s).

The workers of the engine ask between the parts of their work. In nine loads on the slow cores, the longest
time between two questions was 0.86 s in the worker that plans the levels, and 0.10 s in the one that reads
the models.

Three runs of the final app from the same landing tree (`reopen21.apk`, `9b3bf312f9bf`) on a
Pixel 9 pressed the key at eight moments, from the first picture to a load that
was left 1.5 s after the start. The times run from the key to the end of the close:

| Moment of the key | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- |
| At the first picture | 0.72 s | 0.80 s | 0.74 s |
| The same, opened again in the same process | 0.78 s | 0.75 s | 0.71 s |
| 3 s after the start | 0.68 s | 0.40 s | 1.61 s |
| 7 s | 0.33 s | 0.42 s | 0.35 s |
| 12 s | 0.70 s | 0.46 s | 0.48 s |
| 18 s | 0.72 s | 0.66 s | 0.80 s |
| 26 s | 0.69 s | 0.84 s | 0.76 s |
| 1.5 s | 0.20 s | 0.15 s | 0.16 s |

All 24 closes ended within 1.7 s and none passed 2.0 s. No log had a crash, a script error or a hang, and
the scene code started in 2.7 to 3.2 s in every run. A player who left at 7 s and opened the game again
at once saw the old game close in 0.45 s, the new screen at 1.27 s and its first picture at 10.02 s. Opened
again 5 s later, the old game closed in 0.38 s, the new screen came at 6.59 s and its first picture at
15.17 s.

### A stop during a load after a lost GPU

On 21 December the real too-heavy path ran on a Galaxy Tab A9+ (Adreno 619). With the first app
(`reopen22.apk`, `487cf3f69cee`), a normal Low start with no extra options lost the GPU at 10:38:05 and
recovered at the lowest quality level. The first frame came at 10:38:28 and Creek posted `too-heavy` at
10:38:42 while the load was still active (texture-upload 41 of 42, pipelines 36 of 54). The close heard
of its end after 3 ms and its save ended after 25 ms; the step "the GPU to give the window back" then
took 2001 ms and logged `[error] the window surface was not destroyed when the WebGPU bridge stopped`,
and the close ended after 2287 ms. The 2.0 s wait was `WindowSurface::Destroy` waiting for its queue-work
mark behind GPU work on the recovered, live device: the old surface had already been released during
recovery and the new device had presented 6 frames. Any stop with a long GPU queue could meet it; an
attempt to force-loss the device at the stop hid the wait and left released surfaces with the reaper
without a fault, and was reverted.

The repair bounds the upload queue in the native WebGPU device and makes the wait honest. Before a
write that would take the queued upload bytes past 1 MB or the queued write calls past 64, the device
waits on the oldest unreached queue mark; a write of 256 KB or more waits for its own mark before the
script posts more work. A single write larger than 1 MB passes when the queue is empty, and command
submissions and frames are not capped. It stops posting loading work once the host says the app is
leaving; after the script hears the close, a save's work goes on without the cap. During a drawn
frame the 1 MB byte cap and a 1024-write cap apply instead of the 64-write cap, so a steady frame's
upload batch does not wait on the previous frame's GPU work; load-only frames and script writes keep
the 64-write cap. The 256 KB large-write wait applies in every frame.
The lead approved wider global bounds: 1024 write calls and a 1 MB large-write wait. The reason was
that the 1 MB byte cap still bounds queued uploads. The final change scopes the wider write bound to
drawn frames. Other work keeps the 64-write and 256 KB rules, which the reviewer accepted.
The frame-request gate and held-present flush are described in [the native port plan](../native-port.md#the-android-platform-layer).
`WaitForWork` checks its deadline before each tick and never ticks a device that is destroyed, ending
or lost; the wait and its fault line therefore end at the 2.0 s bound when the surface is still held.
The window is released once at a stop, and a released surface whose wait ran out stays held for the
window it came from. The reaper counts each job that carries the bridge and releases that window's
held surface once, after the last such job has ended its devices and the library; a waiter wakes only
then, and a second job does not decrement the hold again. A new surface on that window waits for the
release for up to 10 s, looking every 10 ms whether the host is ending; a surface on another window
does not wait. When the wait runs out, that start makes no further attempt on the held window:
`RequestAdapter` and `ConfigureWindow` fail with
`the window's previous surface is still held after 10 s`. When the host ends during the wait,
`RequestAdapter` reports `the window is closing` and `ConfigureWindow` refuses the window with the
same text.
`CheckHeldSurfaceWaits` covers an attached stop and an early release. `CheckHeldSurfaceGuardFails`
covers a surface held past the guard, another window that does not wait, the host's end during the
wait, and checks that no surface is made on the held window. `CheckDestroyStaysBounded` keeps queued
work ahead of the release past the bound: the wait ends at 2 s, the surface stays held, and the next
owner waits. `CheckBridgeBounds` checks the wait loop's deadline before every tick and its refusal to
tick a destroyed, ending or lost device; the 1 MB, 64-call and 256 KB upload rules, their timeout
fallback and a lone large write; the drawn-frame write-cap rule; and one hold released only after the
last reaper job, with per-window waiters.

The measuring app's write probe drained the queue before each write and timed the write call with its
mark. On the Tab A9+ High load the largest single write was 8,449,488 bytes (8.4 ms) and the longest
single-write batch was 41.6 ms (8,199,936 bytes); the Low load's largest write was 4,378,272 bytes. On
the Pixel 9 Low load the largest write was 4,378,272 bytes and the longest single-write batch was
1.1 ms. No single write passes about 1 s, so the 256 KB wait keeps at most one such write and 1 MB of
smaller writes in flight at a stop. Without the drawn-frame rule the 64-call cap was hit every steady
frame: on the 39fe1c35b Pixel 9 diagnostic run the largest pending batch was 453,836 bytes, with
71,960 waits totalling 32.2 s in a 60 s window, a 59.7 ms median replay phase, and profile presents
625 against 850 drawn frames. The probe timed writes only: frames and command submissions are not
capped, and one large write above 1 MB passes when the queue is empty. On weak phones a too-heavy stop
during a load can still spend up to the 2.0 s window step, behind the in-flight frame, and end at
about 2.3 to 2.8 s; that is a real wait, not none. The lead accepted it as the bounded fallback inside
the 5.0 s whole-close hard end: the 2.0 s free-script rule is for a player leave that the script is
free to hear, not a game-initiated too-heavy stop during a load. A slow frame, a large write or GPU
execution over 2 s still reaches the fault line, with the surface held and the guard.

Waits and their bounds: close clock 5.0 s; script hear 4.0 s; free script close 2.0 s; window release
mark and frame wait 2.0 s each; upload batch mark and large-write mark 10 s, both cut short at once
when the host ends and neither started for loading work after the leave, and a 10 s timeout during a
load lets later loading work continue uncapped until a later bound is crossed; held-surface guard 10 s,
looked at every 10 ms for the host's end; window refusal 5 s. Every wait that can run during a close
ends inside the 5.0 s close clock.

With the fixed app (`reopen26.apk`, `bbe7db9a5dc9`; smoke `smoke26.apk`, `b40c627c194e`) the Android 16
and Android 10 emulator self tests pass. On the Galaxy Tab A9+ the High steady run lost the GPU 35.0 s
after its start and recovered at the lowest quality level; its first frame came at 51.2 s, the scene
was ready at 100.6 s, and the idle BACK close heard in 694 ms, spent 1224 ms in the window step and
ended in 2367 ms with no fault line. The Low run with no extras lost the GPU at 28.7 s, drew its first
frame at 53.6 s and posted too-heavy at 83.8 s during the load; its close heard in 51 ms, saved in
62 ms, spent 932 ms in the window step and ended in 1286 ms with no fault line.
The High scene ready ranges: the old app gave 99 and 116.7 s; the first fixed 2 MB builds gave 103.8,
117.0 and 119.5 s; two earlier experimental builds (`f91e7de05c71` and `470ff14721cf`, not this head)
also capped command submissions (4 MB in 4 batches, then one submit in flight) and reached scene
ready at 170 s and 174 s without completing the steady probe; the upload-only cap removed that stall.
The ranges overlap (medians about 108 s old and 117 s first fixed), and the final `reopen26.apk` gave
100.6 s in one High run; no cost is shown in these runs.
The High steady close heard in 694 ms; its save ended 21 ms later, so the heard time was a script-step
wait before the save, not the save. Earlier cap builds heard in 2, 3, 22 and 66 ms, and the old app in
119 and 140 ms; the same roughly 1 s heard wait appears in load-3-s cases of earlier apps (reopen21
1026 ms, reopen24 1108 ms) and in the Pixel 9 leaf 4 above, so this one sample does not show it comes
from this change. Its close ended 2367 ms, 367 ms over D-490's 2.0 s rule for a script free to hear:
the heard wait was 694 ms, the window step 1224 ms, and the rest of the close 449 ms; the window wait
stayed under its 2.0 s bound with no fault line.

With the fixed measuring app (`gap-reopen26.apk`, `0967df45472f`) the five leaves passed on the
Pixel 9 and the S21, with 5 of 5 leaves meeting open builds before the scene was ready on each. On the
Pixel 9 the closes took 0.50 to 2.32 s: leaf 4 heard of its end after 1832 ms and its save ended 13
ms later, so the script was not free to hear and the close after it heard took 0.49 s; closes 1 and 2
held 213.6 MB and closes 4 and 5 held 225.1 MB against 235.0; 25 threads after the first close and 25
after the last, 136 files, no GPU library thread. On the S21 the closes took 0.52 to 1.00 s; closes 1 and 2 held 251.3 MB and closes 4 and 5 held
258.7 MB against 276.4; after the heap gave its free memory back, closes 2 and 3 held 255.7 MB and
closes 4 and 5 held 259.5 MB against 268.5; 30 threads, 108 files, no GPU library thread.

Three sessions of `reopen26.apk` on the Pixel 9 closed all 24 cases in 0.17 to 1.35 s, none over
2.0 s and none with a script error, crash or hang; the scene code started in 2.7 to 3.8 s, usual. Load
before and after on the Pixel 9: `reopen24.apk` ready cases gave first picture / ready 8.85 / 17.29,
8.82 / 17.20 and 8.60 / 16.96 s (mean 8.76 / 17.15); `reopen26.apk` gave 8.61 / 17.04, 8.74 / 17.58
and 8.43 / 17.38 s (mean 8.59 / 17.33, first picture -1.9% and ready +1.1%). The old app's full
reopen range was 0.09 to 1.33 s (0.79 s ready-case max; one load-3-s case heard in 1108 ms). The cap
stayed at 1 MB: the Pixel 9 showed no load cost in these three sessions against the three old ones.

On the Android 10 emulator a measuring build held the first release mark for 3 s and paused device
ticks, so the GPU did not finish the work ahead of the release. A BACK close spent 2003 ms in the
window step, logged the fault line, kept the surface with the device until the reaper released it 108
ms after the close, and ended in 2075 ms. A stop and restart in one window spent 2000 ms in the window
step, logged the fault line, released the surface 107 ms after the stop, and the restart drew the
scene. With the reaper holding the old surface for 15 s, `RequestAdapter` reported
`the window's previous surface is still held after 10 s` in the host log and adapter error 10.066 s
after the stop; the page log showed the start fail as E1301 `no usable GPU path`. The start failed
cleanly and made no surface.

How the data was produced: `tools/native/window-stress-android.ts` and the close lines in the log of
Creek, on phones of a device service, and the emulator checks with the measuring app. The window
tests and `CheckBridgeBounds`, run with the host tests, check the guard branches, the wait loop and
tick states, the upload and large-write bounds, the per-window holds and the reaper release. The
Android smoke test checks the host, and the phone and emulator runs check the timings.

## Look

The options draw the same picture. They differ only after the player has left.

## Decision

One clock for the whole close, with the times in the last row of the first table.

- **The engine's own tasks stop at 0 s.** The worker drops those that have not begun. The level planner
  asks between its parts. A texture or a model file that a worker already reads runs to its end. A task
  that stops gives no answer, so the game sees no failed promise.
- **The worker stays alive.** A game can pack its save in a task, and the same worker runs it. A test
  starts such a task while a plan runs, and the save is complete. It fails when the close ends the
  whole worker at 0 s.
- **The close comes before waiting work.** The main script hears of it as soon as its step ends. Timers,
  messages and frames that became due in that step run after it. No frame is drawn after the leave.
- **The engine puts off new shaders.** When the player leaves in the first frame, the shader in hand is
  translated to its end. The engine then treats each later one as a shader that has not arrived: its
  objects are left out of that frame, which nobody sees. They are built once the script has heard, if a
  capture for a save needs them.
- **The GPU library gets two pipelines at a time.** The others wait in the host. From the leave until the
  script has heard, the library gets none. After that they go on, because a save can need a picture. A
  pipeline that a save asks for stands behind those that already wait, so during a load such a picture
  can come too late. The close drops the rest when the scripts have ended, and no build starts after
  that. The limit costs no measurable start time: in 24 rounds on a Pixel 9 the median pair ratio of
  2 at once against no limit was 1.012 for the first picture and 1.009 for the scene ready (4 gave
  1.005 and 1.009).
- **One background thread ends the GPU devices.** The close hands each device to a single process-wide
  thread of the host, named `null3d-reaper`. That thread waits inside the library until the builds that
  the device has begun have finished, then ends the device, releases the library instance, lets go of
  the objects that the bridge kept for its callbacks, and gives freed memory back to Android. It uses
  no platform object and no window after the hand-off. It is the only thread that waits for a build.
- **A device that ends with builds in work becomes lost at once.** Its waiting builds go to the lost
  device and get the answer that the library gives on a lost device: success with an invalid pipeline.
  The device destroy runs on the reaper thread after the last answer was delivered. A device with no
  build in work ends at once, as before.
- **A stop bounds the queued GPU work it abandons.** The native device keeps at most 1 MB of upload
  bytes or 64 write calls ahead of its oldest unreached mark, and a write of 256 KB or more is waited
  for before the script posts more work; a drawn frame keeps the byte cap and a 1024-write cap. It
  stops posting loading work when the app leaves. The
  window-release wait ticks no device that is ending and ends at its 2.0 s bound, so its fault line
  means the surface is still held. A new surface on the same window waits up to 10 s for the reaper to
  release that surface, then fails with a clear error; the wait stops within 10 ms when the host ends.
- **A script that was broken off never saves.** Its step ended in the middle, so its game state can be
  half changed. A save of that state would be worse than no save. The host starts none of its listeners,
  timers or message handlers any more.
- **A new opening waits for a close without a limit.** Before, it failed after a minute.

Rejected: a longer time to hear. Each second more is a second that a returning player waits, and no limit
covers every step. The longest one that we saw took 5.5 s, in Creek's own code, on a slow core of a Pixel
9. Long steps need parts instead, and that step of Creek is shorter now.

Rejected: to leave out the translation inside the GPU library and give the engine an empty pipeline. A
picture that a save captures at that moment could then miss objects, and nothing would say so.

Rejected: to open the new game while the old one still closes. Two games in one process would share the
core's callbacks and the memory of the phone.

## Consequences

- `NativeHost.leave` starts the clock. `Null3dSceneView.closeHost` calls it first, on the UI thread.
- `lifecycle.leaving()` is a question of the native host, and `checkStop` asks it in the planner. A web
  build has an empty function there.
- Only a script can hold a close longer: a main script or a task of the game computes in one step
  without a call into the host. It holds the close until the step ends.
  [D-477](D-477-android-javascriptcore-build.md) has the rules for a build of the script engine that can
  end such a script.
- The GPU library does not hold the close. A single pipeline build on a phone's shader compiler can
  take longer than 1.0 s. In earlier runs the longest single builds were 6227 ms on a Pixel 9, 7815 ms
  on a Galaxy S21 and 6867 ms on an Oppo A96, with 29 of 289, 78 of 276 and 160 of 462 counted builds
  over 1.0 s. In the leaf and load runs of the final measuring app, 32 of 287 builds on the Pixel 9 and
  78 of 283 on the S21 took over 1.0 s, with longest builds of 7118 ms and 11152 ms; a later load on the
  Oppo A96 gave 160 of 462 over 1.0 s and 7056 ms. No script, UI or close thread waits for such a
  build now: the close gives the device to the reaper thread, the one background thread that waits
  inside the device destroy. On the S21 it waited 4.0 to 9.2 s while each close took 0.87 to 1.10 s. A
  build over 1.0 s remains a property of the phone's shader compiler; shorter builds need engine work
  on the heavy shaders or the shader store, and are not part of this change.
- Ten openings of Creek failed on the Oppo A96. The phone took the GPU away again and again, and no scene
  was complete in 300 s. The counted runs are on a Pixel 9 and a Galaxy S21. After the repair, the ten
  counted openings closed in 0.52 to 0.99 s on the Pixel 9 and 0.71 to 1.47 s on the S21. Twenty seconds
  after each close they held 229.7 to 244.3 MB on the Pixel 9 (limit 252.6; before 254.0 to 280.3) and
  269 to 314 MB on the S21 (means of openings 2 to 4 and the last three 297.0 and 289.0, limit 326.7;
  the fresh-process control of the un-repaired app, app `bb00f26a657e`, held 256 to 390 MB; no counted
  run of the un-repaired app was made). No GPU library thread was left. Both runs
  failed only the first-picture rule: the Pixel 9's last three openings took 15.1 s against a limit of
  14.6 s, and the S21's 17.8 s against 16.7 s. The fresh controls grew by 1.710 and 1.069.

