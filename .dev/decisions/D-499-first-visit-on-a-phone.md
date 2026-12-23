# D-499: A phone's first visit waits less for its shaders

Status: decided and built in part. Open: the phone runs of the held builds, of a list shipped with the app, of the warm-up order and of a new release; and the size of the engine core.

Summary: A production site on 0.3.5 waited 12 s on an iPhone 17 Pro Max and 23 to 24 s on an iPhone 13 between its setup's end and its first frame, on a first visit. A test scene of the same kind showed the causes on an iPhone 13. The engine compiled 91 WebGL2 programs where the scene drew with 31, and one question about a finished compile held the page for 17 s. With both fixed, the wait fell from 20 to 21 s to 8 to 9 s, and the page stays free meanwhile.

## Question

A site's first visit on a phone shows its first frame long after its setup has ended. What fills that wait, and what can the engine do about it for every site, without changing the picture or the frame rate?

## Rule

- The first frame still waits for every pipeline that it draws with, and shows the whole scene ([D-391](D-391-early-pipeline-builds.md)).
- A change ships when a phone shows its gain, or when it removes work that nothing uses. A change that does not help is recorded here, and left out.
- The advice in the docs names the device, the GPU path, the engine and the kind of visit of each figure.

## Data

The scene is `bench/research/first-visit`: a procedural scene with 12 custom materials, several standard ones, instances, `preload: ["bump", "row_values", "sprites"]`, MSAA, and no shadows, ambient occlusion or bloom. It is a production build with a shader list. BrowserStack Automate ran the phones, each session a new device: one cold visit, then two repeats. The files came through a tunnel at about 36 KB/s, so the total start times depend on the tunnel. The tables give the time from the setup's end until the GPU finished the first frame, which needs no download.

### iPhone 13, iOS 18, WebGL2, one thread

| Build | First visit | Repeat visits |
| --- | --- | --- |
| 0.3.5 and later, before this work | 19.8, 20.6 s | 6.4 to 7.2 s |
| Unused programs left out | 9.1, 8.7 s | 5.1 to 6.4 s |
| And compiles paced, with the page free | 8.1, 8.0 s | 4.9 to 5.8 s |

- **Unused programs.** `preload` compiled one program for each mix of a feature's bits. The scene drew with 31 of 91 programs. Now a preload compiles only the passes, sprites and lines ahead. The start makes 44 programs from 1.96 MB of GLSL on a Mac, where it made 91 from 7.05 MB, and 36 from 1.86 MB on the phone.
- **The frozen page.** With tens of compiles queued, Safari answered `COMPLETION_STATUS_KHR` only once most were done: one question took 16.6 to 16.8 s. With at most 6 at a time, each answer came at once.
- **The first draws.** In a page of 12 programs, the first round of draws took 2.3 s after every program had compiled. Every later round, with new programs, took 23 to 54 ms. So this cost comes once in a browser session, not with each program, and drawing each program ahead saves nothing per program.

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

A first visit waited 9.3 s on the build before this work, and 8.4 s on the next. Repeat visits waited 0.1 to 0.9 s. The timeline of the 8.4 s shows 17 pipelines done at 6.4 s. Safari then built 6 pipelines of the second frame from 6.6 to 8.4 s, and only then reported the first frame. The engine now holds the builds of later frames until the GPU has finished the first one. A phone has not timed this yet.

### Slow 4G, on a Mac

The page's own network limits: 1.44 Mbit/s down, 560 ms round trips. A round is a request that could start only after another's answer.

| GPU path | Rounds before the first frame, before and now | Rounds after the core, before and now |
| --- | --- | --- |
| WebGPU | 8 to 9, 6 | 1, 1 |
| WebGL2 | 9, 6 | not recorded, 2 |

The early core script now names the files of the preloaded features and of each sketch's custom materials. The core itself arrives 0.2 s later, 7.56 s in place of 7.36 s, because those files share its link.

The meshopt files are not needed before the first frame. They load when a mesh of 4,096 triangles or more first draws, and hold about 23 KB. They stay where they are: later levels would arrive while the preset check measures, and the check would then judge a heavier scene.

### The stored list after a release

The stored pipeline list ([D-391](D-391-early-pipeline-builds.md)) held the engine's version and the sketch's hashed file name, so each release of the site or the engine threw it away. It now survives both.

### Compression

Cloudflare Pages sent the 0.3.5 core as 816 KB. Brotli's best level makes it 640 KB.

## Look

No picture changes: each change moves or removes a compile or a download.

## Decision

Built:

- **A preload compiles only what the files alone settle**: passes, sprites and lines. The files of the other features still load early.
- **At most 6 WebGL2 programs compile at a time**, in the order that they came, and those that a frame waits for go first (`ProgramQueue`).
- **`onProgress` reports `pipelines` between the setup's end and the first frame**, without `scene.warmUp()`.
- **The builds of later frames wait until the GPU has finished the first frame** (`holdBuilds`).
- **The early core script names the files of the preloaded features and the custom materials** for the GPU path that the probe picks. It lists only features that the project's own scripts name, so it stays near 2 KB after gzip.
- **The stored pipeline list survives a release.**
- **The Vite plugin's `precompress` option** writes copies at Brotli's best level, and the hosting guide gives a function for Cloudflare Pages.
- **`bench start` shows the wait**: from the setup's end to the first frame, the WebGL2 programs and their text, and, with `--url`, a deployed core against Brotli's best level.
- **A development build names the slowest shaders** when the first frame waited 3 s or longer. It stays silent on a software renderer, whose times say nothing about a phone.

Not built:

- **Stripping the GLSL text.** It does not shorten the compile on the phone, as the table shows.
- **Drawing each program once ahead of the first frame.** The cost comes once in a session.

## Consequences

- `docs/guides/start-time.md`, `loading-screens.md`, `custom-shaders.md`, `phones.md`, `existing-websites.md`, `deploying.md` and `getting-started/hosting.md` carry the lessons.
- `null3d-develop` has a checklist for a phone's first visit, `null3d-port-threejs` takes the original's start before the port, and the three project templates carry the short list.
- `.dev/implementation-notes.md` gives the rules for the queue, the held builds and the early script's lists.
