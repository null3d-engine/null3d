# D-417: The preset values

Status: set by M1-G6, from a Mac's runs and the reruns on the S24+ and the iPad. The S24+ holds its gate at Low. The iPad misses its gate at Medium once it is warm, for reasons that no shadow value changes. So the owner judges the iPad's gate at Low, where it passes. M1-G6 keeps the governor's thresholds of M1-G5: in every measured second of the reruns, the render scale held still, with no step up or down. Open: whether the chooser should start the S24+ at Medium, and a follow-up measures the render scale on tile-based GPUs. Task: M1-G6. The settings that this record fixes at the start now change with the preset, apart from GPU occlusion ([D-489](D-489-calibration-at-first-run.md)).

Summary: Low draws 2 shadow cascades of 1,024 texels, and Medium 3 of 2,048 with the 5 x 5 filter. The S24+ holds its gate at Low and at Medium. A cool iPad passes at Medium, but a warm iPad holds 60 fps at Low only, so its gate runs at Low.

## Question

What shadow values does each preset use, and which gate does each device pass?

## Rule

Each device's chosen preset holds its target on S4 for a 10-minute run, with dynamic resolution at the preset's default range of render scales. Its completed rate stays at the target in at least 95% of the seconds after warm-up. The chooser picks Low on the S24+ (WebGL2), Medium on the iPad (WebGPU) and High on a Mac. The iPad's gate runs at Low, by the owner's decision below, although the chooser starts it at Medium. Within that rule, a preset draws the sharpest shadows that its devices hold.

## Values

The engine applies the shadow cascade count and map size of each preset. A directional light whose `shadow` options name neither takes the preset's values when it is created. `createEngine` takes `shadowCascades` and `shadowMapSize`, like the other settings fixed at the start. Three values move from the plan's starting values:

| Setting | Low | Medium | High | Ultra | Starting values |
| --- | --- | --- | --- | --- | --- |
| Shadow cascades | 2 | 3 | 3 | 4 | 1, 2, 3, 4 |
| Shadow map size in texels | 1,024 | 2,048 | 2,048 | 4,096 | unchanged |
| Shadow filter | 3 x 3 | 5 x 5 | 5 x 5 | 5 x 5 | 3 x 3 on Medium |

The other rows keep their starting values. Why each value moved:

- Low takes 2 cascades, not 1. One cascade spreads its 1,024 texels over the whole 200 m of shadow. A vehicle's shadow in S4 then drew as a smear of a few texels. With two, the near cascade ends at about 38 m, so the shadows near the camera get texels about five times finer. With 3 cascades of 2,048 texels on every light, the S24+ held 60 fps at Low in S4's 10-minute run. Its render scale stayed at 1. Two cascades of 1,024 texels draw the casters one time fewer, and fill a sixth of those texels.
- Medium keeps 3 cascades, not 2. With 2, the near cascade ends at about 38 m instead of 24 m, so its texels grow by about half. On the iPad at Medium, 3 cascades with the 3 x 3 filter show jagged shadow edges, as the owner saw.
- Medium takes the 5 x 5 filter, for those edges. The iPad draws at a pixel ratio of 2, where the 3 x 3 filter's edges show their steps. The governor lowers the filter to 3 x 3 as its last step when frames run long.

Shadow map memory, 4 bytes per texel in each cascade: Low 8 MiB, Medium and High 48 MiB, Ultra 256 MiB.

## Data

Chrome 154 drew S4 through Playwright on a MacBook Pro M5 Max, on WebGPU and WebGL2. The window was 1,400 x 778 CSS pixels at a pixel ratio of 1, on a 144 Hz display. Each page ran three times for 10 s, with `bun run bench:run --scenes s4 --pages null3d-webgpu,null3d-webgl2 --switches preset=<preset> --runs 3 --seconds 10`. Other helpers built and tested on the same Mac.

