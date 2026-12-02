# H2 BrowserStack runner: native-binding matrix

Updated: 2026-12-02 07:25 +08.

## Status

The two-mode matrix is complete. The iOS rows come from the hardened `0cc54324` build; the Android
rows are the accepted records from the earlier run, kept as the team lead directed. Every record
is accepted and holds both modes.

The apps bundle the final replay file, 590,843 bytes, SHA-256
`8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`.

Records: `bench/native-h2/runner/results-binding.json`. App record:
`bench/native-h2/runner/apps-binding.json`. The earlier `results.json` and `apps.json` were not
changed.

## Uploaded apps

- iOS: `bs://9af8b75b473b8f37923c8ac137f64581c216a58d`, SHA-256
  `0cc5432473c5c335d797d630c364e17542c35102b93ff64f0b1df0be7198e76d`, 84,926 bytes. The hardened
  build logs one wrapper object from `runModesJSON`, with a fixed summary that always carries the
  sink.
- Android: `bs://7624af8f1eb5f1ab6454def3a85d4496d4f01b46`, SHA-256
  `72f34bcb059e86c0cd5602b26b67635fa6b3667030888e9e4db916216f62a004`, 27,060,712 bytes. The APK
  hash is `72f34bcb`; its embedded bundle hash is `8719a14c`. The two values are separate.

## Results

All times in ms. One app launch runs both modes. `nativeCallsPerFrame` is 1,455 for the native
mode and 0 for JS-only. Every mode reports 1,425 commands, 614 draws, 0 skipped draws and 300
frames.

| Device | System | JS median | JS p95 | JS mean | Native median | Native p95 | Native mean | Delta median | ns/call | Source |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| iPhone 17 | iOS 26 | 0.498 | 0.948 | 0.569 | 1.001 | 1.129 | 1.014 | 0.503 | 345.7 | screen |
| iPad Pro 13 2025 | iOS 26 | 0.451 | 0.523 | 0.461 | 0.950 | 1.001 | 0.955 | 0.499 | 343.0 | screen |
| Samsung Galaxy S24 | Android 16.0 | 1.147 | 1.601 | 1.208 | 2.217 | 2.366 | 2.236 | 1.070 | 735.4 | device-log |
| Google Pixel 9 | Android 17.0 | 1.177 | 1.416 | 1.251 | 2.362 | 2.445 | 2.399 | 1.185 | 814.4 | device-log |

`nativeCallSink` is 534,356,778,750 on both iOS devices and 698,644,500 on both Android phones.
Every record's `gpuCallsPerFrame` method counts sum to 1,455 in both modes, matching the
`nativeCalls` counter.

## Acceptance

Every record passes: `commandCount` 1425, `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0,
`frames` 300. The JS mode has `native` false, `nativeCallsPerFrame` 0, `nativeCallSink` 0 and a
method sum of 1,455. The native mode has `native` true, `nativeCallsPerFrame` 1455 and a positive
`nativeCallSink`. Each mode record carries its `mode` label and the ten summary figures. The
runner marks a record rejected and the session failed when any check differs.

## Provenance

- iOS rows: build `h2-native-binding-2026-12-02-ios-hardened`, commit
  `1ca312157716...`, from the two authorized rerun sessions on iPhone 17 and iPad Pro 13 2025.
- Android rows: build `h2-native-binding-2026-12-02`, commit `23d82e92037b...`, kept unchanged
  from the first matrix as directed.
- The top-level `build` and `commit` name the iOS rerun; the Android rows keep their own session
  links and commit.
- Sessions: four in the first matrix plus two in the authorized iOS rerun. No other sessions.

## Build history

- iOS `513af9e7...` (89,268 bytes): two lines per launch, not used.
- iOS `6a05352f...` (85,119 bytes): one-line build, accepted in the first matrix, then superseded
  by the hardened build.
- iOS `0cc54324...` (84,926 bytes): fixed summary field list, sink always present. This is the
  result build for the iOS rows.
- Android `99162cff...` appeared in an earlier message; no APK with that hash exists. The APK is
  `72f34bcb...` and the bundle is `8719a14c...`.

## Method

- One app launch runs both modes; the runner reads the `js` and `nativeHook` keys.
- iOS: App Automate's device log does not carry the app's `NSLog` lines. The runner reads the
  `H2RESULT:` summary and the full wrapper from the on-screen result view.
- Android: the app writes one `H2RESULT:` line whose JSON holds `js` and `nativeHook`. The line is
  about 3.8 KB and logcat may split it; the runner joins the pieces and reads the device log.
- The iPad device log returned zero bytes; the screen supplied both modes.

## Android JIT pass (run)

The same APK `72f34bcb` ran with the `jit` intent extra (`--ez jit true`) on the two Android
devices. Both sessions passed with runtime `android-jsc-jit` on both modes, 1,455 calls per frame
and a positive sink.

| Device | JS median / p95 / mean (ms) | Native median / p95 / mean (ms) | Delta median | ns/call |
| --- | --- | --- | ---: | ---: |
| Samsung Galaxy S24 | 0.295 / 0.563 / 0.375 | 1.195 / 1.229 / 1.183 | 0.900 | 618.6 |
| Google Pixel 9 | 0.573 / 0.687 / 0.566 | 1.391 / 1.415 / 1.398 | 0.818 | 562.2 |

Both modes report 1,425 commands, 614 draws, 0 skipped and 300 frames; every `gpuCallsPerFrame`
method count sums to 1,455. The sink is 698,644,500 on both. The sessions are:

- Galaxy S24: https://app-automate.browserstack.com/builds/8bdeec21df3124abedff09d2f54644483d251c14/sessions/9440ea7711830cd9e34e0c95778346f4bfefefdf
- Pixel 9: https://app-automate.browserstack.com/builds/8bdeec21df3124abedff09d2f54644483d251c14/sessions/1999aff9fc50b30115eda401009da209ff75a728

The command was:

```sh
node bench/native-h2/runner/run.mjs \
  --only galaxys24,pixel9 \
  --android-jit \
  --expect-runtime android-jsc-jit \
  --apps bench/native-h2/runner/apps-binding.json \
  --out bench/native-h2/runner/results-binding-jit.json \
  --build h2-native-binding-jit-2026-12-02
```

The results are in `results-binding-jit.json`; the no-JIT matrix in `results-binding.json` is
untouched. For context, the user's Galaxy S24+ (SM-S926B, Android 17) ran the same APK both ways:
no JIT gave 1.146 ms replay and 2.230 ms with calls; JIT gave 0.515 ms and 1.342 ms. Both show the
JIT engaging on a phone.

## Limitations

- The benchmark uses a mock GPU. The figures are the replay cost, not a frame time, and not a GPU
  measurement.
- The hook models a numeric binding call with four integers. Descriptor methods pass argument
  fields, so their real conversion cost is higher; the native figures are a lower bound for those.
- Both Android and iOS run with the JIT off. One run per device, apart from the authorized iOS
  rerun on the hardened build.
- The iOS result is read from the screen. The full wrapper was parsed, so the records keep
  `gpuCallsPerFrame`; a narrower screen would leave only the summary fields.

## Commands

```sh
cd /Users/ram/orca/workspaces/null3d/h2-native-spike
node bench/native-h2/runner/upload.mjs --out bench/native-h2/runner/apps-binding.json <app>
node bench/native-h2/runner/run.mjs \
  --only iphone17,ipadpro13 \
  --apps bench/native-h2/runner/apps-binding.json \
  --out bench/native-h2/runner/results-binding.json \
  --build h2-native-binding-2026-12-02-ios-hardened
```
