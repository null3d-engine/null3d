# Replay benchmark

This is the H2 replay measurement: the engine's own `WebGPUBackend.replay` over a fixed draw list,
against a mock GPU device that records and counts calls and does no GPU work. It measures the
interpreted JavaScript replay, and through a lowered hook the per-call cost of crossing into native
code. It does not measure the real binding's descriptor conversion, the scene update, the Rust core
or GPU time.

## Files

| File | What it is |
| --- | --- |
| `replay-bench.js` | The self-contained classic-script bundle for iOS, Android and Node, 590,843 bytes, SHA-256 `8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`, not minified. It needs only JavaScript built-ins. |
| `src/harness.ts` | The mock device and the benchmark runner. |
| `src/entry.ts` | Publishes the runner on the global object. |
| `src/workload.generated.ts` | The two draw lists, as base64. Generated; do not edit. |
| `workload.json` | The command counts and the provenance of the lists. |
| `node-worker.cjs` | Loads the bundle in Node and runs one measurement. |
| `run-node.ts` | Runs the worker with the JIT and with `--jitless`, then writes `results-node.json`. |
| `results-node.json` | The recorded Node results, with host and method metadata. |

Rebuild the lists and the bundle:

```
bun bench/native-h2/tools/build-replay.ts
bun bench/native-h2/replay/run-node.ts
```

## Method

1. The bundle evaluates the engine's real `WebGPUBackend` from
   `packages/engine/src/gpu/webgpu/backend.ts` and its dependencies, bundled with `bun build
   --target=browser --format=iife`. There is no replay substitute and no hand-written replay loop.
2. A mock `GPUDevice` and its child objects answer every WebGPU call. Each command adds to a flat
   counter object. The mock does no validation and no GPU work, and it allocates only where the
   engine makes a GPU object, as a real device does.
3. A setup list creates the pipelines, buffers, textures, samplers, bind groups and render bundles
   once, outside the measured frames. A separate steady-state frame then replays in a loop.
4. The runner builds a fresh backend for each repeat, runs 30 warm-up frames, measures 300 frames,
   and repeats 3 times. It reports the median, p95 and mean of every measured frame.
5. The indirect-draw path is forced on, because Apple's WebKit copies each indirect draw's
   arguments into its own buffer. The iPhone sees this path; a Node run must opt into it.

The clock is `performance.now()`, or `Date.now()` where a runtime has no `performance` object.

## Native-call hook

A host that provides a native WebGPU binding can measure its cost through the same replay. When
`globalThis.__h2NativeCall` is a function, every mock GPU method calls it once and adds its return
value to a sink, so the call cannot be optimised away:

```js
globalThis.__h2NativeCall = function (op, a, b, c) {
  // op is a numeric method id; a, b and c are up to three numbers from the call.
  return binding.perform(op, a, b, c); // must return a number
};
```

- `op` ids are exported as `Null3DReplayBench.nativeOps`. They group by object: device 1 to 13,
  queue 20 to 24, encoder 30 to 37, render pass 40 to 50, compute pass 60 to 63.
- The hook is active by default when the global is a function. Pass `native: false` to measure the
  JavaScript-only path even with the hook installed, and `native: true` to require it.
- The result reports `native`, `nativeCallsPerFrame` and `nativeCallSink`. On the measured frame the
  hook runs 1,455 times: one for every mock GPU method.
- The mock still counts and returns its own objects; the hook adds the host's binding work on top.
  The result is the replay plus that hook cost, not a real submission or GPU time.
- A device session that can launch the app once calls `runModes(options)` or `runModesJSON(options)`.
  The host installs the hook first. The call runs the JavaScript-only mode with the hook disabled,
  then the same frame with the hook active, and returns `{ "js": RunResult, "nativeHook": RunResult }`.
  It throws when no hook is installed, so a JavaScript-only result is never labelled as native.

## Device results: native-call cost

Four phones ran the same bundle in JavaScriptCore with the JIT off: 30 warm-up frames, 300 measured
frames, 3 repeats, 1,425 commands and 614 draws per frame with no skipped draws. Each launch
measured the replay alone and the replay with the hook active.

