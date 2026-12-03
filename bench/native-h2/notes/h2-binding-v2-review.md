# H2 binding v2: adversarial review

Date: 2026-12-02. Reviewer's method: read the schema, the two notes, the replay sources, the
engine's replay call sites, the Swift host and the iOS artifact; ran the four modes and the corpus
from the recorded bundle with the recorded settings; probed the packed header and malformed
payloads; diffed the v1 code path and reproduced the v1 medians. No code, result or harness file
was changed. The Android phone run is not part of this review.

## Verdict

The v1 `js` and `nativeHook` paths are unchanged and reproduce. The `nativeObjects` mode is a real
interface proof for a C-callback object reader, within the limits the notes state. The
`nativePacked` mode is not safe to publish as an interface proof yet: the bundle never writes the
op to word 0 that the schema, both notes and the iOS host claim is the op, and the iOS packed host
does not decode one field. The packed result proves a buffer transfer and a byte count, not a
native packed field reader. The corpus is a useful supplementary measure, but its cold label and
its missing shader and allocation cases weaken it.

## Reproduction

Bundle `e46237ea1fc7a35feb0fe24735075472168090824556e7974e27db8be384830f`, 649,708 bytes. The same
bundle is inside `H2Bench-binding-v2-2026-12-02.ipa` (checked by unzipping and hashing). Three
fresh processes per mode, 300 frames, 30 warm-up, 3 repeats; the lowest median is shown.

| Mode | Recorded | Reproduced | Sink / frame | Fields / frame |
| --- | ---: | ---: | ---: | ---: |
| `js` (JIT) | 0.018 | 0.017 | - | - |
| `nativeHook` (JIT) | 0.020 | 0.020 | - | - |
| `nativeObjects` (JIT) | 0.133 | 0.136 | 40,898 | 9,647 |
| `nativePacked` (JIT) | 0.248 | 0.249 | 54,876 | 9,647 |
| `js` (`--jitless`) | 0.341 | 0.340 | - | - |
| `nativeHook` (`--jitless`) | 0.431 | 0.425 | - | - |
| `nativeObjects` (`--jitless`) | 1.590 | 1.584 | 40,898 | 9,647 |
| `nativePacked` (`--jitless`) | 3.202 | 3.179 | 54,876 | 9,647 |

The corpus reproduces within a few percent: object cold 2.59 ms and warm 0.33 ms; packed cold
1.69 ms and warm 0.54 ms, against the recorded 2.499/0.329 and 1.620/0.536. Every run reports 614
draws, 0 skipped draws, 1,455 measured hook calls and a per-method sum of 1,455 after the
`nativeCalls` and `nativeSink` metadata keys are removed. The v2 sinks are 12,269,400 and
16,462,800 over the last repeat's 300 frames. The Node figures are therefore reproducible.

## Claim table

