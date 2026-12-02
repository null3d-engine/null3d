# Creek on phones: CPU and GPU frame time

Date: 2026-12-03. Worktree: `fps-gpu`. Branch: `hiddentao/fps-gpu` at `b09216edf`.
Plan: `vegetation`, on BrowserStack Automate's real phones through BrowserStack Local.

Purpose: measure the frame time of the current Creek showcase on the phones that the native port
targets, and split it into CPU and GPU time. The result is the GPU side of the decision about
whether a native port can reach 60 frames per second.

## Method

Each session ran one device at a time. The page fixed the WebGPU path, the Creek demo, the preset
and the render scale:

```
?gpu=webgpu&demo=creek&preset=<preset>&target-fps=1&seconds=5&grown
```

`grown` holds the first frame until the scene's models stand, so the window measures the finished
garden. `target-fps=1` keeps the quality governor from lowering the render scale. The heading in
every result reads `scale 1.00`.

The page then calls `engine.measure(5)`. The fields come from the engine's frame records:

- **Interval**: the render thread's presented frame intervals, in milliseconds. The median and the
  95th percentile are below.
- **CPU**: the busiest thread's busy time per frame. This is not the sum of all threads.
- **GPU**: the GPU's own time per frame, from timestamp queries. The engine times one frame in
  eleven by default, so a slow row has few samples. The sample count is in the table.
- **Draws and triangles**: draws are the engine's per-frame counter median. Triangles are the
  engine's counter median on the iPhone. The overlay's triangle figure is one sampled frame and did
  not arrive on Safari; the Android rows use that figure, because their runs predate the counter
  field's addition.
- **Drawing buffer**: the canvas's backing store, read from `canvas.width` and `canvas.height`.
  I added that fact and the viewport to the page's result, and the engine's triangle counter with
  it. The change adds fields to the result and changes no engine behavior or rendering
  (`tests/pages/demo-device.ts`).

The display rate is the runner's measurement before each page. The page's own in-run reading agrees
on the Pixel and the iPhone. On the Galaxy S25 the in-run reading varied between 60 and 24 Hz, so
the runner's 30 Hz and the exact 33.33 ms Low interval are the evidence for a 30 Hz display there.
The harness marks the S25's timing figures unreliable for that reason.

The drawing buffer follows the viewport, the device pixel ratio and the preset's pixel-ratio cap:
1.5 at Low, 2 at Medium and High, and no cap at Ultra.

The GPU time comes from the same `engine.measure` path that produced the GPU column of the Galaxy
S25 record of 2026-11-15.

### Devices

| Device | System | Browser | GPU (WebGPU adapter) | Cores | CSS screen | Viewport | DPR |
| --- | --- | --- | --- | ---: | --- | --- | ---: |
| Samsung Galaxy S25 (SM-S931B) | Android 15.0 | Chrome 152.0.7977.54 | Qualcomm Adreno 830 (`adreno-8xx`) | 8 | 360 x 780 | 360 x 621 | 3 |
| Google Pixel 9 | Android 17 | Chrome 152.0.7977.54 | ARM Mali-G715 (`valhall`) | 8 | 412 x 924 | 411 x 753 | 2.625 |
| Apple iPhone 17 | iOS 26 | Safari 26.6 | Apple GPU | 4 | 402 x 874 | 402 x 688 | 3 |

All three devices offer core WebGPU and compatibility mode. Only the core WebGPU path is measured
here.

## Results

Frame time is the median presented interval. `fps` is the frames presented over the 5 s window. A
row marked *settled* waited 30 s after the first frame before it measured. Triangles are from a
sampled overlay frame on the Android phones and from the engine's counter median on the iPhone, so
they differ slightly in precision, not in scene.

