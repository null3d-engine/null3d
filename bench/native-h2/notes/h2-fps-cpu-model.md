# H2 and all-Rust CPU model at Creek's captured frame

This note builds the measured CPU model for two ports of the engine at Creek's real frame shape.
It adds a Creek-shaped workload to the scene harness, scales the replay and binding figures to the
captured call counts, and adds a native Rust core benchmark. It gives a component table and a total
for each target device.

**Every total is a CPU model, not a measured frame.** The scene figures are TypeScript plus a
JavaScript core stub. The replay and binding figures are a JavaScript trace against a mock GPU. The
native record figures come from the Dawn spikes. The Rust core figure comes from a desktop run and
is scaled to a phone by an unmeasured factor. GPU time is outside every figure. This note claims no
frame rate; the GPU note and the final answer own that.

## 1. The frame the model targets

Creek at High with the grown garden, from `h2-creek-profile.md` and `h2-creek-capture.md`:

| Measure | Value |
| --- | ---: |
| Scene objects | 67, of which 41 are instanced batches |
| Drawable objects | 21: 6 scene meshes, 3 water meshes, 12 particle systems |
| Lights | 4: 1 directional with 2 cascades, 3 hemisphere |
| Active instance rows | 5,990, allocated rows 7,190 |
| Per-frame motion | The camera moves; no instance row or mesh transform changes |
| Scene API writes per frame | About 27: 19 sway, 6 cloud, 1 water, 1 background |
| Captured GPU calls, direct path | 1,620, with 420 draws and 34 render passes |
| Captured GPU calls, indirect path | 2,415, with 1,009 draws and 34 render passes |
| Instance rows across passes | 16,536 |
| Culling | GPU cull pass with 26 to 30 dispatches on the captured paths |

The two ports:

- **H2.** The Rust core is native. The TypeScript scene API, the draw-list replay and the native
  binding stay in JavaScriptCore. The CPU cost is the scene API, the replay, the binding, the Rust
  core update and the native record and submit.
- **All-Rust.** The scene update, batching, culling, draw-list production and submission are
  native. Only the platform glue crosses the boundary. The CPU cost is the Rust core work plus the
  native record and submit. The JavaScript scene, replay and binding are absent.

The sketch's own per-frame logic (the wind field, the 12 particle systems, the stage easing and the
sound) is identical in both ports and outside the engine boundary. It is excluded from both totals.

## 2. What the scene harness measured

`bench/native-h2/scene/` gained a `creek` shape. It builds 21 static drawable meshes, 4 lights, 41
static instance batches with 5,990 active rows, and one camera through the public scene API. The
rows are placed once and marked dirty once, as Creek places them. A measured frame moves the
camera and writes 26 material uniforms and the background. The particle systems are static meshes,
and the uniform writes use standard material values in place of Creek's custom uniforms.

The result records `shape: "creek"`, 67 scene objects, 41 batches, 5,990 active rows, 47 core calls
per frame and a true camera-motion check.

| Runtime | Busy median | Busy p95 | Update median | Frames x repeats |
| --- | ---: | ---: | ---: | ---: |
| Node 22.19.0, V8 JIT | 0.0066 ms | 0.0136 ms | 0.0037 ms | 180 x 3 |
| Node 22.19.0, `--jitless` | 0.0201 ms | 0.0233 ms | 0.0128 ms | 120 x 2 |
| iPad Pro 11-inch 2018, JSC no JIT | 0.0680 ms | 0.0774 ms | 0.0412 ms | 180 x 3 |

One committed Node process holds the JIT and jitless runs in `results-creek-node.json`. The iPad
figure is one device session in `ipadpro2018-device-creek-2026-12-03.json`. Both artifacts hold
the process and device metadata; this note does not rely on unrecorded runs.

For comparison, the moving stress at 1,000 objects and 4,096 rows costs 0.184 ms with the JIT,
1.675 ms without it on Node, and 5.521 ms on the iPad. Creek's scene layer is 1.2 to 3.6 per cent
of that stress because no row and no object setter runs.

