# Creek frame time on phones and an iPad: what survives validation

Date: 2026-12-03. Worktree: `fps-gpu`. Branch: `hiddentao/fps-gpu` at `b09216edf`.
Plan: `vegetation`, on BrowserStack Automate's real phones and on an attached iPad Pro 2018.

Purpose: measure Creek's frame time on the devices that the native port targets, and split it into
CPU and GPU time. The first cloud sessions produced figures that failed the validity checks. This
note keeps the raw results, labels every excluded run, and counts only the rows that pass.

## What survives

One row passes every check: Creek at Low on the iPad Pro 2018, at 138.96 ms a frame and 120.18 ms of
GPU time. That GPU time is 7.21 times the 16.67 ms budget of a 60 fps frame. The iPad presents
7.14 frames a second.

No trustworthy High measurement exists. Creek High failed to build its pipelines on the iPad
(E1404, twice) and on the Pixel 10 (E1307). The cloud High rows are excluded or suspect.

The Android phone has one partial row: Creek at Low on the Pixel 10, at 83.02 ms a frame and
11.36 fps. Its frame time and CPU time are valid. Its GPU timer reports 325.03 ms, which is longer
than the frame it belongs to, so the GPU split is not usable there.

The iPhone 17 has no valid row. Its cloud sessions are excluded, as the validity rules below say.

## Validity rules

A row counts only when all of these hold:

- The harness measured the display and held its expected rate, with no thermal warning.
- The triangles are nonzero.
- The draws are near the captured Creek frame's count.
- The GPU time is coherent with the frame time.

The overlay's triangle readback returns 0 on WebKit, on the iPad and on the cloud iPhone alike. The
engine's own counter, added to the page result as `trianglesDrawn`, is the triangle source for those
rows. A zero in the overlay field alone does not show that the scene did not draw. The iPhone cloud
rows still fail the checks because the overlay's triangle count is 0 and the cloud device's state is
unverified.

The draw count is not a stable property of the scene. It follows the GPU path and the preset. The
iPad's 294 draws at Low sit near the 263 that the iPhone 17 record gives at Low on WebGL2, and its
2.74 M triangles and its overlay's own draw count, 271, agree with a real scene frame. The check
rules out a page that drew almost nothing, not a path that batches differently.

## Method

Each session ran one device at a time. The page fixed the WebGPU path, the Creek demo, the preset
and the render scale:

```
?gpu=webgpu&demo=creek&preset=<preset>&target-fps=1&seconds=5&grown
```

`grown` holds the first frame until the scene's models stand, so the window measures the finished
garden. `target-fps=1` keeps the quality governor from lowering the render scale. Every counted
row reads `scale 1.00` in its heading.

The page calls `engine.measure(5)`. The fields come from the engine's frame records:

- **Interval**: the render thread's presented frame intervals, in milliseconds.
- **CPU**: the busiest thread's busy time per frame. This is not the sum of all threads.
- **GPU**: the GPU's own time per frame, from timestamp queries. The engine times one frame in
  eleven by default, so a row has few samples.
- **Draws**: the engine's per-frame counter median.
- **Triangles**: the engine's counter median, or the overlay's sampled figure where noted.
- **Drawing buffer**: the canvas's backing store. I added that fact, the viewport and the triangle
  counter to the page result. The change adds fields and changes no engine behavior or rendering
  (`tests/pages/demo-device.ts`).

The display rate is the runner's measurement before each page. The page's own in-run reading is
recorded too. Where they differ, the note says so.

The iPad ran from the local network. Its runner page was reached over a trusted HTTPS tunnel
because the iPad does not trust this worktree's self-signed certificate authority. The page and the
frames run on the iPad; the tunnel carries the module downloads only.

## Counted and partial rows

The iPad rows are counted. The Pixel 10 row is counted for its frame time and CPU only; its GPU
column is shown but not used. The iPad Low row appears twice: the first window held two long
stalls, and the second did not.

| Run | Device | Preset | Display (Hz) | Harness warning | fps | Median / p95 (ms) | CPU (ms) | GPU (ms) | GPU samples | Draws | Triangles | Drawing buffer | Bound |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| iPad, second | iPad Pro 11-inch 2018, Safari 26.6.2, iPadOS 26.7 | Low | 60 (runner 59) | none | 7.14 | 138.96 / 154.59 | 7.84 | 120.18 | 4 | 294 | 2.74 M | 1791 x 1014 | GPU-bound |
| iPad, first | same | Low | 60 (runner 59) | none | 3.09 (6.76 without two stalls) | 142.32 / 204.28 | 8.58 | 119.23 | 4 | 292 | 2.73 M | 1791 x 1014 | GPU-bound |
| Pixel 10 | Google Pixel 10, Chrome 152, Android 16 | Low | 60 | none | 11.36 | 83.02 / 115.96 | 5.47 | 325.03, incoherent | 6 | 649 | 2.09 M | 617 x 1130 | GPU-bound by elimination; GPU magnitude unresolved |

The iPad's GPU time repeats: 119.23 and 120.18 ms. Its frame time repeats: 142.32 and 138.96 ms.
The Pixel 10's frame time, 83.02 ms, is shorter than its reported GPU time of 325.03 ms. A GPU pass
can exceed a presented interval when frames queue, but not by this ratio for every sample. The
frame is still not CPU-bound: the busiest thread takes 5.47 ms of an 83 ms frame.

## What the counted figures say

The 60 fps budget is 16.67 ms for the GPU and 16.67 ms for the busiest CPU thread.

| Row | GPU / 16.67 | CPU / 16.67 | Holds 60? | Frame rate |
| --- | ---: | ---: | --- | ---: |
| iPad Low | 7.21 | 0.47 | No | 7.14 fps |
| Pixel 10 Low | unresolved | 0.33 | No on the frame time | 11.36 fps |

