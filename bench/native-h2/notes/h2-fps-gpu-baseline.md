# Creek GPU frame time on the tested devices

Date: 2026-12-03. Worktree: `fps-gpu`. Branch: `hiddentao/fps-gpu`, at the branch head for this
note. Code under test: `b09216edf`. Plan: `vegetation`.

Purpose: measure Creek's frame time on the tested devices, split it into CPU and GPU time, and
state what the figures support about 60 fps. The decisive row is the Pixel 9 at High, the one clean
60 Hz grown High measurement. The other rows carry clear statuses, and the earlier cloud
"excluded" labels are replaced by the statuses below.

## Result

- **Decisive row, Pixel 9 High:** 116.73 ms median frame, 119.34 ms median GPU time from four
  samples (115.80 to 133.69 ms), at 60 Hz, with 996 draws and 5.04 M triangles. The GPU work is
  7.16 times the 16.67 ms budget of a 60 fps frame. Even its fastest sample, 115.80 ms, is 6.9
  times over.
- **iPhone 17 High:** a measured WebKit GPU span of 69.55 to 191.30 ms, median 165.34 ms, from
  three samples. It is not an artefact, and it is not a native Metal measurement. A native gain of
  1.5 to 3 times is plausible; a 10 times gain is not. Even the fastest sample is 4.2 times over
  budget.
- **iPhone 17 Low, settled:** borderline. GPU median 15.48 ms is under the budget, p95 17.27 ms is
  over, and the serialized CPU plus GPU case is 17.46 ms. The page presents 44.06 fps. It is the
  only row close enough to test natively.
- **Galaxy S25:** the GPU timer values stand, but the display timing is unreliable for an unknown
  cause, which may be heat or the device's settings. The run has no heat reading. It is not proven
  to be thermally throttled. Low is 25.89 ms, 1.55 times the budget.
- **Pixel 10 Low:** the frame time is valid, 83.02 ms at 60 Hz with 649 draws and 2.09 M triangles.
  Its GPU timer is incoherent, so the split is not used. High failed with E1307.
- **iPad Pro 2018 Low:** a supporting local tablet row, 138.96 ms frame and 120.18 ms GPU time,
  7.21 times the budget. High failed with E1404.

## Method

Each session ran one device at a time. The page fixed the WebGPU path, the Creek demo, the preset
and the render scale:

```
?gpu=webgpu&demo=creek&preset=<preset>&target-fps=1&seconds=5&grown
```

`grown` holds the first frame until the scene's models stand. `target-fps=1` keeps the quality
governor from lowering the render scale. Every counted row reads `scale 1.00` in its heading.

The page calls `engine.measure(5)`. The fields come from the engine's frame records:

- **Presented fps**: the frames divided by the sum of their intervals. The first interval can start
  before the measure begins, so this is not the window rate. The window rate, the frames divided by
  the measured seconds, is reported beside it.
  An error in the engine's clock, which commit `9e403fbe5` ended, can make the **Window fps** column too high:
  the engine counted frames while it loaded its own code for the figures, and left that time out of
  the seconds. The true rate lies between the two columns.
- **Interval**: the render thread's presented frame intervals, in milliseconds.
- **CPU**: the busiest thread's busy time per frame. This is not the sum of all threads.
- **GPU**: the GPU timeline from the earliest pass begin to the latest pass end, from timestamp
  queries. It includes queue gaps between passes and any browser-inserted copies or resolves. It
  excludes presentation. The engine times one frame in eleven by default, so a row has few samples.
- **Draws**: the engine's per-frame counter median.
- **Triangles**: the engine's counter median.
- **Drawing buffer**: the canvas's backing store. I added that fact, the viewport and the triangle
  counter to the page result. The change adds fields and changes no engine behavior or rendering
  (`tests/pages/demo-device.ts`).

The overlay's triangle readback returns 0 on WebKit. The engine counter is the triangle source for
every row. A zero in the overlay field alone does not show that the scene did not draw.

The 60 fps test is whether `max(cpuMs, gpuMs)` exceeds 16.67 ms. The presented rate is quantized to
the display's vsync, so `1000 / max(cpuMs, gpuMs)` is only an upper bound. The serialized case,
`cpuMs + gpuMs`, is reported for the borderline row.

