# Native port frame rate: parity with the web build

Date: 2026-12-03. Question: on Creek, the engine's showcase scene, will (a) the H2 port (native
Rust core and native WebGPU binding, TypeScript scene API and replay kept) and (b) an all-Rust
port match the frame rate of the existing web build on iOS and Android? And what frame rate is
that?

## Parity with the web build

Yes. On every row that survives the checks, the browser is GPU-bound or frame-bound: the GPU time
or frame time is far larger than the browser's own CPU time, so the browser is waiting on the GPU
or the frame, not on JavaScript. A port submits the same GPU work, so it should deliver the web frame rate. The
port removes CPU work, which can only help where the web build was CPU-heavy; it does not add GPU
work.

The one asymmetry is that a third-party iOS app runs JavaScript without the just-in-time compiler
that Safari has. The model puts the H2 CPU at 4.3 to 7.8 ms on the iPhone 17, against a Safari CPU
of about 4.0 ms, so the H2 CPU can be slightly higher, but the GPU or frame time is 15.5 to 183 ms
on the counted rows, so the CPU stays far below it. The all-Rust port removes that JavaScript and
cannot lose on this comparison.

The frame rate the web build achieves today therefore becomes the native target, not 60.

## The frame rate today

A frame rate counts when the display held its measured rate with no thermal warning, the engine's
triangle counter is nonzero, and the draws are near the captured Creek count. A GPU split counts
only when the GPU time agrees with the frame time. Cloud devices are counted with their state
unverified, and a row that fails a check is excluded.

| Device | Preset | Frame ms | GPU ms | Web CPU ms | fps | Status |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Pixel 9, Chrome | High | 116.73 | 119.34 | 21.96 | 7.5 | decisive; 60 Hz, four samples 115.80-133.69, cloud state unverified |
| iPhone 17, Safari | High | 182.96 | 165.34 | 3.96 | about 5.5 | WebKit span 69.55-191.30 ms; faster sample still 4.2x over budget |
| iPad Pro 2018, Safari | Low | 138.96 | 120.18 | 7.84 | 7.14 | all checks pass; local device |
| Pixel 10, Chrome | Low | 83.02 | timer unusable | 5.47 | 11.36 | not CPU-bound; GPU split unresolved |
| iPhone 17, Safari | Low | 22.85 | 15.48 | 1.98 | 44.06 presented | borderline; p95 17.27 ms |
| Galaxy S25, Chrome | High / Low | 249.96 / 33.33 | 224.53 / 25.89 | 3.46 / 2.32 | 4.2 / 28.6 | display timing unreliable; indicative only |

The fps column gives the presented rate where the engine recorded one; the iPhone High's 5.5 is the
reciprocal of its median frame interval, because a first-frame stall depresses the presented rate.

The Pixel 9 High is the strongest High row: 60 Hz, no warning, four tight GPU samples, and 996
draws with 5.04 million triangles against the indirect capture's 1,000 and 5.30 million. Its GPU
work is 7.16 times the 16.67 ms budget, and even its fastest sample is 6.9 times over. The cloud
device's state is unverified, as it is for every cloud row here.

At Low the iPad's frame time is 8.34 times the budget and its GPU time 7.21 times; the Pixel 10's
frame time is 4.98 times; the iPhone is borderline, with a 15.48 ms median under the budget and a
17.27 ms p95 over it. The Galaxy S25's GPU times stand but its display timing does not, so its
rates are indicative only; its Low GPU time, 25.89 ms, is 1.55 times the budget and would be
testable on a cooled device.

No High timing exists on the iPad or the Pixel 10: the grown High scene failed to build its
pipelines on both (E1404 and E1307). High draws more triangles and more render passes than Low on
the same device, so on those two devices its rate cannot be better than their Low rows. That is a
same-device lower bound, not a cross-device measurement.

## Why the port choice does not change these figures

The H2 port keeps the TypeScript scene API, the draw-list replay and the binding in
JavaScriptCore, and makes the Rust core and the WebGPU calls native. The all-Rust port moves the
scene update, batching, culling, draw-list production and submission into Rust. The CPU work they
remove is real and large: the model puts H2 at 4.3 to 17.7 ms a frame and all-Rust at 2.0 to 7.1
ms. But the GPU or frame time is larger than either on every counted row, so removing CPU work
cannot raise the frame rate. Both ports submit the same draw graph: the same shaders, passes,
triangles and resolution.

