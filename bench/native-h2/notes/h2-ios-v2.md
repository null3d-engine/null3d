# H2 iOS binding v2: simulator result, IPA and open items

Status: the iOS app runs all four modes and the descriptor corpus in the simulator and the signed
development IPA is built. **The device run is not done.** No iPhone or iPad figure exists for
`nativeObjects` or `nativePacked`. The simulator uses the host JIT, so its times are a functional
check, not the device case.

## Artifacts

| Item | Value |
| --- | --- |
| Bundle | `bench/native-h2/replay/replay-bench.js`, 649,708 bytes |
| Bundle SHA-256 | `e46237ea1fc7a35feb0fe24735075472168090824556e7974e27db8be384830f` |
| IPA | `bench/native-h2/ios/artifacts/H2Bench-binding-v2-2026-12-02.ipa` |
| IPA size | 114,775 bytes |
| IPA SHA-256 | `f095601ccc371f267b6564e140fd1b0bb59bab972849d55e14faceecc37eb1de` |
| Embedded bundle | 649,708 bytes, SHA-256 `e46237ea1fc7a35feb0fe24735075472168090824556e7974e27db8be384830f` |
| Signing | Apple Development: Ramesh Nair (MDCZ7ZF3V5), team `7YJQA645M2` |
| Simulator record | `bench/native-h2/ios/artifacts/simulator-modes-v2-2026-12-02.json` |

The archive and export both succeeded with automatic signing. The IPA is not uploaded and not
installed on a device.

## Host implementation

`H2Bench/NativeBindingHooks.swift` installs `__h2NativeCallObject` and `__h2NativeCallPacked` with
`JSObjectMakeFunctionWithCallback`, so each call enters a C callback with no Swift block and no
autoreleased `JSValue` wrapper. The v1 `__h2NativeCall` block is unchanged.

The object reader walks the fields in the order the bundle exports in
`Null3DReplayBench.nativeFields`. It uses `JSObjectGetProperty`, `JSObjectGetPropertyAtIndex`,
`JSValueToNumber`, `JSValueToStringCopy`, `JSValueIsBoolean` and the typed-array API. Property-name
atoms are cached per context. Nothing is retained after a call returns.

The packed reader takes word 0 as the op, word 1 as the payload word count, and reads only that
many further words from the reused `Uint32Array`. It returns 8 bytes for the two header words plus
4 bytes per payload word.

The logical byte units follow the bundle's field walk: four bytes for a scalar, eight for an
`f64`, a length word plus two bytes per UTF-16 unit for a string, a presence word for an optional
field, and a length word plus its 32-bit words for a data sample.

## Simulator result

iPhone 17 simulator, iOS 27.0, in-process JavaScriptCore with the host JIT. 30 warm-up frames, 300
measured frames, 3 repeats (900 samples). Times are milliseconds per frame.

| Mode | Median | p95 | Mean | Min / max | Calls/frame | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 0.022 | 0.066 | 0.032 | 0.019 / 1.001 | 0 | - | - |
| `nativeHook` | 0.438 | 0.465 | 0.440 | 0.411 / 0.536 | 1,455 | - | - |
| `nativeObjects` | 0.461 | 0.530 | 0.476 | 0.446 / 1.113 | 1,455 | 40,898 | 9,647 |
| `nativePacked` | 0.294 | 0.332 | 0.392 | 0.279 / 21.151 | 1,455 | 54,876 | 9,647 |

Per-repeat medians:

| Mode | Repeat 1 | Repeat 2 | Repeat 3 |
| --- | ---: | ---: | ---: |
| `js` | 0.022 | 0.023 | 0.022 |
| `nativeHook` | 0.439 | 0.447 | 0.432 |
| `nativeObjects` | 0.508 | 0.460 | 0.457 |
| `nativePacked` | 0.295 | 0.289 | 0.296 |

The first `nativeObjects` repeat is cold in the simulator; the later two are about 0.46 ms. The
`nativePacked` maximum of 21.151 ms is one simulator scheduling outlier; the p95 is 0.332 ms.

The v1 hook enters a Swift block; both v2 hooks enter a C callback. A comparison across that
boundary mixes the callback mechanism with the argument shape. Within the C-callback family the
object reader costs 0.167 ms per frame more than the packed reader (0.461 against 0.294 ms), about
17 ns per field. The packed figure being below the v1 hook does not show that a packed binding is
cheaper than a numeric call; it shows the C callback costs less than the Swift block.

