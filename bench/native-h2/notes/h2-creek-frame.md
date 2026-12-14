# One recorded Creek frame, drawn by Dawn in an Android app

An Android app replays a recorded Creek frame on Dawn and Vulkan, and draws the whole picture. The
record is all of the page's loading plus one frame, at the Low preset. On the
Android emulator the picture passes against Chrome's on both GPUs that the emulator can use. No real
phone has run it. The run on the software GPU changes nothing. The run on the computer's GPU needs one
changed shader, because of a fault in that emulator's driver.

This shows that Dawn can draw a real frame from a list of calls. It says nothing about the live
engine, the native core, JavaScriptCore or a phone's driver. The emulator's first GPU is also the GPU
that made the reference.

## The test

| Item | Value |
| --- | --- |
| Page | `examples/index.html?demo=creek&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off` |
| Engine | The pages and the core of `ff87d6440`, core SHA-256 `52528e20…2fde3` |
| Frame | Creek at the Low preset, held at 1 second, 960 x 540, pixel ratio 1 |
| Browser | Chrome 158.0.8127.109 |
| Dawn | `binaries-158.1.0`, commit `1716e88c` |
| Draw path | Indirect: 636 indirect draws and 375 others |
| Calls, loading plus one frame | 1,011 draws, 4 dispatches, 204 render passes, 1 compute pass, 3 submits |

The frame is the page's first and only one. It makes every GPU object, uploads the whole scene, draws
the shadow map and the environment, and then draws the scene. Most of its 204 passes belong to that
setup. The capture in `h2-creek-capture.md` is a later frame at High, so the two counts differ.

A picture passes when all of these hold:

- at most 0.1% of its pixels are past a color threshold of 0.1, and the mean difference of each
  channel is at most 1 level of 255, as in the repository's image tests;
- in each tile of 32 x 32 pixels, at most 1% of pixels are past that threshold, and the mean is at
  most 1 level;
- neither picture is blank.

The tile rule is needed. The frame one step later passes the first rule, with 0.079% of pixels past
the threshold. The tile rule refuses it, with 39 tiles past their limits.

## Results

| Replay | Calls changed | Reference | Pixels past the threshold | Mean | Largest difference | Verdict |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Emulator, SwiftShader, earlier record | None | Chrome, SwiftShader | 0.000% | 0.13 | 37 | Passes |
| Emulator, the computer's GPU | 1 shader | Chrome, the same GPU | 0.000% | 0.005 | 22 | Passes only when one changed shader is allowed |
| Mac program, Dawn on Metal | None | Chrome, the same GPU | 0.000% | 0.005 | 22 | Passes |

Each run has no validation error, and each call was made as often as the record has it. Two loads of
the page in Chrome differ from each other as much as the second and third rows do.

The SwiftShader run used an earlier record. Its core came from another commit than its reference's
core, and the app did not yet write the engine build. That run has not been repeated. For the other two
rows, one build made the record and the reference, and both name it.

The pictures and the app's log lines of the first two rows are in `creek-frame/results/`. The emulator's screen
shows the same picture as the saved file, without Android's message on full-screen apps.

## Where the reference comes from

The reference is a screenshot of the page in Chrome, with no recorder (`web/reference.mjs`). It is not
a replay, and the app holds no copy of it. On SwiftShader, the page with no recorder and Chrome's
replay of the record give the same bytes. So the record misses nothing that the picture needs.

Both the recorded page and the reference page see the same limited GPU. These pictures were each
compared with the reference, with one change at a time:

| Picture | Pixels that differ | Verdict |
| --- | ---: | --- |
| The page's screen while it is recorded | 0.230% | Passes |
| A second load of the page | 0.201% | Passes |
| The page with the computer's whole GPU | 0.256% | Passes |
| The page's own read-back of the held frame | 7.415% | Refused, 2 tiles with a mean of 1.09 |

So the recorder and the limited GPU do not cause the last difference. The read-back is another draw,
made after the page builds its GPU objects again. Two read-backs agree with each other. Why that second
draw differs from the first is not known. The record holds the frame on the screen, so the screen is
the reference.

## The changed shader

The emulator passes Vulkan calls to MoltenVK when it uses a Mac's GPU. MoltenVK turns the culling
shader (`cull`) into Metal code that does not compile. A function that only loads the workgroup
variable `piece_tally` does not receive it:

```text
error: use of undeclared identifier '_10'
    uint _1606 = atomic_load_explicit((threadgroup atomic_uint*)&_10, memory_order_relaxed);
```

