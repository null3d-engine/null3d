# One recorded Creek frame, drawn by Dawn in an Android app

An Android app replays a recorded Creek frame on Dawn and Vulkan, and draws the whole picture. On the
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
| Engine | The pages of `efe05b351` |
| Frame | Creek at the Low preset, held at 1 second, 960 x 540, pixel ratio 1 |
| Browser | Chrome 158.0.8127.109 |
| Dawn | `binaries-158.1.0`, commit `1716e88c` |
| Draw path | Indirect: 636 indirect draws and 375 others |
| Frame's calls | 1,011 draws, 4 dispatches, 204 render passes, 1 compute pass, 3 submits |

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
| Emulator, SwiftShader | None | Chrome, SwiftShader | 0.000% | 0.13 | 37 | Passes |
| Emulator, the computer's GPU | 1 shader | Chrome, the same GPU | 0.000% | 0.005 | 22 | Passes, as a repaired run |
| Mac program, Dawn on Metal | None | Chrome, the same GPU | 0.000% | 0.005 | 22 | Passes |

Each run has no validation error, and each call was made as often as the record has it. Two loads of
the page in Chrome differ from each other as much as the second and third rows do.

The pictures and the app's log lines of the first two rows are in `creek-frame/results/`. The emulator's screen
shows the same picture as the saved file, without Android's message on full-screen apps.

## Where the reference comes from

The reference is a screenshot of the page in Chrome, with no recorder (`web/reference.mjs`). It is not
a replay, and the app holds no copy of it. On SwiftShader, the page with no recorder and Chrome's
replay of the record give the same bytes. So the record misses nothing that the picture needs.

The page also reads its held frame back by itself. That picture is another draw, made after the page
builds its GPU objects again. It differs from the page's own screen in 7.4% of pixels, by 35 levels at
most, and two tiles on the statue have a mean of 1.09. The same difference appears when a replay
submits each pass by itself. The cause is not known. The record holds the frame on the screen, so the
screen is the reference.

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

- **The picture does not depend on it.** On the Mac, the record with a fixed order gives the same
  bytes with the change and without it.
- **It stays off on phones.** The app makes the change only when the GPU's vendor is `apple`. On
  SwiftShader it made none.
- **The result says so.** The replay is `repaired`, not `clean`, and the result names the shader. The
  device runner does not count a repaired run. By the plan's rule, this run alone does not pass A0.

## What "ok" meant on SwiftShader

An earlier form of the app wrote `"ok": true` when there was no validation error and the counts were
equal. It did not cover the picture. The log showed 0.542% of pixels more than 16 levels away, because
the app compared SwiftShader's picture with one from the Mac's GPU. Against Chrome on SwiftShader, that
share is 0.002%.

The app no longer judges its picture. It writes `clean`, `repaired` or `failed` for the calls, and the
hash of the picture. `web/compare.mjs` judges the saved file.

## The record and its pinned copy

The acceptance record is `low`. The culling shader appends each visible instance to a list with an
atomic counter, and the GPU picks the order. Where two surfaces have the same depth, the order decides
which one shows. So two correct replays differ in about 0.25% of pixels.

`low-pinned` is a copy that fixes this order (`web/pin.mjs`). It takes the four lists of one Chrome run
and copies them over the shader's lists after the culling pass. It adds 4 buffers, 4 uploads and 4
copies, and its counts include them. The app compares them, and they are equal. It is a diagnostic, not
the acceptance record:

| Replay of `low-pinned` | Difference from Chrome's replay |
| --- | --- |
| Chrome again | None, byte for byte |
| Mac program | None, byte for byte |
| Emulator, the computer's GPU | 0.001% of pixels, by 1 level |

So the order explains the whole difference between Chrome and the Mac program.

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
`rgba8unorm` as the canvas format. The engine then makes choices that both phones can run. The page for
the reference sees the Mac's whole GPU.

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
| 12 | The app deletes its old files first, and its package holds no reference. A changed camera was not tried. The next step of the page is refused |
| 13 | The log comes from the Android process. On the computer's GPU it names Vulkan (backend 6) and the Apple M5 Max. The SwiftShader log has lost its first lines, with the GPU's name and the list of needs, because Android's log was full. `run-android.sh` now makes the log larger, and that run has not been repeated |
| 14 | The preset is Low at 960 x 540. Triangles are not counted, because the GPU writes the counts of the indirect draws |
| 15 | The list of needs is above. Nothing is converted on load |
| 16 | The limits of the claim are at the top of this note |
| 17 | The commands are below. A new recording has the same uploads and the same shaders. Their order can differ, so the hash of its calls differs |

`web/prove.mjs` runs the cases of rows 2 and 5 to 9 on the Mac program.

## A missing object

`web/smallest-draw.mjs` removes each of the 1,011 draws in turn and judges each picture. Its result is
not in this note yet, so the size of the smallest missing object that the check refuses is not known.

## Sizes

| File | Bytes |
| --- | ---: |
| App package with `low` alone | 103,923,113 |
| App package with both records | 192,813,860 |
| `libwebgpu_dawn.so` | 15,818,592 |
| `libc++_shared.so` | 1,253,544 |
| `libcreekframe.so`, the player | 381,776 |
| `low`: calls | 9,306,332 |
| `low`: uploads | 67,802,268 |

The package is a debug build for 64-bit ARM. Its records are stored without compression, and it holds
each list of calls twice, the second time in the order that the pass-by-pass mode needs.

| File of `low` | SHA-256 |
| --- | --- |
| `trace.jsonl` | `a1c7aeec9866f201c2514d5c9337967958154e650d88948faf924118139aa48f` |
| `blobs.bin` | `306cd3defbf0d094660547dbf624ab5e388b5655bd5913b24d2fa5539cd80cec` |
| `reference.png` | `19f78bdf3b25f0889ac8cc9dc12b4872ece2edecf02daf0c1d9742f2f716dc60` |
| `reference-software.png` | `2b2f3c657d7aa64f5ecb0284e279036b16500b4c0f229867722d2a70818961c9` |

## What a phone run needs

- **Pixel 9.** A reference from Chrome on a Pixel 9, on WebGPU. None exists. Without it the runner
  saves the picture and gives the status `picture-not-accepted`.
- **Galaxy S24.** Chrome has no WebGPU there. The plan judges it by the difference between the emulator
  and the Pixel 9 in each tile, so the Pixel 9 comes first.
- **The picture file.** The runner asks App Automate to copy it out of the phone. This has not been
  tried on a cloud phone. The runner's reader is tested on saved logs only.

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
SERIAL=emulator-5580 scripts/run-android.sh $R/out-emulator
node web/compare.mjs $R/low/reference.png $R/out-emulator/low.png
```

Start the emulator with `-gpu host` for the computer's GPU, or `-gpu swiftshader_indirect` for
SwiftShader. A SwiftShader run takes about 3 minutes for each record. Compare its picture with
`reference-software.png`.
