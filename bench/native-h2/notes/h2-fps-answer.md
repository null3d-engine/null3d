# Native port frame rate: parity with the web build

Date: 2026-12-03. Question: on Creek, the engine's showcase scene, will (a) the H2 port (native
Rust core and native WebGPU binding, TypeScript scene API and replay kept) and (b) an all-Rust
port match the frame rate of the existing web build on iOS and Android? And what frame rate is
that?

## Parity with the web build

Yes. On every preset measured, the web build is GPU-bound: the GPU time is far larger than the
browser's own CPU time, so the browser is waiting on the GPU, not on JavaScript. A port submits the
same GPU work, so it should deliver the web frame rate. The port removes CPU work, which can only
help where the web build was CPU-heavy; it does not add GPU work.

The one asymmetry is that a third-party iOS app runs JavaScript without the just-in-time compiler
that Safari has. The H2 port's JavaScript is therefore more expensive than the same code in Safari.
The measured H2 CPU at Creek's calls is 4.3 to 7.8 ms on the iPhone 17, against a Safari CPU of
about 4.0 ms, so the H2 CPU can be slightly higher, but the GPU time at High is 165 ms and at Low
15.5 ms, so the CPU stays far below it. The all-Rust port removes that JavaScript and cannot lose
on this comparison.

The frame rate the web build achieves today therefore becomes the native target, not 60.

## What that frame rate is

At Creek's High preset the GPU work is the frame rate, and it is seven times a 60 fps frame on the
one phone measured under clean conditions. The Pixel 9 held 60 Hz on the grown scene and reported
119.34 ms of GPU time from four tight samples. A 60 fps frame is 16.67 ms. The port does not change
the shaders, the 34 render passes or the 5.0 million triangles, so at High neither H2 nor all-Rust
reaches 60 on that phone: both present about 7.5 frames a second.

The iPhone 17 points the same way but is not a clean native measurement: Safari's WebGPU path
measured 165.34 ms, with samples from 69.6 to 191.3 ms, and even the fastest sampled frame is 4.2
times over the budget. Native Metal may be faster than WebKit, but the size of that gain is
unmeasured; even a threefold gain would not close a gap of seven to ten times. The Galaxy S25's run is flagged because its display timing was
unreliable; its 224.53 ms is indicative only.

At Creek's Low preset the Pixel 9 still misses: 50.00 ms of GPU time, three times the budget. The
iPhone 17 is the only row close enough to test natively: 15.48 ms median, 17.27 ms p95, with
Safari presenting 44 frames a second. It is borderline, not a result.

## Likely frame rates

The frame rate is set by the slower of CPU and GPU, quantized by the display's 16.67 ms period. The
CPU column is the worst end of the H2 band; the all-Rust CPU is lower but does not change any row,
because the GPU is slower in every case.

| Device | Preset | GPU ms | CPU H2 ms | CPU all-Rust ms | fps, both ports | Status |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Pixel 9 | High | 119.34 | 10.78-17.67 | 2.08-7.14 | 7.5 | clean 60 Hz row |
| Pixel 9 | Low | 50.00 | 10.78-17.67 | 2.08-7.14 | 20.0 | clean 60 Hz row |
| iPhone 17 | High | 165.34 | 4.34-7.76 | 1.95-4.93 | 6.0 | WebKit span, 69.6-191.3 ms |
| iPhone 17 | Low | 15.48 | 4.34-7.76 | 1.95-4.93 | up to 60 GPU-bound; presented 44 | borderline |
| Galaxy S25 | High | 224.53 | 10.22-13.31 (S24+ proxy) | 2.08-4.89 | 4.3 | display timing unreliable |
| Galaxy S25 | Low | 25.89 | 10.22-13.31 (S24+ proxy) | 2.08-4.89 | 30 | display timing unreliable |
| Galaxy S24+ | High | not measured | 12.69-16.12 | 2.08-4.89 | unmeasured (GPU) | H2 CPU ceiling ≤62 |
| iPad 2018 | High | not measured | 13.07-14.05 | 4.74-5.06 | unmeasured (GPU) | H2 CPU ceiling ≤71 |

## Why the port choice does not change these figures

The H2 port keeps the TypeScript scene API, the draw-list replay and the binding in
JavaScriptCore, and makes the Rust core and the WebGPU calls native. The all-Rust port moves the
scene update, batching, culling, draw-list production and submission into Rust. The CPU work they
remove is real and large: the model puts H2 at 4.3 to 17.7 ms a frame and all-Rust at 2.0 to 7.1 ms.
But the GPU time is larger than either at every preset measured, so removing CPU work cannot raise
the frame rate. Both ports submit the same draw graph: the same shaders, passes, triangles and
resolution.

An all-Rust port could redesign that graph, but that is rendering optimisation, not the language of
the hot path. The levers are lower resolution, fewer passes, fewer triangles and cheaper shaders.

## What would reach 60 fps

