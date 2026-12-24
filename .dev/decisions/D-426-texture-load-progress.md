# D-426: Texture load progress reports a rate, an estimate, a share of done work and each wait

Status: decided and built. The two texture stages of `onProgress` count against the textures that a group's loads started. They report the rate, the estimate, the upload texel bytes, the group's share of done work, and the waiting item with its reason. A stall marks a wait with no progress for 30 seconds, unless the wait is by design. A group reports once a second until it settles, and a `pipelines` stage counts the pipeline builds. Tasks: software-load, and a game's loading bar on WebGPU.

Summary: A page could not tell a progressing texture load from a stalled one, and its bar jumped. The upload total grew as decodes landed. Nothing reported while full chains uploaded or a later group waited its turn. The stages now count the started textures, give a share that never falls, and name each wait with its reason.

## Question

A software start can decode and upload hundreds of compressed textures over many seconds. Its `texture-decode` and `texture-upload` counts rise in bursts, and a slow frame can leave them still for longer than a loader looks patient. Which figures show that a load progresses, how long it needs, and which texture holds it? Which figure lets a page draw a bar that never moves back and never fills early?

A game that loads a venue on WebGPU showed three faults:

- The upload total counted the textures that had decoded so far. A model's textures join the upload stage only once all of the model's images have decoded. So a group read 42 of 42 and then 42 of 61, or 121 of 121 and then 121 of 437. A bar of `done / total` jumped to nearly full while most textures still uploaded.
- Near the end of the load, the page warned that the texture load reported nothing for 30 seconds while a model's image waited. The model's file had downloaded in 0.24 s. Seven cold loads of the venue in Chrome 156 on WebGPU, with null3D 0.2.14, found the cause. The page's watch stopped at residency, and the game started its later group's loads after it.
- Those reports armed the watch again, and nothing stopped it. In both runs that waited long enough, it warned 30.0 s after the later group's last report. That report gave the group complete, and the scene had settled 12 s and 14.5 s after the start.
- The code also had silent waits. The group's heartbeat ran only while a decode or a first map waited. Residency also waits for every full chain and for every load to end. A later group's load waits for its turn until the earlier groups' full chains are up. During such a wait, no stage had work by its counts, so nothing reported.
- After the last upload, the start still built pipelines for the first frame and the later objects, and no stage counted them.

## Rule

- The reporter's callback gains an optional fourth argument of figures. The figures reach the page through the existing `asset-progress` message, `createEngine`'s `onProgress`, and `swapScene`'s `onProgress`. No stage is added.
- `perSecond` is the textures that a stage finished each second, from the oldest sample of at most six recent reports.
- `etaSeconds` is the remaining known work divided by `perSecond`. It is absent while the stage has no rate, moves at no rate, or has finished.
- Both texture stages count against the textures that the group's loads started. `texture-decode` counts those that decoded or failed. `texture-upload` counts the first maps on the GPU and the failed textures. It also counts each texture that decoded but that its load ended without making. A total grows only when a load starts or a model names its images.
- `texelBytesDone` and `texelBytesTotal` belong to `texture-upload`. The total is the full-level bytes of the textures that decoded so far. The done figure counts a texture's full-level bytes once its full chain is up or it was destroyed. While the full chain waits, it counts the reduced first map's GPU bytes. It reaches the total once the group has settled.
- `fraction` is the group's share of done work, from 0 to 1, on both stages. Each texture that decoded weighs its texel bytes. A texture that has not decoded, and each load that runs, weighs the mean of those that decoded; before any decoded, each weighs one.
- A report never lowers the share, and only a settled group reports 1. A wave of loads after the group settled measures its own work from 0.
- `current` names the item that a stage waits for now, with its `reason`. The decode stage names its oldest in-flight texture, or else its oldest running load. The upload stage names its oldest first map that waits, or else its oldest full chain. It holds a stable `address`, the `reason`, the `seconds` waited, and `stalled`.
- The reasons: `turn` is a later group's load that waits for the groups before it. `load` is a load that reads its file, or builds after its textures. `decode` is a texture that decodes. `upload` is a first map that waits for the frame upload budget. `first-frame` is a full chain that waits for the first frame, and `full-chain` one that waits for the budget.
- A load's `address` is the file's resolved address, or `<gltf> image 3` for the image at index 3 of a glTF file that embeds its bytes. A load that names no texture yet gives its own file's address.
- `stalled` is true when a stage has made no progress for 30 seconds. A wait for a turn or for the first frame is by design and never stalls. Each stage keeps its own clock, so progress in one stage does not clear the other's stall.
- A group reports once a second until it has settled. Then no load of it runs, and every texture that started has decoded or failed. Every texture that decoded also holds its full chain. A load that ends counts its textures that never decoded as failed. It counts those that decoded but were never made as done, so a group always settles.
- The first view's group counts the loads that start until `engine.texturesResident` resolves, since the start waits for each of them. Later groups count their loads at any time.
- The page warns in the console when no texture report arrives for 30 seconds while work remains. A start or a swap arms it until residency. After that, a group's report with a share below 1 arms it, and a share of 1 ends that group's part.
- The watch ignores a hidden document, and destroying the engine stops it for good. It names the last item and reason that a report gave.
- A development build says which part of the start the scene is in. Before the setup runs, the page still waits for the engine's files or for the sketch's module, which a dev server holds back while it compiles the shaders. With no item named and pipelines pending, the warning gives the count that still builds. Every texture wait reports, so in any other case the thread that loads may be blocked. A release build leaves these texts and the signal of the setup's start out of its download.
- `pipelines` reports, from `core` until the scene has settled, the pipelines that are built out of those that started to build since `core`. The thread that draws publishes the count that still builds beside the count that started. The page reads both once an animation frame, only when the page passed `onProgress` and not in hold mode.
- The frame poll walks the waiting first maps and full chains in two arrays and compacts them in place. A texture moves to the full chains' array once in its life, so a frame that waits allocates nothing.
- Each full chain costs a call to the core, so the poll walks them at most once a report interval. It skips them while the first frame holds them back, and the hold's end restarts the stall clock.

