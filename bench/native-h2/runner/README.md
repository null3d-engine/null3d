# H2 BrowserStack runner

This folder uploads the H2 benchmark apps to BrowserStack App Automate and runs them on real
phones and tablets. It reads the benchmark result from the device log and writes one record per
device to `results.json`.

`browser-run.mjs` is a fallback path. It runs the benchmark page in a cloud browser, where the
JavaScript has a JIT, and gives the upper bound that the native app's interpreted run is compared
with. The app run is the main path.

## Credentials

The scripts read the account from `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`. When a
variable is unset, they read `~/.browserstack-user` and `~/.browserstack`. Each home file must be
readable by its owner only:

```sh
chmod 600 ~/.browserstack-user ~/.browserstack
```

The scripts never print the username or the access key. Every line that reaches a log or a saved
file passes through a redactor that hides the username, the access key and the value of the
Authorization header. It also hides the value of a `token`, `access_token` or `auth_token` query
parameter in a session address.

A screenshot cannot be redacted. Keep credentials out of the app's own logs and screen.

## Upload an app

```sh
# iPhone and iPad
node bench/native-h2/runner/upload.mjs bench/native-h2/ios/build/export/H2Bench.ipa

# Android
node bench/native-h2/runner/upload.mjs bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk
```

The command prints the `bs://` app URL and saves it in `apps.json`, which is a local record. It
also records the file name, size, SHA-256 hash and upload time. `--dry-run` checks the credentials
and the file without uploading. `--custom-id` names the app on the dashboard; by default the name
comes from the platform and the first eight characters of the hash.

An uploaded app stays on BrowserStack for 30 days. The `apps.json` file holds no credentials. It
is a local artifact and is not meant to be committed.

## Run the apps

```sh
# Check the account, the plan and the device names, and start nothing
node bench/native-h2/runner/run.mjs --dry-run

# All four devices, one session at a time
node bench/native-h2/runner/run.mjs

# iOS only
node bench/native-h2/runner/run.mjs --only iphone17,ipadpro13

# Android only
node bench/native-h2/runner/run.mjs --only galaxys24,pixel9
```

`--app` takes a `bs://` URL, an `.ipa` or `.apk` file, or an `apps.json` file. A local app file is
uploaded first. With a `bs://` URL, pass `--platform ios` or `--platform android`. Without `--app`,
the command reads `apps.json`.

Other options:

- `--build <name>` groups the sessions on the dashboard. The default is `h2-native-<time>`.
- `--wait <seconds>` is the longest time one device may take. The default is 240 seconds.
- `--parallel <n>` runs up to n sessions at once. The default is 1. The account's free sessions cap
  it.
- `--marker <text>` changes the prefix before the result JSON. The default is `H2RESULT`.
- `--out <file>` changes the results file. The default is `results.json`.
- `--android-jit` launches the Android app with the `jit` boolean extra.
- `--intent-arguments <args>` sets the Android `appium:optionalIntentArguments`.
- `--expect-runtime <label>` rejects a mode whose runtime label differs.
- `--save-logs` saves each device log, redacted, under `artifacts/`.
- `--dry-run` verifies the credentials, the plan and the device names, and prints the planned
  sessions.

Before a run starts, the command checks every chosen device against App Automate's device list. It
stops before the first session when a device name or a system version does not match. This avoids
a paid session on a device that the account cannot offer.

### Android JIT pass

The Android app reads a `jit` boolean extra and creates its JavaScriptCore context with the JIT on
or off. The same APK can run with the JIT on:

```sh
node bench/native-h2/runner/run.mjs \
  --only galaxys24,pixel9 \
  --android-jit \
  --expect-runtime android-jsc-jit \
  --apps bench/native-h2/runner/apps-binding.json \
  --out bench/native-h2/runner/results-binding-jit.json \
  --build h2-native-binding-jit-2026-12-02
```

`--android-jit` sets `appium:optionalIntentArguments` to `--ez jit true`. Use
`--intent-arguments "<args>"` for another extra. Both apply to Android only; the runner refuses a
selection that includes an iOS device. `--expect-runtime android-jsc-jit` rejects a run whose
extra did not reach the app and that reports `android-jsc-nojit` instead. The run writes its own
results file, so the no-JIT matrix stays in `results-binding.json`. The pass has run on the two
Android devices; the rows and session links are in `notes/h2-runner.md` and
`results-binding-jit.json`.

## Device matrix

The matrix is in `lib/devices.mjs`. App Automate's device list was checked on 2026-12-01.

