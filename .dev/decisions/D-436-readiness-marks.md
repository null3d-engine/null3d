# D-436: Readiness marks on the canvas and on the performance timeline

Status: decided and built. Task: readiness marks of the Velvet Pool first-frame work.

Summary: A timing tool reads a start from the page alone. It finds `data-null3d-<step>` attributes on the canvas, each the step's time in milliseconds from navigation, and a `null3d-<step>` performance mark of each. The page writes each mark once per start, from the times that the threads keep once per engine in the metrics header.

## Question

A game's timing harness must time a start without knowing the app's UI or calling the engine's API. It needs the engine start, texture decode, texture upload, pipelines, build and first frame. Which steps does the engine mark, under which names, and through which channel of the page?

## Rule

- The names are fixed, and each keeps its meaning, so a harness written against them keeps working.
- A tool outside the page's code reads them: Playwright, WebDriver, the browser's developer tools, a trace.
- Every value is on one clock, which a harness can compare with the browser's own navigation timing.
- The steps of different threads keep their true order, so a harness can check the order.
- The page's thread writes a few attributes once per start, and does nothing per frame for them (design principle 6, hard rule 1).
- A scene swap, a new engine on the same canvas and a GPU loss leave the marks meaningful.

## Data

| Mark | What it marks | Where its time comes from |
| --- | --- | --- |
| `engine-start` | `createEngine` began the start, after any wait for an engine before on the canvas | The page, at the start of the start, the same moment that `load.coreMs` counts from |
| `core-ready` | The core downloaded and compiled | The page, when the core's load resolves |
| `setup-start` | The setup function started | The sketch thread, in the metrics header (existing) |
| `decode-done` | Every texture load of the setup decoded or failed | The sketch thread: the time of the last decode, kept by the texture load counts (new header slot) |
| `setup-end` | The setup function returned | The sketch thread: the setup's start plus its length (existing) |
| `pipelines-ready` | The first frame's pipelines are built | The thread that draws: the end of the warm-up that `load.warmUpMs` measures (existing) |
| `upload-done` | The GPU holds the textures that the first frame waits for | The sketch thread, at the gate of the first frame (new header slot) |
| `textures-resident` | Every texture holds its texels on the GPU | The sketch thread, as it tells the page of residency (new header slot) |
| `first-frame` | The GPU finished the first frame | The thread that draws, as `engine.firstFrame` reads it (existing) |
| `data-null3d-pipelines-count` | The first frame's pipeline count | `load.firstFramePipelines`, the official figure (existing) |

The work on the page's thread: nine attribute writes and nine performance marks per start, and one more attribute. The page already checks for the first frame once per animation frame until that frame. That check now also reads eight numbers of the header, and skips the marks that it wrote.

The table lists the marks in the order of a start whose first frame waits for its textures. In such a start, the pipelines and the uploads end after the setup, in either order. The table comes from the code.

The browser test `tests/image/readiness-marks.spec.ts` checks every mark's presence, form and order on the engine test page's textured sketch. It also compares the first frame's mark, the core's time and the count with the engine's own measurement. In one production build run on WebGPU, `upload-done` and `textures-resident` came at 329.8 ms and the first frame at 357.7 ms.

## Look

The options look the same. The marks draw nothing.

## Decision

The engine writes each step as an attribute and as a performance mark. Any DOM tool reads an attribute: a Playwright locator, WebDriver's `getAttribute`, or a selector that waits, such as `[data-null3d-first-frame]`. An attribute stays after its step, so a harness that looks late still finds it. It belongs to the canvas, so two engines on one page keep their own.

A performance mark shows on the developer tools' timeline and in a trace, beside the page's own marks and the network. A `PerformanceObserver` hears it.

Each channel alone misses some tools. Performance marks are page-wide, and a WebDriver harness reads them only with a script. Attributes show in no trace.

The attribute is `data-null3d-<step>`, and the mark is the same name without `data-`. The `null3d` part keeps the names apart from the app's own. `first-frame` and `textures-resident` follow `engine.firstFrame` and `engine.texturesResident`. `decode-done` and `upload-done` follow the progress stages `texture-decode` and `texture-upload`.

