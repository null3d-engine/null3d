# Zero-copy core memory bridge spike

H2 keeps the engine's TypeScript scene API and makes the Rust core native. The sketch thread then
has no `WebAssembly.Memory`: the core's arrays must reach JavaScript as an `ArrayBuffer` without a
copy. This spike proves that path on the iOS simulator and the Android emulator with the engine's
real `CoreMemory` and `MemoryViews`, and measures what the memory layer costs.

The proof wraps native memory with `JSObjectMakeArrayBufferWithBytesNoCopy`, checks the pointer on
both sides, writes in each direction, times the wrap and the engine's per-frame view work, and
drives `CoreMemory` through a growth of the memory and a move of the scene's arrays. It runs on
the iOS simulator, a paired iPad Pro 2018 (interpreted, no JIT) and the Android emulator.

The detailed findings are in [the bridge note](../notes/h2-zero-copy-bridge.md).

The evidence in `evidence/` was recorded before the bridge's deallocator stopped taking the
JavaScript thread's lock and started deferring dropped blocks. The host build and the Android soak
of WebKitGTK 2.54.5 ran after that change. The iOS apps have not run again with it.

## Result

Each row is the median of three runs. The wrap columns show the minimum and the median of twenty
quiet trials; a large wrap can trigger a collection, so the median includes it and the minimum is
the wrap itself. The frame column is the engine's `CoreMemory.refresh()` plus the six scene views
and their writes for 1,000 rows, not a whole frame.

| Host | Runtime | Wrap 1 MiB min / median | Wrap 16 MiB min / median | Engine frame | Pointer identity |
| --- | --- | ---: | ---: | ---: | --- |
| macOS host | system JSC, JIT | 250 ns / 917 ns | 4.17 µs / 181 µs | 1.00 µs | same pointer |
| iPhone 17 simulator | system JSC, host JIT | 625 ns / 66 µs | 500 ns / 69 µs | 0.19 µs | same pointer |
| iPad Pro 2018 device | system JSC, no JIT | 10.7 µs / 244 µs | 10.3 µs / 249 µs | 2.25 µs | same pointer |
| Android emulator | JSC r294992, JIT | 500 ns / 4.96 µs | 3.58 µs / 49 µs | 1.52 µs | same pointer |
| Android emulator | JSC r294992, no JIT | 417 ns / 584 ns | 4.04 µs / 440 µs | 5.87 µs | same pointer |

Every test passes in all fifteen runs. Wrapping 16 MiB in 10 µs on the interpreted iPad, against a
copy that would take far longer, is the evidence that no copy happens. The pointer check, the
writes in both directions and the shared-buffer probe independently confirm the same memory. The
wrap medians move a lot because a wrap can trigger a collection; the minimum is the wrap itself.
The emulator's engine-frame median moved between 1.4 and 1.9 µs with the JIT, and between 4.9 and
8.1 µs without it, across sessions.

The iOS figures come from the simulator, which runs with the host's JIT. A third-party iOS device
runs JavaScriptCore interpreted; the Android no-JIT row is the conservative interpreter figure on
this hardware, and the existing H2 scene results give the no-JIT iPhone costs.

## Requirements

- macOS with Xcode 27.1 or later and an iOS simulator runtime.
- For the device: a paired iPad or iPhone, an Apple Development identity, and a development
  provisioning profile for the app's bundle ID that includes the device. The team is
  `7YJQA645M2` by default.
- Bun and Node.
- For Android: the SDK with platform 36, build-tools 36, NDK 28.2.13676358, CMake 3.22.1, JDK 17,
  and an arm64 emulator or device with `adb`. The build reuses the JavaScriptCore r294992 library
  and headers that the H2 benchmark already fetched under `bench/native-h2/android/`, and falls
  back to `jsc-android` otherwise.
- No Dawn and no BrowserStack session.

## Build and run

The macOS host is the fastest check and uses the same bridge:

