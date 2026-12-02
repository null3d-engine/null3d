# H2 integrated frame: scene update, replay, packed bridge and Dawn submit in one loop

Date: 2026-12-03. Scope: the first integrated H2 frame measurement. One loop runs the engine's real
scene update, the engine's real draw-list replay, the packed bridge and a real Dawn submit, in that
order, on the iOS simulator. The spike is in [`../integrated-frame/`](../integrated-frame/README.md).
No tracked engine code changed. The pinned bundles, the benchmark apps, `apps.json`, `results.json`
and the final report are untouched.

## Bottom line

- The four phases run in one process, on one thread, in the required order. The frame is **1.588 ms**
  median and **1.875 ms** p95 over 300 measured frames after 30 warm-up frames.
- The native packed decode and command record is **0.855 ms** median and **0.982 ms** p95 per frame.
  The queue submit is **0.272 ms** median and **0.297 ms** p95.
- The scene update is **0.157 ms** median and **0.187 ms** p95. The engine replay plus field pack and
  bridge crossing is **0.296 ms** median and **0.404 ms** p95.
- Dawn records and submits 614 draws and 4 dispatches per frame with **zero validation errors**. The
  native draw and dispatch counts equal the engine's. The wrapper, payload length, op and handle
  checks are all zero.
- The real GPU submit happened. The draw list's own submit op calls `wgpuQueueSubmit`, and one
  `wgpuQueueOnSubmittedWorkDone` wait at the end completed in 2.5 ms.
- This is a simulator figure with a host JIT. It is not an iPhone figure. The remaining gap is in
  the last section.

## The loop

`bench/native-h2/integrated-frame/src/harness.ts`, function `runResult`, runs the loop:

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
   closes the frame. At the end of the run, `__h2IntegratedFinish` waits once for the queue.

Around it, the setup list (`SETUP_BASE64`) replays once, and five prime frame lists run while the
host is still in its setup phase. The prime frames create the buffers that the steady frame reuses,
as the captured trace's warm-up prefix does. The measured frames then run after 30 more warm-up
frames.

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
two separate runs. The live bridge tags each created GPU object with a monotonic id as it is made,
and a texture view inherits its texture's id. A later call reads the id from the tagged object. That
removes the descriptor ambiguity that the earlier decoder slice reported.

The handle order per op is the order `H2HandleCursor` reads, which is also the capture tool's order:
the create result id first, then a layout id and one id per entry for a bind group, one id per color
view and resolve target for a render pass, one id per resource slot for writes, copies, sets and
draws. `device.ts` names each rule next to its op.

The host is new: `integrated-frame/native/H2IntegratedHost.mm` installs eight JavaScriptCore
functions (`__h2IntegratedNow`, `BeginSetup`, `SetupCall`, `Reset`, `BeginFrame`, `FrameCall`,
`EndFrame`, `Finish`) and reads each typed array's backing store with
`JSObjectGetTypedArrayBytesPtr`. The decoder gained the live-feed methods `BeginLiveSetup`,
`DecodeLiveSetupCall`, `EndLiveSetup`, `BeginLiveFrame`, `DecodeLiveFrameCall`, `EndLiveFrame` and
`ResetLiveStats` in `dawn-spike/src/H2PackedDecoder.h` and `.mm`. The record prologue and epilogue
are factored into `BeginRecordState` and `FinishRecordState`, which the trace path and the live path
share.

## Result

iPhone 17 simulator, iOS 27.0, host JIT, Metal adapter. One session, 300 measured frames after 30
warm-up frames. Each cell is median / p95 in milliseconds per frame.

| Phase | Median | p95 | Mean | Max |
| --- | ---: | ---: | ---: | ---: |
| Scene update (JS, stub core) | 0.157 | 0.187 | 0.160 | 0.328 |
| Engine replay + pack + bridge (JS) | 0.296 | 0.404 | 0.369 | 15.776 |
| Native packed decode and record | 0.855 | 0.982 | 0.871 | 1.118 |
| Native queue submit | 0.272 | 0.297 | 0.273 | 0.326 |
| **Frame** | **1.588** | **1.875** | **1.673** | **17.171** |

The engine replay wall, which includes the native decode, record and submit inside it, is 1.427 ms
median and 1.684 ms p95. The frame is the scene update plus that wall. The engine-replay row is the
wall minus the two native rows, so the rows sum to the frame to within the `endFrame` bookkeeping,
whose median is below a microsecond.

Four sessions of the same build gave these medians:

| Session | Scene | Replay wall | Decode and record | Submit | Frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.157 | 1.439 | 0.869 | 0.274 | 1.596 |
| 2 | 0.156 | 1.439 | 0.857 | 0.276 | 1.596 |
| 3 | 0.176 | 1.556 | 0.959 | 0.292 | 1.734 |
| 4 (the table above) | 0.157 | 1.427 | 0.855 | 0.272 | 1.588 |

The scene median moves by 13 percent between sessions, the decode and record median by 12 percent,
and the submit median by 7 percent. The simulator shares the host machine, so a busy host moves the
figures. The frame's 17.2 ms maximum is a single hitch, probably host scheduling; the p99 is
2.19 ms.

### What the decoder did

The engine's counts and the native counts agree, frame for frame:

| Item | Per frame |
| --- | ---: |
| Bridge calls | 1,455 |
| Packed fields | 9,647 |
| Packed payload bytes | 54,876 |
| Handle words | 980 |
| Upload data bytes | 171,940 |
| Draws | 614 |
| Dispatches | 4 |
| Skipped draws | 0 |
| Record errors | 0 |
| Validation errors | 0 |

