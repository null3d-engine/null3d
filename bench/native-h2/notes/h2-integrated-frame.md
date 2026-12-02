# H2 integrated frame: scene update, replay, packed bridge and Dawn submit in one loop

Date: 2026-12-03. Scope: the first integrated H2 frame measurement on the iPhone 17 simulator and
on an iPad Pro 11-inch 2018 that runs JavaScriptCore interpreted. One loop runs the engine's real
scene update, the engine's real draw-list replay, the packed bridge and a real Dawn submit, in that
order. The spike is in [`../integrated-frame/`](../integrated-frame/README.md). No tracked engine
code changed. The pinned bundles, the benchmark apps, `apps.json`, `results.json` and the final
report are untouched.

## Bottom line

- The loop runs end to end on both targets, with the same code and the same phases.
- **iPhone 17 simulator**, host JIT, Metal: the frame is **1.186 ms** median and **1.303 ms** p95
  over 300 measured frames after 30 warm-up frames.
- **iPad Pro 11-inch 2018**, interpreted JavaScriptCore, Metal: the frame is **18.674 ms** median and
  **20.685 ms** p95 over 120 measured frames, pooled from three 40-frame sessions. The sessions are
  explained below.
- The iPad's phases, median / p95: 1,000-object stress scene update 6.834 / 7.340 ms; engine replay,
  field pack and bridge 10.203 / 11.160 ms; native packed decode 0.170 / 0.182 ms; native command
  record 0.982 / 1.440 ms; Dawn queue submit 0.503 / 0.676 ms. The queue drain is 6.824 / 6.850 ms
  per frame, reported apart from the frame. All figures are milliseconds per frame. The scene row
  is the scene harness's stress workload, not Creek's scene.
- Dawn records and submits 614 draws and 4 dispatches per frame on both targets, with **zero
  validation errors** and zero decode, record, create or bind group failures. The native draw and
  dispatch counts equal the engine's.
- The real GPU submit happened on both. The draw list's own submit op calls `wgpuQueueSubmit`, and a
  `wgpuQueueOnSubmittedWorkDone` wait completes the work.
- With Creek's measured 0.068 ms scene layer and the iPad's per-call phases scaled to Creek's call
  count, the CPU frame is **13.22 ms** direct (1,620 calls) or **19.42 ms** indirect (2,415 calls).
  Keeping the 1,000-object stress scene instead gives 19.98 / 26.19 ms. The method and limits are in
  the Creek section.

## The loop

`bench/native-h2/integrated-frame/src/harness.ts` runs the loop. The host starts a session with
`createSession`, then calls `step` one frame at a time from a run-loop timer, so the main thread
never blocks for a whole interpreted run.

1. `SketchRunner.step(stamp)` runs the engine's real scene update over the real `Scene` API. The
   core is the scene harness's JavaScript stub (`scene/src/stub-core.ts`), in `ts-faithful-replay`
   mode. The runner publishes the frame's draw list into the control slots
   `DrawListAddress0/1`, `DrawListWords0/1` and `DrawListFrame0/1`.
2. The harness reads the word address and count from those slots. The word and float views cover
   the whole 64 MiB heap, and the list's `start` is its absolute word index, so `words[a]` and
   `floats[a]` name the same word as they do on the drawing thread.
3. `WebGPUBackend.replay(words, floats, start, end, memory)` runs the engine's real replay over that
   list. It issues the engine's real GPU calls to the bridge device.
4. For every GPU call, `createBridgeDevice` in `integrated-frame/src/device.ts` packs the method's
   real arguments with the replay benchmark's `createPacker`, derives the resource ids, and calls
   `__h2IntegratedFrameCall` on the host. The native `H2PackedDecoder` decodes the packed fields and
   records the call into a real `WGPUCommandEncoder`.
5. The list's submit op calls `wgpuQueueSubmit` on the real Dawn queue. `__h2IntegratedEndFrame`
   closes the frame. On the device, `__h2IntegratedWaitGpu` drains the queue after the frame.