Dawn then loses the device, so this emulator GPU draws nothing from the unchanged record. The app
replaces that one `atomicLoad` with an `atomicAdd` of zero, which reads the same value.

- **The picture does not depend on it.** On macOS, the record with a fixed order gives the same
  bytes with the change and without it.
- **It stays off on phones.** The app makes the change only when the GPU's vendor is `apple`. On
  SwiftShader it made none.
- **The result says so.** It holds the number of changed shaders and their names. The device runner
  allows none unless an option gives a number. By the plan's rule, this run alone does not pass A0.

## What "ok" meant on SwiftShader

An earlier form of the app wrote `"ok": true` when there was no validation error and the counts were
equal. It did not cover the picture. The log showed 0.542% of pixels more than 16 levels away, because
the app compared SwiftShader's picture with one from the computer's GPU. Against Chrome on SwiftShader, that
share is 0.002%.

The app no longer judges anything. It writes the number of validation errors, whether the counts are
equal, the changed shaders, the engine build and the hash of the picture. The device runner judges
errors, counts, picture and changed shaders apart, and a run needs all four.

## The record and its pinned copy

The acceptance record is `low`. The culling shader appends each visible instance to a list with an
atomic counter, and the GPU picks the order. Where two surfaces have the same depth, the order decides
which one shows. So two correct replays differ in about 0.25% of pixels.

`low-pinned` is a copy that fixes this order (`web/pin.mjs`). It takes the four lists of one Chrome run
and copies them over the shader's lists after the culling pass. It adds 4 buffers, 4 uploads and 4
copies, and its counts include them. The app compares them, and they are equal. It overwrites what the
GPU's culling wrote, so a replay with broken culling still passes by it. It is marked as a diagnostic,
and the runner never counts it:

| Replay of `low-pinned` | Difference from Chrome's replay |
| --- | --- |
| Chrome again | None, byte for byte |
| Mac program | None, byte for byte |
| Emulator, the computer's GPU, earlier record | 0.001% of pixels, by 1 level |

So the order explains the whole difference between Chrome and the program on macOS.

## What the record needs

`web/needs.mjs` writes this list into the record. The app checks each feature and limit by name before
the first call, logs each one, and stops when one is missing.

| Need | Value |
| --- | --- |
| Features | `core-features-and-limits`, `rg11b10ufloat-renderable`, `texture-compression-astc`, `texture-compression-etc2` |
| Storage binding | 134,217,728 bytes, as the page asks |
| Buffer | 268,435,456 bytes, as the page asks |
| Uniform binding | 16,384 bytes |
| 2D texture | 2,048 pixels, 16 layers |
| 3D texture | 1 pixel |
| Formats | `astc-4x4-unorm` (22 textures), `rgba8unorm` (18), `rgba16float` (17), `etc2-rgb8unorm-srgb` (12), `etc2-rgba8unorm-srgb` (8), `rgb9e5ufloat` (6), `rgba32float` (4), `depth32float` (3), `r32float` (3), `rg11b10ufloat` (2), `depth16unorm`, `rgba8unorm-srgb`, `r32uint` |

The page that is recorded sees a limited GPU: only these features, WebGPU's default sizes, and
`rgba8unorm` as the canvas format. The engine then makes choices that both phones should run. The list
has not been checked on a phone. The page for the reference sees the same limited GPU.

Nothing is converted or dropped when the app loads a record. An unknown call, field, word or limit
stops the replay. The recorder does change the form of three things:

- A mapped write keeps only the bytes that a later copy reads.
- A pipeline that the page makes in the background is made at the call.
- Calls on a second GPU device, which the engine uses to test the browser, are left out.

The recorder can also store a decoded image as plain texels. This page copies no image to a texture, so
the record has none.

## The checks of the review