The op mix is the replay workload's mix, with the eight indirect draws copied into their own buffers
as Apple's WebKit does: `4=6 12=1 20=1 21=13 22=2 30=5 31=2 32=10 33=1 36=1 37=1 40=7 41=162 42=604
43=6 44=2 45=2 46=1 47=605 48=8 50=5 60=2 61=2 62=4 63=2`. The word-0, payload, unknown-op,
overflow and handle checks are all zero, with zero create and bind group failures.

The setup list and the five prime frames take 7,403 calls. Their decode is 45.7 ms and their resource
creation is 1,173 ms, mostly the seven real render pipelines and the three real WGSL programs. That
is one-time work outside the measured frames. The handle table holds 4,491 entries after the run:
4,451 native and 40 stand-ins. The 40 stand-ins are the five prime frames' pass and encoder
records, not missing resources.

## Two repairs and one skip

The live bridge applies two repairs that the earlier trace applied offline, and discloses one write
it does not apply.

- **Texture usage.** The engine can create a texture as a render target and then bind it in a group.
  WebGPU refuses that unless the creation declared `TextureBinding`. The bridge adds that bit to
  every texture creation. The earlier trace repaired the one texture that hits this.
- **Indirect draw copies.** The backend's `indirect.copying` switch is on, as the captured trace and
  Apple's WebKit have it. That adds the eight copy calls and the eight copy buffers.
- **Three uploads are skipped.** The engine creates three buffers at 4,096 bytes and then writes
  4,368 bytes into each. The earlier trace raised those three creation sizes to 4,368 offline; the
  live bridge cannot know the later size at creation time. The decoder therefore skips three of the
  fifteen uploads per frame: 12 apply and 158,836 of 171,940 bytes land. The command path is
  unaffected, and no validation error follows. Fixing it needs either the engine's buffer
  accounting or a pre-scan of the list that raises the create sizes.

## What the frame does not include

- The Rust core. The scene update is the engine's TypeScript plus the JavaScript stub. The core's
  transform, batch, cull and record work and the native memory boundary are absent.
- A draw list recorded by the real scene. The stub copies the replay benchmark's synthesized
  recording into engine memory. The replay is real; the list is not from this scene.
- The first-use cost: pipeline and shader creation, texture streaming, mip generation and the first
  frame. The 1.2 s setup is outside the measured frames.
- A per-frame GPU wait, presentation, frame pacing and GPU and driver time. The submits queue, and
  one wait at the end covers them.
- The three skipped uploads, as above.
- Readback and pixels. The frame draws into offscreen targets and submits; it does not present the
  surface or read a result back.
- Allocations and garbage collection in the loop.
- Exact bind group layout identity. The decoder still generates a stage layout for a group when it
  sets one, as a workaround. That is why the layout and bind group tables grow by six each per
  frame.
- A phone. The simulator has a host JIT and a simulator Metal driver.

## The gap before a phone run

1. **Run the real core.** Replace the JavaScript stub with the native core and run the scene update
   on it. The core's compute and the zero-copy memory boundary are the main missing cost.
2. **Record the list from the scene.** The real scene must write its own draw list. This spike
   measures the replay of the synthesized list, not the record that a real scene makes.
3. **Build for the device.** The host and the decoder already build for the simulator. The Dawn
   device archive and the iPad build in the earlier spike show the path; the same host needs an
   arm64 device build, signing and a run without a JIT. The iPhone has no JIT, so the JS figures
   here are optimistic.
4. **Repair the three sizes.** Raise the three 4,096-byte create sizes to 4,368, or fix the engine's
   buffer accounting, so the three writes apply.
5. **Keep the texture usage right.** A production binding must declare `TextureBinding` where the
   engine binds a texture, or keep the bridge's repair.
6. **Drop the generated stage layout.** Reuse the engine's real layout for a group, or carry its
   identity exactly, so the tables stop growing.
7. **Present and pace.** Add the final display, presentation, per-frame GPU timing and frame pacing.
8. **Measure with thermal control.** Run on an iPhone at a held clock, as the Android note asks.

The final display problem from the earlier Dawn note is still open. This spike does not try to show
the frame; it proves the command path and measures it.

## Reproduce

```sh
cd bench/native-h2/integrated-frame
bash scripts/build.sh
bash scripts/run-simulator.sh
```

`build.sh` rebuilds `integrated-frame.js` with `bun bench/native-h2/tools/build-integrated-frame.ts`,
extracts the real WGSL with the earlier spike's `extract-shaders.cjs`, compiles the host and reuses
the pinned Dawn simulator archive. `run-simulator.sh` boots the first available simulator named
`iPhone 17`, installs, runs, copies the result and log into `build/evidence/`, and exits non-zero if
a check fails. The result JSON is `build/evidence/h2-integrated-frame.json`; each run also keeps a
timestamped copy under `build/runs/`. The bundle and the build directory are ignored by git.

The Node structural check needs no Dawn:

```sh
bun bench/native-h2/tools/build-integrated-frame.ts
node -e 'require("./bench/native-h2/integrated-frame/integrated-frame.js");
  console.log(globalThis.Null3DIntegratedFrame.runResult({frames:2,warmup:3,prime:5,n:8,m:32}))'
```

It reports the same 1,455 calls, 9,647 fields, 54,876 payload bytes, 171,940 data bytes, 614 draws
and 4 dispatches, with no native decode.