| Preset | Shadows | GPU ms per frame, WebGPU | Busiest thread ms, WebGPU | Busiest thread ms, WebGL2 |
| --- | --- | --- | --- | --- |
| Low, starting values | 1 cascade of 1,024 texels, 3 x 3 | 1.29 | 0.09 | 0.24 |
| Low, proposed | 2 cascades of 1,024 texels, 3 x 3 | 1.18 | 0.11 | 0.17 |
| Medium, starting values | 2 cascades of 2,048 texels, 3 x 3 | 1.14 | 0.12 | 0.26 |
| Medium, proposed | 3 cascades of 2,048 texels, 5 x 5 | 1.34 | 0.10 | 0.18 |
| High, unchanged | 3 cascades of 2,048 texels, 5 x 5 | 1.34 and 1.40 | 0.14 and 0.13 | 0.26 and 0.24 |

Every run held its target of 60 fps in every measured second, at a render scale of 1, with no quality step. The figures are medians of the three runs. The starting values ran before the proposed values, in one session.

A Mac holds every preset with room to spare, so its timings cannot choose between them. Its GPU time per frame stays within the noise of the runs. The phone and the tablet decide.

## Runs on the S24+ and the iPad

S4 and S3 run at each candidate, from a checkout of this branch. `?shadowCascades=`, `?shadowMapSize=` and `?shadowFilter=` replace a preset's shadow values on a benchmark page. The device runner's `--switches` gives them to every page of its bench plan. The candidates:

- S24+, Chrome and Brave, WebGL2: Low as proposed, and Low with 3 cascades of 2,048 texels. Then Medium, to see the room above Low.
- iPad, Safari, WebGPU: Medium as proposed; Medium with the 3 x 3 filter; and High.

Then the 10-minute gate run of the chosen preset on each device.

### The iPad's first runs, which do not count

Safari 26.6 on the iPad ran each iPad candidate from a checkout without the governor's Safari fix (#222). Each candidate drew S4 and S3 twice for 30 seconds. The gate drew S4 at Medium for 5 minutes, after 5 minutes of warm-up. The runs are `20261003-013953-bench`, `-014432-`, `-014914-` and `-015340-`. The GPU times come from timestamp queries.

| Candidate | S4 GPU ms, each run in order | S3 GPU ms | S4 fps | The engine's refresh reading | Lowest render scale | Quality steps |
| --- | --- | --- | --- | --- | --- | --- |
| Medium | 18.3, then 28.0 | 16.2 | 35.3 | 34.5 Hz | 1 | 0 |
| Medium, 3 x 3 filter | 23.9, then 24.1 | 16.1 | 33.6 | 32 Hz | 1 | 0 |
| High | 26.2, then 27.9 | 16.1 | 29.5 | 28.5 Hz | 1 | 0 |
| Medium, the gate | 27.9 | not run | 28.5 | 27 Hz | 1 | 0 |

Two faults make these runs useless for the rule:

- The display ran at 60 Hz, but the engine read 27 to 34.5 Hz. Without #222, it takes Safari's slowed frame callbacks for a slow display ([D-416](D-416-governor-thresholds.md)). The governor's budget grew with the frames, so it never lowered the render scale and took no step. The trace's target came from the same reading. The gate's 299 of 299 seconds "at the target" were seconds at 27 fps.
- Heat. The tablet was warm from the runs before, and the candidates ran back to back. Medium's two S4 runs, two minutes apart, took 18.3 and 28.0 ms. The half precision run shows the same ([D-09](D-09-half-precision.md)). On the same code, S3 took 9.3 ms in its first run and 15.6 ms five minutes later. So the run order can explain High's higher times, and the 3 x 3 filter's runs fall between Medium's two.

What the runs do show:

- Warm, at the full render scale, the iPad takes 24 to 28 ms of GPU time per S4 frame at Medium and High. That allows 36 to 42 fps at most. So Medium can hold 60 fps on the iPad only through dynamic resolution. The gate tests whether the governor finds a render scale that holds. Medium's lowest scale, 0.6, draws 36% of the pixels. The shadow maps keep their size at any scale.
- No run measured a cost of the 5 x 5 filter larger than the swing from heat.

