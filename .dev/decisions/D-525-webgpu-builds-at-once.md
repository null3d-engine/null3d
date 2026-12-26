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

Creek asks for fewer pipelines, 101, and gets through a first visit on that phone without a limit. One visit each:

| Builds at once | Longest single call | Loading finished |
| --- | --- | --- |
| No limit | 13.7 s | 62 s |
| 4 | 4.6 s | 70 s |

Cold starts in Chrome on an Apple M5 Max with 18 processors, to the first frame. Each figure is the median of three visits to one production build. The machine had a load of 59 to 166, so the figures are noisy.

| Builds at once | Creek, 66 pipelines at its first frame | Island, 93 pipelines |
| --- | --- | --- |
| No limit | 4.13 s | 9.50 s |
| 18 | 4.19 s | 9.79 s |
| 8 | 4.27 s | 11.40 s |
| 4 | 4.80 s | 14.98 s |

With 18 builds at once, Island's first frame came 0.2 to 0.3 s later than without a limit in each of the three rounds. That is about 3 per cent.

How the data was produced: the iPhone's counts come from a script that wraps the browser's build and queue calls in the thread that draws. The limit there came from the same script. In Chrome each visit had a new profile, and shaders whose text no visit had used before, so no stored compile served them. The page read its processor count from the test, and the engine set the limit from it.

## Look

The options draw the same picture.

## Decision

The backend runs one build for each processor that the browser reports, and never fewer than four. An iPhone gets 4, the number that got through. A fixed 4 would cost a computer much of its speed: Island started 5.5 s later. The cost of about 3 per cent on Island is over the rule, and we take it so that one rule fits every browser. The iPhone's figures come from one phone. A device that reports 8 processors gets 8, such as a Pixel 9, a Galaxy S25 and an iPad Pro 13 of 2025. No first visit has shown that number to work on any of them.

The queue (`gpu/build-queue.ts`) takes every background build of the backend, those of the sky's light and of the reflection probes among them. The one-point pass on a new device (`gpu/webgpu/first-pass.ts`) and the start-up probe of the draw path build outside it, one small pipeline each. It starts the builds in this order: those that a frame needs, those of the last start's list, then those that no frame needs yet, as another preset's. A build for another preset moves to the front once the scene draws with it or creates it again. When no build has ended for the time after which builds count as stuck, one more may start.

## Consequences

- `PipelinesCompiling` counts the builds that the browser runs. A build that waits for its turn stays in `PipelinesPending`, so a loading bar moves as each build ends.
- The builds of the last start's list that have not started are dropped once the first frame has drawn.
- A read of a GPU buffer that fails no longer ends the thread that draws. It asks again with the next frame, and gives up after a few tries.
- The upload ring makes no buffer while pipelines build (`StagingRing.take`). Safari fetches the memory of a buffer that is mapped as it is made from its GPU process, and waits for the builds before it. On Creek that one call took 4.6 s with 4 builds at once, and 13.7 s with no limit. Those uploads take `queue.writeBuffer`, whose data Safari sends without a wait. Two limits bound the bytes that Safari then holds in place of the ring. The ring takes only buffer writes from 64 KiB to 4 MiB, up to 16 MiB a frame (`MAX_CAPACITY`), so no texture and no larger write changes its route. And at most two frames may wait unfinished on the GPU (`MAX_FRAMES_IN_FLIGHT`). No phone has run this part yet.
- A lost device refuses the builds that have not started, so nothing waits for them.
- WebGL2 has a queue of its own ([D-500](D-500-first-visit-on-a-phone.md)).