| Claim | Verdict | Evidence |
| --- | --- | --- |
| Object mode passes the real arguments in their original positions, with no wrapper or reused object. | Pass, with two caveats. | `harness.ts:1021-1022` spreads the proxy's rest array straight to the host; the proxy passes the engine's own argument values (`harness.ts:285-327`). Descriptor identity and values are preserved. Caveat: the call always carries eight argument slots, so the method's original argument count is not preserved; a host must test `undefined`, not `argumentCount`. Caveat: the proxy allocates a rest array per call and changes method identity, all inside v2. |
| The field walk reads the schema's field set in order, including nested entries, arrays, typed arrays, optional presence and strings. | Partly. | `binding-v2.ts:846-1287` is one walk shared by object, pack and unpack. Absent `clearValue` and absent `size` become zero; `baseVertex` is signed; `f64` writes low then high; strings are UTF-16 code units; typed arrays are read through their backing bytes. Defects: word 0 (D1), bind-group label slots (D6), `setBindGroup` count vs length (D6), op 30/31 (D5), op 44 (D5). |
| The built-in reader agrees with the packer exactly. | True, but tautological. | Both call `encodeOp`; the reader's payload check compares the packer's own `view[1]` with the same function's `at` (`binding-v2.ts:812-825`, `835-841`). It cannot detect a wrong field order. |
| The packed layout matches schema section 5 word for word. | Fail. | Word 0 is never written (D1). Section 5's op 30 says "stencil presence and fields"; the walk writes no stencil presence, only two optional strings and a `u32` (`binding-v2.ts:1127-1133`). Section 5 says the timestamp block is "three numbers"; the walk writes a query-set presence and two indices (`binding-v2.ts:1134-1140`). Section 5 allows `setViewport` words to be `u32` or `f32`; the walk always writes `u32` (`binding-v2.ts:1243-1251`). |
| The packed reader enforces the payload length and a malformed payload cannot pass. | Partly. | It rejects a walk whose word count differs from `view[1]` (`binding-v2.ts:815-819`). It does not check word 0, does not bound `view[1]` against the view length, and `read()` has no bounds check. A payload with a wrong word 0, or with a different valid encoding of the same length, passes. A payload with a huge count loops before the final check. |
| The v1 `js` and `nativeHook` paths are unchanged. | Pass. | The v1 methods keep their bodies; `rich` is false and `instrumentV2` is not reached when `v2` is undefined (`harness.ts:362-373`, `845-853`). The v1 medians reproduce in JIT and `--jitless`; the old simulator v1 figures (0.025 / 0.452) and the new ones (0.022 / 0.438) are within noise. |
| The v2 figures are attributable and labelled. | Node: pass. iOS: partly. | Node records `nativeHost: "javascript"` for both v2 modes and the notes say the reader is JavaScript. iOS records `external`. But the iOS object-vs-packed delta and the "17 ns per field" attribution are not clean (D3). |
| The corpus is representative, separated and reports its own counts. | Partly. | 256 calls per pass, fresh descriptors and arrays, counts/fields/bytes reported, no frame-total mixing. But there is no `createShaderModule` call despite the schema's claim, the resources are reused, write data repeats, allocation and GC are not measured, and "cold" is wrong for packed (D7, D8). |
| The acceptance checks are real. | Partly. | The draw count (614), skipped count (0), hook-call count (1,455) and per-method sum are measured. The command count (1,425) is a baked constant (`harness.ts:1192`, checked at `run-node-v2.ts:115`). The field count is the same walk's count. The sink check is `> 0` (`run-node-v2.ts:124`). The payload check is circular. The sum correctly excludes `nativeCalls` and `nativeSink` (`run-node-v2.ts:63-69`). |
| The missing schema fields are material only to setup. | Concur for this workload. | `createRenderPipeline` runs in setup; `copyExternalImageToTexture` (the `premultipliedAlpha` case) is not issued by the frame or the corpus; `createBindGroupLayout` is not called by the frame. The note is fair, but the schema must add the fields before a host is trusted with the real pipeline and layout path. |
| The mode order does not contaminate the figures. | Fail for paired comparison. | `runModes` runs `js`, `nativeHook`, `nativeObjects`, `nativePacked`, then the corpus (`harness.ts:1260-1272`). The iOS `nativeObjects` first repeat is 0.508 ms against 0.460 and 0.457; `nativePacked` is stable because it runs last. There is no alternation and no paired delta, although schema section 8 asks for both. The notes disclose this but the "17 ns per field" delta still uses the fixed order (D3). |
| The iOS simulator result avoids the v1/v2 callback comparison. | Pass. | `h2-ios-v2.md:67-72` says the v1 block and v2 C callbacks are not comparable and that the packed figure does not show packed is cheaper. |
| The host counters are committed evidence. | Partly. | The note's object and packed totals match a re-run with the bundle's JavaScript reader exactly: 9,902,442 fields, 42,543,672 object bytes, 57,290,148 packed bytes. The counters themselves are only on the `H2HOST` log line, not in the committed artifact or a committed log. The "three setup replays x 128" attribution is wrong: the setup replay makes 117 hooked calls; the first warm-up frame makes 11 more (D9). |

