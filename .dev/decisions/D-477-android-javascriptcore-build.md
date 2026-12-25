# D-477: The Android app ships a JavaScriptCore that null3D builds from WebKit's own release

Status: decided by the owner on 2026-12-14. The branch is merged into `feat/native-android`. Built:
the build script, the test apps, the alignment check, the notices generator, the source-offer
template and the build manifest. A second build in another directory gave the same library hashes.
The 4 KB speed test meets the rule below.
<!-- outside date -->

Not built yet: the CI build and the published library. No phone has run. The 16 KB figures marked
"not final" need another run; the 4 KB figures are in `results/pages-4k.json`.

Summary: The Android app ships `libjsc.so` built from the WebKitGTK 2.54.5 source, for 64-bit
processors and Android 10 or later. Of four builds, it is the only one that runs on 16 KB memory
pages and passes every check there. The Maven package `jsc-android:2026004.0.1` has an older engine
than the one that it would replace, and null3D's memory code fails on it.

## Question

The native spikes use `jsc-android` 294992. Its `libjsc.so` does not meet Google Play's rule for 16 KB
memory pages. Is the Maven package `io.github.react-native-community:jsc-android:2026004.0.1`, which
does, fit to replace it? If not, which build is? The owner chose the WebKitGTK 2.54.5 build; the
data below gives the reasons.

## Rule

Google Play sets the first requirement. The engine's needs set the others.