| Key | Device | System | Automation |
| --- | --- | --- | --- |
| `iphone17` | iPhone 17 | iOS 26 | XCUITest |
| `ipadpro13` | iPad Pro 13 2025 | iPadOS 26 | XCUITest |
| `galaxys24` | Samsung Galaxy S24 | Android 16.0 | UiAutomator2 |
| `pixel9` | Google Pixel 9 | Android 17.0 | UiAutomator2 |

Each run starts one session on each chosen device. The Android app runs with JIT off by default,
which is the conservative case. The browser fallback gives the JIT upper bound.

## What the runner does

For each device, the runner:

1. Starts an App Automate session with the app URL. App Automate installs and launches the app.
2. Polls the screen and the live log for the result marker. It also watches for an app error.
3. Ends the session after the result appears, after the app reports an error, or at the time limit.
4. Reads the session's device log from the REST API.
5. Parses both mode results, checks the workload and native counters, writes the record to
   `results.json`, and marks the session passed, rejected or failed on the dashboard.

On Android, the device log is the main source. It holds the whole session, including the app's
lines before the runner's first poll.

On iOS, App Automate's device log does not carry the app's own `NSLog` lines. The runner therefore
reads the result from the result view on the screen, which the app fills when the run finishes.
The live log and the screen also let a run end early. The Appium log is the last source. A
screenshot and a screen dump are saved when no result is found.

## The app's output

The app writes both modes in one of two forms. The runner accepts either.

One object with a `js` and a `nativeHook` key:

```text
H2RESULT:{"js":{"native":false,"nativeCallsPerFrame":0,...},"nativeHook":{"native":true,"nativeCallsPerFrame":1455,"nativeCallSink":...,...}}
```

Or two lines, one for each mode, which carry `native`, `mode` or `variant`:

```text
H2RESULT:{"mode":"js-only","native":false,"nativeCallsPerFrame":0,...}
H2RESULT:{"mode":"native-calls","native":true,"nativeCallsPerFrame":1455,"nativeCallSink":...,...}
```

Each mode carries `runtime`, `frames`, `medianMs`, `p95Ms`, `meanMs`, `commandCount`,
`drawCallsPerFrame`, `skippedDrawsPerFrame`, `native`, `nativeCallsPerFrame` and
`nativeCallSink`. A metadata line, `H2META:{"engine":"...","jit":false}`, and an error line,
`H2ERROR:<message>`, are also read.

Keep each JSON on one line. The Android app writes a line larger than one log entry, so logcat
splits it; the runner joins the pieces back before it parses. A JSON object that spans lines is
also accepted.

The iOS app writes a compact wrapper to its log and its screen, with the full wrapper below it.
The compact copy drops nested maps such as the per-op counts to keep the line short; the scalar
figures and the native counters remain, and the full object supplies the rest.

Each mode's object is kept as it came under `modes.<name>.raw`.

## Results

`results.json` holds one record per device. A later run replaces a device's record and keeps the
records of the devices that it did not run.

```json
{
  "generatedAt": "2026-12-01T16:00:00.000Z",
  "build": "h2-native-2026-12-01-16-00-00",
  "commit": "3b832509241ed69b95572592c88c3c783a1760df",
  "marker": "H2RESULT",
  "bundle": {
    "path": "bench/native-h2/replay/replay-bench.js",
    "bytes": 590843,
    "sha256": "8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b"
  },
  "apps": {
    "ios": { "appUrl": "bs://...", "sha256": "...", "fileName": "H2Bench.ipa" }
  },
  "sources": [
    { "platform": "ios", "build": "h2-native-2026-12-01-15-47-57" }
  ],
  "results": [
    {
      "key": "iphone17",
      "device": "iPhone 17",
      "platform": "ios",
      "os": "iOS 26",
      "app": "bs://...",
      "runtime": "javascriptcore-ios",
      "commit": "3b832509241ed69b95572592c88c3c783a1760df",
      "frames": 300,
      "percentiles": { "p50": 0.467, "p95": 0.604 },
      "unit": "ms",
      "source": "screen",
      "session": "https://app-automate.browserstack.com/builds/.../sessions/...",
      "startedAt": "2026-12-01T15:55:00.000Z",
      "sessionSeconds": 37,
      "status": "ok",
      "accepted": true,
      "workload": { "commandCount": 1425, "drawCallsPerFrame": 614, "skippedDrawsPerFrame": 0 },
      "meta": null,
      "raw": { "runtime": "javascriptcore-ios", "frames": 300, "medianMs": 0.467, "p95Ms": 0.604 }
    }
  ]
}
```

A later run replaces a device's record and keeps the records of the devices that it did not run.
A merged file names each run under `sources`; the runner itself writes one build name. The
top-level `notes` field, when present, records a limitation of a merged file.