| Device | Replay alone | p95 replay | With 1,455 calls | p95 with calls | Added | Per call |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | 0.498 ms | 0.948 ms | 1.001 ms | 1.129 ms | 0.503 ms | 346 ns |
| iPad Pro 13 2025 | 0.451 ms | 0.523 ms | 0.950 ms | 1.001 ms | 0.499 ms | 343 ns |
| Samsung Galaxy S24 | 1.147 ms | 1.601 ms | 2.217 ms | 2.366 ms | 1.070 ms | 735 ns |
| Google Pixel 9 | 1.177 ms | 1.416 ms | 2.362 ms | 2.445 ms | 1.185 ms | 814 ns |

The hook takes four numbers and does no GPU work: it counts the call and returns their sum. A real
binding converts the descriptors, buffers and textures that the hook skips, then issues the native
call, so the added cost is a lower bound on the binding cost, not a measurement of it.

The replay plus the calls is about 1.0 ms on the iPhone and the iPad, and 2.2 to 2.4 ms on the two
Android phones. The scene update is still outside all four figures.

The replay alone is about 11 to 12 percent of a 4 ms iPhone budget and 14 to 15 percent of an 8 ms
Android budget. With the calls it is 24 to 25 percent of the iPhone budget and 28 to 30 percent of
the Android budget.

The Android phones pay 2.5 to 2.8 times the emulator per call: 735 and 814 ns against the
emulator's 289 ns. The emulator figures are in the `android/` folder's README.

The per-device records and the accepted sessions are in the `runner/` folder's
`results-binding.json`.

## Draw-list provenance

The lists are **synthesized, not captured from a running scene**. The repository holds no
representative recorded frame: the only committed draw list, `tests/fixtures/fuzz/drawlist/frame.bin`,
is a 45-word fuzz seed with one buffer, one texture, one sampler and a bind group.

The operands follow two authoritative sources:

- `WebGPUBackend.replay` and its helpers in `packages/engine/src/gpu/webgpu/backend.ts`, which
  define the accept and skip rules for every command.
- `tests/pages/replay.ts`, a hand-built list that the repository's browser tests replay on real
  GPUs. It proves the operand forms for buffers, textures, samplers, pipelines, bind groups, a
  compute cull pass, a render bundle and indirect draws.

`bench/native-h2/tools/make-workload.ts` encodes the lists and writes them as base64. Its command
mix matches a busy frame from a benchmark scene rather than a minimal test: several render passes,
hundreds of draws, indirect draws, bundles, compute culling, uploads, copies and a readback.

### Steady-state frame: 1425 commands

| Command | Count | What it stands for |
| --- | ---: | --- |
| `DRAW_INDEXED` | 590 | Scene draws across the depth, shadow, opaque and transparent passes |
| `SET_VERTEX_BUFFER` | 602 | Per-draw instance slices |
| `SET_BIND_GROUP` | 162 | Per-material group switches |
| `WRITE_BUFFER` | 13 | Uniform, material, matrix, instance, indirect and cull uploads |
| `WRITE_TEXTURE` | 2 | Material table and per-object range updates |
| `CREATE_BIND_GROUP` | 6 | Groups a frame re-makes after a texture change |
| `BEGIN_RENDER_PASS` / `END_RENDER_PASS` | 5 | Depth prepass, shadow pass, opaque, transparent, final |
| `DRAW_INDEXED_INDIRECT` | 8 | GPU-culled instance buckets |
| `EXECUTE_BUNDLES` | 1 | Two recorded bundles, replaying 15 more draws |
| `DISPATCH` | 4 | Two compute passes for view and cascade culling |
| `DRAW` | 1 | The final full-screen pass |
| Copies, readback, clear, submit | 7 | Picking copy, bucket-count copy, two reads, a clear, the submit |

Per frame the backend reports 614 draw calls, 4 dispatches, 7261 triangles and 606 instances.
Two bundles add 15 draws and 2 pipeline sets that the command table counts under `EXECUTE_BUNDLES`.

The setup list has 71 commands: 3 render pipelines, 1 compute pipeline, 20 buffers, 14 textures,
3 samplers, 3 bind groups and 2 render bundles.