```sh
bash bench/native-h2/zero-copy-spike/host/scripts/run.sh
```

The iOS simulator app builds, installs, runs and collects its evidence:

```sh
bash bench/native-h2/zero-copy-spike/ios/scripts/run-simulator.sh
```

The iPad device build signs with the development profile, then installs and runs the same proof
interpreted:

```sh
H2_PROVISIONING_PROFILE=/path/to/profile.mobileprovision \
H2_SIGN_IDENTITY=<sha1-of-the-signing-certificate> \
bash bench/native-h2/zero-copy-spike/ios/scripts/build.sh --device

bash bench/native-h2/zero-copy-spike/ios/scripts/run-device.sh
```

Set `H2_DEVICE` to choose the device when more than one iPad is paired, or `H2_SIGN_IDENTITY` to
a certificate hash when two identities share a name.

The Android app builds, installs, runs and collects its evidence. Run it once with the JIT and
once without:

```sh
JIT=1 bash bench/native-h2/zero-copy-spike/android/scripts/run-device.sh
JIT=0 bash bench/native-h2/zero-copy-spike/android/scripts/run-device.sh
```

Set `H2_SKIP_BUILD=1` to reuse a built app, `SERIAL` to choose an Android device, or
`H2_SIM_UDID` to choose a simulator.

Each run writes `result.json` and the app log under `build/evidence/` in the host's directory. The
three-run medians above come from `result-run1.json`, `result-run2.json` and `result-run3.json`
beside each `result.json`. The device run writes its copies to `build/device-evidence/`. The
curated runs and logs are committed under `evidence/`: `macos-host/`, `ios-simulator/`,
`ios-device/`, `android-emulator-jit/` and `android-emulator-no-jit/`.

## What the harness checks

- The native block pointer, the `ArrayBuffer` bytes pointer and the typed array's backing pointer
  are the same address.
- A write from JavaScript is visible to a native read; a native write is visible to a JavaScript
  read; a 1 MiB pattern crosses whole in both directions.
- A wrap does not copy, and the typed-array no-copy API exposes the same bytes.
- The deallocator frees native memory when the collector drops a buffer.
- `CoreMemory` runs over a plain `{ buffer }` object, and a direct data property beats a native
  getter for the per-frame reads.
- Growth by copy re-wraps a larger buffer, steps the generation and drops the held views; growth
  by committing reserved address space keeps the pointer and copies nothing.
- A move of the scene's arrays within the memory steps the engine through the moved count without
  re-wrapping or dropping views.
- On Android a `SharedArrayBuffer` allocated in JavaScript can be written by native code, and
  `Atomics` works on it. On iOS the runtime has no `SharedArrayBuffer`.

## Layout

- `shared/zc_bridge.h` and `shared/zc_bridge.cpp` — the bridge installed as `__zc`: allocations,
  no-copy wraps, reserved address space, raw reads and writes, counters and nanosecond timing.
- `js/src/harness.ts` — the proof, as one classic script that imports the engine's real
  `CoreMemory`. `tools/build-harness.ts` builds it to `js/harness.js`.
- `host/` — the macOS command-line host.
- `ios/` — the simulator and device app, and its scripts.
- `android/` — the Gradle app and its scripts.
- `evidence/` — the committed three-run results and logs.
- `build/` in each app — ignored build products and fresh evidence.

## Limits

The proof is a memory-bridge proof, not an integrated frame. It uses the engine's real view code,
not the Rust core, and the per-frame figure is six views for a 1,000-row scene. The iPad row is
the device, interpreted; the simulator row uses the host JIT, so the two are not comparable. The
Android figures are the emulator; the phone pays more for the same work. The JIT state is
requested with `JSC_useJIT` on Android and taken from the benchmark's record for the simulator;
no runtime query proves it. The wrap medians include JavaScriptCore's collection, which the
minimum excludes. The reserved-address-space path is proven as a mechanism, not integrated with
the Rust core's allocator. See the note for each limitation and its effect.