Around it, the setup list (`SETUP_BASE64`) replays once, and five prime frame lists run while the
host is still in its setup phase. The prime frames create the buffers that the steady frame reuses,
as the captured trace's warm-up prefix does. A short decode-only pass then reads the same calls with
recording off. The measured frames run after the warm-up frames.

The upload route is fixed to `queue.writeBuffer` with `new UploadRoutes(false)`. The staging ring's
mapped range lives in the mock device's JavaScript memory, so its bytes never reach a native buffer;
the fixed direct route puts every upload on the packed bridge and keeps the call mix at the trace's
1,455 calls, with 13 `writeBuffer` calls and 10 `copyBufferToBuffer` calls.

## The three formats and the bridge

The missing link was the mapping between three formats. The bridge is the new work; the packing
code and the decoder are reused.

| Format | Producer | Consumer | Shape |
| --- | --- | --- | --- |
| Published draw list | `SketchRunner.step` and the stub's `recordFrame` | `WebGPUBackend.replay` | Words at the slot's byte address; the engine reads `words[a]` and `floats[a]` with absolute indices |
| Packed fields | `createPacker` from `replay/src/binding-v2.ts` | `H2PackedDecoder::DecodeCall` | Word 0 is the op, word 1 the payload count, then `NATIVE_FIELDS` in order; one reused `Uint32Array` |
| Call record | The live bridge | `H2PackedDecoder` | The packed view, a handle list, the layout kinds in the aux list, and the upload bytes |

The packed field layout did not change. The bridge adds the same handle list, aux list and data
block that the earlier capture tool already wrote into the ABI v5 trace. What changed is where the
ids come from: the capture tool matched resource objects to create ops by descriptor fields after
two separate runs. The live bridge tags each created GPU object with an id as it is made, and a
texture view inherits its texture's id. A later call reads the id from the tagged object. That
removes the descriptor ambiguity that the earlier decoder slice reported.

Per-frame objects reuse a small id pool: a frame's six bind groups and its command encoder take the
same ids each frame, so the native table releases the previous frame's objects instead of keeping
one set per frame.

The handle order per op is the order `H2HandleCursor` reads, which is also the capture tool's order:
the create result id first, then a layout id and one id per entry for a bind group, one id per color
view and resolve target for a render pass, one id per resource slot for writes, copies, sets and
draws. `device.ts` names each rule next to its op.

The host is new: `integrated-frame/native/H2IntegratedHost.mm` installs the JavaScriptCore bridge
functions (`Now`, `BeginSetup`, `SetupCall`, `Reset`, `WaitGpu`, `BeginDecode`, `EndDecode`,
`BeginFrame`, `FrameCall`, `EndFrame`, `Finish`) and reads each typed array's backing store with
`JSObjectGetTypedArrayBytesPtr`. The decoder gained the live-feed methods `BeginLiveSetup`,
`DecodeLiveSetupCall`, `EndLiveSetup`, `BeginLiveFrame`, `DecodeLiveFrameCall`, `EndLiveFrame`,
`BeginLiveDecodeFrame`, `EndLiveDecodeFrame` and `ResetLiveStats` in `dawn-spike/src/H2PackedDecoder.h`
and `.mm`. The record prologue and epilogue are factored into `BeginRecordState` and
`FinishRecordState`, which the trace path and the live path share.

## Result: iPhone 17 simulator

iPhone 17 simulator, iOS 27.0, host JIT, Metal adapter. One session, 300 measured frames after 30
warm-up frames. Each cell is median / p95 in milliseconds per frame.

| Phase | Median | p95 |
| --- | ---: | ---: |
| Scene update, 1,000-object stress (JS, stub core) | 0.159 | 0.199 |
| Engine replay + field pack + bridge (JS) | 0.293 | 0.329 |
| Native packed decode | 0.033 | 0.036 |
| Native command record | 0.430 | 0.492 |
| Native queue submit | 0.269 | 0.296 |
| **Frame** | **1.186** | **1.303** |