`setup-start` and `setup-end` make a pair. The setup's end is the step that the harness calls the build. A build could also mean the pipelines, so `setup-end` names the step by the call that ends.

Each value is milliseconds from the page's navigation, the clock of `performance.now()` and of the browser's navigation timing, with one decimal. A tenth of a millisecond is far below a frame. The performance mark keeps the full value.

The sketch thread and the thread that draws keep their steps' times in the metrics header, once per engine. The page writes the marks in its check for the first frame and when the textures are resident. The check reads the first frame's time before it writes the marks. A first frame that the thread records between two reads then still gets its mark before the check stops.

A time that the page took when a message arrived could land after a later step of another thread. For example, the last decode's report can arrive after the setup has returned. A harness could then find the steps out of order.

`upload-done` follows the gate of the first frame. The runner writes it where it decides that the first frame no longer waits for textures. Since [D-437](D-437-residency-groups.md), that gate is the residency of the first view's group. `decode-done` covers the same textures: the first view's loads that the setup started. In a scene with no later group, those are every texture of the setup, and `upload-done` has the time of `textures-resident`.

A gate that waits for fewer textures moves both marks with it. Residency groups (D-437) make that gate the first view's group.

The count attribute follows the official figure, `load.firstFramePipelines`. When that figure changes what it counts, the attribute changes with it.

The marks describe one start, once each. A scene swap leaves them, because the header keeps its times once per engine. A swap has its own promise and progress stages.

A new engine on the same canvas removes the old attributes when its start begins, and writes its own.

The old performance marks stay on the page's timeline. Once the canvas holds the new start's marks, a tool reads the entries after the newest `null3d-engine-start`. When several engines share the page, it reads the canvas attributes. A GPU loss after the first frame moves no time in the header.

The rejected options:

- Events on the window or the canvas: a harness that attaches its listener after the step misses the event for good. It must inject a script before the page loads. An attribute stays.
- A global object, such as `window.__null3dMarks`: a tool reads it only with a script, and a selector cannot wait on it. A second engine on the page overwrites it.
- Attributes on the document's root element: two engines on one page would overwrite each other. The canvas is the element that the engine owns.
- The page's time of each thread's message: the order of steps on different threads can flip, as the paragraph on the threads' times says.
- Marks for each swap: a swap's marks would replace the start's, and a harness that times the start would read a swap.
- Clearing the old start's performance marks when a new engine starts: the engines of one page share one timeline. A new start would remove the marks of another engine that still runs. A tool instead reads the entries after the newest `null3d-engine-start`, once the canvas holds the new start's marks. When several engines share the page, it reads the canvas attributes.
- Marks for each texture or frame: they would make the page's thread work in every frame. A harness needs the stages, and the texture progress counts already give them.

## Consequences

- `packages/engine/src/page/readiness-marks.ts` names the marks and writes them. `page/engine.ts` writes `engine-start` and `core-ready`, and updates the marks in its check for the first frame and on residency.
- `shared/metrics.ts` keeps three new times in the header. They are the setup's decodes, the first frame's uploads and residency. `sketch/runner.ts` writes them at the residency check. `scene/texture-progress.ts` keeps the time of the last decode.
- `docs/guides/testing.md#readiness-marks` holds the contract. It gives the names, the values and the orders that hold. It also gives the starts that change the order, and what a swap, a restart and a GPU loss do. The start-time guide, the loading screens guide and the develop skill's end-to-end testing page link to it.
- The preset check draws frames while textures upload, as a warm-up in the setup, hold mode and `?load-frames=off` do. On a start that runs it, `upload-done` and `textures-resident` can come after `first-frame`. The contract says so.
- `tests/image/readiness-marks.spec.ts` reads the marks from the DOM alone and checks their order. It runs on both GPU paths, in two thread modes, and in the production build project. `tests/image/scene-swap.spec.ts` checks that swaps leave the marks. It also checks that a new engine on the canvas replaces them.
