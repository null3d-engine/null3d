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
`build-webkit.sh` also needs the host's Perl, Python 3, Ruby and gperf.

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
bun scripts/check-alignment.ts <file.so | file.apk> ...
```

## The built library

`build-webkit.sh` writes `engines/webkit2545/jniLibs/<abi>/libjsc.so`. The libraries that gave the
results have these hashes. Nobody has checked yet that a second build gives the same bytes.

| Processor | SHA-256 |
| --- | --- |
| `arm64-v8a` | `094b021a70d626a2d06441138920ad47fd7f7144c49b6a81375922909e890b42` |
| `x86_64` | `bcc7e7dd01b1751ef4e2b15464d8158b12bf583f06282dee39a4c3833719eb37` |

## Results

All of them come from an emulator with Android 16, arm64 and 16 KB pages.

| File | Runs |
| --- | --- |
| `results/pages-16k.json` | Three rounds of `probe`, `bridge` and `replay` |
| `results/pages-16k-first.json` | One round of all six tests, then part of a second. The bridge still held its lock in every call. The second round stopped when `bridge` on `webkit2545` hung, and that run has no record |
| `results/bridge-16k-soak.json` | 40 runs of `bridge` on `webkit2545`, after the bridge stopped holding that lock |

No file exists for 4 KB pages yet. The command above writes it.

Each record holds one run: the engine, the JIT setting, the host's load average before the run, how
the app ended, the medians and the checks. The file also holds the SHA-256 of each `libjsc.so`, and
the compatibility mode that Android gave each app. `pageSizeCompat` 0 means none.