Every mode reports 1,425 commands, 614 draws, 0 skipped draws, 300 frames and a `gpuCallsPerFrame`
method sum of 1,455. The v2 sinks are non-zero and equal the host's bytes read over the measured
frames of the last repeat: 12,269,400 for `nativeObjects` and 16,462,800 for `nativePacked`.

The byte figures match the bundle's JavaScript reader exactly: the Node proof in
`notes/h2-binding-v2.md` reports 40,898 bytes per frame for `nativeObjects` and 54,876 for
`nativePacked`, the same sinks, and 9,647 fields per frame. Because the same field walk gives the
bytes, this match also checks the field set and the optional-field handling.

`nativeObjects.nativeFieldCount` is 0 in the result. The harness does not track an external
object-host field count, so it reports zero for that mode; `nativePacked.nativeFieldCount` is 9,647
from the packer. The host's own object counter supplies the object-mode figure below.

## Host counters and field counts

The host counters cover the whole launch: three setup replays, 990 warm-up and measured frames, and
21 corpus passes.

| Counter | Value |
| --- | ---: |
| Object calls | 1,446,210 |
| Object fields | 9,902,442 |
| Object bytes | 42,543,672 |
| Packed calls | 1,446,210 |
| Packed words | 14,322,537 |
| Packed bytes | 57,290,148 |

The counts decompose exactly, which checks that every phase reached the host and that the
per-frame figures match the bundle:

- Calls: 990 frames x 1,455 = 1,440,450; 21 corpus passes x 256 = 5,376; three setup replays x 128
  = 384. Total 1,446,210.
- Object fields: 990 x 9,647 = 9,550,530; 21 x 15,834 = 332,514; three setup replays x 6,466 =
  19,398. Total 9,902,442.
- Object bytes: 990 x 40,898 = 40,489,020; 21 x 94,218 = 1,978,578; three setup replays x 25,358 =
  76,074. Total 42,543,672.
- Packed bytes: 990 x 54,876 = 54,327,240; 21 x 136,184 = 2,859,864; three setup replays x 34,348 =
  103,044. Total 57,290,148.

The setup replay makes 128 hooked calls, 6,466 object fields and 25,358 object bytes. The setup is
outside the measured frame, so these do not enter any per-frame figure.

## Corpus

256 fresh descriptor calls per pass, one cold pass then 20 warm passes. Figures per pass.

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 256 | 15,834 | 94,218 | 1.344 | 0.726 | 0.809 |
| `nativePacked` | 256 | 15,834 | 136,184 | 0.412 | 0.250 | 0.305 |

The corpus fields and bytes match `notes/h2-binding-v2.md` exactly. The corpus builds fresh
descriptors and arrays on every pass, so the time includes allocation and polymorphic shape cost.
The corpus calls the hooks directly and its own `bytes` figure is the expected logical size; the
host's returns are not summed into it.

## Deviations and open items

- **The device run is not done.** The IPA is built and signed, but no iPhone or iPad has run it.
  The device case is interpreted JavaScriptCore, so these JIT simulator times are not the phone
  figures.
- **The object-mode field count is not in the bundle result.** The harness reports 0 for
  `nativeObjects` because it does not read an external host's field counter. The host's own counter
  gives 9,647 fields per frame, which matches the bundle's JavaScript reader.
- **The v2 figures include the bundle's proxy.** The v2 modes wrap the mock objects so the hook
  sees the real arguments. That proxy cost is inside `nativeObjects` and `nativePacked`, and outside
  `js` and `nativeHook`.
- **Session order is fixed.** One launch runs `js`, `nativeHook`, `nativeObjects`, `nativePacked`,
  then the corpus. The first v2 repeat is cold. The result reports per-repeat figures, but no
  paired same-process delta between modes.
- **The v2 schema omits some engine fields.** `vertex.constants`, `premultipliedAlpha`,
  `minBindingSize` and `hasDynamicOffset` are not read. The bundle note records the same limit.
- **The harness labels the v1 hook as external too.** `nativeHook.nativeHost` is `"external"` in
  this result. This is a label change in the v2 bundle, not a change to the v1 hook.
- **No failures.** The simulator launch completed, all three summary cap checks passed (645 bytes
  for v1, 891 for v2, 761 for corpus, each under 900), and the full JSON was written.

## Reproduction

```bash
cd /Users/ram/orca/workspaces/null3d/h2-native-spike/bench/native-h2/ios
bash scripts/run-simulator.sh
bash scripts/build-ipa.sh
```

The simulator script installs the app and prints the `H2RESULT:` line. The full result is in the
app's `Documents/h2-result-v2.json`. The build script archives and exports the signed IPA to
`build/export/H2Bench.ipa`.
