# H2 iOS binding v2: simulator and iPad results, IPA and open items

Status: the iOS app runs all four binding modes, the descriptor corpus and the scene benchmark on
the simulator and on the iPad Pro 11-inch 2018. The iPad is the no-JIT case and is the phone-case
record. The signed development IPA is built and installed on the iPad. No BrowserStack session was
used.

## Artifacts

| Item | Value |
| --- | --- |
| Binding bundle | `bench/native-h2/replay/replay-bench.js`, 652,067 bytes |
| Binding bundle SHA-256 | `798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2` |
| Scene bundle | `bench/native-h2/scene/scene-bench.js`, 1,390,760 bytes |
| Scene bundle SHA-256 | `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11` |
| IPA | `bench/native-h2/ios/artifacts/H2Bench-binding-scene-2026-12-02.ipa` |
| IPA size | 403,216 bytes |
| IPA SHA-256 | `908f9d7f035f5348b4720b76e839ac64046db8fb4a96593107065de23e0d1167` |
| Embedded binding bundle | 652,067 bytes, SHA-256 `798e3d93...4e78d2` |
| Embedded scene bundle | 1,390,760 bytes, SHA-256 `311ff605...aa7f11` |
| Device | iPad Pro 11-inch 2018, `iPad8,1`, iOS 26.7, UDID `00008027-000639021E07002E` |
| Signing | Apple Development: Ramesh Nair (MDCZ7ZF3V5), team `7YJQA645M2` |
| Device binding record | `bench/native-h2/ios/artifacts/ipadpro2018-device-binding-2026-12-02.json` |
| Device scene record | `bench/native-h2/ios/artifacts/ipadpro2018-device-scene-2026-12-02.json` |
| Simulator binding record | `bench/native-h2/ios/artifacts/simulator-modes-v2-2026-12-02.json` |
| Simulator scene record | `bench/native-h2/ios/artifacts/scene-modes-2026-12-02.json` |

The archive and export both succeeded with automatic signing. The app was installed and launched on
the iPad with `devicectl`; it was not uploaded to BrowserStack.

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

## Device result: iPad Pro 2018, no JIT

iPad Pro 11-inch 2018, iOS 26.7, in-process JavaScriptCore in interpreter mode. 30 warm-up frames,
300 measured frames, 3 repeats (900 samples). Times are milliseconds per frame.

| Mode | Median | p95 | Mean | Min / max | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 1.063 | 1.129 | 1.074 | 1.010 / 1.981 | 0 | 0 | - | - |
| `nativeHook` | 3.016 | 3.082 | 3.012 | 2.900 / 4.255 | 1,455 | 534,356,778,750 | - | - |
| `nativeObjects` | 5.051 | 5.292 | 5.146 | 4.976 / 7.273 | 1,455 | 12,269,400 | 40,898 | 9,647 |
| `nativePacked` | 8.174 | 10.234 | 8.364 | 8.012 / 10.595 | 1,455 | 16,462,800 | 54,876 | 9,647 |

Per-repeat medians:

| Mode | Repeat 1 | Repeat 2 | Repeat 3 |
| --- | ---: | ---: | ---: |
| `js` | 1.062 | 1.067 | 1.062 |
| `nativeHook` | 3.014 | 3.022 | 3.012 |
| `nativeObjects` | 5.148 | 5.020 | 5.032 |
| `nativePacked` | 8.133 | 8.194 | 8.191 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws, 300 frames and a
`gpuCallsPerFrame` method sum of 1,455. The v2 sinks are non-zero and equal the host's bytes read:
12,269,400 for `nativeObjects` and 16,462,800 for `nativePacked`. The packed run completed with the
expected field and byte totals, so the decoder did not fail on any call.

Device corpus, 257 fresh descriptor calls per pass, one cold pass and 20 warm passes:

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 257 | 15,839 | 96,226 | 4.423 | 3.903 | 3.976 |
| `nativePacked` | 257 | 15,839 | 140,196 | 9.619 | 9.446 | 9.524 |

The device is 6.8 times the simulator for `nativeHook`, 10.9 times for `nativeObjects` and 17.9
times for `nativePacked`. The `js` replay alone is 50 times the simulator because the whole replay
runs interpreted. On the device the packed mode is slower than the object mode: the bundle's
JavaScript packing loop runs interpreted, and it dominates the native field decode. The object mode
pays native JavaScriptCore property access. This is a mechanism difference, not a field-access
delta.