The iPad ran from the local network. Its runner page was reached over a trusted HTTPS tunnel
because the iPad does not trust this worktree's self-signed certificate authority. The page and the
frames ran on the iPad; the tunnel carried the module downloads only.

## Galaxy S25

Both runs are counted for their GPU timer values. The display timing is unreliable, and the cause is
unknown: the run has no heat reading, so heat is one possible cause, not a finding. The runner and
the device measured 30 Hz before every page. The page's own reading was 30 Hz at Low and Medium in
the first run, 60 Hz at Low and Medium in the second, and 24 Hz at High and Ultra in both. The
33.33 ms Low interval is consistent with a 30 Hz panel or with a 60 Hz panel that the 25.89 ms
frame misses on every second vsync. Either way the presented rate is about 30, and the GPU work is already 1.55 times the 60 fps
budget. The row is not called display-paced.

| Preset | Display, runner / page | Presented fps | Window fps | Median / p95 (ms) | CPU (ms) | GPU (ms, samples) | Draws | Triangles | Drawing buffer |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Low | 30 / 60 (first run 30) | 28.59 | 30.0 | 33.33 / 37.46 | 2.32 | 25.89, 15.60 to 28.44, n=14 | 650 | 2.09 M | 540 x 932 |
| Medium | 30 / 60 | 4.69 | 5.0 | 208.29 / 350.67 | 2.92 | 198.48, 183.89 to 213.06, n=2 | 643 | 3.08 M | 720 x 1243 |
| High | 30 / 24 | 4.18 | 4.4 | 249.96 / 400.45 | 3.46 | 224.53, 220.33 to 228.72, n=2 | 996 | 4.84 M | 720 x 1243 |
| Ultra | 30 / 24 | 2.40 | 2.4 | 416.55 / 791.57 | 4.45 | 401.21, one sample | 999 | 6.12 M | 1080 x 1864 |

The first run repeats the GPU values: Low 26.61 ms and High 221.51 ms. It is archived as
`runs/20261202-230017-vegetation-galaxys25-first`; the second run is
`runs/20261202-230405-vegetation-galaxys25`.

### The old S25 record does not check these figures

The 2026-11-15 record cannot be used as a cross-check. Its High row is 31.06 ms at 2.07 M triangles
and 149 draws. The cloud Low is 25.89 ms at 2.09 M triangles and 650 draws. That compares High with
Low, a non-grown scene with a grown one, and 149 draws with 650. The old record does not give the
resolution or the pass set. Its Low row is 14.16 ms at 0.44 M triangles, while the cloud Low is
25.89 ms at 2.09 M triangles. Neither pair is the same work, so the agreement of 25.89 with 31.06
is a coincidence of different work. It does not show that the cloud GPU times are, or are not,
inflated. The S25 display timing stands as unreliable for an unknown cause.

## Pixel 9

This is the clean cloud run: 60 Hz, no warning, nonzero engine triangles, and a High draw count
within about 10 per cent of the capture's indirect path.

| Preset | Display, runner / page | Presented fps | Window fps | Median / p95 (ms) | CPU (ms) | GPU (ms, samples) | Draws | Triangles | Drawing buffer |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Low | 60 / 60 | 18.17 | 19.8 | 50.03 / 100.03 | 7.72 | 50.00, 48.63 to 51.12, n=9 | 649 | 2.18 M | 617 x 1130 |
| Medium | 60 / 60 | 8.48 | 10.2 | 100.08 / 216.84 | 8.22 | 108.27, 104.27 to 118.62, n=5 | 644 | 3.17 M | 823 x 1506 |
| High | 60 / 60 | 7.46 | 8.8 | 116.73 / 133.38 | 21.96 | 119.34, 115.80 to 133.69, n=4 | 996 | 5.04 M | 823 x 1506 |
| Ultra | 60 / 60 | 5.45 | 5.6 | 166.77 / 210.29 | 24.34 | 169.02, 161.42 to 170.98, n=3 | 998 | 5.93 M | 1080 x 1977 |

The High row is the decisive GPU row. Its GPU work is 7.16 times the 60 fps budget, and all four
samples are over it. The CPU is 21.96 ms, also over the budget, but the GPU is the larger limit.

## iPhone 17

