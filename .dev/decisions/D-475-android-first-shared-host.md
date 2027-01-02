# D-475: Build the Android app first, on a host that later platforms share

Status: decided by the owner. The spikes are built. The shared host and the Android library are pending.

Summary: Android is the first native platform. Its native code goes into a shared host with a thin
Android layer, so that iOS and desktop hosts can follow. Real-device runs use TestMu AI
([D-482](D-482-native-release-devices.md)).

## Question

Which native platform comes first, and how much of its code must later platforms be able to use?

## Rule

The owner picks the order. The layout must let a second platform add only what that platform alone
needs, and one null3D project must build for the web and for each native platform.

## Data

| Measure | Android | iOS | macOS |
| --- | --- | --- | --- |
| Dawn, pinned release | Prebuilt, Vulkan | Prebuilt, Metal | Prebuilt, Metal |
| JavaScript JIT in an app | Yes | No | Yes, with the `allow-jit` entitlement |
| `WebAssembly` in the JavaScript engine | No in 294992; the chosen build has it, with shared memory behind a host option | Not measured | Yes |
| The recorded commands on Dawn | Emulator, Galaxy S24 and S24+, no validation error | iPad and simulator, no validation error | Not run |
| The picture read back from them | Solid black on all three | Solid black on the simulator, empty on the iPad | Not run |

How the data was produced: the Android and iOS rows come from the spikes in
[Native H2 benchmarks](../native-h2-bench.md), and the notes under `bench/native-h2/notes/` name each
run. The macOS column comes from small test programs on an M5 Max with macOS 26.7. They loaded the
system's JavaScriptCore, and compiled the engine's threaded WebAssembly core in it without running
it. One typed-array loop took about 490 ms without the entitlement and 13 ms with it.

The picture row is a limit of this data. The devices accept and run the same commands, and no picture
shows what those commands drew. The plan's A0 settles that before the production code starts.

The Android emulator gives an app the computer's graphics chip when it starts with `-gpu host`. The
Vulkan device is then the M5 Max, through MoltenVK. No null3D frame has run on that path yet.

## Look

The platforms draw the same graph with the same shaders, so the order changes no picture.

## Decision

- **Android first.** The owner chose it.
- **A shared host.** The JavaScriptCore glue, the memory bridge, the Dawn binding and the decoder
  hold no Android call. The Android layer gives them a surface, a clock, files, input and audio.
- **TestMu AI for real devices.** It offers phones with Xclipse, Mali, Adreno and
  PowerVR graphics. The emulator judges each change before a device run.

Rejected:

- **Mac first.** Its tests would be quicker to run, and its JavaScript engine can load WebAssembly.
  The owner does not need a Mac app now.
- **iOS first.** Its JavaScript engine is part of the system. The owner chose Android, and a
  third-party iOS app has no JIT.
- **An Android app with its own copy of the binding.** It would start sooner, but the spikes already
  hold the decoder twice, in Objective-C++ and in C++. A third platform would add one more.

## Consequences

- [The native port plan](../native-port.md) holds the layout, the project's shape, the milestones and
  the device table.
- `jsc-android` 294992 runs no WebAssembly, so the current spikes need a native build for each such
  part. The build that D-477 chose enables WebAssembly, with shared memory only when the host
  sets `JSC_useSharedArrayBuffer=true`. No engine module or threads test has run on it yet, so the
  plan's A3 tests that before it changes the native builds. A developer's WebAssembly package needs
  an answer too, which A3 gives.
- A browser global in engine code needs a place in the host interface, so CI gets a check for it.