So the proposed values stay. Nothing valid argues for a change. The gate at Medium may still miss its target after the governor reaches the render scale of 0.6. Then the governor lightens Medium's shadows: the far cascades draw less often, and then the filter drops to 3 x 3. The cascade count never changes while a preset runs.

### The reruns

The reruns use the runner's refresh check (#221). The runner page measures the display's rate before each page, and the summary flags a run below 55 Hz. With #222, the engine holds the display's rate in Safari too, so the trace's target is 60 fps. A run whose summary flags the refresh rate does not count.

The plan: each device starts cool. It rests with its screen off for 20 minutes before the first run, and again before its gate. The candidates take turns A, B, A, so the two A runs show how far heat moved the times. The commands, run from a checkout of this branch after `bun run build` and a restart of the dev server:

```sh
# iPad, Safari, WebGPU: Medium, High, then Medium again
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4,s3 --pages null3d-webgpu --runs 2 --seconds 30 --switches preset=medium
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4,s3 --pages null3d-webgpu --runs 2 --seconds 30 --switches preset=high
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4,s3 --pages null3d-webgpu --runs 2 --seconds 30 --switches preset=medium
# S24+, Chrome and Brave, WebGL2: Low, Low with 3 cascades of 2,048 texels, then Medium
bun tests/real-browsers.ts --plan bench --allow-no-webgpu --android chrome,brave --scenes s4,s3 --pages null3d-webgl2 --runs 2 --seconds 30 --switches preset=low
bun tests/real-browsers.ts --plan bench --allow-no-webgpu --android chrome,brave --scenes s4,s3 --pages null3d-webgl2 --runs 2 --seconds 30 --switches "preset=low&shadowCascades=3&shadowMapSize=2048"
bun tests/real-browsers.ts --plan bench --allow-no-webgpu --android chrome,brave --scenes s4,s3 --pages null3d-webgl2 --runs 2 --seconds 30 --switches preset=medium
# The gates, each after a rest: 5 minutes of warm-up, then 5 measured minutes
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 1 --seconds 300 --switches preset=medium
bun tests/real-browsers.ts --plan bench --allow-no-webgpu --android chrome,brave --scenes s4 --pages null3d-webgl2 --runs 1 --seconds 300 --switches preset=low
```

A gate passes when S4's completed rate holds the target in at least 95% of the measured seconds. Its trace also gives the lowest render scale and the quality steps, which show whether the governor flickers or steps late.

The reruns ran from this branch with main merged at `f46c0686`, which holds #221 and #222. The phone ran first, then the iPad and its gate, then the phone's gate after a rest of 10 minutes. The iPad's gate followed its candidates with no rest. All 8 runs passed every page. The runner read 59 to 60 Hz before each iPad page, and the engine read 60 Hz on both devices, so no run is flagged. The first iPad run's runner page gave no refresh reading; the engine read 60 Hz in it. The run folders are `20261003-050828-bench` to `-054951-` and `20261003-060005-bench`, in the device checkout's `target/runs`.

### The S24+ in the reruns

Chrome 154 and Brave 153 (Shields on) on WebGL2, S4 then S3, each twice for 30 s. The phone's WebGL2 has no GPU timer, so the busiest thread's time and the held rate are the only figures. Samsung's throttle level stayed at 0 in every run.