The cloud iPhone's overlay never showed its triangle count. The engine counter read 4.85 M triangles
at High and 2.21 M at Low, and the draws are 376 and 254. The High run repeats: 163.97 ms in the
first run and 165.34 ms in the second, with sample ranges of 69.86 to 188.40 and 69.55 to 191.30.
Both runs are archived.

| Preset | Display, runner / page | Presented fps | Window fps | Median / p95 (ms) | CPU (ms) | GPU (ms, samples) | Draws | Triangles | Drawing buffer |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Low, settled | 59 / 60 | 44.06 | 45.39 | 22.85 / 25.65 | 1.98 | 15.48, 13.26 to 17.36, n=21; p95 17.27 | 254 | 2.21 M | 603 x 1032 |
| High | 59 / 60 | 2.13 | 4.80 | 182.96 / 567.07 | 3.96 | 165.34, 69.55 to 191.30, n=3 | 376 | 4.85 M | 804 x 1376 |

The High row's 7.2 second event is a first-frame gap caught at the start of the immediate window,
not a mid-window GPU stall. `firstFrameMs` is 42.26 s and `firstFrameDoneMs` is 49.03 s, a 6.77 s
gap. The largest interval, 7.18 s, carries it. No GPU sample is seconds long. The presented 2.13 fps
is depressed by that gap; the window rate is 4.80 fps and the median interval, 183 ms, is about 5.5
fps.

The High row is a measured GPU-timeline span on WebKit, and it may overstate a native Metal frame.
WebKit may add copies or resolves, and native Metal is unmeasured. A native gain of 1.5 to 3 times
is plausible. Even then, the span would be 55 to 110 ms, over the 16.67 ms budget. The fastest
sampled frame, 69.55 ms, is already 4.2 times over.

The Low row is borderline. The GPU median is under the budget, the p95 and the serialized case are
over, and the page presents 44.06 fps. It is the one row near enough to test natively; whether it
holds 60 depends on the native path.

The immediate Low run, `runs/20261202-231848-vegetation-iphone17-low`, holds the 4.2 s first-frame
gap. The settled run, `runs/20261202-232302-vegetation-iphone17-low-settled`, is the primary row.

## Pixel 10

| Preset | Display, runner / page | Presented fps | Window fps | Median / p95 (ms) | CPU (ms) | GPU (ms, samples) | Draws | Triangles | Drawing buffer |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Low | 60 / 60 | 11.36 | 11.8 | 83.02 / 115.96 | 5.47 | 325.03, 299.89 to 351.60, n=6, incoherent | 649 | 2.09 M | 617 x 1130 |

The Low row meets the validity checks: 60 Hz, nonzero engine triangles, 649 draws, the same as the
other phones' Low rows, and no thermal warning. Its frame time and CPU time are valid. The GPU
timer reports 325.03 ms against an 83.02 ms frame, so the GPU split is not usable. The frame is
still not CPU-bound: the busiest thread takes 5.47 ms of the 83 ms frame.

Creek High failed with E1307: the render worker's driver could not build a custom material
pipeline, with `VK_ERROR_UNKNOWN`. The run is in `runs-partial/20261202-234416-vegetation-pixel10`.

## iPad Pro 2018

This is a supporting local row. The iPad is a tablet, and its landscape buffer is larger than the
phones' buffers, so its GPU time is not a phone figure.

| Preset | Display, runner / page | Presented fps | Window fps | Median / p95 (ms) | CPU (ms) | GPU (ms, samples) | Draws | Triangles | Drawing buffer |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Low | 59 / 60 | 7.14 | 7.39 | 138.96 / 154.59 | 7.84 | 120.18, 114.26 to 123.13, n=4 | 294 | 2.74 M | 1791 x 1014 |

The first Low run held two stalls, and the repeat did not. The GPU time repeats within one
millisecond: 119.23 and 120.18 ms. The first run is `runs/20261202-233058-vegetation-ipad`; the
repeat is `runs/20261202-234734-vegetation-ipad-low-r2`.

Creek High failed with E1404, a pipeline build failure, before the first frame, in two attempts. The
second attempt is `runs-excluded/20261202-234320-vegetation-ipad-high-retry`.

## Against the 60 fps budget

The budget is 16.67 ms for the GPU and 16.67 ms for the busiest CPU thread. The serialized case is
the sum of the two.