An all-Rust port could redesign that graph, but that is rendering optimisation, not the language of
the hot path. The levers are lower resolution, fewer passes, fewer triangles and cheaper shaders.

## What would reach 60 fps

The frame rate is set by GPU work, so the answer is rendering cost:

- Lower the render resolution or the preset's pixel-ratio cap.
- Cut the render passes, or run the expensive post chain at a lower resolution.
- Reduce the triangle load: 2.1 to 2.7 million at Low, about 5.0 million at High.
- Use level of detail and culling to fit the visible set into 16.67 ms.
- Keep the JavaScript path fast, but treat it as headroom, not the lever.

The engine already has a quality governor and preset system that can target a frame rate; 60 fps on
these phones means choosing a rendering budget the GPU can hold, with either port.

## How this was measured

**GPU.** The real Creek page ran with WebGPU and the grown scene, on a Galaxy S25, a Pixel 9, a
Pixel 10 and an iPhone 17 in the cloud, and on an attached iPad Pro 2018 over the local network.
The engine's own measure() reported frame intervals and, where the timer worked, GPU time from
WebGPU timestamp queries. Rows were checked for display rate, triangles, draws and GPU coherence;
the reasons for every exclusion are in the GPU note. The iPad's GPU time repeated within one
millisecond across two runs.

**CPU.** A Creek-shaped scene in the real scene harness (67 objects, 41 batches, 5,990 instance
rows, camera-only motion), a native Rust core benchmark at the same shape, the measured replay and
binding at the captured 1,620 direct and 2,415 indirect calls, and the measured native Dawn record
and submit, scaled to 34 render passes. The totals are a best-case to worst-case envelope, not a
confidence interval. The integrated frame (scene update, replay, pack, bridge, decode, record and
submit in one loop) confirms that the loop runs end to end and gives an upper bound for the packed
binding: on the iPad at Creek's scene and call count it is 13.22 ms direct and 19.42 ms indirect,
against the object-binding model's 13.1 to 14.1 ms indirect. The 5 ms difference is the packed
shape, which the iPad benchmark puts at 8.17 ms against 5.05 ms for the object binding. The
simulator frame is 1.19 ms.

**Workload.** A real Creek frame captured from the demo page has 1,620 calls and 420 draws on the
direct path, or 2,415 calls and 1,009 draws indirect, with 16,536 instance rows across 34 render
passes and 5.3 million triangles. The earlier synthetic benchmark frame has 606 rows and five
passes, so the CPU model scales the replay, binding and record to the captured counts.

## Limits

- **Browser GPU, not native GPU.** The GPU times are the web build's WebGPU path. Native Metal or
  Vulkan may be faster for the same commands; the size of that gain is unmeasured. Even a
  threefold gain leaves the Pixel 9 at 39.8 ms, 2.4 times over the budget, and the iPad at 40.1 ms.
- **Cloud state is unverified.** No counted cloud row has a heat reading; a throttled device would
  make its GPU time too high, not too low. The iPad is the only local row and it supports the same
  conclusion at Low.
- **The iPhone High row is WebKit, not Metal.** Its span is real GPU work, but native Metal is
  unmeasured; a 1.5 to 3 times native gain is plausible, a 10 times gain is not.
- **The Pixel 10's GPU timer is unusable.** Its frame and CPU are valid; its GPU split is not.
- **No High timing on the iPad or Pixel 10.** Both failed to build the grown High pipelines; High
  is bounded only by those devices' Low rows, and by the Pixel 9 and iPhone High rows above.
- **The CPU model is a model.** The scene uses a JavaScript core stub; the replay and binding run
  a synthetic trace scaled linearly to the captured call count; the native record is scaled to 34
  passes; the Rust core is measured on a desktop and scaled to phones by an unmeasured factor.
- **Not measured.** The S24+ real Creek GPU (the phone was not attached), and the native Metal or
  Vulkan cost of the real Creek frame.

## Sources

- `notes/h2-fps-gpu-baseline.md`: real Creek CPU and GPU per device and preset.
- `notes/h2-fps-cpu-model.md`: CPU model, components and totals.
- `notes/h2-fps-native-gpu.md`: native Dawn GPU timestamps.
- `notes/h2-integrated-frame.md`: the end-to-end loop.
- `notes/h2-creek-capture.md`: the captured real frame's command mix.