The frame rate is set by GPU work, so the answer is rendering cost:

- Lower the render resolution or the preset's pixel-ratio cap.
- Cut the 34 render passes, or run the expensive post chain at a lower resolution.
- Reduce the triangle load: 5.0 million at High, 1.49 million in the main opaque pass.
- Use level of detail and culling to fit the visible set into 16.67 ms.
- Keep the JavaScript path fast, but treat it as headroom, not the lever.

The engine already has a quality governor and preset system that can target a frame rate; 60 fps on
these phones means choosing a rendering budget the GPU can hold, with either port.

## How this was measured

**CPU.** A Creek-shaped scene in the real scene harness (67 objects, 41 batches, 5,990 instance
rows, camera-only motion), a native Rust core benchmark at the same shape, the measured replay and
binding at the captured 1,620 direct and 2,415 indirect calls, and the measured native Dawn record
and submit, scaled to 34 render passes. The totals are a best-case to worst-case envelope, not a
confidence interval. The integrated frame (scene update, replay, pack, bridge, decode, record and
submit in one loop) confirms that the loop runs end to end and gives an upper bound for the packed
binding: on the iPad at Creek's scene and call count it is 13.22 ms direct and 19.42 ms indirect,
against the object-binding model's 13.1 to 14.1 ms indirect. The 5 ms difference is the packed
shape, which the iPad benchmark puts at 8.17 ms against 5.05 ms for the object binding; with the
1,000-object stress kept in, the loop is 19.98 and 26.19 ms. The simulator frame is 1.19 ms. The
model's object binding is the lower path; the integrated loop does not measure it.

**GPU.** The real Creek page ran on the phones through BrowserStack with WebGPU and the grown
scene, and the engine's own measure() reported GPU time from WebGPU timestamp queries. The Pixel 9
is the decisive row: 60 Hz display, 996 draws and 5.04 million triangles at High, four GPU samples
between 115.80 and 133.69 ms. The iPhone's High row uses Safari's core WebGPU path and three
samples; it is an upper bound on native Metal, not a measurement of it. The Galaxy S25's display
timing was unreliable (the harness reports a 24 to 30 Hz display), so its GPU figures are
indicative. Native Dawn timestamp queries on the iPad (2.82 ms) and a Galaxy S24 (1.39 ms) time a
synthetic 1,455-call, five-pass, 7,261-triangle frame, which is far lighter than Creek and is not
used for the frame-rate answer.

**Workload.** A real Creek frame captured from the demo page has 1,620 calls and 420 draws on the
direct path, or 2,415 calls and 1,009 draws indirect, with 16,536 instance rows across 34 render
passes and 5.3 million triangles. The earlier synthetic benchmark frame has 606 rows and five
passes, so the CPU model scales the replay, binding and record to the captured counts.

## Limits

- **Browser GPU, not native GPU.** Except for the synthetic native timings, the GPU times are the
  web build's WebGPU path. Native Metal or Vulkan may be faster for the same commands; the size
  of that gain is unmeasured. Even a threefold gain leaves the Pixel at 39.8 ms, 2.4 times over
  the budget, and a 7 to 13 times gain is not supported by anything measured.
- **One clean High row.** The Pixel 9 is the only 60 Hz, grown, thermally unflagged High
  measurement. The iPhone row is a WebKit upper bound; the S25 row is display-flagged.
- **The iPhone Low row is borderline.** Its median is inside 16.67 ms; its p95 (17.27 ms) and the
  serialized CPU plus GPU (19.8 to 23.2 ms for H2, 17.4 to 20.4 ms for all-Rust) are over; Safari
  presents 44 fps.
- **The CPU model is a model.** The scene uses a JavaScript core stub; the replay and binding run
  a synthetic trace scaled linearly to the captured call count; the native record is scaled to 34
  passes; the Rust core is measured on a desktop and scaled to phones by an unmeasured factor.
- **Not measured.** The S24+ real Creek GPU (the phone was not attached), the iPad real Creek GPU
  (the local run needs a manual page step), and the native Metal or Vulkan cost of the real Creek
  frame.
- **One quality setting.** The numbers are for the current presets and render scale at one frame
  per second of governor target; resolution changes the GPU time roughly with pixels.

## Sources

- `notes/h2-fps-cpu-model.md`: CPU model, components and totals, branch `hiddentao/fps-model`.
- `notes/h2-fps-gpu-baseline.md`: real Creek CPU and GPU per preset, branch `hiddentao/fps-gpu`.
- `notes/h2-fps-native-gpu.md`: native Dawn GPU timestamps, branch `hiddentao/fps-native`.
- `notes/h2-integrated-frame.md`: the end-to-end loop, branch `hiddentao/h2-integrated-frame`.
- `notes/h2-creek-capture.md`: the captured real frame's command mix.
- Adversarial reviews: `fps-method-review.md`, `fps-gpu-review.md` in the research folder.
