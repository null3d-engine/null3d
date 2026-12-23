# A4 template pictures

The three starter templates hold a deterministic frame, run on the Android emulator and a phone,
and pass the section 8 picture limits on both. The game template also shows its score on a phone.
The measurements are on commit `60f3174406` (`feat(native): save a debug app's scene picture and
pin start option order`), which adds the debug capture extra to the template app and start option
precedence tests; the rendered pictures come from the same template sources and engine as
`67699425f9`.

## Test before the run

- One commit `60f3174406`. The template debug APKs are built by `null3d build android --abi
  arm64-v8a` from that commit: empty `e670ae6f797cc06a296db07751277e096f808cfd6f580cbe84bda86c009a065b`,
  game `03a6dd10895ce6ed48a1639d6e22784c5e83d3601af4d071e530d8174c11fd2c`, product
  `a9de0feb8541a656f69df025e2777e26b620a464e621fb51b16cc92bbefb1ebb` (SHA-256). The library AAR is
  `a32c62b60bb972fa857572540c5f2ccbe1f9a671905b52c27ca1c785b37e820c`.
- Preset Low, hold 1 s (frame 61), WebGPU tier with the indirect draw path (`directDraws` false).
  The named preset fixes the governor.
- App picture: the debug app starts with `null3d_options` `preset=low&hold=1` and `null3d_capture
  scene.png`. With a capture file the host runs at a pixel ratio of 1.5, so the canvas is 720 x 1616
  CSS pixels (1080 x 2424 pixels), which fills the Pixel 9's 1080 x 2424 scene surface. Enabling the
  capture copies the scene surface alone with PixelCopy to a PNG in the app's external files folder;
  it contains no system bars and no native UI overlay. A release app ignores the extra.
- Web picture: the same commit's template page, built for the web with the null3D Vite plugin and
  the template's `shader-permutations.txt`, built with URL switches on for the hold switch, and
  served over HTTPS through a BrowserStack Local tunnel with `?preset=low&hold=1&gpu=webgpu`. A
  style pins the canvas CSS to 720 x 1616 pixels: Chrome's DPR 2.625 is capped by the Low preset's
  1.5 pixel ratio, giving the same 1080 x 2424 drawing buffer. The picture is the engine's held
  frame read back from the page (`__null3dHold.pixels`).
- Limits: the repository image-test limits, at most 0.1% of pixels past a colour threshold of 0.1
  and a mean difference of at most 1.00 level of 255, and each 32 x 32 tile within 1% and 1.00 level
  (`bench/native-h2/creek-frame/web/compare.mjs`).

## Pixel 9, Android 17.0 (BrowserStack App Automate and Automate)

| Template | App session | Chrome session | Differing pixels | Past threshold | Mean (levels) | Max | Verdict |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| empty | `c00a1f5f2c01a118a70fc0c569bc98148828825b` | `9e2c4d48602a7f32401d96b232d0da3b7e6caf4d` | 0.000% | 0.000% | 0.000 | 0 | passed |
| game | `50a661e37b8c027f5b46374ac9065ce3bcf1a7ec` | `a0c687dce647e57a5ee3288ef865aedcf3f7af93` | 0.002% | 0.000% | 0.000 | 2 | passed |
| product | `c17ddd0ff96f59951c6f0d42f2240ed7f5434781` | `8b63d98866ab52dbe57bdeda0ce77b4e1e8a61e5` | 0.000% | 0.000% | 0.000 | 0 | passed |

The empty and product pictures match byte for byte. The game picture differs on 0.002% of pixels
by at most 2 levels, and no tile is past its limits. ws10-reviewer, who did not build
the change, looked at all six Pixel 9 pictures: the cube faces, the game's rocks, gems, player and
shadows, and the vase highlights and gold torus reflections appear the same. A wrong pair is
refused: empty compared with product differs on 54.665% of pixels past the threshold, and the
judge gives a mean of 75.03 levels (the per-channel describe line reads 68.9068;
`results/pixel9/fault-cross-template.txt`).

The interactive game run on the same phone and APK starts at `Gems: 0`, turns the player with one
upward swipe, and shows `Gems: 1` (`results/pixel9/score.json`, `score-0.png`, `score-1.png`).
The app's UI tree read the text from the native score view.

## Android 16 emulator with the computer's GPU (`-gpu host`)

The Android 36 (API 36) emulator ran with `-gpu host`, `wm size 1080x1920` and `wm density 160`.
The app capture runs at a pixel ratio of 1.5 (CSS 720 x 1280), and Chrome for Testing on the same
computer (Apple M3 Max) drew at viewport 720 x 1280 CSS pixels and DPR 1.5, so both buffers are
1080 x 1920.

| Template | Differing pixels | Past threshold | Mean (levels) | Max | Verdict |
| --- | ---: | ---: | ---: | ---: | --- |
| empty | 0.006% | 0.000% | 0.000 | 1 | passed |
| game | 0.316% | 0.000% | 0.002 | 15 | passed |
| product | 0.755% | 0.000% | 0.006 | 31 | passed |

Every tile is within its limits. The differences are single-level rounding on the cube's edges and
on the silhouettes and highlights of the game and product scenes; I looked at the emulator pictures
and they show the same scene as the web pictures.

The Creek live app ran on the same emulator under the merged start options. Its hold capture wrote
the 960 x 540 PixelCopy picture `creek-live.png` with RGBA SHA-256 `8a9a4f57d170c5b3c238a662d89f391c59931197647f77e206438ce25700ef89`,
and its steady probe logged `NULL3D_CREEK_STEADY_PROBE_OK`.

## `run android` reload (symlink push)

The `null3d run android` watcher rebuilt a changed sketch into a fresh emulator app and reloaded it
without a new install. After install and start on pid 3622 (logs `NULL3D_APP_OPEN`, then
`NULL3D_APP_READY`), `files/` held no pushed folder. Two edits to the sketch colour (`#4a8cff`,
then `#ff4a4a`, then `#4aff4a`) made the watcher log `Changed: src/sketch.ts. Rebuilding...` and
`Reloaded the sketch (68 files) on emulator-5594 without reinstalling` twice, 10 s apart. The app
logged `NULL3D_APP_RELOAD` then `NULL3D_APP_READY` each time, on the same pid 3622, and the
pictures changed from blue (mean 6, 100, 183) to red (162, 27, 24) to green (29, 141, 15).

After the first push, `files/` held `.null3d.next.3743` and the symlink `null3d ->
.null3d.next.3743`. After the second push, `files/` held only `.null3d.next.3799` and `null3d ->
.null3d.next.3799`: the old versioned folder was removed. The records are `reload-run.log`,
`reload-logcat.log`, `reload-files-*.txt`, `reload-link*.txt`, `reload-pid-*.txt` and
`reload-before.png`, `reload-after1.png`, `reload-after2.png` in `results/emulator/`. The push
script's versioned folder, atomic symlink switch, failure fallback and legacy folder migration are
also covered by `android.test.ts`.

## Files

- `results/pixel9/` holds the app and web PNGs, JSON facts with session ids, logs and compare
  verdicts.
- `results/emulator/` holds the emulator and Chrome for Testing pictures, JSON facts, compare
  verdicts, the Creek live hold and steady logs and the `run android` reload proof.