Every record pins the canonical replay file under `bundle` (path, bytes, SHA-256) and carries a
`modes` object with one entry for `js` and one for `nativeHook`. The top-level `runtime`,
`frames`, `percentiles` and `raw` mirror the native-hook mode. A run also writes a `comparison`
array with each device's two medians, the median delta and the nanoseconds per native call. When
an app embeds a different copy of the replay file, `appBundle` names what the app actually
contains.

For this benchmark the accepted values are:

- Both modes: `commandCount` 1425, `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0, `frames` 300.
- JS-only: `native` false, `nativeCallsPerFrame` 0, `nativeCallSink` 0.
- Native-hook: `native` true, `nativeCallsPerFrame` 1455, `nativeCallSink` above zero.
- `gpuCallsPerFrame`, when present: its method counts sum to 1,455.

A result that differs from these ran a different script, or skipped a pipeline that the benchmark
needs. The runner marks such a record `status: "rejected"`, sets `accepted` to false, and marks the
session failed on the dashboard. The pinned bundle is 590,843 bytes, SHA-256
`8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`.

Fields:

- `modes.js` and `modes.nativeHook` hold each mode's `mode`, `runtime`, `frames`, `percentiles`
  (`p50`/`p95`), `median`, `p95`, `mean`, `native`, `nativeCallsPerFrame`, `nativeCallSink`,
  `workload` and `raw`.
- `runtime` comes from the app's result, then the app's metadata line, then the matrix's fallback.
  The iPhone and iPad fallback is `JavaScriptCore (no JIT)`. The Android fallback is
  `JavaScriptCore (JIT off)`.
- `commit` comes from the app's result. When the result names no commit, the runner uses the
  checkout's HEAD. The top-level `commit` is always the checkout's HEAD.
- `frames` and `percentiles` are the native-hook figures; the JS-only figures are in `modes.js`.
  A figure that the app did not report is `null` or absent. The runner does not invent a figure.
- `source` names where the result came from: `device-log`, `live-log`, `appium-log` or `screen`.
- `session` is the dashboard page for the session, without a token.
- `sessionSeconds` is the wall time of the session, not the benchmark time.
- A failed record has `status: "failed"`, an `error`, and the paths of any saved artifacts.

## The browser fallback

```sh
node bench/native-h2/runner/browser-run.mjs --url https://example.test/h2/ --dry-run
node bench/native-h2/runner/browser-run.mjs --url https://example.test/h2/
```

The page must hold its result in `window.__h2result`, `window.H2RESULT` or `window.__H2_RESULT__`,
or show `H2RESULT:` and the JSON in its text. The page is read every few seconds. The browser log
is a second source.

The matrix is iPhone 17 with Safari on iOS 26, and Samsung Galaxy S24 with Chrome on Android 16.0.
Automate's browser list names their default browsers `iphone` and `android`; the session
capabilities use `safari` and `chrome`.

A page on a private address needs BrowserStack Local and `--local <identifier>`. A public page
needs neither. Results go to `browser-results.json`, separate from the app results.

`browser-page.html` runs the replay bundle once and shows its result. It loads
`../replay/replay-bench.js`, so serve `bench/native-h2/` as the web root:

```sh
python3 -m http.server 8080 --directory bench/native-h2
node bench/native-h2/runner/browser-run.mjs --url http://bs-local.com:8080/runner/browser-page.html --local h2
```

The BrowserStack Local tunnel must already run on this computer with the identifier `h2`. The
device guide covers the tunnel.

## Cost and safety

- One run starts four sessions, one per device, unless `--only` narrows the matrix. Do not repeat a
  run unless it failed for a clear reason.
- A dry run costs nothing and checks the account, the plan and the device names.
- The account's plan limits parallel sessions. The runner stops before it starts when every
  session is in use.
- The runner ends each session as soon as it has a result, so a session does not sit idle.
- No script commits anything. The app record and the results are local files.

## Troubleshooting

- **A device is not in the list.** Run `--dry-run`. BrowserStack changes device names and system
  versions. Update `lib/devices.mjs` from the reply, then run again.
- **A session did not open.** The message names App Automate's answer. Check the app is an
  `.ipa` or `.apk` that BrowserStack accepts, and that the device is free.
- **No result.** Read the saved screen dump and screenshot under `artifacts/`. The record's
  `session` link opens the dashboard's device log. An `H2ERROR` line from the app becomes the
  record's error.
- **The device log is late.** The runner waits up to 60 seconds for the session record and then
  tries the log again. A session that just ended can answer 404 for a few seconds.
- **The app did not run.** App Automate launches the app after it installs it. Check the app's
  launch screen in the dashboard video. A crash appears in the session's crash log.