The one trustworthy GPU figure, the iPad at Low, is seven times over the budget. The CPU is well
inside it. A native port removes the page's JavaScript and the browser's presentation path. It does
not remove the GPU shader and raster work, so it cannot reach 60 fps at Low on this iPad. The Pixel
10's frame time at Low is also far from 60, and its CPU is small, so the limit sits off the page's
JavaScript there too.

Creek High has no counted row. The GPU cost of High on any of these devices is unmeasured, and the
cloud High figures are not evidence.

## Excluded and suspect rows

These rows are kept as raw results and are not counted.

| Device | Preset | Display (Hz) | Harness warning | Median (ms) | CPU (ms) | GPU (ms) | Draws | Triangles | Status |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Galaxy S25 | Low | 30 (page read 60) | 30 Hz against 60; device hot | 33.33 | 2.32 | 25.89 | 650 | 2.09 M | Excluded, thermally throttled |
| Galaxy S25 | Medium | 30 (page read 60) | same | 208.29 | 2.92 | 198.48 | 643 | 3.08 M | Excluded, thermally throttled |
| Galaxy S25 | High | 30 (page read 24) | same | 249.96 | 3.46 | 224.53 | 996 | 4.84 M | Excluded, thermally throttled |
| Galaxy S25 | Ultra | 30 (page read 24) | same | 416.55 | 4.45 | 401.21 | 999 | 6.12 M | Excluded, thermally throttled |
| Pixel 9 | Low | 60 | none | 50.03 | 7.72 | 50.00 | 649 | 2.18 M | Suspect, device state unverified |
| Pixel 9 | Medium | 60 | none | 100.08 | 8.22 | 108.27 | 644 | 3.17 M | Suspect, device state unverified |
| Pixel 9 | High | 60 | none | 116.73 | 21.96 | 119.34 | 996 | 5.04 M | Suspect, device state unverified |
| Pixel 9 | Ultra | 60 | none | 166.77 | 24.34 | 169.02 | 998 | 5.93 M | Suspect, device state unverified |
| iPhone 17 | Low, settled | 60 (runner 59) | none | 22.85 | 1.98 | 15.48 | 254 engine, 242 overlay | 2.21 M engine, 0 overlay | Excluded, invalid |
| iPhone 17 | High | 60 (runner 59) | none | 182.96 | 3.96 | 165.34 | 376 engine, 339 overlay | 4.85 M engine, 0 overlay | Excluded, invalid |
| iPad Pro 2018 | High | 60 | none | no frame | none | none | none | none | Failed, E1404 pipeline build, twice |
| Pixel 10 | High | 60 | none | no frame | none | none | none | none | Failed, E1307 pipeline build |

The Galaxy S25's page read its own display at 60 Hz at Low and Medium and at 24 Hz at High and
Ultra. The runner read 30 Hz before every page, and the harness flagged the device as hot. Its
presented rates are caps or throttled frames, not free-running rates.

The Pixel 9's figures are geometrically a scene frame: 60 Hz, nonzero triangles, and 994 draws at
High. They are about four times the cool Galaxy S25 record of 2026-11-15 at High. The scene is also
heavier than that record's scene, 4.84 M triangles and 996 draws against 2.07 M and 149, so the
difference mixes scene growth with device state. Without a verified device state the row is not
counted.

The iPhone 17's cloud pages read 0 in the overlay's triangle field and 339 or 242 draws. The cloud
device's state is unverified, so the rows are not counted.

## Limits

- The iPad is a tablet, not a phone. Its landscape buffer, 1791 x 1014, is larger than the phones'
  buffers, so its GPU time is not a phone figure.
- No counted High row exists. The iPad and the Pixel 10 both failed to build a High pipeline, with
  E1404 and E1307. The cloud High rows are excluded or suspect.
- The Pixel 10's GPU timer is not usable. Its frame time and CPU time are.
- The cloud phone rows are excluded or suspect. Their frame rates and device states are not used.
- Each window is 5 s after the first frame. The counted rows have four to six GPU samples.
- The iPad's first window held two stalls, up to 6.6 s. The repeat had none and is the primary row.
- The tunnel that reaches the iPad carries downloads. It does not carry the frames.
- Creek at `b09216edf` is heavier than the scene in the 2026-11-15 records: 2.7 M triangles at Low
  on the iPad against 0.44 M there. The rows do not compare directly.

## What this means for the native port

The only trustworthy GPU figure is the iPad at Low: 120.18 ms. That is 7.21 times the 60 fps
budget, and the CPU is 7.84 ms. A native port can remove the CPU work and the browser's presentation
path, but it leaves the GPU's shader and raster work. It cannot reach 60 fps at Low on this iPad.

The Android phone's valid frame time at Low, 83.02 ms, is also far from 60, and its CPU is 5.47 ms.
The iPhone phone row is unmeasured. Creek High is unmeasured on every device that passed the
validity checks.

The cloud figures that the first draft used are withdrawn. They describe throttled or unverified
devices, and the note does not count them.

## Raw results

The folders under `bench/native-h2/fps/gpu/` are sorted by status. `README.md` there lists every run
and its reason.

- `runs/`: the counted iPad rows.
- `runs-partial/`: the Pixel 10 Low row, whose frame time is valid and whose GPU split is not.
- `runs-suspect/`: the Pixel 9 rows, kept but not counted.
- `runs-excluded/`: the thermally throttled S25 rows, the invalid iPhone rows, and the failed iPad
  High retry.
- `logs/`: the session logs.

`README.md` in that folder states the status of each run and the reason.
