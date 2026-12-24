# Tested devices

This record lists every device and browser that null3D has run on, with the plans that ran and their results. [Device sessions](devices.md) says how each device runs. [Tested devices](../docs/concepts/tested-devices.md) in the docs lists for users the devices that pass, and the README's part about tested devices names them. Tools write both from this record, so never add a device to them by hand ([the public list](#the-public-list)).

## The record

Each device and browser has a folder in [`tested-devices/`](tested-devices/). The folder's README gives the facts and the known issues. Each other file in the folder records one run: the plans that ran, with their dates and commits, and the result. The [tables of tested devices](tested-device-tables.md) come from the READMEs, and `bun run docs` writes them. Git does not keep them. Each row links to its folder of runs. `bun run devices:record` prints the whole record as one table, with every run's plans and results.

A new run is a new file, so two pull requests that record runs do not edit the same lines. They clash only when both add a device, a fact or a known issue at one place. [D-97](decisions/D-97-tested-devices-per-file.md) gives the reasons.

The dates are the dates in the run names, which are in UTC. An empty cell means that nobody recorded the fact. "TestingBot's device list" or "BrowserStack's device list" marks a fact that the browser does not report, read from the cloud's own list of devices.

The Where fact names the place of each run: the owner's phone, tablet or Mac, TestingBot's device cloud, BrowserStack Live, or BrowserStack Automate. On BrowserStack Live, a person picks the device and the browser in each session. On BrowserStack Automate, the device runner opens and drives each session, with nobody at it ([Device sessions](devices.md#browserstack-automate)).

## The public list

The owner wants a public list of every device and browser on which null3D works and has been tested, including the native app. The docs generator writes the page, and `bun tools/tested-devices.ts --readme` writes the README's part. `bun run docs:check` fails when the README differs from the record. The code is in `tools/lib/device-page.ts`.

A device and browser, or a device and the native app, gets a row when its folder has at least one passing run. A later failing, refused or unfinished run does not take the row off the list. The page has two tables, "In a browser" and "In the native app", for phones and tablets; computers, containers and CI machines stay out. The number of test pages and the memory no longer appear: the columns are the device, the system, the browser (browser table only), the GPU paths, the last passed date, the null3D build and where it ran.

A run passes when the record shows the engine worked on the device and at least one page or test passed:

- **Runs with a `Check:` line.** The line gives the commit, version, extent and counts. A run passes when it passed more than zero pages and every failed page is either absent or in `KNOWN_FAILURES`. The known failure is the test page that starts and stops engines in frames that it removes, which Safari and other iOS browsers refuse after their memory of removed frames runs out; a game that starts the engine once does not meet it. A run of extent `complete`, `short` or `part` can be the last passing run. A run that `stopped early` needs its run of `the rest` on the same build; together they form a whole check. An `again` run clears a failed page of the same build but is not a passing run alone. A `short` or `part` run can be the newest pass under the "any passing run" rule; the record still says in the extent column what it covered.
- **Old runs with no `Check:` line.** The Result is split into clauses at new lines, sentence ends, semicolons and date-stamped run labels. A clause passes only when it states an explicit pass with a positive count or a pass verdict (`N passed`, `N of N`, `all passed`, `none failed`, `the check passed`, a pass verdict) and has no failure or rerun word (`failed` other than zero or none, `ended after`, `stopped`, `refused`, `did not start`, rerun, again, not run). A subset sentence inside a run that failed, such as "Every image test on WebGL2 passed" or "the same pages pass in compatibility mode", does not count. After a clause that states a failure, only a new date-stamped run entry counts; a citation in the explanation to an earlier pass or another build does not. A file with several clauses counts if one clause passes. Refusal-check files never count.
- **Date.** "Last passed" is the date in the newest passing run file's name (date then time). Where an `earlier-runs.md` file states a later date inside its Result or Plans, the file's own date is used.
- **null3D.** The newest passing run's `Check:` line gives the version and commit. An old run with no stated version says "not recorded", with the commit in brackets when its Plans give one.
- **System and browser.** A Check run's `On:` line gives these when it has one; otherwise the folder README gives them, with source names such as "(BrowserStack's device list)" removed and a multi-service browser matched to the run's session. A browser with no version says "version not recorded".
- **GPU paths.** The page lists only paths named by passing runs (from `On:` lines or the run's plans and result), limited to the paths the folder README lists. When no passing run names a path, the cell takes the README's `GPU paths` fact and carries an asterisk. Correct the README fact when a run shows a path fails or is not offered, rather than letting the asterisk hide the fault.
- **Where.** The README's where fact is normalised to the service or owner device: BrowserStack Automate, BrowserStack App Automate, BrowserStack Live and BrowserStack Automate, TestMu AI, TestingBot, owner's phone or tablet, a Mac, or CI. A run whose session names one service picks that service from a multi-service README fact.

Each run says what it checked in a `Check:` line. The line gives the commit, the engine's version, how much of the plan ran, and the counts. The `On:` line gives the system, the browser and the GPU paths that the run found, because the folder's README describes the device today:

```
Check: 775c15e68, null3D after 0.3.2, complete, 60 passed, 0 skipped, 2 failed
On: Android 16; Chrome 152.0.7977.54; WebGPU, compatibility mode, WebGL2
Failed: `stats-webgpu`, `frame-destroyed-restarts-pipelined`
```

| The run's extent | When to write it |
| --- | --- |
| `complete` | Every page of the `devices` plan ran, or of the `smoke` or `checks` plan, which hold its pages |
| `short` | The run held a chosen set of at least 25 pages from every kind of test, with fewer image tests |
| `stopped early` | The run ended before its last page. The check needs a run of the rest. Write "counts not recorded" when nobody kept the counts |
| `the rest` | The run holds the pages that an earlier run of the same build did not reach |
| `again` | The run repeats pages that failed in an earlier run of the same build. It clears those pages but is not a passing run alone |
| `part` | The run holds chosen pages for one change |

- The version is the release that the build equals. When the engine's source has changed since the release, write "after" and that release, such as "after 0.3.2".
- `Failed:` names each failed page. Leave the line out when no page failed. The docs check compares the counts with the names and with the result's text. A failed page counts as passed when a same-build run names it under `Passed again:`.
- The device runner prints these lines for the `devices`, `smoke` and `checks` plans. Change `part` to `the rest` when a run goes on with an earlier one.
- A run file of the `checks`, `smoke` or `devices` plan needs a `Check:` line when an older run of the device has one. A device without a line needs one too, from the day that `CHECK_NEEDED_FROM` in `tools/lib/tested-devices.ts` gives. Older files without the line use the clause rule above.

`tools/lib/device-models.ts` gives each model's kind, and the month of its first sale in any country with its source. CI's machines, containers and cloud computers without a GPU are test machines, and the public list leaves them out. Models older than five years stay in the list when they have a passing run; the page has an "Older tested devices" section that names them, and the support promise in the page and README covers only devices first sold in the last five years. The README part lists every browser row and every native app row, with the same older-device note.

The Memory fact in a folder's README is the size of the device that ran. When nobody knows it, give the sizes that the model is sold with. A model that fails with one size and passes with another needs a folder for each size.

The aim and the age rule count from one month, `AS_OF` in `tools/lib/device-page.ts`. Renew it there, then write the README's part again.

A run of the native app has a folder of its own, and its Browser fact starts with "null3D app". Examples are "null3D app 0.4.0" and "null3D app after 0.3.3". Its devices get a table of their own. The native app README lists the same seven facts in order: Device, OS, Browser, GPU, GPU paths, Where, Memory, then a "Known issues" section.

A whole check of the native app holds the two pages of its small CI sketch, `start` and `picture`. Its Check line names the app in its `On:` line. A game such as Creek is not part of that check; the list says nothing about a game's memory or speed. A native app run whose version is not recorded can omit the Check line when its plan name does not require one; its Result gives the pass and the table says "not recorded" with the commit.

## How to add a run

1. Run a plan on the device with the device runner, as [Device sessions](devices.md) says.
2. At the end of a fixed plan, the runner prints an entry for each browser. It gives the run's file and the folder where the file goes. The file's name is the run's name, such as `20261007-054211-effects.md`. Its `Plans:` paragraph gives the plan and its date, and its `Result:` paragraph gives the counts. Add the commit to the plans, and what the run found to the result.
3. Never edit another run's file. A run that repeats a plan gets a new file too.
4. When no folder holds the device and browser, the runner prints a new folder's README as well. It gives a title, the facts, and "None recorded." under "Known issues". Fill in the memory, and add a new model to `tools/lib/device-models.ts`. The runner knows less than a person, so first check that no folder holds the device under another name. A new browser on a known device gets a folder of its own. Then run `bun run docs`, which adds the folder's row to the [tables](tested-device-tables.md).
5. When a fact changes, such as the browser's version, edit its line in the README and run `bun run docs`. The runner prints an OS, a browser or GPU paths that the README lacks.
6. Add a known issue as a new paragraph under "Known issues" in the README, with a link to its pull request or decision record. Then run `bun run docs`.
7. Write links in these files relative to the file, such as `../../decisions/D-12-memory-budgets.md`. The tables move them to the page's folder.
8. The runner page saves what it found in `device.json`, in each runner's folder of the run: `target/runs/<run>/<runner>/device.json`. It holds the user agent and, where the browser has them, the client hints. It also holds the detected browser, the GPU, the screen, the pixel ratio, the cores and the page's address. `jq '{browser, gpu, userAgent, userAgentData}' target/runs/<run>/<runner>/device.json` prints the main facts.
9. The GPU facts are `gpu.webgpu`, the WebGPU adapter's details, `gpu.compatibility`, which says whether compatibility mode gave an adapter, and `gpu.webgl2.renderer`. When `device.json` has no `gpu` and no `browser`, read the checks plan's `capabilities.json`, under `report.webgpu.adapterInfo` and `report.webgl2.renderer`.
10. Leave a fact empty rather than guess. User agents freeze the OS version. Safari 26 reports iOS 18.7 on iOS 26, and Safari on an iPad reports a Mac. Chrome reports Android 10 on every Android. Only client hints give the real version. Brave and Firefox hide the GPU.

`bun run docs:check` and the commit hook refuse a file that breaks these rules. A folder's name is lowercase words joined by hyphens. A run file's name starts with the run's date as eight digits. Each folder has a README with all seven facts and a "Known issues" section, and at least one run. Each run file has a `Plans:` paragraph, its `Check:` lines where it checks a whole device, then the `Result:`, which may take several paragraphs to the end of the file.

## iPad Pro 11-inch, iPadOS 26.7: the upscaler probe

- Brave on iOS is WebKit, so this run measures the same engine as Safari. Two-step upscaler probe, canvas 1920x1080, render scale 0.5, FXAA on, timer wall clock with `gl.finish`, seven samples of twenty rounds. Head 5949e07cf.
- Mip bias 0: the bilinear pass 2.184 ms, GSR 0.537 ms, so GSR is 1.647 ms faster. Image scores at the engine's setting favor GSR: SSIM 0.9552 against 0.9532, MAE 1.48 against 1.49.
- Mip bias -1: the bilinear pass 2.434 ms, GSR 0.732 ms, so GSR is 1.702 ms faster. GSR scores slightly lower there: SSIM 0.9586 against 0.9655, MAE 1.34 against 1.20.
- The rule that decides the upscaler asks for a cost inside 0.2 ms. GSR is faster by more than eight times that on this iPad, and better at the engine's mip bias, so the iPad keeps GSR 1.

## iPad Pro 13-inch, iPadOS 26, Safari, on BrowserStack: the M2 gate's timed rows

The M2 gate's timed rows ran again on a newer tip through BrowserStack's cloud iPad Pro 13, the
same device the gate commit was measured on. Each row draws the showcase scene for 300 seconds, rests
five minutes while the device cools, and reports the frames presented.

| Scene | Path | Newest tip | Gate commit |
| --- | --- | --- | --- |
| S4 | WebGPU | 60.0 | 59.6 |
| S4 | WebGL2 | 60.0 | 60.0 |
| S5 | WebGPU | 29.0 | 36.1 |
| S5 | WebGL2 | 49.2 (59.4 once the preset falls to Low) | 60.0 |
| S6 | WebGPU | 59.8 | 59.8 |
| S6 | WebGL2 | 59.8 | 59.9 |

The device holds its target on every scene but S5, and S5 draws fewer frames on both paths than on
the gate commit. The engine's own threads use 3.1 ms of a 33 ms frame there, so the loss is on the
graphics side.
The rows were read from `target/runs/20261023-002748-showcase/bsipadpro13-safari` in the gate checkout.

## Vegetation on the five cloud devices

Creek and the forest demo ran for M3-V1 ([D-241](decisions/D-241-vegetation-foundation.md)) on the
cloud iPhone, the iPad, an S24-class phone and a low-end Android tablet. The Galaxy S25 ran Creek
on core WebGPU in a later run. The runs took one
BrowserStack Automate session at a time. Each page fixed its GPU path and its preset. It also set
the quality governor's target at 1 frame a second, so the render scale stayed at 1 and each
preset's own cost shows.

Every run in this section measured an earlier Creek, a stream in a grassy valley. Its Creek figures
do not describe the current scene, the garden on a cliff above the cloud ([Examples](examples.md#creek)).

WebGL2 and compatibility mode cap the preset at Medium ([the chooser](../packages/engine/src/quality/chooser.ts)).
So High and Ultra ran on core WebGPU only. Creek at Low on WebGPU stalls an Apple device's page
after its first frame ([Driver bug reports](driver-bugs.md)), so Creek has no WebGPU row on the
Apple devices.

The tables give the frames per second and the frame interval. They give the busiest thread's CPU
time per frame, and the GPU time where the device has a timer. They also give the triangles drawn,
the draw calls, and the memory of the GPU textures, the GPU buffers and the engine's WebAssembly.

### iPhone 17, Safari 26.6, iOS 26

| Demo and preset | Path | FPS | Frame ms | CPU ms | GPU ms | Triangles | Draws | Textures MiB | Buffers MiB | wasm MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Creek Low | WebGL2 | 59.5 | 15.7 | 8.7 | n/a | 2,687,000 | 118 | 60.8 | 14.7 | 68.4 |
| Creek Medium | WebGL2 | 22.5 | 43.9 | 23.6 | n/a | 6,152,100 | 129 | 163.9 | 18.4 | 79.6 |
| Forest Low | WebGPU | 50.7 | 15.6 | 3.5 | 6.6 | 13,760,000 | 88 | 30.9 | 34.4 | 328.8 |
| Forest Low | Compatibility | 60.0 | 15.6 | 3.5 | 6.4 | 12,040,000 | 88 | 30.9 | 34.4 | 328.8 |
| Forest Low | WebGL2 | 59.7 | 15.5 | 2.8 | n/a | 3,483,900 | 44 | 60.5 | 11.0 | 69.5 |
| Forest Medium | WebGPU | 15.7 | 62.1 | 14.3 | 53.7 | 110,690,000 | 116 | 87.8 | 57.0 | 462.3 |
| Forest Medium | Compatibility | 31.1 | 30.1 | 6.2 | 25.9 | 33,850,000 | 116 | 58.3 | 57.0 | 462.4 |
| Forest Medium | WebGL2 | 18.2 | 60.6 | 5.8 | n/a | 23,140,000 | 53 | 151.6 | 12.0 | 75.1 |
| Forest High | WebGPU | 15.9 | 62.5 | 14.2 | 54.5 | 61,640,000 | 144 | 93.1 | 57.0 | 667.9 |
| Forest Ultra | WebGPU | 9.8 | 99.0 | 11.2 | 87.5 | 29,030,000 | 170 | 250.4 | 63.7 | 864.0 |

The run: [20261024-105923-vegetation](tested-devices/iphone-17-safari/20261024-105923-vegetation.md).
Ten pages passed, and none was skipped.

### iPad Pro 13 2025, Safari 26.6.1, iPadOS 26

| Demo and preset | Path | FPS | Frame ms | CPU ms | GPU ms | Triangles | Draws | Textures MiB | Buffers MiB | wasm MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Creek Low | WebGL2 | 32.0 | 30.8 | 28.3 | n/a | 2,748,900 | 139 | 120.6 | 14.7 | 71.3 |
| Creek Medium | WebGL2 | 10.8 | 90.8 | 85.2 | n/a | 6,364,500 | 153 | 537.5 | 18.4 | 79.6 |
| Creek Medium | WebGPU | 22.6 | 60.10 | 0.84 | 49.42 | 903,000 | 147 | n/a | n/a | 68.5 |
| Creek High | WebGPU | 12.2 | 85.87 | 0.94 | 76.16 | 2,200,000 | 436 | n/a | n/a | 63.6 |
| Creek Ultra | WebGPU | 8.6 | 117.95 | 1.02 | 107.66 | 3,800,000 | 157 | n/a | n/a | 89.9 |
| Forest Low | WebGPU | 60.0 | 15.6 | 1.9 | 6.9 | 7,160,900 | 88 | 57.4 | 34.4 | 328.8 |
| Forest Low | Compatibility | 59.6 | 15.6 | 1.9 | 6.9 | 6,962,000 | 88 | 57.4 | 34.4 | 328.8 |
| Forest Low | WebGL2 | 60.1 | 15.5 | 1.5 | n/a | 4,839,200 | 35 | 95.8 | 11.0 | 69.5 |
| Forest Medium | WebGPU | 16.2 | 67.40 | 2.38 | 57.79 | n/a | 48 | n/a | n/a | 98.3 |
| Forest Medium | Compatibility | 28.5 | 33.8 | 3.5 | 23.9 | 101,890,000 | 118 | 107.4 | 56.7 | 462.3 |
| Forest Medium | WebGL2 | 19.6 | 46.6 | 1.1 | n/a | 34,880,000 | 43 | 424.3 | 12.0 | 75.1 |
| Forest High | WebGPU | 11.6 | 85.12 | 2.51 | 75.44 | n/a | 67 | n/a | n/a | 94.1 |
| Forest Ultra | WebGPU | 10.2 | 97.74 | 2.86 | 87.79 | n/a | 71 | n/a | n/a | 101.3 |

The run: [20261024-105210-vegetation](tested-devices/ipad-pro-13-safari/20261024-105210-vegetation.md).
Ten pages passed, and none was skipped.

Creek's Medium, High and Ultra rows come from the run on the head that carries the per-preset tree
triangle budget: [20261116-004436-vegetation](tested-devices/ipad-pro-13-safari/20261116-004436-vegetation.md),
at `650b60fa6` in Safari 26.6.1. Medium holds inside its 43.9 to 90.8 band. High reads 85.87 against
62.5 to 67.1, and Ultra 117.95 against 71.1 to 99.0, so both still miss. The budget cut the High
window's triangles from 3,130,000 to 2,200,000 and left its frame where it was. That frame read 87.71
to 85.87, and the GPU timer 76.42 to 76.16. The cost is in the later passes, which hold the opaque
pass and what follows. The pages run no wind reader, so the misses are the Creek scene's own cost on
this device. Its pixels rather than its triangles carry that cost. The earlier run's rows are in
[20261115-112412-vegetation](tested-devices/ipad-pro-13-safari/20261115-112412-vegetation.md), at
`1c6785724`.

The forest's WebGPU rows come from the head that restored the demo's own near trees:
[20261116-015954-vegetation](tested-devices/ipad-pro-13-safari/20261116-015954-vegetation.md), at
`157574d6c` in Safari 26.6.1. Medium reads 67.40 against 54.8, High 85.12 against 67.1, and Ultra
97.74 against 71.1, so every row still misses. The near-trees swap was measured before the restore
and reverted: at `d57918816` the same pages read 670.08, 911.80 and 1052.30 ms, with 26 to 71
seconds to the first frame
([20261116-011152-vegetation](tested-devices/ipad-pro-13-safari/20261116-011152-vegetation.md)).

The occlusion effect's share was measured as a pair at `229501911`: Creek High reads 86.58 ms with
it drawing and 73.69 with the page's own `off=ao` switch
([on](tested-devices/ipad-pro-13-safari/20261116-024243-vegetation.md),
[off](tested-devices/ipad-pro-13-safari/20261116-024454-vegetation.md)). That is 12.89 ms of the
frame, and it includes the camera's depth prepass, which only that effect forces. The off run proves
its switch: its draws fall from 258 to 173, and its prepass row disappears. The effect's whole share
is smaller than the 19.48 ms by which the row misses its ceiling at the kinder end, so switching it
off is not a route to the ceiling on its own.

The forest's GPU time at High and Ultra goes into the last render pass, which draws the far cards.
Its triangle count is higher at High than at Ultra, because each preset picks its own levels.

#### GPU time per pass

Only the WebGPU paths time their passes. Each row gives the whole frame's GPU time and the median of
each render pass that the engine times. A pass after the last one it times is counted in that last
pass's figure. The copies before the first pass take under 0.2 ms in every row.

iPhone 17, WebGPU:

| Row | Whole | R1 | R2 | R3 | R4 | R5 | R6 | R7 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Forest Low | 6.6 | 0.7 | 5.2 | 3.4 | 2.9 | 2.8 | 2.3 | 2.4 |
| Forest Medium | 53.7 | 0.3 | 12.9 | 50.8 | 3.8 | 3.8 | 3.5 | 3.8 |
| Forest High | 54.5 | 0.3 | 8.7 | 13.3 | 6.4 | 6.6 | 6.9 | 43.5 |
| Forest Ultra | 87.5 | 0.5 | 1.6 | 19.7 | 24.2 | 8.6 | 9.3 | 62.5 |
| Forest Low, compatibility | 6.4 | 0.7 | 5.3 | 3.3 | 2.9 | 2.9 | 2.8 | 3.2 |
| Forest Medium, compatibility | 25.9 | 0.3 | 12.8 | 23.2 | 0.9 | 0.8 | 0.8 | 1.4 |

iPad Pro 13, WebGPU:

| Row | Whole | R1 | R2 | R3 | R4 | R5 | R6 | R7 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Forest Low | 6.9 | 0.4 | 5.7 | 4.5 | 4.4 | 4.4 | 4.4 | 4.9 |
| Forest Medium | 45.4 | 0.1 | 9.1 | 43.1 | 6.4 | 6.4 | 6.2 | 6.8 |
| Forest High | 58.3 | 0.1 | 2.7 | 11.9 | 6.2 | 6.5 | 7.1 | 49.0 |
| Forest Ultra | 63.2 | 0.3 | 1.1 | 11.7 | 13.9 | 6.7 | 7.2 | 49.2 |
| Forest Low, compatibility | 6.9 | 0.4 | 5.8 | 4.5 | 4.4 | 4.4 | 4.4 | 5.0 |
| Forest Medium, compatibility | 23.9 | 0.1 | 9.1 | 21.4 | 2.1 | 2.0 | 1.9 | 3.0 |

The passes of one frame add up to more than the whole. The engine times one frame in eleven, and a
pass that follows the last timed one is counted there. Read the columns side by side within a row,
not as parts of a sum.

### Galaxy S24 (SM-S921B), Chrome 152, Android 16

| Demo and preset | Path | FPS | Frame ms | CPU ms | GPU ms | Triangles | Draws | Textures MiB | Buffers MiB | wasm MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Creek Low | WebGL2 | 28.9 | 33.3 | 18.4 | n/a | 2,660,400 | 136 | 55.9 | 14.7 | 69.2 |
| Creek Medium | WebGL2 | 20.6 | 33.3 | 33.2 | n/a | 6,268,600 | 129 | 147.6 | 18.4 | 78.0 |
| Forest Low | WebGL2 | 29.6 | 33.3 | 15.7 | n/a | 3,382,200 | 49 | 58.7 | 11.0 | 69.5 |
| Forest Medium | WebGL2 | 22.7 | 33.3 | 13.4 | n/a | 21,860,000 | 53 | 137.7 | 12.0 | 75.1 |

The run: [20261024-110636-vegetation](tested-devices/galaxy-s24-sm-s921b-chrome/20261024-110636-vegetation.md).
Four pages passed, and none was skipped. The display ran at 30 Hz, so every frame interval is
33.3 ms and the CPU time says more. The run marks its timing figures unreliable for that reason.

### Galaxy Tab A9 Plus (SM-X216B), Chrome 152, Android 14

| Demo and preset | Path | FPS | Frame ms | CPU ms | GPU ms | Triangles | Draws | Textures MiB | Buffers MiB | wasm MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Creek Low | WebGL2 | 0.8 | 1,268.5 | 121.4 | n/a | 3,494,300 | 122 | 94.1 | 14.7 | 62.2 |
| Forest Low | WebGL2 | 2.6 | 385.2 | 5.5 | n/a | 4,681,100 | 34 | 80.9 | 11.0 | 67.4 |
| Forest Medium | WebGL2 | 0.5 | 1,820.8 | 105.5 | n/a | 38,690,000 | 47 | 210.2 | 11.8 | 86.3 |

The run: [20261024-111020-vegetation](tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261024-111020-vegetation.md).
**One row is void.** Creek at Low in compatibility mode lost the GPU on its first frame with E1302,
`vkQueueSubmit failed with VK_ERROR_DEVICE_LOST`. The page forced a mode that the device does not
offer, and no adapter was left to start another.

Three pages passed, three were skipped, and one failed. At that run the device offered no
compatibility adapter, so the plan skipped its compatibility pages, and it skipped them only after
that first one had run. It has no High or Ultra row at any path, because those presets draw on core
WebGPU only, and at that run the tablet offered no WebGPU adapter. A later run reports a WebGPU
adapter and plays every path, so the fault no longer repeated
([run](tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261101-030741-wind-field-cost.md)).
The adapter is present and the top presets still draw no row: its vegetation run
reports a WebGPU adapter and fails Creek at High while building one custom material's pipeline with
E1404 and VK_ERROR_UNKNOWN, on the current build and on the commit before the reflection landing
([record](tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261111-081454-vegetation.md)). Its
grass pages draw all four presets on the same adapter. That failure is
[an Adreno 619 driver fault](driver-bugs.md#adreno-619-a-pipeline-fails-to-build-with-vkerrorunknown-when-memory-runs-short),
so its High and Ultra rows wait on the fault rather than on a slower frame.
The page then reported 3 frames in 5.5 s, so the runner counted a pass with no triangles and no
texture bytes. Its figures are in no table here and must not be read. The device's own fault is in
[Driver bug reports](driver-bugs.md).

Creek at Medium failed: its first frame took 42 s, and then the measure drew no frame in 5.5 s. The
tablet was the slowest measured device. It drew that Creek at Low under one frame a second, and
the forest at Medium under one frame a second.

### Galaxy S25, Chrome 152, Android 15: Creek on WebGPU

Creek has no WebGPU row on the devices above. Its Low page stalls an Apple device after its first
frame ([Driver bug reports](driver-bugs.md)). The Galaxy S24 offers no WebGPU adapter. The cloud
Galaxy S25 drew that Creek on core WebGPU at every preset. The owner ruled that this phone stands in for
the S24 class, and its Adreno 830 is a faster GPU of another make than the S24's Xclipse 940.

| Preset | Path | FPS | Frame ms | CPU ms | GPU ms | Triangles | Draws | Textures MiB | Buffers MiB | wasm MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Low | WebGPU | 29.1 | 33.3 | 2.88 | 26.28 | 1,524,500 | 182 | 49.6 | 28.9 | 94.4 |
| Medium | WebGPU | 5.15 | 166.6 | 3.38 | 149.88 | 4,387,400 | 174 | 105.7 | 46.2 | 116.0 |
| High | WebGPU | 4.20 | 208.3 | 4.66 | 213.61 | 6,798,700 | 288 | 131.3 | 40.0 | 136.1 |
| Ultra | WebGPU | 1.95 | 499.8 | 4.47 | 468.19 | 11,100,000 | 303 | 341.1 | 44.2 | 184.8 |

The display ran at 30 Hz. Every frame interval except Low is longer than that cap, so those frames
are the device's own. The GPU times come from the GPU's timer.

The GPU time of each render pass, as the engine names it and times it. A pass that the preset does
not run is empty. The engine times one frame in a step. A pass after the last timed one is counted
there, so read the columns side by side within a row.

| Pass | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| copies | 0.00 | 0.00 | 0.03 | 0.00 |
| shadow cascade 0 | 0.26 | 0.33 | 0.33 | 0.85 |
| shadow cascade 1 | 0.79 | 0.85 | 0.98 | 2.16 |
| opaque 1 | 5.57 | 44.07 | | |
| prepass 1 | | | 45.74 | 182.19 |
| view copy 1 | 0.00 | 0.03 | 0.03 | 0.13 |
| opaque | 20.38 | 141.16 | | |
| prepass | | | 1.64 | 3.15 |
| ambient occlusion 0 | | | 0.13 | 0.33 |
| ambient occlusion 1 | | | 164.72 | 279.38 |
| transmission copy | 0.13 | 0.26 | | |
| transparent | 0.82 | 1.18 | | |
| between passes | 0.20 | 0.20 | 0.00 | 0.00 |
| bloom 0 | 0.07 | 0.07 | | |
| bloom 1 | 0.66 | 0.39 | | |
| Whole frame | 26.28 | 149.88 | 213.61 | 468.19 |

Low and Medium draw with bloom, and the opaque pass carries almost all of the frame. High and Ultra
turn on ambient occlusion, which splits the depth prepass from the opaque pass. The CPU time stays
near 3 to 5 ms at every preset, so the cost is the GPU's.

The run: [20261029-200013-vegetation](tested-devices/galaxy-s25-sm-s931b-chrome/20261029-200013-vegetation.md).
Five pages passed, and none was skipped. The same plan ran on this phone on 27 October
([that run](tested-devices/galaxy-s25-sm-s931b-chrome/20261027-002402-vegetation.md)), and it holds
no per-pass figures.

### The wind governor's rows (M3-V16)

The iPad Pro 13 ran the four wind-stress presets at `1c6785724`, in Safari 26.6.1:
[20261115-114527-wind-stress](tested-devices/ipad-pro-13-safari/20261115-114527-wind-stress.md).
Each preset holds its ceiling. The settled intervals read 15.54, 15.69, 15.64 and 15.66 ms from Low
to Ultra. The heavier-load intervals rise to 19.90, 26.69, 33.31 and 35.35 ms. Each stays inside the
tightest end of D-241's range for its preset: 30.8, 43.9, 62.5 and 71.1. The governor takes the
render scale to 0.95 under load at Low, Medium and High and leaves it at 1.00 at Ultra. The device's
GPU timer returns no usable figure, as its earlier wind-stress record says, so the rows rest on the
frame interval and the governor's state.

### The splats add-on at its full count, iPad Pro 13 and Galaxy S24

The splats streaming page drew a 400,000-splat cloud at the Low preset on the cloud iPad and the
cloud S24-class phone ([its plan](devices.md#the-splats-plan)). Each path drew exactly the budget
that it settled on, so the cloud stayed within it.

| Device and path | Budget | Drawn | Chunks | Presented fps | First frame |
| --- | --- | --- | --- | --- | --- |
| iPad Pro 13, WebGPU | 100,000 | 100,000 | 10 | 1.07 | 28.6 s |
| iPad Pro 13, WebGL2 | 50,000 | 50,000 | 10 | 3.29 | 28.0 s |
| Galaxy S24, WebGL2 | 37,500 | 37,500 | 10 | 12.4 | 27.5 s |

The iPad's display ran at 59 Hz. The S24's ran at 30 Hz, so the runner marks its timing figures
unreliable. The cloud in these runs was built in the page's code and handed to the add-on as a blob,
so the add-on downloaded no stream. The add-on's streaming reads an index and downloads
only the chunks that the view needs.

The runs:
[20261024-074806-splats](tested-devices/ipad-pro-13-safari/20261024-074806-splats.md) and
[20261024-074630-splats](tested-devices/galaxy-s24-sm-s921b-chrome/20261024-074630-splats.md).

### A real scan in the splats add-on, iPad Pro 13 and Galaxy S24

The splats plan also times the splats demo, which streams the Bolton Priory scan of 1.7 million
splats from the sample content. The engine chose Low on both devices, and the scan held the
display's rate on every path. The generated cloud, whose cards cover the screen many times over,
rose from 1.06 to 10.98 fps on the iPad's WebGPU path once the splats drew unlit with cards along
each ellipse's axes ([D-298](decisions/D-298-real-scan-splats.md)).

| Device and path | The scan, presented fps | 400,000-splat cloud, presented fps | Display |
| --- | --- | --- | --- |
| iPad Pro 13, WebGPU | 59.89 | 10.98 | 60 Hz |
| iPad Pro 13, WebGL2 | 60.05 | 19.58 | 60 Hz |
| Galaxy S24, WebGL2 | 29.18 | 29.12 | 30 Hz |

The S24's display ran at 30 Hz, so its rates show only that the pages keep up with it. The runs:
[20261102-144656-splats](tested-devices/ipad-pro-13-safari/20261102-144656-splats.md) and
[20261102-145233-splats](tested-devices/galaxy-s24-sm-s921b-chrome/20261102-145233-splats.md).

### The splats add-on streaming, iPad Pro 13 and Galaxy S24

Both cloud devices ran the streaming plan ([its plan](devices.md#the-splats-plan)).
The page read an index of 11 chunk files, 5,628,772 bytes for 400,000 splats, and the add-on
downloaded only the chunks that the view asked for.

| Device and path | Chunks loaded at the first view | Bytes at the first view | Bytes in the cloud | Presented fps |
| --- | --- | --- | --- | --- |
| Galaxy S24, WebGL2 | 3 of 11 | 1,890,725 | 5,628,772 | 12.74 |
| iPad Pro 13, WebGL2 | 5 of 11 | 3,451,272 | 5,628,772 | 3.28 |
| iPad Pro 13, WebGPU | 11 of 11 | 5,628,772 | 5,628,772 | 1.06 |

The S24's view needed 34% of the cloud, and the iPad's WebGL2 view 61%. The iPad's WebGPU path
loaded the whole cloud: the engine's startup preset check drew at Medium, whose budget wanted every
chunk at a coarse level, before it settled at Low. No chunk failed on any page, and each draw held
its settled budget: 37,500, 50,000 and 75,000 splats.

The 100,000-splat quarter clouds arrived whole on both devices, because each cut made one chunk of
almost all the splats.

The S24's display ran at 30 Hz and the computer was loaded, so the timing figures are unreliable. The
rates match the full-count runs of the same cloud: 12.4, 3.29 and 1.07 frames a second.

The runs:
[20261024-171907-splats](tested-devices/ipad-pro-13-safari/20261024-171907-splats.md) and
[20261024-171610-splats](tested-devices/galaxy-s24-sm-s921b-chrome/20261024-171610-splats.md).

### The splats add-on at a quarter of its count, iPad Pro 13

The splats streaming page drew 100,000 splats at the same pixel count as its full run of 400,000
([its plan](devices.md#the-splats-plan)).

| Path | Drawn | Budget | FPS | First frame |
| --- | --- | --- | --- | --- |
| WebGPU | 100,000 | 250,000 | 2.84 | 26.5 s |
| WebGL2 | 25,003 | 37,500 | 6.88 | 26.3 s |

The full count drew 1.07 frames a second on WebGPU and 3.29 on WebGL2 in the same cloud. So a
quarter of the count gave between two and three times the rate, and not four times.
The cards' fill sets much of the cost, and the work of each splat sets the rest.

The WebGPU budget reads 250,000, which is Medium's count rather than Low's 100,000. The page reported
again only when the drawn count changed. This cloud's 100,000 splats fit under both Medium's 250,000
and Low's 100,000, so the move to Low changed no drawn count, sent no new report, and left
Medium's figure in place.

The run: [20261024-111706-splats](tested-devices/ipad-pro-13-safari/20261024-111706-splats.md).

### S3's 256 lights with depth-fitted clusters, iPad Pro 13 and Galaxy S25

The fit's before and after ran the device runner's bench plan: S3 on null3D's WebGPU page, three
runs of 10 s warm-up and 10 s measured each. The iPad chose Medium, where the fit runs, and the S25
chose Low, where it stays off.

| Device | Preset | Before, GPU ms | After, GPU ms | Light depth pass, ms |
| --- | --- | --- | --- | --- |
| iPad Pro 13 | Medium | 8.41 | 6.23 | 0.162 |
| Galaxy S25 | Low | 19.01 | 19.14 | none: the fit is off |

The iPad saves 2.18 ms, thirteen times the new pass. The phone's frame stays within the 0.1 ms that
two runs of the before build differ. The S25's display runs at 30 Hz, so the runner marks its
timing figures unreliable; its GPU times compare between its sessions. The S25 stands in for the
S24 class by the owner's ruling. [D-264](decisions/D-264-light-cluster-depth-fit.md) gives the
reason for each preset's choice.

The runs, before and after each device:
[20261030-150954-bench](tested-devices/ipad-pro-13-safari/20261030-150954-bench.md),
[20261030-162243-bench](tested-devices/ipad-pro-13-safari/20261030-162243-bench.md),
[20261030-150954-bench](tested-devices/galaxy-s25-sm-s931b-chrome/20261030-150954-bench.md) and
[20261030-162243-bench](tested-devices/galaxy-s25-sm-s931b-chrome/20261030-162243-bench.md).

## The sky's cloud tier on an iPad, an S24 and an S25

The clouds plan drew the sky alone, with the tier off and on in turn. Each page sets the step count
itself, so the tier draws on a path whose preset stops at Medium. The pages ran through BrowserStack
Automate, and each folder's README holds the device's facts.

| Device | Browser | Preset | Figure | Measured against | Run |
| --- | --- | --- | --- | --- | --- |
| iPad (10th generation), A14 | Safari 27.0 | Medium, a tablet's start preset; the page sets the steps | The tier's 32-step WebGPU frame stays within Safari's timer noise of the flat layer, 6.10 against 4.04 ms at render scale 1, and the 64-step page is within 0.14 ms of it | The flat layer in the same session, in turn | [20261031-233224-clouds](tested-devices/ipad-10th-generation-safari/20261031-233224-clouds.md) |
| iPad (10th generation), A14 | Safari 27.0 | Medium, a tablet's start preset; the page sets the steps | WebGL2's largest frame difference is 0.67 ms across the three step counts and both render scales | The flat layer in the same session, in turn | [20261031-233224-clouds](tested-devices/ipad-10th-generation-safari/20261031-233224-clouds.md) |
| Galaxy S24 (SM-S921B), Xclipse 940 | Chrome 152.0.7977.54, Android 16 | Low, a phone's start preset; the page sets the steps | The device has no WebGPU path, so its six WebGL2 pages ran. Every page held the 30 Hz display's 33.3 ms, including 64 steps, so 32 steps cost under half a frame | The High preset's 16.7 ms budget at 60 frames a second | [20261031-234019-clouds](tested-devices/galaxy-s24-sm-s921b-chrome/20261031-234019-clouds.md) |
| Galaxy S25 (SM-S931B), Adreno 830 | Chrome 152.0.7977.54, Android 15.0 | Low and Medium, the page sets the steps 32, 16 and 64 | The display is fixed at 30 Hz, so its frame intervals, 33.325 to 33.330 ms on both sides, are the floor and not the cost. The WebGPU timer reads 1.507 ms for the flat layer against 1.573 ms at 32 steps and scale 1, a cost of 0.066 ms at a timer step of 0.033 ms, far inside the 16.7 ms budget; WebGL2 gives this device no GPU timer | The High preset's 16.7 ms budget at 60 frames a second | [20261103-032559-clouds](tested-devices/galaxy-s25-sm-s931b-chrome/20261103-032559-clouds.md) |

The S24's display ran at 30 Hz, so its frame intervals are not a cost and its 64-step page is a
bound: a cost that grows with the steps puts 32 steps under half of the frame, which the page holds.
The iPad rows compare the tier with the flat layer within one session. The S25's display is fixed at
30 Hz on this service as well, so its frame intervals are its floor; its WebGPU timer is what
measures the tier there, at 0.066 ms for the High tier's 32 steps, and its WebGL2 path gives no
timer.

The occlusion switch's share on this device was measured at the same head: [20261115-142527-vegetation](tested-devices/ipad-pro-13-safari/20261115-142527-vegetation.md), at 52303fe23, drew Creek High twice and read 85.82 ms against 87.71. Neither run had the effect off. Both addresses carried `?ao=off`, and neither the page nor the sketch reads an `ao` parameter. Both prepass rows are drawn, at 7.37 and 7.48 ms, and that prepass exists only while the effect draws. So the two rows are one setting measured twice, their 1.89 ms difference is run-to-run spread, and ambient occlusion is unmeasured rather than refuted. The page's own switch is `off=ao`.

The phone ran the same four wind-stress presets at `2aafb691c`, in Chrome 152.0.7977.54 on Android 15: [20261115-183629-wind-stress](tested-devices/galaxy-s25-sm-s931b-chrome/20261115-183629-wind-stress.md). Every preset reads the display's 30 Hz cap of 33.33 ms, so the rows hold by pacing; the GPU time inside that interval is the honest figure, 5.28, 6.82, 11.34 and 20.97 ms from Low to Ultra.