| # | Answer |
| --- | --- |
| 1 | The reference is a page with no recorder. On SwiftShader it equals Chrome's replay byte for byte |
| 2 | 29 color textures that passes draw to start magenta, and the picture still passes. The depth textures and those that live only within a pass are not filled. With no draws the picture is blank. No upload has the size of the canvas. The largest is a compressed scene texture of 2,048 x 2,048 |
| 3 | The record starts when the page makes its device, so it restores no earlier result |
| 4 | The counts by call are equal in the record and the replay. The recorder's own total before packing is not kept. The player has no skip, clamp or fallback. It adds `CopySrc` to textures only in the pass-by-pass mode. Its one repair is above |
| 5 | There are no stand-ins. A broken shader gives 4 validation errors, and the run fails |
| 6 | Each count rises after the call to Dawn returns. One call fewer makes the run fail |
| 7 | Dawn's events are processed until the picture arrives, before the errors are read. Validation is on. One invalid call gives 1 error |
| 8 | The picture has about 81,000 colors, and a blank one is refused |
| 9 | The repository's limits are unchanged, and the tile limits are added. The check refuses black, black with black, swapped red and blue, a shift of one pixel and the next step. For a missing object, see below |
| 10 | The comparison does not flip, resize, mask or correct. It leaves alpha out, because the canvas is opaque |
| 11 | The picture is read from the canvas texture, which the last pass draws to. The emulator's screen shows the same picture |
| 12 | The app deletes its old files first, and its package holds no reference. A main camera that is 3% wider is refused, and so is the next step of the page |
| 13 | The log comes from the Android process. On the computer's GPU it names Vulkan (backend 6) and the Apple M5 Max. The SwiftShader log has lost its first lines, with the GPU's name and the list of needs, because Android's log was full. `run-android.sh` now makes the log larger, and that run has not been repeated |
| 14 | The preset is Low at 960 x 540. Triangles are not counted, because the GPU writes the counts of the indirect draws |
| 15 | The list of needs is above. Nothing is converted on load |
| 16 | The limits of the claim are at the top of this note |
| 17 | The commands are below. A new recording has the same uploads and the same shaders. Their order can differ, so the hash of its calls differs |

`web/prove.mjs` runs the cases of rows 2, 5 to 9 and 12 on the program on macOS, and judges errors, counts
and picture apart. All 19 checks give the right answer. `web/broken.mjs` writes the broken records for
another device. No broken record has run on Android.

## A missing object

`web/smallest-draw.mjs` removes each of the 1,011 draws in turn and judges each picture. Its result is
not in this note yet, so the size of the smallest missing object that the check refuses is not known.

## Sizes

| File | Bytes |
| --- | ---: |
| App package with `low` alone | 103,923,245 |
| `libwebgpu_dawn.so` | 15,818,592 |
| `libc++_shared.so` | 1,253,544 |
| `libcreekframe.so`, the player | 383,088 |
| `low`: calls | 9,306,332 |
| `low`: uploads | 67,802,268 |

The package is a debug build for 64-bit ARM. Its records are stored without compression, and it holds
each list of calls twice, the second time in the order that the pass-by-pass mode needs.

| File of `low` | SHA-256 |
| --- | --- |
| `trace.jsonl` | `3c1a6d8df9b423f5893ff79768adcb960088f837fede6868e32874f381723afe` |
| `blobs.bin` | `306cd3defbf0d094660547dbf624ab5e388b5655bd5913b24d2fa5539cd80cec` |
| `reference.png` | `4fd59e6023b486f201193981ce451ec484cb0175320694d6ef08e39779c9715c` |

## What a phone run needs

- **Pixel 9 reference.** A picture from Chrome on a Pixel 9, on WebGPU, with the same page, limited GPU
  and engine build. None exists. Without it the runner rejects the picture as not judged.
- **Galaxy S24 limits.** Chrome has no WebGPU there. `web/limits.mjs` sets each tile's limits from the
  difference between the emulator's and the Pixel 9's pictures, with half as much again. It has only
  been tried on two pictures from this computer's GPU. Write the file before the S24 run, and run the
  controls with it.
- **The picture file.** The runner asks Appium to copy it out of the phone. Neither a cloud phone nor a
  local Appium server has tried it. The judge of the file works on the emulator's files.

## Run it again

```sh
bun tools/build-wasm.ts --pages-only && bun tools/shaders.ts
NULL3D_HTTPS=0 NULL3D_PORT=5193 bun run dev

cd bench/native-h2/creek-frame
R=../../../target/native-h2/creek-frame
node web/record.mjs
node web/reference.mjs --out $R/low/reference.png
node web/reference.mjs --hold 1.0166667 --out $R/low/reference-later.png
node web/reference.mjs --software --out $R/low/reference-software.png
node web/pin.mjs
scripts/build-host.sh && node web/prove.mjs && node web/smallest-draw.mjs
scripts/build-android.sh
REFERENCE=$R/low/reference.png CHANGES=1 SERIAL=emulator-5580 scripts/run-android.sh $R/out-emulator
```

Start the emulator with `-gpu host` for the computer's GPU, or `-gpu swiftshader_indirect` for
SwiftShader. A SwiftShader run takes about 3 minutes. Give it `reference-software.png` as the
reference, `WAIT=900`, and no `CHANGES`. `smallest-draw.mjs` takes about 50 minutes.