| Candidate | Browser | S4 busiest thread ms | S3 busiest thread ms | S4 seconds at 60 fps | S4 lowest fps | Skin peak |
| --- | --- | --- | --- | --- | --- | --- |
| Low | Chrome | 3.75 | 3.75 | 58 of 58 | 59 | 35.3 °C |
| Low | Brave | 3.48 | 3.23 | 59 of 59 | 58 | 37.0 °C |
| Low, 3 cascades of 2,048 texels | Chrome | 3.61 | 3.36 | 59 of 59 | 58 | 36.9 °C |
| Low, 3 cascades of 2,048 texels | Brave | 3.56 | 3.51 | 59 of 59 | 57 | 36.5 °C |
| Medium | Chrome | 3.94 | 3.52 | 58 of 58 | 58 | 37.6 °C |
| Medium | Brave | 3.85 | 3.58 | 58 of 58 | 58 | 37.9 °C |
| Low, the gate | Chrome | 3.77 | not run | 299 of 299 | 59 | 34.6 °C |
| Low, the gate | Brave | 3.49 | not run | 300 of 300 | 59 | 33.7 °C |

The render scale stayed at 1 and the governor took no step in any run. Every candidate held 60 fps, and the busiest thread's times differ by less than the runs' spread. So the phone shows room above Low, but it cannot rank the candidates' GPU cost. The gate passes at Low in both browsers.

### The iPad in the reruns

Safari 26.6.2 on WebGPU. Each candidate drew S4, then S3, then S4 and S3 again, each for 30 s. The GPU times are medians from timestamp queries, one figure for each 30-second run in order.

| Order | Candidate | S4 GPU ms | S3 GPU ms | S4 seconds at 60 fps | S4 lowest fps | S4 lowest render scale |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Medium | 12.56, then 16.98 | 9.53, then 16.23 | 9 of 60 (15%) | 43 | 0.6 |
| 2 | High | 13.01, then 21.16 | 14.34, then 16.20 | 1 of 58 (2%) | 36 | 0.75 |
| 3 | Medium | 12.55, then 17.45 | 15.26, then 16.07 | 6 of 59 (10%) | 44 | 0.6 |
| 4 | Medium, the gate | 16.95 | not run | 0 of 299 (0%) | 44 | 0.6 |

In the gate, every measured second ran at 44 to 47 fps, at a render scale of 0.6, with no step. The governor steps down after about a second over the budget, while it has a step left. So it had taken all of Medium's steps by the end of the warm-up. The render scale fell to 0.6, the far cascades' interval rose to 8 frames, and the filter dropped to 3 x 3.

What the reruns show:

- Heat sets the iPad's GPU time more than any preset value. Each candidate's first S4 run took about 12.6 ms, and its second, a minute later, 17 to 21 ms. S3 draws no shadow pass, because its point lights cast no shadows. It rose from 9.5 to 16.2 ms in the first candidate alone.
- Medium is lighter than High, as the chooser assumes. The first S4 runs, at like heat, are within 4% (12.56, 13.01 and 12.55 ms). Warm, High took 21.16 ms against Medium's 16.98 and 17.45 ms, and held its target in fewer seconds. High's lowest render scale is 0.75, against Medium's 0.6.
- Warm, Medium misses the gate on the iPad. The governor runs out of steps at about 45 fps.
- The shadow values do not cause the miss. In S4's frames that drew a far cascade, the two cascade passes took 0.18 and 0.49 ms of GPU time (medians of the first run). The passes after them took the rest of the frame. One cascade fewer, or smaller maps, would save less than 1 ms of the 17. The 5 x 5 filter costs nothing in a warm frame. The governor's last step has already replaced it with the 3 x 3 filter.
- The render scale seems to save little GPU time on the iPad. At 0.6 to 0.65, which draws 36% to 42% of the pixels, S4 took 12.6 to 17 ms. Main took 14.19 and 14.57 ms warm at the full scale. That was a heat check on main (runs `20261003-021900-bench` and `20261003-022158-bench`). The heat of those runs differed, so this comparison is not like for like. One possible cause: scene passes draw into a corner of targets the size of the canvas. A tile-based GPU may still clear, store or resolve every tile of those targets.

