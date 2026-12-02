# H2 iOS binding v2: simulator result, IPA and open items

Status: the iOS app runs all four binding modes, the descriptor corpus and the scene benchmark in
the simulator, and the signed development IPA is built. **The device run is not done.** No iPhone or
iPad figure exists for `nativeObjects`, `nativePacked` or the scene modes. The simulator uses the
host JIT, so its times are a functional check, not the device case.

## Artifacts

| Item | Value |
| --- | --- |
| Binding bundle | `bench/native-h2/replay/replay-bench.js`, 652,067 bytes |
| Binding bundle SHA-256 | `798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2` |
| Scene bundle | `bench/native-h2/scene/scene-bench.js`, 1,390,760 bytes |
| Scene bundle SHA-256 | `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11` |
| IPA | `bench/native-h2/ios/artifacts/H2Bench-binding-scene-2026-12-02.ipa` |
| IPA size | 403,214 bytes |
| IPA SHA-256 | `0dea2943214aced0d7915f175cdc102b830ecdd1318ddaf030b609ffcaba8dc3` |
| Embedded binding bundle | 652,067 bytes, SHA-256 `798e3d93...4e78d2` |
| Embedded scene bundle | 1,390,760 bytes, SHA-256 `311ff605...aa7f11` |
| Signing | Apple Development: Ramesh Nair (MDCZ7ZF3V5), team `7YJQA645M2` |
| Binding simulator record | `bench/native-h2/ios/artifacts/simulator-modes-v2-2026-12-02.json` |
| Scene simulator record | `bench/native-h2/ios/artifacts/scene-modes-2026-12-02.json` |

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

The packed reader in `H2Bench/PackedDecoder.swift` is a real field decoder:

- It reads word 1 for the payload word count and checks the payload fits the view.
- It verifies word 0 equals the `op` argument. A mismatch throws a JavaScript exception and fails
  the run.
- It loads the field table from `Null3DReplayBench.nativeFields` and reads every field for the op
  from the payload in the table's order: scalars, `f64` pairs, UTF-16 strings, optional-string
  presence words, object presence words, array counts and elements, and data samples.
- It requires the walk to consume exactly the declared payload. A short read, an overrun, an unknown
  field or a field with the wrong type throws instead of returning a partial count.
- It returns `(payloadWords + 2) * 4`, the bytes actually consumed including the two header words.

The logical byte units follow the bundle's field walk: four bytes for a scalar, eight for an `f64`,
a length word plus two bytes per UTF-16 unit for a string, a presence word for an optional field,
and a length word plus its 32-bit words for a data sample.

## Simulator result

iPhone 17 simulator, iOS 27.0, in-process JavaScriptCore with the host JIT. 30 warm-up frames, 300
measured frames, 3 repeats (900 samples). Times are milliseconds per frame.

| Mode | Median | p95 | Mean | Min / max | Calls/frame | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 0.021 | 0.067 | 0.033 | 0.019 / 2.763 | 0 | - | - |
| `nativeHook` | 0.445 | 0.479 | 0.447 | 0.407 / 0.567 | 1,455 | - | - |
| `nativeObjects` | 0.463 | 0.519 | 0.474 | 0.442 / 1.126 | 1,455 | 40,898 | 9,647 |
| `nativePacked` | 0.456 | 0.496 | 0.497 | 0.410 / 11.868 | 1,455 | 54,876 | 9,647 |

Per-repeat medians:

| Mode | Repeat 1 | Repeat 2 | Repeat 3 |
| --- | ---: | ---: | ---: |
| `js` | 0.022 | 0.022 | 0.021 |
| `nativeHook` | 0.447 | 0.444 | 0.445 |
| `nativeObjects` | 0.503 | 0.463 | 0.456 |
| `nativePacked` | 0.468 | 0.455 | 0.422 |

The first `nativeObjects` repeat is cold in the simulator. The `nativePacked` maximum of 11.868 ms
is one simulator scheduling outlier; its p95 is 0.496 ms.

Every mode reports 1,425 commands, 614 draws, 0 skipped draws, 300 frames and a `gpuCallsPerFrame`
method sum of 1,455. The v2 sinks are non-zero and equal the host's bytes read over the measured
frames of the last repeat: 12,269,400 for `nativeObjects` and 16,462,800 for `nativePacked`.

The byte figures match the bundle's JavaScript reader exactly: the Node proof in
`notes/h2-binding-v2.md` reports 40,898 bytes per frame for `nativeObjects` and 54,876 for
`nativePacked`, the same sinks, and 9,647 fields per frame. Because the same field walk gives the
bytes, this match also checks the field set and the optional-field handling.

## What each mode measures

- `nativeObjects` measures one native C callback per hooked method that reads the descriptor through
  the JavaScriptCore object API. It includes property lookup, array indexing, number and boolean
  conversion, string conversion and the 64-byte data samples. It does not include any packing.
- `nativePacked` measures the bundle's JavaScript packing of each call into one reused `Uint32Array`
  plus one native C callback that decodes every field from contiguous words. It avoids the
  per-property object access but pays the packing.
