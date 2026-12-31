# D-500: A phone's first visit waits less for its shaders

Status: decided and built.

Summary: A production site on 0.3.5 waited 12 s on an iPhone 17 Pro Max and 23 to 24 s on an iPhone 13 between its setup's end and its first frame, on a first visit. A test scene of the same kind showed the causes on an iPhone 13. The engine compiled 91 WebGL2 programs where the scene drew with 31, and one question about a finished compile held the page for 17 s. With both fixed, the wait fell from 20 to 21 s to 8 to 9 s, and the page stays free meanwhile.

## Question

A site's first visit on a phone shows its first frame long after its setup has ended. What fills that wait, and what can the engine do about it for every site, without changing the picture or the frame rate?

## Rule

- The first frame still waits for every pipeline that it draws with, and shows the whole scene ([D-391](D-391-early-pipeline-builds.md)).
- A change ships when a phone shows its gain, or when it removes work that nothing uses. A change that does not help is recorded here, and left out.
- The advice in the docs names the device, the GPU path, the engine and the kind of visit of each figure.

## Data

The scene is `bench/research/first-visit`: a procedural scene with 10 custom materials, several standard ones, instances, `preload: ["bump", "row_values", "sprites"]`, MSAA, and no shadows, ambient occlusion or bloom. It is a production build with a shader list. BrowserStack Automate ran the phones, each session a new device: one cold visit, then two repeats. The files came through a tunnel at about 36 KB/s, so the total start times depend on the tunnel. The tables give the time from the setup's end until the GPU finished the first frame, which needs no download.

### iPhone 13, iOS 18, WebGL2, one thread

| Build | First visit | Repeat visits |
| --- | --- | --- |
| 0.3.5 and later, before this work | 19.8, 20.6 s | 6.4 to 7.2 s |
| Unused programs left out | 9.1, 8.7 s | 5.1 to 6.4 s |
| And compiles paced, with the page free | 8.1, 8.0 s | 4.9 to 5.8 s |

- **Unused programs.** `preload` compiled one program for each mix of a feature's bits. The scene drew with 31 of 91 programs. That work left a preload to compile only the passes, sprites and lines ahead, and [D-56](D-56-first-use-shader-files.md) holds the rule since then. The start makes 44 programs from 1.96 MB of GLSL on a Mac, where it made 91 from 7.05 MB, and 36 from 1.86 MB on the phone.
- **The frozen page.** With tens of compiles queued, Safari answered `COMPLETION_STATUS_KHR` only once most were done: one question took 16.6 to 16.8 s. With at most 6 at a time, each answer came at once.
- **The first draws.** In a page of 12 programs, the first round of draws took 2.3 s after every program had compiled. Every later round, with new programs, took 23 to 54 ms. So this cost comes once in a browser session, not with each program, and drawing each program ahead saves nothing per program. Nor does it hide the first cost: on a new session, 12 programs took 5.69 s with a draw as soon as each was ready, and 5.78 s with every draw at the end.

### What a program costs

Six new programs at a time on the same phone, from the first compile until all were linked:

| Programs | Time |
| --- | --- |
| Lit, as built | 1.5 to 2.2 s |
| Lit, with spaces and comments stripped | 1.4 to 1.6 s |
| Lit, with twice the text in functions that nothing calls | 1.6 to 2.0 s |
| Depth prepass | 0.42 to 0.58 s |
| The lit vertex stage with a trivial fragment stage | 0.42 to 0.43 s |
| A few lines | 0.03 s |

Neither the text's size nor the count alone sets the time. It is the code that a program runs: about 0.3 s for each lit program. So stripping the text further would shrink the download and not the wait.

### iPhone 17 Pro Max, iOS 26, WebGPU, one thread

A first visit waited 9.3 s on the build before this work, and 8.4 s on the next. Repeat visits waited 0.1 to 0.9 s. The timeline of the 8.4 s shows 17 pipelines done at 6.4 s. Safari then built 6 pipelines of the second frame from 6.6 to 8.4 s, and only then reported the first frame. The engine now holds the builds of later frames until the GPU has finished the first one.

**Safari builds one pipeline at a time, and draws nothing meanwhile.** The scene's 13 lit materials took 0.42 to 0.55 s each. Built one at a time after the first frame, they left 15 frames in 6.6 s. Built all at once, they froze the picture for 6.7 s. Each way ran twice.