These figures include a JavaScript stub call in place of every native core call. The real H2 scene
adds the cost of 47 native crossings. The replay hook gives a per-call figure per device: 347 ns on
the iPhone 17, 1,342 ns on the iPad 2018, 774 ns on the S24+ without the JIT and 517 ns with it,
850 ns on the Pixel 9 without the JIT and 562 ns with it. The Pixel 9 JIT value is the `nativeHook`
median 1.391 ms minus the `js` median 0.573 ms in `runner/results-binding-jit.json`, divided by
1,455 calls; `notes/h2-runner.md` records it as 562 ns. Forty-seven crossings therefore add 0.016, 0.063, 0.036, 0.024, 0.040 and 0.026 ms.
This allowance is an upper bound, because the measured scene figure already holds a light
JavaScript call in its place. The H2 table adds it to the measured scene component.

Only the iPad has a measured Creek-shaped scene. The iPhone, S24+ and Pixel 9 scene components are
estimates: their own measured 1,000-object figure scaled by the iPad's Creek-to-stress ratio,
0.0680 / 5.521 = 0.0123, or by the Node JIT ratio, 0.0066 / 0.184 = 0.0359, for a JIT device. The
Pixel 9 has no scene run at all, so its scene component is the S24+ estimate scaled by 1.05 to 1.10
without the JIT and 1.07 to 1.09 with it. Every estimated cell is marked `est.` in section 5.

## 3. Replay, binding and native record at the captured counts

### 3.1 Scaling assumption

The capture counts GPU method calls: 1,620 direct and 2,415 indirect. The synthetic frame has
1,425 commands and 1,455 method calls, so it makes 1.021 calls for each command. The model scales
every per-command or per-call cost by the call ratio, on the assumption that calls per command are
the same in the captured frame:

- Direct: 1,620 / 1,455 = 1.1134.
- Indirect: 2,415 / 1,455 = 1.6599.

The assumption is linear cost with no fixed part. The device medians have a small fixed part from
the process, so the scaled figures are a little high. The uncertainty is about 10 per cent, from
the run-to-run spread in the device records.

### 3.2 Replay

The measured `js` mode replays 1,425 commands against the mock with no native hook.

| Device | Runtime | Measured | Direct, x1.113 | Indirect, x1.660 |
| --- | --- | ---: | ---: | ---: |
| iPhone 17 | JSC no JIT | 0.479 ms | 0.533 ms | 0.795 ms |
| iPad Pro 2018 | JSC no JIT | 1.063 ms | 1.183 ms | 1.765 ms |
| Galaxy S24+ | JSC no JIT | 1.066 ms | 1.186 ms | 1.770 ms |
| Galaxy S24+ | JSC JIT | 0.536 ms | 0.597 ms | 0.890 ms |
| Pixel 9 | JSC no JIT | 1.157 ms | 1.288 ms | 1.921 ms |
| Pixel 9 | JSC JIT | 0.573 ms | 0.638 ms | 0.951 ms |

The table shows the point estimate. The component table uses a 10 per cent band around it.

### 3.3 Binding

The `nativeObjects` mode replays the same frame and calls one native host function per hooked GPU
method, reading the real descriptor fields. It does not execute the GPU work. The binding cost is
the mode's median minus the replay median at the same call count, 1,455 calls, scaled by the same
ratios. The replay part is then added from section 3.2, so it is counted once.

| Device | Runtime | Object mode | Replay | Binding at 1,455 | Direct | Indirect |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | JSC no JIT | 1.462 ms | 0.479 ms | 0.983 ms | 1.094 ms | 1.632 ms |
| iPad Pro 2018 | JSC no JIT | 5.051 ms | 1.063 ms | 3.988 ms | 4.440 ms | 6.619 ms |
| Galaxy S24+ | JSC no JIT | 6.404 ms | 1.066 ms | 5.338 ms | 5.943 ms | 8.860 ms |
| Galaxy S24+ | JSC JIT | 4.886 ms | 0.536 ms | 4.350 ms | 4.843 ms | 7.220 ms |
| Pixel 9 | JSC no JIT | 6.881 ms | 1.157 ms | 5.724 ms | 6.373 ms | 9.501 ms |
| Pixel 9 | JSC JIT | not measured | 0.573 ms | 4.65 ms, estimate | 5.18 ms | 7.72 ms |

