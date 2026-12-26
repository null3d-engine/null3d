# D-525: How many WebGPU pipelines build at once

Status: Built: the queue, with one build at a time for each processor that the browser reports and never fewer than four, and with two where the builds end in the order they started.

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

Three later first visits to Island on that phone at Low differ in the limit alone. Each had shader texts of its own.

| Builds at once | First frame | Longest time without a frame | Loading finished | Highest GPU memory |
| --- | --- | --- | --- | --- |
| 1 | 35.0 s | 4.9 s | 179.5 s | 599 MB |
| 2 | 34.4 s | 5.8 s | 179.4 s | 607 MB |
| 4 | 51.5 s | 11.8 s | 191.3 s | 600 MB |

The logs of these visits, and of others on the same iPhone and on an iPad Pro 13 of 2025, hold 171 to 196 builds each. In none of them did a build end before one that started earlier, with up to 4 at once on the iPhone and up to 9 on the iPad. So Safari compiles there one after another, whatever number of processors it reports. Newer WebKit source builds side by side, so the browser's name cannot tell.

Chrome builds side by side. Each row is two first visits with new profiles on an M5 Max, WebGPU at Low, under a load of 40 to 60:

| Demo, builds at once | Builds | Ended before an older one | Ends in order before the first of them |
| --- | --- | --- | --- |
| Island, 18 | 172 | 114, 114 | 0, 0 |
| Island, 8 | 172 | 102, 114 | 0, 0 |
| Island, 4 | 172 | 86, 38 | 2, 0 |
| Creek, 18 | 87 | 58, 51 | 0, 0 |
| Creek, 8 | 87 | 43, 33 | 0, 0 |
| Creek, 4 | 87 | 41, 46 | 0, 0 |

The last column counts builds of a quarter of a second or more. No visit left a note.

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

How the data was produced: the visits that count ends set the processor count that the page reads, and ran the engine with the rule below. The iPhone's counts come from a script that wraps the browser's build and queue calls in the thread that draws. The limit there came from the same script. In Chrome each visit had a new profile, and shaders whose text no visit had used before, so no stored compile served them. The page read its processor count from the test, and the engine set the limit from it.

## Look

The options draw the same picture.

## Decision

The backend runs one build for each processor that the browser reports, and never fewer than four. An iPhone gets 4, the number that got through. A fixed 4 would cost a computer much of its speed: Island started 5.5 s later. The cost of about 3 per cent on Island is over the rule, and we take it so that one rule fits every browser. The iPhone's figures come from one phone. A device that reports 8 processors gets 8, such as a Pixel 9, a Galaxy S25 and an iPad Pro 13 of 2025. A first visit to Island got through on each of them.

The queue also measures the order of the ends. Where twelve builds in turn end in the order they started, each after a quarter of a second or more and with a later one still running, the browser compiles them one after another. Two at once are then enough: one compiles, and the next is there when it ends. More would only hold back the frames' own work. One build that ends before an older one shows a browser that builds side by side. The queue then keeps its wide limit, or takes it back, and measures no more. A build that fails counts for nothing.

The page keeps a note of the first answer in `localStorage`, for every sketch of the site (`BuildOrderNote`). The next start then has two at once from its first build. The note holds for one engine version and one browser version, so a browser update measures again. A browser that compiles side by side under the same version text loses the note too: with two builds at once, one soon ends before the other.

The queue (`gpu/build-queue.ts`) takes every background build of the backend, those of the sky's light and of the reflection probes among them. The one-point pass on a new device (`gpu/webgpu/first-pass.ts`) and the start-up probe of the draw path build outside it, one small pipeline each. It starts the builds in this order: those that a frame needs, those of the last start's list, then those that no frame needs yet, as another preset's. A build for another preset moves to the front once the scene draws with it or creates it again. When no build has ended for the time after which builds count as stuck, one more may start.

## Consequences

- `PipelinesCompiling` counts the builds that the browser runs. A build that waits for its turn stays in `PipelinesPending`, so a loading bar moves as each build ends.
- The builds of the last start's list that have not started are dropped once the first frame has drawn.
- A read of a GPU buffer that fails no longer ends the thread that draws. It asks again a little later, and gives up after a few tries.
- The upload ring takes no upload while pipelines build, and lets its free buffers go (`StagingRing.take`). Those uploads take `queue.writeBuffer`. For the memory of a mapped buffer, Safari waits until its GPU process has done everything before it, the builds too. On Creek one such call took 4.6 s with 4 builds at once, and 13.7 s with no limit. A `queue.writeBuffer` waits only when the 2 MB of messages between the two processes are full. That happens as well: on Island such calls took 1.0 to 1.6 s. The table after this list has the iPhone's times without the ring.
- Safari can also refuse the memory of a mapped buffer. The request waits in line behind the builds, and Safari gives up after 15 s, though the device lives on. For a buffer that was mapped again, the call throws. For one that was mapped at its creation, it gives an empty range and no error. On an iPhone 18 Pro this ended Creek's start behind 20 builds. So every request goes through `mappedRange` (`gpu/webgpu/mapped.ts`), which takes a short range for a refusal. The upload ring then lets its free buffers go, hands the bytes to the queue and rests for a while. The counts and times of a frame are left out.
- A read and a capture ask again only after a quick refusal (`LONG_CALL_MS`). A refusal that held the thread for longer is their last try, because the next one could hold it as long. The read is then marked as failed, and the capture fails with the browser's reason. The proof that the device lives needs an answer, so after such a refusal it waits until the browser has done its builds and asks once more. Its refused requests may take 20 s together (`PROOF_LIMIT_MS`).
- The change of route holds no more bytes at once than the ring did, because a ring buffer comes back only when the GPU has finished with it. Behind a GPU that does not answer, the ring's three buffers of up to 16 MiB each (`MAX_CAPACITY`) are soon used up, and the rest goes through the queue in both cases. The engine's ring, run with a device that never answers, gave 225 to 229 MiB for five unfinished frames of 45 MiB each, and 225 MiB without the ring. For five frames of 0.1 MiB it gave 3.2 and 0.5 MiB. This counts one copy of each upload, not what a browser keeps inside.
- Five frames can wait unfinished behind a call of 13.7 s, though the pacing allows two (`MAX_FRAMES_IN_FLIGHT`). The frame tracker lets the oldest frame go after 1 s, and the next ones after 2, 4 and 8 s more.
- Builds that run for a minute with none ending count as never to end, and the ring then works again (`ENDLESS_BUILD_MS`). The time after which builds count as stuck is too short for this: without a limit, the iPhone went on after 34.6 s with no build ended.
- A lost device refuses the builds that have not started, so nothing waits for them. The ends that still come after the loss say nothing about the order.
- WebGL2 has a queue of its own ([D-500](D-500-first-visit-on-a-phone.md)).

Four first visits to Creek on an iPhone 18 Pro, with the change of route and without it. Each visit had shader texts of its own, so no stored program served it.

| | With | Without | Without | With |
| --- | --- | --- | --- | --- |
| Longest wait for a mapped range | under 0.5 s | 4.3 s | 5.3 s | under 0.5 s |
| Longest time without a frame | 5.9 s | 5.8 s | 9.9 s | 5.9 s |
| First frame | 31.9 s | 29.5 s | 29.2 s | 29.3 s |
| Loading finished | 68.6 s | 65.0 s | 66.6 s | 65.7 s |