**The time is the code that the shader can reach.** One custom material's pipeline, built fresh, several rounds on the same phone:

| Shader | Time |
| --- | --- |
| Whole | 400 to 435 ms |
| Without area lights | 410 to 425 ms |
| Without the environment and the probes | 345 to 370 ms |
| Without the screen's light | 425 to 440 ms |
| Without area lights, the environment, the screen's light and the shadow catcher | 325 to 358 ms |
| And without point and spot lights | 260 to 300 ms |
| Almost nothing | 200 to 215 ms |

A `const` that is false, a pipeline constant that turns a branch off, and removing functions that nothing calls saved nothing. A vertex module shared by the materials saved nothing.

**Lighting left out.** Each visit changed a constant of every material shader, so no stored compile could match, and then timed one fixed shader to compare the phones' speeds. That shader took 0.50 to 0.58 s on all ten visits. The setup's end to the first frame, on first visits:

| Run | Whole lighting | `leaveOut` with all four kinds |
| --- | --- | --- |
| 1 | 8.98 s | 6.70 s |
| 2 | 8.99 s | 7.28 s |
| 3 | 8.69 s | 6.86 s |
| 4 | 8.77 s | 7.16 s |
| 5 | 8.51 s | |
| 6 | 8.44 s | |

The mean falls from 8.73 to 7.00 s, by 20%. The first frame came 9.4 to 10.5 s after the navigation, so the target of 8 s is not met on this scene. Each lit material still costs about 0.35 to 0.55 s, so a scene reaches 8 s with fewer materials.

The same option on a Pixel 9 in Chrome 152, with WebGPU and workers. Each session is a phone that had not opened the page, and the shaders were not changed between visits:

| Visit | Whole lighting | `leaveOut` with all four kinds |
| --- | --- | --- |
| First | 2.03, 2.06, 2.21, 2.21 s | 1.48, 1.42, 1.50, 1.47 s |
| Repeat | 1.28, 1.43, 1.40 s | 0.68, 0.80, 0.75 s |

A Galaxy S23 in Chrome, three pairs on the same build:

| Visit | Whole lighting | `leaveOut` with all four kinds |
| --- | --- | --- |
| First | 1.70, 2.00, 1.71 s | 1.01, 1.28, 1.09 s |
| Repeat | 1.08, 1.11, 1.10 s | 0.35, 0.61, 0.68 s |

**The first draw.** Between the last lit material and the end of the first frame, 1.6 to 1.9 s pass with whole shaders, and 0.9 to 1.1 s with the lighting left out. The draw path is not the cause. The engine's probe already picks direct draws on this phone, and runs 5 and 6 forced them on. With indirect draws forced on, the wait was 9.22 s on a phone of the same speed.

**A stored list that comes with the app** gave waits of 9.00, 8.59 and 8.82 s, no shorter than without it. The custom materials do not exist until the setup makes them, and by then the setup is nearly over.

**A release keeps Safari's compiled shaders.** After a new site build, and after a new engine build, the wait was 0.12 to 0.16 s.

### The merged build

Three first visits and three repeat visits on each iPhone, on `bbc067294`. The times run from the setup's end to the first frame:

| Device | First visit | Repeat visit | Core |
| --- | --- | --- | --- |
| iPhone 17 Pro Max, WebGPU | 8.55, 9.18, 9.04 s | 0.10, 0.11, 0.10 s | 500,661 bytes |
| iPhone 13, WebGL2 | 7.97 s | 4.54, 5.27, 4.48 s | 495,173 bytes |

The iPhone 13's other two first visits took 5.19 and 4.45 s. That is a repeat visit's time, so stored shaders likely served them, and the table leaves them out.

### A real site on Cloudflare Pages

A production homepage on 0.3.5, against previews of the same site on `5e31b1aa3` with `precompress` and the hosting guide's function. The phones used their own connection, with no tunnel and no throttling. Each cell gives the seconds from navigation to the first frame, for three sessions:

| Device and visit | Live, 0.3.5 | New engine | New engine, three kinds of lighting left out |
| --- | --- | --- | --- |
| iPhone 13, WebGL2, first | 32.9, 36.6, 32.0 | 15.1, 10.4, 15.8 | not on WebGL2 |
| iPhone 13, WebGL2, repeat | 9.6, 10.4, 9.1 | 8.5, 8.3, 8.3 | not on WebGL2 |
| iPhone 17 Pro Max, WebGPU, first, shaders of their own | 15.5, 14.6, 15.2 | 14.6, 14.7, 14.9 | 13.7, 13.2, 14.6 |
| iPhone 17 Pro Max, WebGPU, repeat | 2.2, 2.0, 2.1 | 2.1, 2.1, 1.9 | 1.9, 2.1, 2.2 |
| Pixel 9, WebGPU, first | 8.0, 7.5, 7.3 | 7.6, 7.6, 7.7 | 7.3, 7.0, 6.8 |
| Pixel 9, WebGPU, repeat | 6.2, 6.0, 6.1 | 6.1, 6.0, 6.0 | 5.5, 5.5, 5.5 |

- **The iPhone 13 waits less than half as long.** On 0.3.5 its setup ended 22 to 25 s after navigation, and on the new engine 4.3 to 4.5 s. The wait after the setup stayed at 6 to 12 s.
- **The iPhone 17 gains little from the engine alone**, 0.5 s at the median. The left-out lighting takes another 1.0 s. Safari still builds the pipelines one at a time, and they were ready 11.8 to 12.7 s after navigation. The first frame came 1.4 to 2.3 s after that.
- **The Pixel 9 gains only from the left-out lighting**: 0.6 s on a first visit and 0.5 s on a repeat visit.
- **Stored shaders can pass for a gain.** Without shader text of its own on each visit, the new engine took 11.6, 14.6 and 11.7 s on the iPhone 17, after sessions with the same shaders. With it, the three visits lie within 0.3 s. In the iPhone 17's first-visit row, the visits of the new engine have such text, and the live site's do not.
- The scene has environment light, so the list left out `area_lights`, `screen_light` and `shadow_catcher`. On a Mac, the picture matched the whole shaders' at 107 dB.
- The core arrived as 495 KB on WebGL2 and 501 KB on WebGPU, where the live site sends 815 KB.

`bench/research/first-visit/results/site-visits.json` holds every visit. Its build `preview` is a first upload that missed ten shader files, so the table leaves it out.

### The core downloaded twice

71 of 73 recorded iPhone visits downloaded the core twice. The head's script was an `async` module. Safari ran it after the page's own scripts, so the engine had already asked for the core. The script is now a plain module and the first in the head, and the engine takes its download whichever comes first. In every build since, each recorded first visit downloaded it once: 51 of 51 on an iPhone 17 Pro Max and 6 of 6 on an iPhone 13.

### Slow 4G, on a Mac

The page's own network limits: 1.44 Mbit/s down, 560 ms round trips. A round is a request that could start only after another's answer.

| GPU path | Rounds before the first frame, before and now | Rounds after the core, before and now |
| --- | --- | --- |
| WebGPU | 8 to 9, 6 | 1, 1 |
| WebGL2 | 9, 6 | not recorded, 2 |

The early core script now names the files of the preloaded features and of each sketch's custom materials. The core itself arrives 0.2 s later, 7.56 s in place of 7.36 s, because those files share its link.

The meshopt files are not needed before the first frame. They load when a mesh of 4,096 triangles or more first draws, and hold about 23 KB. They stay where they are: later levels would arrive while the calibration measures, and it would then judge a heavier scene.

### The stored list after a release

The stored pipeline list ([D-391](D-391-early-pipeline-builds.md)) held the engine's version and the sketch's hashed file name, so each release of the site or the engine threw it away. It now survives both. The build gives each sketch a name from its source file's path, which the early script holds as a short hash, and the list is stored under that name. Two sketches with files of one name so keep a list each. Taking the hash out of the file's name could not tell them apart. A sketch that the null3D Vite plugin did not build has no such name, so its list is kept under its address, and a renamed file starts a new one.

The wait from the setup's end to the first frame, three runs each:

| Device | First visit | Repeat visit | After a site release | After the update from 0.3.5 |
| --- | --- | --- | --- | --- |
| iPhone 17 Pro Max, WebGPU | about 9 s | 0.11 s | 0.12 to 0.16 s | 0.12 to 0.15 s |
| iPhone 13, WebGL2 | 8.03, 8.78, 9.21 s | 5.24, 5.52, 5.49 s | 4.79, 4.87, 4.81 s | 4.99, 4.97, 5.28 s |
| Pixel 9, WebGPU | 2.04, 1.96, 1.89 s | 1.45, 1.41, 1.18 s | 1.71, 1.64, 1.65 s | 1.59, 1.61, 1.64 s |
| Galaxy S23, WebGPU | 1.45, 1.55, 1.58 s | 1.18, 1.15, 1.12 s | 1.43, 1.41, 1.16 s | 1.18, 1.30, 1.42 s |