The engine replay wall, which includes the native decode, record and submit inside it, is 1.026 ms
median and 1.118 ms p95. The frame is the scene update plus that wall. The rows sum to the frame to
within the `endFrame` bookkeeping, whose median is below a microsecond.

These figures are from run `20261203-073605`, which `build/evidence/h2-integrated-frame.json`
holds (SHA-256 `e23c3431…`, identical to
`build/runs/h2-integrated-frame-20261203-073605.json`). The bundle is `integrated-frame.js`
(SHA-256 `bb4a495c…`). The evidence file is a build product and each run overwrites it, so this
note names the run it quotes. The scene row is the scene harness's stress workload of 1,000 moved
objects and 4,096 batch rows, not Creek's scene. Creek's measured scene layer is 0.068 ms on the
iPad and 0.020 ms on Node without the JIT.

## Result: iPad Pro 11-inch 2018

iPad Pro (11-inch) 2018 (iPad8,1), iOS 26.7, JavaScriptCore interpreted, Metal adapter. 120
measured frames pooled from three sessions of 40 measured frames, each after 10 warm-up frames.
Each cell is median / p95 in milliseconds per frame.

| Phase | Median | p95 |
| --- | ---: | ---: |
| Scene update, 1,000-object stress (JS, stub core) | 6.834 | 7.340 |
| Engine replay + field pack + bridge (JS) | 10.203 | 11.160 |
| Native packed decode | 0.170 | 0.182 |
| Native command record | 0.982 | 1.440 |
| Native queue submit | 0.503 | 0.676 |
| **Frame** | **18.674** | **20.685** |
| Queue drain, apart from the frame | 6.824 | 6.850 |

The engine replay wall is 11.847 ms median and 13.519 ms p95, and the native decode and record
together are 1.154 / 1.609 ms. The three session medians were 20.139, 18.645 and 18.603 ms: the
first session after install is colder, and the other two agree within 0.3 percent.

The pooled result is `build/device-evidence/h2-integrated-frame.json` (SHA-256 `f69c7475…`),
merged from `session-1.json`, `session-2.json` and `session-3.json` by
`scripts/merge-sessions.mjs`. The app runs the same `integrated-frame.js` bundle. The scene row is
the 1,000-object stress; Creek's measured scene layer is 0.068 ms on the iPad, as above.

The counts match the simulator: 1,455 calls, 9,647 fields, 54,876 payload bytes and 171,940 upload
data bytes per frame; 614 draws and 4 dispatches; zero validation errors, record errors and decode
contract errors. Twelve of the fifteen uploads apply per frame and three are skipped, as below.

### Why three sessions

The iPad driver retains about 21 MB of system memory for every submitted frame. A single 120-frame
session drains the device and the system kills the app with signal 9 after about 140 chunks. The
app's own footprint stays near 70 MB and every client resource count is flat (206 handles, 39 bind
groups, 14 textures, 28 buffers), so the growth is in the driver, not in the bridge's tables. Each
40-frame session starts a fresh app and device, and `scripts/merge-sessions.mjs` pools the per-frame
samples. This is a workaround for a driver retention issue, not a measurement choice; a phone run
needs it understood or fixed.

## Decode and record reported apart

The native decode is the field and handle read; the record is the command encoding. The live host
measures them apart:

- A decode-only pass runs before the warm-up. It reads the same 1,455 calls with recording off and
  without creating the per-frame bind groups (`BeginLiveDecodeFrame`, the `decodeOnly_` flag). Its
  per-call times give the decode figure.
- The record figure is the measured decode-and-record less the decode-only median. On the iPad the
  measured decode-and-record is 1.154 ms, the decode 0.170 ms and the record 0.982 ms. On the
  simulator they are 0.462, 0.033 and 0.430 ms.

The subtraction uses the decode-only median, not a per-frame pair, because the two passes run on
different frames of the same call stream.

## Repairs, skips and workarounds

