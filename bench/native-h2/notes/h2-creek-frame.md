# One recorded Creek frame, drawn by Dawn in an Android app

An Android app replays a recorded Creek frame on Dawn and Vulkan, and draws the whole picture. The
record is all of the page's loading plus one frame, at the Low preset. On the
Android emulator the picture passes against Chrome's on both GPUs that the emulator can use. A Google
Pixel 9 also passes against Chrome on the same phone. The Galaxy S24 ran the record, and its picture
was refused by the written limits. The run on the software GPU changes nothing. The run on the
computer's GPU needs one changed shader, because of a fault in that emulator's driver.

This shows that Dawn can draw a real frame from a list of calls. It says nothing about the live
engine, the native core or JavaScriptCore. The emulator's first GPU is also the GPU that made its
reference; the Pixel 9 run compares a phone GPU with Chrome on that phone.

## The test

| Item | Value |
| --- | --- |
| Page | `examples/index.html?demo=creek&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off` |
| Engine | The pages and the core of `c6d9cf893`, core SHA-256 `0ebc8cd5…b66e3a` |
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

## What the merge of main at 0.3.2 changed

Main at `92e580adc` came into this branch. That is release 0.3.2 (`34582e56f`) and three commits after it,
which change no Rust code and no Creek code. The results in this note stay true for the commits that they name. They do not all describe the code after the merge:

- **vegetation-wind.** Main's `ea687e975` gives the ground under the grass a darker color, and main drew
  its own reference pictures of this demo again. So each vegetation-wind record, app picture and
  Chrome picture in this note shows the old ground. This covers the Pixel 9, the Galaxy S25, the Galaxy S24
  and the emulator. A test of the merged code needs a new Chrome reference, a new record and new
  app pictures.
- **Creek at Low.** This is the preset of the Creek pictures and frame times in this note. Main
  changed only what the page address can set for Creek. At Low the engine marches no clouds, and Creek draws its
  own sea of cloud. So the old pictures should still hold. No Creek picture has been drawn from the
  merged code yet to prove it.
- **Creek at High and Ultra.** There the engine marches the sky's clouds, and main changed that march. A
  still view now marches one block of pixels in sixteen in each frame, not one in four. Dense clouds hide
  the sky behind them more, and old cloud values give way sooner. So a frame time or a picture at these
  presets can differ. One such time is in `results/mip-blend-cost-galaxys24-capped-high.json`. The size of
  the difference is not measured.
- **The engine core.** Main changed its Rust code. A frame time belongs to the core that its run
  names, so do not pair a time from before the merge with one from after it.

The recorded frames still replay as before, because each record holds its own shaders and data.

## Results

| Replay | Calls changed | Reference | Pixels past the threshold | Mean | Largest difference | Verdict |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Emulator, SwiftShader | None | Chrome, SwiftShader | 0.000% | 0.130 | 37 | Passes |
| Emulator, the computer's GPU | 1 shader | Chrome, the same GPU | 0.000% | 0.006 | 22 | Passes only when one changed shader is allowed |
| Mac program, Dawn on Metal | None | Chrome, the same GPU | 0.000% | 0.002 | 14 | Passes |
| Pixel 9, app on App Automate | None | Chrome on the Pixel 9 | 0.000% | 0.000 | 0 | Passes |
| Galaxy S24, app on App Automate | None | Chrome on the Pixel 9, S24 limits | 0.393% | 1.02 | 179 | Refused: 132 tiles, worst at 768,96 mean 8.50 |

Each emulator and Mac run has no validation error, and each call was made as often as the record has
it. Two loads of the page in Chrome on this computer differ from each other as much as the second
and third rows do.

One engine build, core SHA-256 `0ebc8cd5…b66e3a`, made the record and every reference. The pages and
core came from commit `c6d9cf893`; the Pixel 9 capture ran from checkout `f6b0135af` and names that
same core. Later branch commits change no engine pages or core. The SwiftShader picture is
`reference-software.png`, from Chrome on SwiftShader with no recorder.

The pictures and the app's log lines of the first two rows are in `creek-frame/results/`. The emulator's
screen shows the same picture as the saved file, without Android's message on full-screen apps. The
Pixel 9 Chrome reference is `results/reference-chrome-pixel9.png`, with its `.json` build record and
device screenshot `results/reference-chrome-pixel9-device.png`.

### The Pixel 9 app run

The Pixel 9 app run through BrowserStack App Automate is accepted. It ran on a Google Pixel 9 with
Android 17.0 and an ARM Mali-G715 (vendor `arm`, architecture `valhall`). The app logged every need
as `yes`, 0 validation errors, equal calls, 0 changed shaders (a phone allows none) and RGBA picture
SHA-256 `308cfe7858521e473e9485644b10ec11cebc74b68db39b6b1d5d08ebaf48779e`. The judge against the
Pixel 9 reference passed: 0.000% of pixels past the threshold, mean 0.000, max 0, and no tile past
its limits. Every RGB value equals the Pixel 9 reference.

The evidence is `results/pixel9-app-low.png`, `results/pixel9-app-run.json` and
`results/pixel9-app-log-3.txt`. The run names build commit `a8d632fa9` and APK SHA-256
`08c331261af0…`; its record names engine commit `c6d9cf893` and core `0ebc8cd5…b66e3a`, the same
core as the references. Later branch commits change no engine pages or core. The runner first tried
App Automate's driver, which has no
`mobile: pullFile` and keeps `adb_shell` disabled for `mobile: shell`. The first two sessions ran the
app correctly and logged the same RGBA hash, 0 errors, equal calls and 0 changed shaders, but the
runner rejected them because it could not copy the picture. The runner now also uses Appium's legacy
`pull_file` route with the shared `/sdcard/Android/data/...` path; the third session copied the full
869,020-byte picture and accepted it. The logs of those sessions are `results/pixel9-app-log-1.txt`
and `results/pixel9-app-log-2.txt`.

All three sessions logged RGBA SHA-256 `308cfe78…48779e`, and the accepted file has that hash. The
first two logs show the same picture bytes as the judged file, so all three are class-A runs with all
app checks passing; one run has the copied picture and the full judge. The review accepted the three
matching hashes as repeatability, so a second fully judged run is not needed and the Pixel 9
requirement of A0 is met. No class-B picture appeared.

### The Galaxy S24 app run

The Galaxy S24 app ran through BrowserStack App Automate on Android 16.0 with a Samsung Xclipse 940
(vendor `samsung`, architecture `rdna-3`). The app met every need, had 0 validation errors, equal
calls, 0 changed shaders, and logged picture SHA-256 `f1ee6a2c…ffe223b8`. The runner copied the full
picture through the same legacy `pull_file` route. The picture is
`results/galaxys24-app-low.png` (PNG SHA-256 `4bf6b2cfba…c008cc488`), with
`results/galaxys24-app-run.json` and `results/galaxys24-app-log.txt`.

The judge under `results/limits-galaxy-s24.json` refused the picture: 0.393% of pixels past the
threshold against a limit of 0.144%, mean 1.02 against 1.00, and 132 tiles past their limits, the
worst at 768,96 with 8.008% of pixels and a mean of 8.50. Against the Pixel 9 reference the picture
differs by mean 0.916 of 255, max 179, and 55.053% of pixels differ by at least one level. The
written limits file was not changed after the run. The Galaxy S24 requirement of A0 is open; a person
who did not build the change must look at the Galaxy S24 and Pixel 9 pictures.

The difference is concentrated on tree canopies and other cutout foliage, with smaller differences
on water edges; the cliffs, sky, statue and buildings match closely. The over-16-level mask holds
6,380 pixels, almost all in tree crowns: the top tiles are 512,64; 576,64; 736,96; 768,96 and
192,192. 85.2% of pixels differ by at most one level, and the mean signed difference is about -0.12
levels (the S24 picture is slightly darker). The largest single
difference is at 460,85, where the Pixel 9 and emulator pictures show sky (193,191,197) and the
Galaxy S24 shows a leaf (99,41,18). The record's foliage shader moves vertices with wind and
trigonometric functions and discards cutout pixels below an alpha threshold. A wrong format or
missing feature is not the cause: every needed feature and limit is offered, the app logged 0
validation errors, equal calls and 0 changed shaders, and its Dawn log has only the same dynamic
buffer warning as the Pixel 9. The difference is not the read-back class: its correlation with the
read-back-minus-screen delta is 0.018, and its mean 0.916 and max 179 are far from the class's 0.08
and 35. The Galaxy S24 lies further from the Pixel 9 on foliage than the 1.5 times rule expects:
its worse tile mean is 8.50 against a written limit of 3.92, and the emulator-to-Pixel-9 mean in
that tile was 2.61. The picture is complete and the scene matches, so this is a GPU difference on
cutout foliage and wind-driven vertices, not an observed rendering or replay fault. The limits cannot be
loosened without the plan's rule and reviewer decision; the picture did not pass step 5 and is not
the Galaxy S24 reference. The evidence pictures are `results/galaxys24-app-low.png` and its
difference maps `results/galaxys24-vs-pixel9-diff.png` and `results/galaxys24-vs-pixel9-over16.png`.
The review page for the required person look is `results/s24-look.html`; it shows the side-by-side
pictures, difference maps, the 132 failing tiles and crops of the worst tiles.

**Correction, 19 December 2026.** The paragraph above calls this a GPU difference and not a fault. That was
wrong. [The mip blend probe](h2-mip-blend-probe.md) shows that the phone's driver blends two texture levels over
only a twelfth of the way between them. With the blend made in the shader, the failing tiles fall from 132 to
19. Of those, 15 are in the mist low in the picture and 4 at the left waterfall, and they belong to a second fault.
The verdict and the limits do not change: the picture is refused.

A second Galaxy S24 session repeated the run with the same app and the same written limits. It also
had 0 validation errors, equal calls, 0 changed shaders, the same GPU-side picture SHA-256 and a
byte-identical PNG (SHA-256 `4bf6b2cfba…c008cc488`), and the same judge refused it with the same
figures. The picture is deterministic across the two sessions, so the difference is a stable GPU
result and not run-to-run noise. These two runs alone cannot tell a precision or filtering difference
from an S24 driver defect. Their records are `results/galaxys24-app-run.json`,
`results/galaxys24-app-run-2.json`, `results/galaxys24-app-log.txt` and
`results/galaxys24-app-log-2.txt`.

Two options remain for the owner. Neither starts until the owner decides, and neither widens the
current limits after seeing the result.

- **Option A: a new recorded frame.** Choose a new recorded frame where the emulator and Pixel 9
  agree more closely, then restart the plan's five steps for that frame: record it, make both
  references, write the new limits and run the controls before the S24 run, and run the S24 app.
  The S24 result must be a class-A picture that passes the unchanged checks. D-478 repeatability
  applies: a second class-A run or a logged RGBA hash equal to a judged class-A picture. The
  non-builder person look applies, and this note and the plan state for A0 must be updated.
- **Option B: a formal rule decision.** Record a formal decision for an independent new rule for
  phones without a browser reference. After the decision, write the new limits file and run the
  controls before the S24 run, then rerun the S24 app. The S24 result must be class A and pass the
  new rule's checks, with D-478 repeatability and the non-builder person look, followed by updates
  to this note, D-478 if needed, and the plan state for A0.

The current limits file and the two refused S24 records stay as they are.

**Added on 19 December 2026.** The cause found since then comes first. The owner chooses how to treat the driver's
blend: a repair in the shader, a reference with the same short blend, or a new frame. A new frame must keep
leaves in it and must be chosen before any Galaxy S24 run, so that it cannot hide the fault.
[The native port guide](../../../.dev/native-port.md) holds the order of the work.

## Where the reference comes from

The reference is a screenshot of the page in Chrome on this computer, with no recorder
(`web/reference.mjs`). It is not a replay, and the app holds no copy of it. On SwiftShader, the page
with no recorder and Chrome's replay of the record give the same bytes. So the record misses nothing
that the picture needs. The Pixel 9 reference uses the canvas's own PNG because a phone screenshot
scales the canvas; the canvas/screen class check in `pixel9-reference.mjs` ties that PNG to the
screen drawing.

Both the recorded page and the reference page see the same narrowed adapter profile. These pictures
were each compared with the reference, with one change at a time:

| Picture | Pixels that differ | Verdict |
| --- | ---: | --- |
| The page's screen while it is recorded | 0.181% | Passes |
| A second load of the page | 0.255% | Passes |
| The page with the computer's whole GPU | 0.199% | Passes |
| The page's own read-back of the held frame | 7.434% | Refused, 2 tiles with a mean of 1.09 |

So the recorder and the narrowed profile do not cause the last difference. The read-back is another
draw, made after the page builds its GPU objects again. Two read-backs agree with each other. Why that
second draw differs from the first is not known. The record holds the frame on the screen, so the
screen is the reference.

A plain replay of `low` on the emulator can take the read-back picture class too. Two early emulator
runs did: they match this reference by 7.408% and 7.410% of pixels, mean 0.081, max 35 and 38, with
two tiles past their limits at means 1.09 and 1.03. One matches Chrome's held read-back to 0.294% of
channels. All
four indirect buffers and the frame uniforms are byte-identical between a run of each class; the
four visible-instance lists hold the same entries in a different order. Pinning the bad run's exact
lists in a copy of the record gave the ordinary picture in the macOS program and in all 8 emulator
runs. Permuting the visible lists of the pinned record changed only 0.001-0.30% of pixels. So
visible-instance order alone does not cause this class. After an emulator restart, more than 40
runs of the plain record gave the ordinary class. The cause is still open; the tile limits refuse
this class, and it is treated as a failure, not as a second valid picture.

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
which one shows. Usually two correct replays differ in about 0.1-0.3% of pixels, with a mean of
0.002-0.006 and a largest difference near 20. Rarely one takes the read-back picture class described
above: 7.4% of pixels differ, mean 0.08, max 35, and two tiles have means 1.09 and 1.03. The tile
limits refuse that class. A replay must not be accepted by raising the tile limit; the class is an
unresolved failure. On one emulator boot, the first local Appium run and one of four serial runs
did this; more than 40 later runs after a restart did not.

A raw replay of one recording that holds both drawings shows what the second drawing does. Its
opaque pass has the same commands, pipelines, bind groups, samplers, buffers, upload bytes and
sampled textures, including the shadow map and environment. With the four visible-instance lists
pinned to the first drawing's bytes, the second drawing's opaque output still differs by 106,624
of its 2,073,600 bytes, and the difference spreads through the later passes. The cause therefore
lies below the recorded calls, not in the app's second draw or in capture read-back.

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

### Handling the read-back class on a phone run

The cause of the read-back class is not known, so a correct phone replay could still draw it and
be refused by the tile limits. The decided rule is
[D-478](../../../.dev/decisions/D-478-creek-read-back-picture-class.md):

- A plain replay that fails the unchanged checks with the class's signature (about 7.4% of pixels
  differ from its own phone reference, mean near 0.08, max near 35, with two tiles near 1.09 and
  1.03) is recorded as unresolved and inconclusive. It is not a pass, not a diagnostic, and it is
  not dropped or retried until it passes.
- The run is repeated, and both the failed run and the repeat are reported. Only a run that passes
  all four unchanged checks counts.
- The tile limits stay as they are. The single canvas/screen reference stays the only reference.
  `low-pinned` stays a diagnostic and is never the acceptance record. There is no two-reference A/B.
- The first Pixel 9 app run recorded class A and passed. Future Pixel 9 runs report the class they
  see, and the same rule applies to the Galaxy S24.

D-478 records this rule as decided for the A0 trial. The first Pixel 9 app run passed class A under
it, and the rule applies to every phone run.

## What the record needs

`web/needs.mjs` writes this list into the record. The app checks each feature and limit by name before
the first call, logs each one, and stops when one is missing. The formats and draw counts are recorded
for reference; the app does not check them separately. The four required features cover the
compressed formats and the float render format, the remaining formats are baseline WebGPU formats,
and the draw counts only describe the calls that the record makes.

| Need | Value |
| --- | --- |
| Features | `core-features-and-limits`, `rg11b10ufloat-renderable`, `texture-compression-astc`, `texture-compression-etc2` |
| Storage binding | 134,217,728 bytes, as the page asks |
| Buffer | 268,435,456 bytes, as the page asks |
| Uniform binding | 16,384 bytes |
| 2D texture | 2,048 pixels, 16 layers |
| 3D texture | 1 pixel |
| Formats | `astc-4x4-unorm` (22 textures), `rgba16float` (17), `rgba8unorm` (15), `etc2-rgb8unorm-srgb` (12), `etc2-rgba8unorm-srgb` (8), `rgb9e5ufloat` (6), `rgba32float` (4), `depth32float` (3), `r32float` (3), `rg11b10ufloat` (2), `depth16unorm`, `rgba8unorm-srgb`, `r32uint` |

The page that is recorded sees a narrowed adapter: only these four features, `rgba8unorm` as the
canvas format, and the two buffer limits capped at 128 MiB and 256 MiB. The other limits stay those
of the computer's GPU; the record's needs still fit inside WebGPU's default sizes for them. The engine
then makes choices that both phones should run. The Pixel 9 Chrome preflight offered every needed
feature and limit, and both the Pixel 9 app and the Galaxy S24 app met every needed feature and
limit. The page for the reference sees the same narrowed adapter.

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
| 2 | 28 color textures that passes draw to start magenta, and the picture still passes. The depth textures and those that live only within a pass are not filled. With no draws the picture is blank. No upload has the size of the canvas. The largest is a compressed scene texture of 2,048 x 2,048 |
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
| 13 | The log comes from the Android process. On the computer's GPU it names Vulkan (backend 6) and the Apple M5 Max. On SwiftShader it names the SwiftShader device and lists every need |
| 14 | The preset is Low at 960 x 540. Triangles are not counted, because the GPU writes the counts of the indirect draws |
| 15 | The list of needs is above. Nothing is converted on load |
| 16 | The limits of the claim are at the top of this note |
| 17 | The commands are below. A new recording has the same uploads and the same shaders. Their order can differ, so the hash of its calls differs |

`web/prove.mjs` runs the cases of rows 2, 5 to 9 and 12 on the program on macOS, and judges errors, counts
and picture apart. All 19 checks give the right answer. `web/broken.mjs` writes the broken records for
another device from the rebuilt `low`. All eight ran together on the emulator on this build and were
refused: no-draws by counts and a blank picture; one-draw-fewer by counts and two tiles; camera and
culling by the picture; invalid-call by one error; broken-shader by four errors; unknown-call and
unknown-field by the stopped replay with `diagnostic: false`. The emulator log is
`creek-frame/results/emulator-broken-records.txt`, and its judged output is
`creek-frame/results/emulator-broken-records-judged.txt`.

## A missing object

`web/smallest-draw.mjs` removes each of the 1,011 draws of `low-pinned` in turn and judges each
picture on this computer. Of the 1,011 draws, 399 change the picture and the check refuses 211 of
those, while 188 still pass the picture limits. The refused draw with the fewest pixels past the
16-level threshold is the `bloom` draw at line 5569 of the pinned trace, the only draw of its pass:
removing it changes 26,059 pixels, 4 past the threshold, largest difference 19, and the tile at
128,224 has a mean of 1.09 against a limit of 1. The accepted draw with the most pixels past that
threshold is the `mipmaps` draw at line 1899, the only draw of its mipmaps pass: removing it changes
6,314 pixels, 127 past the threshold, largest difference 53, mean 0.024, and no tile exceeds its
limits. The counts check refuses every missing draw, including the 188 that the picture limits accept,
because the call count is different. The full table is `creek-frame/results/low-pinned-draws.json`.

This table came from one replay for each draw, against a `web.png` from one replay. Later replays
showed that the bloom refusal was very likely not the bloom draw's doing: see
[One record, several pictures](#one-record-several-pictures). On the regenerated record the bloom
draw changes no pixel by more than 16 levels, and the limits accept its absence.

## Sizes

| File | Bytes |
| --- | ---: |
| App package with `low` alone | 103,919,661 |
| `libwebgpu_dawn.so` | 15,818,592 |
| `libc++_shared.so` | 1,253,544 |
| `libcreekframe.so`, the player | 384,208 |
| `low`: calls | 9,304,540 |
| `low`: uploads | 67,802,268 |

The package is a debug build for 64-bit ARM. Its records are stored without compression, and it holds
each list of calls twice, the second time in the order that the pass-by-pass mode needs.

| File of `low` | SHA-256 |
| --- | --- |
| `trace.jsonl` | `7a7ea9195bcc5f1247c33771a3f774434f4611bb27eb22edfae650924fb20c41` |
| `blobs.bin` | `306cd3defbf0d094660547dbf624ab5e388b5655bd5913b24d2fa5539cd80cec` |
| `reference.png` | `de1a620cfeee3625f058b4409b49ec497b2d39285c2b8ad26e8d5deef06699d5` |

## What a phone run needs

- **Pixel 9 reference.** A picture from Chrome on a Pixel 9, on WebGPU, with the same page, narrowed
  adapter profile and engine build. It is `creek-frame/results/reference-chrome-pixel9.png`, with its
  `.json` build record: Chrome 152.0.0.0 on Android 17.0, adapter ARM Valhall, all needed features and
  limits offered by the narrowed profile, canvas 960 x 540 at pixel ratio 1, two fresh loads
  byte-identical (0.000% of pixels differ, max 0) and both passing the judge. On this computer two
  loads differ by about 0.25% because the culling shader's instance order varies; the phone gave the
  same bytes twice. Zero variation is fine because the two loads only need to agree, and the class
  check catches the read-back class on its own. The Pixel 9 picture differs from this computer's
  screen reference by 31.6% of
  pixels (mean 0.345, max 184, worst tile mean 3.3), so it must be compared only with a Pixel 9
  result, never with a picture from this computer. The reference is the canvas/screen class, not the
  read-back class.
  The capture did not save the page's read-back picture. Saved evidence gives the class: locally the
  same page and method gave canvas against read-back 7.410% of pixels, mean 0.081, max 35 (screen
  class), and the Pixel 9 canvas has a near-zero correlation with this computer's
  read-back-minus-screen change (0.029 on channel differences; the reviewer measured -0.025) and is
  farther from the read-back picture (mean 0.393) than from the screen picture (mean 0.345).
  `pixel9-reference.mjs` captures `__null3dHold.pixels` on the first load of every new capture. When
  the canvas and read-back pictures differ, it requires the screen-class amount (at least 2% of
  pixels and mean 0.02), as before. When they are exactly identical (differ 0%, mean 0, max 0), as
  on the Pixel 9's deterministic Mali GPU, it requires the saved-evidence `readBackDelta` check
  against the same-core desktop screen and read-back pair (`low/reference.png` and
  `low/read-back.png`) to show not read-back (`passed: true`, `matched: false`); intermediate small
  differences are refused. The `.json` records both checks and the pair paths, hashes and core
  hashes. The first Pixel 9 live capture session (`64a1e2d2`) was refused by the old same-session
  threshold even though its two loads and read-back picture were identical on RGB pixels; its
  candidate PNG has the same hash as this reference, and its evidence is kept with the
  `reference-chrome-pixel9-live-64a1e2d2-*` files. The capture ran through BrowserStack Automate
  Mobile with `web/pixel9-reference.mjs` and `web/reference-phone.html`, after a preflight check of
  the phone's WebGPU adapter, features and limits. The session ended after the capture.
- **Galaxy S24 limits.** Chrome has no WebGPU there. `web/limits.mjs` sets each tile's limits from the
  difference between the emulator's and the Pixel 9's pictures, with half as much again. The written
  file is `creek-frame/results/limits-galaxy-s24.json`, from `results/emulator-host-gpu.png` and
  `results/pixel9-app-low.png`: whole limits 0.1438% of pixels and mean 1 level, with 82 of 510
  tiles raised. The full controls under that file are in `results/s24-controls.json` (`web/s24-controls.mjs`):
  black, black against black, red/blue swap, one-pixel shift, the frame one step later, the record
  without its bloom draw (calls `DIFFERENT`; picture refused at 128,224 with mean 1.09) and an invalid
  GPU call (1 error) are refused. Erased black square patches on the Pixel 9 picture were accepted in
  29 of 920 8 x 8 patches (3.2%), 1 of 880 16 x 16 patches (0.1%, at 504,408 in dark rock) and 0 of
  880 24 x 24 patches. The Galaxy S24 app run under this file was refused; see above.
- **The picture file.** The runner asks Appium to copy it out of the phone. A local Appium server with
  `--hub` ran it on the emulator, copied the full picture out and judged it. On App Automate's Android
  driver `mobile: pullFile` is absent; the runner now uses Appium's legacy `pull_file` route with the
  shared `/sdcard/Android/data/...` path. The Pixel 9 run copied the full picture and passed; see
  above.

### Getting the Pixel 9 reference

The account has an Automate Mobile plan with one parallel session, and its device list includes a
Google Pixel 9 on Android 17.0. The capture has run once with these steps; repeat only when the
engine core changes:

1. Build the checkout and the record's engine: `bun install && bun run build`. The script requires
   the record's `meta.json` to name `engine.coreSha256` and refuses a checkout whose core SHA-256
   differs from it.
2. Make the dev server's certificate for `bs-local.com` with `bun run dev-cert`, or copy the
   `target/dev-cert` folder from the main checkout. Serve HTTPS from the root checkout with
   `NULL3D_PORT=7430 bun run dev`; HTTPS answers on port 7431.
3. Start BrowserStack Local with the cached binary, the access key read from its file and never
   printed, and a tunnel identifier:
   `~/.cache/null3d/browserstack-local/BrowserStackLocal --key "$(cat ~/.browserstack)" --local-identifier creek-pixel9`.
4. Run the capture:
   `node bench/native-h2/creek-frame/web/pixel9-reference.mjs --base https://bs-local.com:7431 --local-id creek-pixel9 --out target/native-h2/creek-frame/pixel9/reference.png`.
   The script opens `web/reference-phone.html?preflight` first, asks Chrome for a WebGPU adapter,
   and checks the record's features and limits against the narrowed profile. A missing item ends the
   short session before the Creek page loads. When the check passes, it opens the same narrowed page
   on a 960 x 540 canvas at pixel ratio 1 twice, as two fresh loads. The page applies the adapter
   profile before its scripts and checks the canvas backing store and display rectangle are 960 x 540
   at pixel ratio 1. Each load captures the canvas's own image as a PNG (`canvas.toBlob`, the
   canvas/screen class). The first load also turns `__null3dHold.pixels` into a PNG. When the two
   pictures differ, the script requires the screen-class amount: about 7-8% of pixels with mean near
   0.08. When they are exactly identical (differ 0%, mean 0, max 0), as on the Pixel 9's
   deterministic Mali GPU, it checks the same-core desktop pair, `reference.png` and `read-back.png`
   in the record folder. When the pair's screen and read-back differ by at least 2% of pixels with
   mean at least 0.02, it runs the saved-evidence `readBackDelta` check on the pair and requires not
   read-back. When the pair agrees, it records that the pair cannot separate the class and passes as
   classes agree, with `savedEvidence.applicable: false`. An intermediate small difference is
   refused. Two read-back pictures agree within about 0.5%, so two loads alone cannot prove the
   class. The script also saves a device screenshot and a `.json` with
   the device, Android version, Chrome version, adapter, features, limits, engine build, query,
   method, both loads' facts, the class check (both checks and the pair paths, hashes and core) and
   the variation. It compares the two loads with the standard judge and keeps `reference.png` only
   when they agree and the class check passes. On a failure it keeps the candidate PNGs and the
   `.json` beside the output path and exits 1. It ends the session in every case.