## Data

| Figure | Value | Reason |
| --- | --- | --- |
| Heartbeat | 1 second, until the group has settled | A loader shows a wait in seconds without asking for more messages than a bar needs |
| Stall period | 30 seconds | Longer than a slow frame or a large transcode, and short enough for a loading screen to help |
| Rate samples | 6 at most, compared over at least 400 ms | Six reports smooth a burst, and the least span stops a rate from one sample |
| Page warning | 30 seconds without a report while work remains | The same period as the stage stall, measured on the page's own clock, from the start, swap or report that arms it |

How the data was produced: the constants are the choice that this record sets. The venue's figures come from seven cold loads of a game in a pinned Chrome 156 on a Mac's GPU. Each load had a fresh profile, and the page logged its texture reports and console. Two runs waited long enough to see the warning. The software scene figures come from the software-load plan's target, not from a run of this branch. No benchmark measured this change.

A software start of about 395 KTX2 files on a 4-vCPU machine draws frames that take seconds. The upload stage then advances a few textures per frame, and its counts alone cannot show whether the next frame will move them. The software-load work targets residency within 8 minutes at 1280x720, and an upload span of at most 10 seconds after the setup.

## Look

The options look the same. The figures are numbers and text for a loader, and no device draws any picture differently.

## Decision

1. **Figures on the existing stages.** A texture report carries the rate, estimate, texel bytes, the share of done work and the waiting item. A page that shows only `done` and `total` ignores them.
2. **Started textures as the total.** The decode stage already knew every texture that a model names once its file is parsed. Counting the upload stage against the same total keeps it still between decode batches.
3. **A byte-weighted share that the engine keeps.** A page cannot know the bytes of textures that have not decoded. The engine weighs them at the mean of those that have, holds the share at its highest, and gives 1 only once the group settled. So the page needs no bookkeeping, and the bar never fills while work remains.
4. **A count, not a timer, sets each stall.** Each stage's stall period starts at its own last finished count. A start does not end it, because starting a load proves nothing about its progress, and progress in the other stage does not end it.
5. **A heartbeat until the group settles.** A group reports each second while any of its work remains: a load, a decode, a first map or a full chain. A stalled stage therefore keeps its wait visible, and a settled group stops reporting.
6. **A page-side watchdog while work remains.** The page arms it when a start or a swap begins, so a thread that never reports warns. After residency, only a group whose last report gave work left keeps it armed, and a group that finished after residency does not warn 30 seconds later. The stage's own stall names the texture, and the watchdog keeps the last name that a report gave.
7. **Stable labels.** A file's address names a texture. A glTF file that embeds an image names the image's place in the file, because the bytes have no address of their own.

The rejected options:

- **The full chains as a stage of their own.** The upload stage's share and bytes already follow them, and `current` names them with their reason. A further stage would split one group's bar in two.
- **A total of final bytes before the upload.** The bytes of a texture are known only once it decodes, after its file has arrived. Reading every file's header first would delay the start. The share weighs the unknown textures at the mean instead.
- **A new `texture-progress` stage.** The figures describe work that `texture-decode` and `texture-upload` already count. A third stage would make every host handle a load twice, and the counts would still need the same figures.
- **One message for each texture.** A start can decode hundreds at once. The coalesced counts, with one name for the oldest wait, show the useful part without hundreds of messages a second.
- **An estimate from the start's elapsed time.** The first files differ from the rest in size, and a software renderer's frames vary by seconds. A sample ring follows the recent rate instead.
- **Reports only when a count moves.** A stalled stage sends nothing, which is the fault the page cannot see. The heartbeat sends the wait.
- **A page poll of the engine's texture state.** It adds work each frame, and the page cannot see which texture the sketch thread waits for.
- **A per-texture time limit that fails the load.** A large texture legitimately takes longer than a small one. The stall is a report, not a failure, and the engine keeps loading.

## Consequences

- `packages/engine/src/shared/texture-progress.ts` holds the constants, the figure types and the wait reasons. `scene/texture-progress.ts` holds the counts, the share, the sample ring and the heartbeat. `scene/residency.ts` follows each load and its turn. `scene/assets.ts` and `scene/gltf.ts` pass an address for each load.
- `page/pipeline-progress.ts` holds the pipeline stage. Both GPU backends give the count that still builds, and `render/scene-renderer.ts` publishes it in a slot of the control block.
- `workers/protocol.ts`, `workers/sketch-worker.ts` and `page/engine.ts` carry the figures. `page/texture-watch.ts` holds the page-side warning, and `page/texture-warning.ts` its text in a development build.
- `StartupProgress` gains optional `perSecond`, `etaSeconds`, `texelBytesDone`, `texelBytesTotal`, `fraction` and `current`, `StartupStage` gains `pipelines`, and `TextureProgressCurrent` and `TextureWaitReason` are exported. The API snapshot changes.
- The demos' sub-bar for the later groups, and their upload bar, read `fraction`.
- The engine pages, the loading-screen guide, the texture page and the develop skill's references state the figures and the stall. The page warning and the stage stall use the same 30-second period.
- The report allocates a small figures object and the heartbeat's timer closure. Reports can come as often as the coalescing interval allows, up to ten a second during a burst, and once a second otherwise. The frame poll allocates nothing. No benchmark measured this branch.
