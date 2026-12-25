# Native GPU time for the H2 steady frame

This note measures the time that the GPU spends on the H2 steady frame on native
Dawn. The two spikes read GPU timestamps around the recorded frame on Metal and
on Vulkan. The figures cover the synthetic 1,455-call frame, not a Creek frame.
They are also not the cost of drawing that frame: every picture read back from
it is solid black or empty (section 3). The 60 frames-per-second answer
therefore still rests on browser GPU figures alone.

The Creek captures supply command counts only, because their call stream cannot
be turned into a packed trace.

## 1. Result

| Device | Adapter and backend | GPU timer | GPU ms, median (p95) | CPU record ms, median | Submit ms | Queue wait ms | Samples |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| iPad Pro 11-inch 2018, iPadOS 26.7 | Apple A12X, Metal | Yes | 2.820 (3.025) | 2.174 | 0.552 | 4.546 | 20 |
| Galaxy S24, Android 16 | Samsung Xclipse 940, Vulkan | Yes | 1.394 (1.408) | 3.964 | 0.310 | 3.245 | 10 |
| Android emulator | SwiftShader, Vulkan 1.2 | Yes | 20.616 (22.083) | 1.641 | 0.306 | 23.221 | 10 |
| iPhone 17 simulator, iOS 27 | Apple simulator GPU, Metal | No | not available | 1.029 | 0.270 | 2.528 | 0 |

The GPU figure is the time from the first timestamp before the frame's queued
work to the second timestamp after it. The CPU record figure is the time to
replay the frame's calls into command buffers. The submit figure is the time
inside the queue submit call. The queue wait figure is separate.

What each GPU time stands for:

| Time | What holds | What does not |
| --- | --- | --- |
| iPad, 2.820 ms | The time between two timestamps around the submitted commands | A cost of 614 draws or of their shading. The final texture read back is empty, and the lit result was never read on the iPad |
| Galaxy S24, 1.394 ms | The same | The same. The lit result read back is solid black |
| Emulator, 20.616 ms | The timer's code path on Vulkan | The same, and SwiftShader is not a phone |

The queue waits have the same limit, because they time the same work. The CPU
record and submit times stand: they time the calls that the processor made, and
those calls ran with no validation error.

None of the times shows that this frame, or a Creek frame, fits a 60 fps budget
of 16.67 ms. Draws that put no triangle on the target cost less than draws that
do. Section 5 gives the second reason, the mix of the frame.

The Android emulator runs SwiftShader, a CPU implementation of Vulkan, so its
figure is a code-path check and not a phone figure. The Galaxy S24 is the real
Vulkan phone.

## 2. Method

Both spikes request `WGPUFeatureName_TimestampQuery` when the adapter offers it.
The pinned Dawn also needs the `allow_unsafe_apis` toggle for
`wgpuCommandEncoderWriteTimestamp`. Without the toggle, Dawn accepts the query
set and then rejects each timestamp write with a validation error. The iPad run
showed that error before the toggle was added. Dawn also coarsens timestamp
values to 100 microsecond steps unless the `timestamp_quantization` toggle is
disabled, so both spikes disable it.

For each measured frame the decoder does this:

1. Create a command buffer that writes timestamp 0 before any frame work.
2. Replay the frame's calls and submit them.
3. Create a closing command buffer that writes timestamp 1, resolves both
   queries to a buffer with `QueryResolve` usage, and copies the two values to
   a buffer with `MapRead` usage. Submit it.
4. Wait for the queue, map the copy buffer and read the two values.

The begin timestamp sits in the frame's first submit and the end timestamp sits
in a closing submit, so the GPU figure includes the short queue gap between
them. It also includes the frame's queue-side uploads, which are the 15
`writeBuffer` and `writeTexture` calls of 171,940 bytes. The decoder adds its
lit-target readback copy inside the frame's last command buffer, so that copy
is part of the figure too. It stops before the timestamp resolve and copy, and
it excludes presentation.

Dawn reports timestamp query results in nanoseconds. The code divides the
difference by one million to give milliseconds. A non-monotonic pair is logged
and dropped instead of being reported.

The CPU record figure includes the two small timestamp command buffers. It
is still separate from the GPU figure and from the submit and wait figures.

The device log and `h2-decode.json` carry these lines and fields:

```
H2SPIKE_FEATURES: timestampQuery=1
H2DECODE_GPU_TIMING: supported=1 method=command-encoder-timestamp-query
H2DECODE_RECORD_GPU: supported=1 samples=20 medianMs=2.820 p95Ms=3.025 minMs=1.769 maxMs=3.098
```

