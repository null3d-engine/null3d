# D-525: How many WebGPU pipelines build at once

Status: Built: the queue, with one build at a time for each processor that the browser reports and never fewer than four.

Summary: The WebGPU backend gives the browser a few pipeline builds at a time, the ones that a frame needs first. A first visit to Island on an iPhone 18 Pro asked Safari for 64 to 69 builds at once, and its GPU process answered for none of them in 35 to 40 s.

## Question

How many pipelines may the WebGPU backend ask the browser to build at once, and in which order?

## Rule

- No submit or read of a GPU buffer waits seconds behind the builds.
- A cold start of Creek and of Island in Chrome takes no longer than without a limit.
- The rule reads no GPU, browser or device name.
- A build that never ends holds no other build back for good.
- A build that waits for its turn counts as pending, and never as compiling. The calibration and the watch for stalls read both counts.

## Data

Island on an iPhone 18 Pro with Safari 27.2, on BrowserStack, WebGPU, drawing through `?direct=off`. Each run is the first page of its own session.

| Builds at once | What the calls did |
| --- | --- |
| No limit | None of 64 builds ended for 34.6 s. Later one submit took 60.7 s, and two reads of a buffer held the thread for 15 s each. The second ended the thread that draws with E1404. |
| 8 | Reads of a buffer took 4.9 and 6.2 s, and whole frames 5 to 11 s, until 96 s. 177 of 203 builds had ended at 127 s. |
| 4 | One read took 0.6 s, four bind group calls 1.1 s each and one frame 3.1 s, all by 72 s. No call then took longer than 0.5 s. All 200 builds had ended at about 150 s. |
| 1 | 209 of 306 builds had ended at 111 s. |

The published Island ran twice as a first page with no limit, and loaded in 78 and 98 s. On a Mac it asks for 105 pipelines, and this one asks for 171. So the limit takes the long calls away, and the number of pipelines sets the length of the wait.

First visits to the shared branch's Island on that phone at Low agree. With 4 builds at once, which a script set, all three visits got through and answered every touch. Without a limit, drawing stopped for good in all three. One page hung at 144 s. In another, two reads of a buffer held the thread for 15 s each, and then the thread that draws ended with E1404. Safari there reports 4 processors.

How the data was produced: the counts come from a script that wraps the browser's build and queue calls in the thread that draws. The page's limit came from the same script.

## Look

The options draw the same picture.

## Decision

The backend runs one build for each processor that the browser reports, and never fewer than four. A phone gets 4, the number that got through. The numbers below 8 come from one phone.

The queue (`gpu/build-queue.ts`) takes every background build of the backend, those of the sky's light and of the reflection probes among them. The one-point pass on a new device (`gpu/webgpu/first-pass.ts`) and the start-up probe of the draw path build outside it, one small pipeline each. It starts the builds in this order: those that a frame needs, those of the last start's list, then those that no frame needs yet, as another preset's. A build for another preset moves to the front once the scene draws with it. When no build has ended for the time after which builds count as stuck, one more may start.

## Consequences

- `PipelinesCompiling` counts the builds that the browser runs. A build that waits for its turn stays in `PipelinesPending`, so a loading bar moves as each build ends.
- The builds of the last start's list that have not started are dropped once the first frame has drawn.
- A read of a GPU buffer that fails no longer ends the thread that draws. It asks again with the next frame, and gives up after a few tries.
- WebGL2 has a queue of its own ([D-500](D-500-first-visit-on-a-phone.md)).