The files with changed content download again, so the setup itself takes as long as on a first visit.

### Where the setup warms up

The scene's setup ran in three orders:

- `none` calls no `scene.warmUp()`.
- `last` awaits one at the setup's end.
- `first` makes the materials with one mesh each and placeholder textures, and starts a warm-up without waiting. It then places the instances, paints the texture, and awaits a last warm-up.

From the start of the setup to the first frame, on first visits:

| Device | `none` | `last` | `first` |
| --- | --- | --- | --- |
| Pixel 9, WebGPU | 2.57, 2.57, 2.64, 2.70, 2.46, 2.56 s | 2.54, 2.50, 2.48, 2.53, 2.51, 2.42 s | 2.10, 2.06, 2.06, 2.03, 1.98, 2.17 s |
| iPhone 17 Pro Max, WebGPU | 9.49, 9.32, 9.19 s | 9.19, 8.97, 9.46 s | 9.52, 8.87, 9.59 s |
| iPhone 13, WebGL2 | 10.28, 9.75, 10.58 s | 9.98, 9.72, 9.98 s | 10.41, 10.14, 11.00 s |

- **The early warm-up hides the setup's own work on the Pixel 9.** It saves 0.5 s there. The scene paints for 0.6 to 0.9 s on that phone, and its pipelines build meanwhile. On the iPhones no order is faster beyond the spread of its runs. So the guide and `null3d-develop` advise the order for a setup that paints or places much, and give both results.
- **The early warm-up covers what exists.** `first` and `last` built the same number of pipelines, so a real texture in a placeholder's place builds none.
- **The Pixel 9's figures leave out one step.** The step makes the sprites, and waits for the network. It took 0.3 s on a good link and up to 9.8 s on a bad one. With it, the runs of a good link give 2.8 to 3.0 s, 2.8 to 2.9 s and 2.3 to 2.4 s.
- **Stored shaders spoiled the first runs on the iPhones.** An iPhone 13 then gave 5.2 to 5.6 s in three runs and 8.4 to 9.3 s in the others. An iPhone 17 gave about 1 s. In the runs above, a script in the page adds a random constant to each material's shader on each visit. No stored shader can match it.
- **The Pixel 9's shaders kept their text**, since the engine builds them in a worker there. Its repeat visits build faster than its first ones, so the first ones did not find stored shaders.
- These runs used a build from before the core was split, which downloaded the core twice on the iPhones. The setup starts after both downloads, so they do not count in the times above.

### One shader built many times

Creek's plant shader on WebGPU at High, counted from the pipelines that the page asked for in Chrome on a Mac. The count does not depend on the device.

| Creek | Builds of the plant shader | For colour | For shadow maps |
| --- | --- | --- | --- |
| Some plant batches with instance colors, some without | 18 | 12 | 6 |
| Every plant batch with instance colors | 12 | 8 | 4 |

On an iPhone 17 the 18 builds held the picture still for 8.1 s. The 12 have no phone figure yet. Three of the 12 exist because the trunks hold their second UV set in 32-bit floats and the other parts in 16-bit integers. The others differ in the cut-out, the level-of-detail fade, the leaf cards and blending, which each change what the shader draws.

### Compression

Cloudflare Pages sent the 0.3.5 core as 816 KB. Brotli's best level makes it 640 KB.

### The core's size

Bytes at Brotli's best level, on a Mac, from `bun run build`:

| Core | One core for both GPU paths | A core for each path, WebGPU | A core for each path, WebGL2 |
| --- | --- | --- | --- |
| One thread, as on an iPhone | 639,165 | 500,661 | 495,173 |
| Several threads | 640,621 | 501,692 | 495,758 |

Three changes make the difference. Each core holds the draw recorder of one GPU path. The compiler optimizes at level 2 in place of 3. A panic stops the core at once, with no message, so the texts of the panics leave the file.

The core's own work for a frame, against the core of main at 29a1c3846. Nine scenes of the bench's kinds ran 1,200 frames each in Node on a Mac at a load of 6. The figure is the median of the frames' paired ratios. The draw data is the same byte for byte in all of them.

