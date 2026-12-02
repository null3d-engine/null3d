# Native port frame rate: parity with the web build

Date: 2026-12-03. Question: on Creek, the engine's showcase scene, will (a) the H2 port (native
Rust core and native WebGPU binding, TypeScript scene API and replay kept) and (b) an all-Rust
port match the frame rate of the existing web build on iOS and Android? And what frame rate is
that?

## Parity with the web build

Yes. On both rows that survive validation, the browser is GPU-bound or frame-bound: the GPU time
or frame time is far larger than the browser's own CPU time, so the browser is waiting on the GPU,
not on JavaScript. A port submits the same GPU work, so it should deliver the web frame rate. The port removes CPU work,
which can only help where the web build was CPU-heavy; it does not add GPU work.

The one asymmetry is that a third-party iOS app runs JavaScript without the just-in-time compiler
that Safari has. The H2 port's JavaScript is therefore more expensive than the same code in Safari.
The model puts the H2 CPU at 4.3 to 7.8 ms on the iPhone 17, against a Safari CPU of about 4.0 ms,
so the H2 CPU can be slightly higher, but the frame or GPU time is 83 to 120 ms on the rows that
survive validation, so the CPU stays far below it. The all-Rust port removes that JavaScript and
cannot lose on this comparison.

The frame rate the web build achieves today therefore becomes the native target, not 60.

## The frame rate that passes validation

Proof required a row where the display held its rate, the triangles were nonzero, the draws were
near the captured Creek count, and the GPU time agreed with the frame time. Two rows survive, both
at the Low preset. The iPad passes all four checks. The Pixel 10's frame and CPU pass the first
three, but its GPU split is unusable, so only its frame rate counts. No High row survives.

| Device | Preset | Frame ms | GPU ms | CPU ms | fps | Status |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| iPad Pro 2018, Safari | Low | 138.96 | 120.18 | 7.84 | 7.14 | all four checks pass |
| Pixel 10, Chrome | Low | 83.02 | timer unusable | 5.47 | 11.36 | frame and CPU pass; GPU split unusable |

The iPad's frame time is 8.34 times the 16.67 ms budget of a 60 fps frame, and its GPU time 7.21
times; the Pixel 10's frame time is 4.98 times. By frame time, both devices are five to eight times
short of 60 fps, and the port does not change that GPU work.

No High row survives validation: on the iPad and the Pixel 10 the grown High scene failed to build
its pipelines (E1404 and E1307), and the cloud High rows are excluded or suspect. On those two
devices, High draws more triangles and more render passes than Low, so it cannot be cheaper than
their Low rows above. The cloud High workload counts, about 5.0 million triangles, are evidence of
the scene, not of its timing.

Earlier cloud rows are recorded but not counted: the Pixel 9 is four times the cooler Galaxy S25
record with a heavier scene, the iPhone 17's cloud device state is unverified, and the S25's
display timing was unreliable. Their figures and the reasons are in the GPU note as indicative
only.

## Why the port choice does not change these figures

The H2 port keeps the TypeScript scene API, the draw-list replay and the binding in
JavaScriptCore, and makes the Rust core and the WebGPU calls native. The all-Rust port moves the
scene update, batching, culling, draw-list production and submission into Rust. The CPU work they
remove is real and large: the model puts H2 at 4.3 to 17.7 ms a frame and all-Rust at 2.0 to 7.1 ms.
But the GPU time is larger than either on every measured row, so removing CPU work cannot raise the
frame rate. Both ports submit the same draw graph: the same shaders, passes, triangles and
resolution.

An all-Rust port could redesign that graph, but that is rendering optimisation, not the language of
the hot path. The levers are lower resolution, fewer passes, fewer triangles and cheaper shaders.

## What would reach 60 fps

The frame rate is set by GPU work, so the answer is rendering cost:

- Lower the render resolution or the preset's pixel-ratio cap.
- Cut the render passes, or run the expensive post chain at a lower resolution.
- Reduce the triangle load: 2.7 to 2.1 million at Low, 5.0 million at High.
- Use level of detail and culling to fit the visible set into 16.67 ms.
- Keep the JavaScript path fast, but treat it as headroom, not the lever.

The engine already has a quality governor and preset system that can target a frame rate; 60 fps on
these phones means choosing a rendering budget the GPU can hold, with either port.

## How this was measured

**GPU.** The real Creek page ran with WebGPU and the grown scene, on a Galaxy S25, a Pixel 9, a
Pixel 10 and an iPhone 17 in the cloud, and on an attached iPad Pro 2018 over the local network.
The engine's own measure() reported frame intervals and, where the timer worked, GPU time from
WebGPU timestamp queries. Rows were counted only when the display held its expected rate, the
engine's triangle counter was nonzero, the draws were near the captured count and the GPU time was
coherent with the frame time. The iPad's GPU time repeated within one millisecond across two runs.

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
  threefold gain would leave the Pixel 10 at 27.7 ms and the iPad at 40.1 ms, both over 16.67 ms.
- **Two valid rows, both at Low.** No High row passed validation, so the High frame rate is
  bounded from below by the Low rows, not measured.
- **The Pixel 10's GPU timer is unusable.** Its frame and CPU times are valid; the GPU split is
  not, so its 83.02 ms frame is the evidence.
- **The CPU model is a model.** The scene uses a JavaScript core stub; the replay and binding run
  a synthetic trace scaled linearly to the captured call count; the native record is scaled to 34
  passes; the Rust core is measured on a desktop and scaled to phones by an unmeasured factor.
- **Not measured.** The S24+ real Creek GPU (the phone was not attached), and the native Metal or
  Vulkan cost of the real Creek frame.
- **One quality setting.** The counted rows are the current presets and render scale at one frame
  per second of governor target; resolution changes the GPU time roughly with pixels.

## Sources

- `notes/h2-fps-gpu-baseline.md`: real Creek CPU and GPU per device and preset, branch
  `hiddentao/fps-gpu`.
- `notes/h2-fps-cpu-model.md`: CPU model, components and totals, branch `hiddentao/fps-model`.
- `notes/h2-fps-native-gpu.md`: native Dawn GPU timestamps, branch `hiddentao/fps-native`.
- `notes/h2-integrated-frame.md`: the end-to-end loop, branch `hiddentao/h2-integrated-frame`.
- `notes/h2-creek-capture.md`: the captured real frame's command mix.
