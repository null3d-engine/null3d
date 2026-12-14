# D-477: The Android app ships a JavaScriptCore that null3D builds from WebKit's own release

Status: proposed, and it waits for a review. Built: the build script, the test apps and the alignment
check. Not built yet: the CI build, the published library and the notices file. The rule's speed test
against 294992 has not run, and neither have phones. Figures marked "not final" need another run.

Summary: The Android app should ship `libjsc.so` built from the WebKitGTK 2.54.5 source, for 64-bit
processors and Android 10 or later. Of four builds, it is the only one that runs on 16 KB memory
pages and passes every check there. The Maven package `jsc-android:2026004.0.1` has an older engine
than the one that it would replace, and null3D's memory code fails on it.

## Question

The native spikes use `jsc-android` 294992. Its `libjsc.so` does not meet Google Play's rule for 16 KB
memory pages. Is the Maven package `io.github.react-native-community:jsc-android:2026004.0.1`, which
does, fit to replace it? If not, which build is?

## Rule

Google Play sets the first requirement. The engine's needs set the others.

- **The page size rule.** Google says that
  ["all apps targeting Android 15 (API level 35) and higher must support 16 KB memory page sizes on
  64-bit devices on Google Play"](https://developer.android.com/guide/practices/page-sizes). Every
  load segment needs 16 KB alignment, and so does the place of each library in the app file. The same
  page says that Play refuses an update without it from February 1, 2027. For new apps,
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
| arm64 library | 19.9 MB | 10.2 MB, without `Intl` | 49.2 MB | 37.3 MB |
| arm64 library after gzip | 7.5 MB | 3.5 MB | 18.2 MB | 13.3 MB |
| JIT tiers in the build | Baseline | Baseline | Baseline, DFG, FTL | Baseline, DFG, FTL |

The date in the Maven version is not the date of its engine. Its
[build settings](https://github.com/react-native-community/jsc-android-buildscripts) name WebKitGTK
2.26.4, which came before 2.36.3.

### What runs

| | 294992 | Maven 2026004.0.1 | Bun 1.3.14's WebKit | WebKitGTK 2.54.5 |
| --- | --- | --- | --- | --- |
| Starts with 4 KB pages, not final | Yes | Yes | Yes, and aborts when it frees the context | Yes |
| Starts with 16 KB pages | **No, every run crashes** | Yes | As above | Yes |
| Memory bridge, checks passed | 14 of 14, with 4 KB pages, not final | **8 of 14** | None, it aborts | 14 of 14 |
| null3D's own bundle, not rewritten | Runs | **Syntax error** | Runs | Runs |
| `SharedArrayBuffer`, `Atomics` | Yes | **Neither** | Yes | Yes |
| `WeakRef`, `BigInt64Array` | Yes | **Neither** | Yes | Yes |
| `?.`, `??`, class fields | Yes | **None** | Yes | Yes |
| `WebAssembly` | No | No | Yes | Yes, shared memory too |
| `Atomics.waitAsync` | No | No | No | No |
| ES modules through the C API | No | No | No | No |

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

### Speed

**All times here are not final.** They come from an emulator on a Mac with an Apple M5 Max that
other builds kept busy, so the spread is wide. They compare the builds with each other, and say nothing
about a phone. Each cell gives the median of three runs, then the lowest and the highest. The
repository was at `efe05b351` with the changes that came with this record.

```sh
bun scripts/run.ts pages-16k --repeats 3 --tests probe,bridge,replay
```

The emulator had Android 16, arm64 and 16 KB pages. The host's load was 9 to 34. 294992 has no column,
because it crashed in all 18 of its runs.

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

- **The JIT runs.** With it on, the WebKitGTK build holds 512 MiB of address space for machine code,
  and the replay's JavaScript takes about a tenth of the time. With it off, the build holds none.
- **The scene benchmark ran once for each build, and that is not final.** With the JIT, WebKitGTK
  2.54.5 took 0.58 ms for a scene update, Bun's fork 0.45 ms and the Maven build 1.07 ms. All gave the
  same checksums. `results/pages-16k-first.json` holds that run.

## What is not measured

- **The speed against 294992.** It starts on 4 KB pages alone, and the repeated runs on a 4 KB
  emulator have not run. The rule asks for this, so the choice stays proposed until they do.
- **The results for 4 KB pages above are not final.** Each comes from one round whose file was not
  kept. They cover the start, the bridge's 14 checks and the features of 294992.
- **Anything that only a phone shows.** An emulator on a Mac runs arm64 code on the Mac's own cores.
  It shows that code loads, runs and gives the right answers. It cannot show a phone's speed, heat or
  memory limits. It cannot show whether a phone maker's kernel lets the JIT write machine code, or how
  a real phone with 16 KB pages acts.
- **The x86_64 library.** It builds and its alignment passes. No device has run it.
- **`libnull3d_core.so`.** It does not exist yet, so its alignment is not checked. Dawn's arm64
  library passes. Its x86_64 library is not checked.
- **A small difference in the Maven build.** The check totals of two replay modes are lower by 60
  than on the other builds. The cause is not known.

## Look

The four builds run the same null3D code, and no picture depends on the choice.

## Decision

**Ship `libjsc.so` built from the WebKitGTK 2.54.5 source**, by
`bench/native-h2/jsc-choice/scripts/build-webkit.sh`.

The other builds fail the rule:

- **Maven 2026004.0.1** runs neither null3D's bundle nor six of the 14 bridge checks. Its source is
  public, but one person makes almost all of it, and its maintainers have an open draft that moves to
  Bun's WebKit.
- **294992** breaks Google Play's rule and crashes on 16 KB pages. A new build of its source could fix
  the alignment, and the engine would stay at 2022's, without WebAssembly or the two faster JIT tiers.
- **Bun's fork** aborts when the app frees the engine, and on the memory bridge. It needs Android 9,
  and it is the largest.

WebKitGTK has had six stable 2.54 releases in three months. WebKit's own source holds the code for
Android, and one small patch adds a file that its build leaves out.

## Consequences

- **CI must build the library once and publish it.** Apps then take it by its SHA-256. The hashes of
  the libraries measured here are in the README of `bench/native-h2/jsc-choice/`.
- **CI must check every native library** in the app with `scripts/check-alignment.ts`.
- **The download grows** by 5.8 MB after gzip for arm64, against 294992.
- **null3D takes on security updates.** Somebody must move the build to each new stable WebKitGTK
  release, and run these apps again.
- **The licences bring duties.** This is a reading of the licence texts, not legal advice.
  - JavaScriptCore mixes BSD code with code under the LGPL, version 2 or later. An app that ships it
    must say that it uses the library, and include the LGPL text and the copyright notices.
  - The exact source must be available to whoever gets the app: the WebKit release, our patch and the
    build script.
  - The library must stay a shared library that a user can replace, so never link it into
    `libnull3d_core.so`. The app's terms must allow that change, and reverse engineering to debug it.
  - The library also holds ICU, under the Unicode licence, and smaller parts such as simdutf, dtoa and
    dragonbox. Their notices go in the app too. WebKit keeps each text beside its code.
  - These duties pass to each developer who publishes a null3D app, so the build must make the notices
    file for them.
- **A deallocator must not wait for a lock that the JavaScript thread holds.** The spike's bridge
  broke this, and one run on this build stopped for good. The collector's thread waited for the
  bridge's lock, and the JavaScript thread waited for the collector.

  The bridge now lists a dropped buffer and frees it later. After that, 40 of 40 runs passed all 14 checks, half of them with the JIT
  (`results/bridge-16k-soak.json`).
- **The [native port plan](../native-port.md) says that the app has no WebAssembly.** That holds for
  294992. This build has it, so the plan needs a change if the choice stands.