5. Check the saved `.png` and `.json`. Two loads on this computer differ by about 0.25-0.5% of
   pixels because the culling order changes; the Pixel 9 gave byte-identical loads (0.000%). A
   canvas against read-back difference of about 7-8% (mean near 0.08) is the screen class. On the
   Pixel 9 the two can be exactly identical; that passes when the pair separates the classes and the
   saved-evidence delta shows not read-back, or when the pair itself agrees and the JSON records
   that the classes agree without saved-evidence proof. Any other small difference, or a
   saved-evidence delta that matches read-back, is refused. The JSON records both checks and the
   class-check basis. The runner's `sameBuild`
   check then accepts the reference for the Pixel 9 run when its core SHA-256 matches the record.

`web/pixel9-reference.mjs --dry-run` checks the credentials, plan, free parallel session and device
list without a session. Chrome's local network prompt on Android can hold the page's requests; the
script taps Allow on the device's own screen when it shows.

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

## A1 live frame test, stated before the run

The live Android app is compared with Chrome on this computer under these fixed conditions. The
tested source commit is `681c4f6bdbee03b9bff97f0186d3cd8c61efb5bc`. Its live APK has SHA-256
`60b1e623b695809be1b8596081efe8384236bddddf2564bf48910cff90de4040`, and its engine core has
SHA-256 `0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. Both pictures show
Creek at the Low preset, held at 1 second, at 960 x 540 and pixel ratio 1, with the indirect draw
path. Hold mode runs no governor and keeps the render scale at 1.

| Item | Value |
| --- | --- |
| Native address | `https://appassets.androidplatform.net/sketch.js` in the live app, created with `preset: 'low'`, `hold: 1`, `input: false`, the single build and the main sketch and render threads |
| Chrome address | `http://localhost:5193/examples/index.html?demo=creek&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off` |
| Chrome profile | the narrowed adapter profile of `web/page.mjs`: features `core-features-and-limits`, `rg11b10ufloat-renderable`, `texture-compression-etc2` and `texture-compression-astc`; limits `maxStorageBufferBindingSize` 134217728 and `maxBufferSize` 268435456; canvas format `rgba8unorm`. Headless Chrome on this computer, with no recorder |
| Native picture | the SurfaceView's queued 960 x 540 canvas buffer, copied with PixelCopy after a successful present and written as `creek-live.png`. Window chrome is not part of the picture |
| Chrome picture | the page screen once the loading panel is gone and the screen is unchanged for three 500 ms samples, written by `web/reference.mjs` |
| Limits | the repository's one-machine limits: whole picture at most 0.1% of pixels past color threshold 0.1 and mean at most 1 level of 255; each 32 x 32 tile at most 1% past the threshold and mean at most 1; neither picture blank |

The device is a 16 KiB Android 16 emulator with the computer's GPU (`-gpu host`, 6 GB memory). Its
density is 160 so the page pixel ratio is 1. The live picture is judged against the Chrome picture
with `web/compare.mjs`.

The capture checks and picture hash changes are rerun under these same conditions at source commit
`4ab629b72086d5de726b2145d2ee517417d84c0a`, whose live APK has SHA-256
`37ed2d1ec8adee270f13516fdbdd9f54cecab351a8c1978b905b009ae9e512cb` and the same engine core.
The addresses, preset, hold time, picture size, draw path and limits are unchanged.

### A1 live frame result