## Defects, ranked

### P0: `nativePacked` never writes the op to word 0

`Codec.reset` starts at word 2 and `Packer.pack` writes the payload and `view[1]` but never
`view[0]` (`binding-v2.ts:494-500`, `835-841`). A probe of the built bundle shows `view[0] === 0`
on every call; the first packed call of a run is op 5 and its word 0 is 0. The schema says word 0
is the op (`h2-binding-schema.md:139`), `h2-binding-v2.md` says so three times (`:31-33`, `:202`,
`:322`), and the iOS note says the host takes word 0 as the op (`h2-ios-v2.md:36`). A host built
to the published contract would read op 0 for every call. The iOS and Android hosts use the `op`
argument instead, which is why no run fails. Fix: write `view[0] = op` before the fields and make
the reader check it, or state that the op travels only as the argument and delete word 0 from the
contract. This is blocking for a packed interface proof.

### P1: the iOS packed host does not decode the packed fields

`packedCallCallback` reads word 1, clamps the count to the view, sums every word into a checksum,
and returns `total * 4` (`NativeBindingHooks.swift:835-867`). It never switches on the op, reads a
field, converts a string, or checks the field order. Its byte count is `(payload + 2) * 4`, derived
from the packer's own word 1. The note's statement that it "takes word 0 as the op ... and reads
only that many further words" (`h2-ios-v2.md:35-37`) is false in substance: it reads the words but
does not read fields. The iOS `nativePacked` figure is a memory scan plus the bundle's JavaScript
packing, not a native packed-reader figure. The Node packed reader is the same codec as the packer,
so it is not independent. The Android emulator host is the only host that decodes the packed
fields and reports `packedFieldMismatches`; it is not the phone and not committed. Therefore the
packed interface proof currently rests on Android's emulator host and on a contract that is wrong
at word 0.

### P1: the iOS object-vs-packed delta and the "17 ns per field" are not attributable

The iOS object mode calls a native property walker directly; the packed mode pays the bundle's
JavaScript `packer.pack` on every call and then a native word sum. The 0.461 vs 0.294 ms delta
therefore mixes three things: native property access, JavaScript packing/`encodeOp`, and different
native work. The `nativeObjects` first repeat is also cold (0.508 vs 0.460/0.457) while
`nativePacked` runs last and is stable. Dividing 0.167 ms by 9,647 fields gives 17 ns, but the
packed side never performs a per-field conversion, so the quotient has no meaning as a field cost.
The note's warning about the v1 Swift block vs the v2 C callbacks is correct but does not cover
this boundary. The PR can report the raw medians as raw medians; it cannot report the delta as an
interface cost.

### P2: several acceptance checks are not real

- `commandCount` is `WORKLOAD.frameCommands` (`harness.ts:1192`), a constant. The runner compares
  it with 1,425 (`run-node-v2.ts:115`) and always passes. The replay never counts commands. The
  note and README should say "the workload declares 1,425 commands", not "every mode reports
  1,425 commands".
- `nativeFieldCount` is the count of the same walk that wrote the payload, or of the JavaScript
  object reader (`harness.ts:1211`, `binding-v2.ts:1699-1719`). There is no independent expected
  value, although schema section 8 lists a field-count check.
- The sink check is `> 0` (`run-node-v2.ts:124`), not equality to an expected byte total. The
  built-in readers return their own byte count, so the check cannot fail. The cross-host match
  (Node vs iOS vs Android) is the real evidence, and it is not in `run-node-v2`.
- The packed payload check compares the packer's `view[1]` with the same `encodeOp`'s `at`
  (`binding-v2.ts:815-819`). It cannot fail unless the modes diverge.

The 614 draws, 0 skipped, 1,455 calls and per-method sum are real. The sum correctly skips the two
metadata keys, but it sums per-frame values rounded to three decimals, which could break the strict
equality for a count that does not divide evenly.