The Pixel 9 JIT number is an estimate: the S24+ JIT object-to-replay ratio is 9.12, which puts its
object mode at about 5.23 ms and its binding at about 4.65 ms. The S24+ and Pixel records also have
p95 values; the Pixel 9 no-JIT p95 is wide, 10.983 ms object, which puts its indirect binding band
up to 16.1 ms. The component table uses that wide band.

The object shape is the candidate. The packed shape is slower on every device without a compiler
and is not modelled.

### 3.4 Native record and submit

The native record figures are counted once. Where a source defines record CPU to include the submit,
the model adds nothing; where the source gives record and submit separately, the model adds the
submit once. It uses one source for each device and never adds the submit twice.

The iPad source gives record and submit separately. The S24+ source's record CPU already includes
the submit.

**iPad 2018.** `h2-fps-native-gpu.md` gives a record CPU of 2.174 ms and a queue submit of 0.552 ms.
The earlier 2.348 ms per-call record includes the submit, so the model does not use it. The total
at 1,455 calls is 2.726 ms. Scaling gives 3.04 ms direct and 4.52 ms indirect. Pass begin on the
iPad costs 0.003 ms for the whole 5-pass frame, so 29 more passes add about 0.017 ms. The result is
3.05 ms direct and 4.54 ms indirect.

**Galaxy S24+.** The Android spike's bundle path gives a record CPU of 0.651 ms in the main frame
and 1.782 ms in the analysis run, at 1,455 calls and 5 passes. Both figures include the decode,
record and submit. Scaling gives 0.72 to 1.98 ms direct and 1.08 to 2.96 ms indirect. The measured
render-pass begin and end phase costs 0.030 to 0.053 ms a pass: 0.151 to 0.187 ms for 5 passes in
the cached run, and 0.265 ms for 5 passes in the bundle run. The 29 extra passes therefore add
0.87 to 1.54 ms (0.030 x 29 to 0.053 x 29). The descriptor-cache `ensurePass` phase, 0.035 to
0.042 ms, is not the pass begin and is not used. The result is 1.60 to 3.52 ms direct and 1.95 to
4.50 ms indirect. The 28 fullscreen passes are lighter than the synthetic scene passes, so the
pass band is conservative.

**iPhone 17 and Pixel 9.** Neither has a native Dawn run. The iPhone 17 uses the iPad 2018 band
scaled by 0.4 to 1.0, on the view that the newer phone is no slower and may be much faster. The
Pixel 9 uses the S24+ band scaled by 1.0 to 1.5 for its different Mali driver. Both are estimates:
1.22 to 3.05 ms direct and 1.82 to 4.54 ms indirect on the iPhone, and 1.60 to 5.28 / 1.95 to
6.75 ms on the Pixel.

The record figures include the packed decode. The all-Rust port would produce its draw list
natively, so this decode is a conservative allowance for the all-Rust row.

## 4. The Rust core update

`crates/null3d-render/tests/bench_creek.rs` builds the same Creek shape on the native Rust core
and times the core's frame: transform and batch updates, culling and draw-list recording. It runs
on the Apple M5 Max, one thread, with the engine's default view graph of 3 render passes. It does
not include water reflection, the 28 fullscreen post passes or GPU time.