- The two modes are not a decomposition of one another. Object mode has no pack and packed mode has
  no property access, so their difference mixes packing against object access and does not isolate
  field-read cost. No per-field cost is derived from the difference.

`nativeObjects.nativeFieldCount` is 0 in the result. The harness does not track an external
object-host field count, so it reports zero for that mode; `nativePacked.nativeFieldCount` is 9,647
from the packer. The host's own counters supply both totals below, and they are equal.

## Host counters and field counts

The host counters cover the whole launch: three setup replays, 990 warm-up and measured frames, and
21 corpus passes.

| Counter | Value |
| --- | ---: |
| Object calls | 1,446,231 |
| Object fields | 9,902,547 |
| Object bytes | 42,585,840 |
| Packed calls | 1,446,231 |
| Packed fields | 9,902,547 |
| Packed words | 14,343,600 |
| Packed bytes | 57,374,400 |
| Packed failures | 0 |

The counts decompose exactly, which checks that every phase reached the host and that the
per-frame figures match the bundle:

- Calls: 990 frames x 1,455 = 1,440,450; 21 corpus passes x 257 = 5,397; three setup replays x 128
  = 384. Total 1,446,231.
- Fields: 990 x 9,647 = 9,550,530; 21 x 15,839 = 332,619; three setup replays x 6,466 = 19,398.
  Total 9,902,547. The object and packed decoders report the same total.
- Object bytes: 990 x 40,898 = 40,489,020; 21 x 96,226 = 2,020,746; three setup replays x 25,358 =
  76,074. Total 42,585,840.
- Packed bytes: 990 x 54,876 = 54,327,240; 21 x 140,196 = 2,944,116; three setup replays x 34,348 =
  103,044. Total 57,374,400.

The setup replay makes 128 hooked calls, 6,466 fields and 25,358 object bytes. The setup is outside
the measured frame, so these do not enter any per-frame figure.

## Corpus

257 fresh descriptor calls per pass, one cold pass then 20 warm passes. Figures per pass.

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 257 | 15,839 | 96,226 | 1.138 | 0.665 | 0.726 |
| `nativePacked` | 257 | 15,839 | 140,196 | 0.642 | 0.438 | 0.563 |

The corpus fields and bytes match `notes/h2-binding-v2.md` exactly. The corpus builds fresh
descriptors and arrays on every pass, so the time includes allocation and polymorphic shape cost.
The corpus calls the hooks directly and its own `bytes` figure is the expected logical size; the
host's returns are not summed into it.

## Scene path in the same IPA

The same app and IPA also run `bench/native-h2/scene/scene-bench.js` through the `Scene` mode switch.
Its simulator record is `bench/native-h2/ios/artifacts/scene-modes-2026-12-02.json`. Every scene
figure is the TypeScript pipeline plus a JavaScript core stub, never a Rust-core figure. The
corrected workload reports `motionChanged` and `frameToFrameChanged` true in every mode, the scene
views match the stub addresses, the dirty bits clear, and the checksums agree across repeats. The
scene figures are in the iOS README.

## Deviations and open items

- **The device run is not done.** The IPA is built and signed, but no iPhone or iPad has run it.
  The device case is interpreted JavaScriptCore, so these JIT simulator times are not the phone
  figures.
- **The object-mode field count is not in the bundle result.** The harness reports 0 for
  `nativeObjects` because it does not read an external host's field counter. The host's own counter
  and the packed decoder both give 9,647 fields per frame.
- **The v2 figures include the bundle's proxy.** The v2 modes wrap the mock objects so the hook
  sees the real arguments. That proxy cost is inside `nativeObjects` and `nativePacked`, and outside
  `js` and `nativeHook`.
- **Session order is fixed.** One launch runs `js`, `nativeHook`, `nativeObjects`, `nativePacked`,
  then the corpus. The first v2 repeat is cold. The result reports per-repeat figures, but no
  paired same-process delta between modes.
- **The v2 schema omits some engine fields.** `vertex.constants`, `premultipliedAlpha`,
  `minBindingSize` and `hasDynamicOffset` are not read and not invented. The bundle note records the
  same limit.
- **The harness labels the v1 hook as external too.** `nativeHook.nativeHost` is `"external"` in
  this result. This is a label change in the v2 bundle, not a change to the v1 hook.
- **No failures.** The simulator launch completed, all three summary cap checks passed (645 bytes
  for v1, 891 for v2, 761 for corpus, each under 900), the packed decoder reported zero failures,
  and the full JSON was written.

## Reproduction

```bash
cd bench/native-h2/ios
bash scripts/run-simulator.sh
bash scripts/build-ipa.sh
```

The simulator script installs the app and prints the `H2RESULT:` line. The full binding result is in
the app's `Documents/h2-result-v2.json`; launch with `--scene` for the scene result in
`Documents/h2-scene-result.json`. The build script archives and exports the signed IPA to
`build/export/H2Bench.ipa`.