So the values stay. Low keeps 2 cascades of 1,024 texels although the S24+ held the 3 cascades of 2,048 texels. Low is the floor for phones weaker than the S24+. Its 2 cascades of 1,024 texels take 8 MiB of shadow map memory, against 48 MiB for 3 cascades of 2,048. Medium keeps 3 cascades of 2,048 texels and the 5 x 5 filter. Their cascade passes cost the iPad less than 1 ms, and the 5 x 5 filter draws only while the iPad has room.

The preset check's thresholds stay too ([D-415](D-415-preset-check-thresholds.md)). The check measures half a second at the start, and the iPad's miss comes from heat minutes later. No threshold at the start can see it.

## Decision on the iPad's gate

Decided by the owner:

- The preset chooser stays as it is. A cool iPad passes the preset check at Medium, so the engine starts it there. A preset that the page names always stays, so a developer can build for Medium or High on the iPad.
- On the iPad, the 0.1 promise of 60 fps on a warm device holds at Low only. The exit gate's S4 run on the iPad (item 3) is judged at Low.
- Medium and High on a warm iPad may run below 60 fps: about 45 at Medium in the reruns. The docs say so plainly: the quality presets page, the phones and tablets guide, the performance guide and the develop skill's performance reference.

The reasons:

- Heat, not the shadow values, slows the warm iPad. Its GPU time rose by a third or more within a minute at every candidate, and in S3, which draws no shadows. The cascade passes take under 1 ms of the 17 ms.
- The governor already takes every step it has, so no other value of Medium closes the gap.
- Developers keep the choice of fidelity. A slower rate with sharper shadows and edges can suit a product viewer, while a game can name Low.
- A chooser that picked Low on every tablet would draw cool tablets lighter than they can hold. The engine has no signal that tells a tablet that will heat from one that will not.

## Results of the gates at the decided presets

| Run | Result |
| --- | --- |
| The iPad's gate at Low: S4, Safari 26.6.2, WebGPU, 5 minutes of warm-up, then 5 measured minutes | Passed. It held 60 fps in 298 of 299 seconds, with a lowest of 56 fps. The render scale stayed at 1, with no step. GPU time was 12.65 ms per frame (median), 13.44 ms at the 95th percentile. The iPad rested about 20 minutes first, so this run started cool. The gate at Medium started warm, after the candidates. Run `20261003-073734-bench`, from #215's branch with main at `f46c0686` |
| The S24+'s gate at Medium: S4, Chrome and Brave, WebGL2 | Passed. Chrome held 60 fps in 300 of 300 seconds, and Brave in 299 of 299. The lowest was 58 fps, at a render scale of 1, with no step. The busiest thread took 4.05 ms in Chrome and 3.72 ms in Brave. The phone rested about 20 minutes first. Its skin peaked at 33.6 °C, at throttle level 0. Run `20261003-063922-bench`, from #215's branch with main at `f46c0686` |

```sh
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 1 --seconds 300 --switches preset=low
bun tests/real-browsers.ts --plan bench --allow-no-webgpu --android chrome,brave --scenes s4 --pages null3d-webgl2 --runs 1 --seconds 300 --switches preset=medium
```

So the iPad holds 60 fps at Low after 5 minutes of warm-up, as the decision needs. The S24+ keeps Medium for 5 minutes with room to spare, though the chooser starts it at Low, the floor for phones. Open: whether the chooser should start such a phone at Medium.

## Follow-ups

- Measure how much the render scale saves on tile-based GPUs such as the iPad's. The reruns hint that it saves little ("What the reruns show"). `?governor=off` keeps the scale at 1. So these runs compare the full scale with the governor's floor, A, B, A, from a cool start. If the scale saves little, scene passes could draw into targets of the scaled size on those GPUs. That would give up M1-G4's rule that a new scale makes no GPU object.

```sh
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 2 --seconds 30 --switches "preset=medium&governor=off"
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 2 --seconds 30 --switches preset=medium
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 2 --seconds 30 --switches "preset=medium&governor=off"
```