| Run | Path | Total | Cull | Record | Draw list |
| --- | --- | ---: | ---: | ---: | ---: |
| slow | GPU-driven culling, indirect | 8.1 µs | 0.0 µs | 5.5 µs | 136 words, 3 bundles |
| fast | GPU-driven culling, indirect | 2.7 µs | 0.0 µs | 1.8 µs | 136 words, 3 bundles |
| slow | CPU culling, direct | 15.6 µs | 9.8 µs | 3.3 µs | 283 words, 14 draws |
| fast | CPU culling, direct | 6.0 µs | 3.9 µs | 1.2 µs | 283 words, 14 draws |

The table records one slow run and one fast run; repeats between them stayed inside the same
range, and the faster runs followed a warm clock. The model uses the slow run as the anchor so the
bound is conservative. The output above is the record this note rests on.

Scaling to Creek's captured frame:

- **Cull.** 9.8 µs culls 5,990 rows over 3 passes, or 17,970 row-passes. The captured frame has
  16,536 row-passes, so its cull is about 9.0 µs.
- **Direct record.** One measurement of 3 passes and 14 draws cannot identify a per-pass and a
  per-draw cost. Three splits fit the 3.3 µs equally well: 0.4 µs a pass and 0.13 µs a draw gives
  68 µs for Creek's 34 passes and 420 draws; 0.2 µs a pass and 0.193 µs a draw gives 88 µs; 0 a
  pass and 0.236 µs a draw gives 99 µs. The model uses 68 to 99 µs, from the pass-weighted split
  to the pure-draw end. This is a 30x extrapolation from 14 measured draws and is the main
  uncertainty in the direct core band.
- **Indirect record.** The frame executes 3 bundles in 5.5 µs at the slow anchor. Creek has 34
  passes, so linear scaling gives 5.5 x 34 / 3 = 62 µs. The fast run would give 23 µs; the model
  uses the slow anchor.
- **Core update.** Transform, batch and snapshot work is about 2.5 µs in both paths.

The desktop anchors are therefore:

- Direct: 9.0 (cull) + 68-99 (record) + 2.5 (update) = 0.080 to 0.111 ms.
- Indirect: 0 (GPU cull) + 62 (record) + 2.5 (update) = 0.065 ms.

A phone runs the same native code more slowly. The model applies a factor of 2 to 6 for a modern
phone and 3 to 8 for the iPad 2018. The products are:

- Modern phone: direct 0.080 x 2 to 0.111 x 6 = 0.16 to 0.67 ms; indirect 0.065 x 2 to 0.065 x 6 =
  0.13 to 0.39 ms.
- iPad 2018: direct 0.080 x 3 to 0.111 x 8 = 0.24 to 0.89 ms; indirect 0.065 x 3 to 0.065 x 8 =
  0.20 to 0.52 ms.

The phone factor is unmeasured. The draw extrapolation and the phone factor are the two
uncertainties in the all-Rust core band.

The indirect figure assumes the bundles are reused. A camera move that changes the visible set
forces a bundle rebuild, whose cost is the first-frame record cost, and is not in the steady
figure. The direct figure records every draw each frame.

The core benchmark does not apply the sketch's 27 per-frame scene API writes, and the H2 scene
component does include them. The omission is below 0.04 ms, because the whole Creek update phase
on the iPad is 0.042 ms, so the all-Rust totals are optimistic by less than that amount. The
sketch's particle, wind and stage logic is excluded from both totals.

## 5. The model

H2 = scene API + replay + binding + Rust core update + native record and submit.
All-Rust = Rust core update + native record and submit.

Each band has its own statistic:

- Scene: measured median to p95 on the iPad, plus the crossing allowance; estimates elsewhere.
- Replay: scaled median plus or minus 10 per cent.
- Binding: scaled median to scaled p95.
- Native record: a measured range where the device has one; a cross-device estimate on the iPhone
  and Pixel.
- Rust core: the slow run's measured work, split between cull and record, scaled by the phone
  factor.

The low total adds every low end and the high total adds every high end. The low total is a best
case and the high total a worst case. The totals are an envelope, not a confidence interval.

### 5.1 Components, milliseconds per frame

