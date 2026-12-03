# H2 replay benchmark: status and interface

Status: ready for the iOS and Android apps to embed. The Node baseline is recorded, the
native-call hook is in place, and the four-device binding matrix with its Android JIT pass is
recorded in `runner/results-binding.json` and `runner/results-binding-jit.json`.

## Bundle

`bench/native-h2/replay/replay-bench.js`

- Self-contained IIFE, 590,843 bytes at commit `3b83250`. SHA-256
  `8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`. It is not minified.
- It contains no `import.meta`, no dynamic `import()` and no Node globals, so a classic script
  engine evaluates it. `jsc --dumpException` on the file prints no exception. A bare JavaScript
  context with no `process`, `require` or `navigator` runs it: the harness installs the WebGPU
  globals that the engine reads and looks up the clock on each call.
- Contains the engine's real `WebGPUBackend.replay`, bundled from
  `packages/engine/src/gpu/webgpu/backend.ts`, plus the mock device, the draw lists and the runner.
- No Node imports and no `require`. It uses only JavaScript built-ins: typed arrays, `Proxy`,
  `Promise` (inside the engine's read maps), `Math`, `Date` and `performance` when present.
- Evaluating the script sets `globalThis.Null3DReplayBench`. It does no work at load time beyond
  creating the shader-variant stubs.

Rebuild with `bun bench/native-h2/tools/build-replay.ts` after changing the generator or harness.

## Interface

```js
globalThis.Null3DReplayBench = {
  // Runs warm-up and measured frames, then returns the result object.
  run(options) -> RunResult,
  // The same as one JSON string, for a bridge that carries strings.
  runJSON(options) -> string,
  // Both modes from one launch, shaped {"js": RunResult, "nativeHook": RunResult}.
  runModes(options) -> ModesResult,
  runModesJSON(options) -> string,
  version: '1',
  workload: { setupCommands, frameCommands, frameOps, setupOps, setupWords, frameWords, frameBytes, setupBytes },
  // The numeric ids that the native-call hook receives, by method name.
  nativeOps: { createBuffer: 1, drawIndexed: 47, setBindGroup: 41, "...": 0 },
};
```

The calls are synchronous. A native host evaluates the script, calls `runJSON` once, and reads the
returned string.

### Options

| Field | Default | Meaning |
| --- | --- | --- |
| `frames` | 300 | Measured frames for each repeat |
| `warmup` | 30 | Unmeasured frames before each repeat |
| `repeats` | 3 | Fresh backends, each warmed up and measured |
| `runtime` | detected | A label copied into the result, such as `ios-jsc` |
| `indirectCopies` | `true` | Copy each indirect draw's arguments, as Apple's WebKit does |
| `native` | hook present | True to call `globalThis.__h2NativeCall` for every mock GPU method |

### Result schema

`RunResult`, as JSON:

```json
{
  "runtime": "ios-jsc",
  "version": "1",
  "frames": 300,
  "warmup": 30,
  "repeats": 3,
  "samples": 900,
  "medianMs": 0.339,
  "p95Ms": 0.36,
  "meanMs": 0.342,
  "minMs": 0.318,
  "maxMs": 0.559,
  "cpuMeanMs": 0.343,
  "perRepeat": [
    { "medianMs": 0.339, "p95Ms": 0.357, "meanMs": 0.342, "minMs": 0.332, "maxMs": 0.559, "frames": 300 }
  ],
  "commandCount": 1425,
  "commandsByOp": { "DRAW_INDEXED": 590, "SET_VERTEX_BUFFER": 602, "...": 0 },
  "drawCallsPerFrame": 614,
  "dispatchesPerFrame": 4,
  "trianglesPerFrame": 7261,
  "instancesPerFrame": 606,
  "skippedDrawsPerFrame": 0,
  "pipelinesPerFrame": 0,
  "uploadBytesPerFrame": 171940,
  "objectsPerFrame": 6,
  "gpuCallsPerFrame": { "drawIndexed": 605, "setBindGroup": 164, "...": 0 },
  "native": false,
  "nativeCallsPerFrame": 0,
  "nativeCallSink": 0,
  "workloadBytes": 225024,
  "workloadWords": 8090
}
```

- `medianMs`, `p95Ms`, `meanMs`, `minMs`, `maxMs` cover every measured frame of every repeat.
- `cpuMeanMs` is the process's mean CPU time per frame. A native app has no CPU clock through this
  interface, so the field is present only where the host offers one, as Node does.
- `perRepeat` gives the same figures for each repeat separately.
- `commandCount` is the number of draw-list commands in one steady-state frame.
- `commandsByOp` counts each opcode once per frame.
- `drawCallsPerFrame`, `dispatchesPerFrame`, `trianglesPerFrame`, `instancesPerFrame` come from the
  backend's own counters.
- `skippedDrawsPerFrame` must be 0. A non-zero value means a pipeline failed to build and the draws
  were skipped, which invalidates the result.
- `gpuCallsPerFrame` counts the mock device's methods per frame. It shows what the replay actually
  asked the GPU binding to do.
- `uploadBytesPerFrame` is the sum of buffer and texture uploads, from the backend's counter.
- `native` says whether the native-call hook was active.
- `nativeCallsPerFrame` is the number of hook invocations per frame, one for each mock GPU method.
  The steady frame makes 1,455 of them.
- `nativeCallSink` is the sum of the hook's return values over the measured frames of the last
  repeat. It proves the calls ran and were not optimised away.

### Native-call hook

A host that provides a native WebGPU binding sets:

```js
globalThis.__h2NativeCall = function (op, a, b, c) {
  return binding.perform(op, a, b, c); // must return a number
};
```

Every mock GPU method that runs calls it once with a numeric op id from
`Null3DReplayBench.nativeOps` and up to three numbers from its arguments. The harness adds the
return value to `nativeCallSink`. The hook is active by default when the global is a function; pass
`native: false` for the JavaScript-only path, or `native: true` to require it. With no hook the mock
methods keep the plain counting path.

The op ids group by object: device 1 to 13, queue 20 to 24, encoder 30 to 37, render pass 40 to 50,
compute pass 60 to 63. A host can read the names and ids from `Null3DReplayBench.nativeOps`.

The hook adds the host binding's cost to the replay. It does not encode, submit or wait on GPU work.

### Both modes from one launch

A device session gets one app launch, so the bundle offers one call that measures both modes:

```js
var both = JSON.parse(Null3DReplayBench.runModesJSON({
  warmup: 30, frames: 300, repeats: 3, runtime: "ios-jsc"
}));
// both.js         -> the JavaScript-only result, native false, nativeCallsPerFrame 0
// both.nativeHook -> the same frame with the host hook, nativeCallsPerFrame 1455
```

`runModes` returns the object `{ "js": RunResult, "nativeHook": RunResult }`, which is exactly the
shape the device runner emits. The host must install `globalThis.__h2NativeCall` first; without it,
`runModes` throws rather than label a JavaScript-only result as native. Each mode uses its own fresh
backends and the same options.

## Workload provenance and conservatism

The draw list is **synthesized, not captured**. The repository holds no representative recorded
frame: the only committed list, `tests/fixtures/fuzz/drawlist/frame.bin`, is a 45-word fuzz seed.
`bench/native-h2/tools/make-workload.ts` encodes the lists from the operand order in the real
backend and from the repo's GPU-tested replay page (`tests/pages/replay.ts`).

The steady frame makes 614 draw calls. The recorded Creek frames make 87 to 358 draws; the phone
High run records 149 draws and 2.07M triangles. The workload therefore has more draw calls than a
real Creek frame, so the replay is pessimistic on the draw path. It is far lighter on instancing:
606 counted instances against Creek's 5,990 active rows. Other parts of the mix are a judgement
call, not a capture.

## What the self-contained runner does

1. Decodes the two base64 draw lists into `ArrayBuffer`s. Each buffer holds the list's words at
   offset 0 and the data that its uploads read at offset 65536 and above.
2. Defines the WebGPU globals that the engine reads while it builds layouts (`GPUShaderStage`,
   `GPUBufferUsage`, `GPUTextureUsage`, `GPUMapMode`), unless the host already defines them.
3. Builds one `WebGPUBackend` per repeat against the mock device, replays the setup list once, then
   warms up and measures the steady-state frame.
4. Calls the host's native-call hook once per mock GPU method when the host provided one.
5. Does no GPU work and never reads shader text.

## Node baseline

`bench/native-h2/replay/results-node.json` holds both runs with host and method metadata. These
runs have no native hook, so they measure the JavaScript-only path.

| Runtime | Median | p95 | Mean |
| --- | ---: | ---: | ---: |
| Node 22.19.0, V8 JIT | 0.017 ms | 0.105 ms | 0.033 ms |
| Node 22.19.0, `--jitless` | 0.339 ms | 0.360 ms | 0.342 ms |

`node --jitless` is the desktop proxy for the iPhone, not the iPhone. The real figure is what the
iOS app reports.

## Open items

- Run the bundle in the iOS app with JavaScriptCore and in the Android app with its embedded
  JavaScriptCore, and optionally with an embedded V8. Record the device, OS, runtime and app build
  beside the result.
- Install the native-call hook in both apps and call `runModes` once per launch, so the binding cost
  is the difference between the two modes.
- Consider a captured draw list from a named benchmark scene in place of the synthesized one. The
  repository holds no representative captured frame today.
- Decide whether the phone apps embed the 0.59 MB script as it is or precompile it. Loading it is a
  one-time cost and is outside the measured frames.