The live emulator picture passed against the Chrome reference under the stated limits at the
capture-fix rerun. The whole picture has 6 pixels of 518,400 past the threshold of 0.1 (0.001%,
limit 0.1%), a mean difference of 0.441 levels of 255 (limit 1) and a largest difference of 62.
63.786% of pixels differ by at least one level, 3.056% by more than 1, 0.212% by more than 4 and
0.008% by more than 16. None of the 510 tiles of 32 x 32 pixels is past its limits. The limits
were not changed. The live pair's controls are recorded in `live-controls.json`, run with
`node bench/native-h2/creek-frame/web/live-controls.mjs --out bench/native-h2/creek-frame/results/live-controls.json`:
the reference itself and the live picture pass; black, black against black, red and blue swapped,
a one-pixel shift, the frame one step later (39 tiles refused) and the bloom-draw-removed smallest
draw (calls `DIFFERENT`, 1 tile refused at 128,224 with mean 1.09 against the pinned record
reference) are refused. The live invalid-GPU-call control is recorded in `live-invalid-call.json`
and in `live-controls.json`: after the same picture capture, the app made one invalid WebGPU texture
call and recorded `validationErrors: 1`, `detected: true`, `errorName: GPUValidationError`, and
`NULL3D_CREEK_CONTROL_OK`. The picture SHA-256 stayed `99170865…e289d`, so the passed picture and
limits are unchanged. `live-controls.mjs` reads the result and log, requires the validation error
count above zero, `detected`, `GPUValidationError`, `CONTROL_OK`, and re-hashes the picture PNG and
RGBA pixels against the recorded `99170865…` and `5f5c4819…` hashes and the run record; it exits
nonzero if any is missing or changed. That command ran with the A0 pinned record, which is lost, and
with a script that named the bloom draw. Today the same command takes line 4649 of the regenerated
record and replays by the rule of the Pixel 9 test, so it does not give the bloom row again. The bloom
refusal itself very likely came from a rarer picture of the frame: see
[One record, several pictures](#one-record-several-pictures).

The live app logged 43 of 43 pipelines, hold frame 61 at 1 second, a 960 x 540 canvas at pixel
ratio 1, the WebGPU tier, `directDraws: false`, and new frame, surface-present and failure deltas
of 1, 1 and 0 from before the engine started. The SurfaceView had no GPU validation error on the
host GPU after the shared Apple-only shader repair. An earlier run at commit `681c4f6bd` also
passed with the same RGBA hash before the capture-check and encoder changes.

### Software Vulkan held-frame rule

On the software Vulkan emulator the held frame first came out black. The SurfaceView pixel copy
had one color `[0,0,0,255]`, while the engine's canvas readback held the correct picture. The
present deltas were 1, 1 and 0. The cause is present timing.

A held Creek frame takes seconds to render in software. The deferred canvas present runs
milliseconds after the frame's submit, so the display path presents a buffer without the rendered
image. A light held frame on the same path was visible. The live loop showed the scene only after
later presents.

The rule is that a held frame presents after the canvas device's submitted work completes. Hold
mode asks for it with `setPresentAfterWork`, and a live loop keeps presenting without waiting. The
held picture gate refuses a blank or solid-color picture in the page before capture. The Java
capture code refuses it again.

The evidence is in `creek-frame/results/`:

- `live-emulator-low.png`: the native picture, PNG SHA-256
  `99170865bc7e45111e5d3a0172dc7125e31a597b6e604a5f63ca6e3aeffe289d`, RGBA SHA-256
  `5f5c4819047717658c8881be863caddc23ad78a7849104dc496b36df8151e64c`.
- `reference-chrome-live.png` and `reference-chrome-live.png.json`: the Chrome picture from the
  tested commit and its core hash.
- `live-emulator-log.txt`, `live-emulator-compare.txt` and `live-vs-reference-diff.png`: the app
  log, the judge output and the brightened difference picture.
- `live-emulator-run.json`: the structured parameters, hashes and comparison figures.
- `live-controls.json`: the wrong-picture control results for the live pair.
- `live-invalid-call.json` and `live-invalid-call-log.txt`: the live invalid-GPU-call control
  command, result (1 validation error, detected, control OK) and app log. Its command is
  `adb -s emulator-5580 shell am start -W -n dev.null3d.nativehost.live/.CreekActivity --ez capture true --ez invalid_call true`.

How the pictures were made:

1. Build the tested commit: `bun tools/build-wasm.ts --pages-only && bun tools/shaders.ts`,
   `bun tools/native/build-sketch.ts`, copy `target/native/creek/.` to the live app assets, then
   `bun tools/native/build-android-lib.ts --live`. The live APK SHA-256 at the rerun is
   `37ed2d1ec8adee270f13516fdbdd9f54cecab351a8c1978b905b009ae9e512cb`.
2. Copy the `h2-jsc-16k` AVD into `target/avd` and start it with
   `ANDROID_AVD_HOME=$PWD/target/avd emulator -avd h2-jsc-16k -no-window -no-audio -no-boot-anim -no-snapshot -gpu host -memory 6144 -port 5580`.
   Set `adb -s emulator-5580 shell wm density 160`. The device has 16 KiB pages and Android 16.
3. Install the live APK and run
   `adb -s emulator-5580 shell am start -W -n dev.null3d.nativehost.live/.CreekActivity --ez capture true`.
   Wait for `NULL3D_CREEK_CAPTURE_PICTURE`, then pull
   `/sdcard/Android/data/dev.null3d.nativehost.live/files/creek-live.png` as
   `live-emulator-low.png`.
4. Serve the checkout with `NULL3D_HTTPS=0 NULL3D_PORT=5193 bun run dev` and run
   `node bench/native-h2/creek-frame/web/reference.mjs --out bench/native-h2/creek-frame/results/reference-chrome-live.png`
   from the tested checkout.
5. Judge with
   `node bench/native-h2/creek-frame/web/compare.mjs results/reference-chrome-live.png results/live-emulator-low.png --diff results/live-vs-reference-diff.png`.

## A1 Creek load frame test, stated before the run

The tested source commit is `ed3093847a9235a25714ce2f4fd5b300a2f2be33`. Its arm64 live APK has
SHA-256 `dd6db58193556cf9a0f763c5cff2747824b5a02f8fa1ddcfc88429a221c016b8`. Both runs use the
same live APK in normal live mode (no hold), at 960 x 540, density 160, pixel ratio 1, Low preset,
WebGPU, indirect draws, and the single build with the sketch and render on the main thread. The
helper-thread run uses the default worker path. The inline run adds the `inline_workers` extra,
which sets the test-only `__null3dTestInlineWorkers` switch and runs the glTF worker's tasks on the
sketch thread between frames.

The probe starts before `createEngine` and stops after `engine.settled` and the 500 ms settle wait,
when `__creekReady` becomes true. It requests one animation frame per display frame on the sketch
thread and records each interval between callbacks with the host monotonic clock. The time before
the first callback is logged separately as `startupToFirstCallbackMs` and is not a frame interval.
The longest frame is the largest callback interval. A stall is an interval of at least 50 ms, three
display periods at 60 Hz. The probe logs frame count, run duration, first frame and ready times,
mean and p50/p95/p99 intervals, and counts at 50, 100 and 250 ms. A concurrent `engine.measure(100, { slowMs: 50 })`
starts after `createEngine` resolves. It logs the slow presented frames within the load window,
their interval, main-thread CPU busy time and phases, and the overall CPU and interval percentiles.
The emulator's draw-list replay is expected to cost substantial CPU time per frame, so the slow
frame phases are recorded beside the callback intervals.

Both modes use the same conditions:

- Emulator `h2-jsc-16k`, Android API 36, 16 KiB pages, `-gpu host -memory 6144 -no-window
  -no-audio -no-boot-anim -no-snapshot`, `wm size 960x540`, `wm density 160`.
- Helper run: `adb -s emulator-5582 shell am start -W -n
  dev.null3d.nativehost.live/.CreekActivity --ez load_probe true`.
- Inline run: the same command with `--ez inline_workers true`.
- One run in each mode; a repeat run checks any stall that is not clearly different.
- Only the live app sets the test flags. Shipped defaults, the web build and its sizes do not
  change.

### A1 Creek load frame result

The helper-thread run and the inline run used the stated commit, APK and conditions, with
`-read-only` on port 5582. Startup to the first callback was 11.168 ms in helper and 22.805 ms in
inline, logged separately from the intervals. The helper run had 143 frame intervals over 43.776 s:
its longest interval was 2727.916 ms at 10,346 ms, its mean 297.849 ms and its p50/p95/p99
16.699/1512.585/2111.509 ms. It had 41 intervals of at least 50 ms (41 at least 100 ms, 35 at
least 250 ms); its first frame reached at 4339.072 ms. The inline run had 263 intervals over
65.906 s: its longest interval was 3214.384 ms at 38,104 ms, its mean 246.854 ms and its
p50/p95/p99 11.908/914.891/1342.721 ms. It had 113 intervals of at least 50 ms (112 at least
100 ms, 101 at least 250 ms); its first frame reached at 5631.356 ms.

The concurrent 100 s engine measure with `slowMs: 50` counted 22 load slow frames in helper and 64
in inline. The longest load presented-frame interval was 4032.860 ms in helper and 2733.427 ms in
inline; the longest main-thread busy frame was 1967.005 ms in helper and 1088.483 ms in inline.
Almost all of each slow frame's busy time was the engine's `replay` phase: the highest busy frames
had 1965.992 ms of replay in helper and 1087.358 ms in inline. Inline added 72 stalls of at least
50 ms and 22.1 s to the load. D-479 keeps the helper thread as the default. The logs and parsed
figures are `results/live-load-helper-log.txt`, `results/live-load-inline-log.txt` and
`results/live-load-frames.json`.

### A1 Creek steady frame test, stated before the run

The native emulator steady run uses source commit `4b6f1c413b660f3a76e5f0549c61bb4b66ebe5a8` and
APK SHA-256 `a2b38e033a2da2d87fff5b783e0909ecf3a2f08e7a960d29ae2ee29d44705f2d` with the
`steady_probe` extra. It runs normal live Creek at 960 x 540, density 160, pixel ratio 1, Low
preset, WebGPU, indirect draws, and the single build on the main thread. Once the scene settles
and the 500 ms settle wait ends, `engine.measure(10, { slowMs: 50 })` requests a 10 s measurement
and logs `NULL3D_CREEK_STEADY` with the inline worker flag, frame counts, presented frame
intervals, fps, CPU and GPU time, main-thread phases and slow frames. The measured windows were
11.087 s on the emulator, 11.443 s on the macOS host and 10.002 s in Chrome. A separate
`NULL3D_CREEK_REPLAY_PROFILE` line records JS command-recording, encoder-finish, queue-submit and
`onSubmittedWorkDone` times through the page's WebGPU device, plus native queue-submit,
surface-present and Dawn event-processing times from test-only bridge hooks.

The macOS native steady run uses `target/native-host/null3d-host --live
platforms/android/live/src/main/assets`, built by `bun tools/native/build-host.ts`, from the same
source commit. It runs `sketch.js` and `boot.js` on the shared host's `HeadlessPlatform` with
Dawn over Metal and its offscreen canvas, at the same size, preset, draw path and single build,
with the same steady probe.

All three runs use engine core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a` (the single-build WebAssembly
core in this checkout; the native pages load the Rust core library built from the same core
sources). The Android live app reports phone device hints, so the engine keeps texture copies as
phones do under D-164; its fine mode records `keepTextureCopies: true`. The macOS host records
`keepTextureCopies: false` and Chrome on the whole adapter also frees texture copies. That setting
changes whether texel copies stay after upload, not the drawing commands measured in replay.

Chrome on this computer uses the same engine code and WebGPU core; its recorded engine commit
`4342d750ef1b64edeea3af05bdfbaef88e2066b6` is an ancestor of the native host commit with no
engine-code differences. Headless Chrome opens the
whole adapter (not the narrowed phone profile), with a 960 x 540 viewport and device pixel ratio 1,
at `http://localhost:5194/examples/index.html?demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off`.
After `engine.settled` and the same 500 ms wait, it runs `engine.measure(10, { slowMs: 50 })` and
records the same fields. The emulator runs on this computer's GPU; these are not phone speeds.

### A1 Creek steady frame result

The emulator steady run at the stated commit and APK, in helper mode (`inlineWorkers: false`), had
an 11.087 s window with 8 frames and 8 presented frames: 0.642 fps, presented interval median
1307.928 ms (p95 3284.254, max 3383.475), CPU median 1622.496 ms (p95 1755.976, max 1764.608),
GPU latency median 1592.719 ms, one GPU timing sample of 16.450 ms, 6 slow frames and replay
phase median 1621.014 ms. Its replay profile had 9 command recording samples with median 1618.554
ms (max 1760.231), encoder finish median 0.014 ms and queue-submit call median 1.802 ms. Native
timing gave 15.027 ms of queue submit over 9 calls (1.670 ms per call), 2.137 ms of surface
present over 6 calls (0.356 ms per call), 50.515 ms of Dawn event processing over 15 calls (3.368
ms per call), and `onSubmittedWorkDone` median 1624.254 ms over 7 settled calls.

The macOS native run at the same commit, also in helper mode (`inlineWorkers: false`), had an
11.443 s window with 3 frames and 3 presented frames: 0.265 fps, interval median 3572.656 ms
(p95 4152.825, max 4217.288), CPU median 3634.494 ms (p95 4140.200, max 4196.389), GPU latency
median 3573.716 ms, no GPU timing samples, 3 slow frames and replay phase median 3630.954 ms. Its
replay profile had 4 recording samples with median 3547.843 ms (max 4185.899), encoder finish
median 0.017 ms and queue-submit call median 1.666 ms. Native timing gave 5.994 ms of queue submit
over 4 calls (1.499 ms per call), no surface present calls on the offscreen canvas, 0.181 ms of
Dawn event processing over 14 calls, and `onSubmittedWorkDone` median 4217.546 ms over 2 settled
calls. The run took about 250 s from its log file's creation to its final line, including the
11.443 s steady window; no per-frame load probe was logged on the macOS run.

The recording sample counts are not one per presented frame: 9 samples for 8 emulator frames and 4
for 3 macOS frames. They include extra encoders beyond the presented frames, consistent with the
GPU timer resolve encoder that `engine.measure` adds. `onSubmittedWorkDone` is promise latency
including main-thread busy time, not only queue wait. No automated test covers the replay-profile
hooks or the `--live` path; these recorded runs are their evidence.

Chrome on this computer (headless Chrome 158.0.8127.109, Apple M5 Max Metal 3, whole adapter) ran
the same measure in 10.002 s at source commit `4342d750ef1b64edeea3af05bdfbaef88e2066b6` and core
SHA-256 `0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. Its 960 x 540 canvas
at device pixel ratio 1, Low preset, WebGPU, indirect draws and single build on the main thread
presented 591 frames at 59.004 fps. Its presented interval median was 16.665 ms (p95 16.670, p99
16.670, max 166.655), CPU median 0.680 ms (p95 1.178, max 174.955), GPU median 4.759 ms (p95
7.498, max 8.350), and it had 1 slow frame.

The replay phase includes encoder finish and queue submit as well as drawing-command recording.
The steady profile separates them: TypeScript command recording through the native WebGPU bridge
is 1618.554 of 1621.014 ms emulator replay and 3547.843 of 3630.954 ms macOS replay, while submit
is about 1.5-1.7 ms per call and finish 0.02 ms. Surface present and Android guest emulation do not
account for it. The macOS native host is slower than the emulator, so the cost appears without
guest emulation; D-02's native Rust replay addresses it. The macOS host frees texture copies like
Chrome (`keepTextureCopies: false`) yet still spent 3547.843 ms recording, so the emulator's
`true` value does not explain the replay cost. The emulator numbers are host-GPU emulator speeds,
not phone speeds. Evidence: `results/live-steady-native-log.txt`,
`results/live-steady-mac-log.txt`, `results/chrome-steady.json`,
`results/live-steady-frames.json` and `bench/native-h2/creek-frame/web/steady.mjs`.

### Pixel 9 and Galaxy S25 web-against-web frame-time baseline

Two cloud phones ran seven 60 s pairs of the same Creek page against itself for the section 8
own-variability check. The harness is `web/phone-steady.mjs`; `web/reference-phone.html` takes
`?narrow=off` to use the whole adapter at 960 x 540 CSS, pixel ratio 1, Low preset and indirect
draws. Each run loads a fresh page and calls `engine.measure(60, {slowMs: 50})`.

Both phones and the dev server used a frozen export of commit `da3dd650f` with core `0ebc8cd5...`
and harness hash `64345dbc...`; `source` is `frozen-export`, `sourceDirty` is false and
`servedCoreVerified` is true. The export server log had no reload, HMR or import error during the
runs, and every accepted run records an empty `serverLog.events`, visible page polls and one
attempt. Session rotation gave seven accepted runs per session, with no failed attempts or
retries.

The Google Pixel 9 (arm/valhall, Chrome 152.0.0.0, Android 17.0, refresh 60 Hz) had pair ratios
0.9555, 1.0155, 1.1476, 1.1334, 0.7538, 0.9715 and 1.2340: median 1.0155, mean 1.0302, population
standard deviation 0.1472 and sample standard deviation 0.1590 (15.4% of the mean). Frame times
were 30.740-52.586 ms (18.90-32.33 presented fps). Sessions were
`dfc0945da5bd1ea320fcedf1bd0705a68d57c5e7` (runs 1-7, including run 7 in pair 4) and
`04aea72c6191301bb0f975a5f7accbbabb19b430` (runs 8-14).

The Samsung Galaxy S25 (qualcomm/adreno-8xx, refresh reported 30 Hz) had pair ratios 0.8055,
0.8716, 1.1380, 1.2545, 0.9294, 1.0006 and 1.0071: median 1.0006, mean 1.0010, population standard
deviation 0.1430 and sample standard deviation 0.1544 (15.4% of the mean). Frame times were
34.150-52.402 ms (18.97-29.24 presented fps). Sessions were
`84eeec16eedee69f7e42772f4e35af5422a19719` (runs 1-7) and
`fc332048b71b067010a33f0d0baa0c179142ece1` (runs 8-14).

Both phones show about 15.4% sample standard deviation, far above the 5% target, so neither
supports the A2 phone pass as run here. Section 8 needs more pairs or longer runs. Records:
`results/frame-time-web-web-pixel9.json` and `results/frame-time-web-web-galaxys25.json`.

### An error in the clock of these records, found later

`engine.measure()` began to count the frames at the call, but it started its clock only after its own
code for the figures had loaded. Commit `9e403fbe5` ends this. In every record from before that commit
the seconds are too few for the frames. A frame time worked out as seconds divided by frames is then
too short, and a frame rate worked out from the two is too high. Chrome on a phone loads that code
through a tunnel, so the error is largest there. The app has the code built in, and its figures are
within 0.23%.

The records also hold the gaps between the frames, which do not depend on that clock. They show the size
of the error in Chrome's frame times:

| Record | Runs | Least | Median | Most |
| --- | ---: | ---: | ---: | ---: |
| `frame-time-web-web-pixel9.json` | 14 | 0.59% | 0.65% | 0.70% |
| `frame-time-web-web-pixel9-pinned.json` | 14 | 0.45% | 0.60% | 0.82% |
| `frame-time-web-web-galaxys25.json` | 14 | 0.13% | 0.19% | 0.68% |
| `frame-time-web-web-galaxys25-pinned.json` | 14 | 0.03% | 0.13% | 1.23% |
| `frame-time-native-web-pixel9-partial.json`, Chrome's side | 8 | 0.43% | 0.59% | 0.91% |

- Chrome against Chrome: the error is on both sides. It moves a pair's ratio by at most 0.015, up or
  down, a median by at most 0.004 and a standard deviation by at most 0.002.
- The app against Chrome: the error is on Chrome's side, so the ratio comes out too high. In the eight
  pairs of the ended series it is 0.006 to 0.012 too high.

Two checks held the code for the figures back by one second. In Chrome, the gaps and the seconds were
about 0.1 s apart with the fix and about 0.9 s apart with the old clock. The app's host on a Mac drew
Creek for 10 s. There they were 0.023 s apart with the fix and 1.443 s apart with the old clock, one run
each. Two runs before them gave no figures, because of the test setup: the start script waits for two
signs of Android's memory probe, which a host on a Mac never gives. The test scenes then set the two signs
themselves, so they differ from the app in those two lines.

The figures in this note stay as they were recorded.

## A2 phone frame-time test, stated before the runs

The section 8 phone frame-time test was stated before any BrowserStack session for it. The tested
source commit is `30c41fd26fd277ebdf40f9f768820e4c7984deee` with engine core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. The frozen export is
`target/ws4/export-30c41fd26`, built from that commit. Harness hashes: `phone-steady.mjs`
`06abde06...`, `phone-web.mjs` `f9e748cf...`, `phone-paired.mjs` `8d2c21b7...`,
`reference-phone.html` `eca05e1b...`.

The earlier seven-pair baseline at `da3dd650f` left the frame-budget governor on and the camera
route unpinned. On a phone the governor runs by default, and the recorded per-second frame rates
show its steps (13 to 60 fps by second 48 on the Pixel 9). This test pins both: Creek's
`render-scale=1` sets the render scale to 1 and `governor: false`, and `still-route` passes
`holdRoute` to the cinematic camera, which holds the route's start pose with no route step or
clearance guard. Both builds must report the same camera pose at the start and end of every
window, with zero movement, or the run fails.

Pinned conditions: Low preset; WebGPU tier; indirect draw path (`directDraws: false`); whole
adapter (`narrow=off`); 960 x 540 canvas in CSS and backing pixels at pixel ratio 1; single build
with sketch and render on the main thread and 0 job workers; fresh page load or fresh app process
before every run; 60 s window with `engine.measure(60, { slowMs: 50 })`; frame time is measured
seconds times 1000 divided by frames drawn.

Web query:
`demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off&narrow=off&render-scale=1&still-route&creek-probe`.

Native app address: `dev.null3d.nativehost.live/.CreekActivity` with `--ez steady_probe true
--ei steady_seconds 60 --es preset low`. The app lays out a fixed 960 x 540 surface at pixel ratio 1
and starts the sketch with `render-scale=1&still-route`. The steady result records the view size,
pixel ratio, mode, capabilities, camera pose and start options, and the run fails if any differs
from the web side.

The native build is the live APK `target/ws4/live-debug.apk` (148,317,792 bytes), SHA-256
`a08e74fcbbcd730ba5e6b2303dee4570c03326168599faabf7e0e3d2d5ba7869`, built from that committed tree
with `build-android-lib.ts --live --abi arm64-v8a --reuse-native`. Its staged assets are `boot.js`
SHA-256 `2b6b108e...`, `sketch.js` `2ee3aae1...`, `worker.js` `3a478179...` and native core
library `libnull3d_native.so` `99dd4758...`, each equal to the frozen export's copy and packaged
in the APK. The native core library and the web core were built from the same crates at the
commit, and the frozen export's single-build wasm matches core `0ebc8cd5...`.

Baseline: `web/phone-steady.mjs` on Google Pixel 9 and Samsung Galaxy S25, Android 17.0, Chrome
152, served from the frozen export through BrowserStack Local, seven pairs of 60 s per phone, with
a fresh Automate session for every run (`--session-runs 1`). A session that runs several 60 s
windows heats the device and its frame time climbs: on the Pixel 9 the first two windows measured
68.0 and 68.2 ms, the third 85.7 ms and the fourth 100.0 ms, and the next session repeated the ramp
(68.3, 68.1, 76.0, 89.6, 89.3 ms). The paired harness gives every run a fresh session too, so the
baseline uses one session per run to measure the same noise. The old per-run series has an about
8-minute cycle (lag-4 autocorrelation about -0.5 and lag-7 about +0.3 on both phones), and 120 s
and 180 s block averages did not lower the ratio spread (rolling sample SD 15-22%), so longer runs
are not the lever. If a phone's own sample standard deviation `s`
of the pair ratios exceeds 5%, the section 8 rule needs more pairs: the pre-stated escalation is
`N = max(7, ceil(21 * (s / 0.10)^2))` total pairs, which reproduces the section's 21-pair figure
at a 10% SD for 97% both ways. `--resume` adds pairs to the record.

Native against web: `web/phone-paired.mjs` on both phones, Android 17.0. Odd pairs run native
first and even pairs web first; each run has a fresh process or page load and its own session (App
Automate for the native app, Automate Mobile for Chrome), one session at a time. The pair count is
the larger of 7 and the baseline's escalation `N`. Frame time ratio is native over web. The native
build passes when the median pair ratio is 1.05 or less. The median, mean, population and sample SD
and median standard error are reported, and the verdict is reported beside them. The harness checks
that both builds drew the same sizes, preset, threads, draw path and camera pose, and fails
otherwise.

### Pixel 9 web-against-web result

The record is `results/frame-time-web-web-pixel9-pinned.json`, from 18 December 2026. The older
record `frame-time-web-web-pixel9.json` is the run at `da3dd650f` with the governor on and the route
unpinned. It stays as history, and it sets no pair count.

Seven pairs with a fresh session for each run gave the ratios 1.1076, 0.9143, 0.9801, 0.8066,
1.1715, 1.2005 and 1.2599. The median is 1.1076 and the mean 1.0629. The sample standard deviation
is 0.1664, which is 15.66% of the mean. No run failed. Frame times ran from 66.4 to 88.1 ms. Both
sides of a pair are the same page, so the median's distance from 1 is noise: its standard error is
about 0.079.

One complete pinned run came before it: seven pairs in two sessions of seven runs, with no failed
run. Its ratios were 0.9977, 0.8571, 1.1217, 1.2575, 0.8967, 1.0030 and 1.0142, with a median of
1.0030 and a sample standard deviation of 0.1350 (13.2% of the mean). The formula below would have
given 39 pairs from it. The change to one session per run came after that result was seen. The next
run wrote to the same file, so the raw record is lost, and these figures come from saved command
output. One session per run matches the native pairs, which already had it. It did not lower the
noise, and it raised the pair count from 39 to 59.

The very first pinned session, `d80a008b`, gave no pair. The harness refused its window because it
read the draw-call summary as a number. Commit `66867b42b` fixed that check.

### Galaxy S25 web-against-web result

The record is `results/frame-time-web-web-galaxys25-pinned.json`, from 19 December 2026. Seven pairs
gave the ratios 0.9183, 0.7721, 1.0492, 0.9269, 1.2980, 1.1536 and 0.7241. The median is 0.9269 and
the mean 0.9775. The sample standard deviation is 0.2047, which is 20.94% of the mean, and the
standard error of the median is about 0.097. No run failed. Frame times ran from 43.0 to 76.7 ms.

The phone slows down as it warms, inside a window and not only between windows. Run 4 fell from 26
frames a second to 10 after 17 seconds. The older S25 record, at `da3dd650f`, had the governor on and
sets no pair count.

### Frame pacing on the Galaxy S25, stated before its first native pair

Chrome on the Galaxy S25 shows a new frame at most once every 33.3 ms. All 14 baseline runs report a
refresh rate of 30 Hz, and the shortest step between two frames is 33.2 ms. Each Chrome frame
therefore lasts 33.3 ms or a multiple of it. The native app can be given 60 or 120 Hz on the same
phone, so its steps can be finer. On the Pixel 9 both sides run at 60 Hz.

The coarser steps can only make Chrome's frames longer, so they can favour the native side. The
verdict rule does not change, because it compares what a player gets on that phone. The record
keeps the refresh rate and the spread of frame steps for both sides of every pair, and the result
will report them beside the median. If the S25 passes and the native side ran at a higher rate, the
result will say that the pacing may have helped. It will not claim that the engine's own work is
faster. The GPU times cannot settle that point. On the native side a frame's span also covers the
wait behind the frame before it, so the two spans do not measure the same thing.

### The pair count, settled before the first native pair

The formula takes `s` as the sample standard deviation of the pair ratios, as a plain number and not
as a share of their mean. The harness reads the same field. For the Pixel 9, `s` is 0.16641464, so
`21 * (s / 0.10)^2` is 58.16 and `N` is 59. The share of the mean, 15.66%, would give 52, so the
plain number is also the stricter choice. For the Galaxy S25, `s` is 0.20467228, so the formula
gives 87.97 and `N` is 88.

The statement above can be read in two ways, because it names `N` beside the baseline's `--resume`.
This is the reading in use: the seven-pair baseline measures the noise and fixes `N`, and `N` counts
the native-against-web pairs, whose median carries the verdict. Section 8 asks for seven baseline
pairs, and then for more pairs where the noise is high. The margin stays at 1.05 and the statistic
stays the median. The pass stops at `N` pairs, whatever the figures on the way show. The second reviewer agreed with this
reading before the first native pair. The spread of the native pairs never changes `N`. It is
reported beside the verdict, with the standard error of the median, because seven pairs measure `s`
only loosely.

Changes to `phone-paired.mjs` before the first native pair:

- A pair fails when either window's measured length is more than 2% away from 60 s.
- A native run fails when the app handed fewer than 98% of its drawn frames to the display. The
  native present runs after the frame's submit, so two quick frames can share one present. An
  emulator trial drew 86 frames and presented 46.
- Each side reports its own phone model and Android version, and a run on another model fails.
- A native run fails after 120 s when the app has logged nothing. Every failed run keeps its log, and
  the good run of a failed pair stays in the record as set aside.
- `--stop-after` ends a chunk of pairs, and `--resume` goes on from it. The verdict is written only
  when all `N` pairs are done and a baseline set `N`.
- The pair count must equal `N`, so a finished record cannot grow.
- Both builds count one draw call for each direct and each indirect draw, so the 5% draw-call check
  compares equal things. Triangles do not compare. Chrome adds the triangles of the draws culled on
  the GPU, which `culled-counts.ts` reads back on one frame in 11. The native replay draws the
  indirect draws outside that counter, so its figure holds the direct draws alone.

A native-only trial window on the Pixel 9 checked the log path first. It has no web partner and no
part in the verdict. App Automate session `09a3a764` gave its first log lines within 2 seconds. The
app drew 769 frames in 60.007 s (78.03 ms), and it handed 773 to the display from just before the
window to just after it. Its mean was 652.0 draw calls a frame, between 528 and 776, which equals
Chrome's range on the same phone.

One trial pair then ran the whole program on the Pixel 9, declared as uncounted before it started.
Native took 77.30 ms a frame and Chrome 69.20 ms, a ratio of 1.117. The [clock error](#an-error-in-the-clock-of-these-records-found-later) made this ratio too high, by about 0.008 if its Chrome run is like the
others. It went to a scratch file, and
the counted record starts empty after it. The harness did not change between the two.

### The Pixel 9 native series is paused at 8 of 59 pairs

The counted Pixel 9 series started at 18:39 on 19 December 2026 and paused at 19:45, after pair 8.
The team lead paused it for scheduling. Other work waited for the same phone slot, the 51 pairs left
take about five hours, and the search for the cause of the native frame time needs the slot first.
The pause is no verdict and no early stop. No pair was on a phone when the loop stopped. The record,
the 59 pairs, the limit of 1.05, the statistic and the app stay as they are, and the figures so far
decide nothing.

If the search finds no fix, the series goes on from pair 9 with the same app. If a fix changes the
app, the eight pairs stay in the repository as a partial record. A new test is then stated before
its first pair, and it starts at pair 1 with the same `N`, limit and statistic.

Two attempts in the eight pairs were refused and run again, and both are in the record. In pair 4
the app lost the screen partway through the window. In pair 5 the app failed at start-up, because
Android still held its drawing window for an earlier connection. The rerun of pair 4 overwrote the
device log of the refused attempt, so only its figures remain. From pair 9, each chunk writes its
logs to a folder of its own.

### Why the native frame was slower on the Pixel 9

The app was slower because of one default of Dawn, the graphics library. Dawn's setting
`use_spirv_reconvergence_mode` gives each shader a strict rule for how a group of pixels comes back
together after a branch. With the rule on, the Creek frame takes about 77 ms on the Pixel 9. With it
off, it takes about 66 ms. The extra time is in the pixel shaders. The main drawing step ends at 29.1
to 29.8 ms with the rule on and at 22.2 to 22.6 ms with it off.

All runs in this section are uncounted. They lie between the counted pairs and the new test, they use
diagnostic copies of the app except the last one, and no figure from them enters a verdict. Each run is one window of 60 s
on a Pixel 9 with Android 17, with the conditions of the counted pairs. The frame time is the seconds
divided by the frames.

| Run | Session | Phone | Rule | Frame time |
| --- | --- | --- | --- | ---: |
| trace only | `c2fb09a4` | not logged | on | 77.43 ms |
| time of each drawing step | `8b5d6a9e` | E | on | 77.24 ms |
| no GPU timing | `21e44b32` | E | on | 76.52 ms |
| list of passes and objects | `f43fba2a` | D | on | 77.49 ms |
| other present mode | `3a27c451` | C | on | 77.84 ms |
| driver memory checks off | `187cc375` | A, hot | on | 92.20 ms |
| rule off | `6e7f91ed` | A | off | 66.54 ms |
| control | `bd660b43` | B | on | 76.75 ms |
| driver memory checks off for uniform data | `d0f9fd73` | C | on | 77.13 ms |
| rule off, repeat | `13636598` | D | off | 66.25 ms |
| control, repeat | `426cdb32` | C | on | 77.13 ms |
| rule off, color-read extension off | `2ee7ada1` | A | off | 66.03 ms |
| the app with the change below, no diagnostics | `1d3d3dc2` | not logged | off | 65.76 ms |

The letters name the phones. The logs hold no serial number, so a phone is known by the time it was
last started. The runs that logged it used five phones, and phone D ran both ways. The GPU clock read 940 MHz in every run
that logged it except the hot one, where it fell to 649 MHz. That run decides nothing.

What the runs rule out:

- The processor is not the limit. The next frame is always submitted before the GPU ends the last one,
  and the GPU is never idle.
- GPU timing, the present mode, the driver's memory checks on uniform data and the color-read extension
  do not explain the gap. The memory checks stay on.
- The app and Chrome record the same passes, formats and samplers. The app makes two more shaders and
  three more small textures, for probes and for one table.

Why the rule was on: Dawn turns it on when a program gives it no list of features, and the app gives
none. Dawn added it in July 2026 as a trial. Chrome 152 passes its own list, and its source leaves the
rule off. The page `chrome://gpu` lists the rule as on, because that page starts a copy of Dawn without
Chrome's list. It shows Dawn's own defaults, and they turn the rule on for the Pixel 9, the Galaxy S25
and the Galaxy S24.

The rule protects operations that compare or share values between nearby pixels. null3D's shader builder
refuses the sharing operations (subgroups), and the engine does not ask the device for them. The rule
can also affect how pixels are compared after a branch, so the pictures below were needed.

Chrome was then timed on the Pixel 9 with the rule set by a start option. Each arm had two windows of
60 s, each in its own session.

| Chrome | Frame times |
| --- | --- |
| rule forced on | none; the GPU was lost in 3 of 3 sessions |
| left alone | 67.49 and 66.97 ms |
| rule forced off | 68.57 and 68.27 ms |

The [clock error](#an-error-in-the-clock-of-these-records-found-later) made all four times too short, by
about 0.6% if they are like the other Chrome runs on this phone.

The meaning of each outcome was written down before the last two arms were read, but after the first
was known. The two means differ by 1.7%, inside the stated 5%. This supports the reading that Chrome runs
without the rule. It is no full proof. The forced-on arm never gave a time, so no Chrome run shows what
the rule costs there. Each arm is only two runs, and the phones were not identified. One more session of
the left-alone arm, `c84e6a88`, gave no figure. The engine on its page did not start within 900 s, while
the computer that served it was at a load of about 50.

### The change, and its pictures

The app now turns the rule off when it creates its GPU device. Chrome's behavior does not decide this.
The app is faster without the rule, and its pictures do not change. A later Dawn version splits the
setting into two names and would ignore the old one. The Android build therefore stops when the Dawn
library does not know the name.

The pictures come from the counted app's commit, `30c41fd26`, with this one change. The APK has SHA-256
`3c3df777f035157029e50ec0f6005c27396931c586a64399f3f627525b76c383`, and only the host library in it
differs among the native libraries. The pass rules were written down before the first picture.

| Phone | Session | Judged against | Verdict | Against the saved picture with the rule on |
| --- | --- | --- | --- | --- |
| Pixel 9 | `c27b2d63` | its Chrome reference, one-machine limits | passed: 0.000% past the threshold, mean 0.001 | identical |
| Galaxy S25 | `90c3caf6` | its Chrome reference, one-machine limits | passed: 0.000% past the threshold, mean 0.002 | identical |
| Galaxy S24 | `df72fd63` | the Pixel 9 picture, the S24 limits | refused, as before: 0.393% past the threshold, 0.144% allowed | identical |

The S24 was refused with the same figures before the change, so the change neither causes nor cures that
fault.

One Creek frame is thin evidence for a setting that touches every shader. So the team lead asked for
terrain, splats and vegetation-wind too, before the commit. The rules were added before the first of
these pictures. Each app is the same commit and change, with the scene files of the accepted runs.

| Scene | Phone | Session | APK SHA-256 | Against its Chrome reference | Against the saved picture with the rule on |
| --- | --- | --- | --- | --- | --- |
| terrain | Pixel 9 | `9889554b` | `6d084344...` | passed: 0.000%, mean 0.000, largest difference 0 | identical |
| terrain | Galaxy S25 | `b191fa57` | `6d084344...` | passed: 0.000%, mean 0.000, largest difference 1 | identical |
| splats | Pixel 9 | `1066867d` | `43b83dec...` | passed: 0.000%, mean 0.000, largest difference 0 | identical |
| splats | Galaxy S25 | `080b0371` | `43b83dec...` | passed: 0.000%, mean 0.000, largest difference 0 | identical |
| vegetation-wind | Pixel 9 | `c0e0c89a` | `b1bf3e55...` | passed: 0.000%, mean 0.000, largest difference 1 | identical |
| vegetation-wind | Galaxy S25 | `e626cb65` | `b1bf3e55...` | passed: 0.000%, mean 0.000, largest difference 1 | identical |

The percentages are the pixels past the threshold, and the differences are levels of 255. Each picture
is one held frame at the Low preset. No moving scene and no other preset was compared.
The vegetation-wind rows show the old ground of that demo. [What main changed since](#what-the-merge-of-main-at-032-changed) says more.

The first pass rules also asked for an emulator picture under its unchanged limits. The team lead
dropped that condition for this change, because the picture cannot test it. The host-GPU emulators
draw on the GPU of an Apple M3 Max, which offers neither extension behind the rule. Dawn therefore
keeps the rule off there with or without the change. The app that ships still gets its normal
emulator check.

### The PowerVR setting, and its picture

The app also turns on Dawn's `vulkan_relax_max_inter_stage_shader_variables`. [The port
guide](../../../.dev/native-port.md#the-webgpu-binding) gives the reason. The pinned Dawn source reads
the setting in one place, behind a test for PowerVR, so the Pixel 9's picture must not change.

The app is commit `51831cee1` with this one change. Its APK has SHA-256
`a412f340da8ba5949ef97396f486956802c12a6e2e3378b2110ccad87fadaa1e`. One held frame on a Pixel 9,
session `fa69aa48`, differs in 0 bytes from `results/pixel9-native-creek.png`. That is the accepted
picture of this scene, from an app without the setting. The log names no GPU error.

The test did not go as it was written, in two ways:

- **The reference was changed after the run.** The written test named `results/pixel9-live-app-low.png`.
  The new picture differs from that file in 469,558 of 1,555,200 color values, by 62 levels at most. So
  the test failed as it was written. The file comes from an older app, so it was the wrong one to name.
- **A build that the test asked for was skipped.** For a picture that differs, the test asked for a
  second app from the same commit without the change, and a picture from it. That app was not built. The
  reason: the accepted picture already comes from an app without the setting, and the new picture equals
  it. But that app is from an earlier commit, `025a479bd`, so no pair of pictures from one commit
  exists.

The message of commit `8eb079861` says that the named file shows an older Creek scene. That is wrong.
Both files show the same scene and were judged against the same Chrome picture. The likely cause of the
difference is the rounding of the scene's color. The run record of the older app holds no measured
rounding, and the two newer ones hold `toward-zero`. Commit `bea0c53c2` added that measurement between
them. No build tested this cause alone.

No phone with the PowerVR driver that needs the setting has run the app.

### The counted Pixel 9 series ends at 8 pairs

By the rule stated with the pause, a change to the app ends the counted series. It ended at 8 of 59
pairs, and it has no verdict. The eight ratios are 1.1250, 1.1552, 1.2193, 1.2868, 1.1894, 1.1505,
1.0346 and 1.1178. Each is 0.006 to 0.012 too high, by the [clock
error](#an-error-in-the-clock-of-these-records-found-later) described above. They are kept in `results/frame-time-native-web-pixel9-partial.json`, with the two
refused attempts. The new test starts at pair 1, with the same 59 pairs, limit and statistic, once the
app's other open changes have landed. Its commit and APK are stated before its first pair.

After the series ended, the folder of the served pages was made relative in this record, in the four
web-against-web records and in `phone-web.mjs`, which writes it. The full path named a personal home
folder. No figure changed. The hashes stored in the partial record are those from before this edit. The
new ones are `29f3b6c8...` for `phone-web.mjs`, `54afe4d1...` for the Pixel 9 pinned baseline and
`7ab0f8a2...` for the Galaxy S25 pinned baseline.

## A1 Pixel 9 live engine picture test, stated before the run

This test is stated before any BrowserStack session for the Pixel 9 live engine picture. No cloud
session has run for it. creek-reviewer approves this statement before the first cloud run.

The source commit for the app and the engine pages is
`cd32437d158d83ccc277a0c9e5e8b7c30018517b`. Its live APK is built for 64-bit ARM from that
commit and has SHA-256 `a1fbe132f7ff5cbe82272bb9bcb8c39185d89d160db083a38571e217307dea26`
(146,009,348 bytes). `unzip -l` shows `lib/arm64-v8a/libjsc.so` and
`lib/arm64-v8a/libnull3d_native.so` and no other ABI. The APK was checked at this head with the
capture mode and the capture pixel-ratio override. The pixel ratio branches and capture flag have a
JVM unit test: `PixelRatioTest` checks finite positive overrides, zero, negative, NaN and infinite
fallbacks to display density, and fixed ratio 1 only in capture mode. On the workspace host-GPU
emulator at its default physical density, the override gave the same PNG and RGBA hashes as the
accepted density-160 capture, so the Pixel 9 test needs no density change. The engine core is
`packages/engine/dist/wasm/single/null3d_bg.wasm` with SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`.

The expected Chrome reference and the app run both use the same engine pages and core as source
commit `363e34573`, from which the engine pages and core are unchanged (`git diff --name-only
363e34573..HEAD -- packages examples` is empty). The test scripts and this note were added in
later commits, so the served engine pages and core are identical. The reference's `.json` names
the checkout commit that ran the browser script and records the same core hash, as the earlier
Pixel 9 reference did.

| Item | Value |
| --- | --- |
| Native address | the live app starts `dev.null3d.nativehost.live/.CreekActivity` with the capture extra `--ez capture true`; `boot.js` creates the engine with `sketch: 'https://appassets.androidplatform.net/sketch.js'`, `preset: 'low'`, `hold: 1`, `input: false` and `maxPixelRatio: 1` |
| Chrome address | `https://bs-local.com:7431/bench/native-h2/creek-frame/web/reference-phone.html?demo=creek&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`, served through BrowserStack Local from the checkout, with no recorder |
| Chrome profile | the narrowed adapter profile of `reference-phone.html`: features `core-features-and-limits`, `rg11b10ufloat-renderable`, `texture-compression-etc2` and `texture-compression-astc`; limits `maxStorageBufferBindingSize` 134217728 and `maxBufferSize` 268435456; canvas format `rgba8unorm`. The page fixes `devicePixelRatio` at 1 |
| Preset and hold | Low preset, held at 1 second, no governor |
| Picture | 960 x 540 canvas at pixel ratio 1, both pictures |
| Draw path | indirect; the app and the reference script both require `held.directDraws === false` and the WebGPU tier |
| Limits | the repository's one-machine limits: at most 0.1% of pixels past color threshold 0.1 and mean at most 1 level of 255; each 32 x 32 tile at most 1% past the threshold and mean at most 1; neither picture blank. The limits are unchanged |
| Reference picture | `bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png`, with `.json`, from Chrome on a Google Pixel 9 on Android 17.0, WebGPU, two fresh loads that must agree, and the same-session canvas versus read-back class check; if the two are exactly identical on the Pixel 9, the saved-evidence `readBackDelta` check against the same-core desktop pair must also show not read-back |
| Native picture | `bench/native-h2/creek-frame/results/pixel9-live-app-low.png`, with `pixel9-live-app-run.json` and `pixel9-live-app-log.txt` |
| Later reference for the controls | `bench/native-h2/creek-frame/results/reference-chrome-pixel9-live-later.png`, from the same Chrome page on the same Pixel 9 at hold 1.0166667 |
| Invalid GPU call control | a second App Automate session with `--ez capture true --ez invalid_call true`, recorded in `pixel9-live-invalid-call.json`, `pixel9-live-invalid-call.png` and `pixel9-live-invalid-call-log.txt` |

How the native picture is written and pulled:

- Capture mode lays out a 960 x 540 SurfaceView, overrides the page pixel ratio to 1, runs the held
  frame and waits for `NULL3D_CREEK_SCENE_OK`. The page requires the held time to equal 1, WebGPU
  tier, `directDraws` false, canvas and CSS size 960 x 540 at ratio 1, and new frame,
  surface-present and failure deltas of at least 1, at least 1 and 0 from before engine start.
- `CreekActivity.captureLiveFrame` copies the SurfaceView's latest queued canvas buffer into a
  960 x 540 bitmap with PixelCopy. It makes alpha opaque, hashes those RGBA bytes and encodes the
  same buffer as an 8-bit RGB PNG. It writes `creek-live.png` to the app's external files folder
  `/storage/emulated/0/Android/data/dev.null3d.nativehost.live/files/creek-live.png` and to its
  internal files folder, then logs `NULL3D_CREEK_CAPTURE_PICTURE` with width, height, path,
  method, `sha256`, `pngSha256` and color count.
- `pixel9-live-app.mjs` starts the App Automate session with the `appium:optionalIntentArguments`
  `--ez capture true`, waits for the capture marker and (with `--invalid-call`) the control marker
  and `NULL3D_CREEK_CONTROL_OK` in the live logcat. It copies the PNG with Appium's legacy
  `pull_file` route from `/sdcard/Android/data/dev.null3d.nativehost.live/files/creek-live.png`,
  with `/storage/emulated/0/...` and `@dev.null3d.nativehost.live/files/creek-live.png` as
  fallbacks. App Automate keeps `adb_shell` disabled and its UiAutomator2 driver has no
  `mobile: pullFile`; the legacy route is the one that works there. The script writes the pulled
  bytes to `--out`, re-hashes the PNG and its opaque RGBA form, requires both to equal the app's
  logged hashes, checks the held-frame gates, and records the session and picture facts.

Exact commands for the cloud runs, one at a time after approval:

1. Environment setup on the computer that serves the checkout: make the dev certificate if it is
   absent with `bun run dev-cert`, serve with `NULL3D_PORT=7430 bun run dev` (HTTPS on 7431), and
   start the tunnel with
   `~/.cache/null3d/browserstack-local/BrowserStackLocal --key "$(cat ~/.browserstack)" --local-identifier creek-pixel9-live`.
   The dev server and tunnel need only the repository and the record's engine core.
2. Capture the Pixel 9 Chrome reference and its later frame with BrowserStack Automate Mobile:
   `node bench/native-h2/creek-frame/web/pixel9-reference.mjs --dry-run` starts no session;
   then
   `node bench/native-h2/creek-frame/web/pixel9-reference.mjs --base https://bs-local.com:7431 --local-id creek-pixel9-live --record target/native-h2/creek-frame/low --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png`
   and
   `node bench/native-h2/creek-frame/web/pixel9-reference.mjs --base https://bs-local.com:7431 --local-id creek-pixel9-live --record target/native-h2/creek-frame/low --hold 1.0166667 --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-live-later.png`.
   Each run opens the preflight page first, checks the record's features and limits, then loads the
   reference page twice, captures `canvas.toBlob` after the held frame, checks the two loads and
   the canvas against read-back class (with the exact-identical saved-evidence fallback on the Pixel
   9), and ends its session. The script requires WebGPU tier, indirect draw path, hold time,
   960 x 540 and ratio 1 for each held frame.
3. Capture the Pixel 9 live picture through BrowserStack App Automate:
   `node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --app platforms/android/live/build/outputs/apk/debug/live-debug.apk --dry-run`
   starts no session and checks the account, plan, free session, device, APK and engine;
   then
   `node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --app platforms/android/live/build/outputs/apk/debug/live-debug.apk --reference bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png --out bench/native-h2/creek-frame/results/pixel9-live-app-low.png --run bench/native-h2/creek-frame/results/pixel9-live-app-run.json --log bench/native-h2/creek-frame/results/pixel9-live-app-log.txt`.
   This uploads the APK, launches the capture intent on the Google Pixel 9 Android 17.0 device,
   pulls the PNG, checks the hashes and held gates, ends the session, and writes the run record.
4. Capture the invalid GPU call control with a second App Automate session:
   `node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --app platforms/android/live/build/outputs/apk/debug/live-debug.apk --invalid-call --accepted-run bench/native-h2/creek-frame/results/pixel9-live-app-run.json --out bench/native-h2/creek-frame/results/pixel9-live-invalid-call.png --run bench/native-h2/creek-frame/results/pixel9-live-invalid-call.json --log bench/native-h2/creek-frame/results/pixel9-live-invalid-call-log.txt`.
   The app makes one invalid WebGPU texture call inside a validation error scope. The result and
   log must show `validationErrors > 0` (expected 1), `detected: true`, `GPUValidationError` and
   `NULL3D_CREEK_CONTROL_OK`, and the picture PNG and RGBA hashes must equal the accepted picture.
   The accepted picture and limits are unchanged.
5. Judge the picture without custom limits:
   `node bench/native-h2/creek-frame/web/compare.mjs bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png bench/native-h2/creek-frame/results/pixel9-live-app-low.png --diff bench/native-h2/creek-frame/results/pixel9-live-vs-reference-diff.png`.
6. Run all controls under the same one-machine limits:
   `node bench/native-h2/creek-frame/web/live-controls.mjs --reference bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png --picture bench/native-h2/creek-frame/results/pixel9-live-app-low.png --later bench/native-h2/creek-frame/results/reference-chrome-pixel9-live-later.png --run-record bench/native-h2/creek-frame/results/pixel9-live-app-run.json --invalid-call bench/native-h2/creek-frame/results/pixel9-live-invalid-call.json --pinned-record target/native-h2/creek-frame/low-pinned --label "the Pixel 9 live engine picture" --out bench/native-h2/creek-frame/results/pixel9-live-controls.json`.
   The reference itself and the named picture must pass. A black picture, black against black, red
   and blue swapped, a shift of one pixel, the frame one step later, the missing draw from the
   pinned record and the invalid GPU call must all be refused or detected as right. The checker
   exits nonzero if a control result, log, picture hash or recorded hash is missing or changed. The
   missing-draw control needs the local player and pinned record at `target/native-h2/creek-frame/`.

   The missing draw is the smallest one that the check refuses, in the sense that every demo uses:
   the fewest changed pixels among the draws that the limits refuse and that change at least one
   pixel by more than 16 levels. It comes from the record's `draws.json`. The test first named the
   bloom draw of the A0 record, which was lost. The requirement owner then chose this draw in its
   place.

   One replay is no proof, because a GPU draws the same record in several slightly different ways.
   This rule was written down on 19 December 2026 before the judged runs that use it. The reviewer
   then found that an odd picture could win the replays without the draw. So the turns and the two
   checks against `draws.json` were added, before the judged rerun:

   - The replays run one after another: 7 of the whole record and 7 without the draw, in turns.
   - At least 4 of each 7 must be byte-identical. If not, there is no picture and the control fails.
   - The agreed picture of the whole record must equal the record's `web.png` byte for byte.
   - The agreed picture without the draw must be refused, with no validation error in any replay and
     different call counts in every replay. It must equal the picture that `draws.json` holds for
     that draw, byte for byte.
   - The script does not start with a `draws.json` in which a visible draw has fewer than 2
     byte-identical replays.
   - The record keeps the hash, the count and the verdict of every picture seen, the odd ones too.

   `web/smallest-draw.mjs` applies the same 4 of 7 to the whole record. It then replays each draw
   with a visible change until 2 pictures are byte-identical, 5 times at most, and takes the draw's
   figures from that picture. A draw with no 2 that agree gets 7 more replays, once, of which 4 must
   agree. This second step was added after the first 5 replays of one draw all differed, and before
   that draw was replayed again. The script fails when a draw has no agreed picture after it.

   The rule can hide a fault that comes and goes. Up to 3 of 7 replays can give a wrong picture and
   the control still passes. Those pictures stay in the record, with their verdicts, and a reader
   must look at them. The rule is only for the replays of the missing-draw control on an Apple M3 Max. A
   phone's picture is judged as it was captured, under the same limits, with no second try. A refused
   picture of the native app is never excused by the several pictures of one record.
7. A person who did not build the change looks at the Pixel 9 reference and the Pixel 9 live
   picture side by side, and at the difference picture, then records their name, role, date and
   whether the look matches. This is required before the Pixel 9 picture counts as passed. By the
   owner's decision of 19 December 2026, a separate reviewer agent makes this look in place of a
   person, and the record must say that an agent looked.

The expected evidence files are `pixel9-live-app-low.png`, `pixel9-live-app-run.json`,
`pixel9-live-app-log.txt`, `reference-chrome-pixel9-live.png` and `.json`,
`reference-chrome-pixel9-live-later.png` and `.json`, `pixel9-live-invalid-call.png`,
`pixel9-live-invalid-call.json`, `pixel9-live-invalid-call-log.txt`, `pixel9-live-vs-reference-diff.png`,
`pixel9-live-controls.json`, and a non-builder look record or page.

### A1 Pixel 9 live engine picture result (controls complete; non-builder look open)

The Pixel 9 references and live picture ran at checkout commit
`40773d9605212af7fe8d66d03e8d11624965f137` with the approved APK
`a1fbe132f7ff5cbe82272bb9bcb8c39185d89d160db083a38571e217307dea26` (source
`cd32437d158d83ccc277a0c9e5e8b7c30018517b`, core
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`). The picture passes the
one-machine limits against the Pixel 9 Chrome reference. The controls record is complete, including
the invalid GPU call control. The non-builder look is the one remaining open item.

The pre-stated missing-draw control named the bloom draw because the A0 scan
`results/low-pinned-draws.json` had line 5569 as the smallest visible draw that the check refused:
26,059 pixels changed, 4 past the 16-level threshold, largest 19, tile 128,224 mean 1.09. The
original `target/native-h2/creek-frame/low-pinned` fixture was missing from this worktree at the
start of the run. The requirement owner ruled that the control takes the smallest visible draw that
the one-machine check refuses on the regenerated pinned record. Visible means at least one pixel
past the 16-level threshold, and smallest means the fewest changed pixels, as for the add-on demos.
The proof is for that fault size and not smaller.

- **Reference at hold 1 (Automate Mobile session `b1b57b81`).** The preflight passed, two fresh
  loads were byte-identical, and the PNG SHA-256 is
  `4e2d08690ea294347b1b4c5e7b21884ce4e759617d01f78d573bb213882c2149`, the same file as the earlier
  accepted Pixel 9 reference. The same-session canvas and read-back pictures were exactly identical
  (differ 0%, mean 0, max 0). The saved-evidence `readBackDelta` check against the same-core desktop
  pair passed: `matched: false`, correlation `0.0293`, candidate-to-screen mean `0.3448`,
  candidate-to-read-back mean `0.3930`; the pair paths, hashes and cores are in
  `reference-chrome-pixel9-live.png.json`. Evidence: `reference-chrome-pixel9-live.png`,
  `reference-chrome-pixel9-live.png.json`, `reference-chrome-pixel9-live-log.txt` and the second,
  device and read-back pictures.
- **Later reference at hold 1.0166667 (session `ba44ba28`).** The two loads were byte-identical,
  held time 1.0166667, frame 63, WebGPU and indirect draw path; class fallback passed with
  saved-evidence correlation `0.0236`. PNG SHA-256
  `0e56c08976ef10c5e3f395a1314cd16936815c8db55f9b8b0e29975acb919dde`. Evidence:
  `reference-chrome-pixel9-live-later.png`, its `.json` and
  `reference-chrome-pixel9-live-later-log.txt`.
- **First reference session (`64a1e2d2`).** The old same-session threshold refused its candidate
  even though the candidate matched the accepted reference hash and both loads agreed. Its evidence
  is kept as `reference-chrome-pixel9-live-64a1e2d2.json`, `...-log.txt`, `-device.png`,
  `-load-1.png`, `-load-2.png` and `-load-1-read-back.png`.
- **Live picture (App Automate session `7c597e56`).** The app was uploaded from APK `a1fbe132…` as
  `bs://4310e7047ea35cf7a09a79da2f82f0f691784369`. The log shows hold 1, frame 61, WebGPU,
  `directDraws: false`, canvas 960 x 540 at ratio 1, and present deltas of 1 frame, 1 surface
  present and 0 failures. Picture PNG SHA-256 is
  `b88f3d7c6368fdc43aff905cd4f8f5071392209db0bd89dcedc97bcc2cc8c8b6`, RGBA SHA-256 is
  `ddf82f613ac98550aad8caa17d0c0e0be116ecdc50b4ef64e20b1ba471ebada6`, colors 81068. Evidence:
  `pixel9-live-app-low.png`, `pixel9-live-app-run.json`, `pixel9-live-app-log.txt`.
- **Judge.** `pixel9-live-compare.txt`: mean 0.3155 of 255, max 62, 63.483% of pixels differ by at
  least one level, 2.504% by more than 1, 0.067% by more than 4 and 0.005% by more than 16. The
  verdict is passed: 6 of 518,400 pixels past the threshold (0.001%, limit 0.1%), mean 0.431 (limit
  1), max 62, and no tile past its limits. Evidence: `pixel9-live-compare.txt`,
  `pixel9-live-vs-reference-diff.png`, `pixel9-live-vs-reference-side-by-side.png`.
- **Controls.** `pixel9-live-controls.json` runs all controls under the one-machine limits with
  `live-controls.mjs`, by the replay rule of step 6. The reference itself and the live picture pass;
  black, black against black, red and blue swapped, a one-pixel shift, the frame one step later (38
  tiles), the missing draw and the invalid GPU call are refused or detected as right. All entries
  are `right: true`. The missing draw is line 4649, the `drawIndexedIndirect` of pass 181. Without
  it 224 pixels change, 120 of them past the 16-level threshold, the largest difference is 93, the
  calls are `DIFFERENT`, and 2 tiles are refused, the worst at 576,96 with 1.367% of pixels and a
  mean of 1.48. In the judged run on 19 December 2026 at 21:03, 4 of 7 replays of the whole record
  agreed byte for byte, which is the least that the rule allows, and their picture equals `web.png`.
  The 3 odd ones changed 4, 9 and 15 pixels, by 4 levels at most, and all 3 pass. Without the draw 5
  of 7 agreed, with the picture of the table of draws. The 2 odd ones changed 226 and 556 pixels,
  and both are refused. The load average of the computer was 43 to 45. An earlier judged run, at 18:27
  and before the turns and the table checks, had 5 of 7 for both.
- **Regenerated fixture provenance.** `target/native-h2/creek-frame/low` and `low-pinned` were
  absent at the start of this run. They were regenerated at commit `025a479bd` with the documented
  process: HTTP dev server on port 5193, `web/record.mjs`, then `web/pin.mjs`; the player
  was built with `scripts/build-host.sh`. The record `low` has trace SHA-256
  `430acd3c189aff7d165efc0f087d643548dbd42881b8d959cd6d3ecc8fdfeeaf`, `blobs.bin`
  `5730bfca725cb6efaafbaddc410e2702ad9cb4bc099cc1819fc30b6ff1de69ac`, `web.png`
  `9a0846cefcb9232a1fe56f7ddfce02fd1f78681da7f39b26345cfca9176f8351` and picture RGBA
  `66b896e429f07dff0f1d772ad24421405a2ab5f960e13b57c97806b4e66ed301`. The pinned record has
  trace `b1a5972bfe1abd365dffd8350156fff0e2bd52b06ae91911a047b6fb1e118cce`, blobs
  `30af7f9dae04ae18a9679309862c2d20711ed440ed4b05d10e43fbab2ebc38a3`, `web.png`
  `1dabf1b0da1b30820cab8ee1822e4e7259d5954200704e71fe1f972f3feb726c` and picture RGBA
  `d5e86ca42efe701d14e1318efcd4a12e10cd013a14a26870aa6bebdde3083825`; the player binary SHA-256
  is `128b852c632de3ba73169c35f8bd4a01d474251607f32f1ae06ac8174c0e38c4`. The full facts are in
  `results/low-regenerated-pinned-fixture.json`. A recording from a `git archive` export of
  `c6d9cf893` reproduced the A0 note's `blobs.bin` SHA-256
  `306cd3defbf0d094660547dbf624ab5e388b5655bd5913b24d2fa5539cd80cec` exactly; its trace differs
  only in call order (`cb4c2dcc…`) and its picture matches `reference-chrome-live.png` at mean
  0.006. Both the regenerated record and the export give the same bloom removal result: about
  24,151 to 24,159 changed pixels, none past the 16-level threshold, largest difference 8, worst
  tile 128,224 mean 0.879, accepted by the picture limits.
- **Smallest-draw scan.** On 18 December `web/smallest-draw.mjs` replayed the frame once without
  each of its 1,011 draws. In that scan 363 draws changed at least one pixel visibly, and the check
  refused 190 of them. On 19 December the script replayed those 363 draws by the rule of step 6.
  The final table is `results/low-regenerated-pinned-draws.json`, SHA-256
  `fe0f9beb2f9977c96f3b63620a24117949aa04ac800fa502c13e134e3d2680a5`. In it 286 draws change the
  picture visibly. The check refuses 186 of them and accepts 100. The other 77 showed a visible change
  only because the single replay had met a rarer picture of the frame. Four draws that the scan refused
  (lines 2266, 3772, 4448 and 4574) pass for the same reason. The reviewer's own replays give the same
  186 refused draws. The smallest refused one is line 4649 with 224 changed pixels, and the next are
  line 5262 with 233 and line 5348 with 258.
- **What passes.** 42 smaller visible draws pass the limits. The smallest is line 5417 (40 pixels, 7 past
  the threshold, largest 33) and the largest is line 5232 (220 pixels, 9 past the threshold). So the
  proof is for the line 4649 fault size and not smaller. The size does not mean that the check sees
  every draw above it: 58 visible draws change more than 224 pixels and still pass. Their changes are
  too faint for the threshold, or spread thinly over the tiles. The largest is line 2909, a draw of
  pass 163, with 31,156 changed pixels, 9 past the threshold and 36 levels at most. An earlier version
  of this result named line 4244, which has the fewest pixels past the threshold (1) but changes 1,095.
- **A draw that did not settle at once.** Line 5012 gave 5 different pictures in its first 5 replays,
  with 19,686 to 22,063 changed pixels, all refused. In the 7 that followed, 4 agreed on 19,686. All
  its pictures are in the table. The table was made with a load average of 10 to 70.
- **Invalid GPU call (App Automate session `a5bfc3e5`).** A second App Automate session used the
  uploaded app `bs://4310e7047ea35cf7a09a79da2f82f0f691784369`, the accepted APK `a1fbe132…`, with
  the `capture` and `invalid_call` intent extras at commit `025a479bd`. The log shows
  `validationErrors: 1`, `detected: true`, `errorName: GPUValidationError`,
  `NULL3D_CREEK_CONTROL_OK control=invalid-gpu-call`, and the captured picture PNG SHA-256
  `b88f3d7c…` and RGBA SHA-256 `ddf82f61…` equal the accepted picture. The result has
  `pictureUnchanged: true` and `right: true`. Evidence: `pixel9-live-invalid-call.png`,
  `pixel9-live-invalid-call.json` and `pixel9-live-invalid-call-log.txt`.
- **Remaining open item: non-builder look.** `results/pixel9-look.html` shows the Pixel 9 reference
  and live picture side by side, the difference picture and the picture data. By the owner's
  decision of 19 December 2026, a separate reviewer agent that did not build the change makes this
  look and records its name, role, date and verdict. The record must say that an agent looked, not a
  person. No look is recorded yet. The picture and
  controls pass; the non-builder look remains open.

### One record, several pictures

The calls and uploads of a pinned record are fixed, but the picture is not. This was found when a
controls run recorded 37,415 changed pixels for the draw at line 4649, against 224 in the scan. On
a Mac with an Apple M3 Max and macOS 26.2, the whole record of `low-pinned`, with no draw removed, gives its
`web.png` in most replays and a slightly different picture in the others:

| Replays of the whole record | Equal to `web.png` | Pixels that change in the others |
| --- | ---: | --- |
| 8, one at a time | 8 | None |
| 24, one at a time, every target read after the frame | 22 | Two other pictures (1 each) |
| 45, one at a time, the same with copies of the scene targets | 36 | 2,399 (3), 15 (2), 37,241 (1) and three other pictures (1 each) |
| 32, four at once | 18 | 5 to 23 pixels (10 replays), about 2,400 (2), 4,956 (2) |
| 32, four at once, uploads moved ahead of the passes | 24 | 6 to 105 pixels (5 replays), 2,399 (1), 4,956 (1), 37,241 (1) |
| 32, four at once, also a submit for each pass | 22 | 2 to 25 pixels (9 replays), 4,956 (1) |
| 32, four at once, also a submit before pass 181 | 22 | 1 to 52 pixels (8 replays), 2,406 (1), 37,241 (1) |
| 40, four at once, culling results uploaded, no compute pass | 25 | 1 to 322 pixels (13 replays), 2,399 (1), 37,254 (1) |

The second and third rows come from a scratch copy of the player that reads more back. The reviewer
used the unchanged player and counted 42 of 59. Other work ran on the machine during all of them,
with a load average of 10 to 34.

These points are proved by the logs:

- **The odd controls run is explained.** One pass at a time, the whole record gave the 37,241 pixel
  picture in 32 of 32 replays, and the record without line 4649 gave 37,415 changed pixels, 182 past
  the threshold, in 30 of 32. The two changes overlap, so 224 and 37,241 do not add up to it.
- **A correct replay can be refused.** The 37,241 pixel picture has 62 pixels past 16 levels, 35
  levels at most, and the one-machine limits refuse 2 of its tiles. This does not excuse a refused
  picture of the native app, and step 6 above states what the replay rule can hide.
- **Pass 181 depends on the state of the GPU.** The reviewer removed the draws of pass 193 and
  replayed the rest one at a time. Without a wait, 6 of 6 replays gave one picture. With a wait for an
  idle GPU before pass 181, 6 of 6 gave another, 45,171 pixels apart. This is the smallest case that
  repeats reliably.
- **The order of the culled instances is not the cause.** The pictures still vary when the culling
  results are uploaded and no compute pass runs.
- **The first pass that differs is a scene pass.** In the 101 replays whose targets were read, the
  shadow maps, the environment map and the reflection never differed. In the saved copy of the 37,241
  pixel picture, the color of pass 181 (the solid objects) differs and its depth is byte-identical.
  So the same surfaces show, and their shading differs. The other 8 odd replays of the 45 start in
  pass 193, which draws the transparent objects on top.
- **An idle GPU before pass 181 brings on the 37,241 pixel picture.** With a wait just before that
  pass it came in 5 of 7 replays, and with a wait at each scene pass in 6 of 7. Without a wait it came
  once in 45. A new submit at that place without a wait gave it once in 32, and `web.png` in 22.
- **The shading that differs uses screen-space derivatives.** This was tested without the draws of
  pass 193, with 2 replays a side. With all samplers held at the largest texture level and each
  derivative call multiplied by zero, the wait changes nothing. With the samplers alone held there, it
  still changes 21,290 pixels.

These points are not proved:

- **Why pass 181 varies.** One guess is the GPU's memory for the triangles of a pass, which makes it
  draw a large pass in parts. But pass 179 has 495,254 triangles and pass 180 has 735,260, and neither
  ever differed. No number of triangles was found at which the change starts: with the first 116 draws
  of the pass (456,442 triangles), the reviewer still got two pictures 20,023 pixels apart.
- **Whether smaller passes help.** With pass 181 cut in two or three, the large change did not come
  back, but small ones did. In two parts, 6 of 6 replays agreed here, and 2 of 12 were odd for the
  reviewer, by 574 and 896 pixels. In three parts, 1 of 4 was odd here, by 831 pixels, and 0 of 12 for
  the reviewer.
- **Why pass 193 varies.** Most odd pictures start there, and it has 267,292 triangles, far below that
  size. The cause is unknown.
- **Where the fault lies.** Chrome gave one of the odd pictures in one of 3 replays, seen on screen
  and not saved. Chrome and the replay program for macOS share Dawn, so the cause is in Dawn, in Metal or in the
  GPU.

No fault was found in the recorded WebGPU calls. No shader that draws writes a storage buffer or a
storage texture, and no pass loads a target that nothing drew. A reflection depth texture that is not
transient still gives two pictures. That does not clear the engine. WebGPU sets the barriers itself,
so a missing one would be a fault of Dawn. No phone was used. The varying picture stays open as a
fault of its own.

The `web.png` of a pinned record can itself be one of the rarer pictures, because `web/pin.mjs` used
to take one replay. Two earlier results point to it:

- The A0 scan. The reviewer judged the record without the bloom draw against the picture that differs
  by about 2,400 pixels. That gives 26,055 changed pixels, 4 past the threshold, largest 19 and a
  refused tile at 128,224 with mean 1.09, which are the A0 figures within 4 pixels. Five other draws
  match the A0 table within 13 changed pixels in the same way. Against the usual picture the bloom
  draw passes. The A0 picture is lost, so this cause is inferred and not proved.
- The add-on Creek record `target/ws2/records/creek-pinned`. Its `web.png` differs by 15 pixels from
  the picture that 11 of 16 replays give. Its 243 changed pixels for line 4649 hold that difference.

The checks now take a picture only when most replays agree on it, as step 6 says.

### Pixel 9 Chrome references for the add-on demos

`web/pixel9-reference.mjs` takes `--demo <name>`, default `creek`, for the page query, log lines,
session and build names, and the saved `.json` metadata. The default record folder is
`target/native-h2/creek-frame/<demo>` and the default output is
`target/native-h2/creek-frame/pixel9/reference-<demo>.png`; creek keeps
`target/native-h2/creek-frame/low` and `target/native-h2/creek-frame/pixel9/reference.png`. The
script requires the record's `meta.json` to hold `engine.coreSha256` and refuses a different core.
`web/reference-phone.html` is a generic demo page. The native Pixel 9 pictures judged against
these references are in the section on the add-on demo pictures below.

Each record folder `target/native-h2/creek-frame/<demo>/` holds `meta.json` with that demo's
preflight needs and the engine build it was made with (`engine.commit` and `engine.coreSha256`). It
also holds a same-core desktop pair, `reference.png` and `read-back.png`, with their `.json`
records. These folders hold preflight needs, the engine/core build and the desktop saved-evidence
pair; they are not recorded A0 traces. Draw the pair with
`node bench/native-h2/creek-frame/web/reference.mjs --demo <demo> --out ...` and the same command
with `--read-back`. The saved-evidence class check needs this pair when the phone's canvas and
read-back are identical. The terrain, vegetation-wind and splats pairs have screen and read-back
that agree within 0.036% of pixels, so they cannot separate the read-back class; for those demos the
class check records the classes-agree outcome with no saved-evidence proof. Only the creek pair
differs (7.373% of pixels, mean 0.0805) and gives a meaningful saved-evidence delta. The creek
cross-check used `target/native-h2/creek-frame/creek/` for its saved pair, not the older
`low/reference.png` and `low/read-back.png` pair.

`bun run samples:fetch` populates the sample cache that the splats pair and page need.

The capture command pattern is:

```sh
node bench/native-h2/creek-frame/web/pixel9-reference.mjs --dry-run --demo <name> \
  --record target/native-h2/creek-frame/<name>
node bench/native-h2/creek-frame/web/pixel9-reference.mjs --demo <name> \
  --base https://bs-local.com:7431 --local-id creek-pixel9 \
  --record target/native-h2/creek-frame/<name> \
  --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-<name>.png
```

The HTTPS dev server runs as `NULL3D_PORT=7430 bun run dev` (HTTPS on 7431), with BrowserStack Local
on `--local-identifier creek-pixel9`. The desktop pairs were drawn through a plain HTTP dev server on
7432 with `NULL3D_BASE_URL=http://localhost:7432`.

All four sessions ran on a Google Pixel 9 with Android 17.0 and Chrome 152.0.0.0, with an
arm/valhall adapter and core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. Each held frame was 960 x 540
on WebGPU with the indirect draw path, and its query named the demo.

Two fresh loads were byte-identical in every session (0.000% of pixels differ, mean 0, max 0), and
the judge passed. The phone's canvas and read-back are identical in every session. For terrain,
vegetation-wind and splats the desktop pairs agree (0.036%, 0.012% and 0.000% of pixels differ), so
the class check records the classes-agree outcome: passed true, `basis: "classes agree"`, and
`savedEvidence.applicable: false` with the pair hashes and the pair's screen-versus-read-back
figures. These demos claim no saved-evidence proof. Creek's desktop pair differs in 7.373% of pixels
(mean 0.0805), so its saved-evidence delta gives a real check: not read-back, correlation 0.0283.

| Demo | Session | PNG SHA-256 | Phone read-back PNG SHA-256 | Saved-evidence correlation |
| --- | --- | --- | --- | ---: |
| terrain | `97063c0a5ad18b296c901eb9e76b2044d6f5d4ca` | `9f95f5a0819f4eaef9efc01afb9eae7255861981a82de6c07eb9f823a55dd4f3` | `d7a67f62acf806f18b81fdb74d40b4324049369850e24f128c3a1a69a207c649` | not applicable (pair differs 0.036%) |
| vegetation-wind | `22f42b97bf823a6b2e1e8712d9c3607fed769567` | `5fc46f5127a39e2aca3322b155a065753266663c6dc32a2d51adfb69576092ff` | `ee61427413170b5c92c64d937a56d7321a39079b2ec3e7f674f60acc8fca5dcb` | not applicable (pair differs 0.012%) |
| splats | `f956c3016b457a4799b0838bba36ef336d8337d1` | `810fab7963eac133ef47787c04ea8295493be6c805aa7a6bf19496e69736f4fc` | `be2c22bc2a88ff3b6a9844b4e2c07e0378fbe57f986b8439af2e54833f85be5c` | not applicable (pair identical) |
| creek | `64027a5edf0fc3fab0609bc05d78a4d7ca6228d0` | `4e2d08690ea294347b1b4c5e7b21884ce4e759617d01f78d573bb213882c2149` | `99e267ed83c5aaef77a88de70f13b1d290a987a30990b5936c2e7e6fde08192a` | 0.0283 (not read-back) |

The evidence files for each demo are `reference-chrome-pixel9-<demo>.png`, `-second.png`,
`.png.device.png`, `.png.load-1-read-back.png`, `.png.json` and `-log.txt` in `results/`. The creek
capture uses demo creek and its PNG SHA-256 equals `reference-chrome-pixel9-live.png` byte for
byte.

### Galaxy S25 Chrome Creek references

`web/pixel9-reference.mjs` takes `--device <name>`, default `Google Pixel 9`. The device name goes
into the Automate listing check, the session capabilities, the saved `.json` `device` field, the log
and error lines, and the session and build names. The Pixel 9 default and its behaviour are
unchanged. The native S25 pictures judged against the Creek references and the S25 references for
the other demos are in the section on the add-on demo pictures below.

Creek ran on a Samsung Galaxy S25 with Android 17.0, Chrome 152.0.0.0 and a Qualcomm Adreno-8xx
adapter, against the Creek desktop pair in `target/native-h2/creek-frame/creek/`. The preflight
passed, each held frame was 960 x 540 on WebGPU with the indirect draw path, and the core SHA-256 was
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. The checkout head
`c55e137a3` differs from the record's commit `b91d472d4`, but the core is the same.

| Capture | Session | Hold | Frame | PNG SHA-256 | Phone read-back PNG SHA-256 |
| --- | --- | ---: | ---: | --- | --- |
| first | `5c4e1b8be3ca61dddf49c738f5f5592f4120a793` | 1 | 61 | `6083f968929d6f7c11a75b89bf5a26ea869fa4e70072c123c9da343b7404358a` | `1472c0323b2a6ea88cd10ef221bcf654743484ef606cbd092459672c867fcaf0` |
| later | `cc1d5b8329436da6d8c4ebc71ff41e0f0bf94fb1` | 1.0166667 | 63 | `a5a63b9302ae06586efa1323a98d2658109d4feaa5605f6b24c3ae8fcd2bdfd2` | `0d2981f04fd1fb694470cf1c2ac0a1801235ba9a44c8052a065520875c2800c0` |

Two fresh loads were byte-identical in both sessions (0.000% of pixels differ, mean 0, max 0), and
the judge passed. The pictures are not blank (mean luma 107.25 and 107.26). The phone's canvas and
read-back were identical, so the class check rested on the Creek desktop pair, which differs in
7.373% of pixels (mean 0.0805). The saved-evidence delta showed not read-back for both sessions:
`matched: false`, correlation 0.0313 (first) and 0.0254 (later), with `basis: "saved evidence"`.

Sanity: the S25 picture against the Pixel 9 Creek picture differs by mean 0.4394 (40.020% of
pixels, 16 x 16 block luma correlation 0.999989). Against the desktop Creek reference it differs by
mean 0.3252 (35.898% of pixels, block correlation 0.999996). The hold 1 and later S25 pictures
differ by mean 0.2373 (14.689% of pixels), matching the Pixel 9 frame change (14.707%). The
evidence files are `reference-chrome-galaxys25-creek.png`, `-second.png`, `.png.device.png`,
`.png.load-1-read-back.png`, `.png.json` and `-log.txt`, with the same suffix set named
`reference-chrome-galaxys25-creek-later` and `-later-log.txt` in `results/`. The device screenshot is
1080 x 2093.

### Phone native pictures and controls for the add-on demos

The vegetation-wind pictures here show the old ground of that demo. [What main changed since](#what-the-merge-of-main-at-032-changed)
says more.

The section 8 test was stated before the runs, on 2026-12-18, at checkout commit
`025a479bd743561cf9fc65c66e0ba88563d258d8` with engine core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. Every Chrome reference, the
four live APKs and every native picture used that core, so no build was reconciled. Each reference
uses the held page address
`https://bs-local.com:7431/bench/native-h2/creek-frame/web/reference-phone.html?demo=<demo>&ui=off&preset=low&hold=<hold>&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`
through `NULL3D_PORT=7430 bun run dev` (HTTPS on 7431) and BrowserStack Local, with the narrowed
adapter profile and no recorder. Each native picture uses `dev.null3d.nativehost.live/.CreekActivity`
with `--ez capture true`, where `boot.js` starts the demo's sketch with preset `low`, hold 1 s,
`input: false` and `maxPixelRatio: 1`. Both sides use a 960 x 540 canvas at pixel ratio 1, the
WebGPU tier, the indirect draw path with `directDraws: false`, and the governor off. The one-machine
limits are unchanged: at most 0.1% of pixels past color threshold 0.1 and mean at most 1 level of
255, each 32 x 32 tile at most 1% past the threshold and mean at most 1, and neither picture blank.

The four demo sketches were built with `bun tools/native/build-sketch.ts --sketch
examples/<demo>/sketch.ts --out <folder>`, staged with
`bun tools/native/stage-android-sketch.ts --source <folder>`, and packaged into the live APK with
`bun tools/native/build-android-lib.ts --live --abi arm64-v8a --reuse-native`. The splats build
copied its 85 sample files into the APK; terrain and vegetation-wind copied none. Creek's sketch
build copied its 15 sample files.

| Demo | APK bytes | APK SHA-256 | Uploaded app |
| --- | ---: | --- | --- |
| terrain | 434,840,294 | `06bac52e4ebc4b26da998d7a347bf84888a4d4fd4a6d7e72976c7388c0165ec1` | `bs://393ca6b324a81308813146c73c9995bcfb3a369e` |
| vegetation-wind | 438,264,032 | `b3068b9642cf5f57ef9cbe6c3a026edef53dd1e6de3fd320c2319ff8e08a8d16` | `bs://6729f090693bba6578488c788cc9440199ea5e6d` |
| splats | 462,531,848 | `d0a08af06aaaab2ec24a2d4ab2ead576ee730d51e7f6b10a9cce9526f1add8d2` | `bs://5a4bb49516542540a836f6532a91ef31f244bf68` |
| creek | 153,058,556 | `b28250b52f24d8135e96df34912c665275b319b5917d9a9045572e2f8f0f10ce` | `bs://cccf02d050fa751f1616c681f9b334d48fd53ae4` |

Each Pixel 9 normal run uploaded its APK and wrote its SHA-256 into the run record. Each Galaxy S25
run and each invalid-call run passed that Pixel 9 record's uploaded app URL, so the same APK ran.
The S25 run records therefore name the uploaded app URL and no APK hash; the matching Pixel 9
record names both.

`web/pixel9-live-app.mjs` now takes `--device <name>` and `--demo <name>`, with the Pixel 9 and
Creek defaults, default output names and evidence format unchanged. It refuses a reference whose
core, demo or device does not match. The nine new Chrome references were captured with
`web/pixel9-reference.mjs` on the two phones, each after its preflight passed, with two fresh loads
byte-identical (0.000% of pixels differ, mean 0, max 0) and the canvas versus read-back class check
passed. The Pixel 9 and Galaxy S25 terrain, vegetation-wind and splats desktop pairs do not separate
the read-back classes (pairs differ 0.036%, 0.012% and 0.000%), so those class checks record
classes agree with `savedEvidence.applicable: false`. Creek's existing references keep their
saved-evidence check.

| Capture | Demo | Device | Hold | Frame | Session | PNG SHA-256 | Phone read-back PNG SHA-256 |
| --- | --- | --- | ---: | ---: | --- | --- | --- |
| Pixel 9 later | terrain | Pixel 9 | 1.0166667 | 63 | `29335243ffb6576f38b22548d4012a5851abee1b` | `fe7b3e39df602a7829edeabbf70dfdf3562fb667a8e407170b9d27ff3844ac9f` | `8af826f189a4fe647e4805e323c1b1b3b6a9a06fae8f8ec17ff4daa94afe9fb8` |
| Pixel 9 later | vegetation-wind | Pixel 9 | 1.0166667 | 63 | `eb7ca9d140eb1bd120acde262ea57475d2ef6760` | `14b622b5340a2b1adfccf16a5f296be380bb53ab03a0daa233d2d70eb3edab69` | `5ca8a09077ee22923f08bd1766a3bdaef14ba44b50add4113ca635836564cf58` |
| Pixel 9 later | splats | Pixel 9 | 1.0166667 | 63 | `e795304dcf481efdfd576ed761af3dccb70e3b49` | `79088ce60a229be9ca598af2d4244f24f355c8efec6fde2fb5362630437ba9c4` | `733271d6a49a2a7efea978f9d977ff8ab8a0ac198e5e247dbd458c0705e08d8b` |
| S25 first | terrain | Galaxy S25 | 1 | 61 | `e03b6a53c6b67ee29d6fdf092f15938080b532aa` | `4651bad09fbab63c2b9090d96df0cb69327a78e929e639d879934f0eab65fc2b` | `953584e73b7e5c78232c9a3a6b3b976386c68d2932cc11b902fc8a9586d6fafc` |
| S25 later | terrain | Galaxy S25 | 1.0166667 | 63 | `25860a3bc6ddf349a41bca17e9c8f1acb406c229` | `23fca469e07d1657b4e4fafc8aaff8804534726aa7ed8ffd5213f17470d1a48b` | `3b7b7b4253e583f2a1ac330502a8515a5dc4e70233bc50fac4ede44082bc23d3` |
| S25 first | vegetation-wind | Galaxy S25 | 1 | 61 | `94b7c553b314ddd33554c6392073a442ab91288f` | `47e85305cacc5748b524ee0b357f8200ef3efa362be4d78501d561db30217a31` | `09465140ea50269ce08e9cd5d2d93d2fff4706498394a8cd1449b1309a2545c9` |
| S25 later | vegetation-wind | Galaxy S25 | 1.0166667 | 63 | `923ffb1b9e3fc58787937abe350f00a73d607510` | `6663e71c2180655d5ff110c9be07f5dc52c1232826ab180b127a159cdf4365c0` | `80ba9c49ac78c472a04809b9fbe95cd6b5f7291b2b19fb7e83ea8e5d35462aa8` |
| S25 first | splats | Galaxy S25 | 1 | 61 | `53e164d0fe506c595f8818dcd65f7e44134a3238` | `ca55dff0157d834a0fc32c125efad391e593f185907fc209db101d3f8f242b11` | `324854521e54a872f2c0aa2034c6238bf5aab32604a662abd0dacd89e7959e75` |
| S25 later | splats | Galaxy S25 | 1.0166667 | 63 | `133039924e1aa1c5421d261e7a99d4bab499eb48` | `a68b1a2543a58804734a91af830a98513f8973fb237896409badb50fde5a600d` | `ce469a67c5bb51eb03c453a22027e0d0a3fec7e61601decc93334f5ac8fbe9d6` |

The evidence files of each new reference are `reference-chrome-<phone>-<demo>[-later].png`,
`-second.png`, `.png.device.png`, `.png.load-1-read-back.png`, `.png.json` and `-log.txt` in
`results/`; the phone tag is `pixel9` or `galaxys25`. The Pixel 9 hold 1 references were captured
earlier and keep the names and hashes in the section above; S25 Creek's hold 1 and later references
are in the section above.

The eight native pictures were captured with App Automate on the same Pixel 9 and Galaxy S25, at
Android 17.0 with Chrome 152.0.0.0 for the references. All held gates passed: hold 1, time 1,
frame 61, WebGPU tier, `directDraws: false`, canvas 960 x 540 at ratio 1, present deltas of one
frame, one surface present and zero failures. The invalid GPU call was a second session per
picture with `--ez capture true --ez invalid_call true`.

| Device | Demo | Session | PNG SHA-256 | RGBA SHA-256 | Colors | Compare mean | Max | Differ | Verdict |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| Pixel 9 | terrain | `5cc945351a511aaf8a4086d219f7cc45e1e3005a` | `e9f4f011f06c786eb0390d85583946fc343693f97a6aba91bdd53076e9f543f6` | `f6d3225b2c122b48fb949e394e8d737d3865e69428eebf8b30fd6116d65d3cdf` | 58592 | 0.0000 | 0 | 0.000% | passed |
| Pixel 9 | vegetation-wind | `77eb7bfc122ef67f7e17c658a08115822070a1f3` | `ed779aeb8c1fb531d9109245bc8c7265d3cab4a4009041c85ec2dc8d0d742807` | `7d5522dc7bf919d9db3f05acf14637faf09b4995b38c608fb1e0f22697a857f6` | 123037 | 0.0000 | 1 | 0.001% | passed |
| Pixel 9 | splats | `f936366a0efb65f4f1b04fa0a20c486f957ace62` | `72ab35ee99d77c960c14e122519b0906c919d7a0446d26a04a61e4238bea35d7` | `b0ffce247b15f03aa88571c17e84b38531232db4d57fb66a2110d942ebb5d72b` | 80990 | 0.0000 | 0 | 0.000% | passed |
| Pixel 9 | creek | `bf7ec28e0f78bf7b52c8c3394bde6424b83dbf1c` | `1a9a5029823c88fef3f36138163c75abe8c446d88896277f68934e64ea85c5c9` | `89850bac281c6cb9f2ed68a631e6a35021ab60d115ce91abd6bf409613684e58` | 81250 | 0.0014 | 32 | 0.155% | passed |
| Galaxy S25 | terrain | `3639b3ba1507d02787946f7a1962aaa5b35cdae6` | `0d488afa443bb8d814966fa668fbab77188cc50e04b6bf6d7ffbcd3572ffc056` | `945f108dc5854c5fc222df474cd9d060e13e01f83cfdfa3fd92075f6f151caf4` | 58585 | 0.0000 | 1 | 0.000% | passed |
| Galaxy S25 | vegetation-wind | `47308a87f23d8a10b608edd657c2123038f6b778` | `163c2c90a9adfe5df44c34e9841579509bb98e6f8fb684b761d058ae5f7c50cc` | `6d573aa6115009fe4bd9947d272920791142dfb42f197ed7554667ffc7176e97` | 122749 | 0.0000 | 1 | 0.002% | passed |
| Galaxy S25 | splats | `48dbfad047f7034e9f15dcd29af2f9d75f4bdf6e` | `c7aeadf04bfc396a3a02aeb67f65bf8ec5c5de4f8da7cc88d263d4b0d14d4df3` | `1377a334963a724e24be58f5227e893b9b3a9a8d7fa3fef36c9e1fa443812d2e` | 81053 | 0.0000 | 0 | 0.000% | passed |
| Galaxy S25 | creek | `7ac9a0c5a95640312bce79c31f817e97a745db99` | `57bb25ae6b1159332a2c5058f33e1466845e8fb062e1e6ada33c9c8101dab202` | `26bd6abfa42a10a25b96229b296889293d73f04cd945da5127a2f5452a992dc1` | 81033 | 0.0014 | 32 | 0.165% | passed |

Every verdict reads `0.000% of pixels past the threshold` with mean `0.000` for terrain,
vegetation-wind and splats, and mean `0.001` on the Pixel 9 and `0.002` on the Galaxy S25 for
Creek, with no tile past its limits. The comparison files are
`<phone>-native-<demo>-compare.txt` and the difference pictures are
`<phone>-native-<demo>-vs-reference-diff.png`; each picture has `-run.json` and `-log.txt`, and
each invalid call has `-invalid-call.png`, `-invalid-call.json` and `-invalid-call-log.txt`.

For the smallest-draw control, each demo's held frame was recorded in Chrome with `record.mjs`
using `--query demo=<demo>&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`,
pinned with `pin.mjs`, and checked with `smallest-draw.mjs`. The native replay of each raw record
passed the one-machine limits against its own `web.png` before pinning. The draw tables are
committed as `bench/native-h2/creek-frame/results/<demo>-pinned-draws.json`. Each control removes
the smallest visible draw that the check refuses, where visible means at least one pixel past the
16-level threshold, in the pinned record on this computer's player. `pin.mjs` now writes the
frame boundary and frame counts of the last frame of a multi-present record, so a pinned record
with an earlier frame matches its recorded call counts.

| Demo | Draw line | Call | Pass | Pixels changed | Past 16 levels | Largest | Picture verdict | Table SHA-256 |
| --- | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| terrain | 2055 | `drawIndexedIndirect` | 79 | 352 | 170 | 59 | refused: 4 tiles past limits, worst 864,192 (4.102%, mean 2.60) | `ec76f3b2502d8b6985a84c752b2870da55cf6f3219fa8d8152e72fb3c39e4a30` |
| vegetation-wind | 1527 | `drawIndexedIndirect` | 62 | 134 | 59 | 54 | refused: 1 tile past limits, worst 512,320 (0.293%, mean 1.70) | `d703766c6e3483deaf84de568af44261ea6b111d067273df41b2cd1776fdd335` |
| splats | 486 | `drawIndexedIndirect` | 16 | 209 | 55 | 92 | refused: 2 tiles past limits, worst 480,288 (1.465%, mean 1.08) | `e1ac07551a5f24177634fb510272e4e2af8d8fc5c45140baae90b6efe3781e05` |
| creek | 4649 | `drawIndexedIndirect` | 181 | 243 | 120 | 93 | refused: 2 tiles past limits, worst 576,96 (1.367%, mean 1.49) | `ccbdf9c24dfe99f6e98400b0e8d17421b0c96ef21f6e1a3e8f6a602ac06ec839` |

The draw tables also show the smaller visible draws that the picture limits accept, so the proof
is for the stated fault size and not smaller: terrain's smallest visible draw is line 550 (125
pixels, 9 past the threshold, largest 29) and passes; vegetation-wind's is line 1454 (35 pixels, 9
past, largest 43) and passes; splats' smallest visible draw is line 486 itself and is refused;
Creek's smallest visible draw is line 4035 (40 pixels, 1 past, largest 19) and passes. On this
record Creek's old bloom control line 5569 now changes 24,191 pixels with largest difference 8, no
pixel past the 16-level threshold, and passes the picture limits with mean 0.023; the new control
uses line 4649 instead. Removing any draw still changes the call count and is refused by the
counts check. Every full pinned replay passes its picture against its `web.png` and its call
counts.

All eight control files have `right: true`; `web/reference-controls.mjs` runs the same nine checks
for any phone picture and stops with a nonzero exit when one is wrong. For every file the reference
and named picture pass, black and black against black are refused as blank, red and blue swapped
and a one-pixel shift are refused, and the later frame is refused. The later frame rejects 80
tiles on the Pixel 9 and 75 on the Galaxy S25 for terrain; 153 and 151 tiles plus 0.306% and 0.307%
of pixels for vegetation-wind; 2 and 2 tiles for splats; and 38 and 36 tiles for Creek. Each
invalid call reports one validation error with `detected: true`, `GPUValidationError`,
`NULL3D_CREEK_CONTROL_OK` and `pictureUnchanged: true`; the eight invalid-call session ids are
`461c6dc7a50cfdb048e1be40d30885ba9df26486` and `91f1ad3e401372ed328e07be21602dee5bfa5826`
(terrain), `b748549767cc6e12b35496c3f6f27ddbc66a9b88` and
`4aaf095237728522b2277c52cac67d06d1f08a3b` (vegetation-wind),
`d545a65846cb8ba03ec4d7bdf8ee02e1169e9cad` and `71d6ffca6e766e4b547d40d38f1fcf13119ced1e`
(splats), and `5d8ab34117af22f9bb74241cc189ec8a0213d18c` and
`99aaf5ec5894ee23e78bde8c34793320670bc884` (Creek), Pixel 9 first in each pair.

| Controls file | SHA-256 |
| --- | --- |
| `pixel9-native-terrain-controls.json` | `b2ed8e763d68a54e1cf38589c56d7cc503d4b2559abbd439d51529ccde926c9b` |
| `galaxys25-native-terrain-controls.json` | `3876408ae0fa21c4e4c7d7110f4d30d1f6665b904bf07cda55267f53fcdd707c` |
| `pixel9-native-vegetation-wind-controls.json` | `869f9d6686c12a8e04d8990976b500fc25494e085b9d4f154e83eb1a702a816b` |
| `galaxys25-native-vegetation-wind-controls.json` | `5e4999d02dac4192840a998cfc0192abefa2b6125eb40ad7ca24f6fa26b5ab0c` |
| `pixel9-native-splats-controls.json` | `1e0c6162d77663842f09de9bcd2d06fc00baa889c8ac02a4bfd2ea8c004c2245` |
| `galaxys25-native-splats-controls.json` | `2fe22c04c27c2eb338bed9b5739fd0a0d73b328b6a55de007c3326fd71f4dd31` |
| `pixel9-native-creek-controls.json` | `20485cac6ca5538b9b54683280e223ab31c73e50614dc89730f4da7d9b0056f9` |
| `galaxys25-native-creek-controls.json` | `add896906039d78404489e8eb79c6d4bf7dc4521db695bc5f84a8e5b98998b91` |

The Pixel 9 Creek picture captured here is from the new APK build and differs from the reference
with mean 0.0014, max 32. The earlier `pixel9-live-app-low.png` from the older APK remains in the
results folder with its own run record, log and controls.

## Galaxy S24 add-on held frames under the no-browser-reference rule

The vegetation-wind pictures here show the old ground of that demo. [What main changed since](#what-the-merge-of-main-at-032-changed)
says more.

This test was stated before any S24 run, on 2026-12-18 19:56 +08, in
`target/ws3/test-statement.md`. The APKs and engine pages are from source commit
`025a479bd743561cf9fc65c66e0ba88563d258d8` with core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`; the run checkout was
`54a918e7a` and its engine pages and core are unchanged. Each S24 picture is a live held frame
from the same demo APK as its Pixel 9 and Galaxy S25 pictures, captured through BrowserStack App
Automate on a Samsung Galaxy S24 with Android 16.0, Low preset, hold 1 second, 960 x 540, pixel
ratio 1, WebGPU tier and the indirect draw path. Every run logged `sceneColorRounding:
toward-zero`, hold frame 61, present deltas of one frame, one surface present and zero failures.

### Inputs and written limits

Each emulator picture `addon-<demo>-emulator.png` passes its Chrome on Mac reference
`addon-<demo>-chrome.png` under the one-machine limits: terrain mean 0.001, max 31; vegetation-wind
mean 0.0004, max 18; splats mean 0.0000, max 1; Creek mean 0.009, max 38, with no tile past its
limits. Each Pixel 9 native picture `pixel9-native-<demo>.png` passes its Pixel 9 Chrome reference
`reference-chrome-pixel9-<demo>.png`: terrain and splats byte-identical (mean 0.0000, max 0),
vegetation-wind mean 0.0000, max 1, and Creek mean 0.0014, max 32. All four pass with 0.000% of
pixels past the threshold and no tile past its limits. The complete input facts and hashes are in
`results/s24-addon-inputs.json`.

The four limits files were written at 19:05 with
`web/limits.mjs --first results/addon-<demo>-emulator.png --second results/pixel9-native-<demo>.png --out results/limits-galaxy-s24-addon-<demo>.json`,
before any S24 run, and were not changed afterward. Each tile's limit is 1.5 times its own
emulator-to-Pixel-9 figure, never below 1% of pixels and one level; the whole limit is 1.5 times
its own figure, never below the one-machine limits.

| Demo | Limits file | Whole limit | Raised tiles of 510 | Limits SHA-256 |
| --- | --- | --- | ---: | --- |
| terrain | `limits-galaxy-s24-addon-terrain.json` | 0.1000% of pixels, mean 1 | 0 | `55c2bced748e5549c4f42c308e8800bce95d52ba81866f3114dd6b14bece10dc` |
| vegetation-wind | `limits-galaxy-s24-addon-vegetation-wind.json` | 0.1000% of pixels, mean 1 | 130 | `20f1606370a2c25cce5b709b916ff8d8e1336704cee2cc44a163082aa47ac263` |
| splats | `limits-galaxy-s24-addon-splats.json` | 0.1000% of pixels, mean 1 | 5 | `bc9e5f0814b7be20a843d24c044abd6801b512241e3165e939b8d7f54392b3f0` |
| Creek | `limits-galaxy-s24-addon-creek.json` | 0.1441% of pixels, mean 1 | 82 | `bfce74d198835c9f81388177640186c928ef27e6238a925bd5009b1440db9d48` |

### Controls under the written limits

`web/addon-controls.mjs` ran under each written limits file with the Pixel 9 picture as the
reference. All four controls files have `right: true`:
`results/s24-native-<demo>-controls.json` and `-controls-log.txt`. The Pixel 9 picture passes
against itself. A black picture and black against black are refused as blank; red and blue
swapped and a one-pixel shift are refused; the frame one step later (Pixel 9 Chrome at hold
1.0166667) is refused. Under the written limits it rejects 80 tiles for terrain (worst 768,192
with 2.344% and mean 2.80), 128 tiles plus 0.306% of pixels for vegetation-wind (worst 608,64 with
6.641% and mean 8.99), 2 tiles for splats (worst 512,288 with 5.371% and mean 5.48) and 16 tiles
for Creek (worst 672,448 with 4.199% and mean 4.54).

The frame without its smallest visible draw was replayed from each demo's pinned record in
`target/ws2/records/<demo>-pinned/` without the draw named in `<demo>-pinned-draws.json`: terrain
line 2055 (352 pixels changed, largest 59), vegetation-wind line 1527 (134 pixels, largest 54),
splats line 486 (209 pixels, largest 92) and Creek line 4649 (243 pixels, largest 93). Each
replay reported `calls: DIFFERENT`, no validation errors, and its picture is refused under the
written limits: terrain 4 tiles, worst 864,192 (4.102%, mean 2.60); vegetation-wind 1 tile,
worst 512,320 (0.293%, mean 1.70); splats 2 tiles, worst 480,288 (1.465%, mean 1.08); Creek 2
tiles, worst 576,96 (1.367%, mean 1.49). The smaller accepted visible draws named in the Pixel 9
section pass the pictured limits, so the proof is for the stated fault size and not smaller.

Each S24 invalid-call session reported one validation error with `detected: true`,
`GPUValidationError`, `NULL3D_CREEK_CONTROL_OK` and the accepted picture unchanged; the session
ids are `4b7c2b5eacc7191f232980aaffc2ec04626a4995` (terrain),
`d3b8eff0a1c15bf7e40be47003a581d102726169` (vegetation-wind),
`201a6f172240530d39f1c91ea5f848f8a1ac796c` (splats) and
`8123b2c7a0607f3c85b40e6c8bea0405e28e08de` (Creek).

The erased-patch check from section 8 was repeated on the first Pixel 9 add-on picture, terrain,
under its written limits: black square patches were accepted in 35 of 920 8 x 8 positions (3.8%),
2 of 880 16 x 16 positions (0.2%) and 0 of 880 24 x 24 positions (0.0%); the accepted positions
are in `results/s24-native-terrain-controls.json`. The earlier A0 Creek Pixel 9 erased-patch check
remains in `results/s24-controls.json` (29 of 920, 1 of 880 and 0 of 880).

### S24 pictures and verdicts

Each demo also has an invalid-call session. The normal run records name the APK SHA-256 and the
written limits file; the four APKs are the ones in the Pixel 9 section above.

| Demo | Normal session | PNG SHA-256 | RGBA SHA-256 | Colors | Verdict under written limits |
| --- | --- | --- | --- | ---: | --- |
| terrain | `f37fc3bdd4cec4af0e6150fb7a34f3594b792834` | `0f006cb2160fc52457d4c1ba182845fb14daa3362ee4da1e532994f1a1a53e38` | `92d50a315ce9cca1ff91157543343005f275f6d436a18e43102ebcdbc85661df` | 58650 | passed: 0.000% past threshold, mean 0.052, no tile past its limits |
| vegetation-wind | `d6cce5ebfcc8ba02ddcc59d167c1304a87ce4946` | `cd007b3972ee5e55b323041739d47bc8699feca468d82364e1b318f68be3bc54` | `f8ffbc993fbda8ed993abf83cb9504022354a537f3f7736260605081a8acf102` | 122679 | refused: 28 tiles, worst 448,224 (1.563%, mean 2.59) |
| splats | `1b95feaba68944f8f16d04d4fc5e46c20f7a576b` | `c5d2aa0a3bdff691b52bd83d4ac61acb57f5d51e1c31d10fe3816572fdb80091` | `66192703ca87ca9cc7fee9453373fdacbc0decff9732e13d26ad5cd6c9afa8af` | 80534 | passed: 0.000% past threshold, mean 0.185, no tile past its limits |
| Creek | `cb0351495f36f35f7e62dbc9de016dfbceae6112` | `baf918886725b72ad7df3b1e8531204b425e7f32f9c2c0f228d1063779240512` | `04882d1aa17d9ea5780ddde712e7993f111f4049a6c97dcf758366d33997022d` | 81644 | refused: 0.393% past threshold (limit 0.144%), mean 1.02 (limit 1.00), 132 tiles, worst 768,96 (8.008%, mean 8.50) |

Terrain and splats pass steps 1 to 4 and the picture part of step 5; the person look in step 5 is
open, so neither is yet a reference for the S24. The vegetation-wind and Creek pictures do not pass
step 5 and are not references for those frames; their limits were not changed. The full
comparisons are in `results/s24-native-<demo>-compare.txt`, the failing-tile records in
`results/s24-native-<demo>-failing-tiles.json`, and the difference pictures in
`results/s24-native-<demo>-vs-pixel9-diff.png`. The old `addon-*-s24.png` pictures match the fresh
ones: terrain and Creek differ at most one level, and vegetation-wind and splats are byte-identical.
The fresh pictures carry the run records, logs and controls.

The non-builder look page for all four frames is `results/s24-addon-look.html`. It shows the side
by side Pixel 9 and S24 pictures, the difference maps and the verdicts, and has blank look
fields. No person's look is recorded yet, and none is fabricated.

### A1 Galaxy S24 live-engine picture

A1 requires the live engine to draw A0's frame and pass section 8 on the same devices. The fresh
Creek S24 run is that live-engine picture: the live app drew Creek at Low, hold 1 into the same
held frame, and `s24-native-creek.png` matches the earlier live `addon-creek-s24.png` at most one
level. The Pixel 9 picture paired with it under the rule is `pixel9-native-creek.png`, from the
same `creek.apk` and run build; the earlier `pixel9-live-app-low.png` also passes its Pixel 9
reference (0.001% past threshold, mean 0.431) but comes from an older APK and is not the same
build. The S24 picture is refused under the no-browser-reference rule with the same figures as
A0's refused S24 recorded picture: 0.393% of pixels past the threshold against 0.144%, mean 1.02
against 1.00, 132 tiles past their limits, worst 768,96 at 8.008% and mean 8.50. The emulator live
picture (`live-emulator-low.png`) passed its Chrome reference (0.001% past threshold, mean 0.441),
and the Pixel 9 live picture (`pixel9-live-app-low.png`) passed one-machine limits and its
controls (the Pixel 9 section above; its non-builder look is open). The S24 live-engine picture
therefore exists and does not pass section 8; A1's S24 requirement stays open and is blocked by
the owner's A0 decision. The existing A0 limits file `results/limits-galaxy-s24.json` and the two
refused A0 S24 records are unchanged, and neither option A nor option B has started.

### The mist on the Galaxy S24: cause, fix and live run

The S24 drew two faults in Creek's mist: dark, hard-edged dots at the foot of the island, and darker
rock faces behind the mist. Both came from one line of the demo's cloud shader
(`examples/showcase/creek/clouds.ts`), and `c6fc3dc09` fixes them.

**Cause.** The cloud's step along each view ray used `clamp` with a low limit and a high limit that
the shader works out. Near the walls the low limit was the higher one. WGSL then lets a GPU give the
high limit, or the middle of the three values. A recorded draw read the steps back from each GPU:

| GPU | Steps where the two rules differ | Rule that every one of them follows |
| --- | --- | --- |
| Galaxy S24, Xclipse 940 | 3,118 | The middle value |
| Pixel 9, Mali-G715 | 9,083 | The high limit |
| Mac, M3 Max | 9,086 | The high limit |

With the middle value the steps are longer, so the rays jump over the mist. The M3 Max draws the
fault too when its shader is made to take the middle value: 145 dots, where the S24 draws 143, and the same
19 tiles move by a mean of more than 1 level. An earlier test compared the inner values of the same
draw between phones. Its control failed by its own rule: 43 of 3,072 Pixel 9 pixels lay more than
0.02 from the M3 Max, the farthest by 0.035. So that test proved nothing alone.

**Fix.** The step now uses `min(max(...))`, which has one result on every GPU. The M3 Max's picture of
the cloud draw is the same to the byte. `tests/image/creek-mist.spec.ts` draws the clouds with each `clamp`
as the GPU has it, and again with each forced to the middle value, and the pictures must match.

**Live run.** The rule was written at 21:06 on 2026-12-19, before the two apps were built. Both apps
come from one clean checkout of `5bf47c7cd`, and differ only in that line and in the names and the key
made from it. The run files are `results/s24-mist-old-creek-run.json` and
`results/s24-mist-fixed-creek-run.json`. The run tool wrote the head of the folder around the checkout
as their commit, and that one value was corrected by hand. The reference is `results/pixel9-native-creek.png`.

| Measure | Old shader | It must show | Fixed shader | Its limit |
| --- | ---: | --- | ---: | --- |
| Dots: pixels darker by more than 6 levels, x 384 to 404, y 485 to 540 | 143 | 100 or more | 0 | 10 |
| Right rock face: mean difference, x 812 to 882, y 425 to 463 | -4.53 | -3.5 or lower | -0.09 | 0.5 either way |
| Left rock face: mean difference, x 108 to 153, y 365 to 377 | -2.60 | -2.0 or lower | -0.08 | 0.5 either way |
| The 19 tiles: mean difference of each | 1.05 to 5.39 | all above 1.00 | 0.10 to 0.38 | 1.00 |

The fix passes all four rows. The whole frame is still refused under the old limits: 0.388% of pixels
past the threshold against 0.144%, and 113 tiles past their limits, where the old shader has 132. The
worst tile, at 768,96, lies in the leaves and has the same figures in both pictures. That is the S24's
short blend between texture levels (`h2-mip-blend-probe.md`), which this fix does not touch. The fixed
picture is `results/s24-mist-fixed-creek.png`, session `643aa34c875824266ec88237faf283d9bceb611c`. The
old shader's is session `3a3e317e4d7f83f5afe034ecda7e588612bdc14c`, and it repeats the figures of
`s24-native-creek.png`.

**The web version.** Chrome on the S24 draws with WebGL2, and its `clamp` gives the middle value there
too. The web version of Creek has the same shader, so it is open to the same fault there, and the same
line repairs it. That is a conclusion from the small page with the `clamp`: Creek itself was not drawn in
that browser.

**Other open calls.** The same small WebGL2 page tried the other calls whose results a shader language
leaves open. `sqrt` of a number just below 0 and `acos` of one just above 1 give no number on all three
GPUs. `atan(0, 0)` gives no number on the M3 Max, and 0 on both phones. `normalize` of a zero
vector gives no number on the M3 Max and the S24, and 0 on the Pixel 9. `smoothstep` with equal or falling edges gives
the expected values on all three.

Three engine shaders can meet the first three cases: the corner shadows, the sky lookup and the lines.
On the M3 Max, guards in the shader text of the corner shadows and the sky change at most 33 pixels by 1
level of 255, in the image tests and in a scene of walls seen almost edge on. Lines that repeat a point
draw correctly as they are. So no test can fail there, and those shaders stay as they are.

## A1 Galaxy S20 Android 10 small-sketch test, stated before the run

This test is stated before the emulator, Pixel 9 and Galaxy S20 runs for the small CI sketch. It was
first stated on 2026-12-18 and corrected on 2026-12-19, before any app picture from a phone existed.
The sketch, the picture, the limits rule and the controls did not change. These parts did:

- The first app was not built from the commit that this note named. Its native host held another
  change's uncommitted source file. The new app comes from a clean checkout, and the tools refuse an
  app without a build record of one. The emulator pictures are taken again with it.
- The first Pixel 9 app session, `891adc23cb192db6b394fe2d64559efebc35dc5e`, opened the app's default
  Creek activity, because the tool named none. It timed out after 916 s and gave no picture. App
  Automate opens only launcher activities by itself, and it refused `CiActivity` as `appActivity`. The
  tool now starts a session with no activity, opens `CiActivity` with `mobile: startActivity`, and
  stops after 120 s without a line from it.
- The app logs the phone's model and Android version and the GPU that its WebGPU adapter names.
- The Galaxy S20 has an invalid GPU call session of its own.

The app and engine source commit is `ee56af0a066c5f1f52acddb308309f918606e90b`. The arm64 live APK has
SHA-256 `d3ca94995f07c7cb05309e44f8619cf3748b28faefee4e23187ff825583b0ba4`. The native library in
the arm64 sketch build is SHA-256 `99dd4758f157706f3485123a607b4da18e1eefbf0411602507e8c083ee469550`;
the x86_64 sketch build used library `38f386acf092d7ae301834b5ad80c00328b922e23db551fa3ca26b3de620e98b`.
Both sketches have the same `sketch.js`, SHA-256
`d8f2fb6186fb4ffd4f78abbbf689c70c72f1f7a6fc02b690d71be85138ce3df3`. The engine core is
`packages/engine/dist/wasm/single/null3d_bg.wasm`, SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`. The clean checkout builds it
byte for byte, so the Chrome references from before the correction stand.

| Item | Value |
| --- | --- |
| Sketch | `tests/pages/sketches/native-ci-sketch.ts`, built with `--shader-list tests/native/ci-shader-permutations.txt` and the model folder copied under `/tests/pages/assets/models/optimized/` |
| Picture | 320 x 180 at pixel ratio 1 |
| Preset and hold | Low preset, held at 1 second, no governor |
| Draw path | indirect; both the native page and the browser page require the WebGPU tier and `directDraws === false` |
| Native address | `https://appassets.androidplatform.net/sketch.js` in the live app; `CiActivity` with `--ez capture true` runs hold mode at 1 second on a 320 x 180 SurfaceView at pixel ratio 1 |
| Native picture | the SurfaceView's queued 320 x 180 canvas buffer copied with PixelCopy after a successful present; alpha forced opaque, RGBA hashed and encoded as an RGB PNG from one buffer; written to `/storage/emulated/0/Android/data/dev.null3d.nativehost.live/files/ci-live.png` and pulled from `/sdcard/Android/data/dev.null3d.nativehost.live/files/ci-live.png` |
| Chrome reference page | `bench/native-h2/creek-frame/web/ci-reference.html`, the sketch's hold mode at 320 x 180 with no recorder; its query is `hold=1&preset=low&gpu=webgpu&threads=off&render=main&stats=off&display-check=off&preset-check=off&narrow=on` |
| Chrome on this computer | `http://localhost:5294/bench/native-h2/creek-frame/web/ci-reference.html?` plus that query, headless Chrome on the computer's GPU |
| Chrome on the Pixel 9 | `https://bs-local.com:5297/bench/native-h2/creek-frame/web/ci-reference.html?` plus that query, through BrowserStack Local identifier `ws5-ci`, Chrome on a Google Pixel 9 with Android 17.0 |
| Narrowed profile | features `core-features-and-limits`, `rg11b10ufloat-renderable`, `texture-compression-etc2` and `texture-compression-astc`; limits `maxStorageBufferBindingSize` 134217728 and `maxBufferSize` 268435456; canvas format `rgba8unorm`; page pixel ratio fixed at 1 |
| Reference capture | WebGPU canvas `toBlob` after the held frame, two fresh loads that must agree under the one-machine limits, and a same-session canvas versus `__null3dHold` read-back class check |
| Native gates | the page and activity require canvas and held size 320 x 180, ratio 1, WebGPU tier, indirect draw path, a held time of 1, a non-blank picture with at least two colors, and a new frame and successful surface present; the log must show `NULL3D_CI_FIRST_FRAME`, `NULL3D_CI_FRAME_OK` with the draw time, `NULL3D_CI_HOLD`, `NULL3D_CI_DEVICE`, `NULL3D_CI_GPU` and `NULL3D_CI_CAPTURE_PICTURE`, with no failure markers |
| One-machine limits | at most 0.1% of pixels past color threshold 0.1 and mean at most 1 level of 255; each 32 x 32 tile at most 1% past the threshold and mean at most 1; neither picture blank |
| Emulator and Pixel 9 checks | the host-GPU emulator picture against Chrome on this computer, and the Pixel 9 picture against Chrome on the Pixel 9, each under the one-machine limits; both must pass before they set the S20 limits |
| S20 limits | `web/limits.mjs` measures the emulator and Pixel 9 small-sketch pictures: each tile gets 1.5 times its own share and mean, never below 1% and 1 level; the whole picture gets 1.5 times its own figures, never below the one-machine limits. Written before the S20 run and kept unchanged: `limits-galaxy-s20-ci.json`, SHA-256 `28af84391e25f80aeb8010f6671b386c53907d3ba7c79cb7c17d8e5bf9ce7b3a` |
| Later frame | the moving sphere swings at 3 Hz with amplitude 0.25 about x = 1.1; the Pixel 9 Chrome reference is also captured at hold 1.0166667 |
| Smallest visible draw | the marker dot's `mesh unlit` draw; its removal changes 56 pixels, 49 of them by more than 16 levels and 40 past the color threshold, largest difference 160. A sketch variant `{ omit: 'dot' }` draws without it |
| Invalid GPU call | `CiActivity` with `--ez capture true --ez invalid_call true` makes one invalid WebGPU texture call after the same picture capture; the log must show `validationErrors > 0`, `detected: true`, `GPUValidationError` and `NULL3D_CI_CONTROL_OK`, with the picture hashes unchanged; one run on each device |
| S20 device | a Samsung Galaxy S20 on Android 10.0 from BrowserStack App Automate, one session at a time; its GPU chip is the one that the app's WebGPU adapter names |
| SwiftShader | the same app, without capture, draws its first frame on a SwiftShader emulator within the 60 s of the CI job |
| S20 picture | compared with the Pixel 9 picture under the written S20 limits, not with a browser picture; a person who did not build the change looks at both pictures and records their verdict |

Commands:

```sh
# Build and stage (both ABIs), in a clean checkout of the stated source commit. The build record
# <apk>.json beside the app names the commit and the hashes.
bun tools/native/build-sketch.ts --sketch tests/pages/sketches/native-ci-sketch.ts \
  --shader-list tests/native/ci-shader-permutations.txt --out target/native/ci \
  --copy-dir tests/pages/assets/models/optimized:tests/pages/assets/models/optimized \
  --library target/aarch64-linux-android/release/libnull3d_native.so
bun tools/native/build-sketch.ts --sketch tests/pages/sketches/native-ci-sketch.ts \
  --shader-list tests/native/ci-shader-permutations.txt --out target/native/ci-x86_64 \
  --copy-dir tests/pages/assets/models/optimized:tests/pages/assets/models/optimized \
  --library target/x86_64-linux-android/release/libnull3d_native.so
bun tools/native/stage-android-sketch.ts --source target/native/ci
bun tools/native/build-android-lib.ts --live

# Local Chrome reference and host-GPU emulator picture
node bench/native-h2/creek-frame/web/ci-reference.mjs --base http://localhost:5294 \
  --out bench/native-h2/creek-frame/results/reference-chrome-host-ci.png
node bench/native-h2/creek-frame/web/ci-emulator.mjs --serial emulator-5586 \
  --apk target/ws5/ci-arm64-clean.apk \
  --out bench/native-h2/creek-frame/results/emulator-host-gpu-ci.png \
  --run bench/native-h2/creek-frame/results/emulator-host-gpu-ci-run.json \
  --log bench/native-h2/creek-frame/results/emulator-host-gpu-ci-log.txt

# Pixel 9 Chrome reference (hold 1 and 1.0166667) and Pixel 9 app picture through App Automate
node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --base https://bs-local.com:5297 \
  --local-id ws5-ci --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci.png
node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --base https://bs-local.com:5297 \
  --local-id ws5-ci --hold 1.0166667 \
  --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci-later.png
node bench/native-h2/creek-frame/web/ci-live-app.mjs --device "Google Pixel 9" --os-version 17.0 \
  --app target/ws5/ci-arm64-clean.apk \
  --reference bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci.png \
  --out bench/native-h2/creek-frame/results/pixel9-ci.png \
  --run bench/native-h2/creek-frame/results/pixel9-ci-run.json \
  --log bench/native-h2/creek-frame/results/pixel9-ci-log.txt
node bench/native-h2/creek-frame/web/ci-live-app.mjs --device "Google Pixel 9" --os-version 17.0 \
  --app target/ws5/ci-arm64-clean.apk --invalid-call \
  --accepted-run bench/native-h2/creek-frame/results/pixel9-ci-run.json \
  --out bench/native-h2/creek-frame/results/pixel9-ci-invalid-call.png \
  --run bench/native-h2/creek-frame/results/pixel9-ci-invalid-call.json \
  --log bench/native-h2/creek-frame/results/pixel9-ci-invalid-call-log.txt

# Limits, controls and the S20 picture
node bench/native-h2/creek-frame/web/limits.mjs \
  --first bench/native-h2/creek-frame/results/emulator-host-gpu-ci.png \
  --second bench/native-h2/creek-frame/results/pixel9-ci.png \
  --out bench/native-h2/creek-frame/results/limits-galaxy-s20-ci.json
node bench/native-h2/creek-frame/web/ci-emulator.mjs --serial emulator-5586 \
  --apk target/ws5/ci-arm64-clean.apk --omit dot \
  --out bench/native-h2/creek-frame/results/emulator-host-gpu-ci-without-dot.png \
  --run bench/native-h2/creek-frame/results/emulator-host-gpu-ci-without-dot-run.json \
  --log bench/native-h2/creek-frame/results/emulator-host-gpu-ci-without-dot-log.txt
node bench/native-h2/creek-frame/web/ci-emulator.mjs --serial emulator-5586 \
  --apk target/ws5/ci-arm64-clean.apk --invalid-call \
  --accepted-run bench/native-h2/creek-frame/results/emulator-host-gpu-ci-run.json \
  --out bench/native-h2/creek-frame/results/emulator-host-gpu-ci-invalid-call.png \
  --run bench/native-h2/creek-frame/results/emulator-host-gpu-ci-invalid-call.json \
  --log bench/native-h2/creek-frame/results/emulator-host-gpu-ci-invalid-call-log.txt
node bench/native-h2/creek-frame/web/ci-controls.mjs \
  --limits bench/native-h2/creek-frame/results/limits-galaxy-s20-ci.json \
  --out bench/native-h2/creek-frame/results/ci-controls.json
node bench/native-h2/creek-frame/web/ci-live-app.mjs --device "Samsung Galaxy S20" --os-version 10.0 \
  --app target/ws5/ci-arm64-clean.apk \
  --out bench/native-h2/creek-frame/results/galaxys20-ci.png \
  --run bench/native-h2/creek-frame/results/galaxys20-ci-run.json \
  --log bench/native-h2/creek-frame/results/galaxys20-ci-log.txt
node bench/native-h2/creek-frame/web/compare.mjs \
  bench/native-h2/creek-frame/results/pixel9-ci.png \
  bench/native-h2/creek-frame/results/galaxys20-ci.png \
  --limits bench/native-h2/creek-frame/results/limits-galaxy-s20-ci.json
node bench/native-h2/creek-frame/web/ci-live-app.mjs --device "Samsung Galaxy S20" --os-version 10.0 \
  --app target/ws5/ci-arm64-clean.apk --invalid-call \
  --accepted-run bench/native-h2/creek-frame/results/galaxys20-ci-run.json \
  --out bench/native-h2/creek-frame/results/galaxys20-ci-invalid-call.png \
  --run bench/native-h2/creek-frame/results/galaxys20-ci-invalid-call.json \
  --log bench/native-h2/creek-frame/results/galaxys20-ci-invalid-call-log.txt
```

## A1 Galaxy S20 Android 10 small-sketch result

On 2026-12-19 the app started on a Galaxy S20 with Android 10, drew the small sketch on the WebGPU
tier, and its picture passed under the limits written before the run. The limits were committed in
`37697fe56` at 19:08; the Galaxy S20 session ran at 19:16. Their SHA-256 did not change.

Every item of the stated test passes, so the Galaxy S20 part of A1 is passed. The last two were the
look by someone who did not build the change, and the SwiftShader time below. The test above asks for
a look by a person. That rule changed after the test was stated and before the Galaxy S20 run:
section 8 now lets a separate reviewer agent look, by the owner's decision, and the record must say
whether a person or an agent looked. An agent looked.

| Picture | Device and GPU | First frame | PNG SHA-256 | Compared with | Result |
| --- | --- | ---: | --- | --- | --- |
| `emulator-host-gpu-ci.png` | Emulator, API 36, Apple M3 Max | 4009 ms | `c99ea7d0cb942afabb2f30d175735c64ebf8ff707503118e48faf638d84f60a1` | Chrome on the same computer | passed: 0.000% past the threshold, mean 0.0039, max 33 |
| `pixel9-ci.png` | Pixel 9, Android 17, Mali-G715 | 3594 ms | `263da045c61549d683d32a0d6e69790e9f66d103ab4f7c850c65aad51163c5e7` | Chrome on a Pixel 9 | passed: every pixel equal |
| `galaxys20-ci.png` | Galaxy S20 (`SM-G981B`, Exynos 990), Android 10, API 29, Mali-G77, driver r20p0 | 3851 ms | `8164273efc49bb39afaeb16d0d5978cf1db524f62ecdf6e77fccf852b16ca3df` | the Pixel 9 picture, under `limits-galaxy-s20-ci.json` | passed: 0.000% past the threshold, mean 0.0077, max 7, no tile past its limits |

The means in the table are over all three color channels together. The judge averages each channel over
the whole picture and takes the largest of the three averages: 0.011 for the Galaxy S20, where the
limit is 1. 1143 of its 57,600 pixels differ from the
Pixel 9's, 19 of them by more than one level. The emulator and the Pixel 9 differ so little (0.002%
of pixels past the threshold, mean 0.041) that every limit is the lowest that section 8 allows.

| Session | Use |
| --- | --- |
| `a62b06f0dddfb8a713ead90326be9e3913786c24` | Pixel 9 picture |
| `4b9d171dca015164444cd426f2e27f9fc9f2f156` | Pixel 9 invalid GPU call |
| `c7e12203a8640d5a47d0eb45c2f0ffd13464852e` | Galaxy S20 picture |
| `4e03f00edec804892d90dd4bde707669c8b1de6e` | Galaxy S20 invalid GPU call |

Before the Galaxy S20 run, the limits accepted the Pixel 9 and emulator pictures and refused the
wrong ones (`ci-controls.json`):

| Control | Pixels past the threshold | Mean | Tiles past their limits |
| --- | ---: | ---: | ---: |
| Black, and black against black | refused as blank | | |
| Red and blue swapped | 5.931% | 9.54 | 59 |
| Shifted by one pixel | 0.559% | 1.32 | 10 |
| The frame one step later | 0.944% | 1.25 | 5 |
| Without the marker dot | inside the whole-picture limits | | 1, at 32,96 with 3.906% and a mean of 5.03 |

The invalid GPU call gave one validation error on the emulator, the Pixel 9 and the Galaxy S20. Each
was detected as `GPUValidationError`, and the picture stayed the same byte for byte.

**SwiftShader time.** On the shared development computer the first frame took 42.7 to 90.1 s in seven
runs. Two of them went over the 60 s limit: the first after the emulator started, at 90.1 s, and one
at 79.2 s. Four runs of this sketch took turns with four of the sketch from before the moving sphere
and the dot. Their means are 54.3 s and 59.2 s, so the additions did not slow it. Load from other jobs
moves this time by more than the margin, so it settles nothing about CI. `ci-swiftshader-times.json`
has each of these runs; the first two have no run record, and the file says where their times come
from.

The CI job settles it. In CI run 50498717825, on commit `d3209f4f7`, the `native-android` job drew
the first frame in 9982 ms at 320 x 180 on the WebGPU tier. Its emulator has Android 11 (API 30,
x86_64) and SwiftShader. The run before it, 50491797650, drew a frame too, but at 183 x 103, and the
size check refused it: the app took the display's pixel ratio of 2.625, and the Low preset draws at
most 1.5 pixels for each page unit. `41c9822a4` fixes the ratio at 1. The pictures above are not
affected, because the picture mode always had ratio 1.

The look page is `results/s20-look.html`. A separate agent filled in its record on 19 December 2026:
the same scene, drawn right.

## Pixel 9 Creek under water: a build for WebGPU alone

This test was stated at 21:41 on 2026-12-19, before any run. It checks commit `9734e8ed5`. Before
that commit, a build that ships WebGPU alone left an empty WebGL2 piece in each effect that comes from
a shader file. The engine then stopped the sketch the first time that it drew such an effect. Creek
draws one when its camera goes under the water, at 61 to 70 s of its 97 s route.

Two apps were built from `9734e8ed5`. The control app differs only in its sketch, which the plugin of
the commit before built. One line before the sketch set its start option to `at=64`, so the held frame,
1 s later, shows the view under the water. The Chrome picture used the same option. No tracked file
has that line. The phone is a Pixel 9 with Android 17.0, and Chrome ran on the same model.

| Part, with its limit | Result |
| --- | --- |
| The fixed app gives its held picture, with no sketch error and no failure in its log | passed |
| That picture against Chrome's, under the limits of the accepted Creek picture | passed: 10 of 1,555,200 values differ, by 1 level at most; worst tile mean 0.002 |
| The control app fails | failed as it must: live, one sketch error; held, E1408 with `null is not an object (evaluating 'build[target]')` and no picture |
| The fixed app plays the route from 50 s for 45 s with no sketch error | passed: no error; screenshots show the camera go under the water and come out |

| File or app | SHA-256 |
| --- | --- |
| `results/pixel9-underwater.png` | `2178cd95ea03eb0b714960bdc1b2fec737fbd5c3b52b4ae25874d70b4cc49394` |
| `results/reference-chrome-pixel9-underwater.png` | `8d24c84c017940ae5e6b2944b7c21d4cbb3799c49af80082dca05721ab0f3f90` |
| fixed app | `37f0d4cff6e3aa51be32f1a992501ab710b6a0d96f931e2d6f6e700b56cf4b85` |
| control app | `27b9d12a3d2df0947ef61c31bcaeef2cf0056fa0406f0a60637c90a36abeb0af` |

The two records beside the pictures name the files by their place in the run's own checkout. Five tries
gave no result and do not count. The network to the phone service dropped once, which ended one live
run of the control and the first held run of each app. Two tries for the Chrome picture also ended
early, one on a slow first shader build and one on a wrong folder of records.

This play covers 45 s of the route, not all of it. The Galaxy S24, where the fault was first seen, has
not run the fixed app. The control gave no picture, so no test here shows that the limits refuse a view
without the effect.

### The new Pixel 9 and Galaxy S25 series, stated before their first pairs

The tested app is commit `39fe1c35b17bdafcac3d3f638ded470aad3c413f`, APK SHA-256
`1fbe0b33a5f9a1075624dff947c6b5c8d54710330bf4cd2ba8af3663229b2977`. It has the rule change above and these changes
that landed after it: the PowerVR setting described above (`b661654ef`); the native app's blobs that copy a game's
bytes (`01cc364ab`, `bd2ec9c35`); WebGPU-only builds that leave out WebGL2 pieces, wind without `Math.f16round`, and
shader type files (`1279d3ea6`, `9c4f07a8c`, `bbc5ff2d7`; the same work came from main as #862, `28945b1c5`); the
measurement probes in the live app and the CI activity (`4e26d114e`, `ceca3cae0`, `e557e76eb`, `19c3a0419`), which
change nothing in a steady run at the low preset; each worker built once in a web build (`591ad2f18`); events that
reach a closed Android scene ignored (`3e2fb27f5`); the Android main thread kept free while a script runs
(`94d332472`); the reason named when a native scene fails (`ee20963c3`); GPU work given a turn when timers are always
due (`b91d5dd3d`); shader ramps given one result on every GPU (`c7878af4c`), and the falling ramps from main: the
layered clouds and others (`9555e30ee`, #863); the last pause or resume kept (`06a01b17e`); the app's boot log
printing a sketch error by its value, not its stack (`05d8dc348`); the app build refusing an old scene (`561bcd109`);
the scene and library hash that a run really used (`7b1d377fa`, the tree of the trial commit `a48029b58`); joined
effects that still draw when their shaders are missing (`c39a4e963`); the phone page that records a failed load of its
first script (`d594df4e7`) or of its GPU limits (`66418d09f`), and then does not start the engine without those
limits; in a normal load of the speed page it records nothing and starts the engine as before; waterfalls with no
cloud below them (`7754eb0cd`); shaders kept within the 14 values that all phones offer (`9ce979e6f`);
`engine.measure()` counting its seconds and frames over the same time (`6a4dd5f4a`, the same patch as `9e403fbe5`);
the build plugin counting the shader values of add-ons that come compiled (`e3a5d6d27`) and of a linked package
(`9923fc23e`); native faults marked as errors in the log (`b883de19a`); MP3 files without a header decoded as Chrome
does (`45f394928`); a worker's array no longer listed byte by byte (`5db5cd221`); a typed array logged by its kind and
length (`a1c1e1790`); pictures, ports and odd fields carried in a message as Chrome does (`d45be45d6`); the GPU kept
when the window changes its size on Android 10 and 11 (`16f09f68e`); fixed render passes on Arm drivers that mix up
the settings of two passes (`6614f300b`); a game offered only to phones with Vulkan 1.1 (`63bff6339`); a phone told
from a tablet as Chrome does, with the engine choosing the level (`550c614c1`); a slow phone given its window back
after a quick return to the app (`b777d8910`); an app that holds private data of the computer that built it stopped
(`19b178cba`); the player told why a scene did not start (`3005be4f6`) and when a device is too weak for a scene
(`05144be8b`); native code kept out of the web start and new page calls sent to the host (`5ca4aefd2`); the web core's
start guards restored (`2fcb712b7`); the failure text rules tested with the exact logs and the Close button
(`2f905ca87`); a native app built from a set of shader modules without WebGL2 (`56cf0579e`); the C header regenerated
(`76745c63e`); Creek's garden built in short steps (`99e9549f1`); a player able to open an Android game again in one
process (`a47b4caf9`); the job system freed when a game has closed (`df210b86c`); queued GPU uploads bounded and the
window wait made honest (`2ca20d39b`); a large GPU write capped and the held-window guard bounded (`65ec888f5`); one
window's surface held until all its reaper jobs end (`b3c46b745`); replay generator bodies moved into the native
bridge (`499b4a92f`); a forced-loss window release (`8ce30db3f`) that was reverted (`d8fd9cf6b`) and leaves no change;
a branch copy of the preloaded-shader repair (`43b117125`) that was reverted (`a1d7a6e6d`) because main brings it; and
the main changes merged in `9e768af90`, `bfddf5c34`, `05251bebe` and `39fe1c35b`: layered clouds that move like a real
time-lapse (`ab71a8426`, #842); each texture group's real progress, every wait and the pipeline builds reported
(`b6eb14848`, #852); an anisotropy option to glTF loads and shadow lengths in world units (`522c186bc`, #853); camera
flights for the README and ocean tile seams fixed (`ea687e975`, #859); the releases 0.3.0 to 0.3.3 (`3f9b688e6`,
`6bdde26f8`, `34582e56f`, `e71de5c92`) and Vite 8.3.8 (`92e580adc`, #864); add-on loading and porting guidance
(`6c7d4f5b1`, #860); every form of a sketch's address built and its settings kept (`2286b1635`, #865); tree shadows
and far cypress leaves at every zoom (`5ad7228ac`, #872); every engine file that a start downloads counted
(`1fa8bdc3a`, #870); the build machine's folders kept out of the wind module (`0db0399f8`, #868); custom effects drawn
alone when a file that joins them is missing (`d298705fc`, #869); no shader module made for every build of a preloaded
file (`245bddc35`, #866); near-equal shader functions written beside each other (`bfc71ece3`, #876); see-through
things kept whole on a Pixel 7 when a frame draws in two parts (`cc2ba3e66`, #881); the render scale kept in the first
picture after a lost GPU (`d808973d4`, #883); the surface behind a dashed line kept whole on a Pixel 7 (`a993f8dd6`,
#886); Creek's mist kept on GPUs that clamp to the middle value (`c94224610`, #882); quality calibrated at a game's
first run, with a lighter start after a page that vanished (`2b735fc6e`, #888); a second start with WebGL2 after the
GPU refused a WebGPU shader (`f96250abc`); fading cut-out leaves drawn on Adreno 619 and 642L phones (`be86166bf`,
#887); the lost GPU and too-heavy scene report, with error E1302 (`5f6744189`, #892); the analytic sky stand-in's
physical light cached (`87dc0c9be`, #895).
Its scene, its shaders, its engine library and its host library come from a build of that commit in a new checkout, where no earlier build of them was
used. Three more libraries in it are ready-made files: the GPU library, the script engine and the C++ runtime. Before each session a check compares
every file under assets/ and lib/ in the app with that build and that commit. The APK hash covers the rest of the app. The hash over the list of
these files is `dd0894d999710a5779d911eeecc9032565dc0c9b2dd85de81dbfbc5282e24d34`.
The app and Chrome use the same engine core, `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`. Chrome's page is served from an export of the app's own commit. The pair program is
`phone-paired.mjs` `c8bb563e40ef9c1804c9a4ad4ce4cce2d88c697ee257444768e383c97dcebc96` with `phone-web.mjs` `f913980976625a37562ab167e629ab76d07c9fb52f90d096ae5f1186097436c2`. The baselines come from `phone-steady.mjs` `d238adf99d770511be2c0eebc702ef05d6954e49b69b0fd7615521fda7e143e2`. The program reads
the app's log with `phone-log.mjs` `16f089eb52b061b47aee6d1d25532569e8dd4bc35f152d4e60b4643d1c8af8f0`, and the rules that find a failure in it are in `app-log.mjs` `ff1b67756ab163e5abb9cf2da4a7def2cefecfdcd9d69308ceb7dc3a560418eb`.

The test is the old one: N pairs on each phone, where N is set below, the median of the pair ratios (native frame time divided by
Chrome's), and a limit of 1.05. The 60 s window and every condition of a run stay too. No pair of the ended series counts. What was already
known when this was written: the eight ratios of the ended series, and the uncounted runs listed above. Among them are the changed app on the
Pixel 9 (65.76 ms) and Chrome there (66.97 to 68.57 ms). They change nothing in the test.
Those app and Chrome runs drew the Creek scene of commit `30c41fd26`. The cloud shader changed in one line after them, so their times are not times of
the app tested here. On the Galaxy S25 this pass has no native time yet.

One uncounted trial pair ran on a Pixel 9 on 20 December, before N was set: one window of 10 s for the app of commit `a48029b58`, and one for Chrome. It
showed an error in how the engine measured, and it does not count. `engine.measure()` began to count the frames at the call, but it started the clock
only after its own code for the figures had loaded. Chrome loads that code through the tunnel, and the app has it built in. So the seconds were too
few for the frames, and Chrome's frame time came out too short. The trial's ratio was 1.026 with that clock and 0.985 by the gaps between the frames. In
the 60 s windows recorded before, Chrome's frame time was too short by 0.43 to 0.91% on the Pixel 9 and by 0.03 to 1.23% on the Galaxy S25. The
error worked against the app: it could not cause a false pass, but it could cause a false fail. So the fix lowers the app's ratio. In the
eight pairs of the ended series the ratio was 0.006 to 0.012 too high. Commit `6a4dd5f4a` ends it, and the app and the page tested
here both hold that commit. The seconds and the frames now cover the same time, from the call to the end of the window. The frame time stays the
seconds divided by the frames. This way of counting does not change after this statement.
The app's last changes also changed the engine core, so the two old baselines no longer apply. Both run again on the app's commit before any
native pair: seven Chrome pairs on each phone, with the same conditions as before. The program that runs them has
changed since in how it saves and goes on with its record, and it now also refuses a run in which the scene's code fails, the engine reports a failure
or the GPU is lost. The pair count N comes from the formula already in
use: 21 * (s / 0.10)^2, rounded up, where s is the sample standard deviation of the seven new ratios. N is never below the old counts, 59 on the
Pixel 9 and 88 on the Galaxy S25, because a calm baseline of seven pairs can be luck. By the gaps between the frames, the old Galaxy S25 baseline would give 90, not 88.
The floor stays 88, as it was set before. If the formula asks for more than twice those counts, 118 or
176, no native pair runs on that phone and its result is "not decided". A smaller count is never used in its place. N is fixed before the first
native run on either phone.

Each baseline is run once. A complete baseline is never repeated, and the old one is neither mixed in nor used in its place. A baseline that stops
part-way goes on in the same record from the pair that was open, and never starts again from pair 1. The rules below for refused runs hold for the
baselines too, and three failed starts of one pair stop a baseline until the team lead decides. A baseline is never stopped because of a frame time or
a ratio. Its refused runs stay in the record and are listed in the result. If the engine core changes again, both baselines run again by the same rule. The limit of 1.05 and the median do not change.

The result gives the chance of a wrong verdict at the count used: that an app 10% slower passes, or that an equal app fails. It is worked out twice,
with the baseline's spread and with the spread of the native pairs. At the old spreads it is about 3% for 59 and 88 pairs.

Chrome on the Galaxy S25 shows frames at 30 Hz at most, as stated above. That can favor the native side there, and the result will say so.

How a phone is named. The pair program reads two values from outside the app, in the same way for the app and for Chrome: the ID that Android
makes at each start (the boot ID), and the Android ID. It reads them after the measured window has ended and before the session closes, so the
read cannot touch a measured frame. It stores a short hash of each. The boot ID is the phone's name. The Android ID only links two boot IDs of one
phone that was restarted, and the result marks such a link. In a trial on 19 December one Pixel 9 gave the boot hash `f94895fcd9` to a Chrome
session and to an app session. A value that cannot be read is stored as null.

The phone never decides whether a run or a pair counts. The verdict uses all N pairs.

What two phones do to one pair. BrowserStack picks the phone, so the two sides of a pair can run on two phones of one model. The pair's ratio then
also holds the difference between those two phones. If both products draw from the same phones, this is noise, which adds spread and no lean. If the
app and Chrome draw from different groups of phones, it is a lean, and more pairs do not remove it. It is not known which is true. The trial
shows one phone that served both products, and nothing about the rest. Both sides of the baselines were browser sessions on phones without names, so
the baselines say nothing about the app's phones.

Two runs are on one phone when their boot IDs match or their Android IDs match. A null value matches nothing. For each side, the result gives
the phones with their number of runs, and the share of the named runs that were on phones the other side also used. If either share is below
50%, or if fewer than 80% of the runs have a name, the result says that the phones limit the verdict. The verdict itself does not change.

Run order. Odd pairs run the app first and even pairs run Chrome first. One session runs at a time. The series can pause only between pairs, to
share the phones with other work, and never because of a ratio.

Other phone jobs. The series shares its two phone slots with other work. A job may run only between two pairs, never between the two runs of one
pair: the loop holds both slots for the whole pair, also when a run is tried again. A job can warm a phone, and that would slow the first run of the next pair. So the
jobs must fall evenly before the two orders. After a job has run before a pair that counts, the loop frees the slots again only before a pair of
the other order. The loop applies this rule by itself, and nobody lets a job in or keeps it out because of a frame time or a ratio. The loop notes each
gap: its start, its length, and whether a job ran in it. A gap counts as a job when the loop sees another owner of a slot, or when it waits more
than 60 s to get both slots back. A gap that the loop did not watch is marked unknown and counts as a job too: the one before the first pair, and the
one after the loop starts again. A restart can put such a gap before the same order twice, so the result lists the unknown gaps separately. The result gives the number of
jobs before each order and, as information that cannot change the verdict, the median of the pairs with no job before them. The baselines follow the same rule
that no job runs inside a pair, and their jobs are listed too.

When a run is refused. A run is refused only for the conditions in this list, which the program checks, and for a hole in the app's log, described
below. None of them looks at the mean frame time of a run or at the ratio of a pair:
- the session, the page or the app fails, or gives no result in the time allowed;
- the app's log shows a crash, a stop by the system, an engine or GPU error or a lost GPU; in Chrome, the engine reports a failure or a lost GPU from the
  program's first look at the page after the engine exists. The GPU reports an error late, so both sides look once more three seconds after the result;
- the app or the page was hidden or lost the screen during the window;
- the scene's own code throws an error, or its update fails in a frame of the window. In the app an error counts from its start, and in Chrome from
  the program's first look at the page after the engine exists. The count of failed updates covers the whole window on both sides;
- the phone model, size, preset, build, threads, draw path, start options or camera is not the stated one;
- the window's length is more than 2% away from 60 s. That takes more than 1.2 s of extra time: a long frame at the end, in Chrome a slow load of the
  measuring code at the start, or both;
- the app handed fewer than 98% of its frames to the display;
- the two sides' mean draw calls differ by more than 5%, or their cameras differ;
- the server that sends the page to Chrome logs a reload or an error.

A run has at most three attempts. When a run cannot be used after them, or when the two sides of a pair cannot be compared, the whole pair is measured
again. The good run of that pair is set aside, stays in the record, and is listed in the result. If one pair is started three times with no valid
result, the series stops with no verdict, and the team lead decides. The loop that runs the pairs counts the starts in a file, so a restart of the loop
does not reset them. A start that reaches no phone, as in a network fault, is logged and does not count. Every refused run stays in the record with
its reason and, for the app, its log. If the program itself is stopped during an app run, the record keeps the run and the reason, but no log. A start
that was stopped after it reached a phone counts as one of the three. The program is never stopped because of a frame time or a ratio.
The program reads the app's log live from the phone. If a part of it is lost, an error that the scene throws outside its update could be missed. In the
runs of the ended series that gave a result, the app wrote a line at least every 0.4 s during the window. So after each pair a check reads the app's saved
log (`log-gaps.py` `ff07ba8ea05ac77e1d54c02efa37f9a4661897ef959e2681bc75c1d44753e290`). It refuses the run when the time between two of the app's own lines inside the window is more than 1 s longer than the app's longest frame in
that window. The longest frame comes off because an app that stalls writes nothing: such a run is slow and still counts. The check does not use the run's
mean frame time or the ratio. The pair of a refused run is measured again, whatever its result, and this start counts as one of its three. The refused
run stays in the record with its reason and its log. The check does not see a lost piece shorter than about 1 s plus the longest frame, nor a loss
before the window, when the app writes little.
Chrome needs no such check. The page itself keeps the scene's errors and the count of failed updates until the program reads them, so a failed read loses
none of them, and the program reads again.

What ends a series. The last of the N pairs, three failed starts of one pair, or a change to the app, the engine core or a condition. A new series can
act as a second try: with a true ratio of 1.10, one series of 59 pairs passes by chance about 3% of the time, and the better of two about 6%.
So only a fault or a fix with a proved cause may end a series for a change, never a ratio. The result lists every series that was started,
with its pairs, its median and why it ended. The first is the one of 8 pairs, with a median of 1.1528, which the rule change above ended. There is no early
stop, no added pair and no new N from the paired figures. No ratio is quoted as a result before the last pair.

Beside the verdict the result gives the paired SD, the standard error of the median, the refresh rate of both sides, and the number of refused app runs
and refused Chrome runs with their reasons. It also gives, as information that cannot change the verdict, the median of the pairs whose
two sides ran on one phone, with their number, and each phone's median frame time for each side.

After N is committed, and before the first Galaxy S25 pair, there is one uncounted native trial, with its refresh rate and its presents for each frame. It checks the program
and the log only, and it cannot change a rule.

### The pair count of the new series, settled before its first native pair

The two baselines ran on the commit of the tested app, `39fe1c35b`, whose engine core is
`f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`. The statement that sets them
is commit `9d754bf4`. Each baseline is seven 60 s Chrome-against-Chrome pairs from the frozen
export, with the conditions of the statement above and under its rules for refused runs and job
gaps. The records are:

| Phone | Record | SHA-256 |
| --- | --- | --- |
| Google Pixel 9 | `bench/native-h2/creek-frame/results/frame-time-web-web-pixel9-s2-final.json` | `e339684b84b26e7a5d730b3131e0655c5309986f8a4e61f3f487fddbebc34fec` |
| Samsung Galaxy S25 | `bench/native-h2/creek-frame/results/frame-time-web-web-galaxys25-s2-final.json` | `8cbd75920c5a3d951eda5a409a7b29192bd81ceb06ef4cfcafda1300f77a7179` |

Both records are complete: seven pairs each, fourteen sessions, no refused run, and every run on
its first attempt. Their windows ran from 60.11 to 60.44 s. On the Pixel 9 both runs of every pair
reported 60 Hz. On the Galaxy S25 Chrome reported 30 Hz in all runs but one, which reported 15 Hz.

For the Google Pixel 9 the seven pair ratios are 0.976328, 1.183398, 0.990099, 1.002544, 0.774926,
0.867986 and 0.901937. Their median is 0.976328 and the sample standard deviation `s` is
0.12839078. `21 * (s / 0.10)^2` is 34.62, rounded up 35; the floor is 59, so `N` is 59.

For the Samsung Galaxy S25 the seven pair ratios are 0.917868, 1.368778, 1.384193, 1.171271,
1.587397, 0.852249 and 0.868870. Their median is 1.171271 and the sample standard deviation `s` is
0.29286144. `21 * (s / 0.10)^2` is 180.11, rounded up 181; the floor is 88 and twice it is 176.

The statement says: "The pair count N comes from the formula already in use: 21 * (s / 0.10)^2,
rounded up, where s is the sample standard deviation of the seven new ratios. N is never below the
old counts, 59 on the Pixel 9 and 88 on the Galaxy S25, because a calm baseline of seven pairs can
be luck." It also says: "The floor stays 88, as it was set before. If the formula asks for more
than twice those counts, 118 or 176, no native pair runs on that phone and its result is "not
decided". A smaller count is never used in its place. N is fixed before the first native run on
either phone."

So `N` is 59 on the Google Pixel 9, and no native pair runs on the Samsung Galaxy S25: its result
is "not decided". The Pixel 9 series runs with the margin 1.05 and the median as before. The
Galaxy S25 has no native series, so the uncounted S25 native trial that the statement places
before the first Galaxy S25 pair does not run.

The baseline loop freed the phone slots after each pair. The gap before pair 1 is unknown and
counts as a job. The gaps before pairs 2 to 7 were 25 or 26 s long, with a wait of 0 or 1 s, and no
other job ran in them. No job ran inside any baseline pair. The result will list the baselines'
jobs beside those of the Pixel 9 pairs.
### The Pixel 9 series of 39fe1c35b ends at 0 pairs, and the app is fixed

The first series of the app of `39fe1c35b` ended at pair 1 with no pair complete. Three starts of the
native run were refused, each by the handed-to-display rule (the app must hand at least 98% of its
drawn frames to the display): 841 frames with 694 handed, 851 with 644, and 852 with 655. No Chrome
run of the pair was made. The record is `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-s2.json`
(status failed, 0 pairs, 3 failed attempts; app `1fbe0b33a5f9a1075624dff947c6b5c8d54710330bf4cd2ba8af3663229b2977`,
baseline `e339684b84b26e7a5d730b3131e0655c5309986f8a4e61f3f487fddbebc34fec`, pair program
`c8bb563e40ef9c1804c9a4ad4ce4cce2d88c697ee257444768e383c97dcebc96`). The gaps before the three starts
were 25 s each with no other job, and the gap before pair 1 is unknown (`target/ws4/gaps-pixel9-s2.txt`).

The rule was right and the counts were real: the app called `wgpuSurfacePresent` 694, 644 and 655
times for 841, 851 and 852 drawn frames (82.5%, 75.7% and 76.9%), and the app logged no present
failure (its settled-line counters, taken before the window, showed `surfacePresentFailures` 0 with
`surfacePresents` equal to the 108, 128 and 113 frames drawn by then). An uncounted diagnostic build
of `39fe1c35b` with extra counters (one 60 s Pixel 9 window, `diag.apk` 69d3d53d...) showed the
cause: the native sound player's frame callback asks for the next frame at the start of each frame,
and with the frame callback stalled 59.7 ms median in the upload bounds (the 64-write cap was hit
every frame: 71,960 waits, 32.2 s in 60 s), the next frame task was posted before the deferred
present task. The next frame drew into the held texture and its submit joined the pending present:
850 frames, 625 presents, 279 schedule calls skipped as already scheduled, no PresentSurface skip.

Two fixes landed on the branch and were accepted by the reviewer: `da59852f2` (frame requests made
during a frame delivery are held until delivery ends, one platform tick after the callbacks, so the
present task is queued first; and a held-texture flush at a new frame's start) and `726b6b170` (the
accepted upload bounds stay 1 MB bytes, 64 write calls and 256 KB large write; only a steady drawn
frame's uploads may reach 1024 write calls; the held flush moved to the explicit frame boundary
`ReplaySession::BeginFrame`). `60188e522` skips a frame request made during a close and adds the
host tests that pin the ordering and the held texture. An uncounted diagnostic build of the fixed
tree (one 60 s Pixel 9 window, `diag2.apk` 74f783de...) gave 912 drawn frames, 912 presented, steady
present delta 912 = surface presents 912, failures 0, schedule skipped scheduled 0, upload wait
58.6 ms in 60 s (max 0.94 ms) against 32,190 ms, replay median 10.96 ms against 59.7 ms, and cpu
median 16.88 ms. The diagnostic files are under `target/ws10/speed/diag/` and `target/ws10/speed/diag2/`.

The second statement of this series tests the app built from the final head `34c4e1d9` on
`d7f09dcdb`: the shader store (`37bf8c006`, with its fixes `7df0b57cb`, `5c4ecf710` and `34c4e1d92`
and the live-app fix `ed63c57f5`) keeps compiled shaders between app starts, and every test start
of the live app runs with the store off unless the `shader_store` start option asks for it, so
counted runs run with the store off and each app log names its state. The engine core is unchanged
(`f6361ea2...`); the engine's page code changed in the calibration, shader-store and GPU-loss paths,
outside the frame loop and the measuring code, so the Chrome page of the second statement is built
from the same sources except those paths.

### The second Pixel 9 series, stated before its first pair

The tested app is commit `34c4e1d9245142049f325527ac1539cf3bc1957b`, APK SHA-256
`4ca7da78fe149f832153127a78f3ae827d4657469105b0394497b1e4b10c4717`. It has the rule change above, the app of the first
statement of this series (`39fe1c35b`), and these changes that landed after it: keeping one presented frame per drawn
frame (`da59852f2`); the upload bound scoped to steady drawn frames (`726b6b170`); a frame request made during a close
skipped (`60188e522`); compiled shaders kept between app starts (`37bf8c006`), which the live test app leaves off in
every test start unless the `shader_store` start option asks for it, so counted speed runs run with the store off and
each app log names its state; the native target's browser-API scan ignoring TypeScript type names and local bindings
(`ff73d2d9d`); the host test that no longer counts idle system dispatch workers (`d7f09dcdb`); the shader store's
strict Android end reasons and its off setting for every test start (`7df0b57cb`); the calibration and store rules,
where a lost GPU on a device that read kept shaders ends the calibration without a result and a start after a crash
with old pieces stores no level, which also changed the engine's page code in the calibration, shader-store and
GPU-loss paths outside the frame loop and the measuring code (`5c4ecf710`); the live app's Android 10 fix and the
quality-preset wording (`ed63c57f5`); the recovery fix that keeps the no-result note when an old-shader loss ends the
engine (`34c4e1d92`); and the docs commits that carry the first statement, its pair count, its two baseline records
and the shader store's trial phone results (`9d754bf43`, `836d5d4b4`, `cf78ba313`, `b5c591ea6`).
Its scene, its shaders, its engine library and its host library come from a build of that commit in a new checkout, where no earlier build of them was
used. Three more libraries in it are ready-made files: the GPU library, the script engine and the C++ runtime. Before each session a check compares
every file under assets/ and lib/ in the app with that build and that commit. The APK hash covers the rest of the app. The hash over the list of
these files is `adef2dbbf47a3eacff4346bd9d913b315b127785ec5b6b667d30a625f2308168`.
The app and Chrome use the same engine core, `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`. Chrome's page is served from an export of the app's own commit. The pair program is
`phone-paired.mjs` `c8bb563e40ef9c1804c9a4ad4ce4cce2d88c697ee257444768e383c97dcebc96` with `phone-web.mjs` `f913980976625a37562ab167e629ab76d07c9fb52f90d096ae5f1186097436c2`. The baselines come from `phone-steady.mjs` `d238adf99d770511be2c0eebc702ef05d6954e49b69b0fd7615521fda7e143e2`. The program reads
the app's log with `phone-log.mjs` `16f089eb52b061b47aee6d1d25532569e8dd4bc35f152d4e60b4643d1c8af8f0`, and the rules that find a failure in it are in `app-log.mjs` `ff1b67756ab163e5abb9cf2da4a7def2cefecfdcd9d69308ceb7dc3a560418eb`.

The test is the old one: N pairs on each phone, where N is set below, the median of the pair ratios (native frame time divided by
Chrome's), and a limit of 1.05. The 60 s window and every condition of a run stay too. No pair of an ended series counts. What was already
known when this was written: the eight ratios of the ended eight-pair series; the three refused starts of the first series of this app, which
gave no pair; and the uncounted diagnostic runs of the app of `39fe1c35b` and of the fixed tree on the Pixel 9. They change nothing in the test.
The earlier app and Chrome runs drew the Creek scene of commit `30c41fd26`. The cloud shader changed in one line after them, so their times are not times of
the app tested here. On the Galaxy S25 this pass has no native time yet.

One uncounted trial pair ran on a Pixel 9 on 20 December, before N was set: one window of 10 s for the app of commit `a48029b58`, and one for Chrome. It
showed an error in how the engine measured, and it does not count. `engine.measure()` began to count the frames at the call, but it started the clock
only after its own code for the figures had loaded. Chrome loads that code through the tunnel, and the app has it built in. So the seconds were too
few for the frames, and Chrome's frame time came out too short. The trial's ratio was 1.026 with that clock and 0.985 by the gaps between the frames. In
the 60 s windows recorded before, Chrome's frame time was too short by 0.43 to 0.91% on the Pixel 9 and by 0.03 to 1.23% on the Galaxy S25. The
error worked against the app: it could not cause a false pass, but it could cause a false fail. So the fix lowers the app's ratio. In the
eight pairs of the ended series the ratio was 0.006 to 0.012 too high. Commit `6a4dd5f4a` ends it, and the app and the page tested
here both hold that commit. The seconds and the frames now cover the same time, from the call to the end of the window. The frame time stays the
seconds divided by the frames. This way of counting does not change after this statement.
The app's last changes did not change the engine core, so the two baselines stay as settled on this core before
the first series' first native pair. They are not run again. The engine's page code changed in `5c4ecf710` and `34c4e1d92`,
in the calibration, the shader store and the report of a lost GPU; the frame loop and the measuring code did not
change, and the shared control block gained one slot for the loss report, written only when a GPU is lost. The
steady window runs the same frame loop and measuring code as the baselines, on the same engine core. The records
are:

| Phone | Record | SHA-256 |
| --- | --- | --- |
| Google Pixel 9 | `bench/native-h2/creek-frame/results/frame-time-web-web-pixel9-s2-final.json` | `e339684b84b26e7a5d730b3131e0655c5309986f8a4e61f3f487fddbebc34fec` |
| Samsung Galaxy S25 | `bench/native-h2/creek-frame/results/frame-time-web-web-galaxys25-s2-final.json` | `8cbd75920c5a3d951eda5a409a7b29192bd81ceb06ef4cfcafda1300f77a7179` |

Each record holds seven complete Chrome-against-Chrome pairs from the frozen export of commit `39fe1c35b`,
run under the first statement of this series. Both records name that commit and the same engine core, and the
rule ties the baselines to the core. The pair count N comes from the formula already in use:
21 * (s / 0.10)^2, rounded up, where s is the sample standard deviation of the seven baseline ratios. N is
never below the old counts, 59 on the Pixel 9 and 88 on the Galaxy S25, because a calm baseline of seven pairs
can be luck. The floor stays 88, as it was set before. If the formula asks for more than twice those counts,
118 or 176, no native pair runs on that phone and its result is "not decided". A smaller count is never used
in its place.
On the Google Pixel 9 s is 0.128391: the formula gives 34.62, rounded up 35, and the floor of 59 stands, so N
is 59, fixed before its first pair and unchanged. On the Samsung Galaxy S25 s is 0.292861: the formula gives
180.11, rounded up 181, more than twice its floor of 88, so no native pair runs on that phone, its result is
"not decided", and the uncounted native trial that the statement places before its first pair does not run.
The limit of 1.05 and the median do not change.

Each baseline is run once. A complete baseline is never repeated, and the old one is neither mixed in nor used in its place. A baseline that stops
part-way goes on in the same record from the pair that was open, and never starts again from pair 1. The rules below for refused runs hold for the
baselines too, and three failed starts of one pair stop a baseline until the team lead decides. A baseline is never stopped because of a frame time or
a ratio. Its refused runs stay in the record and are listed in the result. If the engine core changes again, both baselines run again by the same rule. The limit of 1.05 and the median do not change.

The result gives the chance of a wrong verdict at the count used: that an app 10% slower passes, or that an equal app fails. It is worked out twice,
with the baseline's spread and with the spread of the native pairs. At the old spreads it is about 3% for 59 and 88 pairs.

Chrome on the Galaxy S25 shows frames at 30 Hz at most, as stated above. That can favor the native side there, and the result will say so.

How a phone is named. The pair program reads two values from outside the app, in the same way for the app and for Chrome: the ID that Android
makes at each start (the boot ID), and the Android ID. It reads them after the measured window has ended and before the session closes, so the
read cannot touch a measured frame. It stores a short hash of each. The boot ID is the phone's name. The Android ID only links two boot IDs of one
phone that was restarted, and the result marks such a link. In a trial on 19 December one Pixel 9 gave the boot hash `f94895fcd9` to a Chrome
session and to an app session. A value that cannot be read is stored as null.

The phone never decides whether a run or a pair counts. The verdict uses all N pairs.

What two phones do to one pair. BrowserStack picks the phone, so the two sides of a pair can run on two phones of one model. The pair's ratio then
also holds the difference between those two phones. If both products draw from the same phones, this is noise, which adds spread and no lean. If the
app and Chrome draw from different groups of phones, it is a lean, and more pairs do not remove it. It is not known which is true. The trial
shows one phone that served both products, and nothing about the rest. Both sides of the baselines were browser sessions on phones without names, so
the baselines say nothing about the app's phones.

Two runs are on one phone when their boot IDs match or their Android IDs match. A null value matches nothing. For each side, the result gives
the phones with their number of runs, and the share of the named runs that were on phones the other side also used. If either share is below
50%, or if fewer than 80% of the runs have a name, the result says that the phones limit the verdict. The verdict itself does not change.

Run order. Odd pairs run the app first and even pairs run Chrome first. One session runs at a time. The series can pause only between pairs, to
share the phones with other work, and never because of a ratio.

Other phone jobs. The series shares its two phone slots with other work. A job may run only between two pairs, never between the two runs of one
pair: the loop holds both slots for the whole pair, also when a run is tried again. A job can warm a phone, and that would slow the first run of the next pair. So the
jobs must fall evenly before the two orders. After a job has run before a pair that counts, the loop frees the slots again only before a pair of
the other order. The loop applies this rule by itself, and nobody lets a job in or keeps it out because of a frame time or a ratio. The loop notes each
gap: its start, its length, and whether a job ran in it. A gap counts as a job when the loop sees another owner of a slot, or when it waits more
than 60 s to get both slots back. A gap that the loop did not watch is marked unknown and counts as a job too: the one before the first pair, and the
one after the loop starts again. A restart can put such a gap before the same order twice, so the result lists the unknown gaps separately. The result gives the number of
jobs before each order and, as information that cannot change the verdict, the median of the pairs with no job before them. The baselines follow the same rule
that no job runs inside a pair, and their jobs are listed too.

When a run is refused. A run is refused only for the conditions in this list, which the program checks, and for a hole in the app's log, described
below. None of them looks at the mean frame time of a run or at the ratio of a pair:
- the session, the page or the app fails, or gives no result in the time allowed;
- the app's log shows a crash, a stop by the system, an engine or GPU error or a lost GPU; in Chrome, the engine reports a failure or a lost GPU from the
  program's first look at the page after the engine exists. The GPU reports an error late, so both sides look once more three seconds after the result;
- the app or the page was hidden or lost the screen during the window;
- the scene's own code throws an error, or its update fails in a frame of the window. In the app an error counts from its start, and in Chrome from
  the program's first look at the page after the engine exists. The count of failed updates covers the whole window on both sides;
- the phone model, size, preset, build, threads, draw path, start options or camera is not the stated one;
- the window's length is more than 2% away from 60 s. That takes more than 1.2 s of extra time: a long frame at the end, in Chrome a slow load of the
  measuring code at the start, or both;
- the app handed fewer than 98% of its frames to the display;
- the two sides' mean draw calls differ by more than 5%, or their cameras differ;
- the server that sends the page to Chrome logs a reload or an error.

A run has at most three attempts. When a run cannot be used after them, or when the two sides of a pair cannot be compared, the whole pair is measured
again. The good run of that pair is set aside, stays in the record, and is listed in the result. If one pair is started three times with no valid
result, the series stops with no verdict, and the team lead decides. The loop that runs the pairs counts the starts in a file, so a restart of the loop
does not reset them. A start that reaches no phone, as in a network fault, is logged and does not count. Every refused run stays in the record with
its reason and, for the app, its log. If the program itself is stopped during an app run, the record keeps the run and the reason, but no log. A start
that was stopped after it reached a phone counts as one of the three. The program is never stopped because of a frame time or a ratio.
The program reads the app's log live from the phone. If a part of it is lost, an error that the scene throws outside its update could be missed. In the
runs of the ended series that gave a result, the app wrote a line at least every 0.4 s during the window. So after each pair a check reads the app's saved
log (`log-gaps.py` `ff07ba8ea05ac77e1d54c02efa37f9a4661897ef959e2681bc75c1d44753e290`). It refuses the run when the time between two of the app's own lines inside the window is more than 1 s longer than the app's longest frame in
that window. The longest frame comes off because an app that stalls writes nothing: such a run is slow and still counts. The check does not use the run's
mean frame time or the ratio. The pair of a refused run is measured again, whatever its result, and this start counts as one of its three. The refused
run stays in the record with its reason and its log. The check does not see a lost piece shorter than about 1 s plus the longest frame, nor a loss
before the window, when the app writes little.
Chrome needs no such check. The page itself keeps the scene's errors and the count of failed updates until the program reads them, so a failed read loses
none of them, and the program reads again.

What ends a series. The last of the N pairs, three failed starts of one pair, or a change to the app, the engine core or a condition. A new series can
act as a second try: with a true ratio of 1.10, one series of 59 pairs passes by chance about 3% of the time, and the better of two about 6%.
So only a fault or a fix with a proved cause may end a series for a change, never a ratio. The result lists every series that was started,
with its pairs, its median and why it ended. The first is the one of 8 pairs, with a median of 1.1528, which the rule change above ended. The
second is the first series of the app of `39fe1c35b`, which three refused starts of its first pair ended with 0 pairs and no median: the app
drew 841, 851 and 852 frames and handed 694, 644 and 655 of them to the display, below the 98% that a run needs, and the fix is the two
changes named above. Its record is committed at `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-s2.json`. There is no early
stop, no added pair and no new N from the paired figures. No ratio is quoted as a result before the last pair.

Beside the verdict the result gives the paired SD, the standard error of the median, the refresh rate of both sides, and the number of refused app runs
and refused Chrome runs with their reasons. It also gives, as information that cannot change the verdict, the median of the pairs whose
two sides ran on one phone, with their number, and each phone's median frame time for each side.

After N is committed, and before the first Galaxy S25 pair, there is one uncounted native trial, with its refresh rate and its presents for each frame. It checks the program
and the log only, and it cannot change a rule.
### Result of the second Pixel 9 series on the Pixel 9

Written 23 December 2026 by the speed operator from the record, the baseline, the gap files and the sessions.

- Statement: commit `60cb33961e28c7057e63a98bf6d9e7cdd80cde00` (the note's section "The second Pixel 9 series, stated before its first pair").
- Branch at writing: HEAD `5b2401388edefe5052709c63f64d760a43fe0c8c`; commits after the statement commit: 5b2401388 docs(native): record counted shader-store phone evidence on the final head (files: .dev/decisions/D-491-keep-compiled-shaders.md; documentation only). The app commit is still `34c4e1d9245142049f325527ac1539cf3bc1957b`; check-build2.sh passes at this head.
- App: commit `34c4e1d9245142049f325527ac1539cf3bc1957b`, APK `target/ws4/final-34c4e1d92.apk` SHA-256 `4ca7da78fe149f832153127a78f3ae827d4657469105b0394497b1e4b10c4717`, app-files hash `adef2dbbf47a3eacff4346bd9d913b315b127785ec5b6b667d30a625f2308168`, engine core `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`.
- Record: `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-s2s.json` SHA-256 `d8aee40bd71b7dd66e752bfc0adcf88418bfb6767ee43d893b5d183370a03a14`; status `complete`; 59 complete pairs, 118 runs, 124 sessions.
- Baseline: `bench/native-h2/creek-frame/results/frame-time-web-web-pixel9-s2-final.json` SHA-256 `e339684b84b26e7a5d730b3131e0655c5309986f8a4e61f3f487fddbebc34fec` (commit `39fe1c35b17bdafcac3d3f638ded470aad3c413f`, core `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`, seven pairs, sample SD 0.128391; formula 21 * (s / 0.10)^2 gives 35, floor 59, N = 59).

#### Verdict

**PASS.** The median of the 59 pair ratios (native frame time divided by Chrome's) is **0.9591**; the limit is 1.05. The rule: the native median pair ratio must be at most 1.05.

| Figure | Value |
| --- | ---: |
| Pairs (N) | 59 |
| Median pair ratio | 0.9591 |
| Mean pair ratio | 0.9617 |
| Paired sample SD (n - 1) | 0.1174 |
| Population SD (n) | 0.1164 |
| Standard error of the median (1.2533 * s / sqrt(n)) | 0.0192 |
| Limit | 1.05 |

Refresh rate of both sides (the display rate each side's engine measured from its frame callbacks): app 60 Hz in 59 of 59 runs; Chrome 60 Hz in 56 of 59 runs, 30 Hz in 2 of 59 runs, 15 Hz in 1 of 59 runs.

Chrome reported less than 60 Hz in pair 26 (30 Hz: Chrome frame time 85.01 ms, app 66.41 ms, ratio 0.7811); pair 40 (30 Hz: Chrome frame time 69.31 ms, app 77.49 ms, ratio 1.1180); pair 47 (15 Hz: Chrome frame time 102.12 ms, app 66.40 ms, ratio 0.6502). These runs passed the checks and stay in their pairs; the rules refuse no run for its refresh rate. A lower refresh rate can favor the native side.

Refused runs: 4 app runs and 0 Chrome runs (reasons below). All refused app runs were device-side interruptions of the visibility check; each refused pair was measured again and accepted.

Galaxy S25: not decided. Its baseline `bench/native-h2/creek-frame/results/frame-time-web-web-galaxys25-s2-final.json` SHA-256 `8cbd75920c5a3d951eda5a409a7b29192bd81ceb06ef4cfcafda1300f77a7179` has sample SD 0.292861; the formula gives 181, more than twice its floor of 88 (176), so no native pair ran on that phone and it has no verdict. The uncounted native trial that the statement places before its first pair did not run. Chrome on the Galaxy S25 shows frames at 30 Hz at most; that can favor the native side there, and there is no native result to say it of.

#### Chance of a wrong verdict at N = 59

The chance that an app 10% slower passes, or that an equal app fails, worked out twice as the statement says: with the baseline's spread and with the spread of the native pairs. Formula: `1 - CDF(0.05 * sqrt(N) / (1.2533 * s))` (target/ws4/review/chance.py).

| Spread | s | Chance at N = 59 |
| --- | ---: | ---: |
| Baseline spread (pixel9-s2 final) | 0.128391 | 0.8% |
| Spread of the 59 native pairs | 0.117367 | 0.5% |

#### The pairs

The 59 ratios, in pair order: 0.9749, 0.9604, 0.8900, 0.9583, 0.9671, 0.9748, 1.0752, 1.0586, 0.9631, 1.0570, 0.9621, 0.8839, 0.9805, 0.9577, 1.1204, 0.8190, 0.8952, 0.9385, 0.8870, 0.9249, 0.8729, 0.8786, 1.0593, 1.0914, 0.8884, 0.7811, 0.8584, 1.1131, 1.1760, 0.9895, 0.9423, 0.8120, 1.1205, 0.9966, 1.0416, 1.0032, 0.8539, 0.9623, 1.0610, 1.1180, 0.9578, 0.9572, 0.9531, 0.9689, 1.3811, 0.9516, 0.6502, 0.7014, 1.0229, 0.9649, 1.1079, 0.9591, 1.0753, 0.9004, 0.9132, 0.8150, 0.8591, 0.8699, 0.8616.

Frame times over all pairs: app median 66.5346 ms (range 65.45 to 94.65); Chrome median 69.6383 ms (range 67.13 to 102.12). Window lengths: app 60.003 to 60.064 s, Chrome 60.341 to 60.410 s (all within the 2% of 60 s).

Odd pairs ran the app first and even pairs ran Chrome first. Each pair passed the program's checks: the phone model, window length, visibility, scene errors, GPU losses, draw-call means within 5% and camera pose equal.

#### Refused runs and set-aside runs

| Pair | Run | Slot | Side | Attempt | Session | Reason | Classification and evidence |
| ---: | ---: | ---: | --- | ---: | --- | --- | --- |
| 1 | 1 | 1 | native | 1 | `1b859b5d4f2a5391372764e96ffb8a199d3e82d9` | run 1 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":18,"hiddenAtEnd":false} | device-side interruption: 10 hide(ime()) calls and 6 audio stream stop/reopen cycles inside the steady window (13 and 9 in the full run log); the app makes no keyboard-hide call |
| 20 | 40 | 2 | native | 1 | `9e76b97202331ec18c679c633707fc42d661751f` | run 40 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":2,"hiddenAtEnd":false} | device-side interruption: 1 hide(ime()) call and 1 audio stream stop/reopen cycle inside the steady window, at 12:44:17 (3 and 4 in the full run log); same system-focus interruption as pair 1 |
| 30 | 60 | 2 | native | 1 | `2c684ec13d3c573c6c21fa319767f8ebc000bae1` | run 60 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":2,"hiddenAtEnd":false} | device-side interruption: 1 hide(ime()) call and 1 audio stream stop/reopen cycle inside the steady window, at 13:28:51 (2 and 4 in the full run log); external focus interruption |
| 33 | 65 | 1 | native | 1 | `19eba17262207f5701fb1707a86dd243d466ea31` | run 65 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":6,"hiddenAtEnd":false} | device-side interruption: 3 hide(ime()) calls and 2 audio stream stop/reopen cycles inside the steady window (hide(ime) at 13:43:53.865, 13:43:55.995, 13:43:58.613; PlayerBase reopen at 13:43:56.131, 13:43:58.743) |

Total refused: 4 app runs, 0 Chrome runs. Each refused pair was started once more and accepted on the retry; the starts file reads: pair 1 failed after session 0 2026-12-22T16:18:24; pair 20 failed after session 39 2026-12-22T20:40:42; pair 30 failed after session 61 2026-12-22T21:25:38; pair 33 failed after session 69 2026-12-22T21:41:58.

Set-aside runs (the good run of a pair whose other side was refused; kept in the record, not counted in a pair):

- Pair 20: the web run 39 (session `233528e505179e48d49133ecc659d8bbacce594f`) was set aside: run 40 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":2,"hiddenAtEnd":false}
- Pair 30: the web run 59 (session `6fd131051397bf7400872a507a438cdc803667ed`) was set aside: run 60 is not comparable: the native page visibility was not steady: {"hiddenAtStart":false,"changes":2,"hiddenAtEnd":false}

#### Phones

How a phone is named: the pair program reads the boot ID and the Android ID after the measured window and before the session closes, and stores a short hash of each. The boot ID hash is the phone's name; the Android ID only links two boot IDs of one phone that was restarted. A value that cannot be read is null. Two runs are on one phone when their boot IDs match or their Android IDs match; a null value matches nothing.

- app: 59 of 59 runs named (100.00%); boot hashes: `b3ad41d826ff` 12, `4fcdb06e23e9` 11, `dfdd5a0d7b18` 11, `3cf1ef1786e3` 8, `763c6b554050` 6, `c835503904c3` 5, `4a7666c23e8c` 4, `71dd13bf9228` 1, `e9f678b17ef2` 1.
- Chrome: 59 of 59 runs named (100.00%); boot hashes: `c835503904c3` 11, `4a7666c23e8c` 10, `3cf1ef1786e3` 9, `4fcdb06e23e9` 8, `dfdd5a0d7b18` 8, `b3ad41d826ff` 7, `763c6b554050` 6.
- Android-ID links: none (no Android ID appears with two boot hashes).
- Shares: app runs on phones the Chrome side also used: 57 of 59 named runs (96.61%); Chrome runs on phones the app side also used: 59 of 59 named runs (100.00%).
- Phones limit the verdict: **no** (the rule: yes when either share is below 50%, or fewer than 80% of the runs have a name). The verdict itself does not change.
- Pairs whose two sides ran on one phone: 0 (information; it cannot change the verdict).

Each phone's median frame time for each side (phones grouped by boot hash and Android-ID links):

| Phone (boot hash) | App runs | App median ms | Chrome runs | Chrome median ms |
| --- | ---: | ---: | ---: | ---: |
| `4fcdb06e23e9` | 11 | 66.5378 | 8 | 69.5460 |
| `b3ad41d826ff` | 12 | 69.9122 | 7 | 72.6245 |
| `dfdd5a0d7b18` | 11 | 71.2301 | 8 | 75.8383 |
| `3cf1ef1786e3` | 8 | 66.2607 | 9 | 68.8311 |
| `c835503904c3` | 5 | 66.4063 | 11 | 69.9499 |
| `4a7666c23e8c` | 4 | 71.9912 | 10 | 69.3780 |
| `763c6b554050` | 6 | 65.9135 | 6 | 69.2030 |
| `71dd13bf9228` | 1 | 65.5590 | 0 | n/a |
| `e9f678b17ef2` | 1 | 66.2958 | 0 | n/a |

#### Other phone jobs and gaps

A job may run only between two pairs, never inside a pair: the loop holds both slots through each pair, also when a run is tried again. The loop writes a gap line at each start; the counted file holds one line per counted pair, the gap that started the start that completed it. A gap counts as a job when the loop sees another owner of a slot, or when it waits more than 60 s to get both slots back. A gap that the loop did not watch is marked unknown and counts as a job too: the one before the first pair and the one after the loop starts again. A restart can put such a gap before the same order twice, so the unknown gaps are listed separately.

- Counted gaps (one per pair, `target/ws4/counted-gaps-pixel9-s2s.txt`): 59 lines. Counted job yes: before native-first pairs 1, 11; before web-first pairs 2. Every other counted gap is job no.
- Unknown gaps, listed separately (unwatched, from the raw log `target/ws4/gaps-pixel9-s2s.txt`): pair 1 (native-first) at 2026-12-22T16:18:24, before the first pair; pair 5 (native-first) at 2026-12-22T18:41:32, after a loop restart; pair 5 (native-first) at 2026-12-22T19:01:51, after a loop restart. The rule counts each as a job before its order.
- Jobs before each order (rule: counted job yes plus unknown gaps): before native-first pairs: 3 pairs (pairs 1, 5, 11); before web-first pairs: 1 pair (pair 2). From the counted lines alone: native-first 2, web-first 1; the unknown gaps add pair 5.
- Other raw gap lines marked job yes (starts that reached no phone or were retried before the start that completed the pair; the counted line of each pair is the last one): pair 5 at 2026-12-22T17:59:06 (length 3253 s, wait 3228 s); pair 5 at 2026-12-22T18:07:10 (length 472 s, wait 447 s); pair 5 at 2026-12-22T18:09:47 (length 145 s, wait 120 s); pair 5 at 2026-12-22T18:17:01 (length 422 s, wait 397 s); pair 5 at 2026-12-22T18:25:04 (length 472 s, wait 447 s); pair 5 at 2026-12-22T18:59:09 (length 985 s, wait 960 s).
- Median of the pairs with no job before them (information; it cannot change the verdict): 0.9578 over 55 pairs under the rule; from the counted lines alone 0.9580 over 56 pairs.
- No job ran inside any pair: the loop holds both slots from the start of a pair through its end, including every retry of it, and opens one session at a time.

Restarts of the pair loop. The loop exits when five starts in a row reach no phone; a supervisor watches the plan and restarts the loop when the slots are free.

- Exit 1 at 18:25, five starts reached no phone: 17:59 pair 5, Automate Mobile held; 18:07 pair 5, Automate Mobile held; 18:09 pair 5, Automate Mobile held; 18:17 pair 5, Automate Mobile held; 18:25 pair 5, Automate Mobile held.
- Exit 2 at 19:01, five starts reached no phone: 18:41 pair 5, both slots held; 18:42 pair 5, both slots held; 18:59 pair 5, App Automate held; 19:00 pair 5, App Automate held; 19:01 pair 5, App Automate held.
- After the last restart 2 more start(s) reached no phone before a start ran: 19:01 pair 5, App Automate held; 19:02 pair 5, App Automate held.
- Supervisor (`target/ws10/speed/work/supervisor-s2s.log`): 2026-12-22 18:27:32 supervisor start; 2026-12-22 18:27:32 loop not running (record paused, 4 pairs); watching the Automate Mobile plan; 2026-12-22 18:39:41 Automate Mobile plan free (0 of 1); starting the loop; 2026-12-22 19:01:25 loop not running (record paused, 4 pairs); watching the Automate Mobile plan; 2026-12-22 19:01:26 Automate Mobile plan free (0 of 1); starting the loop; 2026-12-22 20:44:42 record failed with 19 pairs: exit.
- In the first block the Automate Mobile slot was held by a session outside this workstream (a Galaxy S25 Chrome build); in the second block Automate Mobile was held at 18:41 and 18:42 (App Automate also held then), and App Automate at 18:59, 19:00 and 19:01, while the store-evidence runs used the account. While the loop was stopped no phone session was opened and the record did not change. The supervisor exited at 20:44:42 when the record briefly read failed with 19 pairs; the loop kept running.

- Baselines (the same rule, no job inside a pair): Pixel 9 baseline (`target/ws4/gaps-baseline-pixel9-s2.txt`): 7 gap lines, all before web-web pairs: unknown before pair 1 (the gap before the first pair; the rule counts it as a job); 0 job yes, 6 job no; the no-job gaps are 25 s long with waits up to 0 s. Galaxy S25 baseline (`target/ws4/gaps-baseline-galaxys25-s2.txt`): 7 gap lines, all before web-web pairs: unknown before pair 1 (the gap before the first pair; the rule counts it as a job); 0 job yes, 6 job no; the no-job gaps are 25 to 26 s long with waits up to 1 s.

#### Series started

The result lists every series that was started, with its pairs, its median and why it ended.

| Series | App | Pairs | Median | Why it ended | Record |
| --- | --- | ---: | ---: | --- | --- |
| First | `30c41fd26` | 8 | 1.1528 | A change to the app: the clock of `engine.measure()` corrected (`6a4dd5f4a`); the rule change. No verdict. | `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-partial.json` |
| Second (first series of the app of `39fe1c35b`) | `39fe1c35b` | 0 | none | Three refused starts of pair 1: the app handed fewer than 98% of its drawn frames to the display (drawn/handed 841/694, 851/644, 852/655). No verdict. | `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-s2.json` |
| Third (this series) | `34c4e1d92` | 59 | 0.9591 | The last of its 59 pairs. | `bench/native-h2/creek-frame/results/frame-time-native-web-pixel9-s2s.json` |

#### Conditions, hashes and sessions

- Conditions: 60 s windows (`seconds` 60); 59 pairs; Low preset (`low`); 960 x 540 canvas at pixel ratio 1; indirect draw path; the whole adapter; governor off (render scale 1); camera pinned at the opening pose (`still-route`); a fresh app process and a fresh page load for every run; odd pairs app first, even pairs Chrome first; one session at a time. Web query: `demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off&narrow=off&render-scale=1&still-route&creek-probe`; native URL options: `render-scale=1&still-route`. Tolerances: window 0.02, presented frames 0.02; slow frame 50 ms.
- Device: Google Pixel 9, Android 17.0; Chrome 152.0.0.0 (`Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36`).
- Hashes: app commit `34c4e1d9245142049f325527ac1539cf3bc1957b`; engine core `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`; APK `4ca7da78fe149f832153127a78f3ae827d4657469105b0394497b1e4b10c4717`; harness `bench/native-h2/creek-frame/web/phone-paired.mjs` `c8bb563e40ef9c1804c9a4ad4ce4cce2d88c697ee257444768e383c97dcebc96`; helper `bench/native-h2/creek-frame/web/phone-web.mjs` `f913980976625a37562ab167e629ab76d07c9fb52f90d096ae5f1186097436c2`; baseline `bench/native-h2/creek-frame/results/frame-time-web-web-pixel9-s2-final.json` `e339684b84b26e7a5d730b3131e0655c5309986f8a4e61f3f487fddbebc34fec`.
- Frozen programs and rules: `phone-paired.mjs` `c8bb563e40ef9c1804c9a4ad4ce4cce2d88c697ee257444768e383c97dcebc96`, `phone-web.mjs` `f913980976625a37562ab167e629ab76d07c9fb52f90d096ae5f1186097436c2`, `phone-steady.mjs` `d238adf99d770511be2c0eebc702ef05d6954e49b69b0fd7615521fda7e143e2`, `phone-log.mjs` `16f089eb52b061b47aee6d1d25532569e8dd4bc35f152d4e60b4643d1c8af8f0`, `app-log.mjs` `ff1b67756ab163e5abb9cf2da4a7def2cefecfdcd9d69308ceb7dc3a560418eb`, `log-gaps.py` `ff07ba8ea05ac77e1d54c02efa37f9a4661897ef959e2681bc75c1d44753e290`.
- Sessions: 124 in all: 118 for the paired runs, 4 for refused attempts, 2 for set-aside runs.
- Source: `frozen-export` from `target/ws4/export-34c4e1d92`; served core verified: True; source dirty: False; record written 2026-12-22T15:29:40.692Z.
- Server log (Chrome page server): log `target/ws4/server-paired-pixel9-s2s.log`, event pattern `page reload|hmr update|Failed to resolve|Pre-transform error|Internal server error|\[vite\].*\[console\.error\]|server restarted`. Each Chrome run records the slice it read (from byte, to byte, truncated, events); the record check below tests that no run has an event and none is truncated.

#### Record checks

- OK: record status complete.
- OK: 59 pairs.
- OK: pairs numbered 1 to N in order.
- OK: runsCompleted 118.
- OK: no partialRun and no openPair.
- OK: ratio rule text.
- OK: record verdict matches the median and the limit.
- OK: every pair run has the app commit, core, APK and harness, and ratio = native/web.
- OK: every pair run is clean (no error, no loss, no server-log event) and runs in the stated order.
- OK: record summary figures equal the figures from the pairs.
- OK: no run was refused by the log check.
- OK: every refused run has a classification.
- OK: the starts file matches the refused attempts and no pair reached three failed starts.
- OK: every session is a paired run, a refused attempt or a set-aside run.
- OK: each boot hash has one Android ID.
- OK: log-gaps.py exits 0 (no hole in any accepted app log).
- OK: frozen programs and app-log.mjs and log-gaps.py unchanged.
- OK: check-build2.sh passes (app, export, core, programs and the committed statement agree).
- Largest log gap minus longest frame over the accepted app logs: 0.188 s (pair 6: gap 0.338 s at 11:11:07.173, longest frame 0.150 s; the limit is 1 s beyond the longest frame).