| Device | Scene + crossings | Replay D | Replay I | Binding D | Binding I | Core D | Core I | Record D | Record I |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | 0.045-0.055 est. | 0.480-0.587 | 0.716-0.875 | 1.094-1.275 | 1.632-1.900 | 0.16-0.67 est. | 0.13-0.39 est. | 1.22-3.05 est. | 1.82-4.54 est. |
| iPad Pro 2018 | 0.126-0.140 | 1.065-1.302 | 1.588-1.941 | 4.440-4.635 | 6.619-6.911 | 0.24-0.89 est. | 0.20-0.52 est. | 3.05 | 4.54 |
| S24+, JIT | 0.119-0.195 est. | 0.537-0.657 | 0.801-0.979 | 4.843-4.860 | 7.220-7.245 | 0.16-0.67 est. | 0.13-0.39 est. | 1.60-3.52 | 1.95-4.50 |
| S24+, no JIT | 0.154-0.170 est. | 1.068-1.306 | 1.593-1.947 | 5.943-6.115 | 8.860-9.116 | 0.16-0.67 est. | 0.13-0.39 est. | 1.60-3.52 | 1.95-4.50 |
| Pixel 9, JIT | 0.127-0.212 est. | 0.574-0.702 | 0.856-1.046 | 5.18-6.22 est. | 7.72-9.27 est. | 0.16-0.67 est. | 0.13-0.39 est. | 1.60-5.28 est. | 1.95-6.75 est. |
| Pixel 9, no JIT | 0.164-0.188 est. | 1.159-1.417 | 1.729-2.112 | 6.373-10.822 | 9.501-16.134 | 0.16-0.67 est. | 0.13-0.39 est. | 1.60-5.28 est. | 1.95-6.75 est. |

`D` is direct and `I` is indirect. The record column is the native record and submit, with no
separate submit added.

### 5.2 Totals, milliseconds per frame

| Device | H2 direct | H2 indirect | All-Rust direct | All-Rust indirect |
| --- | ---: | ---: | ---: | ---: |
| iPhone 17 | 3.00-5.64 | 4.34-7.76 | 1.38-3.72 | 1.95-4.93 |
| iPad Pro 2018 | 8.92-10.02 | 13.07-14.05 | 3.29-3.94 | 4.74-5.06 |
| S24+, JIT | 7.26-9.90 | 10.22-13.31 | 1.76-4.19 | 2.08-4.89 |
| S24+, no JIT | 8.93-11.78 | 12.69-16.12 | 1.76-4.19 | 2.08-4.89 |
| Pixel 9, JIT | 7.64-13.08 | 10.78-17.67 | 1.76-5.95 | 2.08-7.14 |
| Pixel 9, no JIT | 9.46-18.38 | 13.47-25.57 | 1.76-5.95 | 2.08-7.14 |

## 6. Reading the totals

- **The JavaScript replay and binding are the largest H2 terms.** They are 1.6 to 18.2 ms of the
  H2 total, depending on device, path and JIT. The scene API and the Rust core together are at most
  1.1 ms on every device.
- **The all-Rust port removes the scene, replay and binding, not the core.** The difference between
  the H2 and all-Rust totals is the scene component plus the replay and binding: 1.6 to 18.4 ms
  across the rows. The core appears in both rows.
- **The native record is the largest all-Rust term.** Its band is 1.22 to 6.75 ms. It comes from a
  synthetic 5-pass frame, scaled by call count and by a pass-begin band, with cross-device
  estimates on the iPhone and Pixel.
- **The CPU totals do not answer the frame-rate question.** They exclude GPU time, presentation
  and frame pacing. The GPU note and the final answer own the frame-rate result. This note reports
  CPU cost only.

The H2 total is an upper bound in one sense: a real binding may fuse the descriptor read and the
Dawn call, so the object binding and the native record may not add fully. It is a lower bound in
another: upload data copy, allocation, frame pacing and queue wait are outside it.

## 7. What is excluded