- **The page size rule.** Google says that
  ["all apps targeting Android 15 (API level 35) and higher must support 16 KB memory page sizes on
  64-bit devices on Google Play"](https://developer.android.com/guide/practices/page-sizes). Every
  load segment needs 16 KB alignment, and so does the place of each library in the app file.
- **The dates.** The same page says that Play refuses an update without it from February 1, 2027.
  For new apps,
  [Google's announcement](https://android-developers.googleblog.com/2025/05/prepare-play-apps-for-devices-with-16kb-page-size.html)
  gives November 1, 2025, so the rule already covers a first null3D app. A lower target gives no way
  out, because [Play also needs a recent target level](https://support.google.com/googleplay/android-developer/answer/11926878).
  <!-- outside date -->
- **The app starts on a device with 16 KB pages.**
- **The memory bridge passes all 14 of its checks**, as
  [the zero-copy note](../../bench/native-h2/notes/h2-zero-copy-bridge.md) describes.
- **The JIT runs**, and the replay and scene benchmarks are no slower than on 294992.
- **Someone maintains it**, because an app runs a developer's code in it.

## Data

Four builds ran the same apps, side by side on one emulator. The first two are prebuilt packages. The
third is the WebKit fork that Bun ships, as static libraries that a script links. The fourth is
compiled from WebKit's own release.

### What each build is

| | `jsc-android` 294992 | Maven 2026004.0.1 | Bun 1.3.14's WebKit | WebKitGTK 2.54.5 |
| --- | --- | --- | --- | --- |
| WebKit release inside | 2.36.3, from 2022 | 2.26.4, from 2020 | A fork at 625.1.16, from 2026 | 2.54.5, from December 2026 |
| Load segments at 16 KB, arm64 | One of three | All three | All four | All three |
| Load segments at 16 KB, x86_64 | None of three | All three | All four | All three |
| Processors | arm64, x86_64, armv7, x86 | The same four | arm64, x86_64 | arm64, x86_64 |
| Oldest Android | 4.1 in its manifest | 7.0 | 9 | 10, set by our script |
| arm64 library | 19.9 MB | 10.2 MB, without `Intl` | 49.2 MB | 37.1 MB, `Intl` with English-only locale data |
| arm64 library after gzip | 7.5 MB | 3.5 MB | 18.2 MB | 13.2 MB |
| JIT tiers in the build | Baseline | Baseline | Baseline, DFG, FTL | Baseline, DFG, FTL |

The date in the Maven version is not the date of its engine. Its
[build settings](https://github.com/react-native-community/jsc-android-buildscripts) name WebKitGTK
2.26.4, which came before 2.36.3.

The WebKitGTK build links ICU 79.1 with `scripts/icu-data-filter.json`, which keeps English locale
data only. `Intl` is present; other locales are not.

Most of the 37.1 MB library is code: `.text` is 26.8 MB, `.rodata` 5.7 MB and `.eh_frame` 2.3 MB.
The ICU filter has already cut the locale data. Smaller needs feature-code trimming.

### What runs

| | 294992 | Maven 2026004.0.1 | Bun 1.3.14's WebKit | WebKitGTK 2.54.5 |
| --- | --- | --- | --- | --- |
| Starts with 4 KB pages, not final | Yes* | Yes | Yes, and aborts when it frees the context* | Yes |
| Starts with 16 KB pages | **No, every run crashes** | Yes | As above | Yes |
| Memory bridge, checks passed | 14 of 14, with 4 KB pages, not final* | **8 of 14** | None, it aborts | 14 of 14 |
| null3D's own bundle, not rewritten | Runs* | **Syntax error** | Runs* | Runs |
| `SharedArrayBuffer`, `Atomics` | Yes* | **Neither** | Yes* | Yes, when the host sets `JSC_useSharedArrayBuffer=true` |
| `WeakRef`, `BigInt64Array` | Yes* | **Neither** | Yes* | Yes |
| `?.`, `??`, class fields | Yes* | **None** | Yes* | Yes |
| `WebAssembly` | No* | No | Yes* | Yes, with shared memory when that option is set |
| `Atomics.waitAsync` | No* | No | No* | No |
| ES modules through the C API | No* | No | No* | No |

- **294992 crashes by its own check.** Android runs the app in its 16 KB compatibility mode, and that
  mode moves the library by 4 KB. One block of the engine's settings must start on a page boundary, and
  the engine stops when it does not. As a plain program, the library does not load at all.
- **The Maven build lacks what null3D needs.** The engine's `MemoryViews` makes a `WeakRef`, and its
  memory code calls `Atomics`. Six bridge checks stop there, growth over a stable address among them.
  The wrap itself works.
- **Bun's fork removed locks from the C API.** `JSGlobalContextRelease` takes no lock in the fork, so
  it frees strings against the wrong thread's table and aborts. WebKit's own file takes the lock.
- **No build loads a module through the C API.** A script with `export` is a syntax error, and
  `import()` rejects. The app keeps its one-script bundle, as the plan says.
- **The saved 16 KB probe files cover only Maven and WebKitGTK.** The probe runs of 294992 and Bun's
  fork crash on 16 KB pages, and Bun's probe cannot save a result because freeing the context aborts.
  The cells marked `*` rest on one unkept 4 KB round. The saved 4 KB file, `results/pages-4k.json`,
  covers replay and scene only.
- **WebAssembly is proven at the API level only.** With `ENABLE_WEBASSEMBLY=ON`, the WebKitGTK probe
  makes the global, runs a tiny add module, grows memory and makes shared memory. Shared memory and
  the JavaScript-visible `SharedArrayBuffer` need `JSC_useSharedArrayBuffer=true`. The probe and
  the Android bridge set that option; WebKit 2.54.5 defaults it to false.
- **The engine's WebAssembly and threads are untested.** `Atomics.waitAsync` is absent, and the
  engine has a message-based fallback in `packages/engine/src/shared/wake.ts`. Nobody has run
  null3D's own WebAssembly files or a worker threads test on this build yet.
- **The WebKitGTK library exports only the public C API.** `scripts/jsc-api.map` lists the 118
  functions and data defined by the eight public headers that `build-webkit.sh` copies.
  `scripts/check-exports.ts` fails on any other symbol or a missing one.

### Speed

**All times here are not final.** They come from an emulator on a Mac with an Apple M5 Max that
other builds kept busy, so the spread is wide. They compare the builds with each other, and say nothing
about a phone. Each cell gives the median of three runs, then the lowest and the highest.

```sh
bun scripts/run.ts pages-16k --repeats 3 --tests probe,bridge,replay
```

The emulator had Android 16, arm64 and 16 KB pages. The host's load was 9 to 34. 294992 has no column,
because it crashed in all 18 of its runs.

The replay and scene columns ran the `es2017` bundles. On Maven and 294992, `scripts/stand-ins.js`
supplies the library functions that the engine lacks. `WeakRef` is a strong wrapper,
`FinalizationRegistry` does nothing, and `Atomics` calls are plain reads and writes. Those changes
alter memory and concurrency behavior, so the Maven and 294992 speed columns are not the same code
as the newer builds.

Bun and WebKitGTK keep their own functions, because a stand-in only replaces a missing one. The
memory bridge runs get no stand-ins.

| With the JIT | Maven 2026004.0.1 | Bun 1.3.14's WebKit | WebKitGTK 2.54.5 |
| --- | ---: | ---: | ---: |
| Replay, JavaScript alone, ms | 0.43 (0.33 to 0.44) | 0.07 (0.07 to 0.11) | 0.09 (0.08 to 0.22) |
| Replay, native hook, ms | 1.11 (0.72 to 1.12) | 1.13 (1.09 to 1.53) | 0.56 (0.47 to 1.30) |
| Replay, native objects, ms | 3.12 (2.97 to 3.82) | 1.80 (1.76 to 1.90) | 1.48 (0.84 to 1.72) |
| Replay, packed, ms | 2.51 (2.49 to 3.21) | 0.81 (0.75 to 0.90) | 0.82 (0.57 to 1.35) |
| Typed array loop, ms | 178 (116 to 227) | No result | 9.1 (4.8 to 161) |
| Object loop, ms | 134 (62 to 195) | No result | 27 (11 to 724) |

| With the JIT off | Maven 2026004.0.1 | Bun 1.3.14's WebKit | WebKitGTK 2.54.5 |
| --- | ---: | ---: | ---: |
| Replay, JavaScript alone, ms | 1.38 (1.35 to 1.48) | 1.54 (0.94 to 1.66) | 0.94 (0.78 to 1.12) |
| Replay, native hook, ms | 1.89 (1.66 to 2.03) | 2.05 (1.78 to 2.43) | 1.43 (1.39 to 1.58) |
| Replay, native objects, ms | 5.89 (3.47 to 6.49) | 4.72 (3.76 to 5.59) | 2.74 (2.06 to 3.81) |
| Replay, packed, ms | 10.1 (7.3 to 13.0) | 9.24 (5.93 to 10.1) | 4.96 (4.09 to 7.06) |
| Typed array loop, ms | 1,240 (797 to 2,130) | No result | 829 (795 to 2,470) |
| Object loop, ms | 92 (65 to 162) | No result | 75 (70 to 929) |

- **The JIT runs.** With it on, the WebKitGTK build holds 512 MiB of address space for machine code.
  The replay's JavaScript takes about a tenth of the time. With it off, the build holds none.
- **The scene benchmark ran once for each build, and that is not final.** With the JIT, WebKitGTK
  2.54.5 took 0.58 ms for a scene update, Bun's fork 0.45 ms and the Maven build 1.07 ms. All gave the
  same checksums. `results/pages-16k-first.json` holds that run.
- **The 4 KB speed comparison passes the rule.** `results/pages-4k.json` holds 5 repeats of replay
  and scene on an emulator with 4 KB pages. The host load stayed from 2.9 to 7.6, and all 80 runs
  ended with results. WebKitGTK 2.54.5 was faster than 294992 in every replay mode and scene mode,
  with the JIT on and off.

  | 4 KB pages, median ms | 294992 JIT | WebKitGTK JIT | 294992 no JIT | WebKitGTK no JIT |
  | --- | ---: | ---: | ---: | ---: |
  | Replay, JavaScript alone | 0.331 | 0.050 | 0.673 | 0.522 |
  | Replay, native hook | 0.545 | 0.295 | 1.11 | 0.713 |
  | Replay, native objects | 2.05 | 0.519 | 2.94 | 1.56 |
  | Replay, packed | 2.44 | 0.352 | 6.75 | 3.36 |
  | Scene, `ts` | 1.14 | 0.361 | 4.44 | 2.65 |
  | Scene, `ts-faithful` | 1.12 | 0.170 | 5.45 | 3.28 |
  | Scene, `ts-faithful-replay` | 1.12 | 0.169 | 5.46 | 3.22 |

  The scene checksums match on every engine. On replay, WebKitGTK, 294992 and Bun match; Maven's
  `objectSink` and `packedSink` are lower by 60. The command was

  ```sh
  bun scripts/run.ts pages-4k --repeats 5 --tests replay,scene --serial emulator-5594
  ```

  Maven 2026004.0.1 also ran. It was slower than WebKitGTK on every JIT row and every replay row.
  With the JIT off, it was faster on all three scene rows: `ts` 2.486 against 2.650, `ts-faithful`
  3.133 against 3.279, and `ts-faithful-replay` 3.054 against 3.222. The rule compares WebKitGTK
  with 294992, and it holds on every row. Bun's fork aborted when it freed its context in all 20
  Bun runs (10 replay and 10 scene), after writing results.

## What is not measured

- **4 KB pages beyond replay and scene.** `results/pages-4k.json` ran replay and scene in the
  `es2017` bundles. It did not run the probe, the bridge or the canonical bundles on 4 KB pages.
- **The engine's WebAssembly modules and threads.** Only a small add module, memory growth and a
  shared memory object have run on the WebKitGTK build.
- **Anything that only a phone shows.** An emulator on macOS runs arm64 code on this computer's own cores.
  It shows that code loads, runs and gives the right answers. It cannot show a phone's speed, heat,
  memory limits, or whether a phone's kernel lets the JIT write machine code.
- **The x86_64 library.** It builds and its alignment passes. `engines.gradle` builds the test apps
  for `arm64-v8a` only. No APK includes the x86_64 library, and no device or emulator has run it.
- **`libnull3d_native.so`.** It is not part of this comparison, so its alignment is not checked yet.
  Dawn's arm64 library passes. Its x86_64 library is not checked.
- **A small difference in the Maven build.** The check totals of two replay modes are lower by 60
  than on the other builds. The cause is not known.
- **Another host toolchain.** The repeated build used the same pinned tools on one Mac. A changed
  host compiler or tool version can change bytes. CI builds once and publishes the artifact and its
  SHA-256.

## Look

This comparison drew no picture. It ran the probe, the memory bridge, the replay and the scene
benchmarks, and compared the counters and checksums that those tests report. No frame was read back,
so nothing here says that the four builds draw the same picture. The old builds also ran the
rewritten `es2017` bundles with the stand-ins above.

## Decision

**Ship `libjsc.so` built from the WebKitGTK 2.54.5 source**, by
`bench/native-h2/jsc-choice/scripts/build-webkit.sh`. The 4 KB comparison meets the speed rule
above.

The other builds fail the rule:

- **Maven 2026004.0.1** runs neither null3D's bundle nor six of the 14 bridge checks. Its source is
  public, but one contributor makes almost all of it (201 contributions, against 42 from the next).
  Its maintainers have an open pull request, #187, that moves to Bun's WebKit, and an open draft
  pull request, #189, that tests an upgrade.
- **294992** breaks Google Play's rule and crashes on 16 KB pages. A new build of its source could fix
  the alignment, and the engine would stay at 2022's, without WebAssembly or the two faster JIT tiers.
- **Bun's fork** aborts when the app frees the engine, and on the memory bridge. It needs Android 9,
  and it is the largest.

WebKitGTK has had six stable 2.54 releases in three months. WebKit's own source holds the code for
Android. One small patch adds a file that its build leaves out; the patch is not offered upstream.

## Build and provenance

- **The build script pins its inputs.** WebKitGTK 2.54.5, ICU 79.1 source and data, the patch, the
  ICU filter and the API export map each carry a SHA-256. A marker records the hash of those inputs.
  A missing marker or a changed input re-extracts every source and removes old build products, so a
  stale or partly patched tree cannot be reused.
- **Builder paths stay out of the library.** The C and C++ flags map the worktree, NDK and repository
  prefixes to `/webkit`, `/ndk` and `/jsc-choice` with `-ffile-prefix-map` and `-fmacro-prefix-map`.
  The library has no builder path strings.
- **The build writes `build-manifest.json`** beside the libraries. It records the pinned inputs,
  flags, API level, ABI list, NDK, Clang, CMake, Ninja and host tool versions. It also records the
  size and SHA-256 of each output. The measured build's manifest is committed in
  `bench/native-h2/jsc-choice/build-manifest.json`.
- **The build writes `NOTICES.txt` and `SOURCE-OFFER.txt`** beside the libraries. The notices list
  every linked component and include its licence text. The source offer gives the exact source,
  pinned hashes, app-term wording, and the steps to rebuild and re-sign an APK with a changed
  library. Copies of the measured build's files are in
  `bench/native-h2/jsc-choice/notices/`.
- **The build checks its output.** `check-alignment.ts` checks each library and APK, and
  `check-exports.ts` checks the C API symbols. A unit test in `bench/lib/check-alignment.test.ts`
  feeds the checker aligned, unaligned, incongruent and unsealed fixtures.
- **The library stays replaceable.** The app loads `libjsc.so` as a shared library with that SONAME.
  It is never linked into `libnull3d_native.so`.
- **Repeat builds are byte-identical on this toolchain.** A second build in another directory with
  the same pinned tools gave the same SHA-256 for both libraries. Arm64 is
  `f62746b72b84d5dfae36ff6c3e0db945cb863e5c87dbee0c3866d1bfb1410862`, and x86_64 is
  `43043ae957136bb3ead7fc313b4b11c18dd205472082262ee48eb2290474af36`. CMake spells a path under
  `/private/tmp` as `/tmp`, so the script maps both spellings to one prefix. CI builds once,
  publishes the artifact and its SHA-256, and records the tool versions in the manifest.
- **Each builder OS has its own pinned hashes.** The hashes above come from a macOS builder. A
  Linux builder with the same pinned Android tools can make different bytes because host tools take
  part in the build. `tools/lib/jsc-build.ts` reads the real builder OS from `uname`, checks the
  manifest's pinned inputs, script and patch hashes, input marker, build flags, NDK and tool
  versions, output hash, ELF class and machine, 16 KB alignment and exported API symbols. Normal CI
  requires a committed hash for its builder OS and ABI. A new builder OS starts with the CI
  workflow's `jsc-bootstrap` manual input: only the non-caching `native-jsc-bootstrap` job runs, and
  it builds the library, checks it and uploads it with its reported SHA-256 for review. After
  review, the hash is committed to `JSC_PINNED_SHA256`; normal CI then caches and verifies that
  library. The verified Linux x86_64 builder hash is
  `9d20ffc0d9dde5e880adb3d5cd4d9221f14f2c38484d30548f5b975901937fe0` (37,869,696 bytes).

## A library that can end a script: rule before the first measurement

A close of the game waits for a script that calculates without a call into the host. The library
above gives no way to end such a script. A second library opens three functions more.

A patch adds two of them. One prepares an engine instance. The other asks it to end its script, as
WebKit does for a browser worker. No time limit is set, and nothing asks for an end during play.

The engine has the third function itself, in a private header. It lets the host log a promise that
failed while nothing caught it. The file under test has all three. It is the arm64 file
`32a6957e41dad356de8ac367dd7d8c3bba73cf1374b12263b874d26e2d50477a`.

The second library stays beside the first one until this rule is applied. This record names the one
that ships: today `f62746b7`, the arm64 library of the section above.

The second library ships only when all of these hold. No limit changes after a result.

1. **It is needed.** A close of the Creek scene, 7 seconds after its start on a Pixel 9, still takes
   more than 2 seconds from leaving the game, in one of three runs, with commit `ebfad92c1`. If all
   three close in time, the patch stays as prepared work.
2. **Play costs nothing.** Pixel 9, the Creek scene with a fixed preset, `cpuMs` of the steady
   measurement (the script's time for a frame). Twelve pairs of the old and the new library, with
   the order changed from pair to pair. The median of the differences is at most +1%, and so is the
   upper end of its 95% interval. An interval that crosses +1% is undecided, and counts as a no.
3. **It ends every loop, on phones.** The Pixel 9 and the oldest Android version of a supported
   phone. Loops that have run for 3 seconds: silent, catch and try again, `await`, and typed arrays
   with `Math` calls, each in the main script and in a worker, and `Atomics.wait` in a worker. Each
   is ended 20 times, each time within 100 ms of the request. Without a request, the same loops
   still run after 5 seconds. The log says that the polling option is off.
4. **It leaves nothing broken.** No crash report. The game opens again in the same process after
   each end, with the same picture. A real crash after an end still writes its report. A thousand
   ends of busy loops and two thousand ends during the destruction of an engine instance give no
   hang and no crash. After three warm-up rounds, 30 forced ends leave the same threads and open
   files as 30 normal closes, and no more memory than those closes plus their spread. Inside
   Android's Java runtime, which uses signals of its own, a null error in Java is still caught after
   an end, and an end works while the runtime blocks the pause signal on its threads.
5. **It can be built again.** Two builds by the same steps give the same SHA-256, and a reviewer who
   did not write the patch accepts it before it goes into an app that is measured. The clean arm64
   build from the pinned sources gives exactly the tested file. If it does not, every test runs
   again on the file that it gives.
6. **It takes no save away.** No script of the game ends before its time to save is over. That time
   counts from the moment that the script hears of the close. That holds for the main script and for
   each worker. A test closes the game while a worker packs a save, and the save arrives.

## Consequences

- **CI must build the library once and publish it.** Apps then take it by its SHA-256. The hashes of
  the libraries measured here are in the README of `bench/native-h2/jsc-choice/`.
- **CI must check every native library** in the app with `scripts/check-alignment.ts`.
- **The download grows** by 5.7 MB after gzip for arm64, against 294992.
- **null3D takes on security updates.** Somebody must move the build to each new stable WebKitGTK
  release, and run these apps again.
- **The licences bring duties.** This is a reading of the licence texts, not legal advice.
  - JavaScriptCore mixes BSD code with code under the LGPL, version 2 or later. An app that ships it
    must say that it uses the library, and include the LGPL text and the copyright notices.
  - The exact source must be available to whoever gets the app: the WebKit release, our patch, the
    build script and the build controls.
  - The library must stay a shared library that a user can replace. Never link it into
    `libnull3d_native.so`. The app's terms must allow that change and reverse engineering to debug
    it. On Android the library sits in a signed APK. App developers also need documented steps to
    rebuild and re-sign an APK with a changed library.
  - The full linked set is not only JavaScriptCore. It includes WTF, bmalloc and libpas, and ICU
    under the Unicode licence. It also includes the ARM64 Binja disassembler, Zydis and Zycore,
    simdutf, fast_float, double-conversion, Dragonbox, SIMDe, the LLVM profiling headers, the
    libc++ headers and the Android NDK runtime. The NDK runtime covers libc++, libc++abi,
    compiler-rt and libatomic. The build writes their texts to `NOTICES.txt`, and the source offer
    is in `SOURCE-OFFER.txt`.
  - These duties pass to each developer who publishes a null3D app. The build makes both files for
    them. `scripts/notices.ts` stops the build if a licence file is missing.
- **A deallocator must not wait for a lock that the JavaScript thread holds.** The spike's bridge
  broke this, and one run on this build stopped for good. The collector's thread waited for the
  bridge's lock, and the JavaScript thread waited for the collector.

  The bridge now counts dropped buffers on their block and lists the block once, without
  allocating, and every bridge function drains that list on entry on the JavaScript thread. A
  regression test wraps one block several times, drops the views and checks that the block is
  freed. After the lock fix, 40 of 40 runs passed all 14 checks, half of them with the JIT
  (`results/bridge-16k-soak.json`). On the rebuilt library with the counted dropped list, 10 probe
  runs passed their checks and 10 bridge runs passed all 14 checks (`results/rebuild-16k.json`). A
  further 40 bridge soak runs each passed all 14 checks (`results/bridge-16k-soak-rebuild.json`).
  The macOS host build also passes all 14 checks.
- **The [native port plan](../native-port.md) now matches this record.** Section 2.3 says that the
  chosen engine has WebAssembly, with the option needed for shared memory. It says the engine's
  own modules and threads are untested. Section 6 records the decision, the build checks and the
  x86_64 status. D-475 records the same WebAssembly condition.
