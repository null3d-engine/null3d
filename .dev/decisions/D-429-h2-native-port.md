# D-429: Choose the H2 native port for the native build

Status: decided by the owner. The native host, the binding and the core memory bridge are built as
spikes; the production host is pending. The native WebGPU draw-list replay loop now runs in Rust,
as [D-02](D-02-replay-language.md) amends; the TypeScript scene API and sketch stay in JavaScriptCore.

Summary: The native build takes the H2 route: the Rust core and the WebGPU calls are native, and
the TypeScript scene API and sketch stay in JavaScriptCore. Every web measurement that survives
validation is limited by the GPU or by the frame time, and the CPU is never the limit. So the route
should hold the web frame rate, and no native frame has tested that. An all-Rust route waits until
CPU work becomes the limit.

## Question

Which native route should the engine take: H2, which keeps the TypeScript scene layer and replay
and makes the core and WebGPU calls native, or all-Rust, which moves the scene update, draw-list
production and submission into Rust?

## Rule

A native route must not lower the frame rate of the web build on the same scene, preset and
device. Its CPU work must fit below the GPU time at every preset that ships, with the JavaScript
the platform actually offers: no JIT in a third-party iOS app. The route does not decide 60 fps;
the GPU work does. A route that only removes CPU work below the GPU time does not meet a frame-rate
target.

## Data

The validated web frame times and the port CPU model at Creek's captured counts:

| Measure | Pixel 9, High | iPad Pro 2018, Low | Pixel 10, Low | iPhone 17 | iPad 2018 | Galaxy S24+, with JIT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Frame time, ms | 116.73 | 138.96 | 83.02 | - | - | - |
| GPU time, ms | 119.34 | 120.18 | timer unusable | - | - | - |
| Web CPU, ms | 21.96 | 7.84 | 5.47 | - | - | - |
| Frames a second | 7.5 | 7.14 | 11.36 | - | - | - |
| H2 CPU, ms indirect | - | - | - | 4.34-7.76 | 13.07-14.05 | 10.22-13.31 |
| All-Rust CPU, ms indirect | - | - | - | 1.95-4.93 | 4.74-5.06 | 2.08-4.89 |

The Pixel 9, iPad and Pixel 10 rows are measured web frames; the iPhone and processor rows are the
CPU model. Every measured row is GPU- or frame-bound: the GPU or frame time is far above the CPU on
the same device, including the Pixel 9's 119.34 ms of GPU time against 21.96 ms of CPU. The Pixel
10's GPU timer is unusable, so its row shows only that the CPU is not the limit.

The iPhone 17 High row is a Safari WebGPU span of 165.34 ms, not native Metal. No High timing exists on the
iPad or Pixel 10: both failed to build the grown High pipelines.

How the data was produced: the real Creek page at the Low and High presets with WebGPU and the
grown scene, through the real-browser runner on BrowserStack and on an attached iPad; the CPU model
from the scene harness at Creek's shape, the replay and binding benchmarks scaled to 1,620 and
2,415 calls, the native Dawn record and submit, and a native Rust core benchmark. The commands and
the raw runs are in `bench/native-h2/notes/h2-fps-answer.md` and `bench/native-h2/fps/gpu/`.

No native GPU time supports this decision. The spikes timed a synthetic frame on native Dawn, at
2.820 ms on the iPad and 1.394 ms on the Galaxy S24, and the only pictures read back from that frame
are solid black or empty ([note](../../bench/native-h2/notes/h2-fps-native-gpu.md)). The table does
not use those times: its GPU times come from the real Creek page in a browser.

The H2 CPU row does include the spikes' time to record and submit that frame. It is processor time,
so it stands for the calls that were made.

The evidence is weaker in one place. That a native build does the same GPU work, and so holds the web
frame rate, is an inference from the browser's times and the shared draw graph. No native run has
shown a correct frame or timed one. The first replayed Creek frame in
[the native port plan](../native-port.md) is the first test of it.

## Look

The routes draw the same graph: same shaders, same passes, same triangles and resolution. There is
no picture difference to choose between, so the choice is cost, not look.

## Decision

H2 is chosen.

- It keeps the TypeScript scene API and replay, so the engine's public scene layer and the
  sketches do not change, and the native work stays at the core, the binding and the platform.
- Its CPU fits below the GPU on every valid row. The no-JIT iOS cost, 4.3 to 7.8 ms, is below the
  GPU time by a wide margin; the measured web CPU on the iPad and Pixel 10 is 5.5 to 7.8 ms.
- All-Rust is rejected for now. It removes 2 to 8 ms of CPU work that is not the limit, and it
  requires a full native scene update, batching, culling and record before any frame-rate gain.
  Reconsider it if GPU-cost work brings a preset near the CPU time: the no-JIT S24+ and Pixel 9
  H2 bands reach 16.1 and 25.6 ms indirect, and all-Rust stays at 4.9 and 7.1 ms.
- Sixty frames a second is rejected as a port claim. The counted rows are 4.98 to 8.34 times over
  the 16.67 ms budget by frame time, the iPhone High is 10.98 times, and the web build misses it for
  the same reason. Reaching it takes less GPU work: lower resolution, fewer passes, fewer triangles
  and level of detail, with either route.

## Consequences

- The native host builds the platform surface, frame timing, input, audio, assets, image decode
  and the zero-copy core memory bridge. The web page layer's `WebAssembly.Memory` assumptions are
  replaced by a native bridge that keeps the same scene memory views.
- The binding is a batched command path: record the frame's commands into a packed buffer with
  handle ids, cache attachment views and pass setup, use render bundles for stable passes, and
  cache pipelines and bind groups.
- The 60 fps work is a GPU-cost track, not a port track: measure the real frame on an iPhone 17 and
  an S24+ with native Metal and Vulkan, then cut resolution, passes and triangles.
- The all-Rust route stays in reserve. Its CPU model and the native core benchmark remain as the
  evidence for when CPU becomes the limit.
- Native WebGPU draw-list replay and resource ownership run in Rust over the shared Dawn bridge
  ([D-02](D-02-replay-language.md)). The TypeScript scene API, sketch and pipeline construction stay
  in JavaScriptCore.