The Android app names the feature line `H2DAWN_FEATURES`; the two decoder
lines have the same names as on iOS.

## 3. What the GPU executed

The measured frame is the packed steady frame that the replay bundle captured.
It is the same on both platforms:

| Item | Value |
| --- | ---: |
| Calls | 1,455 |
| Fields | 9,623 |
| Draws | 614 |
| Dispatches | 4 |
| Render passes | 5 |
| Compute passes | 2 |
| Index buffers | 6 |
| Vertex buffer binds | 604 |
| Bind group binds | 162 |
| Bind groups created in the frame | 6 |
| Pipelines set | 9 |
| Upload calls | 15 |
| Upload bytes | 171,940 |
| Indirect draws | 8, with count 36 each |
| Triangles, from the replay workload | about 7,261 |

The seven render pipelines use the engine's generated WGSL. The compute
pipeline remains the replay bundle's stub.

The table counts commands, not pixels. Two pictures were read back:

- The final texture, on the iPad and the simulator. Its checksum is
  `11929556525502169987`, the checksum of 3,686,400 zero bytes.
- The lit resolve, on the simulator, the emulator, the Galaxy S24 and the S24+.
  Its checksum is `45748149181973379`, the checksum of 1,280 x 720 pixels of
  opaque black. The 921,600 non-zero bytes are one alpha byte for each pixel.

Both follow from the spike's own sum: FNV-1a with the start value
1469598103934665603 and the prime 1099511628211. The frame's lit pass clears to
a dark blue, so the black is not that clear alone. The materials' colours in the
trace are zero, so draws could shade black, and an empty target could look the
same. The readback cannot tell these apart. It proves nothing about what the
draws put on the target.

## 4. Per device

### iPad Pro 11-inch 2018

The paired iPad is an iPad8,1 with an A12X GPU, on iPadOS 26.7 (build 23H24).
The adapter reports `Apple A12X GPU`. The app is signed with the team wildcard
profile and the certificate that the profile authorizes. It executed the
recorded frame with zero Dawn validation errors. Twenty measured frames gave a
GPU median of 2.820 ms, a p95 of 3.025 ms, a minimum of 1.769 ms and a maximum
of 3.098 ms.

The warm decode is 0.068 ms per frame. The record median is 2.174 ms with the
per-call timing, against 2.348 ms in the earlier per-call iPad run. The two
figures differ by run-to-run variance, so the timestamp command buffers add no
visible cost.

### Galaxy S24 through BrowserStack App Automate

The APK has SHA-256
`1f85ce62b0296e02f95684bd26f5f2018005f7ae1ff0ac41860f032562ad1c52` and uploads
as `bs://cb12b9053c0089c1a03bb1fb1ec9d625765fe3eb`. The session ran on a
Samsung Galaxy S24 with Android 16.0 and the Samsung Xclipse 940 GPU (RDNA 3,
driver 24.0.545). The app launched, ran the recorded frame and passed
every check. The readback check passes on any non-zero byte, and here it passed
on solid black (checksum `45748149181973379`).

The session is
`https://app-automate.browserstack.com/builds/1ac4685bb4d0ead3c7561561f2cde712bd559bb4/sessions/2b4fe1b4be73836c077f086ef201064188675fdd`.
The device log and the screenshot are in
`bench/native-h2/dawn-android-spike/evidence/s24-browserstack/`. The runner
also saves the full device log, Appium log, screenshot and screen dump under
`bench/native-h2/runner/artifacts/` on the machine that runs the session.

The GPU median is 1.394 ms. The ten samples lie between 1.375 ms and 1.408 ms,
so the timer resolves the variation between frames. With Dawn's default timestamp
quantization left on, the earlier run reported one value of 1.376 ms for all ten
samples.

### Android emulator

The emulator reports `SwiftShader Device (LLVM 10.0.0)` with Vulkan 1.2. It
supports timestamp queries, and the frame passed every check. Ten samples gave
a median of 20.616 ms, a p95 of 22.083 ms, a minimum of 20.334 ms and a maximum
of 22.083 ms. The wide spread and the large value come from software
rasterization. The emulator proves the Vulkan timing path. It does not give a
phone GPU time.

### iPhone 17 simulator

The simulator adapter reports `Apple iOS simulator GPU` and does not offer
`TimestampQuery`. The spike logs `H2SPIKE_FEATURES: timestampQuery=0` and
`H2DECODE_GPU_TIMING: supported=0`, creates no query set and reports no GPU
figure. The CPU record median is 1.029 ms with a queue wait of 2.528 ms. The
simulator run still fails its final readback checks, which is the known state
recorded in the iOS spike note.