| Device | Preset | Display | Drawing buffer | fps | Median (ms) | p95 (ms) | CPU (ms) | GPU (ms) | GPU samples | Draws | Triangles | Verdict |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Galaxy S25 | Low | 30 Hz | 540 x 932 | 28.6 | 33.33 | 37.46 | 2.32 | 25.89 | 14 | 650 | 2.09 M | Display-paced; GPU-limited to about 39 fps |
| Galaxy S25 | Medium | 30 Hz | 720 x 1243 | 4.7 | 208.29 | 350.67 | 2.92 | 198.48 | 2 | 643 | 3.08 M | GPU-bound |
| Galaxy S25 | High | 30 Hz | 720 x 1243 | 4.2 | 249.96 | 400.45 | 3.46 | 224.53 | 2 | 996 | 4.84 M | GPU-bound |
| Galaxy S25 | Ultra | 30 Hz | 1080 x 1864 | 2.4 | 416.55 | 791.57 | 4.45 | 401.21 | 1 | 999 | 6.12 M | GPU-bound |
| Pixel 9 | Low | 60 Hz | 617 x 1130 | 18.2 | 50.03 | 100.03 | 7.72 | 50.00 | 9 | 649 | 2.18 M | GPU-bound |
| Pixel 9 | Medium | 60 Hz | 823 x 1506 | 8.5 | 100.08 | 216.84 | 8.22 | 108.27 | 5 | 644 | 3.17 M | GPU-bound |
| Pixel 9 | High | 60 Hz | 823 x 1506 | 7.5 | 116.73 | 133.38 | 21.96 | 119.34 | 4 | 996 | 5.04 M | GPU-bound; CPU also over the 60 fps budget |
| Pixel 9 | Ultra | 60 Hz | 1080 x 1977 | 5.5 | 166.77 | 210.29 | 24.34 | 169.02 | 3 | 998 | 5.93 M | GPU-bound; CPU also over the 60 fps budget |
| iPhone 17 | Low, settled | 60 Hz | 603 x 1032 | 44.1 | 22.85 | 25.65 | 1.98 | 15.48 | 21 | 254 | 2.21 M | Not GPU-bound; the presented path holds 44 fps |
| iPhone 17 | High | 60 Hz | 804 x 1376 | 2.1 | 182.96 | 567.07 | 3.96 | 165.34 | 3 | 376 | 4.85 M | GPU-bound |

The iPhone Low row has two windows. The immediate window, without the settle, presented 22.0 fps
with a 22.63 ms median, and it held one 4.2 s stall. The settled window has no stall and shows the
steady 44.1 fps. The 4.2 s stall is a real first-use freeze, not a steady frame.

The iPhone High window held a 7.2 s stall (its p99 interval is 5.55 s). Its median interval and its
GPU time come from the frames before and after it. Two separate runs measured 164.0 and 165.3 ms of
GPU time, so that figure repeats. Its typical interval is 183 ms, about 5.5 fps without the stall.

The Galaxy S25 presented 28.6 fps at Low because its display runs at 30 Hz. The GPU work allows
about 39 fps (1000 / 25.89). The display, not the GPU, sets the presented rate in that row. Medium,
High and Ultra present less than 30 fps, so their display is not the cap.

On the Pixel and the iPhone, the display runs at 60 Hz. The Pixel's intervals are exact multiples
of the 16.67 ms period: 50.03 ms is three periods, 100.08 is six, 116.73 is seven, and 166.77 is ten.
The GPU work fills those periods, so the rows are GPU-bound.

### Against the 60 fps budget

A 60 fps frame has 16.67 ms for the GPU and 16.67 ms for the busiest CPU thread. The ratios below
divide each measured median by that budget.

| Device and preset | GPU / 16.67 | CPU / 16.67 | Holds 60 on the GPU? | Holds 60 on the CPU? |
| --- | ---: | ---: | --- | --- |
| Galaxy S25 Low | 1.55 | 0.14 | No | Yes |
| Galaxy S25 Medium | 11.91 | 0.18 | No | Yes |
| Galaxy S25 High | 13.47 | 0.21 | No | Yes |
| Galaxy S25 Ultra | 24.07 | 0.27 | No | Yes |
| Pixel 9 Low | 3.00 | 0.46 | No | Yes |
| Pixel 9 Medium | 6.50 | 0.49 | No | Yes |
| Pixel 9 High | 7.16 | 1.32 | No | No |
| Pixel 9 Ultra | 10.14 | 1.46 | No | No |
| iPhone 17 Low | 0.93 | 0.12 | Borderline: p95 is 17.27 ms | Yes |
| iPhone 17 High | 9.92 | 0.24 | No | Yes |

