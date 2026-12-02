# H2 runner v2 acceptance

This note states the result shapes that the BrowserStack runner reads for the binding v2 apps, the
checks it applies, the dry-run evidence against the recorded results, and the points that only a
device session can settle.

Code: `bench/native-h2/runner/run.mjs` and `bench/native-h2/runner/lib/result.mjs`.

Bundle checked: `bench/native-h2/replay/replay-bench.js`, 650,651 bytes, SHA-256
`000bfc025c4bcdafb5326e095b9e38d0563ae65f52dc42442d1f45ff1164e2cf`. The packed payload size and
the corpus totals did not change from the earlier v2 bundle.

## 1. Accepted shapes

The runner reads three markers and any bare JSON object. The marker names are fixed by the apps;
`--marker` still changes only the v1 marker.

| Marker | Writer | Shape |
| --- | --- | --- |
| `H2RESULT` | both apps | A wrapper with `js` and `nativeHook`, or one mode object per line |
| `H2V2RESULT` | iOS app log | A wrapper with `nativeObjects` and `nativePacked` |
| `H2CORPUS` | iOS app log | The corpus object |

A wrapper that holds `nativeObjects`, `nativePacked` or `corpus` is a v2 result. A result with only
`js` and `nativeHook` is a v1 result.

### Android

One `H2RESULT` line holds all four modes and the corpus:

```text
H2RESULT:{"js":{...},"nativeHook":{...},"nativeObjects":{...},"nativePacked":{...},"corpus":{...},"packedFieldMismatches":0}
```

The line is about 9 KB, so logcat splits it across several entries. The runner joins the entries
after it strips their logcat prefixes. The same parser reads the real emulator log
`bench/native-h2/android/results/emulator-v2-no-jit.log`.

### iOS

The app logs the compact v1 summary, then the two v2 modes, then the corpus:

```text
H2RESULT:{"js":{...},"nativeHook":{...}}
H2V2RESULT:{"nativeObjects":{...},"nativePacked":{...}}
H2CORPUS:{"callsPerPass":256,"passes":20,"object":{"cold":{...},"warm":{...}},"packed":{...}}
```

The compact lines use a fixed short field list. `H2RESULT` carries `mode`, `runtime`, `medianMs`,
`p95Ms`, `frames`, `commandCount`, `drawCallsPerFrame`, `skippedDrawsPerFrame`,
`nativeCallsPerFrame` and `nativeCallSink`. `H2V2RESULT` adds `nativeBytesPerFrame`,
`nativeFieldCount` and `nativeHost`. `H2CORPUS` carries the compact cold and warm figures.

The app also shows `H2RESULT:` and the full wrapper in its result view. The full wrapper carries
`gpuCallsPerFrame` and the rest of each mode. The runner reads the full wrapper from the screen
when it is visible, and the compact markers from the log when they are visible.

Mode identity comes from the `mode` label or, when the label is absent, from the `native` flag.
The label is checked first, so a compact v2 line need not repeat the `native` flag.

## 2. Exact checks

A v2 result must hold all four modes, `js`, `nativeHook`, `nativeObjects` and `nativePacked`, and
the corpus. A v1 result must hold `js` and `nativeHook`. A missing result is one problem per mode.

Every required mode is checked for:

- `commandCount` 1,425, `drawCallsPerFrame` 614 and `skippedDrawsPerFrame` 0.
- `frames` 300.
- The runtime label from `--expect-runtime`, when given.
- `gpuCallsPerFrame`, when present: the sum of the method entries is 1,455. The `nativeCalls` and
  `nativeSink` keys at the end of the map are metadata and do not enter the sum. When
  `nativeCalls` is present it must equal `nativeCallsPerFrame`.

`js` is checked for `nativeCallsPerFrame` 0 and `nativeCallSink` 0. When the `native` flag is
present it must be false. When `gpuCallsPerFrame.nativeSink` is present it must be 0.

Each hooked mode, `nativeHook`, `nativeObjects` and `nativePacked`, is checked for
`nativeCallsPerFrame` 1,455 and a `nativeCallSink` above zero. When the `native` flag is present it
must be true.

The two v2 modes are also checked for:

- `nativeHost` `external`. A `javascript` host means that no external hook ran, so the mode
  measured the bundle's own reader.
- `nativeBytesPerFrame` 40,898 in object mode and 54,876 in packed mode.
- A non-zero `nativeCallSink` equal to `nativeBytesPerFrame` times `frames`, that is 12,269,400 for
  object mode and 16,462,800 for packed mode over 300 frames.
- `gpuCallsPerFrame.nativeSink` equal to `nativeBytesPerFrame`, when the map is present.
- `nativeFieldCount` 9,647 in packed mode. In object mode it must be 0 when the host is external;
  the bundle does not see an external host's field reads, so the byte total is the proof of the
  walk.

The corpus is checked in both the cold and the warm pass of both modes:

- `callsPerPass` 256, and 256 calls in each pass.
- 15,834 fields in each pass.
- 94,218 bytes in object mode and 136,184 bytes in packed mode.

`--expect-v2` makes a result that lacks the v2 modes and the corpus a rejection. Without it, a
result that carries no v2 data is read as v1, as the two-mode apps reported. With it, the wait
also holds the session open until the four modes and the corpus are all visible, so a live log
that returned the v1 summary before the v2 lines cannot end the session early.