### P2: schema section 5 does not match the walk

Beyond word 0: the stencil block, the timestamp block and the viewport width/depth types differ
(see the claim table). `h2-binding-v2.md:270-271` correctly says there is no stencil presence word
and that an absent `clearValue` writes four zero `f64`s, but the schema was not corrected.
`h2-binding-v2.md:134-135` says the timestamp block is three numbers and explains the query-set
presence, which is a workaround, not a section 5 layout. The schema is the published contract; it
must agree with the bundle.

### P2: bind-group labels and `setBindGroup` offsets are ambiguous

For a texture-view or sampler resource, the walk puts `resource.label` in the "buffer label" slot
and reads it again in the view or sampler label slot (`binding-v2.ts:899-908`). The schema names
three separate labels. The packed layout therefore carries a view label in the buffer-label
position, and a host built literally from the field names reads the wrong slot. The object and
packed walks agree with each other, so the byte totals hide it.

The schema says the object host reads `offsets.length` for `setBindGroup`
(`h2-binding-schema.md:95`), but the codec reads the fifth argument (the count), the start, and
that many words (`binding-v2.ts:1212-1222`). The Swift and Android hosts do the same. The v2 note
repeats the schema's claim: "Object mode also reads the array length" (`h2-binding-v2.md:139-140`).
That is false for the codec and for both hosts. The Android note flags the mismatch
(`h2-android-v2.md:130-132`); the v2 note should too, and the schema should be fixed.

### P2: the corpus does not cover the string case the schema claims, and has no allocation or GC figure

`buildCorpusPlan` has no `createShaderModule` call (`binding-v2.ts:1637-1647`), so the corpus never
converts a large WGSL string. The schema says it does (`h2-binding-schema.md:130`). The largest
corpus string is a 64-character label. Shader modules are built only in setup, outside the measured
frame. The design review names string conversion and GC as failure modes; the bundle reports p95
and max but no allocation or GC figures. The corpus's `writeBuffer` data is the same for every
pass (the index formula is deterministic, `binding-v2.ts:1576-1592`), so repeated writes are
idempotent across passes. The buffer, view and sampler resources are reused across all bind-group
calls. The note says the corpus builds fresh descriptors; that is true, but the resource and data
reuse should be stated.

### P2: "cold" is mislabelled

`measureMode('object')` runs the object cold pass and 20 warm passes, then `measureMode('packed')`
runs (`binding-v2.ts:1699-1747`). The packed "cold" pass is the first packed pass after 21 object
passes; it is not cold. In `runModes`, the corpus runs after all four frame modes
(`harness.ts:1270`), so even the object cold pass is JIT-warm. The Node note defines cold as "the
first pass, before any corpus descriptor shape has run" (`h2-binding-v2.md:110`), which is false
for packed, and the iOS note presents its corpus cold figures without that caveat. The object and
packed cold columns must not be compared.

### P3: the mode order has no paired delta

`runModes` uses one fixed order (`harness.ts:1260-1272`). Schema section 8 asks for alternating
order and paired per-repeat deltas; neither exists. The iOS per-repeat data show the object first
repeat 0.508 ms against 0.460 and 0.457, while packed is 0.295, 0.289 and 0.296. The notes disclose
the order but still report cross-mode deltas. The fix is to alternate the mode order per repeat or
run each mode in a fresh process on the device, and to report paired deltas.

### P3: the host counters are not in the committed artifact, and one phase attribution is wrong

The full JSON has no host counters. They are on the `H2HOST` log line, which the simulator script
does not print or save. The note's totals match a JavaScript re-run exactly, so the arithmetic is
sound, but the committed evidence does not contain them. The decomposition's "three setup replays
x 128 = 384" is wrong: the setup replay makes 117 hooked calls, and the first warm-up frame makes
11 more. The totals still add up because 117 + 11 = 128 per repeat. The note should say "setup plus
first-frame lazy work", not "setup".

### P3: exported field tables contain placeholders