- GPU time: the cull dispatch, rasterisation, all 34 passes and presentation.
- The sketch's per-frame logic: wind field, 12 particle systems, stage easing and sound.
- Upload copies: the captured direct frame writes 593,600 bytes and the indirect frame 79,116.
- Allocations, garbage collection, bundle load and setup cost.
- The queue wait. The CPU totals are the pipelined CPU cost, not the serialized time.
- The zero-copy core memory bridge. Its per-call growth check is inside the scene harness's stub
  call, not in the native crossing allowance.
- The final display image and the readback, except as inputs from the Dawn notes.

## 8. Sources

| Figure | Source |
| --- | --- |
| Creek shape, row counts, per-frame writes | `h2-creek-profile.md`, `h2-creek-capture.md` |
| Scene, Node JIT and jitless, Creek shape | `scene/results-creek-node.json`, this branch |
| Scene, iPad 2018, Creek shape | `ios/artifacts/ipadpro2018-device-creek-2026-12-03.json`, this branch |
| Scene, 1,000 objects, iPhone and S24+ | `runner/results-final-bundles-iphone17-scene.json`, `android/results/s24plus-scene*.json` |
| Replay and binding, iPhone 17 and Pixel 9 | `runner/results-final-bundles-iphone17.json`, `runner/results-final-bundles-pixel9.json` |
| Replay and binding, iPad 2018 | `ios/artifacts/ipadpro2018-device-binding-2026-12-02.json`, `notes/h2-ios-v2.md` |
| Replay and binding, S24+ | `notes/h2-android-v2.md`, `android/results/s24plus-v2-SUMMARY.md` |
| Native record and submit, iPad 2018 | `notes/h2-fps-native-gpu.md` (fps-native 6357437a4) |
| Native record and submit, S24+ | `notes/h2-dawn-android-spike.md` |
| Rust core | `crates/null3d-render/tests/bench_creek.rs`, this branch, output in section 4 |
| Per-crossing cost | `runner/results-final-bundles-*.json`, `runner/results-binding-jit.json`, `results-binding.json`, `notes/h2-runner.md`; zero-copy note |

The Pixel 9 scene and JIT binding cells have no measured source. They are marked `est.` and their
basis is in sections 2 and 3.3.

## 9. Reproducing

```bash
bun bench/native-h2/tools/build-scene.ts
SCENE_SHAPE=creek bun bench/native-h2/scene/run-node.ts
cargo test -p null3d-render --release --test bench_creek -- --ignored --nocapture --test-threads=1
```

For the iPad, build the IPA and run the scene in Creek mode:

```bash
cd bench/native-h2/ios
bash scripts/build-ipa.sh
H2_DEVICE_UDID=<ipad udid> H2_DEVICE_SKIP_BUILD=1 bash scripts/run-device.sh scene-creek
```

The iPad run needs the device unlocked and trusts this computer. It installs a separate app, so a
pinned app on the same device is not changed.

## 10. Limits

- The scene is TypeScript plus a JavaScript core stub, not the Rust core. The 47 native crossings
  are added as an allowance, not measured on the device.
- Only the iPad scene is measured at the Creek shape. The iPhone, S24+ and Pixel scene cells are
  estimates, and the Pixel has no scene run.
- The particle systems are static meshes and the custom uniforms are standard material values.
- The replay and binding run a synthetic command trace, not a captured Creek draw list. The linear
  scaling from 1,425 to 1,620 and 2,415 calls is an assumption.
- The native record figures come from a synthetic 5-pass frame. The scale to 34 passes, the
  pass-begin band and the iPhone and Pixel cross-device estimates are assumptions.
- The Rust core runs on a desktop. The phone factor and the 14-to-420 draw extrapolation are
  unmeasured.
- The sums assume one thread. If the sketch update and the render submission overlap on the
  engine's workers, the effective CPU is lower and the sums are a worst case.
- The model assumes the High preset is pinned and the frame-budget governor does not lower it.
- The totals are CPU model bands, not a measured frame and not a frame-rate answer. They exclude
  GPU time, the queue wait and presentation.
