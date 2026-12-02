# H2 Android: ready for the phone matrix

Status: ready. The runner may upload this APK and run one session per device.

## App

- APK path: `/Users/ram/orca/workspaces/null3d/h2-native-spike/bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `72f34bcb059e86c0cd5602b26b67635fa6b3667030888e9e4db916216f62a004`
- Size: 27,060,712 bytes, arm64-v8a only
- Package: `dev.null3d.h2bench`
- Launch activity: `dev.null3d.h2bench.MainActivity`
- Engine: JavaScriptCore r294992 from `jsc-android` 294992.0.0
- Bundle: 590,843 bytes, SHA-256 `8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`
- Default run: no JIT (`JSC_useJIT=false`). One launch calls
  `Null3DReplayBench.runModesJSON` once, with 300 frames, 30 warmup and 3 repeats.
- Run time: about 4 seconds from process start on the emulator.

The earlier APK SHA `99162cff…` was a two-line build. The current APK is `72f34bcb…` and logs
one combined result line.

## Result line

One line on logcat tag `H2RESULT`, level I, starting with `H2RESULT:` and followed by one JSON
object with two keys:

- `js`: the JavaScript-only pass. `nativeCallsPerFrame` is 0.
- `nativeHook`: the pass that calls `globalThis.__h2NativeCall` once per mock GPU method.
  `nativeCallsPerFrame` is 1455 and `nativeCallSink` is non-zero. It also carries
  `nativeCallTotal`, `jsMedianMs`, `deltaMedianMs` and `nativeNanosPerCall`.

The bundle runs the JavaScript-only pass first and the native-hook pass second; both results
are in the one line, so one log line covers both modes. Both objects use the runtime label
`android-jsc-nojit` and report `commandCount` 1425, `drawCallsPerFrame` 614 and
`skippedDrawsPerFrame` 0.

The line is about 3.8 KB, so logcat may split it across messages. The app writes the same JSON
to `Android/data/dev.null3d.h2bench/files/h2-result.json`. The emulator log is
`bench/native-h2/android/results/emulator-5554-two-mode.log`.

Exact line from the emulator (Android 16, API 36, arm64-v8a):

```
H2RESULT:{"js":{"runtime":"android-jsc-nojit","version":"1","frames":300,"warmup":30,"repeats":3,"samples":900,"medianMs":0.622,"p95Ms":2.115,"meanMs":0.859,"minMs":0.554,"maxMs":8.626,"perRepeat":[{"medianMs":0.889,"p95Ms":2.975,"meanMs":1.247,"minMs":0.589,"maxMs":8.626,"frames":300},{"medianMs":0.619,"p95Ms":1.204,"meanMs":0.732,"minMs":0.574,"maxMs":4.842,"frames":300},{"medianMs":0.581,"p95Ms":0.704,"meanMs":0.599,"minMs":0.554,"maxMs":0.912,"frames":300}],"commandCount":1425,"commandsByOp":{"WRITE_BUFFER":13,"WRITE_TEXTURE":2,"CREATE_BIND_GROUP":6,"BEGIN_COMPUTE_PASS":2,"SET_COMPUTE_PIPELINE":2,"SET_BIND_GROUP":162,"DISPATCH":4,"END_COMPUTE_PASS":2,"BEGIN_RENDER_PASS":5,"SET_PIPELINE":5,"SET_VERTEX_BUFFER":602,"SET_INDEX_BUFFER":4,"SET_VIEWPORT":2,"SET_SCISSOR":2,"DRAW_INDEXED":590,"END_RENDER_PASS":5,"DRAW_INDEXED_INDIRECT":8,"EXECUTE_BUNDLES":1,"DRAW":1,"COPY_BUFFER_TO_BUFFER":2,"COPY_TEXTURE_TO_BUFFER":1,"CLEAR_BUFFER":1,"READ_BUFFER":2,"SUBMIT":1},"drawCallsPerFrame":614,"dispatchesPerFrame":4,"trianglesPerFrame":7261,"instancesPerFrame":606,"skippedDrawsPerFrame":0,"pipelinesPerFrame":0,"uploadBytesPerFrame":171940,"objectsPerFrame":6,"gpuCallsPerFrame":{"createBuffer":0,"createTexture":0,"createSampler":0,"createBindGroup":6,"createRenderPipeline":0,"createComputePipeline":0,"createCommandEncoder":1,"finish":1,"writeBuffer":13,"writeTexture":2,"beginRenderPass":5,"beginComputePass":2,"setPipeline":9,"setBindGroup":164,"setVertexBuffer":604,"setIndexBuffer":6,"draw":1,"drawIndexed":605,"drawIndexedIndirect":8,"dispatch":4,"executeBundles":0,"setViewport":2,"setScissor":2,"copyBufferToBuffer":10,"copyTextureToBuffer":1,"clearBuffer":1,"endRenderPass":5,"endComputePass":2,"submit":1,"nativeCalls":0,"nativeSink":0},"native":false,"nativeCallsPerFrame":0,"nativeCallSink":0,"workloadBytes":225024,"workloadWords":8090},"nativeHook":{"runtime":"android-jsc-nojit","version":"1","frames":300,"warmup":30,"repeats":3,"samples":900,"medianMs":1.042,"p95Ms":1.651,"meanMs":1.145,"minMs":0.983,"maxMs":5.262,"perRepeat":[{"medianMs":1.051,"p95Ms":2.286,"meanMs":1.282,"minMs":0.983,"maxMs":5.262,"frames":300},{"medianMs":1.05,"p95Ms":1.341,"meanMs":1.101,"minMs":0.987,"maxMs":2.034,"frames":300},{"medianMs":1.034,"p95Ms":1.146,"meanMs":1.051,"minMs":1.003,"maxMs":1.387,"frames":300}],"commandCount":1425,"commandsByOp":{"WRITE_BUFFER":13,"WRITE_TEXTURE":2,"CREATE_BIND_GROUP":6,"BEGIN_COMPUTE_PASS":2,"SET_COMPUTE_PIPELINE":2,"SET_BIND_GROUP":162,"DISPATCH":4,"END_COMPUTE_PASS":2,"BEGIN_RENDER_PASS":5,"SET_PIPELINE":5,"SET_VERTEX_BUFFER":602,"SET_INDEX_BUFFER":4,"SET_VIEWPORT":2,"SET_SCISSOR":2,"DRAW_INDEXED":590,"END_RENDER_PASS":5,"DRAW_INDEXED_INDIRECT":8,"EXECUTE_BUNDLES":1,"DRAW":1,"COPY_BUFFER_TO_BUFFER":2,"COPY_TEXTURE_TO_BUFFER":1,"CLEAR_BUFFER":1,"READ_BUFFER":2,"SUBMIT":1},"drawCallsPerFrame":614,"dispatchesPerFrame":4,"trianglesPerFrame":7261,"instancesPerFrame":606,"skippedDrawsPerFrame":0,"pipelinesPerFrame":0,"uploadBytesPerFrame":171940,"objectsPerFrame":6,"gpuCallsPerFrame":{"createBuffer":0,"createTexture":0,"createSampler":0,"createBindGroup":6,"createRenderPipeline":0,"createComputePipeline":0,"createCommandEncoder":1,"finish":1,"writeBuffer":13,"writeTexture":2,"beginRenderPass":5,"beginComputePass":2,"setPipeline":9,"setBindGroup":164,"setVertexBuffer":604,"setIndexBuffer":6,"draw":1,"drawIndexed":605,"drawIndexedIndirect":8,"dispatch":4,"executeBundles":0,"setViewport":2,"setScissor":2,"copyBufferToBuffer":10,"copyTextureToBuffer":1,"clearBuffer":1,"endRenderPass":5,"endComputePass":2,"submit":1,"nativeCalls":1455,"nativeSink":2328815},"native":true,"nativeCallsPerFrame":1455,"nativeCallSink":698644500,"workloadBytes":225024,"workloadWords":8090,"nativeCallTotal":1440834,"jsMedianMs":0.622,"deltaMedianMs":0.42,"nativeNanosPerCall":288.66}}
```

Emulator medians: `js` 0.622 ms, p95 2.115 ms; `nativeHook` 1.042 ms, p95 1.651 ms. The
native pass adds 0.420 ms per frame over 1,455 calls, about 289 ns per call. It made 1,440,834
native calls in total over setup, warm-up and measured frames.

No BrowserStack run was made from this folder; the runner owns the device sessions.