Only the iPhone 17 at Low has a median GPU time under the 60 fps budget. Its 95th percentile GPU
time, 17.27 ms, is over. Every Android row is between 1.6 and 24 times over the GPU budget.

## Limits

- **Cloud devices.** The device guide says cloud frame rates do not compare with a phone held in
  the hand, and that the page's GPU and CPU times carry the evidence. I use the GPU, CPU and counter
  figures that way. The S25 session's display ran at 30 Hz and the harness marks its timing figures
  unreliable; its presented rates are display caps or GPU-limited frames, not a free-running rate.
- **Short window.** Each row measures 5 s after the first frame. At the slow presets the GPU sampler
  took one to three samples. The medians repeat across two iPhone High runs and two S25 runs, but
  the p95 values at Ultra rest on one or two frames.
- **First-use stalls.** The immediate iPhone Low window held a 4.2 s stall and the iPhone High
  window held a 7.2 s stall. The settled Low row removes the stall from the steady figure. The High
  row has no settled sample.
- **The iPhone High row measures WebKit's core WebGPU path, not Metal.** The repo's driver-bug
  record documents a WebKit fault on this scene at Low and Medium on iOS. On this run Safari 26.6
  ran Low without the wedge, which the record did not expect. WebKit's core WebGPU path is not a
  direct proxy for the native Metal cost. The Android rows, and the iPhone Low row, are the better
  evidence for the hardware floor.
- **Same commit, different scene from November.** Creek at `b09216edf` is heavier than the scene in
  the 2026-11-15 S25 record: 2.09 M triangles at Low against 0.44 M there. The rows do not compare
  with that record.
- **CPU time is the busiest thread.** It is not the sum of the threads. The engine also reports all
  threads together; at the Pixel's High preset that sum has a 64.19 ms p95.
- **GPU timer.** All rows use WebGPU, whose timestamp query the engine supports on each browser.
  The timer samples one frame in eleven by default.
- **No heat reading.** Automate does not give the phone's heat, so the rows have no heat figure. The
  sessions were short and ran one device at a time.

## What this means for the native port

The page's JavaScript is not the limiter on the Galaxy S25 or the iPhone 17. Its busiest thread
takes 2.0 to 4.5 ms per frame at every preset measured, well inside the 16.67 ms budget. The Pixel
9's CPU reaches 22.0 ms at High and 24.3 ms at Ultra, but its GPU work is 119.3 and 169.0 ms there.

The GPU work alone is over the 60 fps budget at every row except iPhone Low. A native port removes
the page's JavaScript and the browser's presentation path. It does not remove the GPU's shader and
raster work for this scene, so it cannot reach 60 fps at Medium, High or Ultra on these phones. At
Low it can reach 60 only on the iPhone, where the GPU median is 15.48 ms, and only if the native
presentation path beats the 44 fps that Safari's WebGPU path holds. The Galaxy S25's Low GPU work,
25.89 ms, is already 1.55 times the budget.

These figures are the web build's GPU work, not a native build's. They set the floor that a native
port starts from.

## Raw results

Each folder holds `plan.json`, `summary.json`, the device facts, and the page results.

- `bench/native-h2/fps/gpu/runs/20261202-230405-vegetation-galaxys25`
- `bench/native-h2/fps/gpu/runs/20261202-230740-vegetation-pixel9`
- `bench/native-h2/fps/gpu/runs/20261202-231604-vegetation-iphone17` (High)
- `bench/native-h2/fps/gpu/runs/20261202-231848-vegetation-iphone17-low` (immediate window)
- `bench/native-h2/fps/gpu/runs/20261202-232302-vegetation-iphone17-low-settled`

The session logs are in `bench/native-h2/fps/gpu/logs/`.
