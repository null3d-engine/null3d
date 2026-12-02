# H2 and all-Rust CPU model at Creek's captured frame

This note builds the measured CPU model for two ports of the engine at Creek's real frame shape.
It adds a Creek-shaped workload to the scene harness, scales the replay and binding figures to the
captured call counts, and adds a native Rust core benchmark. It gives a component table and a total
for each target device.

**Every total is a model, not a measured frame.** The scene figures are TypeScript plus a
JavaScript core stub. The replay and binding figures are a JavaScript trace against a mock GPU. The
native record figures come from the Dawn spikes. The Rust core figure comes from a desktop run and
is scaled to a phone by an unmeasured factor. GPU time is outside every figure.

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
  binding stay in JavaScriptCore. The CPU cost is the scene API, the replay, the binding and the
  native record and submit.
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

Three separate Node processes gave 0.0066 to 0.0070 ms with the JIT and 0.0197 to 0.0203 ms
without it. An earlier run gave 0.0093 and 0.0283 ms, so the process-to-process spread is up to
about 40 per cent. The iPad figure is one device session with 540 samples; a prior session gave
0.0700 ms.

For comparison, the moving stress at 1,000 objects and 4,096 rows costs 0.184 ms with the JIT,
1.675 ms without it on Node, and 5.521 ms on the iPad. Creek's scene layer is 1.2 to 3.6 per cent
of that stress because no row and no object setter runs.

These figures include a JavaScript stub call in place of every native core call. The real H2 scene
adds the cost of 47 native crossings. The replay hook gives a per-call figure per device: 347 ns on
the iPhone 17, 1,342 ns on the iPad 2018, 774 ns on the S24+ without the JIT and 517 ns with it, and
850 ns on the Pixel 9 without the JIT. Forty-seven crossings therefore add 0.016, 0.063, 0.036,
0.024 and 0.040 ms. This allowance is an upper bound, because the measured scene figure already
holds a light JavaScript call in its place. The H2 table adds it to the measured scene component.

The other devices have no Creek scene run. Their scene component is the measured 1,000-object
figure scaled by the iPad's Creek-to-stress ratio, 0.0680 / 5.521 = 0.0123, or by the Node JIT
ratio, 0.0066 / 0.184 = 0.0359, for a JIT device. The result is an estimate, labelled in the table.

## 3. Replay, binding and native record at the captured counts

### 3.1 Scaling assumption

The captured frame counts GPU method calls: 1,620 direct and 2,415 indirect. The replay walks
draw-list commands. The synthetic frame has 1,425 commands and 1,455 method calls, so one command
makes 1.021 calls. The model scales every per-command or per-call cost by the call ratio divided by
1.021:

- Direct: 1,620 / 1,455 = 1.1134.
- Indirect: 2,415 / 1,455 = 1.6599.

The assumption is linear cost with no fixed part. The replay and binding medians have a small fixed
part from the process, so the scaled figures are a little high. The uncertainty is about 10 per
cent, from the run-to-run spread in the device records.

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

These figures are the native Dawn command record, not JavaScript. The iPad 2018 device run records
1,455 calls, 614 draws, 5 render passes and 15 uploads in 1.920 ms, and submits in 0.551 ms. Scaling
by call count gives 2.751 ms direct and 4.102 ms indirect, plus a pass allowance. Pass begin on the
iPad is 0.003 ms for 5 passes, so 29 more passes add less than 0.06 ms.

The S24+ runs the same frame on Vulkan. The bundle path records in 0.65 to 1.78 ms and submits in
0.26 to 0.34 ms. Scaling gives 0.91 to 2.12 ms at 1,455 calls, 1.01 to 2.36 ms direct and 1.51 to
3.52 ms indirect. The pass cache costs 0.035 to 0.042 ms for 5 passes, about 0.008 ms a pass, so 34
passes add about 0.23 ms. The resulting band is 1.24 to 2.59 ms direct and 1.74 to 3.75 ms indirect
at the point estimate, widened by 20 per cent in the table for thermal variation.

The iPhone 17 and Pixel 9 have no real Dawn run. The iPhone 17 has no run because the BrowserStack
attempt did not launch the app; the note uses the iPad 2018 record scaled down by 0.4 to 1.0, on
the view that the newer phone is no slower and may be much faster. The Pixel 9 uses the S24+ band
scaled by 1.0 to 1.5 for its different Mali driver. Both are estimates.

## 4. The Rust core update

`crates/null3d-render/tests/bench_creek.rs` builds the same Creek shape on the native Rust core
and times the core's frame: transform and batch updates, culling and draw-list recording. It runs
on the Apple M5 Max, one thread, with the engine's default view graph of 3 render passes. It does
not include water reflection, the 28 fullscreen post passes or GPU time.