## Device scene result: iPad Pro 2018, no JIT

iPad Pro 11-inch 2018, iOS 26.7, interpreter. N = 1000, M = 4096, 45 warm-up frames, 180 measured
frames, 3 repeats. Times are milliseconds per frame.

| Mode | Busy median | Busy p95 | Update median | Update p95 | Transforms | Batches | Replay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ts` | 5.521 | 5.622 | 5.477 | 5.564 | 0.007 | 0.004 | - |
| `ts-faithful` | 6.809 | 7.052 | 5.385 | 5.618 | 1.369 | 0.011 | - |
| `ts-faithful-replay` | 6.914 | 7.048 | 5.496 | 5.611 | 1.370 | 0.011 | 0.045 |

Every mode reports `motionChanged` and `frameToFrameChanged` true, the scene views match the stub
addresses, the dirty bits clear, and the checksums agree across repeats. The `ts` checksum is
3,438,678,040; the faithful modes share 1,881,422,701. Each frame makes about 20 calls into the
stub. The detail suite gives a per-object slope of 2,331 ns and a command-record cost of 881 ns.
These are the TypeScript pipeline plus a JavaScript core stub, never a Rust-core figure.

## Simulator result: JIT

iPhone 17 simulator, iOS 27.0, in-process JavaScriptCore with the host JIT. 30 warm-up frames, 300
measured frames, 3 repeats (900 samples). Times are milliseconds per frame.

| Mode | Median | p95 | Mean | Min / max | Calls/frame | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 0.021 | 0.067 | 0.033 | 0.019 / 2.763 | 0 | - | - |
| `nativeHook` | 0.445 | 0.479 | 0.447 | 0.407 / 0.567 | 1,455 | - | - |
| `nativeObjects` | 0.463 | 0.519 | 0.474 | 0.442 / 1.126 | 1,455 | 40,898 | 9,647 |
| `nativePacked` | 0.456 | 0.496 | 0.497 | 0.410 / 11.868 | 1,455 | 54,876 | 9,647 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws, 300 frames and a method sum of 1,455.
The v2 sinks are 12,269,400 and 16,462,800. The packed decoder reported zero failures.

Simulator corpus, 257 calls and 15,839 fields per pass:

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 257 | 15,839 | 96,226 | 1.138 | 0.665 | 0.726 |
| `nativePacked` | 257 | 15,839 | 140,196 | 0.642 | 0.438 | 0.563 |

Simulator scene, same N/M and frame settings:

| Mode | Busy median | Busy p95 | Update median | Update p95 | Transforms | Batches | Replay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ts` | 0.142 | 0.161 | 0.137 | 0.154 | 0.001 | 0.001 | - |
| `ts-faithful` | 0.121 | 0.134 | 0.107 | 0.119 | 0.009 | 0.003 | - |
| `ts-faithful-replay` | 0.121 | 0.131 | 0.107 | 0.117 | 0.008 | 0.003 | 0.003 |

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
from the packer. The host's own counters on the simulator read 9,902,547 fields over the whole
launch for both object and packed. The device result carries the same 9,647 fields per frame and the
same byte totals.

## Deviations and open items

- **The device result is interpreted.** The iPad runs JavaScriptCore without a JIT; the simulator
  uses the host JIT. The device table is the phone-case record; the simulator table is a
  functional comparison.
- **The object-mode field count is not in the bundle result.** The harness reports 0 for
  `nativeObjects`; the packed field count is 9,647. The host's own counters and the packed decoder
  agree on the field walk.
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
- **No failures.** The simulator and iPad runs completed, the summary cap checks passed, the packed
  decoder produced the expected sinks and field totals, and the full JSON was written on both
  devices.

## Reproduction

```bash
cd bench/native-h2/ios
bash scripts/run-simulator.sh
bash scripts/build-ipa.sh
export H2_DEVICE_UDID=00008027-000639021E07002E
bash scripts/run-device.sh binding
bash scripts/run-device.sh scene
```

The simulator full result is in the app's `Documents/h2-result-v2.json`; launch with `--scene` for
the scene result. The device script installs, launches and copies the results to
`artifacts/ipadpro2018-device-{binding,scene}-2026-12-02.json`. No BrowserStack session is used.