The command words take 8090 words (32,360 bytes). With the data that its writes read, the frame
arena is 225,024 bytes.

The frame makes 614 draw calls. The recorded Creek frames make 87 to 358 draws, and the phone High run records 149 draws and 2.07M triangles. This workload therefore has more draw calls than a real Creek frame, so the replay is pessimistic on the draw path. The instancing load is the opposite: the frame counts 606 instances against Creek's 5,990 active rows, about ten times fewer. The rest of the mix is a judgement call, not a capture.

## Node baseline

Host: Apple M5 Max, Darwin `25.6.0`, Node 22.19.0, commit `3b83250`. One process per runtime,
started 3 times; the lowest median is recorded. Each process runs 30 warm-up frames, 300 measured
frames and 3 repeats. Figures are milliseconds per frame. The host was shared with other work, and
its load average was 13.1 to 13.8 during the recorded run.

| Runtime | Replay | Median | p95 | Mean | Frames |
| --- | --- | ---: | ---: | ---: | ---: |
| Node 22.19.0, V8 JIT | 1425 commands | 0.017 | 0.105 | 0.033 | 900 |
| Node 22.19.0, `--jitless` | 1425 commands | 0.339 | 0.360 | 0.342 | 900 |

The JIT median settles only after V8 has optimised the replay loop; the p95 carries the occasional
deoptimisation or GC pause. The `--jitless` attempts were 0.342, 0.349 and 0.339 ms, so the
interpreter case is close to flat. These runs have no native hook, so they measure the
JavaScript-only path.

The result also carries `cpuMeanMs`, the process's CPU time per frame. The `--jitless` value is
0.343 ms, which agrees with its wall clock, so the shared host did not inflate that figure much. The
JIT value, 0.089 ms, is larger than its wall clock because V8's background compiler threads run
during the measurement.

The study's budget is about 4 ms per frame on an iPhone for the replay plus the scene update. The
`--jitless` replay is about 0.34 ms on this desktop proxy. It leaves most of that budget for the
scene update, the Rust core and the native binding, but see the limitations before reading that as
an iPhone figure.

## Limitations

- **A mock GPU is not a GPU.** Every call is counted, not executed. These figures are the
  JavaScript replay cost and nothing else: no GPU time, no driver time, no presentation.
- **Replay and a lowered call only.** The real WebGPU binding's descriptor conversion and object
  marshaling, the scene update, the Rust core and frame pacing are outside the measurement. The
  native-call figures are a lower bound on the binding cost, not a measurement of it.
- **The workload is synthesized.** It is built to a realistic command mix, not captured from a named
  scene. A heavier scene adds commands almost linearly.
- **Shaders are stubbed.** The bundle replaces the generated shader module with a small stub
  (`replay/src/shaders-stub.ts`). That module otherwise holds every WGSL source and loads device
  modules with dynamic `import()`, which a classic script cannot parse. The pipeline builder
  receives one variant at permutation word 0 with no real WGSL. Pipeline descriptors and layouts
  are built by the real code, but shader text is never read. Pipelines are built once in setup,
  outside the measured frames.
- **`node --jitless` is a proxy.** V8's interpreter (Ignition) is not JavaScriptCore's interpreter
  (LLInt). The relative speed of the two is unknown, so the iPhone figure must be measured on the
  iPhone.
- **The JIT can elide mock-side work.** The mock's `createBindGroup` ignores its entries, so V8 can
  optimise away the entry objects that the real native binding would consume. The JIT number is
  optimistic for this reason; the `--jitless` number is the safer one.
- **Indirect copies are forced on.** The iPhone path copies each indirect draw's arguments, which a
  Node run does not choose by itself. This matches Apple's WebKit and adds 8 small copies per frame.
- **The native hook is not a submission.** It receives four numbers and no descriptors, adds the
  host binding's own cost for each call to the replay, and does not encode commands, submit them or
  wait on the GPU.
- **Unminified code.** The bundle keeps the engine's source shape. A production build minifies the
  engine, which can change interpreter and JIT behaviour in either direction.
- **One host, one session.** The numbers move with the machine, background load and Node version.
  The host was shared with other work during the recorded run. Treat them as an order of magnitude,
  not a laboratory constant.