| Path | Total, across runs | Cull | Record | Draw list |
| --- | ---: | ---: | ---: | ---: |
| GPU-driven culling, indirect | 2.7-8.1 µs | 0.0 µs | 1.8-5.5 µs | 136 words, 3 bundles |
| CPU culling, direct | 6.0-15.6 µs | 3.9-9.8 µs | 1.2-3.3 µs | 283 words, 14 draws |

Six runs of the benchmark spread this far; the faster runs followed a warm clock. The model uses
the slow end as the anchor so the bound is conservative.

Scaling to Creek's captured frame:

- **Cull.** 9.8 µs culls 5,990 rows over 3 passes, or 17,970 row-passes. The captured frame has
  16,536 row-passes, so its cull is about 9.0 µs.
- **Record.** 3.3 µs records 3 passes and 14 draws. A split of 0.4 µs a pass and 0.13 µs a draw
  puts Creek's 34 passes and 420 direct draws at about 70 µs.
- **Indirect.** The frame executes 3 bundles in 5.5 µs at the slow end. Creek's six scene passes
  and 28 post passes scale this to about 34 µs.
- **Core update.** Transform, batch and snapshot work is about 2.5 µs in both paths.

The desktop anchor is therefore 0.055 to 0.085 ms direct and 0.020 to 0.040 ms indirect. A phone
runs the same native code more slowly. The model applies a factor of 2 to 6 for a modern phone and
3 to 8 for the iPad 2018. That factor is unmeasured, and it is the largest uncertainty in the
all-Rust row. The resulting core band is 0.11 to 0.50 ms direct and 0.04 to 0.25 ms indirect on a
modern phone, and 0.17 to 0.64 ms direct and 0.06 to 0.28 ms indirect on the iPad.

The indirect figure assumes the bundles are reused. A camera move that changes the visible set
forces a bundle rebuild, whose cost is the first-frame record cost, and is not in the steady
figure. The direct figure records every draw each frame.

## 5. The model

H2 = scene API + replay + binding + native record and submit.
All-Rust = Rust core update + native record and submit.

The bands are a conservative envelope: the low total adds every component's low end and the high
total adds every high end. They are not a 95 per cent interval.

### 5.1 Components, milliseconds per frame

| Device | Scene + crossings | Replay direct | Replay indirect | Binding direct | Binding indirect | Native record direct | Native record indirect |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | 0.045-0.055 | 0.480-0.587 | 0.716-0.875 | 1.094-1.275 | 1.632-1.900 | 1.10-2.81 | 1.64-4.16 |
| iPad Pro 2018 | 0.126-0.140 | 1.065-1.302 | 1.588-1.941 | 4.440-4.635 | 6.619-6.911 | 2.48-3.09 | 3.69-4.58 |
| S24+, JIT | 0.119-0.195 | 0.537-0.657 | 0.801-0.979 | 4.843-4.860 | 7.220-7.245 | 1.00-3.10 | 1.40-4.50 |
| S24+, no JIT | 0.154-0.170 | 1.068-1.306 | 1.593-1.947 | 5.943-6.115 | 8.860-9.116 | 1.00-3.10 | 1.40-4.50 |
| Pixel 9, JIT | 0.127-0.212 | 0.574-0.702 | 0.856-1.046 | 5.18-6.22 | 7.72-9.27 | 1.24-3.89 | 1.74-5.63 |
| Pixel 9, no JIT | 0.164-0.188 | 1.159-1.417 | 1.729-2.112 | 6.373-10.822 | 9.501-16.134 | 1.24-3.89 | 1.74-5.63 |

| Device | Rust core direct | Rust core indirect |
| --- | ---: | ---: |
| iPhone 17 | 0.11-0.50 | 0.04-0.25 |
| iPad Pro 2018 | 0.17-0.64 | 0.06-0.28 |
| S24+, JIT | 0.11-0.50 | 0.04-0.25 |
| S24+, no JIT | 0.11-0.50 | 0.04-0.25 |
| Pixel 9, JIT | 0.11-0.50 | 0.04-0.25 |
| Pixel 9, no JIT | 0.11-0.50 | 0.04-0.25 |

### 5.2 Totals, milliseconds per frame

