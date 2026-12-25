---
id: cli/null3d
title: "The `null3d` command"
summary: "create, add android, build android, run android, upgrade, shot, replay, timed scripts, test, bench frames, bench start, mcp, check-addon, lighting-report, assets (including lightmap, uv-audit, impostor, pad and audit), shaders record, shaders verify."
---

# The `null3d` command

The `@null3d/cli` package holds the `null3d` command. You need no command to build or run a sketch: Vite and the null3D Vite plugin do that. The command does jobs that a bundler does not do, such as drawing a frame of your scene with no person watching.

Run it with `bunx` in your project's folder:

```sh
bunx @null3d/cli --help            # the commands
bunx @null3d/cli shot --help       # the options of one command
bunx @null3d/cli --version
```

The command needs Node 20.19 or later, or Node 22.12 or later, as Vite 8 does.

| Command | What it does |
| --- | --- |
| [`create`](#create) | Write a new project from a template. |
| [`add android`](#add-android) | Write the project's Android app folder, once. |
| [`build android`](#build-android) | Build the Android app as a debug APK or a release AAB. |
| [`run android`](#run-android) | Install the app on a device or emulator, show its log, and reload a changed sketch. |
| [`upgrade`](#upgrade) | Update a project's packages to one version. |
| [`shot`](#shot) | Draw a frame of your scene in a headless browser, and save it. |
| [Replay a recording](#replay-a-recording) | Draw the last frame of a recorded session. |
| [Timed scripts](#timed-scripts) | The script format that `shot` and `test` read. |
| [`test`](#test) | Type check and lint the project, and run its image tests. |
| [`bench frames`](#bench-frames) | Time frames of play on a production build of a page. |
| [`bench start`](#bench-start) | Time a page's start under phone and desktop profiles, from the engine's readiness marks. |
| [`mcp`](#mcp) | Connect a coding agent to the live scene. |
| [`check-addon`](#check-addon) | Run the engine's checks for add-ons on a package. |
| [`lighting-report`](#lighting-report) | Read the scene's lighting report in a headless browser, and fail for a lighting fault. |
| [`assets`](#assets) | Optimize and convert models and textures, bake impostor atlases, and audit a model's images. |
| [`shaders record`](#shaders-record) | Record the shader words that your pages draw with. |
| [`shaders verify`](#shaders-verify) | Check a production build against its shader list. |
| [Where the commands draw](#where-the-commands-draw) | Which GPU and browser each command uses. |

## create

`create` writes a new project from a template ([create.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/create.js)). The project runs with Vite, and it holds the rules and the hook that an AI agent uses.

```sh
bunx @null3d/cli create my-game
bunx @null3d/cli create my-viewer --template product
bunx @null3d/cli create my-game --template game
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--template <name>` | The template to copy: [`empty`](https://github.com/null3d-engine/null3d/tree/main/packages/cli/templates/empty), a turning cube; [`product`](https://github.com/null3d-engine/null3d/tree/main/packages/cli/templates/product), a product viewer; or [`game`](https://github.com/null3d-engine/null3d/tree/main/packages/cli/templates/game), a small game | `empty` |

The folder must not exist, or it must be empty. A folder that holds `.claude/settings.json` or `.codex/hooks.json` gets its own message, because those files can hold your own hooks. The command writes its own version into the project's package pins, and it installs nothing. Run `bun install` in the new folder, then `bunx vite`.

[Project structure](../getting-started/project-structure.md) lists the files and explains the agent hook.

## add android

`add android` writes the project's `android/` folder once: a Gradle Android app whose activity runs the project's sketch in the null3D Android library. The app shows the project's score in a native text view when the sketch posts `score`. After the command writes the folder, you own it; the build and run commands do not replace its files.

```sh
bunx @null3d/cli add android
```

`android/app/build.gradle` holds the application id and the version of the Android library. `android/app/src/main/java/dev/null3d/app/MainActivity.java` holds the activity and its native UI. The command writes a score text view when `src/sketch.ts` or `src/page.ts` posts the message named `score` with a literal string, or handles `score` as a message; another message name keeps the plain activity until you edit the activity. The build and run commands default to `src/sketch.ts` and accept another path with `--sketch`. They stage the sketch and its assets into `android/app/src/main/assets` and overwrite that folder, so keep your own files outside it.

The app template is offline: its manifest asks for no `android.permission.INTERNET` permission and its Gradle build adds no network client. To let `fetch` reach network addresses, add `implementation 'com.squareup.okhttp3:okhttp:4.12.0'` to the `dependencies` block of `android/app/build.gradle` and `<uses-permission android:name="android.permission.INTERNET" />` to `android/app/src/main/AndroidManifest.xml`. The null3D library compiles against OkHttp as an optional client and its Maven POM lists no dependencies, so an offline app pulls no HTTP client. Without OkHttp the app still starts and reads its assets, and a network `fetch` fails with `network is not supported`.

## build android

`build android` builds the project's sketch for Android with the Android library, stages its files in `android/app/src/main/assets`, and runs Gradle. Without `--release` it writes a debug APK for tests. With `--release` it writes a release AAB for the store.

```sh
bunx @null3d/cli build android
bunx @null3d/cli build android --release --abi x86_64
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--release` | Write a release AAB | A debug APK is written |
| `--abi <name>` | The processor ABI: `arm64-v8a` or `x86_64` | `arm64-v8a` |
| `--sketch <path>` | The sketch module, from the project folder | `src/sketch.ts` |
| `--shader-list <file>` | The permutation word list to ship | `shader-permutations.txt`, when present |

Until the Android library is published, the command takes an AAR from `NULL3D_ANDROID_AAR`. It also takes one from the null3D checkout above the project. The command keeps the AAR in the app's local Maven repository. The project needs `android/` from `add android` and the installed packages from `bun install`.

The Android sketch build uses the installed null3D Vite plugin with the project's sketch and assets. Custom plugins and resolve aliases in the project's `vite.config.ts` are not carried into it; the starter templates need none. A release build with no release AAR in the checkout uses the debug AAR and prints a warning. A sketch that uses a browser API that Android lacks stops the build with that API's name, such as `OffscreenCanvas`.

When a direct `implementation` line of `android/app/build.gradle` names OkHttp, `build android` copies `OKHTTP-NOTICES.txt` into `android/app/src/main/assets` beside the sketch. The app's package then carries OkHttp's classes and the notices of OkHttp, Okio, the Kotlin standard library and annotations. An app without OkHttp carries neither the classes nor the notice. The INTERNET permission stays the app's own declaration; `build android` neither adds nor checks it.

## run android

`run android` builds the debug app, installs it on the connected device or emulator, starts it, and shows its log. The command then watches the project. When a file changes, it builds the sketch again and copies it into the debug app's private files folder. It then sends the app a reload, so the sketch starts again without a new install.

```sh
bunx @null3d/cli run android
bunx @null3d/cli run android --serial emulator-5554
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--serial <id>` | The device or emulator to use | The one connected device |
| `--abi <name>` | The processor ABI, when it differs from the device's own | The device's ABI |
| `--no-watch` | Build, install and show the log without watching for changes | The project is watched |
| `--sketch <path>` | The sketch module, from the project folder | `src/sketch.ts` |
| `--shader-list <file>` | The permutation word list to ship | `shader-permutations.txt`, when present |

The app must be debuggable for the reload, which the debug build is. A release build reads the app's packaged assets alone. The watcher skips `android/`; after you edit the app's Gradle files, manifest or Java code, run `run android` again to rebuild and install it. Debug builds read engine switches and start options from the `null3d_options` intent extra, and a debug app accepts a `null3d_capture` extra that names a PNG file: after the sketch is ready, it saves the scene surface's own picture into its files folder and logs `NULL3D_APP_CAPTURE` with the path and size. A release app ignores both extras.

## upgrade

```mermaid
flowchart LR
    upgrade["bunx @null3d/cli upgrade"] --> manifest["package.json"]
    upgrade --> engine["The installed engine's version"]
    engine --> changes["Every @null3d package<br/>takes that version"]
    changes --> manifest
    manifest --> install["bun install"]
```

An add-on package and the engine ship in step, and each pins the version of the other. A page that loads two versions of null3D stops with [E1432](../errors/E1432.md) before it draws. `upgrade` ([upgrade.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/upgrade.js)) moves every null3D package that your `package.json` names to one version. The page then loads one version.

```sh
bunx @null3d/cli upgrade
bunx @null3d/cli upgrade --to 0.2.0
bunx @null3d/cli upgrade --dry-run
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--to <version>` | The version that every null3D package takes | The version of the `@null3d/engine` in `node_modules`, or the version of this tool when the project installs no engine |
| `--dry-run` | Prints the changes and writes nothing | `package.json` is written |

The command reads and writes `package.json` alone. It rewrites the null3D packages in `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies` and `overrides`. It edits no code, installs nothing and touches no other file. After it writes the manifest, run `bun install` to install the packages.

```text
@null3d/controls: ^0.1.0 -> 0.2.0 (dependencies)
@null3d/terrain: 0.1.0 -> 0.2.0 (devDependencies)
Moved 2 packages to 0.2.0. Run bun install to install them.
```

A package that names a file, a workspace or a git address stays as it is, because the command writes no such address. A manifest whose null3D packages already name the target version exactly writes nothing, and the command says so.

Run it after you upgrade the engine alone, or when a page stops with [E1432](../errors/E1432.md).

## shot

```mermaid
flowchart LR
    shot["bunx @null3d/cli shot"] --> vite["Your project's own<br/>Vite dev server"]
    vite --> page["A headless browser opens<br/>your page with ?hold"]
    page --> hold["The engine holds the sketch<br/>and reads the frame back"]
    hold --> png["shot.png"]
    hold --> json["shot.json"]
```

`shot` draws one frame of your page and saves it as a PNG file ([shot.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shot.js)). It starts your project's own Vite dev server in the current folder, with your Vite config, on a free port. Then it opens your page in a headless browser with the `?hold` switch. The engine steps the sketch to the time you give, draws that frame and reads it back ([Testing your sketch](../guides/testing.md)).

Your page needs no test code.

```sh
bunx @null3d/cli shot --out shot.png --time 1.5 --size 1280x720 --gpu webgl2
```

`--page` keeps the page's own query, and the engine adds its switches beside it. A page that reads its address and passes the state as [start data](../api/page.md#start-data) draws that state in the held frame: `bunx @null3d/cli shot --page "/?stop=city"`. A [`test`](#test) entry's `page` takes a query in the same way.

| Option | Effect | Without it |
| --- | --- | --- |
| `--out <file.png>` | The image to write. The JSON file beside it takes its name, such as `shot.json` | `shot.png` |
| `--time <seconds>` | The sketch time of the frame, from 0 to 600 | The `hold` option of `createEngine`, or 0 |
| `--script <file>` | A [timed script](#timed-scripts) that drives the page. Each of its shot steps writes its own image, such as `shot-start.png` | No script: one frame at `--time` |
| `--replay <file>` | A [recording](#replay-a-recording) that the page replays, and the last frame draws | No recording: a hold at `--time` |
| `--size <width>x<height>` | The browser window's size in CSS pixels. Each CSS pixel is one pixel of the image | `1280x720` |
| `--gpu <tier>` | Forces a GPU tier: `webgpu`, `compat` or `webgl2` | The engine picks the tier |
| `--page <path>` | The page to open, from the dev server's root, with any query of its own | `/` |
| `--timeout <seconds>` | How long the page may take to draw the frame | 60 |

The image has the size of your page's canvas. A canvas that fills the window gives an image of the window's size. When your page's CSS gives the canvas another size, the summary says so.

### What shot prints

When the engine draws the frame, `shot` prints a short summary and exits with 0:

```text
Drew / at 1.5 s, frame 91, on webgl2: 1280 x 720 pixels.
It made 3 draw calls, uploaded 30.3 KB and built 2 pipelines.
Saved shot.png, and the frame's facts and what the page logged in shot.json.
The page logged no errors or warnings.
```

The summary lists what the page logged, with the first lines of each entry. The JSON file holds every line.

### The shot JSON file

| Field | What it holds |
| --- | --- |
| `ok` | `true` when the engine drew the frame and `shot` saved the image |
| `page` | The page's address, with hold mode's switches |
| `environment` | Where the frame was drawn: `chrome-real-gpu` or `chromium-swiftshader` |
| `browser` | The browser's name and version |
| `time`, `frame` | The sketch time and the frame's number: the steps to the time, plus one |
| `tier` | The GPU path that drew the frame: `webgpu`, `webgpu-compat` or `webgl2` |
| `width`, `height` | The image's size in pixels |
| `image` | The image's file name, in the JSON file's folder |
| `stats` | The frame's figures in the form that `engine.measure()` returns: CPU time by thread and phase, draw calls, uploads and pipelines. The held frame is the first frame that the engine draws, so it builds the pipelines that frame uses and uploads the whole scene. GPU time is null, because the engine times the GPU only while `engine.measure` runs |
| `script` | What a timed script's dump steps read, in `dumps`, and the steps that failed, in `problems`. Only a run that `--script` drives has it |
| `replay` | What a replay gave: its `frames`, its final `seconds`, its `sketch` and whether it `stopped`. Only a run that `--replay` drives has it |
| `code`, `error` | When no frame was drawn: the error's code, or `null`, and what went wrong |
| `ms` | Time from opening the page to the engine's result, in milliseconds |
| `errors` | The page's uncaught errors and console errors, then the dev server's errors |
| `warnings` | The page's console warnings |

### When it draws no frame

When no frame is drawn, `shot` says why, saves the JSON file and exits with 1. It deletes the image of an earlier run, so an old image never passes for a new one. It stops at once in these cases:

- The engine stops the hold at the sketch's first error, such as [E1408](../errors/E1408.md), and publishes the error.
- The page logs an error and has not started the engine by the time it loads, for example because a page script threw.
- The `--page` path ends in `.html` and the project has no such file. Vite would answer that address with your main page.

A page must start the engine as it loads. A page that waits for a click never starts the hold, so `shot` gives up after `--timeout` seconds.

## Replay a recording

A page that opens with `?record` records each frame's step and the input that the sketch read, from the page's first frame, and shows a **Save recording** button. Its recording replays on another machine with `?replay=<file>`, or from the command line with a file anywhere on the computer:

```sh
bunx @null3d/cli shot --replay bug.n3dr --out bug.png
```

Give `--page` when the recording comes from a page other than `/`. A replay must run the sketch that recorded it, or the start fails with [E1435](../errors/E1435.md).

The command serves the file to the page, runs the recording's frames in order with their recorded steps and input, and draws the last one. The sketch's setup reads the [start data](../api/page.md#start-data) that the recording keeps, not the data of the page that plays it. It reads no live input, and `--time` and `--script` cannot be given with it: the recording sets every frame's time. The summary names the frames, the final sketch time and the sketch that recorded them.

A recording stops at 600 seconds of sketch time, and its file says so. A sketch that reads the quality preset or the device's capabilities can draw differently on a replay, because the replay picks this computer's own preset. [Testing your sketch](../guides/testing.md#record-a-session-that-went-wrong) gives the whole workflow.

## Timed scripts

A timed script drives your page through states and draws an image of each one ([script.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/script.js)). It holds keys, moves the pointer, and writes properties at exact sketch times. `shot --script` draws the images, and a `test` entry that gives `script` compares them with references.

A script is a text file with one step on each line. Each line starts with the sketch time in seconds. Lines that start with `#` and empty lines are left out.

```text
# The first state is the page as it starts.
0 shot start
# The forward key moves the ship for a while.
0.2 key KeyW down
2 key KeyW up
2 shot forward
# A press puts a marker where the pointer is, and the ship goes.
2.2 pointer move 200 90
2.3 pointer down 200 90
2.4 pointer up
2.6 set ship.visible=false
3 dump ship.position
3 shot parked
```

| Step | What it does |
| --- | --- |
| `key <code> down`, `key <code> up` | Presses or releases a key, by its `KeyboardEvent.code` name, such as `KeyW`, `Space` or `ArrowLeft` |
| `pointer move <x> <y>` | Moves the main pointer, in CSS pixels from the canvas's top-left corner |
| `pointer down [<x> <y>]`, `pointer up [<x> <y>]` | Presses or releases the main button. Without a place, the pointer stays where it is |
| `pointer wheel <dx> <dy>` | Scrolls the wheel. The sketch reads `dy` alone ([The pointer](../api/input.md#the-pointer)) |
| `set <object>.<property>=<value>` | Writes a property: one to four numbers, joined by commas or spaces, and `true` or `false` for a flag |
| `dump <object>.<property>`, `dump <object>` | Records a value, or an object's name, kind, position, rotation, scale and visibility, at the step's time |
| `shot <name>` | Draws an image at the step's time. The name becomes part of the file's name |

The times never fall back. The command names the line that is wrong for a line that is no step, or a time that falls back. It also refuses two shot steps with one name, or at one time.

A shot's name is lowercase letters and digits, joined by dashes. No step's time may pass 600 seconds.

### Objects in a script

A step names an object by the name that the scene gave it. `#camera` names the active camera. A `set` step splits the name from the property at the last dot. So an object's name may have dots of its own: `Cube.001.position` writes the position of the object named `Cube.001`.

A `dump` step splits at the last dot only when the part after it is a property name, such as `position`. An object whose own name ends in such a word therefore cannot be dumped whole. `dump Cube.001.position` names the object `Cube.001` and its position.

A property is one that `animateProperty` takes. Every object has `position` (three numbers), `rotation` (four numbers, as a quaternion), `scale` (three numbers) and `visible` (a flag). A camera adds `fov`, `near`, `far` and, for an orthographic camera, `height`. A light adds `intensity`, `color` (three numbers from 0 to 1), `range`, `decay`, `angle` and `penumbra`.

`dump` reads `position`, `rotation`, `scale` and `visible` for every object, a camera's `fov`, `near`, `far` and `height`, and a light's `color`.

A name that finds no object fails the command and lists the names that are close:

```text
Step at 1.2 s, set "cr".position, failed: the scene has no object named "cr". Names that are close: "car".
```

### What shot draws with a script

Each shot step writes its own image and JSON file. `--out tour.png` with the three steps above writes `tour-start.png`, `tour-forward.png` and `tour-parked.png`, each with a JSON file beside it. The command prints each image, each dump and each failed step once:

```text
Drew start at 0 s, frame 1, on webgl2: 1280 x 720 pixels.
Saved tour-start.png, and the frame's facts and what the page logged in tour-start.json.
Drew forward at 2 s, ...
Dump at 3 s: "ship" position is [0,1,0].
```

Every image is a hold from time 0 that performs the script up to its step. So an image shows the state at its step, and no step after it. A dump after the last shot still runs, and its line prints. `--time` cannot be given with `--script`.

The engine reads the script only in hold mode. A page that you run with Vite never performs one, and its input stays the user's.

## test

```mermaid
flowchart LR
    test["bunx @null3d/cli test"] --> tsc["Type check"]
    test --> lint["Your lint script"]
    test --> list["null3d.json"]
    list --> hold["Each test held on<br/>each of its GPU tiers"]
    hold --> compare["Compared with its<br/>reference image"]
    tsc --> lines["One line per result"]
    lint --> lines
    compare --> lines
```

`test` checks your project, for a coding agent's test loop or for CI ([test.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/test.js), [compare.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/compare.js)). It runs these checks in your project's folder:

1. The type check: `tsc --noEmit` with your project's own TypeScript, when the folder has a `tsconfig.json`. A `tsconfig.json` of project references gets `tsc --build --noEmit`.
2. Your lint script: the `lint` entry of `scripts` in your `package.json`, when it has one.
3. The image tests that `null3d.json` lists. It holds each test on each of its GPU tiers in a headless browser. Then it compares each image with its reference image.

The type check and the lint script run while the browser draws. The command prints one line for each result, and exits with 1 when a check fails. It runs image tests and no behavior tests.

```sh
bunx @null3d/cli test
bunx @null3d/cli test --gpu webgl2
bunx @null3d/cli test --update-references
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--gpu <tiers>` | Draws only on these GPU tiers, joined by commas, such as `webgpu,webgl2` | The tiers that each test lists |
| `--update-references` | Keeps each image that has no reference, or that differs from its reference, as the new reference | Such an image fails its test |

Each page has 60 seconds to draw its held frame, with no option to change it.

### The list of image tests

`null3d.json` in your project's folder lists the image tests ([test-config.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/test-config.js)):

```json
{
  "tests": [
    { "name": "start", "sketch": "sketch.ts", "hold": 1.5 },
    { "name": "harbor-at-night", "sketch": "sketch.ts?view=harbor", "hold": 4, "size": "640x360", "tiers": ["webgpu", "webgl2"] },
    { "name": "home-page", "page": "/", "hold": 1.5 },
    { "name": "drive", "sketch": "sketch.ts", "script": "tests/drive.script" }
  ]
}
```

| Setting | What it gives | Without it |
| --- | --- | --- |
| `name` | The test's name in lowercase words joined by dashes. It names the test's image files | Required |
| `sketch` | A sketch module to draw, from your project's folder. A query after the path reaches the sketch ([Testing your sketch](../guides/testing.md#frames-that-stay-the-same-on-every-run)) | Give `sketch` or `page` |
| `page` | A page of your project to open instead, from the dev server's root, with any query of its own, such as `/?stop=city` | Give `sketch` or `page` |
| `hold` | The sketch time to hold at, in seconds, from 0 to 600 | Give `hold` or `script` |
| `script` | A [timed script](#timed-scripts), from your project's folder. Each of its shot steps draws an image, under the name `<name>-<shot>` | Give `hold` or `script` |
| `size` | The image's width and height in pixels, such as `640x360` | `320x180` |
| `tiers` | The GPU tiers to draw on: `webgpu`, `compat` and `webgl2` | All three |

Use a page test when your page passes options to `createEngine` that change the image. A sketch test runs the engine with its default options.

<details>
<summary>Technical details: how a test draws its page</summary>

A sketch test draws your sketch module on a page that `test` serves itself. The canvas has the test's size. A page test opens your page in a window of the test's size, as `shot` does.

</details>

When `null3d.json` has a mistake, `test` names each wrong setting and runs no image tests.

A test that gives `script` draws each of the script's shot steps. Each step is its own result, named `<name>-<shot>`: the example above keeps `drive-start.png`, `drive-forward.png` and `drive-parked.png`, with a reference for each. A dump step prints its line, and a step that fails fails the test. Every state is a hold from time 0, so the script's states are the same on every machine.

### References and results

Each image test compares its image with a reference image in `tests/references/<environment>/<tier>/<name>.png`. The environment is `chrome-real-gpu` or `chromium-swiftshader` ([Where the commands draw](#where-the-commands-draw)). Commit the references with your project.

Each run saves its images in `test-results/null3d/<environment>/<tier>/`: `<name>.png`, and `<name>-diff.png` when the image differs from its reference. The diff marks the pixels that differ in red. Keep `test-results/` out of git.

An image passes when at most 0.1% of its pixels differ from the reference. A pixel differs when its color moves more than 10% of the color range. Pixels on the anti-aliased edges of shapes never count. An image also fails when red, green or blue moves by more than one level of 255 per pixel on average. A change that makes the whole picture a little lighter stays under 10% at every pixel, and this bound catches it.

A new test has no reference, so its first run fails and saves the image. Open the image. When it is right, run `bunx @null3d/cli test --update-references` to keep it as the reference. Do the same after a change that alters an image on purpose, and check the new references in your git diff before you commit them.

With `--update-references`, an image that matches its reference leaves the reference as it is.

### What test prints

```text
PASS  type check (tsc --noEmit)
SKIP  lint: the project's package.json has no lint script
The images are drawn in Chrome 156.0.8078.80 on this computer's GPU, and compared with the references in tests/references/chrome-real-gpu.
PASS  start on webgpu: it matches the reference (image test-results/null3d/chrome-real-gpu/webgpu/start.png)
FAIL  start on webgl2: 2.280% of pixels differ from the reference, and at most 0.100% may (image test-results/null3d/chrome-real-gpu/webgl2/start.png, reference tests/references/chrome-real-gpu/webgl2/start.png, diff test-results/null3d/chrome-real-gpu/webgl2/start-diff.png)
FAIL  harbor-at-night on webgpu: there is no reference yet. When the image is right, bunx @null3d/cli test --update-references keeps it as the reference (image test-results/null3d/chrome-real-gpu/webgpu/harbor-at-night.png)
2 passed, 2 failed, 1 skipped.
```

Each line starts with the result: `PASS`, `FAIL`, `SKIP`, or `SAVED` for an image that became its reference. Then come the check, the reason and the image files. The lines under a failure show what the type check or the lint script printed, or the errors that the page logged. The last line counts the results.

An image test also fails in these cases, and its line says why:

- The hold stops at an error, such as an error in the sketch ([E1408](../errors/E1408.md)). The lines under it show the sketch's error with the place that threw.
- The page logs an error, even when the engine draws the frame.
- The engine draws on another GPU tier than the one that the test asks for.

## bench frames

```mermaid
flowchart LR
    bench["bunx @null3d/cli bench frames"] --> build["A production build<br/>with your Vite config"]
    build --> page["A headless browser opens<br/>your page with ?bench"]
    page --> first["The first frame<br/>and the preset check"]
    first --> warm["Warm-up,<br/>not measured"]
    warm --> measure["engine.measure"]
    measure -->|"next run"| page
    measure --> json["bench.json"]
```

`bench frames` measures frames of play on your page ([frames.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/bench/frames.js)). It builds your project for production with your Vite config, into a temporary folder, and serves the build. A production build has none of the engine's development checks, so the engine runs as your users get it.

Then `bench frames` opens your page in a headless browser with the `?bench` switch, once for each run. Each run waits for the engine's first frame and for the end of its [preset check](../concepts/quality-presets.md#the-preset-check). It then lets the page play for the warm-up, and measures it with `engine.measure` ([Performance guide](../guides/performance.md#measure)). So a run measures the preset that plays, not the start.

Your page needs no benchmark code.

```sh
bunx @null3d/cli bench frames --gpu webgpu,webgl2
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--page <path>` | The page to open, from the server's root, with any query of its own | `/` |
| `--gpu <tiers>` | The GPU paths to measure, joined by commas: `webgpu`, `compat` and `webgl2` | The engine picks the path |
| `--runs <count>` | Fresh runs on each GPU path | 5 |
| `--seconds <seconds>` | How long each run measures | 30 |
| `--warmup <seconds>` | How long each run lets the page play, after its first frame and the preset check, before it measures | 5 |
| `--size <width>x<height>` | The browser window's size in CSS pixels | `1280x720` |
| `--out <file.json>` | The JSON file to write | `bench.json` |
| `--timeout <seconds>` | How long the page may take to start the engine, draw its first frame and end the preset check | 60 |

With more than one GPU path, `bench frames` takes one run on each path in turn. A computer that slows down during the command then slows every path alike. The runs take several minutes, so `bench frames` prints a line after each run.

### What bench frames prints

For each GPU path, `bench frames` prints the median of the runs:

```text
/ on webgpu: 5 runs of 30 s, each after 5 s of warm-up.
CPU time per frame, the median of the runs:
  the busiest thread in each frame: 0.10 ms (runs from 0.10 to 0.11 ms)
  sketch-worker: 0.05 ms, of which the sketch's update 0.02 ms
  render-worker: 0.10 ms
  16 job workers: 0.00 ms together, at most 0.00 ms on one
  all threads: 0.15 ms
GPU time per frame: 0.46 ms.
Frames per second: 60.0 presented, 60.0 finished by the GPU, on a display of 60.0 Hz.
```

- The busiest thread in each frame limits the frame rate. The runs' lowest and highest values show how much the figure varies.
- Each thread's line gives its own CPU time per frame. The sketch's update is your `onUpdate`, and the rest of that thread's time is the engine's own work.
- The engine times the GPU only on WebGPU, where the browser offers GPU timestamps. `bench frames` starts Chrome with WebGPU's developer features on, so the times are not rounded. The line says n/a on WebGL2 every time, and on WebGPU where the browser does not time the GPU.
- A headless browser draws 60 frames per second on every computer. Compare CPU time and GPU time between computers.

When a run fails, `bench frames` says why after the figures of its path, and exits with 1.

### The bench frames JSON file

| Field | What it holds |
| --- | --- |
| `ok` | `true` when every run measured the engine |
| `page` | The page as you gave it |
| `environment`, `browser` | Where the runs drew, as for `shot`, and the browser's version |
| `warmupSeconds`, `measureSeconds` | The warm-up and the measured time of each run |
| `paths` | One entry for each GPU path: `gpu`, the tier that `--gpu` forced or `null`; `tier`, the path that the engine drew with; `summary`, the medians and the spread of the runs; and `runs` |
| `runs` | Each run's figures from `engine.measure` in `stats`, with its GPU path and the engine's mode, or `ok: false` and the `error` that stopped it. The mode names the preset that played, after the preset check |
| `error` | What stopped `bench frames` before its runs, such as a production build that failed |
| `errors`, `warnings` | What the pages and the server logged, each entry once |

### Measure fairly

- `bench frames` times a production build, as your users get it. `shot` and `test` run your project's Vite dev server. That is a development build with the engine's checks, so never read frame times from them.
- Close other busy programs. Programs that use the CPU change the figures from run to run.
- Compare runs on one computer, one after another.
- Vite builds `index.html` alone, unless `build.rolldownOptions.input` in your Vite config lists more pages. For a page outside the build, `bench frames` and `bench start` say so.
- The page must start the engine as it loads. A page that waits for a click never starts the engine, so `bench frames` gives up after `--timeout` seconds.

## bench start

```mermaid
flowchart LR
    start["bunx @null3d/cli bench start"] --> build["A production build<br/>with your Vite config"]
    build --> browser["A new browser<br/>with an empty profile"]
    browser --> profile["The profile's device,<br/>network and CPU"]
    profile --> page["Your page, cold"]
    page --> marks["The canvas's readiness marks<br/>and every request"]
    marks -->|"next run"| browser
    marks --> json["bench-start.json"]
```

`bench start` times the start of your page, from its navigation to the engine's first frame ([start.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/bench/start.js)). It builds your project for production with your Vite config, as `bench frames` does, and serves the build with Vite's preview. The build has no URL switches, as it ships.

Each run loads the page cold, in a new headless browser with an empty profile. No browser cache, stored pipeline list or compiled script helps the start. Your computer's GPU driver can still keep compiled shaders between runs ([Time a start fairly](#time-a-start-fairly)). Before the page loads, the run applies a named profile of a device, its network and a CPU slowdown. It then reads the engine's [readiness marks](../guides/testing.md#readiness-marks) from the canvas, until the canvas holds `first-frame` and `textures-resident`. It records every request of the page and its workers. A request that starts after the last mark, such as a module that play loads, is followed until it answers, so the log holds its bytes and its protocol.

A start waits up to 30 s for a request that has not answered. A request that never answers fails the run, and the error names its address. A request that has answered and stays open, such as an event stream or a long poll, does not hold the run. Your page needs no timing code.

```sh
bunx @null3d/cli bench start --profile phone-20,desktop
bunx @null3d/cli bench start --page '/?level=2' --budget start-budget.json
bunx @null3d/cli bench start --url https://example.com/ --profile desktop
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--page <path>` | The page to open, from the server's root, with any query of its own | `/` |
| `--url <address>` | The whole address of a deployed page to time, in place of a build. The command then also compares the core's download with Brotli's best level. It takes no `--page` and no `--config` | A production build of your project |
| `--profile <names>` | The profiles to time, joined by commas | `phone-20` |
| `--runs <count>` | Cold starts under each profile | 3 |
| `--budget <file.json>` | A budget file with a [start section](#limits-of-a-start). The command exits with 1 when a limit fails | Nothing is checked |
| `--config <file>` | Your Vite config file, where Vite does not find it by itself | Vite's own search |
| `--out <file.json>` | The JSON file to write | `bench-start.json` |
| `--timeout <seconds>` | How long a start may take to its last mark | 600 |

With more than one profile, `bench start` takes one run under each profile in turn, as `bench frames` does with GPU paths. It prints a line after each run.

### The profiles

| Profile | Device | Network | CPU |
| --- | --- | --- | --- |
| `phone-20` | A phone | 20 Mbit/s down, 5 Mbit/s up, 100 ms round trips | The page's thread 4 times slower |
| `phone-10` | A phone | 10 Mbit/s down, 5 Mbit/s up, 100 ms round trips | The page's thread 4 times slower |
| `phone-slow-cpu` | A phone | The network of `phone-20` | The page's thread 6 times slower |
| `slow-4g` | A desktop window | 1.26 Mbit/s down, 0.61 Mbit/s up, 562.5 ms round trips: a little slower than Chrome's Slow 4G profile | Not slowed |
| `desktop` | A desktop window | Not limited | Not slowed |

The phone is 412 by 915 CSS pixels, at a pixel ratio of 2.625, with touch for its pointer. It reports 8 processors. The engine then takes the page for a phone, as on a real one: it starts at the Low preset and keeps a phone's texture limits ([Quality presets](../concepts/quality-presets.md#how-the-engine-chooses-a-preset)). `navigator.deviceMemory` gives your computer's figure. The desktop's window and screen are 1280 by 720 CSS pixels, at a pixel ratio of 1.

A profile changes what the page sees and how fast it downloads. Your computer's CPU and GPU still do the work:

- Chrome slows the page's own thread alone. It refuses the slowdown in a worker, so the engine's setup, texture decodes and draws run at your computer's full speed. In a probe in Chrome for Testing, a fixed loop took 4.1 times as long on the page's thread under the 4x slowdown, and the same time in a worker. Each run's JSON gives the workers that refused it.
- The page and the workers that it starts share one link at the profile's rate, as on a phone. Chrome does not apply a page's limits to its workers by itself, so each worker waits at its start until `bench start` has set the limits in it. A worker that a worker starts is limited too, but on a second link of its own at the same rate. In a probe that downloaded 10 MiB on the page, its worker and a worker's worker at once under `phone-20`, the page and its worker took 9.86 Mbit/s each and the worker's worker 19.45 Mbit/s: 29.6 Mbit/s in all. The engine starts its helper workers from the page, so they download their scripts on the page's own link: the glTF worker's script is 18.4 KB after Brotli, the task worker's 0.6 KB and the panorama worker's 6.0 KB. If your app's workers start workers that download files, those downloads come faster than on the phone.
- The GPU is your computer's. A phone's driver can take far longer to build the first frame's pipelines. The engine picks each texture's format from the compressed families that the GPU offers, and each run records them in `device.textureCompression`. A Mac with Apple silicon offers ASTC, BC and ETC2, so the engine picks the formats that it picks on a phone with ASTC, apart from HDR textures. An HDR texture becomes BC6H on a GPU with BC formats, and on a phone without them a shared-exponent float format with four times the bytes on the GPU. A PC's GPU offers BC alone, so the engine picks BC7 there, with other bytes on the GPU. Either way, the upload times are your computer's.

So time the setup's work and the pipeline builds on a real phone as well ([Time a start on an Android phone](../guides/start-time.md#time-a-start-on-an-android-phone)).

### What bench start prints

For each profile, `bench start` prints the median of the runs that drew a first frame. For the engine's glTF demo under `phone-20`, with a budget file that allows 5 seconds to the first frame, it prints:

```text
/?demo=gltf-model under phone-20, a phone at 20 Mbit/s with its page thread 4x slower: 3 starts.
Median time of each mark from navigation, over 2 starts after the first:
  engine-start        296.9 ms
  core-ready          766.0 ms
  setup-start         928.4 ms
  decode-done        5911.6 ms
  setup-end          5921.7 ms
  pipelines-ready    6091.9 ms
  upload-done        6650.4 ms
  textures-resident  6650.4 ms
  first-frame        6669.5 ms
The first start, which can build its shaders cold: first frame at 6555.9 ms, 173.4 ms from the setup's end to its pipelines.
From the setup's end to the first frame: 747.8 ms. A phone takes many times longer to build pipelines than this computer, so time this step on a real one.
Pipelines of the first frame: 23 on the canvas and 23 in the stored list: 14 render and 9 compute, on webgpu at low.
Requests: 52, 11.8 MB over the network and 14.9 MB after decompression; 11.8 MB over the network before the first frame.
Protocols: http/1.1 52. Compression: br 42, none 9, gzip 1.

Budget start-budget.json:
PASS  maxMs.core-ready under phone-20: 766.0 ms, at most 1000.0 ms
FAIL  maxMs.first-frame under phone-20: 6669.5 ms, at most 5000.0 ms
PASS  maxPipelines under phone-20: 23 (23 on the canvas, 23 in the stored list), at most 40
PASS  maxFirstFrameBytes under phone-20: 11.8 MB, at most 15.0 MB

Saved every start's marks and requests in bench-start.json.
The page logged no errors or warnings.
```

- The marks are in the order of the last run that drew, and each time is the median from the page's navigation. The median leaves out the profile's first run when a later run drew, and the first run gets a line of its own ([Time a start fairly](#time-a-start-fairly)). A mark that no run reached says so.
- `From the setup's end to the first frame` is the median wait after your setup's last loading message. On a phone's first visit, this can be the longest wait of the start, and your computer cannot show it ([Pipelines on phones](../guides/start-time.md#pipelines-on-phones)).
- `Shaders of the whole start` counts the shader text that the page and its workers gave the browser until the run ended: the WebGL2 programs and their GLSL, or the WebGPU shader modules and their WGSL. On WebGL2, each program compiles on its own, and a phone takes about a quarter of a second for each lit one. A page with 10 custom materials prints `Shaders of the whole start: 44 WebGL2 programs from 2.0 MB of GLSL.`
- With `--url`, a last line compares the core's download with Brotli's best level, such as `The engine core came as 501 KB with br. Brotli at level 11 makes it 501 KB.` Above 5% more, it says how much more the host sends ([Send the files with Brotli](../getting-started/hosting.md#send-the-files-with-brotli)).
- The pipelines are the first frame's count, from the canvas's `data-null3d-pipelines-count`, beside the pipeline list that the engine stored in the page's `localStorage` for the next start, with its GPU path and preset. Both hold every pipeline that the GPU built up to and including the first frame that draws, so they are equal. When a run's two counts differ, `bench start` prints a `FAULT` line for it, since the engine counts them wrong. Report it to null3D.
- The requests count every request of the page and its workers. A request before the first frame ended no later than the `first-frame` mark.
- The protocols and the compression come from the last run that drew. They count each answer's HTTP protocol, such as `h2` or `http/1.1`, and its `Content-Encoding`, such as `br` or `none`. The plugin's preview serves HTTPS over HTTP/1.1 unless your Vite config sets the plugin's `http2: true` option ([During development](../getting-started/hosting.md#during-development)).

When a run fails, `bench start` says why after the figures of its profile, and exits with 1.

### The bench start JSON file

| Field | What it holds |
| --- | --- |
| `ok` | `true` when every run drew its first frame and every limit passed |
| `page`, `environment`, `browser` | As for `bench frames` |
| `profiles` | One entry for each profile: its `name`, the `profile` itself, its `network` limits, the `medians` of its runs, and the `runs`. The `medians` give how many `runs` they take, and `withoutFirst` is `true` when they leave out the first run |
| `core` | With `--url`: the core's `url`, the `encoding` that the host sent, its `transferBytes`, and the `bestBytes` that Brotli's best level gives |
| `budget` | With `--budget`: the `file`, `ok`, and the `checks`, each with its `profile`, `limit`, median `value`, `max` and `ok`. The `maxPipelines` check also gives both counts in `pipelines` |
| `error` | What stopped `bench start` before its runs, such as a production build that failed |
| `errors`, `warnings` | What the pages and the server logged, each entry once |

Each run holds these fields:

| Field | What it holds |
| --- | --- |
| `ok`, `error` | `true` when the engine drew its first frame, or why the start failed |
| `marks` | Each mark's time from the canvas, in milliseconds from the page's navigation, with one decimal |
| `order`, `missing` | The marks from the earliest, and the marks that the canvas did not hold when the run ended |
| `performanceMarks` | The same marks from the page's performance timeline, at full precision |
| `pipelines` | The first frame's pipeline count from the canvas |
| `pipelineLists` | Each pipeline list that the engine stored: its `key`, its `conditions` as the engine stores them, its length in `words`, and its `render` and `compute` pipelines |
| `listedPipelines`, `pipelinesAgree` | The stored list's pipelines, and `true` when they equal the canvas's count. `false` is a fault in the engine |
| `shaderText` | The shader text of the page and its workers: `glslBytes` and `programs` on WebGL2, `wgslBytes` and `modules` on WebGPU |
| `mayReuseShaders` | `true` for each run after the first under its profile, which can take its compiled shaders from your GPU driver's cache. `false` does not make a run cold: an earlier command or another tool can have left the same shaders in that cache |
| `navigation` | When the page's HTML arrived, and its `DOMContentLoaded` and `load` events ended |
| `device` | What the page saw: a coarse pointer, the screen, the pixel ratio, the processors, the memory, and the compressed texture families that the GPU offers in `textureCompression` |
| `workers` | The workers that the run attached to: how many took the CPU slowdown and the network limits, and why a worker refused one |
| `totals` | The bytes of every request, of the requests before the first frame, and of each file extension, with the counts of each protocol and compression |
| `requests` | Each request: its address, `thread` (`page` or `worker`), status, HTTP `protocol`, `encoding`, `contentRange`, whether it came from the cache, `transferBytes` over the network, `decodedBytes` after decompression, and its `startMs` and `endMs` from navigation |
| `wallMs` | The run's time on your computer's clock |

### Limits of a start

A budget file's `start` section limits what `bench start` measures. It sits beside the sections that [`assets audit`](#assets-audit) reads, and each command reads its own:

```json
{
  "start": {
    "maxMs": { "first-frame": 20000, "textures-resident": 60000 },
    "maxPipelines": 24,
    "maxFirstFrameBytes": 8000000,
    "profiles": {
      "desktop": { "maxMs": { "first-frame": 3000 } }
    }
  }
}
```

| Limit | Fails when |
| --- | --- |
| `maxMs` | A mark's median time from navigation is over its limit, in milliseconds. The keys are the marks' names, such as `first-frame` |
| `maxPipelines` | The larger of the median counts on the canvas and in the stored list is over the limit. It counts the pipelines that the page built, not an estimate from your model files |
| `maxFirstFrameBytes` | The median bytes over the network of the requests that ended before the first frame are over the limit. A request still running at the first frame does not count |

`profiles` sets limits for one profile. Its `maxMs` adds marks to the section's `maxMs` and replaces the same marks. Its other limits replace the section's. A limit takes the median of the runs that drew a first frame, so one slow run does not fail it. A mark that no run reached fails its limit.

### Time a start fairly

- Close other busy programs, as for `bench frames`. The CPU slowdown divides your computer's own speed, so compare runs on one computer.
- Take three runs or more. `bench start` leaves the first run of each profile out of its medians and prints it apart, because two things make it slower than the runs after it:
  - The preview compresses the build's files with Brotli as it answers, first at a fast quality. While no request waits, it compresses each answered file again at Brotli's best quality, as a host that compresses its files ahead of time does ([Hosting](../getting-started/hosting.md)). So the first run can download more bytes than the later ones.
  - Your computer's GPU driver keeps the shaders that it compiled in a cache of its own, outside the browser's profile. On a Mac it is the system's Metal cache for Chrome for Testing, which every run and every other tool that uses that browser shares. The first run of each profile compiles only the shaders that this cache lacks, and the later runs take them all from it.
- `bench start` does not empty the driver's cache, since other programs use it at the same time. Chrome's own switch, `--disable-gpu-shader-disk-cache`, does not reach it: with the shaders in the cache, the step from the setup's end to `pipelines-ready` took 158 to 166 ms with the switch and 159 to 162 ms without, in turns. So any earlier run of the same shaders on your computer, by `bench start` or another tool, makes a first run faster, and a `false` `mayReuseShaders` does not make a run cold. On the engine's glTF demo, the step from the setup's end to `pipelines-ready` took:

  | The cache at the first run | Profile | First run | Later runs |
  | --- | --- | --- | --- |
  | Emptied by hand, in two trials | `desktop` | 2,079 and 2,144 ms, first frames at 5.4 and 5.3 s | 151 to 238 ms, first frames at 0.44 to 0.75 s |
  | Not emptied, with other shaders in it | `desktop` | 566 ms | 173 and 150 ms |
  | Not emptied, with other shaders in it | `phone-20` | 1,562 ms | 159 and 173 ms |
  | With the same shaders from earlier runs | `desktop` | 157 ms | 171 and 175 ms |
  | With the same shaders from earlier runs | `phone-20` | 187 ms | 160 and 172 ms |

- A visitor's Chrome has compiled its own shaders before, and an emptied cache loses those too. So a first visit's step lies between the emptied cache's figure and the first run's. Read the first run's line, and its run in the JSON file, as a lower bound on a first visit's, beside the medians.
- A phone keeps compiled shaders between visits too: in Chrome's own cache and in its GPU driver's. Clearing the site's data does not clear them.
- A profile's figures describe a simulated phone. Time the same build on a real phone before you trust a limit ([A fast start](../guides/start-time.md#measure-a-start)).

## mcp

`mcp` starts a Model Context Protocol server for the project in the current folder, over stdio ([mcp.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/mcp.js)). An agent lists and changes the live scene's objects, captures a frame, and reads the frame figures, the errors and the render graph. It can also switch the quality preset or the GPU path.

The page needs a development build: a production build leaves the inspection channel out. The page must also start the engine as it loads. A held page and a replay page publish no inspection bridge, so the command cannot drive them.

```mermaid
flowchart LR
    agent["A coding agent"] --> mcp["bunx @null3d/cli mcp"]
    mcp --> server["Your project's own<br/>Vite dev server"]
    mcp --> browser["A headless browser,<br/>or your open Chrome"]
    browser --> page["Your page"]
    page --> bridge["window.__null3dInspector"]
    bridge --> worker["The sketch worker<br/>reads and changes the scene"]
```

By default the command starts the project's own Vite dev server and a headless Chrome, as `shot` does. With `--connect` it attaches to a Chrome that already runs with a debugging port. It then drives the tab that already shows the page, so the agent sees exactly what you see.

```sh
claude mcp add null3d -- bunx @null3d/cli mcp
claude mcp add null3d-session -- bunx @null3d/cli mcp --connect http://127.0.0.1:9222
```

For the second form, start Chrome with `--remote-debugging-port=9222` and open the page from your Vite dev server. Every development build publishes the inspection bridge, so the page needs no switch. `?inspect` only opens the in-page panel. The command drives the first tab whose path is the `--page` path.

When no tab has that path, it drives the first tab that publishes the bridge.

| Option | Effect | Without it |
| --- | --- | --- |
| `--page <path>` | The page to open, from the server's root. With `--connect`, the path of the tab to drive | `/` |
| `--gpu <tier>` | Opens the server's own page on `webgpu`, `compat` or `webgl2`. `--connect` ignores it | The engine picks the path |
| `--size <width>x<height>` | The headless browser's window in CSS pixels. `--connect` ignores it | `1280x720` |
| `--timeout <seconds>` | How long the page may take to publish the inspector | 60 |
| `--url <address>` | Uses a dev server that already runs, instead of starting one. The command still starts its own headless browser | The command starts the dev server |
| `--connect <address>` | Attaches to Chrome's debugging endpoint and drives the tab that shows the page. Give `--url` or `--connect`, not both | The command starts its own browser |

### Objects in a call

A call names an object by its name, or by its slot as `#<slot>`, such as `#12`. A whole number names a slot too. `#camera` names the active camera. When several objects share a name, the call takes one of them, so name another by its slot.

`list_objects` gives each object's slot.

`list_objects` takes two optional arguments. `filter` keeps the objects whose name or kind holds the text, and `limit` gives the most objects to return. A listing returns at most 50,000 objects. It also gives the count of objects that matched, and whether it left some out.

| Tool | What it does |
| --- | --- |
| `list_objects` | Names, slots, handles, kinds, static or dynamic, visibility, layers, parents and children, with a filter and a limit |
| `get_object` | Reads one object's transform, flags and material |
| `set_transform` | Changes a transform, visibility, the static or dynamic flag, or layers |
| `set_material` | Changes a mesh's material values |
| `capture` | Returns a PNG of the current frame |
| `stats` | Frame figures: frame rates, CPU and GPU time, draw calls, triangles, objects, uploads, memory, the path and the preset |
| `errors` | The newest 50 engine errors, and the console's errors and warnings |
| `render_graph` | The compiled render graph as DOT text |
| `set_quality` | Switches the preset, or changes quality settings |
| `set_gpu` | Switches the GPU path and reloads the page, your own tab too with `--connect` |

Live changes are for exploring. Write the final values into the sketch and its tests. [Debugging](../guides/debugging.md#the-mcp-server) shows the calls and the in-page inspector behind them.

## check-addon

`check-addon` runs the engine's checks for add-ons, called gates, on one add-on package ([check-addon.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/check-addon.js)). Run it before you release or publish an add-on. It prints one line for each gate, and exits with 1 when a gate fails. [Building an add-on](../guides/add-ons.md) gives the rules that the gates check.

```sh
bunx @null3d/cli check-addon                    # the add-on in the current folder
bunx @null3d/cli check-addon packages/my-addon
```

It checks the add-on in the folder that you name, or in the current folder without one.

| Gate | What it checks |
| --- | --- |
| package | the folder has a manifest with a name and an entry file |
| public API | the add-on's shipped code reaches the engine only through `@null3d/engine`, `@null3d/engine/version`, `@null3d/engine/stats` and the maths entry, `@null3d/engine/math` with its sub-paths; another package that it names loads on its own |
| interface | the entry declares the plugin interface range that it works with, or, for a `@null3d/...` package, pins the exact engine version |
| shaders | a build compiles the add-on's WGSL for WebGPU and WebGL2 |
| sizes | each file that the add-on loads after the start holds to its budget: its own code to the budget for code, and the compiled WGSL that the build inlined in it to the budget for shader builds. The gate warns, and does not fail, when a file goes over a budget |
| page | the page starts from another origin under the strict policy, threaded with the isolation headers and single-threaded without them |
| cost | the page's cost per frame, measured on each quality preset |
| allocation | the bytes per frame that the add-on's own code allocates, on each quality preset |

A file of the add-on's own code holds to 64 KiB as it is, 24 KiB after gzip and 18.5 KiB after Brotli. A built file of its compiled shaders holds to 8 MiB as it is. It holds to 1.5 MiB after gzip and 128 KiB after Brotli.

The shader and size gates build the add-on with the Vite and the null3D plugin that it installs. The page gates take the page of the first test in `null3d.json`, or the page that `--page` names. The page gates are skipped when there is no page.

| Option | Effect | Without it |
| --- | --- | --- |
| `--page <path>` | The page to open, from the project's root, such as `/demo.html` | The first test's page in `null3d.json` |
| `--skip-browser` | Runs no gate that opens a browser | The page gates run |
| `--skip-cost` | Leaves out the cost gate alone, for a machine whose load would show in the figures. The page and allocation gates still run | The cost gate runs |

Each page gate draws as `bench frames` does: with Chrome on the computer's GPU, or with Playwright's Chromium on SwiftShader when the CI variable is set. The cost gate measures the production build on each quality preset. Like `bench frames`, it waits for the first frame and the end of the preset check before it measures. It prints the GPU time per frame where the device times it, and the CPU time otherwise.

The allocation gate samples the heaps of the page's sketch and render workers. It names each function by the source file that the build's map gives it. It prints the bytes per frame that the add-on's own code allocated on each preset, and the page's own figure beside it. A source file counts as the add-on's own when the file is in its folder, or in its copy under `node_modules`.

The gate fails when it cannot measure the page, such as on a page that runs no engine worker. It also fails when the page ran none of the add-on's own code, because then it measured other code. It never fails on a figure. The gate holds at most 250,000 sampled objects for each worker in each sample, and samples a page that allocates faster less finely.

On the software GPU, the page's animation frames outrun the engine's drawn frames, so the figure there is lower than on a real GPU.

## lighting-report

`lighting-report` opens your project's page in a headless browser and reads the scene's lighting report after the scene settles ([lighting-report.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/lighting-report.js)). It starts the project's own Vite dev server in the current folder, so the page must start the engine as it loads, with no click. It fails the run for a fault that the engine's lighting check names.

```sh
bunx @null3d/cli lighting-report --check error --report lighting.json
```

The command judges three codes:

- W1446: a visible mesh that no light path reaches, so it draws black.
- W1443: a mesh whose light map reads a set of texture coordinates that the mesh lacks.
- W1447: a shadow-casting spot or point light that stands within 1 world unit of a large shadow receiver.

| Option | Effect | Without it |
| --- | --- | --- |
| `--page <path>` | The page to open, from the server's root | `/` |
| `--timeout <seconds>` | How long the page may take to settle and give its report | 60 |
| `--check <mode>` | `error`, `warn` or `off`: what a fault does, as the engine's `lightingCheck` option takes | `error` |
| `--allow <file.json>` | The meshes that are intentionally unlit, which W1446 does not fail | No mesh is allowed |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

With `--check error`, the run fails for a fault. The `warn` mode prints the faults and passes, and `off` judges nothing and prints no fault line. `--allow` holds `{ "meshes": [...] }`, and each name is a mesh name that the report gives. It suppresses W1446 alone. W1443 and W1447 stay faults, because a missing coordinate set and a shadow light too close to geometry are not a choice.

The report gives the environment, the reflection probes and the probe grid. It gives the visible meshes, the meshes with no light path, the materials, the warnings, the allowed warnings and the faults. The scene's [`lightingReport()`](../api/scene.md#the-lighting-report) call gives the same report inside the page. The `lightingCheck` option of `defineSketch` gives it there too.

## assets

The commands are in [assets.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets.js), with each step in [optimize.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/optimize.js), [env.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/env.js), [convert.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/convert.js), [pack-orm.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/pack-orm.js), [normal-from-bump.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/normal-from-bump.js), [impostor.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/impostor.js), [pad.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/pad.js), [audit.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/audit.js), [uv-audit.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/uv-audit.js), [texture-audit.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/texture-audit.js), [lightmap-report.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/lightmap-report.js), [lightmap-diff.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/lightmap-diff.js) and [budget.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/budget.js).

`assets optimize` makes glTF models smaller and faster to load and draw. It merges equal meshes, materials and textures into one copy. It stores each mesh's vertices as 8-bit and 16-bit integers, in the order that the GPU reads them fastest. It stores each animation clip at the rate of keys that the engine keeps, so the engine copies the keys at load.

It encodes each texture as a KTX2 file with every mip level.

Each model becomes one `.glb` file in the output folder, with its textures in a `textures` folder beside it. It prints a budget report for each model, which ends with the shader features and permutation bits the model needs.

The models of one run that read one picture share one texture file, even when their islands differ. The levels of detail of one model are the usual case. After the models, the report names each texture file that several models share ([Models that share a picture](../guides/assets-pipeline.md#models-that-share-a-picture)).

The report also gives the pipeline keys they make and each preset whose texture memory budget the model's textures pass. The shader list goes into the model too, so the engine downloads those shader files as it loads the model.

```sh
bunx @null3d/cli assets optimize models/ public/models/ --lod --max-texture-size 1024
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--lod` | Adds levels of detail to each mesh of 64 triangles or more, and stores each level's error. Sorts each large level into pieces that copies cull one by one. A mesh of cut-out leaf cards thins its cards with distance instead ([Leaf cards](../guides/assets-pipeline.md#leaf-cards)) | No levels |
| `--no-cards` | With `--lod`, keeps every mesh's leaf cards, and simplifies those meshes the usual way | Leaf cards thin |
| `--stages` | With `--lod` or `--clusters`, writes finer levels and cluster bands as separate files beside the model, so the page draws a coarse first picture | Levels and bands in the file |
| `--clusters` | Adds a tree of cluster patches to each large static mesh of 20,000 triangles or more, and gives that mesh the levels that `--lod` makes | No trees |
| `--simplify <share>` | Keeps this share of each mesh's triangles, above 0 and up to 1, as far as `--simplify-error` allows | 1: every triangle |
| `--simplify-error <share>` | The most that `--simplify` may move a mesh's surface, as a share of the mesh's size | 0.01 |
| `--max-texture-size <pixels>` | The largest side of a texture: a power of two up to 4096 | 2048 |
| `--texture-quality <size\|high>` | `high` encodes color and data maps in UASTC instead of ETC1S | `size` |
| `--texture-padding <texels>` | The ring of texels around each UV island that copies the island's edge. The rest of the space between islands is filled too, so distant surfaces show no dark seams. 0 leaves that space and every KTX2 input as they are. It pads only the models that this run writes | 8 |
| `--no-roughness-bake` | Leaves the roughness levels of metal-rough maps as plain averages, with no detail from the normal maps | The roughness levels of each metal-rough map whose material has a normal map take the normal map's detail, in UASTC |
| `--compression <none\|meshopt>` | `none` leaves the buffers uncompressed, without `EXT_meshopt_compression` | `meshopt` |
| `--no-blockers` | Gives no mesh a blocker for software occlusion culling | Blockers for meshes that enclose space |
| `--bvh <triangles>` | Stores the tree that raycasts walk for each mesh part of at least this many triangles, or for none with 0 | 20000 |
| `--jobs <count>` | The worker threads that encode textures | One per CPU core |
| `--check-light-uvs[=warn\|error]` | Measures the light map coordinates of each base mesh in the input and in the output. It reports triangles that collapse and corners that move. `=error` also fails the model, and the bare option warns | No check |
| `--light-uv-set <0\|1>` | The set of texture coordinates that `--check-light-uvs` measures | 1 |
| `--report <file.json>` | Also writes the budget report as a JSON file | No file |

`--clusters` gives no tree to a mesh that more than four copies in the file draw. The tool cannot see the copies that page code places in an instance batch, so such a mesh still gets a tree. An instance batch always draws whole levels, so its copies draw the levels that `--clusters` writes beside the tree. [Cluster levels](../guides/assets-pipeline.md#cluster-levels) has the detail.

The tool pads the images around the islands of the models that this run writes. A model that another tool wrote or copied keeps the space between its own islands, so run [`assets pad`](#assets-pad) on it. When a model in the output folder that this run did not write reads an image with the same pixels as one the run wrote, and black lies within reach of its islands on it, the tool warns. The warning names the model, the image, the models that share it and the `assets pad` command.

A KTX2 input whose space still holds black that a mip level would show is encoded again in its own format. A KTX2 input with no such texel keeps its bytes, since a second encode loses detail. Its padding mark never decides.

The tool cannot keep an extension that it does not understand, so it names each one that it drops, in the console and in the report. It keeps the extras of the scene, asset, nodes, meshes, materials, textures and images that the output holds. One texture serves every input texture entry that names one image, so the tool names any further entry whose extras have no home.

A mesh's glTF extras change two steps for that mesh alone. `"occluder": false` gives it no blocker. `"occluder": true` makes it block with its own triangles when no blocker fits. `"quantizePositions": false` keeps its positions as 32-bit floats.

Use it for a mesh that spreads small parts over a large space, such as a city's buildings merged by material. Integer steps would move their corners by centimeters.

It exits with 1 when a model fails, after it writes the others. A model that requires `KHR_meshopt_compression` fails: the tool reads it, but would write it back under the older `EXT_meshopt_compression` name. [The asset pipeline](../guides/assets-pipeline.md) says what each step does, and how the Vite plugin runs the same steps when a module imports a model with `?optimized`. [What assets optimize preserves](#what-assets-optimize-preserves) says what each step keeps.

`assets env` makes an environment map from an equirectangular HDR image, a Radiance (`.hdr`) or OpenEXR (`.exr`) file. The image holds scene-linear radiance. The output is one KTX2 file. It holds a cube map with a level for each roughness, filtered as the engine's materials reflect light.

It also holds nine spherical harmonics coefficients of the diffuse light.

```sh
bunx @null3d/cli assets env hdri/venice_sunset_2k.hdr public/env/venice.ktx2 --size 512
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--size <texels>` | The width of the cube map's largest faces: a power of 2 from 32 to 2048 | 256 |
| `--format <rgb9e5ufloat\|rgba16float>` | The texel format: 4 or 8 bytes per texel | `rgb9e5ufloat` |
| `--builtin room` | Writes the engine's built-in room instead of reading an image, and takes only the output file | An input file |

It exits with 1 when the input cannot be read. [The asset pipeline](../guides/assets-pipeline.md#environment-maps) says what the file holds.

`assets convert` turns a model of another format into a binary glTF file. It takes OBJ, FBX, STL and PLY files, and a `.gltf` file with its buffers and images. A Draco-compressed file gets meshopt compression instead. OBJ and FBX materials become glTF's metal-rough materials, with their textures in the file.

FBX skins, blend shapes and clips come along. Units become meters, and Y points up.

```sh
bunx @null3d/cli assets convert models/hero.fbx models/hero.glb
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--compression <none\|meshopt>` | `meshopt` stores vertices as integers and compresses the buffers; `none` leaves them as floats | `meshopt` for a Draco or meshopt input, else `none` |

It prints what the file holds. It adds a note for each part it left out, such as a camera or a texture file it did not find. It exits with 1 when the input cannot be read. [The asset pipeline](../guides/assets-pipeline.md#convert-other-formats) says how each format and material converts.

`assets pack-orm` packs occlusion, roughness and metalness maps into one texture, in the red, green and blue channels where glTF reads them. A `.ktx2` output is UASTC with every mip level; a `.png` output keeps the size of the largest map.

```sh
bunx @null3d/cli assets pack-orm textures/brick_orm.ktx2 --occlusion brick_ao.png --roughness brick_rough.png
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--occlusion <image>` | The occlusion map, read from its red channel | White |
| `--roughness <image>` | The roughness map | White |
| `--metalness <image>` | The metalness map | Black |
| `--max-texture-size <pixels>` | The largest side of a `.ktx2` texture: a power of two up to 4096 | 2048 |

`assets normal-from-bump` makes a normal map from a height map, such as a bump map.

```sh
bunx @null3d/cli assets normal-from-bump textures/stone_bump.png textures/stone_normal.ktx2 --scale 2
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--scale <number>` | The strength of the slopes, as the standard material's [`bumpScale`](../api/materials.md) | 1 |
| `--clamp` | The map does not tile, so the edge texels take no neighbors from the opposite edge | The map tiles |
| `--max-texture-size <pixels>` | The largest side of a `.ktx2` texture: a power of two up to 4096 | 2048 |

Both exit with 1 when an image cannot be read. [The asset pipeline](../guides/assets-pipeline.md#pack-occlusion-roughness-and-metalness) says what each makes.

`assets impostor` bakes a model's impostor atlases ahead of time, for the cards of [`@null3d/impostors`](../api/impostors.md). It draws every mesh of the model's scene from each cell of an octahedral grid. It uses the add-on's own bake, so the atlases match a bake in the sketch texel for texel.

```sh
bunx @null3d/cli assets impostor models/pine.glb --out public/trees --views 25 --texels 64
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--out <folder>` | The folder for the three files | The model's folder |
| `--views <count>` | The fewest views in the grid: the command takes the squarest grid that holds them | 25, a five by five grid |
| `--texels <count>` | The texels on each side of a cell | 64 |

It writes three files, named after the model. `pine-impostor.json` describes the bake: its grid, the card's size, its room, its depth, the middle of the model's bounds as its offset, and the roughness that the cards light with. The image `pine-impostor-color.png` holds the color atlas in sRGB. The image `pine-impostor-surface.png` holds the normals, the depth and the coverage.

Each image is upright: its top left cell is the grid's first cell. In the sketch, the add-on's `loadImpostorAtlas` loads the three files ([Impostors](../api/impostors.md#load-a-baked-atlas)).

The card stands where the model stands: on the model's origin, turned about its vertical axis, as a tree stands on its trunk's foot. So the model must reach above its origin, and the command exits with 1 for a model wholly below it. Each view centers on the vertical axis, halfway up to the model's top, and its picture holds the model from every side. A model whose origin lies at its middle, not at its foot, bakes a picture up to one and a half times as tall, with fewer texels on the model. Put the origin at the foot before the bake.

The bake reads each material's base color factor and texture, its alpha mode and cutoff, whether it draws both sides, and its roughness. A base color texture must be a PNG or JPEG image. So bake the source model, not a model that `assets optimize` wrote with KTX2 textures.

A material's roughness is its factor, times the mean of its metallic-roughness texture's green channel where that texture is a PNG or JPEG image. A metallic-roughness texture of another type leaves the factor alone.

The command draws triangle lists, strips and fans, and leaves out points and lines. It draws each copy of a node that `EXT_mesh_gpu_instancing` repeats. It leaves out a node that `KHR_node_visibility` hides, and the nodes below it, as the engine does. It reads a base color texture through its slot's `KHR_texture_transform`.

An atlas holds at most 4,096 texels on a side. It exits with 1 when the model cannot be read or baked. It reads a model that requires `KHR_meshopt_compression` as `assets pad` does, under the older `EXT_meshopt_compression` name.

### What assets optimize preserves

`assets optimize` stores a model's data in smaller forms. This list says what each form keeps:

- Every set of texture coordinates stays, with its number. A set whose values all lie from 0 to 1 takes 16-bit integers. Its steps are 1/65,535, a sixteenth of a texel on a 4,096 map. A set with a value outside that range keeps its 32-bit floats.
- A set also keeps its floats when 16-bit steps would collapse one of its triangles. A light map chart can be narrower than one step, such as the chart of a thin cable at a low texel density.
- A mesh and its levels of detail store each set in one form. The engine draws a level only when its vertices take the base mesh's forms.
- Without simplification, a mesh keeps its vertex and index counts. The tool still reorders its vertices for the GPU's vertex cache, so it rewrites the index arrays. A tool that maps coordinates across the step must match vertices by 3D position, never by index.
- Texture padding writes only the texels between UV islands. The texels inside each island keep their colors, up to the loss of the KTX2 encoding and the resize that `--max-texture-size` asks for.
- Material factors stay as the file gives them. Equal materials merge into one, which has the factors of each copy.
- A level of detail draws fewer triangles over the base mesh's vertices, with the base mesh's texture coordinates. A simplified triangle can join corners that lie on one line in the light map, so a level may hold collapsed light map triangles.
- An extension that the tool does not understand is dropped, and the report names it. The extras of the scene, asset, nodes, meshes, materials, textures and images that the output holds stay. A texture entry whose extras the output has no entry for is named in the report.

`--check-light-uvs` measures one set of each base mesh, before the steps and after them. It measures `TEXCOORD_1`, or `TEXCOORD_0` with `--light-uv-set 0`. A light map reads its coordinates as the file stores them, so the check applies no texture transform. For each mesh it gives these figures:

- The triangles whose coordinates have no area, in the input and in the output. The area test is the one that the [`lightMapUvCheck`](../api/assets.md) option of a load applies, to every mesh here. A triangle has no area when the cross product of two edges is at most 1e-5 of its longest edge, squared.
- The corners that moved more than one 16-bit step, 1/65,535, and the largest move.
- Whether the set is bit-identical to the input, within one step of it, or moved past it, and how the output stores it.

With `=warn` or the bare option, the command prints a warning for each mesh that gains collapsed triangles or moves a corner past one step. With `=error`, the model also fails. The value follows an equals sign, so a bare `--check-light-uvs` before the input file leaves the file name alone. The check leaves out levels of detail, and its report says so.

The output file is the same with the check or without it. The JSON report holds each mesh's figures under `lightUvs`.

```text
  light UVs (TEXCOORD_1) of 14 base meshes, 23,328 triangles: within one 16-bit step (1/65,535) of the input, stored as float in 12, 16-bit in 2; collapsed triangles 0 in the input, 0 in the output
    not checked: the lower levels of 8 meshes with levels of detail, whose simplified triangles may collapse light UVs
```

### assets pad

`assets pad` fills the space between the UV islands of a model's textures, as `assets optimize` does. It keeps every other byte of the model. Use it on a model that another tool made and compressed, whose geometry must stay as it is.

```sh
bunx @null3d/cli assets pad models/chair.glb public/models/chair.glb --report pad.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--texture-padding <texels>` | The ring of texels around each UV island that copies the island's edge. The rest of the space between islands is filled too | 8 |
| `--fail-black-share <share>` | Exits with 1 when an image keeps more than this share of the space between its islands as dark black that a fill would show beside an island, a share from 0 to 1 | No gate |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

The input is a `.glb` or `.gltf` file, or a folder of them. With a file, the output is a file of the same kind, or a folder for it. With a folder, the output is a folder, and each model keeps its place in it. The output may not be the input.

The command reads the triangles only to find the islands. Positions, normals, texture coordinates, indices, node names and vertex order stay bit for bit, with or without meshopt's compression. Extensions that the tool does not know stay too. The JSON keeps its text, number for number, except for the offsets, lengths and image addresses that change.

An island is the texels whose centers the triangles cover, and they keep their values. The rest of the image is the space between islands.

The fill copies outward every texel that a triangle touches, except two kinds of dark texel. The first is a dark texel whose center no triangle covers. The second is a dark texel at an island's edge beside a bright inside texel.

An edge texel has a corner that no triangle covers. An inside texel has its center and all four corners covered, so the fill keeps its value and a second fill makes the same choices.

A texel is dark when its red, green and blue are each at most the dark limit of its file's format:

| Image | Dark limit, in steps of 255 |
| --- | --- |
| PNG | 16 |
| JPEG | 24 |
| KTX2, ETC1S | 40 |
| KTX2, UASTC | 24 |

A lossy encode lifts black above 0, so the limit of a lossy format is its encode noise, which [assets texture-audit](#assets-texture-audit) uses too. Each limit is at most that noise.

The fill works in a fixed order. First, each dark texel of the first kind takes the colors that the island's covered texels give it. Then the space between islands fills from the island and those texels, while a dark texel of the second kind keeps its value. Each step reads only texels that the fill keeps, so `assets pad` changes no texel of its own output.

Quantized texture coordinates or an edge inside a texel mark such dark space past an island's edge. A thin bright stripe has no inside texel, so the first kind keeps the dark beside it out of the fill. A thin dark stripe has no bright inside texel, since all its texels lie on its edge. So the fill copies its color.

It writes an image again at its own size, and only when the fill changes its space between islands:

- A PNG stays a lossless PNG, with its color type, bit depth and transparency key. It keeps its ancillary chunks, such as text, gamma or a color profile. Its island texels keep their values. It is written again when the fill changes any texel between its islands.
- A JPEG stays a JPEG, at quality 95. The encode moves the island texels a little, and the report gives the mean and the largest change.
- A KTX2 file of Basis Universal data encodes again in its own format, ETC1S or UASTC, with its own color space and level count. It takes the padding mark, which records its ring.
- A later run decides by the pixels. It fills a KTX2 file again when the space still holds black that a mip level would show beside an island. Otherwise it keeps the bytes. The mark never blocks a repair.

A second encode of a JPEG or KTX2 file loses a little detail. Such a file is written again only when the fill would move a dark texel between its islands that a mip level would show beside an island, and that is not the islands' own dark. That is the black gate's figure. A bright texel of another color is a seam to [assets texture-audit](#assets-texture-audit), but a second encode moves it no closer to the island, so it does not trigger the encode. A file with no such dark texel keeps its bytes.

Every other image keeps its bytes. That covers an image that no triangle reads, and one that the fill barely changes. It also covers a WebP image, or another type that the tool cannot read. The report names each one and the reason.

A model whose images all keep their bytes is copied byte for byte.

The report has one line for each image. It gives the image's kind and size and the share of its texels between islands. It also gives the share of pure black texels before and after, over the whole image and over the space between islands. It then gives the share of near-black texels between islands, before and after.

Last, it gives the share of the space between islands that is dark black a fill would show beside an island. That is the figure that `--fail-black-share` gates. A filled image leaves no such texel. An image that the command keeps with such black fails the gate when the share passes the limit.

Pure black means red, green and blue all 0. Near black means each of them at most the format's dark limit. The JSON file holds the same figures for each image, and the limit that `--fail-black-share` set, or null.

The command copies the buffers and images that a `.gltf` or `.glb` file names, beside the output. An image file that several models of a folder name takes the islands of every model that reads it.

It has these limits:

- A palette PNG, or a PNG of fewer than 8 bits a sample, becomes an 8-bit PNG. The fill makes colors that the source's palette or depth cannot hold. Its transparency goes into an alpha channel, and it loses the chunks that depend on its layout, such as its transparency key and background color.
- In a PNG with a transparency key, the fill may give a texel between islands the key's color. That texel moves one step off it, so it stays opaque.
- An edge texel above the dark limit, such as 30 of 255 in a PNG, counts as island color. The fill copies it outward.
- A dark outline painted on an island's edge texels keeps its color, but the space beside it takes the color of the island's inside.
- A KTX2 file keeps its bytes when it holds some but not all of its mip levels. It also keeps them when its levels carry the roughness bake, or when its sides are not whole 4 x 4 blocks.
- The stage files that `assets optimize --stages` writes are not files that the model names, so copy them yourself.
- The command writes only inside the output. An image outside the input folder keeps its bytes, as an image file there or inside a buffer file there. A buffer or image file outside the input folder is not copied, and the report names it.
- The input folder is the folder that the command reads, or the model's own folder for a model file.

It exits with 1 when a model fails, or when an image passes the `--fail-black-share` limit, after it writes the others. [Padding between UV islands](../guides/assets-pipeline.md#padding-between-uv-islands) says how the fill works.

### assets audit

`assets audit` lists the images of a model or a folder of models, and checks them against a budget file. It writes nothing but its report.

```sh
bunx @null3d/cli assets audit public/models/ --budget texture-budget.json --report audit.json
bunx @null3d/cli assets audit public/models/room/room.glb --budget texture-budget.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--budget <file.json>` | Checks each model's images against the classes and limits of the file | The images are listed, and nothing is checked |
| `--fail-black-share <share>` | Exits with 1 when an image keeps more than this share of the space between its islands as dark black that a fill would show beside an island, a share from 0 to 1. A KTX2 image that carries `assets pad`'s padding mark fails at the lower of this limit and 1% | No gate, except the mark's |
| `--fail-dark-share <share>` | Exits with 1 when a base color map paints more than this share of its island texels dark, a share from 0 to 1 | The share is printed, and nothing fails |
| `--texture-padding <texels>` | The ring of texels around each island that a fill would copy the island's edge into, which sets the mip levels that the black figure counts | 8 |
| `--report <file.json>` | Also writes the report as a JSON file | No file |
| `--root <folder>` | The folder that paths start from, for the report and for the budget file's globs. It must hold the input | The budget file's folder, or with no budget file the input folder or a model file's own folder |

The input is a `.glb` or `.gltf` file, or a folder. In a folder, the command reads the models of every subfolder, and follows links. For each image it gives these facts:

- Its type, from its first bytes: PNG, JPEG, WebP, AVIF or KTX2.
- Its size from its header, and its bytes.
- Whether the model holds it, in a buffer or a data address, or names a file of its own.
- For a KTX2 file, its mip levels and its Basis Universal format, ETC1S or UASTC.
- The material slots that read it, and the light maps that a Needle file lists for its nodes in `NEEDLE_lightmaps`. An image that nothing reads is named.
- For a base color map, the share of its texels between UV islands, as `assets pad` measures it.
- For a base color map, the share of its texels that are pure black: red, green and blue 0, and alpha not 0.
- For each image that triangles read, the share of the space between its islands that is dark black that a fill would show beside an island. That is the rule of [assets texture-audit](#assets-texture-audit). The figure counts the black within the padding's reach that is not the islands' own color. It is a share of the space between islands.
- For a base color map, the share of its island texels whose brightest stored channel is below 90 of 255: shading that a bake painted into the map. A texel that every material hides does not count. That includes a texel below a mask's alpha cutoff, or at alpha 0 in a blend. Above 0.2 the line says that the surface darkens twice under a light map.

A KTX2 image that carries `assets pad`'s padding mark promises filled space between its islands. It fails by default when that space keeps more dark black than 1% of the space between islands. The mark promises a fill. `--fail-black-share` sets the limit for every image, marked or not. A marked image takes the lower of the two limits. `--fail-dark-share` gates the painted-in shading. By itself the note never fails a run, since a dark material such as tyre rubber also passes 0.2.

The black share decodes a PNG or JPEG image, and a KTX2 file through the engine's Basis Universal transcoder. It reads the first mip level, and divides by all its texels. The tool cannot decode a WebP or AVIF image, so it gives no black share for one, and says why.

A fully transparent texel never counts as black here. A cut-out map, such as a leaf card, holds such texels inside its UV islands by design. The black figures of `assets pad` count them, since mip levels blend their color into the visible texels beside them. So the two commands can give a cut-out map different shares.

In a folder, the command also lists the loose files that no model names. Those are each PNG, JPEG, WebP, AVIF or KTX2 image, and each light map in the engine's [baked-light format](../guides/baked-light-data.md). A light map's images are its light page and its direction page, at the sizes that its metadata gives. Each page must hold the bytes of its size, as the engine's reader checks.

The command finds a page as the engine does. It reads the page's name as an address from the metadata file's address, and the root folder stands for the site's root. An escape or a query in a name finds the file that the engine downloads. A name that starts at the site's root finds it too.

A name with an address of its own is another site's, whatever host it names. A page that another site serves is listed as not checked, with its address, and it does not fail the audit. An inline page, a `data:` address, is read from the metadata file, which counts its bytes once.

A metadata file up to one mebibyte is read whole. A larger one is read whole only when its first bytes look like a light map's metadata. An inline page can make the file as large as its page. A file that looks like one is listed as too large to read above 256 MiB, never skipped in silence.

After the models it totals each class and every model. Each stored image counts once: a file that several models name, or one image that several materials read. The totals give the image types, the KTX2 formats and the images inside the models. They count the stored images by the map role that reads them, such as `baseColor` or `clearcoat`.

The totals also give the images that nothing in their model reads. An image that only an extension's slot reads, such as a clearcoat map, counts as read. The totals name those images apart, since a tool that reads glTF's five own slots alone calls them unread. They count the images of loose files apart too.

A budget file is JSON. This one gives the tables 2,048 texels a side, and the room 1,024 with 512 for normal maps. The room's stone and floor materials take 2,048, and every other model takes 512.

The room's light map takes 4,096 for its light page and 2,048 for its direction page. The file allows KTX2 images only:

```json
{
  "rules": { "imageTypes": ["image/ktx2"], "embeddedImages": false, "maxBlackShare": 0.005 },
  "classes": [
    { "name": "table", "models": "**/tables/**", "maxSize": 2048 },
    {
      "name": "room",
      "models": ["**/room/**", "**/light/room-light.json"],
      "maxSize": { "default": 1024, "normal": 512, "lightMap": 4096, "lightMapDirection": 2048 },
      "materials": [{ "names": ["*stone*", "*floor*"], "maxSize": 2048 }],
      "maxImageBytes": 52428800
    },
    { "name": "prop", "models": "**", "maxSize": 512 }
  ],
  "exceptions": [
    { "rule": "maxBlackShare", "models": "**/room/**", "images": "granite_*", "reason": "the granite's black grains are painted" }
  ]
}
```

A model or a loose file takes the first class whose `models` globs match its path. Paths start from the budget file's folder, or from the `--root` folder. So a model given alone takes the same class as in a run over its folder. A file that no class takes is checked against `rules` alone.

In a glob, `*` matches inside a folder, and `?` matches one character. A `**/` matches no folder or any number of them, and a `**` at the end matches everything below. Path globs keep their letter case, as a web server's paths do.

`rules` sets the limits of every class, and a class may set its own in their place. These are the limits:

| Limit | Fails when |
| --- | --- |
| `maxSize` | The larger side of an image is over the limit. It takes a number, or an object of numbers by map role, with `default` for the other roles. The roles are the slot names without `Texture`, such as `baseColor`, `normal` and `metallicRoughness`. A light map's roles are `lightMap` and `lightMapDirection` |
| `maxImageBytes` | The class's stored images, with its loose files' images, take more bytes than the limit |
| `imageTypes` | An image's type is not in the list, from `image/png`, `image/jpeg`, `image/webp`, `image/avif` and `image/ktx2`. A light map's pages are raw texels, and this limit passes over them |
| `embeddedImages` | With `false`, a model holds an image instead of naming a file |
| `unreferencedImages` | With `false`, nothing in its model reads an image. A loose image passes |
| `maxBlackShare` | A base color map's pure black share is over the limit, a share from 0 to 1. A map that the tool cannot decode fails too |

A class's `materials` list sets `maxSize` or `maxBlackShare` for the materials whose names match its globs, in either letter case. For each map role, the first entry that matches the material and sets that role's limit gives it. An entry sets a role's limit by naming the role, or with a `default` or a single number. For the other roles, the class's limit holds.

An image that several slots read takes the largest limit of those slots. An image that nothing reads, and a loose image, take the class's `default` size.

Each exception waives one limit of an image for the models that its globs match. Its `images` globs match image names, and without them it waives every image of the models. It needs a `reason`, which the report prints. An exception cannot waive `maxImageBytes`: raise the class's limit instead.

The same file can hold the load limits that [`assets budget`](#assets-budget) checks. This command passes over them.

The report prints one line for each file and each image, with each failure under its image: models first, then loose files. It then prints each class's totals and how each limit fared. It ends with the rule of the black share. The JSON file holds the same records, with every failure and waived failure, for a script to read. It also names the limits: `failBlackShare` and `failDarkShare` hold what the options set, or null, and `markedBlackShare` holds the share above which a marked KTX2 image fails by default.

The command exits with 1 when a limit fails, an image passes the black or dark share gate, or a model, image or light map cannot be read. A mistake in the budget file names its key and what the key takes.

### assets uv-audit

`assets uv-audit` measures one set of a model's texture coordinates, mesh by mesh, as a light map reads them. It reads the coordinates as the file stores them, with no texture transform. It writes nothing but its report, unless `--repair` writes a model.

Give it one model, or every model that shares one page:

```sh
bunx @null3d/cli assets uv-audit models/venue.glb --strict
bunx @null3d/cli assets uv-audit models/hall.glb models/annex.glb --report uv-audit.json
bunx @null3d/cli assets uv-audit models/hall.glb --page --strict
```

Two or more models make one shared page. `--page` gives one model the same check. Without them, the command measures each model alone.

| Option | Effect | Without it |
| --- | --- | --- |
| `--set <0\|1>` | The set of texture coordinates to measure | 1, the set that a bake usually gives its light map |
| `--page` | Checks one model's meshes as one shared page, not each alone | Each model is measured alone |
| `--page-size <texels>` | The shipped radiance page's size on each side. It sets the texel bounds and the density, and the margin's scale | 2048 |
| `--direction-size <texels>` | The shipped direction page's size, when it differs from the radiance's | The radiance size |
| `--margin <texels>` | The least gap between charts, in texels at the coarser shipped size | 4 |
| `--max-pairs <n>` | The most pairs or triangle indices that the report lists for each mesh | 50 |
| `--repair` | Nudges one triangle of each overlapping pair, up to `--max-pairs` pairs for each mesh, and writes the repaired model. It needs `--out` and one model | No repair |
| `--out <file.glb>` | The repaired model's file | No file |
| `--strict` | Exits with 1 when a mesh fails, or when the page has a fault | Exits with 0 when the models read |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

For each mesh with the set, the report gives these facts:

- The set's bounds: the least and greatest u and v of its triangles' corners.
- The triangles with a corner outside 0 to 1, and their indices. Set 1 fails for them under `--strict`, because a light map does not repeat. Set 0 may repeat a texture.
- The triangles without area, and their indices. The test is the engine's light map check, as [What assets optimize preserves](#what-assets-optimize-preserves) gives it.
- The overlapping pairs, worst first. Each pair gives its two triangle indices, the area it shares in texels at `--page-size`, and the shared part's texel bounds.
- The share of corners that lie inside another triangle of the mesh.
- The area that the triangles cover, as a share of the unit square, and the texels that each triangle takes at `--page-size`.

The meshes with the largest share of faulty triangles come first. The report names the meshes without the set. It reads triangle lists, strips and fans, and leaves out points and lines. It also leaves out a triangle that names one vertex twice, since such a triangle draws nothing.

A hidden face is measured too, because it still holds its chart's texels.

The pair search marks a triangle when a corner or the middle of another lies inside it, or when two edges cross. A marked pair counts when the area it shares is above 1e-12 of the unit square. Long slivers that cross near their ends overlap too, though no corner and no middle lies inside the other.

A crossing pair whose shared sliver is thinner than the inside margin, about one step of a 16-bit set, is not found. Give such charts a wider gutter. Two overlapping triangles take their light from the same texels.

Every model also gets this check:

- A mesh that two nodes draw at one place. Such copies collide by construction.

A shared page adds these checks:

- A pair of triangles in different meshes or models that share atlas area. The report gives each pair's model, mesh and triangle indices, its shared texels and its texel bounds.
- A UV corner that two triangles share at different 3D places is a weld. A seam joined two surfaces onto one point, so one face samples the other's light. An overlap is never listed as a weld.
- The least gap between charts, in texels at the shipped page size. A gap below `--margin` fails under `--strict`, unless the pair is two legitimate neighbours. A pair that shares atlas area is an overlap, which the overlap check reports. Every other pair below `--margin`, including one at a zero gap, is a margin violation.

A neighbour is recognised by 3D position, not by UV index. Two triangles of one model are legitimate neighbours when they share a 3D edge, even across meshes of one model. A zero-area touch at one 3D place is legitimate too.

A single shared vertex does not make a pair that shares atlas area legitimate; that pair is an overlap. Triangles of different models are never compared, because their stored positions are in different frames.

The margin is judged at the coarser of the radiance and direction sizes. A gap of 4 texels at 2048 is 2 texels at 1024. So `--direction-size 1024` judges the same chart gap at half the texels. Without it, the radiance size is the only size.

A very crowded page may stop the pair search before it tests every pair. The report then says that it left pairs uncounted, and its pair count is a lower bound.

A crowded page may also stop the margin search. The report then says that it left some pairs untested.

`--repair` moves one triangle of each overlapping pair by the least axis-aligned move that clears the other triangle by `--margin` at `--page-size`. It handles at most `--max-pairs` pairs for each mesh, the same cap as the report's list. It leaves a triangle alone when another triangle shares its vertices, because the move would move the neighbour too. The report counts the triangles that it left, and gives the remaining overlaps.

The detection report is made before the repair, so a move never hides a fault from it. The exit code judges the detection pass, so under `--strict` a repaired overlap still exits with 1.

The command reads what `assets optimize` writes: `EXT_meshopt_compression` buffers, and 16-bit normalized integers as fractions from 0 to 1. Integers that are not normalized read as whole numbers, so their triangles lie outside 0 to 1. A light map reads them the same way, since it takes no texture transform.

The test of area reads the integers as the file stores them, as the engine's check does. So a triangle on the edge of the test gets the engine's answer.

The JSON report puts the page's cross pairs, stacked copies, welds and gap figures under `page`. Its `modelCount` gives the models that the page holds. A report of one model also holds `model`, `meshes`, `missing` and `totals`. A report of several models holds `models`, with one entry for each.

The command exits with 1 when a model cannot be read, and under `--strict` when a mesh or the page fails. It reads a file that requires `KHR_meshopt_compression` as `assets pad` does, under the older `EXT_meshopt_compression` name, whose data and fields it shares.

### assets texture-audit

`assets texture-audit` finds the UV islands of each texture of a model, as `assets pad` finds them, and measures the space between them. No triangle samples that space, but filtering and mip levels blend it into the islands' edges. So a color there that differs from an island's, such as black, shows as a seam on the island.

The command names the islands at risk before a frame shows the seam. It writes nothing but its report.

```sh
bunx @null3d/cli assets texture-audit public/models/chair.glb
bunx @null3d/cli assets texture-audit models/chair.glb --texture-padding 16 --report texture-audit.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--texture-padding <texels>` | The ring of texels around each island that the fill would copy the island's edge into, as in `assets optimize` and `assets pad`. It sets the mip levels that the audit checks | 8 |
| `--fail-dark-share <share>` | Exits with 1 when a base color map paints more than this share of its island texels dark, a share from 0 to 1 | The share is printed, and nothing fails |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

For each texture, the report gives these facts:

- Its kind, type, size and mip levels.
- The material slots that read it, each with its set of texture coordinates, and whether a texture transform moves the set.
- The share of its texels between islands, and the share of those that are pure black and near black, as [assets pad](#assets-pad) counts them.
- The share of the texture that the islands' colors cover now, and after the padding's fill. They cover the island texels, and the texels of the padding's ring that are not stray, as below. The difference is what `--texture-padding` would add.
- The islands at risk of seams, the earliest mip level first. Each line gives the island's texels, its bounds in u and v, its nearest stray texel of another color and its nearest other island.
- The three closest pairs of islands, with the texels between them.
- For a texture that a material reads as its base color, the share of its island texels whose brightest stored channel is below 90 of 255. That is shading that a bake painted into the map. It darkens the surface twice under a light map. A texel that the material hides does not count: below a mask's alpha cutoff, or at alpha 0 in a blend. Above 0.2 the line says that shading may be painted into the map.

The report of `assets pad` gives the same shares of the space between islands, as `gutter`, `gutterBlack.before` and `gutterNearBlack.before`.

Take an image that `assets optimize` padded with a ring of 1 or 2. Past that ring it holds averages of farther islands. Mip levels 2 and 3 blend those averages in. So the audit at the default ring names the islands beside them.

Those texels are bright, so `assets pad` keeps the image: a second encode would move that color no closer. It writes an image only when dark texels lie within reach, as in one the optimizer left with no ring. At the image's own ring, such as `--texture-padding 2`, the audit names none.

The JSON file holds the same figures, with a record for each island. That record gives the island's texels, its bounds in texels, and the meshes whose triangles draw it. It also gives its nearest other island and the texels between them. Last, it gives its nearest stray texel of another color within the audit's reach, with the first mip level that reads it. The report also names the limit that `--fail-dark-share` set, or null.

This is the report of a chair whose atlas packs its islands close, with pure black between them. The leg's author painted its color 15 texels out by hand:

```text
models/chair.glb: 1 texture, 3 islands at risk of seams, with --texture-padding 8
  atlas (color map, PNG, 64 x 64, 7 mip levels; chair baseColorTexture, set 0): 4 islands; 40.723% of its texels between islands, 52.698% of them pure black and 52.698% near black; 72.510% covered by the islands' colors, 91.113% after --texture-padding 8; 3 islands at risk through mip level 3
    island 1 of seat (chair-seat): 900 texels; u 0 to 0.4688, v 0 to 0.4688; other color 1 texel away, from mip level 0; island 2 2 texels apart
    island 2 of back (chair-back): 960 texels; u 0.5 to 1, v 0 to 0.4688; other color 1 texel away, from mip level 0; island 1 2 texels apart
    island 3 of arm (chair-arm): 400 texels; u 0 to 0.3125, v 0.625 to 0.9375; other color 1 texel away, from mip level 0; island 1 10 texels apart
    closest islands: 1 and 2, 2 texels apart; 3 and 1, 10 texels apart; 4 and 2, 16 texels apart
```

An island is a run of texels whose centers the triangles cover, joined by sides or corners. These are the texels that `assets pad` leaves as they are. Two charts whose texels touch make one island, since no texel lies between them.

A texture takes the islands of every material slot that reads it. Each slot reads through its own set of texture coordinates and its own texture transform. A transform that names a set reads that set. A model's meshes name the islands that their triangles draw.

Distances count texels as mip levels do. A distance is the larger of the steps across and down, so the texel beside an island on a diagonal lies one texel away. Two islands lie the distance less one texels apart. On an axis whose sampler repeats the texture, which is glTF's default, distances cross the border, as the GPU's samples do.

#### Stray texels

A mip level averages squares of texels, so the audit judges each texel between islands by the square that holds it. That is its square at the first mip level whose samples of an island can read it. In a JPEG or KTX2 image the square is at least 4 x 4 texels, the blocks that the codec encodes. The encode moves single texels much more than it moves the mean of such a block.

A texel is stray when two things hold:

- The padding's fill would move the mean color of its square by more than the encode noise.
- That mean lies outside the colors of the island texels that the level can blend with it, widened by the encode noise. Those island texels lie in the squares of the next level around it. The audit checks each channel, and the sum of the red, green and blue too. It widens that sum by three times the noise, since the noise moves each of the three channels.

The fill's own output passes, since a second fill does not move it. A gutter that another tool padded by copying the islands' edges passes too, since its squares hold the islands' own colors. Black beside a dark island is not stray: the island's own colors include it.

A blend of the islands' colors is never darker than the darkest of them, or brighter than the brightest. So black or white between islands of pure red, green and blue is stray, though each of its channels lies within theirs.

| Image | Encode noise, in steps of 255 |
| --- | --- |
| PNG | 32 |
| JPEG | 24 |
| KTX2, ETC1S | 40 |
| KTX2, UASTC | 24 |
| KTX2, UASTC, a normal map | 64 |

Each figure is one step of 8 above the least noise at which no correctly padded sample texture has an island at risk. A PNG keeps its texels, but a fill can average differently. The pad fills an image that color and data slots share once, in linear light. The audit fills the copy that the data slots read as data.

A normal map's UASTC figure is 64. The audit compares a decoded page with a fresh fill, and the fill renormalizes a normal map's gutter, which moves the recomputed block means further than a color map's. The encoder itself moves ToyCar's normal-map block means by at most 6 steps; the rest is the fill. The other formats keep their figure for every kind.

A texel counts whatever its alpha, so fully transparent black counts too. Colors in glTF are not premultiplied, so filtering blends its color into the island beside it.

#### The mip levels that the audit checks

An island is at risk when its nearest stray texel lies within the reach of the levels that the audit checks. The stray texel's square must also differ from the island's color by more than the noise.

A texel of mip level L averages a square of 2^L texels a side. A triangle's samples reach up to the next texel center past its island's edge. At each level, bilinear filtering blends the square that holds a sample with the next square. So the samples of level L read up to 1.5 × 2^L texels from an island, rounded down.

Each level halves the padding's ring, so the audit checks the levels at which the ring is still one texel wide:

| `--texture-padding` | Levels checked | Reach in texels |
| --- | --- | --- |
| 1 | 0 | 1 |
| 2 or 3 | 0 to 1 | 3 |
| 4 to 7 | 0 to 2 | 6 |
| 8 to 15 | 0 to 3 | 12 |
| 16 to 31 | 0 to 4 | 24 |

A KTX2 file with fewer levels has fewer to check. The engine makes every level of a PNG or JPEG. The reach holds wherever an island's squares fall. So the audit may name an island whose own samples miss the stray square, and padding fixes such an island too.

The audit does not check two cases:

- A stray texel past the reach. The smaller levels still blend it in, but there the padding's ring is less than a texel wide anyway. The report gives no distance for it.
- Anisotropic filtering, which reads farther along a slanted surface. At 16x, the samples of level 3 can read up to 76 texels along the slant.

The command reads PNG and JPEG images, and KTX2 files of Basis Universal data through the engine's transcoder, in ETC1S or UASTC. For a KTX2 file it reads the top level, and the level count from the header. For a WebP image, or another type that it cannot decode, it gives only the islands and their distances. It reads the size from the image's header, and names the texture as not read.

The command exits with 1 when an island is at risk, when a base color map passes the `--fail-dark-share` limit, or when it cannot read the pixels of a texture that triangles read. It also exits with 1 when the model cannot be read. It reads a file that requires `KHR_meshopt_compression` as `assets pad` does, under the older `EXT_meshopt_compression` name.

### assets lightmap

`assets lightmap` holds the commands that make a baked light map. The `encode` command turns a scene-linear radiance OpenEXR, and an optional direction, into a version 2 light map. The `direction` command traces each texel's main light direction from a model's light map coordinates and its lights. [Baked light data](../guides/baked-light-data.md) gives the rules, the Cycles settings and the brightness rule.

```bash
bunx @null3d/cli assets lightmap direction public/models/hall.glb public/light/hall-direction.json --size 1024
bunx @null3d/cli assets lightmap encode bake/hall.exr public/light/hall.json --gltf public/models/hall.glb --direction public/light/hall-direction.json
```

The `encode` command reads a 32-bit EXR whose values are scene-linear radiance. It takes those values as linear light directly, so a display-encoded file, such as an sRGB save, encodes every texel too dark.

The command normalises the atlas once: it maps the chosen percentile of each texel's brightest channel to the target. The file's `scale` gives the EXR's value back. Every covered texel keeps at least the light of sRGB byte 8, above the engine's near-black line. The `--min-radiance` floor raises that least light when the floor is higher.
The scale is bounded by the atlas's peak, so a caustic tail sets it. A physical map with a caustic tail gives an explicit `--scale` from the body of the map, so the typical light keeps the byte range and the caustic clips.
The mask takes every visible primitive that carries the chosen set. `--include <node>` restricts it to the named scene nodes, and a name that matches no drawn node is refused. It takes `--gltf`, not `--page-mask`.

The scale is bounded by the atlas's peak, not by the floor. A floor below the peak therefore keeps the page's variation.

When the mapping would leave the peak above 1, the peak sets the scale, and the percentile maps below the target. The command then says that the peak set the scale. When the percentile drove the scale, it prints the target mapping.

An atlas with no lit texel takes the floor as its scale, so its file decodes to the floor. A floor at or above the atlas's brightest covered value fails the command, because it would flatten every texel. The message names the floor and the brightest value.

| Option | Effect | Without it |
| --- | --- | --- |
| `--gltf <model>` | The model whose light map coordinates mask the atlas | Required, unless a `--page-mask` names the charts |
| `--page-mask <model>` | A model whose charts mask a shared page. Give it once for each model. It replaces `--gltf` as the mask, and `--gltf` may be left out | `--gltf` gives the mask |
| `--include <node>` | Only the named scene nodes contribute to the chart mask. Give it once for each node. It takes `--gltf`, not `--page-mask` | Every visible primitive with the set |
| `--min-radiance <linear>` | The least light that a covered texel decodes to, in linear light after the file's `scale`, above 0. A floor at or above the atlas's brightest covered value fails the command | 0, which leaves the near-black floor |
| `--require-unique-uvs` | Refuses a page whose charts overlap or have no area, before quantization, and lists the overlapping pairs | No check |
| `--direction <file>` | A direction EXR, or the metadata file that `assets lightmap direction` wrote | No direction |
| `--direction-axis <frame>` | `y-up` or `z-up`: the frame that a direction EXR's axes use | Required with an EXR |
| `--uv <0\|1>` | The set of coordinates that the bake placed the map on | 1 |
| `--encoding <rgb8\|rgba16float>` | The radiance payload's format | `rgb8` |
| `--percentile <0-100>` and `--target <0-1>` | The atlas normalisation | 99.9 and 0.9 |
| `--scale <value>` | The factor that a decoded value multiplies by to give the EXR's value, in place of the percentile normalisation | The percentile sets the scale |
| `--radiance-file <name>` and `--direction-file <name>` | The payload names that the metadata records | Names from the output file |

The metadata records the file's effective floor as `minRadiance`, in linear light after the file's `scale`, which is the unit that `lightMapMinRadiance` takes. The light-map report prints it as the recorded floor.

The command writes the payload names beside the metadata and records each source file's SHA-256 under extras. A page mask is recorded as `extras.sources.pageMask`, with each file and hash. A `--page-mask` given twice is one chart owner, not two.

A page mask includes hidden faces. A hidden face still holds its chart's texels, and a bake wrote them. Leaving it out would mask the face's share of the page, and a visible face could sample another surface's light.

The `--require-unique-uvs` check judges chart owners. A primitive with the set counts once, however many GPU instances draw it. A mesh that no node draws, a point or line primitive, and a stitched join whose triangle names one vertex twice are left out. A primitive without the set is an occluder, and the check leaves it out.

`assets lightmap direction` reads the model's `KHR_lights_punctual` lights, or a light list with `--lights`, and writes a metadata file and a direction payload. It reads no EXR. The direction payload holds three signed bytes for each texel.
A light list is in the model's glTF y-up frame unless `--lights-axis z-up` names another, and `--no-range-cut` treats each light as unbounded, matching a bake that ignored ranges. The engine accepts a median turn of at most 1 degree and a 99th percentile of at most 5 degrees between a bake's direction and the tool's.

The direction tracer casts a shadow with every drawn triangle. It leaves out a hidden face, so a hidden wall does not block the light. The encoder's mask keeps that face, because its chart holds texels that a bake wrote.

### assets lightmap-report

`assets lightmap-report` reads a light map as `assets.loadLightMap` reads it, and prints the load's figures. With models, it samples the map where each node of each model reads it, as the GPU does. It writes nothing but its report.

```sh
bunx @null3d/cli assets lightmap-report --map public/light/hall.json
bunx @null3d/cli assets lightmap-report --map public/light/hall.json --mesh public/models/hall.glb --report lightmap.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--map <map.json>` | The light map's metadata file | Required |
| `--map-index <n>` | The index of `--map` among the light maps that the models' Needle data names | 0 |
| `--mesh <model>` | A `.glb` or `.gltf` model that the map lights. Give it once for each model | The map's figures alone |
| `--uv <0\|1>` | The set of texture coordinates that the load's `uvSet` names | 1 |
| `--threshold <share>` | The largest share of a node's samples, from 0 to 1, that may be exactly zero, near-black or below -0.5 | 0.001 |
| `--min-radiance <linear>` | The near-black line, in linear light after the file's `scale`: a finite number of 0 or more. Give the venue's calibrated line to count the texels that its exposure draws black | Midway between the decodes of sRGB bytes 7 and 8, about 0.0023 |
| `--padding <texels>` | The load's `padding` | 8 |
| `--scale <u,v>` and `--offset <u,v>` | Place the coordinates of the nodes without a Needle placement, as `lightMapRepeat` and `lightMapOffset` do | 1,1 and 0,0 |
| `--placement <file.json>` | A JSON file of world placements, keyed by node, mesh or model path, with a default | Every mesh keeps the frame that the bake used |
| `--position <x,y,z>` | The world position of every mesh, when the models are placed by hand | 0,0,0 |
| `--quaternion <x,y,z,w>` | The world rotation of every mesh, with `--position` | No rotation |
| `--fail-near-black <share>` | Exits with 1 when a model's share of near-black samples is above this | No gate |
| `--fail-below-surface <share>` | Exits with 1 when a model's share of stored directions below the surface is above this | No gate |
| `--root <folder>` | The folder that stands for the site's root. It must hold the map | A page named from the site's root fails. Any other name is read from the map's folder |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

The `--placement` option rotates each mesh's normals into the frame that the sketch places it in. A model that a page turns is then judged as it draws.

The file is JSON with optional `nodes`, `meshes` and `models` groups and a `default`. Each entry holds a `quaternion` of four, x, y, z then w, and an optional `position` of three numbers. A mesh takes its node's entry first, then its mesh's, then its model's path or file name, then the default.

The `--position` and `--quaternion` options give one placement to every mesh. A placement's position is recorded but changes no normal, because a translation leaves the stored world direction alone. A quaternion of zero length, or one whose length overflows, is refused.

For the map, the report gives these figures:

- The radiance texels that are exactly zero, those that are near-black, and those at or below the byte-8 floor, in the files and after the load's padding. A texel is near-black when its largest channel, in linear light after the file's `scale`, is below the line. On the line is not near-black.
- The radiance texels with a channel that is not finite, such as a NaN or an infinity. Only a half-float payload holds one, and the command fails the map for it.
- The holes of W1440: zero texels that lit texels enclose after the padding.
- The direction's faults, W1441 and W1442.
- The floor that the metadata records as `minRadiance`, in linear light after its `scale`, when the file gives one.
- The GPU bytes, the engine memory and the most JavaScript heap that the load takes.

A texel is at or below the byte-8 floor when its largest channel, decoded from the stored code at scale 1, is at or below the light of sRGB byte 8. That light is about 0.0024 linear, and it is the file's dimmest step that the encoder writes as light. The map's `scale` multiplies both values, so the share is of the stored step. A dim exposure can draw that step black, so a map can pass the near-black line and still draw black patches. The byte-8 share names those texels apart. `--min-radiance` with the venue's calibrated line counts them as near-black.

`lightMapMinRadiance` on the material lifts each channel below the floor to it, in the same decoded units. The share counts a texel by its largest channel.

A floor at the line therefore lifts every counted texel. A texel with one dark channel is lifted too, though the share does not count it. [The least light a map draws](../guides/baked-light-data.md#the-least-light-a-map-draws) gives the order it applies in.

The report lists at most 20 holes, worst first, in print and in the JSON file alike. The holes that a node's samples touch come first, then the largest. It counts the holes that it leaves out, and the JSON file's `cut` says whether it left any out.

The command finds each page as the loader does, from the metadata's address. A page named from the site's root, such as `/light/page.bin`, lands where the root is, so without `--root` it fails, and the message names `--root`. Any other name, one that climbs above the map's folder too, is read from the map's folder on disk. A page's address stops at the site's root, so with `--root` a climb above it stops there too.

Without `--root`, a name that climbs above the site's root cannot be detected. A name with an address of its own is another site's, whatever host it names, such as `https://cdn.example/page.bin`, `//cdn.example/page.bin` or `https:page.bin`. Those cannot be read, so the map fails. An inline page, a `data:` address, is read from its name as a download reads it.

For each model and each of its nodes, the report gives these figures:

- The share of samples that are exactly zero, and the share that are near-black.
- The least direction length over the near-black samples, as a share of a unit vector. The shader leans a direction shorter than a quarter toward the normal.
- The share of samples whose stored direction, made unit length, has a negative cosine with the mesh's normal, and the share below -0.5. It also counts the samples that the shader's guard turns. The guard mirrors every direction below the surface, so the count of judged samples still below it is 0 by construction.
- The `weight` figure, which is the shader's weight with the mesh's own normal: 1 without a normal map. The `weightMin` value is 0, the least weight a normal map can reach. The `weightMax` value is the greatest weight a normal map can reach, 2 / (1 + n.u), where u is the guarded direction. A model whose `weightMax` stays at 1 shows the bake's light but no relief.
- The samples outside 0 to 1, which read the map's edge.
- The meshes without the set that `--uv` names, as W1443 names them.
- The holes that the node's samples touch. A texel touches a sample when the filter gives it a weight above zero.

For each model, the report gives the near-black share over all its samples and the below-surface share over its judged samples. The `--fail-near-black` and `--fail-below-surface` options turn a share above their value into a failure for that model. The report prints the verdict of each model that fails, and the command exits with 1 when any model fails.

The samples are the centers of the map's texels inside each triangle, and each triangle's centroid. A center on an edge that two triangles share counts once. The radiance is filtered at level 0 after the padding, and the direction is read at the level that the load makes. So the shares count texels of the map, not area on the screen.

The command reads a model that requires `KHR_meshopt_compression` as `assets pad` does, under the older `EXT_meshopt_compression` name.

The direction is in world space. The cosines therefore assume that the sketch places each model as the bake did. A node's placement comes from its `NEEDLE_components` renderer, as the engine reads it, and the report names it. A world placement comes from `--placement`, or from `--position` and `--quaternion`, and rotates the mesh's normals before the cosines.

The option `--map-index` names the index of the map that it measures.

The report leaves out a node that names another light map index. It lists such nodes by index, with a count. A node whose index draws no map is left out too, as -1, 1.5 or "0" is. The options `--scale` and `--offset` place only the nodes whose Needle data names no index.

The command exits with 1 in these cases:

- The engine refuses the map, a page cannot be read, or the radiance holds a texel with a channel that is not finite.
- The direction has a W1441 or W1442 fault, which `directionCheck: 'error'` refuses.
- A model cannot be read.
- No node of the models reads `--map`, while some name a light map index. The message names the indexes that they name.
- A node's mesh lacks the set that `--uv` names (W1443). The node draws the wrong light, and the scene's strict lighting check refuses it. Pass `--uv 0` for a map on the first set.
- A node's share of exact-zero, near-black or below -0.5 samples is more than `--threshold`. A share equal to it passes.
- A model's near-black share is more than `--fail-near-black`, or its below-surface share is more than `--fail-below-surface`. A share equal to the value passes.

W1440 and W1444 are warnings, which leave the exit code at 0. The command raises no W1445: it prints the map's memory, and `assets budget` judges it against the page's. It raises no W1446 either, since that needs the scene's lights. The page's lighting check raises it.

### assets lightmap-diff

`assets lightmap-diff` compares two light maps, each read as `assets.loadLightMap` reads it, so a re-bake can be reviewed without a renderer. It names a page that got darker or lighter before the page reaches a frame. It writes nothing but its report.

```sh
bunx @null3d/cli assets lightmap-diff public/light/hall-old.json public/light/hall.json
bunx @null3d/cli assets lightmap-diff old/hall.json public/light/hall.json --threshold 4 --angle 10 --report diff.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--threshold <steps>` | The steps of the sRGB curve that a radiance channel must pass to count as changed: a finite number of 0 or more | 0.5 steps |
| `--angle <degrees>` | The turn that a direction must pass to count as changed | 5 degrees |
| `--min-radiance <linear>` | The near-black line of each map's share, in linear light after the file's `scale` | Midway between the decodes of sRGB bytes 7 and 8, about 0.0023 |
| `--padding <texels>` | The load's `padding` | 8 |
| `--root <folder>` | The folder that stands for the site's root. It must hold both maps | A page named from the site's root fails. Any other name is read from its map's folder |
| `--report <file.json>` | Also writes the report as a JSON file | No file |

For each map, the report gives the sizes, the encoding, the scale and the bytes of each payload. It also gives the shares of radiance texels that are exactly zero and near-black, and the texels with a channel that is not finite. The direction's length range is a share of a unit vector, without the zero-length texels.

The radiance compares as the engine draws it, on the old map's grid. Each map's light is its level after the load's padding, in linear light times its file's `scale`. So two encodings and two scales compare. The texels that a lit texel of either file overlaps compare, and a texel that both files leave black is gutter.

When the new map has another size, the command reads it at the old map's texel centers through the bilinear filter. The report says so. The read takes the level after the padding, so the gutter's black does not darken a lit edge.

A small hole that the padding fills reads as its fill, as it draws. The report's line says so, and each map's zero share and W1440 count still show the hole.

A radiance texel changed when one of its channels moved by more than `--threshold` steps of the sRGB curve. Each channel is first decoded to linear light and multiplied by its file's `scale`.

The steps are steps of the curve at the larger of the two maps' scales. One byte of the coarser map is one step at every scale. The curve goes on above 1 for a half-float or a scaled map. A texel with a channel that is not finite does not compare, and the report gives each map's count.

Steps read alike near black and in the light, where linear light does not. A texel that goes from byte 6 to 0 moves by about 0.002 in linear light, and by six steps. The default of half a step counts any change of a byte of the coarser map. It leaves out the rounding of a re-encode between `rgb8` and `rgba16float`, which moves a channel by less than half a step.

For the radiance, the report gives these figures:

- The compared texels, those that changed, and their share.
- How many changed texels got darker, and how many got lighter.
- The mean signed change in linear light, over the changed texels and over every compared texel. The second is the page's change. Below 0 the page got darker.

The directions compare as their files hold them, on the old direction file's grid. They compare over the texels that a lit radiance texel of either map overlaps. The load's padding fills a zero-length texel with a neighbor's direction, so the files keep the texels that became or stopped being zero. A direction of another size is read through the bilinear filter, and a zero texel in the blend leaves its direction as it is.

A direction texel changed when it turned by more than `--angle` degrees, or became or stopped being zero. The report counts each of these, and gives the largest turn. The rounding of a direction's bytes turns it by less than half a degree. So two roundings of one direction differ by less than a degree, and the default of 5 degrees leaves them out.

The command exits with 1 when a map cannot be read: the engine refuses it, or a page cannot be read. It prints each map's faults and warnings, and they leave the exit code at 0.

### assets budget

`assets budget` reports what a scene costs to load, for each class of its models and for the whole scene. It gives each figure twice: for the models of the first view, and for every model. It writes nothing but its report.

```sh
bunx @null3d/cli assets budget scene.json --budget texture-budget.json --report budget.json
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--budget <file.json>` | Sorts the models into the classes of the file, and checks the file's load limits | Each model takes the class that the scene file gives it. The command only reports: it prints the engine memory lines, `rgba8` included, and nothing fails |
| `--preset <name>` | The quality preset that the pipelines and the engine memory follow: `low`, `medium`, `high` or `ultra` | The scene file's `preset`, or else `medium` |
| `--report <file.json>` | Also writes the report as a JSON file | No file |
| `--root <folder>` | The folder that the scene file's paths start from | The scene file's folder |

The tool cannot see what the page does, so the scene file says it. It is JSON:

```json
{
  "preset": "high",
  "probeGrid": true,
  "shadowLights": true,
  "post": ["ao"],
  "models": [
    { "file": "room/room.glb", "firstView": true, "castShadows": true, "receiveShadows": true, "materials": "light-mapped", "fileMaterials": ["light_strip"] },
    { "file": "props/chair.glb", "placements": 4, "castShadows": true, "receiveShadows": true },
    { "file": "outdoor/far-shore.glb", "materials": "unlit", "class": "outdoor" }
  ],
  "lightMaps": [{ "file": "light/room-light.json", "firstView": true }],
  "generated": [{ "name": "cloth and ball maps", "bytes": 73400320, "firstView": true }]
}
```

| Key | What it says |
| --- | --- |
| `preset` | The quality preset that the page runs. `--preset` wins over it. Without either, `medium` |
| `probeGrid` | A light probe grid lights the scene |
| `sunShadows` | The sun, the scene's first directional light, casts shadows. Without it, `false`, as a light that the engine makes casts none by default. Its contact shadows also need its `contactDistance` above 0, which it is by default |
| `shadowLights` | A light of the scene casts shadows. Without it, the value of `sunShadows` |
| `post` | The effects that the page turns on with `post.set` and that read the depth prepass: `"ao"` for ambient occlusion and `"ssr"` for screen-space reflections. Without it, none, as both are off by default |
| `models` | Each model file that the page places |
| `lightMaps` | Each light map in the engine's [baked-light format](../guides/baked-light-data.md). The command reads each one as the engine's loader does, and an error gives the loader's reason. A page that another site serves is a warning, and its download is not counted |
| `generated` | Each texture that the page makes as it runs, with its GPU bytes. Its class is `generated` unless it names one |

A model entry takes these keys:

| Key | What it says | Without it |
| --- | --- | --- |
| `file` | The model's path | Needed |
| `placements` | The copies of the model that the page places | 1 |
| `firstView` | The first view draws the model | `false` |
| `castShadows`, `receiveShadows` | Its copies cast the lights' shadows, and the shadows fall on them | `false` |
| `materials` | The materials that its draws take. `file` is the file's own. `light-mapped` is a standard material that the page builds of the file's maps and values, with a baked light map. `unlit` is a plain unlit material that the page builds of the base color map | `file` |
| `fileMaterials` | The names of the file's materials that the page leaves as they are, whatever `materials` says | None |
| `class` | Its class | The class of the budget file whose globs match its path |

For each class and for the scene, the report gives the figures below.

#### Downloads

The report counts each file that the page downloads once, with its bytes. These are the model files, their buffer files, and the image files that a material slot reads. A light map counts its metadata file and its pages. An image that no slot reads is not counted, because the engine never fetches it.

A file that several models name counts in the first view when any model of the first view names it. It goes to the class of the first such model, or else of the first model in the scene file that names it.

#### GPU memory

The report gives the bytes that the scene's textures hold on the GPU, for each GPU path. A GPU path is the set of compressed formats that a device has:

| Path | Devices | A KTX2 file becomes |
| --- | --- | --- |
| `bc7` | Desktop GPUs, and WebGL2 on a Mac | BC7, from UASTC and from ETC1S |
| `astc` | Phones and tablets with ASTC, and Macs on WebGPU | ASTC from UASTC, ETC2 from ETC1S |
| `etc2` | Phones without ASTC | ETC2 |
| `rgba8` | Devices without compressed formats | RGBA8 |

The command counts the textures that the engine makes, with the engine's own rules. A model makes one texture for each image and each way that its slots sample it: color space, texture coordinates, wrapping, filtering and mip levels. Models that load the same image file the same way share one texture. An image inside a model file is never shared.

A KTX2 file keeps its own mip levels. ETC2 takes 8 bytes a 4 x 4 block for an ETC1S file without alpha, and 16 bytes with alpha. A KTX2 file whose sides are not whole 4 x 4 blocks becomes RGBA8.

A PNG, JPEG, WebP or AVIF image becomes RGBA8 with every mip level. A slot that samples without mip levels takes the largest level alone. A light map is one texture of two levels: its light at the first level and its direction at the second.

This figure is the GPU bytes of each texture with every mip level, as `engine.measure().textures.usedBytes` gives them with no level dropped. The texture memory budget counts `residentBytes`, which adds the free layers of the engine's texture arrays ([Stats](../api/stats.md)). The command cannot know those, so a page's `residentBytes` can be higher. A page's `usedBytes` also counts one white texel of 4 bytes, which the engine makes the first time a material with maps leaves a slot empty.

#### Engine memory

The engine has its own memory, apart from the GPU's. Its maximum is 1,024 MiB by default, the value that every quality preset gives. A page raises it with the `memory` option of `createEngine()`, or with the `?memory=<MiB>` switch in its address, up to 4,096 MiB ([Page API](../api/engine.md#memory)). A page that fills it stops with [E1109](../errors/E1109.md).

The budget file's `load.memoryMaximumMiB` gives the page's own maximum, such as 1,280. Without it, the command takes the preset's value.

Three parts of a scene's load live in engine memory:

- Texture data waits there until it reaches the GPU. A KTX2 file waits as its levels in the path's format, and a light map as its texels. A PNG, JPEG, WebP or AVIF image waits as the browser's decoded image, outside engine memory.
- The meshes: the vertex attributes, morph targets and index lists of each model file's meshes, each once, at their size after decompression.
- The engine's own base: what a page with no models takes, about 10 MiB.

Phones and tablets keep a copy of each texture's texels after the upload (`keepTextureCopies`, [Page API](../api/engine.md#options)). The maps then come back after the browser takes the GPU away. A KTX2 file's and a light map's copy stays in engine memory, with every level. A PNG's or JPEG's copy is the browser's decoded image, at its largest level.

Phones also keep a copy of a texture that the page makes from its own texels, such as a map that it draws in code. The command cannot see how the page makes the textures in `generated`, so it leaves them out of engine memory and out of the copies.

The report gives the copies for the `astc` and `etc2` paths: all of them, and the part in engine memory. They are not part of the GPU figure.

A scene that loads before its first frame holds its texture data, its meshes and the base at once. Engine memory never shrinks, so that peak stays. The report adds the three for the first view and for the whole scene. It checks the sum against the maximum for each kind of device, on each GPU path that the kind takes:

| Part and devices | Over the maximum |
| --- | --- |
| First view, every device | Fails, because the engine would stop with E1109 before the first frame |
| Whole scene, phones and tablets (`astc` and `etc2`) | Fails, because phones keep the texture data as copies, so no order of loading frees it |
| Whole scene, desktops and laptops (`bc7`, `astc` and `rgba8`) | Warns. A page can load the later models after the first view's data is on the GPU, and the engine reuses the memory that the data leaves |

A Mac on WebGPU takes the `astc` path and keeps no copies, so the report checks `astc` twice. Without a budget file nothing fails, and a sum over the maximum shows as `over`.

Under the maximum, the report prints the margin, before what it does not count. A margin smaller than 218 MiB, the uncounted allowance below, shows as `warn`, "within the uncounted allowance". It is never a pass, and it does not fail the run.

The sum leaves out what no model file holds: the page's own meshes, textures and buffers, and the scene's tables of objects and instance rows. It also leaves out the buffers that loading takes for a moment, and the gaps between what the engine holds. So a page's measured peak is higher, and a margin is not free room. The report prints what it leaves out, with the measured figure below, after its engine memory lines.

A light map's load also makes arrays on the page's JavaScript heap. They are the downloaded pages, the padding's copies, the levels' buffer, and the masks of a load that measures the payloads. The report gives the light maps' totals and the most that one map makes.

These figures assume a production load without a report, at the default padding of 8 texels. A development build or a load with a report keeps more arrays, as W1445 states. The report cannot know the core's own floor, its reserve or its other use at build time.

A game's scene of 466.9 MiB, loaded at once, peaked at 1,080 MiB of engine memory on WebGPU and at 1,188 MiB on WebGL2. The command's sums were 861.7 MiB on `astc` and 984.1 MiB on `bc7`, so the peaks were 218 and 204 MiB above them. Other loads of the scene measured 139 to 192 MiB above. The largest gap, 218 MiB, is the command's uncounted allowance.

Loaded one class at a time, the scene peaked at 508 MiB on WebGPU and 522 MiB on WebGL2. Each class's data was on the GPU before the next class loaded.

Loaded alone on WebGPU, the model classes of that scene took 5 to 138 MiB above their sums, and the light maps 0.1 MiB. Larger model files took more, but by no fixed ratio. The figure also changes from one load to the next, so the command does not count it. When a margin is small, measure the page's peak with `engine.measure().memory.wasmBytes` ([Memory figures](../api/stats.md#memory-figures)).

#### Pipelines

The report counts the render pipelines that the models' draws need, by the engine's own keys, at the preset on WebGPU and on WebGL2. A key is the shading template, the permutation bits, the vertex format and the draw state. The vertex format holds each attribute's number type. The report counts four passes apart:

- The main pass, with the probe grid and the received shadows that the scene file states.
- The shadow pass, for the models that cast shadows, when a light casts them.
- The depth prepass. The total counts it only on an API that draws one.
- The occluders of occlusion culling, on WebGPU. The total counts them only at a preset that runs it.

The engine's preset table decides where each API draws a depth prepass, with the scene file's facts. The command reads the table from `@null3d/engine/quality-presets` ([The depth prepass](../concepts/quality-presets.md#the-depth-prepass)), and its help prints the same rules:

```text
WebGPU   High, Ultra, with "ao" in post (ambient occlusion)
         High, Ultra, with sunShadows (contact shadows)
         High, Ultra, without probeGrid (bounce light)
         Medium, High, Ultra, with "ssr" in post (screen-space reflections)
WebGL2   every preset (the preset's own prepass)
```

The bounce light also needs HDR color, which the engine draws where the device renders floating-point targets.

On desktops and laptops, WebGPU also runs occlusion culling on High and Ultra. It draws the occluders' depth with the keys of the depth template's prepass, in pipelines of its own. The WebGPU total holds them there. Phones and tablets keep occlusion culling off, so they draw that many fewer pipelines.

The report names the preset and the cause of each API's prepass, such as `WebGPU High: a depth prepass for ambient occlusion; occlusion culling on desktops and laptops`.

A draw whose depth the prepass draws shades only where its depth equals the prepass's, and writes no depth. WebGPU draws its prepass with the depth template. WebGL2 draws it with each draw's own build.

While the bounce light draws, the prepass also writes its surface term. Where an API draws no prepass, the report still lists the depth template's keys apart, and leaves them out of the total.

The report says which pipelines it leaves out. They are the compute passes, post effects, the sky, lines, particles, copies and custom materials. They also include the pipelines of the meshes and materials that the page makes itself.

#### Triangles and draws

The placed figure walks each file's scene, as the engine draws it at full detail. Each triangle primitive of each node is one draw, times the node's instances and the model's placements. A second figure counts every level of detail: each mesh of the file once, every level included, times the placements. A mesh that a file places at several nodes counts at each node in the placed figure, and once in the second figure.

#### Load limits

The budget file of `assets audit` takes the load limits, in a `load` object at the top for the whole scene and in a class for that class. Each has `firstView` for the models of the first view, and `scene` for every model:

```json
{
  "classes": [
    { "name": "room", "models": ["room/**", "light/**"], "load": { "firstView": { "downloadBytes": 20971520 } } },
    { "name": "prop", "models": "props/**" }
  ],
  "load": {
    "memoryMaximumMiB": 1280,
    "gpuPaths": ["bc7", "astc", "etc2"],
    "firstView": { "residentBytes": { "default": 83886080, "rgba8": 335544320 }, "pipelines": 24, "draws": 200 },
    "scene": { "copyBytes": 268435456, "triangles": 800000 }
  }
}
```

| Limit | Fails when |
| --- | --- |
| `downloadBytes` | The files to download take more bytes |
| `residentBytes` | The textures take more GPU memory on a path. It takes a number for every path, or an object by path with `default` for the other paths |
| `copyBytes` | The copies that phones keep take more bytes on a path. It takes the same forms as `residentBytes` |
| `pipelines` | The total of pipelines on WebGPU or on WebGL2 is higher. The WebGPU total holds the occluders where desktops run occlusion culling |
| `triangles`, `draws` | The placed triangles or draws are more |

The top `load` object also takes two more keys:

- `memoryMaximumMiB`: the page's engine memory maximum, which the engine memory check takes in place of the preset's.
- `gpuPaths`: the GPU paths that the project supports. The report still checks the other paths, and marks a result over its limit there `over`, which does not fail the run.

A budget file without `gpuPaths` supports every path. That default is strict on purpose: a project leaves a kind of device out only by naming the paths that it keeps. Without a budget file, no path fails.

The report prints each class and then the scene, each limit with its result. A failed limit also prints how far over it is: in bytes below 1 MiB, and in MiB above.

The JSON file holds the same figures, with each file, texture and model. The command exits with 1 when a limit or a load's engine memory fails on a supported path, or when a file cannot be read. It reads a model that requires `KHR_meshopt_compression` as `assets pad` does, under the older `EXT_meshopt_compression` name. Without a budget file, it exits with 0 unless a file cannot be read. A mistake in the scene file names its key and what the key takes.

## shaders record

```mermaid
flowchart LR
    record["bunx @null3d/cli<br/>shaders record"] --> pages["Each page with<br/>?permutations=record:<br/>held at low and high,<br/>and live at every preset,<br/>on each GPU path"]
    pages --> list["shader-permutations.txt:<br/>one word on each line"]
    list --> plugin["null3d({ shaders:<br/>{ list } })"]
    plugin --> build["A production build that<br/>copies only those builds"]
```

`shaders record` writes the list of the shader permutation words that your pages draw with ([shader-record.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-record.js)). The Vite plugin's `shaders.list` option names the list, and a production build then copies only the builds of those words. Without a list, a build copies the engine's whole shader set: thousands of files and gigabytes, although a page downloads a few of them. [Build only the shader permutations you draw with](../guides/shader-builds.md#build-only-the-shader-permutations-you-draw-with) explains the list.

```sh
bunx @null3d/cli shaders record
bunx @null3d/cli shaders record --page / --page /level-2.html --live /
bunx @null3d/cli shaders record --live / --scroll
bunx @null3d/cli shaders record --live / --live-ms 60000
bunx @null3d/cli shaders record --base http://localhost:8080 --live /game.html --click "#play"
bunx @null3d/cli shaders record --manual --gpu webgl2 --preset low
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--base <url>` | The address of a server that serves the pages with a development build of the engine | The command starts the project's own Vite dev server in the current folder |
| `--page <path>` | A page to record in hold mode, at the low and high presets on WebGPU, in its compatibility mode and on WebGL2. Repeat it for each page. A path that names its own `hold=` time keeps it | `/`, when no `--live` page is named either |
| `--live <path>` | A page to record live at every quality preset on each GPU path, because a page can switch between them while it runs. It draws until its word set stops growing, and the recorder presses every button of its controls HUD. Repeat it for each page | `/`, when no `--page` is named either |
| `--live-ms <ms>` | The least time each live page draws, in milliseconds. A state that arrives with time, such as an idle camera turning a mesh into a fading band, needs a longer time. It does not reach a state that waits for a visitor's action, which `--manual`, `--steps` or a browser test does | 15000 |
| `--settle-ms <ms>` | How long the word set and the pipeline builds must stay unchanged before the recorder stops the page | 5000 |
| `--max-ms <ms>` | The longest time a live page draws before the recorder stops it. It is at least `--live-ms` | 60000 |
| `--scroll` | Scrolls each live page down to its end, one window's height at a time. After each step it waits until the page has asked for nothing for half a second, at least one second and at most fifteen | The live pages stay at their top |
| `--scroll-dwell <ms>` | Rests after each scroll step, for a state that arrives with time | 0 |
| `--click <selector>` | An element to press after each page loads, for a page whose engine starts on a click | No element is pressed |
| `--steps <file>` | A module whose default export, or `steps` export, is a function of `{ page, log, path }` that drives the page through its states. Use it for action-gated and time-based states | The recorder presses the controls HUD instead |
| `--extra <words>` | Words to add by hand, as hexadecimal numbers joined by commas, such as `0x10,0x14` | Only the recorded words |
| `--out <file>` | The list to write | `shader-permutations.txt` |
| `--replace` | Writes the run's words alone | The words join those that the list holds |
| `--manual` | Opens the `--live` page, or `/`, in a browser window for you to play through. Enter saves its words, and Ctrl-C asks before it discards them | The pages load headless and the recorder drives them |
| `--gpu <path>` | With `--manual`: `webgpu`, `compat` or `webgl2` | The engine picks the GPU path |
| `--preset <name>` | With `--manual`: `low`, `medium`, `high` or `ultra` | The engine picks the preset |

The command loads up to four pages at once in a headless browser, each with the engine's recording switch, `?permutations=record`. A held page publishes its words once its held frame has drawn. The recorder stops a live page once it has driven it through its states, and then the page publishes its words.

A live page may load later [residency groups](../guides/loading-screens.md#a-later-loading-stage), such as a model that streams in after the first frame. The recorder waits until every group that the page named is resident, no load runs, and no pipeline has built for `--settle-ms`. It reads the page's words only then, so a group that arrives after the first frame reaches the list. A page that names a group and never makes it resident fails the run with E1231, naming the group. The command exits with 1 without writing the list.

A held page draws one frame, and that frame uploads every texture that the setup's loads made, later groups included. So a later group whose objects the held sketch creates before its held frame is in the recording. A group whose objects the held sketch never creates cannot reach the recording or be named: record that page live with `--live`. The recorder also warns about a group that a held load names and the held frame does not make resident.

The live loading state is a fixed contract for tools. While the page records or a check drives it, the engine writes `data-null3d-loading` on its canvas. The attribute holds a JSON text with `loading`, `groups`, `resident`, `running`, `builds` and `building`. A tool reads it without knowing the app's UI.

A page that fails gets a second try. A second failure stops the run with the page's errors, so no list leaves out a page's words. A group that never becomes resident fails at once, since a second try waits the same time again. The run's words join those that the list holds already.

So each level or mode can be recorded in a run of its own into one list. The list holds each word once, in order:

```text
# The permutation words that this project draws with, one hexadecimal word on each line.
# Written by bunx @null3d/cli shaders record. A word added by hand keeps the run working
# where a path cannot be recorded.
0x00000000
0x00000020
```

With `--manual`, the command opens one page in a window on your screen. Play through its menus, settings and levels, then press Enter in the terminal. Run it on each GPU path at every preset, as the automatic run records a live page. A held page records at the low and high presets. A reload starts a new recording, so record each page in a run of its own.

A project's browser tests can write the list too, with `saveRecordedWords` from `@null3d/cli/shaders`, as [Record from your browser tests](../guides/shader-builds.md#record-from-your-browser-tests) shows.

A production build ignores the recording switch, so a page that `--base` names must come from a development build: the dev server, or `vite build --mode development`. The plugin's `urlSwitches` option also lets a production build read it.

Record again after the project gains a feature that draws with a new word, or a state that arrives later. A build whose list lacks a word skips the pipeline or pass that asks for it and reports the word. Check the build with [`shaders verify`](#shaders-verify).

A `--steps` module drives the page in the recorder's own browser. Its function takes the Playwright page, so it can press, wait and read the page as a browser test does:

```js
// steps.mjs
export default async function steps({ page }) {
  await page.getByRole('button', { name: 'Play' }).click();
  await page.waitForTimeout(20_000); // a state that arrives with time
}
```

## shaders verify

```mermaid
flowchart LR
    verify["bunx @null3d/cli<br/>shaders verify"] --> build["A production build<br/>with the shader list"]
    build --> pages["Each page on every<br/>GPU path: WebGPU,<br/>its compatibility mode<br/>and WebGL2"]
    pages --> word["A missing word fails<br/>the check, with its page<br/>and path"]
```

`shaders verify` builds your project for production with the shader list that the Vite plugin names ([shader-verify.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-verify.js)). It serves the build and drives each page on each GPU path: WebGPU, its compatibility mode and WebGL2. The engine reports each word that the list lacks, and the command fails when a page asks for one. A missed word then fails in CI, not in front of a player.

A pipeline or pass whose word is missing is skipped, so the rest of the page still draws.

```sh
bunx @null3d/cli shaders verify
bunx @null3d/cli shaders verify --live / --live /game.html --steps ./steps.mjs
bunx @null3d/cli shaders verify --base https://preview.example.com --live /
```

| Option | Effect | Without it |
| --- | --- | --- |
| `--base <url>` | The address of a server that serves a production build with the project's list. Build it with `null3d({ urlSwitches: true })`, so that it reads the check's switches | The command builds the project and serves the build |
| `--live <path>` | A page to drive. Repeat it for each page | `/` |
| `--click <selector>` | An element to press after each page loads, for a page whose engine starts on a click | No element is pressed |
| `--steps <file>` | A module whose default export, or `steps` export, is a function of `{ page, log, path }` that drives the page through its states | The recorder presses the controls HUD and scrolls, if `--scroll` |
| `--scroll` | Scrolls each live page down to its end | The live pages stay at their top |
| `--scroll-dwell <ms>` | Rests after each scroll step, for a state that arrives with time | 0 |
| `--gpu <path>` | Checks one of `webgpu`, `compat` and `webgl2`, or several joined by commas | `webgpu,compat,webgl2` |
| `--settle-ms <ms>` | Waits after the states are driven until every named residency group is resident and no pipeline has built for this time, so a late pipeline reports its word | 5000 |
| `--max-ms <ms>` | The longest a page may draw before the check reads its words | 60000 |
| `--timeout-ms <ms>` | The longest a page may take to load, start the engine and draw its first frame | 120000 |

The command prints one line for each page and path, and exits with 1 when any page lacks a word. It also exits with 1 when a page does not load, start the engine or draw its first frame, or when `--click` or `--steps` fails. Each `FAILED` line says why.

On each page, the check asks the browser whether it offers the path: a WebGPU adapter, or a WebGL2 context. A path that the browser lacks is reported as skipped, and so is a start that the engine reports as [E1301](../errors/E1301.md). The other pages and paths still run. A run that skips every page and path exits with 1, because it checked nothing.

The check finds each page's engine through the `?bench` switch, forces each GPU path with `?gpu=`, and turns on the engine's live loading state with `?shader-tools`. Its own build reads these switches, unless the project sets the Vite plugin's `urlSwitches` option to `false`. A production build that `--base` names reads them only with `urlSwitches: true`. Without the switches, every page fails.

After it drives a page's states, the check waits for the page's loads and pipelines. It waits until every residency group that the page named is resident, and no pipeline has built for `--settle-ms`. It then reads the words that the page's engine lacked. A group that a page names and never makes resident fails the check with E1231, naming the group. The check exits with 1.

A start that fails with any other uncaught engine error fails its page at once. A page that catches the error, as a loading screen does, fails when `--timeout-ms` runs out. A build that ships the shaders of one GPU path fails on the other with [E1308](../errors/E1308.md): name its path with `--gpu`.

Run the check before the build ships, with the same list. [When the list lacks a word](../guides/shader-builds.md#when-the-list-lacks-a-word) explains what a page does without a word.

## Where the commands draw

`shot`, `test`, `bench frames`, `bench start`, `check-addon`, `shaders record` and `shaders verify` draw with Chrome for Testing on your computer's GPU. So does `mcp`, unless `--connect` drives your own Chrome. When the `CI` variable is set, they draw with Playwright's Chromium on SwiftShader, a GPU in software.

Most CI machines have no GPU. Set `CI=1` to draw the software GPU's images on your own computer:

```sh
CI=1 bunx @null3d/cli shot --out ci-shot.png
CI=1 bunx @null3d/cli test --update-references
```

Both browsers draw the WebGPU path where the device offers it. Playwright's default headless Chromium draws WebGL2 without `--enable-unsafe-webgpu`, and [Testing your sketch](../guides/testing.md#the-browser-and-the-gpu-path) says when a test needs WebGPU.

The two draw the edges of objects a little differently, so keep reference images for each. When Playwright's Chromium is missing, the command prints the command that installs it.

### Chrome for Testing

Chrome for Testing is Google's build of Chrome for automated runs ([browser.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/browser.js)). The tool pins one version of it on every platform. So a reference image drawn on one computer matches another's. A release of the tool may move the pin to a newer Chrome, and its notes say so when pages draw differently.

- **First use.** The first command that draws downloads the pinned build for your platform, about 200 MB. It prints what it downloads and how far it has got. Later commands reuse it.
- **The check.** The tool records the SHA-256 hash of the pinned build's archive on each platform. It checks the download against that hash before it unpacks it. An archive with another hash is deleted, and the tool installs nothing ([E1437](../errors/E1437.md)). The command then falls back, as the next items say. The tool keeps the hash it checked beside the build, and it trusts a cached build only with that record.
- **Where it lives.** `null3d/chrome-for-testing/<version>` under `$XDG_CACHE_HOME` when that is set, or under `~/.cache`. Every project on the computer shares it. Delete the folder to download it again.
- **Why not Google Chrome.** On macOS, Google Chrome makes keys in the keychain each time it starts. It keeps them when it closes early, as a headless run often does. Many runs fill the keychain and slow its service down. Chrome for Testing has no access to the keychain.
- **When the download fails.** This includes a download whose hash does not match. The command draws with your installed Google Chrome instead. It warns that this may leave keys in the keychain on macOS. Its pictures can differ a little from the references when its version differs.
- **Choosing the browser.** `NULL3D_CHROME=installed` draws with the installed Google Chrome every time. `NULL3D_CHROME=testing` draws with Chrome for Testing alone, and fails instead of falling back:

```sh
NULL3D_CHROME=installed bunx @null3d/cli shot
```

## Related pages

- [The asset pipeline](../guides/assets-pipeline.md): what each `assets` command does.
- [Building an add-on](../guides/add-ons.md): the package rules that `check-addon` checks.
- [Debugging](../guides/debugging.md): the errors and the MCP server.
- [Testing your sketch](../guides/testing.md): the hold mode that `test` draws.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that a test page needs.