The simulator cannot be used for GPU time on this Dawn build.

## 5. Why the figure is synthetic

The Creek captures in `bench/native-h2/creek-capture/` hold every WebGPU method
call of one real frame. They do not hold a command stream that the packed ABI
can replay:

- The recorder is idle during setup. The capture counts the resources that
  exist before the frame but does not record their creation. It has no shader
  source, pipeline descriptor, bind group layout, texture format, sample count
  or usage.
- Resource references are engine object ids and labels. The packed ABI needs
  the descriptor fields that created each resource, not only its id.
- Upload calls carry a byte length and an offset, not the bytes. The real frame
  uploads 79,116 bytes on the indirect path and 593,600 bytes on the direct
  path, but the capture does not hold those bytes.
- The frame calls `setPipeline`, `setBindGroup` and the draw calls only. A
  packed trace must also carry the pipelines, layouts, bind groups and shader
  modules that those calls use.

A converter would have to recreate the engine's setup state from the live
engine, which is the scene harness, not this capture. Doing that would give a
different benchmark from the captured frame, and it would not be the real
Creek frame. The conversion is too large and too ambiguous for this note.

The Creek captures therefore supply command counts only. Their mix differs
from the synthetic frame in the parts that drive GPU time:

| Measure | Synthetic | Creek, direct | Creek, indirect |
| --- | ---: | ---: | ---: |
| Calls | 1,455 | 1,620 | 2,415 |
| Draws | 614 | 420 | 1,009 |
| Render passes | 5 | 34 | 34 |
| Compute dispatches | 4 | 26 | 30 |
| Triangles | 7,261 | 5,316,779 | not known for 951 draws |
| Upload bytes | 171,940 | 593,600 | 79,116 |

The synthetic frame has more draws than the direct Creek frame but far fewer
triangles, render passes and dispatches. No picture shows that its triangles
reached the target at all. The GPU time above is for the synthetic commands only.
It does not predict a Creek frame's GPU time, because Creek
draws two orders of magnitude more triangles and begins 34 passes.

## 6. Limits

- The GPU figure is a span of the GPU timeline for the frame's submitted work.
  It includes queue-side uploads, the spike's lit-target readback copy and the
  gap between the frame's submits. It excludes presentation and the display's
  refresh.
- The figure is for one synthetic command mix. It is not a Creek figure and it
  is not a full browser frame.
- The CPU record figure includes the two timestamp command buffers, so it is
  slightly above the same record path without timing.
- The GPU figure is the value of the device's timestamp counter. Its resolution
  differs by device, and the logged resolution is 0.001 ms.
- The Android emulator is software Vulkan. Its figure is not a phone figure.
- The iPhone 17 simulator offers no timestamp query, so it has no GPU figure.
- No readback shows a drawn picture: the final texture is empty on iOS, and the
  lit result is solid black wherever it was read. The timer works without a
  picture, but its figure cannot then be read as the cost of drawing.
- The earlier iPhone 17 App Automate attempt did not launch and was not repeated.
  The iPad run remains the iOS device figure.

## 7. Reproduce

Build and run the simulator and iPad spikes:

```sh
bash bench/native-h2/dawn-spike/scripts/build.sh
bash bench/native-h2/dawn-spike/scripts/run-simulator.sh
H2_PROVISIONING_PROFILE=/path/to/profile.mobileprovision \
H2_SIGN_IDENTITY=<certificate-sha1> \
bash bench/native-h2/dawn-spike/scripts/build.sh --device
H2_DEVICE=<udid> bash bench/native-h2/dawn-spike/scripts/run-device.sh
```

Build and run the Android spike:

```sh
cd bench/native-h2/dawn-android-spike
bash scripts/build.sh
SERIAL=emulator-5554 bash scripts/run-device.sh
```

Run the APK on the BrowserStack phone:

```sh
node bench/native-h2/runner/run.mjs \
  --only galaxys24 \
  --app bench/native-h2/dawn-android-spike/app/build/outputs/apk/debug/app-debug.apk \
  --platform android \
  --apps /tmp/h2-fps-apps.json \
  --out /tmp/h2-fps-results.json \
  --wait 90 --save-logs \
  --build h2-fps-native-gpu-2026-12-03
```

The runner waits for the benchmark result marker, which the spike app does not
write. The command therefore ends the session after the wait and saves the
device log under `bench/native-h2/runner/artifacts/`. The GPU line in that log
is the result.