- **Exact stage layouts are deduplicated.** The earlier decoder generated a stage bind group layout
  for every group. Two equivalent groups then alternated between two layouts, so the pipeline was
  rebuilt on every switch; that retained driver pipeline objects and drained memory. The generator
  now reuses a layout with the same bindings, kinds, visibility and types. The iPad run rebuilds
  three pipelines in total, at the start, instead of thousands.
- **Texture usage.** The engine can create a texture as a render target and then bind it in a group.
  WebGPU refuses that unless the creation declared `TextureBinding`. The bridge adds that bit to
  every texture creation.
- **Indirect draw copies.** The backend's `indirect.copying` switch is on, as the captured trace and
  Apple's WebKit have it. That adds the eight copy calls and the eight copy buffers.
- **The live path records no readback copy.** The earlier spike recorded a 3.7 MB copy every frame as
  its proof device. The live path omits it, so the record figure is the engine's own command path.
- **Three uploads are skipped.** The engine creates three buffers at 4,096 bytes and then writes
  4,368 bytes into each. The decoder skips those three of the fifteen uploads per frame: 12 apply
  and 158,836 of 171,940 bytes land. The command path is unaffected, and no validation error
  follows. Fixing it needs either the engine's buffer accounting or a pre-scan that raises the
  create sizes.

## What the frame does not include

- The Rust core. The scene update is the engine's TypeScript plus the JavaScript stub. The core's
  transform, batch, cull and record work and the native memory boundary are absent.
- A draw list recorded by the real scene. The stub copies the replay benchmark's synthesized
  recording into engine memory. The replay is real; the list is not from this scene.
- Creek's real scene update. The scene phase is the scene harness's stress workload: 1,000 moved
  objects and 4,096 batch rows, not Creek's 67 objects and steady camera-only frame. Creek's
  measured scene layer is 0.068 ms on the iPad and 0.020 ms on Node without the JIT.
- The first-use cost: pipeline and shader creation, texture streaming, mip generation and the first
  frame. Setup is outside the measured frames.
- GPU time, driver time, presentation and frame pacing. On the iPad the queue drain is reported
  separately, and it is about 6.5 ms per frame.
- The three skipped uploads, as above.
- Readback and pixels. The frame draws into offscreen targets and submits; it does not present the
  surface or read a result back.
- Allocations and garbage collection in the loop.
- The driver's retention of about 21 MB per submitted frame, which the session split works around.
- A phone. The simulator has a host JIT, the iPad runs interpreted, and neither driver is an iPhone
  driver.

## Frame CPU time at the Creek call count

The captured Creek frame makes 1,620 calls and 420 draws on the direct path, or 2,415 calls and
1,009 draws on the indirect path. The synthetic frame makes 1,455 calls. The figures **scale the
replay, decode and record medians by the call-count ratio**; the command stream was not repeated.
The primary row replaces the 1,000-object stress scene with Creek's measured 0.068 ms scene layer
on the iPad; the second keeps the stress scene for transparency.

| Figure, iPad | Direct (x 1.113) | Indirect (x 1.660) |
| --- | ---: | ---: |
| CPU frame with Creek's 0.068 ms scene, median (ms) | 13.22 | 19.42 |
| CPU frame with Creek's 0.068 ms scene, p95 (ms) | 14.98 | 21.96 |
| CPU frame with the 1,000-object stress scene, median (ms) | 19.98 | 26.19 |
| Call-count phases only, median (ms) | 12.64 | 18.85 |

The scaled frame is the scene row plus the queue submit plus the ratio times the sum of the engine
replay, native decode and native record. The queue drain is excluded. p95 scales the phase p95s the
same way, so it is a conservative envelope. The 0.068 ms scene is Creek's measured scene layer on
the iPad; on Node without the JIT it is 0.020 ms.

