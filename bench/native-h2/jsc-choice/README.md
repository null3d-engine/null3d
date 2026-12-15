# JavaScriptCore builds for Android, compared

This folder runs the same app code on four builds of JavaScriptCore. It gives the data for
[D-477](../../../.dev/decisions/D-477-android-javascriptcore-build.md), which picks the build that the
Android app ships.

| Name here | Build | Where it comes from |
| --- | --- | --- |
| `r294992` | `jsc-android` 294992, from WebKitGTK 2.36.3 | npm, prebuilt. The other Android spikes use it |
| `jsc2026004` | `jsc-android` 2026004.0.1, from WebKitGTK 2.26.4 | Maven, prebuilt |
| `bunwebkit` | The WebKit fork that Bun 1.3.14 ships | GitHub, static libraries that `fetch-engines.sh` links |
| `webkit2545` | WebKitGTK 2.54.5 | webkitgtk.org, source that `build-webkit.sh` compiles |

## The apps

Each app has one build per engine, with its own application ID, so all of them stay installed
together.

- `bench/` compiles the replay and scene benchmark of [`../android/`](../android/README.md) from its
  own sources. It has two bundles. `canonical` is the bundle that the repository's scripts write.
  `es2017` has its newer syntax rewritten, and stand-ins for the library functions that the oldest
  engine lacks. An engine that has a function keeps its own.
- `bridge/` compiles the memory proof of [`../zero-copy-spike/`](../zero-copy-spike/README.md) from its
  own sources. Its newer syntax is rewritten, and it gets no stand-in.
- `probe/` asks the engine what it offers: its C API, its language features, `WebAssembly`, the page
  size, the memory that it takes, and whether it holds executable memory.

## Build and run

The scripts need Bun, JDK 17, the Android SDK with CMake 3.22.1, and NDK 28.2.13676358.
`build-webkit.sh` also needs the host's Perl, Python 3, Ruby, gperf and zipalign. It writes
`engines/webkit2545/build-manifest.json`, `NOTICES.txt` and `SOURCE-OFFER.txt` beside the built
libraries, and checks each library's 16 KB alignment and exported C API symbols.

```sh
bun run shaders
bench/native-h2/jsc-choice/scripts/fetch-engines.sh
bench/native-h2/jsc-choice/scripts/build-webkit.sh
bun bench/native-h2/jsc-choice/scripts/build-bundles.ts
cd bench/native-h2/jsc-choice
../android/gradlew -p . assembleDebug
```

Every download has its SHA-256 pinned in the script that fetches it. The downloads, the engines and
the bundles are build products, and git ignores them.

Start an emulator, then run the apps on it. The runner refuses a serial that is not an emulator's.

```sh
bun scripts/run.ts pages-4k --repeats 5 --serial emulator-5586
bun scripts/summarise.ts results/pages-4k.json
```

For 16 KB pages, make a virtual device from the system image
`system-images;android-36;google_apis_ps16k;arm64-v8a`, and check that `adb shell getconf PAGE_SIZE`
prints 16384.

This command checks any library or APK against Google Play's rule for 16 KB pages:

```sh
bun scripts/check-alignment.ts <file.so | file.apk | file.aab> ...
```

For an app bundle, pass every split APK, because native libraries can sit in more than one split.
An AAB is checked inside the archive, and every split APK that bundletool makes from it still needs
a check. The checker reads zip directories itself, so it needs no `unzip`. It needs `zipalign`
from the newest installed Android build-tools for APK offset checks.

This command checks that a built library exports exactly the public C API symbols:

```sh
bun scripts/check-exports.ts --library <libjsc.so> --headers <include/JavaScriptCore>
```

## The built library

`build-webkit.sh` writes `engines/webkit2545/jniLibs/<abi>/libjsc.so`. The libraries that gave the
results have these hashes. The build maps builder paths out of the library with prefix maps,
including both `/private/tmp` and `/tmp` spellings, and writes `engines/webkit2545/build-manifest.json`.
A second build in another directory with the same pinned tools gave the same bytes for both
libraries. The measured build's manifest is in this folder as `build-manifest.json`. The Gradle
modules take either ABI with `null3dAbi`; CI builds x86_64 and draws the small sketch on an
emulator, while no phone has run the x86_64 library. `tools/lib/jsc-build.ts` verifies a library
against its manifest, scripts, marker, alignment, exports and the pinned hash for its real builder
operating system. A new builder operating system uses the non-caching `native-jsc-bootstrap` job,
run with the CI workflow's `jsc-bootstrap` input, and commits its reviewed hash.

| Processor | SHA-256 |
| --- | --- |
| `arm64-v8a` | `f62746b72b84d5dfae36ff6c3e0db945cb863e5c87dbee0c3866d1bfb1410862` |
| `x86_64` | `43043ae957136bb3ead7fc313b4b11c18dd205472082262ee48eb2290474af36` |

The Linux x86_64 CI builder gives `9d20ffc0d9dde5e880adb3d5cd4d9221f14f2c38484d30548f5b975901937fe0`
(37,869,696 bytes); its builder hash is pinned beside the macOS hashes.

## Results

The 16 KB files come from an emulator with Android 16, arm64 and 16 KB pages. The 4 KB file comes
from an emulator with Android 16, arm64 and 4 KB pages.

| File | Runs |
| --- | --- |
| `results/pages-16k.json` | Three rounds of `probe`, `bridge` and `replay` |
| `results/pages-16k-first.json` | One round of all six tests, then part of a second. The bridge still held its lock in every call. The second round stopped when `bridge` on `webkit2545` hung, and that run has no record |
| `results/bridge-16k-soak.json` | 40 runs of `bridge` on `webkit2545`, after the bridge stopped holding that lock |
| `results/rebuild-16k.json` | Five rounds of `probe` and `bridge` on `webkit2545` with the rebuilt library and counted dropped list |
| `results/bridge-16k-soak-rebuild.json` | 40 runs of `bridge` on `webkit2545` with the rebuilt library and counted dropped list |
| `results/pages-4k.json` | Five rounds of `replay` and `scene`, in the `es2017` bundles, with host load from 2.9 to 7.6 |

Each record holds one run: the engine, the JIT setting, the host's load average before the run, how
the app ended, the medians and the checks. The file also holds the SHA-256 of each `libjsc.so`, and
the compatibility mode that Android gave each app. `pageSizeCompat` 0 means none.

## Notices and source offer

`scripts/notices.ts` writes `NOTICES.txt` for the full set of components linked into `libjsc.so`,
with each licence text, and `SOURCE-OFFER.txt` with the exact source, pinned hashes, app-term
wording and rebuild steps. `build-webkit.sh` runs it and stops if a licence file is missing. The
guidance is practical wording from the licence texts, not legal advice; D-477 records the duties.
The committed output of the measured build is in `notices/`.