| Core | Mean of the scenes | The slowest scene |
| --- | --- | --- |
| WebGPU, one thread | -3.0% | +5.7%, 0.007 ms |
| WebGPU, several threads | -2.9% | +5.9%, 0.008 ms |
| WebGL2, one thread | +2.1% | +9.2%, 0.015 ms |
| WebGL2, several threads | +1.8% | +8.6%, 0.012 ms |

So WebGL2 pays up to 0.015 ms of a frame of 16.7 ms on a Mac with an Apple GPU for a download that is 145 KB smaller. No phone figure exists.

## Look

No picture changes: each change moves or removes a compile or a download.

## Decision

Built:

- **A preload compiles only what a scene is sure to draw or has few builds of** ([D-56](D-56-first-use-shader-files.md)). The files of the other features still load early.
- **At most 6 WebGL2 programs compile at a time**, in the order that they came, and those that a frame waits for go first (`ProgramQueue`).
- **`onProgress` reports `pipelines` between the setup's end and the first frame**, without `scene.warmUp()`.
- **The builds of later frames wait until the GPU has finished the first frame** (`holdBuilds`).
- **The early core script names the files of the preloaded features and the custom materials** for the GPU path that the probe picks. It lists only features that the project's own scripts name, so it stays near 2 KB after gzip.
- **The stored pipeline list survives a release.**
- **The Vite plugin's `precompress` option** writes copies at Brotli's best level, and the hosting guide gives a function for Cloudflare Pages.
- **`bench start` shows the wait**: from the setup's end to the first frame, the WebGL2 programs and their text, and, with `--url`, a deployed core against Brotli's best level.
- **A development build names the slowest shaders** when the first frame waited 3 s or longer. It stays silent on a software renderer, whose times say nothing about a phone.
- **Each WebGL2 program drawn once ahead of the first frame** ([D-551](D-551-webgl2-hidden-draws.md)). A WebGL2 driver finishes a shader at its first draw, so where builds do not stall the page a start draws one hidden pixel per program before the first frame, on a target that matches the pipeline and with a fence between draws. On every GPU path, where builds ahead stall, as on the iPhones measured above, nothing builds ahead, and on WebGL2 nothing draws ahead. WebGPU and compatibility mode draw no hidden pixels.

- **`createEngine`'s `leaveOut` option** names kinds of lighting that the scene never uses. The WebGPU material shaders then hold each kind's answer when it is off, in place of its code. The engine cannot know at the start what a sketch uses later, and Safari would freeze while it built the whole shaders in the background. So the page decides, and a development build throws [E1449](../../docs/errors/E1449.md) when the sketch uses a kind that the list names. A held scene drew the same picture with and without the option: 0 of 1,316,640 color values differed.
- **A core for each GPU path**, at optimization level 2, whose panics stop at once. `CORE_CARGO_ARGS` in `tools/build-wasm.ts` holds the compiler's switches. The page guesses the path from the browser's WebGPU adapter, and loads the other core when the probe decides otherwise. A page that starts again on the other path in the same visit drops the first core and starts the second. The budget falls from 640 KB to 500 KB after Brotli for each file, and [D-510](D-510-core-budget-503-kb.md) raises it to 503 KB.

Not built:

- **Whole shaders built in the background after a first frame with cut ones.** Safari freezes the picture while it builds.
- **A core split into a part for the start and a part for later.** The start's part would be 443 KB and the other 206 KB. The one-thread core cannot wait for a second file on the page's own thread, so an iPhone would gain nothing.
- **Optimizing the core for size.** It saves more bytes, but a frame's work takes 80% longer.

- **Stripping the GLSL text.** It does not shorten the compile on the phone, as the table shows.

## Consequences

- `docs/guides/start-time.md`, `loading-screens.md`, `custom-shaders.md`, `phones.md`, `existing-websites.md`, `deploying.md` and `getting-started/hosting.md` carry the lessons.
- `null3d-develop` has a checklist for a phone's first visit, `null3d-port-threejs` takes the original's start before the port, and the three project templates carry the short list.
- A crash report of a shipped core holds a stack with no panic text. A build with `bun tools/build-wasm.ts --names` keeps the messages and the function names.
- `.dev/implementation-notes.md` gives the rules for the queue, the held builds and the early script's lists.