The estimate has three limits. Per-call cost is not uniform: Creek's mix is 420 or 1,009 draws,
34 render passes, 26 to 30 dispatches and 5.3 million triangles, against the synthetic 614 draws,
five passes, four dispatches and 7,261 triangles. The 6.834 ms scene in the measurement is the
1,000-object stress, not Creek's scene; substituting Creek's 0.068 ms layer removes almost all of
that row, as the primary row does. And these are iPad 2018 interpreted figures, not iPhone figures;
an iPhone has no JIT and its CPU and driver differ.

## The gap before a phone run

1. **Run the real core.** Replace the JavaScript stub with the native core and run the scene update
   on it. The core's compute and the zero-copy memory boundary are the main missing cost.
2. **Record the list from the scene.** The real scene must write its own draw list.
3. **Build for the iPhone.** The host and the decoder build for the simulator and the iPad. The
   Dawn device archive and the signing path exist; the same host needs a device build and a run
   without a JIT.
4. **Understand the driver retention.** The iPad driver keeps about 21 MB per submitted frame. The
   session split works around it; a phone run needs the cost understood or removed.
5. **Repair the three sizes.** Raise the three 4,096-byte create sizes to 4,368, or fix the engine's
   buffer accounting, so the three writes apply.
6. **Keep the texture usage right.** A production binding must declare `TextureBinding` where the
   engine binds a texture, or keep the bridge's repair.
7. **Present and pace.** Add the final display, presentation, per-frame GPU timing and frame pacing.
8. **Measure with thermal control.** Run on an iPhone at a held clock, as the Android note asks.

The final display problem from the earlier Dawn note is still open. This spike does not try to show
the frame; it proves the command path and measures it.

## Reproduce

Simulator:

```sh
cd bench/native-h2/integrated-frame
bash scripts/build.sh
bash scripts/run-simulator.sh
```

iPad, three 40-frame sessions pooled into 120 measured frames:

```sh
cd bench/native-h2/integrated-frame
# The name "Apple Development: Ramesh Nair (MDCZ7ZF3V5)" matches two certificates.
H2_SIGN_IDENTITY=64DB2ECD9D73A0B16FE79336728A4F1DAE6C8FB5 \
  H2_FRAMES=40 H2_WARMUP=10 H2_DECODE_FRAMES=10 \
  bash scripts/build.sh --device
H2_FRAMES=40 H2_WARMUP=10 H2_DECODE_FRAMES=10 H2_DEVICE_SESSIONS=3 \
  bash scripts/run-device.sh
```

`build.sh` rebuilds `integrated-frame.js` with `bun bench/native-h2/tools/build-integrated-frame.ts`,
extracts the real WGSL with the earlier spike's `extract-shaders.cjs`, and compiles the host against
the pinned Dawn archive. `run-simulator.sh` boots the first available simulator named `iPhone 17`.
`run-device.sh` installs on the paired iPad, runs each session, copies its result, and pools them
with `scripts/merge-sessions.mjs`. The result JSON is `build/evidence/h2-integrated-frame.json` for
the simulator and `build/device-evidence/h2-integrated-frame.json` for the iPad. The bundle and the
build directories are ignored by git.

The device signing uses the Dawn spike's path: the team wildcard profile at
`../dawn-spike/build/H2DawnSpike-device.app/embedded.mobileprovision` when
`H2_PROVISIONING_PROFILE` is unset, team `7YJQA645M2`, and the profile's `Apple Development`
certificate (SHA-1 `64DB2ECD9D73A0B16FE79336728A4F1DAE6C8FB5`; its name matches two certificates,
so set the hash). The app
bundles under `com.hiddentao.h2integratedframe`.

The Node structural check needs no Dawn:

```sh
bun bench/native-h2/tools/build-integrated-frame.ts
node -e 'require("./bench/native-h2/integrated-frame/integrated-frame.js");
  console.log(globalThis.Null3DIntegratedFrame.runResult({frames:2,warmup:3,prime:5,n:8,m:32}))'
```

It reports the same 1,455 calls, 9,647 fields, 54,876 payload bytes, 171,940 data bytes, 614 draws
and 4 dispatches, with no native decode.