| Device | H2 direct | H2 indirect | All-Rust direct | All-Rust indirect |
| --- | ---: | ---: | ---: | ---: |
| iPhone 17 | 2.72-4.73 | 4.03-6.99 | 1.21-3.31 | 1.68-4.41 |
| iPad Pro 2018 | 8.11-9.17 | 12.02-13.57 | 2.65-3.73 | 3.75-4.86 |
| S24+, JIT | 6.50-8.81 | 9.54-12.92 | 1.11-3.60 | 1.44-4.75 |
| S24+, no JIT | 8.16-10.69 | 12.01-15.73 | 1.11-3.60 | 1.44-4.75 |
| Pixel 9, JIT | 7.12-11.02 | 10.44-16.16 | 1.35-4.39 | 1.78-5.88 |
| Pixel 9, no JIT | 8.94-16.32 | 13.13-24.06 | 1.35-4.39 | 1.78-5.88 |

## 6. Reading the totals

- **The JavaScript paths and the native record decide the H2 result.** The replay and binding are
  40 to 85 per cent of H2, and the native record is most of the rest. The Creek scene API is under
  0.22 ms everywhere and the Rust core is under 0.65 ms everywhere.
- **The iPhone 17 fits the direct path at the low end and misses the indirect path.** H2 direct is
  2.7 to 4.7 ms against a 4 ms budget. All-Rust direct is 1.2 to 3.3 ms and is the only row that
  fits with headroom. The indirect rows exceed 4 ms even for all-Rust at the high end, because the
  native record bound is the iPad 2018 figure.
- **The S24+ fits 8 ms only for all-Rust in every band.** H2 with the JIT reaches 6.5 to 8.8 ms
  direct, so it fits only at the low end. Without the JIT it misses. All-Rust is 1.1 to 4.8 ms.
- **The older and slower devices do not fit H2 at Creek's call counts.** The iPad 2018 and Pixel 9
  no-JIT H2 bands start above 8 ms. All-Rust fits them at 60 fps (16.7 ms) and mostly at 120 fps.
- **The native record is the all-Rust risk.** Its band is 1.0 to 5.6 ms and comes from a synthetic
  five-pass frame, scaled by call count and pass count. A real Creek record with 34 passes and the
  captured upload mix is the missing measurement.

The H2 total is an upper bound in one sense: a real binding may fuse the descriptor read and the
Dawn call, so the object binding and the native record may not add fully. It is a lower bound in
another: upload data copy, allocation and frame pacing are outside it.

## 7. What is excluded

- GPU time: the cull dispatch, rasterisation, all 34 passes and presentation.
- The sketch's per-frame logic: wind field, 12 particle systems, stage easing and sound.
- Upload copies: the captured direct frame writes 593,600 bytes and the indirect frame 79,116.
- Allocations, garbage collection, bundle load and setup cost.
- The zero-copy core memory bridge. Its per-call growth check is inside the scene harness's stub
  call, not in the native crossing allowance.
- The final display image and the readback, except as inputs from the Dawn notes.

## 8. Sources

| Figure | Source |
| --- | --- |
| Creek shape, row counts, per-frame writes | `h2-creek-profile.md`, `h2-creek-capture.md` |
| Scene, Node JIT and jitless, Creek shape | `scene/results-creek-node.json`, this branch |
| Scene, iPad 2018, Creek shape | `ios/artifacts/ipadpro2018-device-creek-2026-12-03.json`, this branch |
| Scene, 1,000 objects, device | `runner/results-final-bundles-iphone17-scene.json`, `ios/artifacts/ipadpro2018-device-scene-2026-12-02.json`, `android/results/s24plus-scene*.json` |
| Replay and binding, iPhone 17 and Pixel 9 | `runner/results-final-bundles-iphone17.json`, `runner/results-final-bundles-pixel9.json` |
| Replay and binding, iPad 2018 | `ios/artifacts/ipadpro2018-device-binding-2026-12-02.json`, `notes/h2-ios-v2.md` |
| Replay and binding, S24+ | `notes/h2-android-v2.md`, `android/results/s24plus-v2-SUMMARY.md` |
| Native record and submit, iPad 2018 | `notes/h2-dawn-ios-spike.md` |
| Native record and submit, S24+ | `notes/h2-dawn-android-spike.md` |
| Rust core | `crates/null3d-render/tests/bench_creek.rs`, this branch |
| Per-crossing cost | replay hook deltas in the device records; zero-copy note |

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
- The particle systems are static meshes and the custom uniforms are standard material values.
- The replay and binding run a synthetic command trace, not a captured Creek draw list. The linear
  scaling from 1,425 to 1,620 and 2,415 calls is an assumption.
- The native record figures come from a synthetic five-pass frame. The scale to 34 passes and the
  captured uploads is an estimate.
- The Rust core runs on a desktop. The phone factor is unmeasured.
- The iPhone 17 and Pixel 9 native record figures are estimates. The iPhone 17 real Dawn run is
  still missing.
- The totals are model bands, not a measured frame. Test them with an integrated frame on a phone
  under controlled thermal state.