`Null3DReplayBench.nativeFields[9].fields` is `["Same as op 8"]`, and the same for ops 11 and 61
(`binding-v2.ts:179-194`, `:449`). The notes tell a host to build from this table
(`h2-binding-v2.md:27-28`, `:34-39`). A host that does so gets no field list for those three ops.
Resolve the aliases in the exported table or state that hosts must special-case them.

### P3: the "every mock GPU method" wording is false

The `READ_BUFFER` commands call `mapAsync`, `getMappedRange` and `unmap` inside the timed replay
(`backend.ts:1927`), and `createView` is not hooked. The 1,455 figure is the hooked device, queue,
encoder and pass surface, not every JavaScript-to-native call. The v2 note and README say this
(`h2-binding-v2.md:153-155`); the schema says "Every mock GPU method call, measured"
(`h2-binding-schema.md:195`). Fix the schema. The same section's "Packed transfer about 37 KB"
(`:201`) does not match the measured 54,876 bytes per frame; recompute or remove it. The "23 op
ids" count is correct when the zero-call `executeBundles` op is excluded.

## Statements the PR must not make

- "Word 0 is the op." It is zero on every call today.
- "The iOS `nativePacked` result proves the packed reader or the packed field walk." It only
  proves a length-driven word scan.
- "Packed is cheaper than the object reader" or "the packed reader costs 17 ns per field". The
  packed side pays JavaScript packing and does not decode fields.
- "The matching byte totals prove the field set and the optional handling." A byte total is not a
  field-set proof; a shared walk bug would pass it.
- "Every mode reports 1,425 commands." The workload declares 1,425; the replay does not count
  them.
- "The field count is checked against an expected value." It is the same walk's count.
- "A malformed packed payload cannot pass." Only a length mismatch is rejected.
- "The corpus covers the real string set." It has no shader-module string; the largest string is a
  64-character label.
- "The corpus cold figure is a cold start" for packed, or for any mode inside `runModes`.
- "The iOS simulator is the device." It uses the host JIT.
- "The v2 figures measure a native binding's conversion cost." They measure the bundle's reader or
  packer plus a native callback, with the proxy inside v2 and outside v1.
- "The object and packed sinks are comparable." Packed adds two header words per call and stores
  each UTF-16 unit in a 32-bit word.
- "The object mode reads `offsets.length`." It reads the count argument.
- "The setup replay makes 128 calls." It makes 117; the first warm-up frame adds 11.

## What the device run must verify

The iPhone or iPad run must use interpreted JavaScriptCore (no JIT) and the same bundle SHA. It must
show that `runModes` completes and that the v1 figures stay at their previous level. For
`nativeObjects`, the host's own counter must report 9,647 fields and 40,898 bytes per frame, and
the sink must match the Node reference. For `nativePacked`, after the word-0 fix, the host must
validate that word 0 equals the op argument, decode every field in the payload, report zero field
mismatches, and return the 54,876-byte frame figure. The run must report the per-repeat data so the
order effect is visible, and it must measure the 1,425 commands rather than copy them. The host
counters must be committed with the result, and the IPA must embed the same bundle hash. The device
must repeat the run with the corpus after the frame modes so the corpus cold label can be checked.

The Android phone run must do the same on ARM with JNI and JavaScriptCore r294992, with and without
the JIT. It must read word 0 (after the fix) or the contract must drop it; it must decode the
packed fields and report `packedFieldMismatches` 0; it must match the object field and byte ledger;
and it must reproduce the 1,446,210 host calls and the per-frame sinks. The emulator is not the
phone, and the phone rows must be the only Android figures used in a comparison.

What Node and the simulator cannot show: a phone's interpreted JavaScriptCore, its memory and GC
behaviour, ARM/JNI conversion, or the real native binding. Node is V8; the simulator is in-process
macOS JavaScriptCore with the host JIT. Neither runs the real WebGPU binding, GPU, driver, scene
update or Rust core, so no device run can turn the v2 figures into a frame-time claim.