| Row | GPU / 16.67 | CPU / 16.67 | CPU + GPU (ms) | Holds 60? |
| --- | ---: | ---: | ---: | --- |
| Pixel 9 High, decisive | 7.16 | 1.32 | 141.30 | No |
| Pixel 9 High, fastest sample | 6.95 | 1.32 | 137.76 | No |
| S25 High | 13.47 | 0.21 | 227.99 | No; display timing unreliable |
| iPhone High, median | 9.92 | 0.24 | 169.30 | No; WebKit span |
| iPhone High, fastest sample | 4.17 | 0.24 | 73.51 | No |
| iPhone Low, median | 0.93 | 0.12 | 17.46 | Borderline; p95 and serialized over |
| iPhone Low, p95 | 1.04 | 0.12 | 19.25 | No on the p95 |
| S25 Low | 1.55 | 0.14 | 28.21 | No; needs a 1.55 times cut |
| Pixel 10 Low | frame 83.02 ms | 0.33 | not usable | No on the frame time |
| iPad Low | 7.21 | 0.47 | 128.02 | No |

## What the figures support

The same-graph assumption matters. H2 keeps the engine's shaders, passes and resolution, so the web
build's GPU work is the floor it starts from. All-Rust could redesign the graph, which is a separate
question.

On the decisive Pixel 9 High row, the GPU work is 7.16 times the budget. Removing browser overhead
may give 1.5 to 3 times, not 7. The port cannot reach 60 fps at High on this device unless it also
cuts GPU work: fewer passes, fewer triangles, a lower resolution, or cheaper shaders.

The iPhone High row is a WebKit span of 69.55 to 191.30 ms. It may overstate native Metal, but even
a 3 times gain leaves 23 to 64 ms, over budget. The fastest sample alone is 4.2 times over.

The iPhone Low row is the only one close enough to test natively. Its GPU median is under, its p95
and serialized case are over, and the web path presents 44 fps. The S25 Low needs a 1.55 times cut,
so a native test could also settle that row. Neither row is ruled out.

These figures are the web build's GPU work, not a native build's. No native Creek frame exists.

## Draw and triangle agreement

The phones are on the same preset and grown state. The counts are within about 10 per cent of the
capture, and the camera moves, so exact equality is not expected.

- Pixel 9 High: 996 draws and 5.04 M triangles. The capture's indirect path has a median of 1,000
  draws and 5.30 M triangles. This is within about 10 per cent.
- iPhone High: 376 draws and 4.85 M triangles. The capture's direct path has a median of 411 draws
  and 5.29 M triangles. This is within about 10 per cent and is consistent with the direct path,
  below the capture's minimum draw count.
- The draw path is inferred from the counts; the engine's mode has no draw-path field.
- The Low rows have no capture to compare with.

## Limits

- The cloud frame rates are not a held phone's rates. The GPU and CPU times carry the evidence.
- The S25 display timing is unreliable, and the cause is unknown. The runner read 30 Hz; the page
  read 30 or 60 Hz at Low and Medium and 24 Hz at High and Ultra. The GPU timer values are kept
  with that caveat.
- Each window is 5 s after the first frame. The counted rows have 1 to 21 GPU samples.
- The iPhone High and Low immediate windows catch first-frame gaps, of 6.77 s and about 4.2 s. The
  gap is at the window start, not a GPU stall in the middle.
- The iPhone High row is a WebKit GPU-timeline span. It is not a native Metal measurement, and the
  native gain is unmeasured.
- No native Metal or Vulkan Creek frame exists. The native notes use a synthetic frame of 7,261
  triangles, which does not predict Creek's GPU time.
- The Pixel 10's GPU timer is incoherent with its frame time; only its frame and CPU times are used.
- The iPad is a tablet, and its buffer is larger than the phones'. Its row supports the direction,
  not the phone figure.
- The current build is heavier than the 2026-11-15 record at both Low and High: 2.09 M against
  0.44 M triangles at Low, and 4.84 M against 2.07 M at High. The old record cannot check these
  times.

## Raw results

Every folder is under `bench/native-h2/fps/gpu/`, and `README.md` there gives each run's status.

- `runs/`: the counted S25, Pixel 9, iPhone and iPad runs, including the first S25 and first iPhone
  High runs.
- `runs-partial/`: the Pixel 10 Low run, with its frame time valid and its GPU split not usable.
- `runs-excluded/`: the failed iPad High retry.
- `logs/`: the session logs.