## 3. Dry-run evidence

`--check-result <file>` runs the same parsing and acceptance as a live session. It starts no
session and needs no credentials.

Accepted, exit 0:

```text
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/ios/artifacts/simulator-modes-v2-2026-12-02.json
  v2 result from a JSON document
  modes: js, nativeHook, nativeObjects, nativePacked
  corpus: present
  accepted

node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-f91b5cd-no-jit-h2-result.json
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-f91b5cd-no-jit.log
  the fresh Android record and its log, the same result and exit 0

node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-no-jit.json
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-jit.json
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-pinned-no-jit-h2-result.json
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-pinned-jit-h2-result.json
  the same result and exit 0

node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-no-jit.log
node bench/native-h2/runner/run.mjs --check-result bench/native-h2/android/results/emulator-v2-jit.log
  v2 result from a text
  modes: js, nativeHook, nativeObjects, nativePacked
  corpus: present
  accepted
```

The iOS simulator artifact was recorded before the final bundle. Its figures did not change,
because the final fix changed only the packed word 0 and left the payload size and the corpus
alone. It still passes.

The two logs are the real emulator logs with the split line. They prove that the join works on the
recorded input, not only on a JSON file.

The iOS simulator artifact holds the full wrapper, so it exercises the wrapper path. The compact
`H2RESULT`, `H2V2RESULT` and `H2CORPUS` lines were built from the same recorded object with the
app's fixed field lists, because the log lines are not part of the artifact. Three forms were
checked and each was accepted: the compact lines alone, the same lines with syslog prefixes, and
the result-view text with the compact summary and the full wrapper.

The accepted v2 record also proves that the method sum excludes the metadata keys. If they were
included, the object map would sum to 1,455 + 1,455 + 40,898 = 43,808, not 1,455.

Rejected, exit 1, one doctored record at a time:

| Change | Reported problem |
| --- | --- |
| `nativePacked.nativeCallsPerFrame` 1454 | `nativeCallsPerFrame 1454 (expected 1455)` |
| `nativeObjects.nativeCallSink` 0 | `nativeCallSink 0 (expected a positive number)` |
| `nativePacked.nativeBytesPerFrame` 54,875 | `nativeBytesPerFrame 54875 (expected 54876)` |
| Corpus removed | `the corpus result is missing` |
| One method count lowered by one | `gpuCallsPerFrame sums to 1454 (expected 1455)` |
| `nativeObjects.nativeFieldCount` 9,647 | `nativeFieldCount 9647 (expected 0)` |
| `nativePacked` removed | `the nativePacked result is missing` |
| `nativePacked.nativeHost` `javascript` | `nativeHost javascript (expected external)` |
| `js.native` true | `js: native true (expected false)` |

A v1-only wrapper, made from the same record without the v2 modes and the corpus, is accepted as
v1 without `--expect-v2` and rejected with it: the `nativeObjects`, `nativePacked` and corpus
results are missing. The two-line v1 form with the `js-only` and `native-calls` labels is also
accepted.

## 4. Ambiguities that a session may expose

- **The iOS device log may not carry the app's `NSLog` lines.** App Automate's iOS device log does
  not hold them, so `H2V2RESULT` and `H2CORPUS` may be invisible there. The runner then depends on
  the full wrapper in the result view, which holds all four modes and the corpus. If the view or
  its accessibility text is cut, the runner sees no v2 data. Pass `--expect-v2` so that this case
  is a rejection and not a v1 pass.
- **The result view may be cut.** The full wrapper is about 9 KB. If the screen dump cuts it, the
  compact lines still give the workload, the calls, the sink, the bytes and the field count, but
  `gpuCallsPerFrame` is absent and the per-method sum check is skipped. An incomplete JSON object
  does not parse, so no partial mode is accepted.
- **The compact lines are at their cap.** The app checks 900 bytes for each line. The recorded
  lines are under that cap. A longer runtime label or a larger sink could make the app drop a
  compact line; the full wrapper is then the only v2 source.
- **Corpus on iOS.** A v2 result requires the corpus. If neither the `H2CORPUS` line nor the full
  wrapper is readable, the record is rejected. This is deliberate: a v2 launch always runs the
  corpus, so a missing corpus means the runner did not see the result. The open question is
  whether a real iOS screen session exposes the full wrapper. A device run answers it.
- **The object field count is 0 for an external host.** The bundle does not observe an external
  host's reads, so the object mode reports 0 and the runner accepts 0. The host's own counter is
  not in the bundle result. The 40,898-byte total is the check that the same walk ran.
- **The per-method map check needs the full wrapper.** The compact v2 line does not carry
  `gpuCallsPerFrame`. The check is strict when the map is present and skipped when it is not.
- **`packedFieldMismatches` is not checked.** The Android wrapper carries it, and the recorded
  runs report 0, but the acceptance list for this runner does not include it. A packed walk that
  disagrees with the payload count would still show the correct byte total.
- **Log splitting can break on interleaved output.** The join removes the line prefixes and the
  newlines. A line from another process inserted inside the app's line would corrupt the JSON. The
  runner also reads the live log, the Appium log and the screen, so one broken source is not
  decisive.
